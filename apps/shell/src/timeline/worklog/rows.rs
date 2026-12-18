//! The work log's rows laid out as WorkLog.tsx, TranscriptFlow.tsx, PlanCard.tsx,
//! ActivityDetails.tsx, QuestionSummary.tsx and TurnActions.tsx draw them, with the
//! stylesheets' lengths (work-log.css's late "Cadrega 3 scale" overrides first, then
//! transcript-view.css, runtime.css, questions.css, workspace-diff.css; docs/timeline-style.md
//! has what the page resolves). The rules (what opens, what folds, what a row says) are
//! `cadrega-transcript`'s, already held to the TypeScript; here is only where things go.
//!
//! Everything is laid out top-down with a cursor `y` in the row's own coordinates (its
//! left edge at the chat column's row, 0 at its top). A disclosure being opened or closed
//! is laid out whole and squeezed to its share of the 180 ms ease-out, as `Motion` and its
//! `grid-template-rows: 0fr → 1fr` do; what follows moves up with it.
use super::look::WorkLook;
use super::out::*;
use super::out::Ring;
use crate::timeline::layout::{Rect, Role, Streamed, markdown_at, markdown_streaming};
use crate::timeline::markdown::parse;
use crate::timeline::shaper::GpuiShaper;
use crate::timeline::text::Wrap;
use cadrega_core_client::{Item, ItemKind, ItemStatus, TranscriptView, Turn, TurnPhase, TurnStatus};
use cadrega_transcript::disclosure::*;
use cadrega_transcript::*;
use gpui::Hsla;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// The records, turns and agents the rows read: the timeline window's own maps (the list's,
/// marked: by reference, so a frame copies nothing).
pub struct Data<'a> {
    pub items: &'a indexmap::IndexMap<String, Item>,
    pub turns: &'a indexmap::IndexMap<String, Turn>,
    pub summaries: &'a Summaries,
    pub executions: &'a [Execution],
    /// What else the rows read (the work log's, marked).
    pub extra: &'a Extra,
    /// With the switch on (Settings › Providers, sub-agents in their account's colour): the shades
    /// of the account a chat runs on (none: the timeline's own chat), for a sub-agent of that
    /// provider (tint.rs). Asked when a mark is laid out, never at a frame.
    pub tint: Option<&'a dyn Fn(Option<&str>, &str) -> Option<std::sync::Arc<super::tint::Tones>>>,
    /// The latest delegation row of each started chat (`latest_delegations`), made once per
    /// window of records: whether a row is its chat's latest without a scan. None: scanned.
    pub latest: Option<&'a HashMap<String, u64>>,
}

/// One chat's completed reads, keyed by turn. A failed read holds its revision too,
/// so drawing another frame does not immediately retry the same failure.
pub type Summaries = HashMap<String, (Option<Value>, Option<Value>)>;

/// What the rows read besides the records, turns and agents, kept whole as the core sends it:
/// filled by whoever holds the timeline, `Extra::none()` without (what needs it is not drawn).
#[derive(Clone, Debug, Default)]
pub struct Extra {
    /// WorkspaceDiff by run (the timeline window's `diffs`): the card after a finished turn.
    pub diffs: HashMap<String, Value>,
    /// Pictures a record returned (`item.media`), decoded, by attachment id.
    pub pictures: HashMap<String, std::sync::Arc<gpui::RenderImage>>,
    /// Failed decodes or missing attachment files. Replies retain the alternative label.
    pub failed_pictures: HashSet<String>,
    /// The same pictures as the lines' thumbnails, cut to their proportions and shrunk to
    /// `THUMB_H` at twice the pixels, by attachment id; and when each came (ms, the wall clock).
    pub thumbs: HashMap<String, (std::sync::Arc<gpui::RenderImage>, f64)>,
    /// The chats (`conversations.list`), kept whole, by id: whom a Bot's message names.
    pub chats: HashMap<String, Value>,
    /// A part's page of its history (`history.show`'s answer, kept whole: its text, offset,
    /// nextOffset, revision; or `{ error }`), by `<item>:<part>`, once the row asked for it.
    pub history: HashMap<String, Value>,
    /// The runs that are chapters (timeline/chapters.rs): their turn's pin is filled.
    pub chapters: std::collections::HashSet<String>,
    /// Voce & Chiamate 3.5: the calls whose card was opened in place, by call id: `voice.call.get`'s
    /// answer kept whole (the record with its `entries`), `{ loading: true }` while it is on its
    /// way, or `{ error }`.
    pub calls: HashMap<String, Value>,
}

impl Extra {
    /// Nothing besides the records.
    pub fn none() -> &'static Extra {
        static NONE: std::sync::OnceLock<Extra> = std::sync::OnceLock::new();
        NONE.get_or_init(Extra::default)
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Settings {
    pub view: TranscriptView,
    /// What the timeline serves (timeline/reader.rs): a control it does not serve is not laid out.
    pub serves: crate::timeline::reader::Serves,
    /// The chat surface's height: `32vh` caps a group's list.
    pub viewport: f32,
    pub reduced_motion: bool,
    /// Every endless animation at its first frame and every transition done: the corpus's
    /// pictures, taken as the reference takes the page's.
    pub frozen: bool,
    /// The owning run’s decorations hold this instant during silence or an input wait.
    pub activity_at: Option<f64>,
    /// The chat's plan is docked in its open Riepilogo (`Appearance.planPlacement` "panel" and
    /// the Riepilogo pinned): the live row draws no plan above it (planPlacement.ts).
    pub plan_docked: bool,
}

/// A disclosure moving: from how much open, to open or closed, since when.
#[derive(Clone, Copy, Debug)]
struct Move {
    from: f32,
    to: bool,
    since: f64,
}

/// What one row keeps between frames: the state its React components keep.
#[derive(Clone, Debug, Default)]
pub struct RowState {
    /// How each disclosure was drawn last, and those moving.
    drawn: HashMap<String, bool>,
    moves: HashMap<String, Move>,
    /// Groups seen at work (`seenLive`), while drawn.
    seen_live: HashSet<String>,
    /// Records drawn fresh, rising in since when (`useFresh`).
    fresh: HashMap<String, f64>,
    seen: HashSet<String>,
    /// The run's rule was drawn while the run ran (`data-run-work-intro`), and when.
    intro: Option<(bool, f64)>,
    /// The live row first drawn at.
    footer: Option<(String, f64)>,
    /// A record's parts opened or closed, a `<details>` opened, a plan card expanded.
    pub local: HashMap<String, bool>,
    /// Scrollers inside the row, by key: how far down, and whether they follow their end.
    pub scroll: HashMap<String, f32>,
    pub follow: HashMap<String, bool>,
    /// How far each can scroll, as last laid out: the wheel stops there and passes on.
    pub reach: HashMap<String, f32>,
    /// When the row was first drawn: the shimmers' and spinners' clocks start there.
    pub born: Option<f64>,
    /// The answers being written in the row, as each was laid out the last time
    /// (`markdown_streaming`); none once the run has ended.
    streamed: HashMap<String, Option<Streamed<crate::timeline::shaper::Glyphs>>>,
    /// A group's words, by place and text, when each came.
    words: HashMap<String, f64>,
    /// The numbers that roll, by their place (`NumericText`'s element).
    rolls: HashMap<String, super::numeric::Roll>,
    /// A list's page, by its key: its first entry (the diff card's files once expanded).
    pub pages: HashMap<String, usize>,
    /// What came in once (`animation: … both` on mount), by its place: since when.
    appeared: HashMap<String, f64>,
    /// A thumbnail moving to its new place in its strip (one more joined): from where to where
    /// (its distance from the strip's end), since when.
    glides: HashMap<String, (f32, f32, f64)>,
    /// A part read from its history (`ActivityDetails`' page), by `<item>:<part>`: the offset
    /// asked for; absent, its latest characters.
    pub reading: HashMap<String, usize>,
    /// A band of cards between chats: where each was drawn, what moves, the sheets laid out.
    pub(super) cards: super::cards::CardsState,
}

impl RowState {
    /// What it keeps laid out of its own, roughly: a band's sheets and heads (the chat's byte budget).
    pub fn bytes(&self) -> usize {
        self.cards.bytes()
    }

    /// The numbers of the row rolling at `now`, with what they show (for the checks).
    pub fn rolling(&mut self, now: f64) -> Vec<(String, Vec<super::numeric::Shown>)> {
        let mut out = Vec::new();
        for (key, roll) in &mut self.rolls {
            if roll.moving(now) {
                out.push((key.clone(), roll.shown(now, 16., &mut |_| 10.)));
            }
        }
        out.sort_by(|a, b| a.0.cmp(&b.0));
        out
    }
}

/// CSS's `ease-out`: `cubic-bezier(0, 0, 0.58, 1)`.
pub fn ease_out(t: f32) -> f32 {
    bezier(0., 0., 0.58, 1., t)
}

/// A CSS cubic Bézier timing function at `t`.
pub fn bezier(x1: f32, y1: f32, x2: f32, y2: f32, t: f32) -> f32 {
    if t <= 0. {
        return 0.;
    }
    if t >= 1. {
        return 1.;
    }
    let cx = 3. * x1;
    let bx = 3. * (x2 - x1) - cx;
    let ax = 1. - cx - bx;
    let cy = 3. * y1;
    let by = 3. * (y2 - y1) - cy;
    let ay = 1. - cy - by;
    let x_at = |s: f32| ((ax * s + bx) * s + cx) * s;
    let mut s = t;
    for _ in 0..8 {
        let x = x_at(s) - t;
        let d = (3. * ax * s + 2. * bx) * s + cx;
        if d.abs() < 1e-6 {
            break;
        }
        s -= x / d;
    }
    let mut lo = 0.;
    let mut hi = 1.;
    if (x_at(s) - t).abs() > 1e-4 {
        s = t;
        for _ in 0..30 {
            let x = x_at(s);
            if (x - t).abs() < 1e-5 {
                break;
            }
            if x < t { lo = s } else { hi = s }
            s = (lo + hi) / 2.;
        }
    }
    ((ay * s + by) * s + cy) * s
}

// ── Lengths, from the stylesheets ───────────────────────────────────────────────────────

/// `--work-inset`.
const INSET: f32 = 16.;
/// `--cadrega-timeline-row-gap`.
const GAP: f32 = 19.;
/// `--cadrega-font-body`: 18px on 28px.
const BODY: Font = Font::sans(18.);
const BODY_LINE: f32 = 28.;
/// The work row's own bottom padding (`.work-turn { padding: 0 0 22px }`).
const ROW_BOTTOM: f32 = 22.;
/// `--flow-mono`: 13px/1.6.
const MONO: Font = Font::mono(Fam::UiMono, 13.);
const MONO_LINE: f32 = 20.8;
/// The body's 16px/1.4, what an element without its own line height inherits.
const fn normal(size: f32) -> f32 {
    size * 1.4
}

pub struct Cx<'a, 'b> {
    pub shaper: &'a mut GpuiShaper,
    pub look: &'a WorkLook,
    pub data: &'a Data<'b>,
    pub settings: Settings,
    pub disclosures: &'a mut Disclosures,
    pub state: &'a mut RowState,
    pub now: f64,
    pub out: Out,
    /// Laying out a group's open list: a line's thumbnails keep clear of its scrollbar.
    pub in_list: bool,
}

impl<'a, 'b> Cx<'a, 'b> {
    pub(super) fn item(&self, id: &str) -> Option<&'b Item> {
        self.data.items.get(id)
    }

    fn bot_profile(&self, item: &Item) -> Option<&'b Value> {
        self.data.extra.chats.get(&item.conversation_id)?.get("bot").filter(|b| b.is_object())
    }

    // Older journals gave call cards their own row, including turn actions.
    fn hidden_call_row(&self, row: &WorkRow) -> bool {
        row.entries.is_empty() && row.tail.len() == 1
            && self.item(&row.tail[0].id).is_some_and(|item| item.call.is_some() && self.bot_profile(item).is_none())
    }

    /// How open a disclosure is drawn now (0 closed, 1 open), starting a move when its
    /// state changed since the last frame.
    fn motion(&mut self, key: &str, open: bool) -> f32 {
        let now = self.now;
        let reduced = self.settings.reduced_motion || self.settings.frozen;
        let current = |m: &Move| -> f32 {
            let p = ((now - m.since) / if m.to { 180. } else { 180. }) as f32;
            let e = ease_out(p.clamp(0., 1.));
            let target = if m.to { 1. } else { 0. };
            m.from + (target - m.from) * e
        };
        match self.state.drawn.get(key).copied() {
            None => {
                self.state.drawn.insert(key.to_string(), open);
            }
            Some(was) if was != open => {
                let from = self.state.moves.get(key).map_or(if was { 1. } else { 0. }, |m| current(m));
                self.state.drawn.insert(key.to_string(), open);
                if !reduced {
                    self.state.moves.insert(key.to_string(), Move { from, to: open, since: now });
                }
            }
            _ => {}
        }
        match self.state.moves.get(key) {
            Some(m) => {
                let f = current(m);
                if now - m.since >= 240. {
                    self.state.moves.remove(key);
                    if open { 1. } else { 0. }
                } else {
                    self.out.animating = true;
                    f
                }
            }
            None => {
                if open {
                    1.
                } else {
                    0.
                }
            }
        }
    }

    /// Lays a piece out squeezed to `f` of its height (and faded), from `y`; returns the
    /// height it takes. `pad` is the padding above it that eases with it.
    fn squeezed(&mut self, y: f32, f: f32, pad: f32, build: impl FnOnce(&mut Self, f32) -> f32) -> f32 {
        if f <= 0. {
            return 0.;
        }
        let mark = self.out.mark();
        let h = build(self, y + pad);
        if f >= 1. {
            return pad + h;
        }
        let shown = (pad + h) * f;
        // The content keeps its size and moves with the padding; the box clips it.
        self.out.shift(&mark, 0., -(1. - f) * pad);
        self.out.clip_since(&mark, rect(-10_000., y, 20_000., shown));
        self.out.fade_since(&mark, f);
        shown
    }

    fn fresh(&mut self, id: &str, created: Option<f64>) -> (f32, f32) {
        if !self.state.seen.contains(id) {
            self.state.seen.insert(id.to_string());
            if is_fresh(created, self.settings.view, self.now) && !self.settings.reduced_motion {
                self.state.fresh.insert(id.to_string(), self.now);
            }
        }
        let Some(&since) = self.state.fresh.get(id) else { return (0., 1.) };
        let p = ((self.now - since) / 180.) as f32;
        if p >= 1. || self.settings.frozen {
            return (0., 1.);
        }
        self.out.animating = true;
        let e = ease_out(p.max(0.));
        (6. * (1. - e), e)
    }

    /// How far something that comes in once (an `animation` on mount) has come, 0 to 1 over
    /// `ms` from when it was first drawn; at once in the pictures and with reduced motion.
    fn appear(&mut self, key: &str, ms: f64) -> f32 {
        if self.settings.frozen || self.settings.reduced_motion || self.settings.activity_at.is_some() {
            return 1.;
        }
        let since = *self.state.appeared.entry(key.to_string()).or_insert(self.now);
        let p = ((self.now - since) / ms) as f32;
        if p < 1. {
            self.out.animating = true;
        }
        p.clamp(0., 1.)
    }

    /// Where something kept by `key` is drawn on its way to `to`: where it was drawn last
    /// when `to` changed, moved there over 200 ms ease-out; at once in the pictures and with
    /// reduced motion, and the first time it is drawn.
    fn glide(&mut self, key: &str, to: f32) -> f32 {
        let now = self.now;
        let at = |g: &(f32, f32, f64)| g.0 + (g.1 - g.0) * ease_out((((now - g.2) / 200.) as f32).clamp(0., 1.));
        let instant = self.settings.frozen || self.settings.reduced_motion;
        let x = match self.state.glides.get(key).copied() {
            Some(g) if (g.1 - to).abs() > 0.5 && !instant => {
                let from = at(&g);
                self.state.glides.insert(key.to_string(), (from, to, now));
                from
            }
            Some(g) if !instant => at(&g),
            _ => {
                self.state.glides.insert(key.to_string(), (to, to, now));
                to
            }
        };
        if (x - to).abs() > 0.01 {
            self.out.animating = true;
        }
        x
    }

    pub(super) fn text(&mut self, spans: &[Span], flow: Flow, width: Option<f32>, role: Role) -> Laid1 {
        lay_text(self.shaper, spans, flow, width, role)
    }

    fn elapsed_label(&mut self, text: usize, since: f64, unit: f64) {
        if self.settings.activity_at.is_some() && !self.settings.frozen && since.is_finite() && text < self.out.texts.len() {
            self.out.clocks.push((text, super::out::next_label_change(since, self.now, unit)));
        }
    }

    /// A number that rolls (`NumericText`) at (x, top) on a line of `line`: each character
    /// an inline block of its own, moved, scaled about its centre and faded as the library
    /// moves it; the geometry never sees them (a shadow root). `from`: a value it shows first
    /// and rolls from at once (`AnimatedDiffNumber`'s count up). Returns its width.
    #[allow(clippy::too_many_arguments)]
    fn roll(&mut self, key: &str, value: &str, from: Option<&str>, font: Font, color: Hsla, x: f32, top: f32, line: f32) -> f32 {
        let animate = !self.settings.frozen && !self.settings.reduced_motion && self.settings.activity_at.is_none();
        let now = self.now;
        let st = St::new(font, Some(line), color);
        let shaper = &mut *self.shaper;
        let mut widths: HashMap<String, f32> = HashMap::new();
        let mut width = |t: &str| *widths.entry(t.to_string()).or_insert_with(|| lay_text(shaper, &[span(t, font, color, "", &st)], Flow::one_line(line, font), None, Role::Marker).width);
        let roll = self.state.rolls.entry(key.to_string()).or_default();
        if let Some(from) = from
            && roll.value().is_empty()
            && animate
        {
            roll.update(from, now, false, &mut width);
        }
        roll.update(value, now, animate, &mut width);
        let shown = roll.shown(now, font.size, &mut width);
        let moving = roll.moving(now);
        let total = super::numeric::graphemes_width(value, &mut width);
        drop(width);
        if moving {
            self.out.ambient_every(super::out::AMBIENT_MS);
        }
        for s in shown {
            let w = lay_text(self.shaper, &[span(s.text.clone(), font, color, "", &st)], Flow::one_line(line, font), None, Role::Marker).width;
            let f = Font { size: moving_size(font.size * s.scale), ..font };
            let laid = lay_text(self.shaper, &[span(s.text.clone(), f, color, "", &st)], Flow::one_line(line * s.scale, f), None, Role::Marker);
            let (cx, cy) = (x + s.x + w / 2., top + line / 2. + s.dy);
            let mark = self.out.mark();
            self.out.text(laid, cx - w * s.scale / 2., cy - line * s.scale / 2., Vec::new());
            if s.alpha < 1. {
                self.out.fade_since(&mark, s.alpha.max(0.));
            }
        }
        total
    }
}

/// A text size that an animation moves (a number rolling, the run's glyph breathing), to the
/// nearest quarter point. Every size text is drawn at is a font CoreText makes and glyphs the
/// window rasterizes and keeps for good: at a new size each frame, a session of work grew the
/// shell's glyph textures by gigabytes (docs/shell.md, «Quanto costa»). A quarter point is half
/// a pixel on a Retina screen, too fine to see step.
pub fn moving_size(size: f32) -> f32 {
    (size * 4.).round() / 4.
}

// ── A row ────────────────────────────────────────────────────────────────────────────────

/// A transcript row: a work row, or a person's questionnaire (`QuestionSummary`); a
/// person's message is the prototype's bubble.
pub fn row(cx: &mut Cx, row: &TranscriptRow, place: Option<RowPlace>) -> f32 {
    if cx.state.born.is_none() {
        cx.state.born = Some(cx.now);
    }
    match row {
        TranscriptRow::Work(work) => work_row(cx, work, place.unwrap_or(RowPlace { last_segment: true, latest: false, partial: false, edge: true }), true),
        TranscriptRow::Messages(band) => super::cards::band(cx, &band.ids, band.direction, 0.),
        TranscriptRow::User { id } => match cx.item(id).and_then(|i| i.questionnaire.as_ref()) {
            Some(q) => question_summary(cx, q),
            // The native list's (marked): a message with a Bot where the person's would stand
            // (`.user-turn-pin > .bot-line { margin: 0 0 22px; padding: 12px 16px 0 }`), the
            // run's line without its own 4px above and 20px below.
            None => match cx.item(id).and_then(|i| i.rest.get("botMessage").filter(|m| !m.is_null()).map(|m| (i, m))) {
                Some((item, m)) => {
                    let w = cx.out.width - 32.;
                    bot_line(cx, item, m, 12. - 4., 16., w) - 4. - 20. + 12. + 22.
                }
                None => 0.,
            },
        },
    }
}

/// A piece of a work row, for a list that places a row's pieces apart and lays its answers
/// out as its own pieces of prose (the native list, marked: `codex/ccui-tl-list`).
#[derive(Clone, Debug, PartialEq)]
pub enum Piece {
    /// The open views: these entries one under the other, 19px apart (the row's first piece
    /// also has the window's note above it).
    Entries { ids: Vec<String>, first: bool },
    /// Compatta: the run's header, its rule and its folded body (no answer, no actions).
    Section,
    /// Compatta: an entry of the answer that is not prose (a plan card).
    Tail(String),
    /// The live row, the 19px above it included.
    Footer,
    /// The turn's actions, the 16px above them included.
    Actions { answer: Vec<String>, latest: bool },
}

/// Lays a piece of a work row out: what `work_row` draws of it, from y = 0, without the row's
/// 22px at its end.
pub fn piece(cx: &mut Cx, row: &WorkRow, place: RowPlace, piece: &Piece) -> f32 {
    if cx.hidden_call_row(row) {
        return 0.;
    }
    if cx.state.born.is_none() {
        cx.state.born = Some(cx.now);
    }
    let turn = cx.data.turns.get(&row.run_id);
    let live = turn.is_some_and(|t| t.status == TurnStatus::Running);
    // An answer folded away at its run's end is not laid out again: what was kept of it goes here.
    if !live && !cx.state.streamed.is_empty() {
        cx.state.streamed.clear();
    }
    let width = cx.out.width;
    match piece {
        Piece::Entries { ids, first } => {
            let mut y = 0.;
            if *first && place.partial && !row.entries.is_empty() {
                y += window_note(cx, y);
            }
            let entries: Vec<&WorkEntry> = row.entries.iter().chain(&row.tail).filter(|e| ids.contains(&e.id)).collect();
            y + entries_flow(cx, &entries, live, y, width, cx.settings.view)
        }
        Piece::Section => {
            let section = WorkRow { tail: Vec::new(), ..row.clone() };
            (work_row(cx, &section, place, false) - ROW_BOTTOM).max(0.)
        }
        Piece::Tail(id) => match row.tail.iter().find(|e| e.id == *id) {
            Some(e) => entry(cx, e, live, 0., width, TranscriptView::Compact, false),
            None => 0.,
        },
        Piece::Footer => match turn {
            Some(t) => run_footer(cx, t, 0.),
            None => 0.,
        },
        Piece::Actions { answer, latest } => match turn {
            Some(t) => {
                let h = diff_card(cx, t, 0.);
                let h = h + turn_actions(cx, t, answer, *latest, h);
                h + if *latest { agents_status(cx, h) } else { 0. }
            }
            None => 0.,
        },
    }
}

/// A work row; `ends`: with what follows the run's last segment (its actions, its live row, what
/// is still at work), which the list's run section leaves to pieces of their own.
fn work_row(cx: &mut Cx, row: &WorkRow, place: RowPlace, ends: bool) -> f32 {
    if cx.hidden_call_row(row) {
        return 0.;
    }
    let turn = cx.data.turns.get(&row.run_id);
    let fallback = work_fallback(row, turn);
    // A segment the run's bands split off opens and closes with its header (`fold`).
    let expanded = cx.disclosures.resolve(row.disclosure_key(), &[], fallback);
    // «Thinking» and the live row only at the run's true end (§7 r: a window cut before it is not).
    let shape = cadrega_transcript::disclosure::work_log_shape_at(row, turn, cx.settings.view, expanded, cx.now, place.edge);
    let place = RowPlace { last_segment: place.last_segment && ends, edge: place.edge && ends, ..place };
    if !shape.flow && !shape.eligible && !row.continuation && row.voice.is_none() && !cx.settings.frozen {
        cx.out.header_at = cadrega_transcript::disclosure::eligible_again_in(turn.filter(|t| !t.legacy), cx.now)
            .map(|delay| cx.now + delay);
    }
    let width = cx.out.width;
    let live = shape.live;
    let has_work = !row.entries.is_empty();
    let mut y = 0.;
    if shape.flow {
        if place.partial && has_work {
            y += window_note(cx, y);
        }
        let entries: Vec<&WorkEntry> = row.entries.iter().chain(&row.tail).collect();
        y += entries_flow(cx, &entries, live, y, width, cx.settings.view);
        if place.edge && live
            && let Some(t) = turn
        {
            y += run_footer(cx, t, y);
        }
        if place.last_segment
            && let Some(t) = turn
            && t.status != TurnStatus::Running
        {
            let answer: Vec<String> = if row.tail.is_empty() { row.answer.clone().unwrap_or_default() } else { row.tail.iter().flat_map(|e| e.ids.clone()).collect() };
            y += diff_card(cx, t, y);
            y += turn_actions(cx, t, &answer, place.latest, y);
        }
        if place.last_segment && place.latest && !live && turn.is_some() {
            y += agents_status(cx, y);
        }
        return y + ROW_BOTTOM;
    }
    // Compatta: the run's header and its rule, the folded body, the final answer.
    let intro = *cx.state.intro.get_or_insert((live && cx.settings.activity_at.is_none(), cx.now));
    if shape.eligible {
        let clock = clock_label(row, turn, cx.now);
        let st = St::new(BODY, Some(BODY_LINE), cx.look.verb).ws("nowrap");
        let spans = [span(clock.0.clone(), BODY, cx.look.verb, "cadrega-run-work-section__title", &st), span(clock.1.clone(), BODY.tnum(), cx.look.verb, "work-clock", &st)];
        let chevron = if shape.foldable { 8. + 15. } else { 0. };
        let laid = cx.text(&spans, Flow::one_line(BODY_LINE, BODY).ellipsis(), Some(width - 2. * INSET - chevron), Role::Block);
        let w = laid.width;
        let header_at = cx.out.blocks.len();
        let t = cx.out.text(laid, INSET, y, Vec::new());
        cx.out.text_block("cadrega-run-work-section__title", rect(INSET, y, w, BODY_LINE), st.clone(), t);
        let since = match &row.voice {
            Some(voice) => voice.since.filter(|_| voice.state == VoiceState::Active),
            None => turn.filter(|t| t.status == TurnStatus::Running && t.ended_at.is_none()).map(|t| t.started_at),
        };
        if let Some(since) = since { cx.elapsed_label(t, since, 1000.); }
        if shape.foldable {
            cx.out.icon(rect(INSET + w + 8., y + 6.5, 15., 15.), if shape.open { "down" } else { "right" }, cx.look.verb, St::new(BODY, Some(BODY_LINE), cx.look.verb).align("left"));
            let h = cx.out.hit(rect(0., y, width, BODY_LINE), HitKind::Toggle { key: row.disclosure_key().to_string(), aliases: Vec::new(), open: shape.open }, true);
            let look = cx.look;
            cx.out.focusable(h, "cadrega-run-work-section__header", Ring::Outline { width: 1., offset: 2., color: look.focus_button, radius: 0. }, header_at, St::new(BODY, Some(BODY_LINE), look.verb).align("left").pad([0., INSET, 0., INSET]));
        }
        y += BODY_LINE;
        // `.work-turn .cadrega-run-work-section__rule { margin: 9px 16px 0 }`.
        y += 9.;
        let r = rect(INSET, y, width - 2. * INSET, 1.);
        let since = intro.1;
        let intro_on = intro.0 && cx.settings.activity_at.is_none() && !cx.settings.frozen && !cx.settings.reduced_motion && cx.now - since < 900.;
        if intro_on {
            cx.out.animating = true;
        }
        cx.out.op(Paint::Rule { rect: r, base: cx.look.border, shine: cx.look.rule_shine, intro: intro_on });
        cx.out.block("cadrega-run-work-section__rule", r, St::new(Font::sans(16.), Some(normal(16.)), cx.look.ink).bg(Some(cx.look.border)).radius(999.));
        y += 1.;
    }
    if place.partial && has_work {
        y += window_note(cx, y);
    }
    let f = cx.motion(&format!("body:{}", row.id), shape.body);
    let thinking = shape.thinking;
    y += cx.squeezed(y, f, 0., |cx, top| {
        let mut h = GAP;
        let mut first = true;
        if thinking {
            h += thinking_placeholder(cx, top + h);
            first = false;
        }
        for e in &row.entries {
            let at = top + h + if first { 0. } else { GAP };
            let eh = entry(cx, e, live, at, width, TranscriptView::Compact, false);
            if eh > 0. {
                h = at - top + eh;
                first = false;
            }
        }
        h
    });
    if !row.tail.is_empty() {
        y += GAP;
        let mut first = true;
        for e in &row.tail {
            let at = y + if first { 0. } else { GAP };
            let eh = entry(cx, e, live, at, width, TranscriptView::Compact, false);
            if eh > 0. {
                y = at + eh;
                first = false;
            }
        }
    }
    if place.last_segment
        && let Some(t) = turn
        && t.status != TurnStatus::Running
    {
        let answer: Vec<String> = if row.tail.is_empty() { row.answer.clone().unwrap_or_default() } else { row.tail.iter().flat_map(|e| e.ids.clone()).collect() };
        y += diff_card(cx, t, y);
        y += turn_actions(cx, t, &answer, place.latest, y);
    }
    if place.edge && place.latest && shape.waiting
        && let Some(t) = turn
    {
        y += run_footer(cx, t, y);
    }
    if place.last_segment && place.latest && !live && turn.is_some() {
        y += agents_status(cx, y);
    }
    y + ROW_BOTTOM
}

/// "Worked for 37s": the label and the clock (WorkLog's `Clock`, `VoiceClock`).
fn clock_label(row: &WorkRow, turn: Option<&Turn>, now: f64) -> (String, String) {
    if let Some(voice) = &row.voice {
        let active = voice.state == VoiceState::Active;
        let end = if active { Some(now) } else { voice.until };
        let label = if active {
            cadrega_i18n::t("shell.timeline.workingFor")
        } else if voice.state == VoiceState::Stopped {
            cadrega_i18n::t("shell.timeline.interruptedAfter")
        } else {
            cadrega_i18n::t("shell.timeline.workedFor")
        };
        return match (voice.since, end) {
            (Some(since), Some(end)) => (format!("{label} "), format_duration(end - since)),
            _ => ((if active { cadrega_i18n::t("shell.timeline.working") } else { cadrega_i18n::t("shell.timeline.worked") }).to_string(), String::new()),
        };
    }
    let Some(duration) = work_duration(turn, now) else { return (cadrega_i18n::t("shell.timeline.workDetailsDurationUnavailable").into(), String::new()) };
    let label = match turn.map(|t| t.status) {
        Some(TurnStatus::Running) => {
            if turn.and_then(|t| t.phase) == Some(TurnPhase::WaitingForAgents) {
                cadrega_i18n::t("shell.timeline.waiting")
            } else {
                cadrega_i18n::t("shell.timeline.workingFor")
            }
        }
        Some(TurnStatus::Interrupted) => cadrega_i18n::t("shell.timeline.interruptedAfter"),
        Some(TurnStatus::Failed) => cadrega_i18n::t("shell.timeline.failedAfter"),
        _ => cadrega_i18n::t("shell.timeline.workedFor"),
    };
    (format!("{label} "), duration)
}

/// "Counts refer to loaded activity" (`.work-turn .work-window-note`): 13px, 6px above.
fn window_note(cx: &mut Cx, y: f32) -> f32 {
    let font = Font::sans(13.);
    let st = St::new(font, Some(normal(13.)), cx.look.muted_work).pad([6., INSET, 0., INSET]);
    let laid = cx.text(&[span(cadrega_i18n::t("shell.timeline.countsReferToLoadedActivity"), font, cx.look.muted_work, "work-window-note", &st)], Flow::wrapping(normal(13.), font, Wrap::Normal), Some(cx.out.width - 2. * INSET), Role::Block);
    let h = laid.height();
    let t = cx.out.text(laid, INSET, y + 6., Vec::new());
    cx.out.text_block("work-window-note", rect(0., y, cx.out.width, h + 6.), st, t);
    h + 6.
}

/// "Thinking" before anything has come (`.work-thinking-placeholder`), shimmering.
fn thinking_placeholder(cx: &mut Cx, y: f32) -> f32 {
    let st = St::new(BODY, Some(BODY_LINE), cx.look.verb).pad([0., INSET, 0., INSET]);
    let laid = cx.text(&[span(cadrega_i18n::t("shell.timeline.thinking"), BODY, cx.look.verb, "work-shimmer", &st)], Flow::one_line(BODY_LINE, BODY), None, Role::Block);
    let w = laid.width;
    let len = laid.para.text.len();
    let shimmer = Shimmer { range: 0..len, x: 0., w, base: cx.look.shimmer_base, shine: cx.look.shimmer_shine, band: 0.15 };
    let t = cx.out.text(laid, INSET, y, vec![shimmer]);
    cx.out.text_block("work-thinking-placeholder", rect(0., y, cx.out.width, BODY_LINE), st, t);
    BODY_LINE
}

/// The open views' list: every entry, thoughts where they were thought, 19px apart.
fn entries_flow(cx: &mut Cx, entries: &[&WorkEntry], live: bool, top: f32, width: f32, view: TranscriptView) -> f32 {
    let mut h = 0.;
    let mut first = true;
    for e in entries {
        let at = top + h + if first { 0. } else { GAP };
        let eh = entry(cx, e, live, at, width, view, false);
        if eh > 0. {
            h = at - top + eh;
            first = false;
        }
    }
    h
}

/// One entry: agents on one line, a record, a group, or (Dettagliata) its records one by one.
fn entry(cx: &mut Cx, e: &WorkEntry, live: bool, y: f32, width: f32, view: TranscriptView, groups_open: bool) -> f32 {
    match entry_shape(e, view) {
        EntryShape::Agents => agents_row(cx, e, y, width),
        EntryShape::Item => match cx.item(&e.id) {
            Some(item) => work_item(cx, item, live, e.approvals.get(&e.id).map(Vec::as_slice).unwrap_or(&[]), y, INSET, width - 2. * INSET, view),
            None => 0.,
        },
        EntryShape::Items => {
            let mut h = 0.;
            let mut first = true;
            for id in &e.ids {
                let Some(item) = cx.item(id) else { continue };
                let at = y + h + if first { 0. } else { GAP };
                let eh = work_item(cx, item, live, e.approvals.get(id).map(Vec::as_slice).unwrap_or(&[]), at, INSET, width - 2. * INSET, view);
                if eh > 0. {
                    h = at - y + eh;
                    first = false;
                }
            }
            h
        }
        EntryShape::Group => group(cx, e, live, y, width, view, groups_open),
    }
}

// ── A record ─────────────────────────────────────────────────────────────────────────────

/// A record (`WorkItem`): its line and, open, its card; or prose, a plan, a notice, a
/// thought in the open views. `x`, `w`: its content box (the article's padding inside).
#[allow(clippy::too_many_arguments)]
fn work_item(cx: &mut Cx, item: &Item, live: bool, approvals: &[String], y: f32, x: f32, w: f32, view: TranscriptView) -> f32 {
    let d = item_disclosure(item, view);
    let open = cx.disclosures.resolve(&d.key, &d.aliases, d.fallback);
    let shape = work_item_shape(item, live, view, open);
    let mark = cx.out.mark();
    let (dy, alpha) = cx.fresh(&item.id, item.created_at);
    let h = if shape.flow_thought {
        flow_thought(cx, item, y, x - INSET, w + 2. * INSET)
    } else {
        let mut top = y;
        if let Some(agent) = &item.agent {
            top += agent_label(cx, agent, top, x, w);
        }
        top - y
            + match shape.body {
                ItemBody::Questions => asking_questions(cx, item, top, x),
                ItemBody::Prose => prose(cx, item, top, x, w),
                ItemBody::Plan => plan_card(cx, item, top, x, w),
                ItemBody::BotMessage => match item.rest.get("botMessage") {
                    Some(m) => bot_line(cx, item, m, top, x, w),
                    None => notice(cx, item, top, x, w),
                },
                ItemBody::Call => match (&item.call, cx.bot_profile(item)) {
                    (Some(call), Some(bot)) => call_row(cx, bot, call, top, x, w),
                    _ => 0.,
                },
                ItemBody::Notice => notice(cx, item, top, x, w),
                ItemBody::Tool => tool(cx, item, &shape, open, approvals, top, x, w, view),
            }
    };
    if dy != 0. || alpha < 1. {
        cx.out.rise_since(&mark, dy, alpha);
    }
    h
}

/// "↳ Name · nested" over a record of an agent's lane.
fn agent_label(cx: &mut Cx, agent: &cadrega_core_client::AgentLane, y: f32, x: f32, w: f32) -> f32 {
    let font = Font::sans(13.);
    let text = format!("↳ {}{}", agent.name.clone().unwrap_or_else(|| cadrega_i18n::t("shell.palette.agent").into()), if agent.parent_agent_id.is_some() { cadrega_i18n::t("shell.timeline.nested") } else { "" });
    let st = St::new(font, Some(normal(13.)), cx.look.muted);
    let laid = cx.text(&[span(text, font, cx.look.muted, "work-agent-label", &st)], Flow::wrapping(normal(13.), font, Wrap::Normal), Some(w), Role::Block);
    let h = laid.height();
    let t = cx.out.text(laid, x, y, Vec::new());
    cx.out.text_block("work-agent-label", rect(x, y, w, h), st, t);
    h + 5.
}

fn asking_questions(cx: &mut Cx, item: &Item, y: f32, x: f32) -> f32 {
    let pending = item.questionnaire.as_ref().and_then(|q| q.get("state")).and_then(Value::as_str) == Some("pending");
    let font = Font::sans(16.);
    let color = if pending { cx.look.shimmer_base } else { cx.look.ink };
    let st = St::new(font, Some(normal(16.)), cx.look.ink);
    let laid = cx.text(&[span(if pending { cadrega_i18n::t("shell.timeline.askingQuestions") } else { cadrega_i18n::t("shell.timeline.questionsInterrupted") }, font, color, "span", &st)], Flow::one_line(normal(16.), font), None, Role::Block);
    let (w, h) = (laid.width, laid.height());
    let shimmers = if pending { vec![Shimmer { range: 0..laid.para.text.len(), x: 0., w, base: cx.look.shimmer_base, shine: cx.look.shimmer_shine, band: 0.15 }] } else { Vec::new() };
    let t = cx.out.text(laid, x, y, shimmers);
    cx.out.text_block("span", rect(x, y, w, h), st, t);
    h
}

/// An answer's Markdown (`Prose`): 18px on 30px in `--text`, the margins its lists let
/// through part of its height.
fn prose(cx: &mut Cx, item: &Item, y: f32, x: f32, w: f32) -> f32 {
    let shape = prose_shape(item, &item.text);
    let (laid, escape) = if shape.streaming {
        // While it is written, only its end is read and laid out again.
        let kept = cx.state.streamed.entry(item.id.clone()).or_default();
        markdown_streaming(cx.shaper, &cx.look.md, cx.look.stamp, &item.text, kept, w, 18., 30., cx.look.md.text)
    } else {
        cx.state.streamed.remove(&item.id);
        markdown_at(cx.shaper, &cx.look.md, &[parse(&item.text)], w, 18., 30., cx.look.md.text)
    };
    let h = absorb_markdown(cx, laid, x, y + escape.0);
    let mut total = escape.0 + h + escape.1;
    if shape.truncated {
        let font = Font::sans(10.);
        let st = St::new(font, Some(normal(10.)), cx.look.note);
        let text = cadrega_i18n::tf("shell.timeline.showingTheLatestPortionFull", &[("value", &(item.id).to_string())]);
        let laid = cx.text(&[span(text, font, gpui::rgb(0x8b8274).into(), "truncation", &st)], Flow::wrapping(normal(10.), font, Wrap::Normal), Some(w), Role::Block);
        let lh = laid.height();
        let t = cx.out.text(laid, x, y + total + 8., Vec::new());
        cx.out.text_block("truncation", rect(x, y + total + 8., w, lh), st, t);
        total += 8. + lh;
    }
    total
}

/// The prototype's Markdown, placed at (x, y) in the row: its texts join the row's, its
/// decorations its paint, its blocks its geometry (with the prototype's own looks).
pub(super) fn absorb_markdown(cx: &mut Cx, laid: crate::timeline::layout::Laid<crate::timeline::shaper::Glyphs>, x: f32, y: f32) -> f32 {
    let t0 = cx.out.texts.len();
    let b0 = cx.out.blocks.len();
    for d in laid.decos {
        let mut d = d;
        let r = match &mut d {
            crate::timeline::layout::Deco::Fill { rect, .. } | crate::timeline::layout::Deco::Rule { rect, .. } | crate::timeline::layout::Deco::Check { rect, .. } | crate::timeline::layout::Deco::Surface { rect, .. } => rect,
        };
        r.x += x;
        r.y += y;
        cx.out.op(Paint::Deco(d));
    }
    for mut t in laid.texts {
        t.x += x;
        t.y += y;
        if let Some(c) = &mut t.clip {
            c.x += x;
            c.y += y;
        }
        let index = cx.out.texts.len();
        cx.out.texts.push(t);
        cx.out.metas.push(Meta::default());
        cx.out.op(Paint::Text { index, shimmers: Vec::new(), cut: None, hover: None });
    }
    let parent = cx.out.parent;
    for b in laid.boxes {
        let st = St::new(BODY, None, cx.look.text);
        cx.out.blocks.push(Block {
            role: b.role.to_string(),
            rect: Rect { x: b.rect.x + x, y: b.rect.y + y, ..b.rect },
            parent: b.parent.map(|p| p + b0).or(parent),
            text: b.text.map(|t| t + t0),
            st,
            visible: cx.out.vis == Vis::Always,
            proto: Some(b.look),
            marker: b.marker.map(|m| m + t0),
            shown: None,
            vis: cx.out.vis,
            hover_ink: None,
        });
    }
    laid.height
}

/// A record's line: the verb and what it acted on (or the files it changed, with their
/// counts), a lock when it carries approvals, the chevron; then, open, its card.
#[allow(clippy::too_many_arguments)]
fn tool(cx: &mut Cx, item: &Item, shape: &WorkItemShape, open: bool, approvals: &[String], y: f32, x: f32, w: f32, view: TranscriptView) -> f32 {
    let failed = item.status == ItemStatus::Failed;
    let look = cx.look;
    let toggle_color = if failed { look.failed } else { look.secondary };
    let verb_color = if failed { look.failed } else { look.verb };
    let toggle_st = St::new(BODY, Some(BODY_LINE), toggle_color).align("left");
    let files = file_activity_diffs(item);
    let shimmer = shape.active || shape.thinking;
    let lock = if approvals.is_empty() { 0. } else { 8. + 11. };
    let chevron = if shape.silent { 0. } else { 8. + 15. };
    // The pictures it returned, at the line's end while its details are closed (the native
    // list's, marked): their room goes to the title as they open, and they leave with it.
    let pictures: Vec<&Value> = image_media(item).collect();
    let strip = strip(cx, &pictures);
    let f = cx.motion(&format!("details:{}", item.id), shape.details);
    let room = strip.as_ref().map_or(0., |s| (s.width + STRIP_GAP + if cx.in_list { 10. } else { 0. }) * (1. - f));
    // The leading glyph, when the setting shows them (`body.timeline-icons`): 17px, 8px
    // before the title; a thought has none.
    let lead = if look.icons && item.kind != ItemKind::Reasoning { event_icon(cx, item, x, y, 1.) + 8. } else { 0. };
    let x0 = x;
    let x = x + lead;
    let avail = w - lead - lock - chevron - room;
    let toggle_at = cx.out.blocks.len() - if lead > 0. { 1 } else { 0 };
    let mut title_right;
    let toggle_h;
    if files.is_empty() {
        let st = toggle_st.clone().ws("nowrap");
        let mut spans = vec![span(shape.phrase.verb.clone(), BODY, verb_color, "work-verb", &st)];
        if !shape.phrase.detail.is_empty() {
            spans.push(span(" ", BODY, toggle_color, "work-item-title", &st));
            spans.push(span(shape.phrase.detail.clone(), BODY, look.detail, "work-detail", &st));
        }
        let laid = cx.text(&spans, Flow::one_line(BODY_LINE, BODY).ellipsis(), Some(avail), Role::Block);
        let tw = laid.width;
        let verb_len = shape.phrase.verb.len();
        let verb_w = laid.para.items.iter().filter(|i| i.range.start < verb_len).map(|i| i.width()).sum::<f32>();
        let shimmers = if shimmer { vec![Shimmer { range: 0..verb_len, x: 0., w: verb_w, base: look.shimmer_base, shine: look.shimmer_shine, band: 0.15 }] } else { Vec::new() };
        let t = cx.out.text(laid, x, y, shimmers);
        cx.out.text_block("work-item-title", rect(x, y, tw, BODY_LINE), st, t);
        title_right = x + tw;
        toggle_h = BODY_LINE;
    } else {
        // `.work-file-phrase`: a flex line, wrapping, items on one baseline: the verb, then
        // each file's name and counts 14px apart, then "· failed".
        let st = toggle_st.clone();
        let verb = cx.text(&[span(shape.phrase.verb.clone(), BODY, verb_color, "work-verb", &st)], Flow::one_line(BODY_LINE, BODY), None, Role::Block);
        let vw = verb.width;
        let verb_len = verb.para.text.len();
        let shimmers = if shimmer { vec![Shimmer { range: 0..verb_len, x: 0., w: vw, base: look.shimmer_base, shine: look.shimmer_shine, band: 0.15 }] } else { Vec::new() };
        let mut pieces: Vec<(Laid1, &'static str, St, f32)> = Vec::new();
        for f in &files {
            let name = f.path.rsplit(['/', '\\']).next().unwrap_or(&f.path).to_string();
            let laid = cx.text(&[span(name, BODY, look.detail, "work-detail", &st)], Flow::one_line(BODY_LINE, BODY), None, Role::Block);
            let numbers = f.diff.map(|d| diff_numbers(cx, d.0, d.1));
            let nw = numbers.as_ref().map_or(0., |n| 8. + n.0);
            pieces.push((laid, "work-detail", st.clone().color(look.detail), nw));
            if let Some(n) = numbers {
                // Drawn after the name (below), measured here.
                let _ = n;
            }
        }
        if failed {
            let laid = cx.text(&[span(cadrega_i18n::t("shell.timeline.failed"), BODY, look.failed, "span", &st)], Flow::one_line(BODY_LINE, BODY), None, Role::Block);
            pieces.push((laid, "span", st.clone().color(look.failed), 0.));
        }
        // Place them: the verb, a 6px gap, then the files with 14px between, wrapping.
        // The native list's (marked): the files are one flex item of the line
        // (`.work-event-files`, itself wrapping, rows 6px apart): beside the verb when all of
        // them fit there, else on a line of their own below it, where they wrap.
        let t = cx.out.text(verb, x, y, shimmers);
        cx.out.text_block("work-verb", rect(x, y, vw, BODY_LINE), st.clone().color(verb_color), t);
        let group = pieces.iter().map(|(l, _, _, extra)| l.width + extra).sum::<f32>() + 14. * pieces.len().saturating_sub(1) as f32;
        let beside = vw + 6. + group <= avail;
        let (gx, gw) = if beside { (x + vw + 6., group) } else { (x, group.min(avail)) };
        let mut cx_ = gx;
        let mut line_y = if beside || pieces.is_empty() { y } else { y + BODY_LINE };
        let mut right = if beside { cx_ } else { x + vw };
        let mut first = true;
        for (i, (laid, role, pst, extra)) in pieces.into_iter().enumerate() {
            let pw = laid.width + extra;
            if !first && cx_ + pw > gx + gw + 0.01 {
                line_y += BODY_LINE + 6.;
                cx_ = gx;
            }
            let lw = laid.width;
            let t = cx.out.text(laid, cx_, line_y, Vec::new());
            cx.out.text_block(role, rect(cx_, line_y, lw, BODY_LINE), pst, t);
            if extra > 0.
                && let Some(f) = files.get(i)
                && let Some(d) = f.diff
            {
                let at = cx_ + lw + 8.;
                place_diff_numbers(cx, &format!("diff:{}:{}", item.id, f.path), d.0, d.1, at, line_y);
            }
            cx_ += pw + 14.;
            right = right.max(cx_ - 14.);
            first = false;
        }
        // The title's box: its one line's width, or all the room it has once it wraps.
        title_right = if beside { right } else { x + avail };
        toggle_h = line_y - y + BODY_LINE;
    }
    let icon_st = St::new(BODY, Some(BODY_LINE), toggle_color).align("left");
    let mid = y + toggle_h / 2.;
    // The hit: the whole toggle (the button is the row's width).
    let hit = match shape.press {
        Press::None => None,
        Press::Agent => shape.agent.clone().map(|a| cx.out.hit(rect(x0, y, w, toggle_h), HitKind::Agent(a), true)),
        Press::Toggle => {
            let d = item_disclosure(item, view);
            Some(cx.out.hit(rect(x0, y, w, toggle_h), HitKind::Toggle { key: d.key, aliases: d.aliases, open }, true))
        }
    };
    if let Some(h) = hit {
        cx.out.focusable(h, "work-item-toggle", Ring::Outline { width: 2., offset: 3., color: look.focus_toggle, radius: 0. }, toggle_at, toggle_st.clone());
    }
    if !approvals.is_empty() {
        let r = rect(title_right + 8., mid - 5.5, 11., 11.);
        cx.out.icon(r, "lock", look.muted, icon_st.clone().color(look.muted));
        title_right += 8. + 11.;
    }
    if !shape.silent {
        let r = rect(title_right + 8., mid - 7.5, 15., 15.);
        let mark = cx.out.mark();
        cx.out.icon(r, if open { "down" } else { "right" }, look.muted_work, icon_st.clone().color(look.muted_work));
        if !open && let Some(h) = hit {
            cx.out.vis_since(&mark, Vis::Hover(h), false);
        }
    }
    if let Some(s) = &strip
        && f < 1.
    {
        let end = x0 + w - if cx.in_list { 10. } else { 0. };
        place_strip(cx, &format!("item:{}", item.id), s, std::slice::from_ref(&item.id), end, y, 1. - f);
    }
    let mut h = toggle_h;
    // The card or the thought below the line, eased open and closed (`f`, above).
    let reasoning = item.kind == ItemKind::Reasoning;
    let shape_c = shape.clone();
    let x = x0;
    h += cx.squeezed(y + h, f, 8., |cx, top| {
        let mut hh = 0.;
        if reasoning {
            hh += thought(cx, &shape_c, item, top, x, w);
        } else if view == TranscriptView::Compact {
            // `.work-turn .work-item .activity-details { margin: 8px 0 0 }`.
            hh += 8. + activity_details(cx, item, top + 8., x, w);
        } else {
            // `.work-flow .work-item … > .flow-card { margin-top: 8px }`.
            hh += 8. + tool_card(cx, item, top + 8., x, w);
        }
        for id in approvals {
            if let Some(a) = cx.item(id) {
                hh += 8. + approval_receipt(cx, a, top + hh + 8., x, w);
            }
        }
        hh
    });
    h
}

/// EventIcon: the glyph of a record's kind of activity (`icons/event/`), 17px in the
/// detail's grey, centred on the 28px line; an unknown tool's text mark (▙▚, Menlo at 15px).
/// Returns its width.
fn event_icon(cx: &mut Cx, item: &Item, x: f32, y: f32, alpha: f32) -> f32 {
    let look = cx.look;
    let st = St::new(BODY, Some(BODY_LINE), look.detail).align("left");
    let kind = item.activity.as_ref().map(|a| a.kind.as_str()).unwrap_or("");
    let name = match kind {
        "command" => "terminal",
        "file.read" => "reading",
        "file.change" => {
            let files = item.activity.as_ref().and_then(|a| a.files.as_ref());
            if files.is_some_and(|f| !f.is_empty() && f.iter().all(|f| f.rest.get("operation").and_then(Value::as_str) == Some("delete"))) { "delete" } else { "edit" }
        }
        "image" => "image",
        "mcp" => {
            let is_app = item.activity.as_ref().is_some_and(|a| {
                a.rest.get("server").and_then(Value::as_str).is_some_and(|s| s.starts_with("app_"))
                    || a.rest.get("tool").and_then(Value::as_str).is_some_and(|t| t.starts_with("mcp__app_") || t.starts_with("app_"))
            });
            if is_app { "app" } else { "mcp" }
        }
        "web" | "search" => "search",
        "tool" | "unknown" => {
            let font = Font::mono(Fam::UiMono, 15.);
            let mst = St::new(font, Some(15.), look.detail).ws("pre");
            let laid = cx.text(&[span("▙▚", font, look.detail, "cadrega-unknown-tool-glyph", &mst)], Flow::one_line(15., font), None, Role::Marker);
            let lw = laid.width;
            let mark = cx.out.mark();
            let t = cx.out.text(laid, x + (17. - lw) / 2., y + 6.5, Vec::new());
            cx.out.text_block("cadrega-unknown-tool-glyph", rect(x, y + 6.5, 17., 15.), mst, t);
            cx.out.fade_since(&mark, alpha);
            return 17.;
        }
        _ => "square",
    };
    let mark = cx.out.mark();
    // A live group's glyph: `opacity: 0.92`.
    cx.out.icon(rect(x, y + 5.5, 17., 17.), &format!("event/{name}"), look.detail, st.opacity(alpha));
    cx.out.fade_since(&mark, alpha);
    17.
}

/// `DiffNumbers`: "+3 −2" in the UI font at 16px, tabular, green and red, 6px apart.
fn diff_numbers(cx: &mut Cx, add: u64, del: u64) -> (f32, Laid1, Laid1) {
    let font = Font::sans(16.).tnum();
    let st = St::new(font, Some(19.2), cx.look.additions);
    let a = cx.text(&[span(format!("+{add}"), font, cx.look.additions, "", &st)], Flow::one_line(19.2, font), None, Role::Marker);
    let d = cx.text(&[span(format!("-{del}"), font, cx.look.deletions, "", &st)], Flow::one_line(19.2, font), None, Role::Marker);
    (a.width + 6. + d.width, a, d)
}

/// The counts on the title's baseline (numeric-text's digits are inline blocks on it),
/// counting up from 0 the first time they are drawn (`AnimatedDiffNumber`).
fn place_diff_numbers(cx: &mut Cx, key: &str, add: u64, del: u64, x: f32, line_y: f32) {
    let (_, a, d) = diff_numbers(cx, add, del);
    // The title's baseline in its 28px line, the counts' in theirs.
    let title_base = 20.;
    let aw = a.width;
    let font = Font::sans(16.).tnum();
    let top_a = line_y + title_base - a.baseline();
    let top_d = line_y + title_base - d.baseline();
    let (additions, deletions) = (cx.look.additions, cx.look.deletions);
    cx.roll(&format!("{key}:+"), &format!("+{add}"), Some("+0"), font, additions, x, top_a, 19.2);
    cx.roll(&format!("{key}:-"), &format!("-{del}"), Some("-0"), font, deletions, x + aw + 6., top_d, 19.2);
}

/// A thought, open in Compatta (`.work-reasoning-text`): 16px on 1.55 behind a rule; a live
/// one's last five lines, the oldest fading.
fn thought(cx: &mut Cx, shape: &WorkItemShape, item: &Item, y: f32, x: f32, w: f32) -> f32 {
    let font = Font::sans(16.);
    let line = 24.8;
    let st = St::new(font, Some(line), cx.look.detail).pad([0., 0., 0., 15.]).border([0., 0., 0., 1.], cx.look.border).ws("pre-wrap");
    let laid = cx.text(&[span(shape.thought.clone(), font, cx.look.detail, "work-reasoning-text", &st)], Flow::wrapping(line, font, Wrap::PreWrap), Some(w - 16.), Role::Block);
    let full = laid.height();
    let max = if shape.preview { line * 5. } else { 360. };
    let h = full.min(max);
    // Open, a long thought scrolls in its 360px (`overflow: auto`); a preview does not.
    let key = format!("thought:{}", item.id);
    let scroll = if shape.preview { 0. } else { scroller(cx, &key, full, h, false) };
    cx.out.op(Paint::Quad { rect: rect(x, y, 1., h), fill: cx.look.border, radius: 0., border: [0.; 4], border_color: cx.look.border });
    let mark = cx.out.mark();
    // A preview is laid out from the bottom: the newest line stays in sight.
    let shift = if shape.preview { h - full } else { -scroll };
    let t = cx.out.text(laid, x + 16., y + shift, Vec::new());
    cx.out.clip_since(&mark, rect(x, y, w, h));
    if shape.preview {
        // `mask-image: linear-gradient(to bottom, transparent, #000 1.6em)`.
        cx.out.op(Paint::Gradient { rect: rect(x + 1., y, w - 1., 25.6), stops: vec![(cx.look.ground, 0.), (Hsla { a: 0., ..cx.look.ground }, 1.)], radius: [0.; 4] });
    }
    cx.out.text_block("work-reasoning-text", rect(x, y, w, h), st, t);
    if !shape.preview && full > h {
        cx.out.hit(rect(x, y, w, h), HitKind::Scroll(key), false);
    }
    h
}

/// Where a scroller of the row is, with `full` of content in `shown` (`overflow: auto`). One
/// that follows its end (a tool's output, as TranscriptFlow's `Output`) goes there when first
/// drawn and whenever its content grows; otherwise it stays where the fingers left it. What it
/// can travel is kept for the wheel (`super::scroll`).
fn scroller(cx: &mut Cx, key: &str, full: f32, shown: f32, follows: bool) -> f32 {
    let reach = (full - shown).max(0.);
    let was = cx.state.reach.insert(key.to_string(), reach);
    let following = follows && *cx.state.follow.get(key).unwrap_or(&true);
    let at = match cx.state.scroll.get(key) {
        Some(_) if following && was.is_none_or(|was| reach > was + 0.5) => reach,
        Some(at) => at.clamp(0., reach),
        None if follows => reach,
        None => 0.,
    };
    cx.state.scroll.insert(key.to_string(), at);
    at
}

/// A thought in the open views (`FlowThought`): the turn's own words, 17px on 28px, grey.
fn flow_thought(cx: &mut Cx, item: &Item, y: f32, x: f32, w: f32) -> f32 {
    let text = thought_text(item);
    if js_blank(&text) {
        return 0.;
    }
    let font = Font::sans(17.);
    let st = St::new(font, Some(BODY_LINE), cx.look.thought).pad([0., INSET, 0., INSET]).ws("pre-wrap");
    let laid = cx.text(&[span(text, font, cx.look.thought, "flow-thought", &st)], Flow::wrapping(BODY_LINE, font, Wrap::PreWrap), Some(w - 2. * INSET), Role::Block);
    let h = laid.height();
    let t = cx.out.text(laid, x + INSET, y, Vec::new());
    cx.out.text_block("flow-thought", rect(x, y, w, h), st, t);
    h
}

fn js_blank(s: &str) -> bool {
    s.chars().all(|c| c.is_whitespace() || c == '\u{feff}')
}

/// `thoughtText`: its reasoning, summary and text parts, or its text.
pub fn thought_text(item: &Item) -> String {
    let joined = item.parts.iter().flatten().filter(|p| ["reasoning", "summary", "text"].contains(&p.kind.as_str())).map(|p| p.text.as_str()).collect::<Vec<_>>().join("\n\n");
    if joined.is_empty() { item.text.clone() } else { joined }
}

/// Voce & Chiamate 3.5 (Vitali's live review, Grok Bot's timeline): the card a call left
/// (`item.call`). Folded, one quiet line centred on the column: the waveform, then «Titolo ·
/// 00:34» (`CallCardMeta::row_words`), a veil under the pointer. Pressed, it opens in place into
/// a card with a hairline round it: the same line as its head with a × on the right, then the
/// call's transcript as bubbles (the person's on the right in the Bot's colour,
/// the voice's on the left on the surface), at most `CALL_BODY_MAX` tall and scrolled past
/// it. Its transcript is read once (`voice.call.get`), «Carico trascrizione…» until it comes. The
/// head or the × fold it back to its line. Open or folded, by call, as the chat's disclosures keep.
pub(crate) const CALL_ROW_H: f32 = 30.;
/// Its open card's head.
const CALL_HEAD_H: f32 = 38.;
/// The tallest an open card's transcript stands before it scrolls.
pub(crate) const CALL_BODY_MAX: f32 = 320.;
/// The disclosure a call's card is kept open under.
pub(crate) fn call_key(call: &str) -> String {
    format!("call:{call}")
}

fn call_row(cx: &mut Cx, bot: &Value, call: &cadrega_core_client::CallCardMeta, y: f32, x: f32, w: f32) -> f32 {
    let look = cx.look;
    let key = call_key(&call.call_id);
    let open = cx.disclosures.initial(&key, &[]).unwrap_or(false);
    let asked = cx.data.extra.calls.contains_key(&call.call_id);
    let hit = HitKind::Call { call: call.call_id.clone(), open, asked };
    let font = Font::sans(13.);
    let st = St::new(font, Some(18.), look.muted);
    let words = call.row_words();
    let glyph = if call.is_video() { "icons/video.svg" } else { "icons/wave.svg" };
    // The line: the glyph and its words, centred in `room` at `top`, `room` wide from `left`.
    let line = |cx: &mut Cx, left: f32, room: f32, top: f32, role: &'static str| -> Rect {
        let laid = cx.text(&[span(words.clone(), font, look.muted, role, &st)], Flow::one_line(18., font).ellipsis(), Some((room - 40.).max(40.)), Role::Block);
        let tw = laid.width.min((room - 40.).max(40.));
        let gw = 14. + 6. + tw;
        let gx = left + ((room - gw) / 2.).max(0.);
        cx.out.op(Paint::Icon { rect: rect(gx, top + 2., 14., 14.), path: glyph.into(), color: look.muted });
        let t = cx.out.text(laid, gx + 20., top, Vec::new());
        cx.out.text_block(role, rect(gx + 20., top, tw, 18.), st.clone(), t);
        rect(gx, top, gw, 18.)
    };
    if !open {
        let b = cx.out.block("call-row", rect(x, y, w, CALL_ROW_H), st.clone().bg(None));
        let parent = cx.out.parent.replace(b);
        let ground = cx.out.ops.len();
        let words_at = line(cx, x, w, y + (CALL_ROW_H - 18.) / 2., "call-row-title");
        // Its veil under the pointer, round the line, 10 on either side.
        let veil = rect(words_at.x - 10., y + 2., words_at.w + 20., CALL_ROW_H - 4.);
        let h = cx.out.hit(veil, hit, true);
        cx.out.ops.insert(ground, Op { paint: Paint::Quad { rect: veil, fill: look.action_hover, radius: veil.h / 2., border: [0.; 4], border_color: look.action_hover }, alpha: cx.out.alpha, clip: cx.out.clip, vis: Vis::Hover(h), dy: 0. });
        cx.out.parent = parent;
        return CALL_ROW_H;
    }
    // Open: a card with a hairline round it, its head, its transcript.
    let border = look.border;
    let b = cx.out.block("call-card", rect(x, y, w, 0.), St::new(Font::sans(14.), Some(20.), look.ink).border([1.; 4], border).radius(16.).bg(None));
    let parent = cx.out.parent.replace(b);
    let ground = cx.out.ops.len();
    line(cx, x + 36., w - 72., y + (CALL_HEAD_H - 18.) / 2., "call-card-title");
    // The head folds it back, and so does its ×.
    cx.out.hit(rect(x, y, w, CALL_HEAD_H), hit.clone(), true);
    let close = rect(x + w - 12. - 24., y + (CALL_HEAD_H - 24.) / 2., 24., 24.);
    let xh = cx.out.hit(close, hit, true);
    cx.out.op(Paint::Quad { rect: close, fill: look.action_hover, radius: 12., border: [0.; 4], border_color: look.action_hover });
    if let Some(op) = cx.out.ops.last_mut() {
        op.vis = Vis::Hover(xh);
    }
    cx.out.op(Paint::Icon { rect: rect(close.x + 5., close.y + 5., 14., 14.), path: "icons/close.svg".into(), color: look.muted });
    let body_y = y + CALL_HEAD_H;
    let (pad, gap) = (12., 8.);
    let inner_x = x + 1. + pad;
    let inner_w = (w - 2. - 2. * pad).max(80.);
    let record = cx.data.extra.calls.get(&call.call_id);
    let said = |text: &str, cx: &mut Cx| -> f32 {
        let small = Font::sans(13.);
        let sst = St::new(small, Some(20.), look.muted);
        let laid = cx.text(&[span(text, small, look.muted, "call-card-note", &sst)], Flow::one_line(20., small).ellipsis(), Some(inner_w), Role::Block);
        let tw = laid.width.min(inner_w);
        let t = cx.out.text(laid, inner_x + (inner_w - tw) / 2., body_y + 4., Vec::new());
        cx.out.text_block("call-card-note", rect(inner_x + (inner_w - tw) / 2., body_y + 4., tw, 20.), sst, t);
        4. + 20. + 14.
    };
    let body = match record {
        None => said(cadrega_i18n::t("shell.timeline.loadingTranscript"), cx),
        Some(v) if v.get("loading").is_some() => said(cadrega_i18n::t("shell.timeline.loadingTranscript"), cx),
        Some(v) if v.get("error").is_some() => said(cadrega_i18n::t("shell.timeline.transcriptUnavailable"), cx),
        Some(v) => {
            let lines = cadrega_core_client::calls::read_call_entries(v);
            if lines.is_empty() {
                said(cadrega_i18n::t("shell.timeline.noTranscriptForThisCall"), cx)
            } else {
                let mine = crate::kit::faces::accent(bot.get("shape").and_then(Value::as_str).unwrap_or(""), bot.get("color").and_then(Value::as_str).unwrap_or(""), look.mode);
                let mine_ink = crate::kit::faces::ink_over(mine);
                let (theirs, theirs_ink) = (look.action_hover, look.ink);
                let bubble_max = (inner_w * 0.78).max(60.);
                let text_font = Font::sans(14.);
                // Laid out first, to know how tall it all is.
                let laid: Vec<(bool, Laid1)> = lines
                    .iter()
                    .map(|e| {
                        let ink = if e.is_user() { mine_ink } else { theirs_ink };
                        let bst = St::new(text_font, Some(20.), ink);
                        (e.is_user(), cx.text(&[span(e.text.trim(), text_font, ink, "call-bubble", &bst)], Flow::wrapping(20., text_font, Wrap::Normal), Some(bubble_max - 24.), Role::Block))
                    })
                    .collect();
                let full: f32 = pad + laid.iter().map(|(_, l)| l.height() + 16.).sum::<f32>() + gap * (laid.len().saturating_sub(1)) as f32 + pad;
                let shown = full.min(CALL_BODY_MAX);
                let scroll_key = format!("{key}:body");
                let scroll = scroller(cx, &scroll_key, full, shown, false);
                let mark = cx.out.mark();
                let mut at = body_y + pad - scroll;
                for (user, l) in laid {
                    let (tw, th) = (l.max_width().min(bubble_max - 24.), l.height());
                    let bw = tw + 24.;
                    let bx = if user { inner_x + inner_w - bw } else { inner_x };
                    let (fill, ink) = if user { (mine, mine_ink) } else { (theirs, theirs_ink) };
                    let bubble = rect(bx, at, bw, th + 16.);
                    cx.out.op(Paint::Quad { rect: bubble, fill, radius: 16_f32.min(bubble.h / 2.), border: [0.; 4], border_color: fill });
                    let t = cx.out.text(l, bx + 12., at + 8., Vec::new());
                    cx.out.text_block(if user { "call-bubble-user" } else { "call-bubble-voice" }, rect(bx + 12., at + 8., tw, th), St::new(text_font, Some(20.), ink), t);
                    at += th + 16. + gap;
                }
                cx.out.clip_since(&mark, rect(x + 1., body_y, w - 2., shown));
                if full > shown {
                    cx.out.hit(rect(x + 1., body_y, w - 2., shown), HitKind::Scroll(scroll_key), false);
                }
                shown
            }
        }
    };
    let h = CALL_HEAD_H + body;
    cx.out.blocks[b].rect.h = h;
    let r = rect(x, y, w, h);
    // The card's ground and its hairline, under everything of it.
    cx.out.ops.insert(ground, Op { paint: Paint::Quad { rect: r, fill: gpui::transparent_black(), radius: 16., border: [1.; 4], border_color: border }, alpha: cx.out.alpha, clip: cx.out.clip, vis: cx.out.vis, dy: 0. });
    cx.out.parent = parent;
    h
}

/// A failure, a notice (`.runtime-notice`): its title in bold, what it said, when it resets.
fn notice(cx: &mut Cx, item: &Item, y: f32, x: f32, w: f32) -> f32 {
    let failed = item.status == ItemStatus::Failed;
    let look = cx.look;
    let color = if failed { look.notice_failed } else { look.notice };
    let rule = if failed { look.notice_failed_rule } else { look.notice_rule };
    let font = Font::sans(12.);
    let line = normal(12.);
    let inner = w - 2. - 30.;
    let st = St::new(font, Some(line), color).pad([12., 15., 12., 15.]).border([0., 0., 0., 2.], rule).radius(5.).bg(None);
    let mark = cx.out.mark();
    let ground = cx.out.ops.len();
    let mut h = 12.;
    let title = cx.text(&[span(item.title.clone(), font.weight(700), color, "strong", &st)], Flow::wrapping(line, font, Wrap::Normal), Some(inner), Role::Block);
    let th = title.height();
    let tt = cx.out.text(title, x + 17., y + h, Vec::new());
    let b = cx.out.text_block("runtime-notice", rect(x, y, w, 0.), st.clone(), tt);
    h += th;
    let parent = cx.out.parent.replace(b);
    // `pre`'s own 12px margins, collapsing with the reset's 6.
    h += 12.;
    let pst = St::new(font, Some(line), color).ws("pre-wrap");
    // Its text and, on «Modello», the session bridge's receipt in words (`item.bridge`).
    let pre = cx.text(&[span(notice_text(item), font, color, "pre", &pst)], Flow::wrapping(line, font, Wrap::PreWrap), Some(inner), Role::Block);
    let ph = pre.height();
    let pt = cx.out.text(pre, x + 17., y + h, Vec::new());
    cx.out.text_block("pre", rect(x + 17., y + h, inner, ph), pst, pt);
    h += ph + 12.;
    if let Some(at) = item.rest.get("failure").and_then(|f| f.get("resetAt")).and_then(Value::as_f64) {
        let rst = St::new(font, Some(line), look.notice);
        let reset = cx.text(&[span(reset_label(at, cx.now), font, look.notice, "runtime-notice-reset", &rst)], Flow::wrapping(line, font, Wrap::Normal), Some(inner), Role::Block);
        let rh = reset.height();
        let rt = cx.out.text(reset, x + 17., y + h, Vec::new());
        cx.out.text_block("runtime-notice-reset", rect(x + 17., y + h, inner, rh), rst, rt);
        h += rh;
    } else {
        h -= 12.;
        h += 12.;
    }
    h += 12.;
    cx.out.parent = parent;
    cx.out.blocks[b].rect.h = h;
    // The ground and the rule under the text.
    let surface = look.notice_ground.clone();
    cx.out.ops.insert(ground, Op { paint: Paint::Surface { rect: rect(x, y, w, h), surface: Box::new(crate::kit::theme::Surface { radius: 5., border: None, ..surface }), corners: crate::kit::style::Corners::Round }, alpha: cx.out.alpha, clip: cx.out.clip, vis: Vis::Always, dy: 0. });
    cx.out.ops.insert(ground + 1, Op { paint: Paint::Quad { rect: rect(x, y, 2., h), fill: rule, radius: 0., border: [0.; 4], border_color: rule }, alpha: cx.out.alpha, clip: Some(intersect(cx.out.clip, rect(x, y, w, h))), vis: Vis::Always, dy: 0. });
    let _ = mark;
    h
}

/// resetLabel.ts: "Resets at 14:55", with the day when it is not today ("ven 14 nov 09:00",
/// the page's locale), and "The limit reset at …" once it has passed.
fn reset_label(at: f64, now: f64) -> String {
    let (h, m, day) = local_time(at);
    let (_, _, today) = local_time(now);
    let when = if day == today { format!("{h:02}:{m:02}") } else { format!("{} {h:02}:{m:02}", local_date(at)) };
    if at <= now { cadrega_i18n::tf("shell.timeline.theLimitResetAt", &[("when", &(when).to_string())]) } else { cadrega_i18n::tf("shell.timeline.resetsAt", &[("when", &(when).to_string())]) }
}

/// A moment's day as `toLocaleDateString(undefined, { weekday: "short", day: "numeric", month:
/// "short" })` writes it in the page's locale (it): "ven 14 nov".
fn local_date(ms: f64) -> String {
    let secs = (ms / 1000.).floor() as libc::time_t;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    unsafe { libc::localtime_r(&secs, &mut tm) };
    format!("{} {} {}", cadrega_sidebar::weekday_short(tm.tm_wday.rem_euclid(7) as usize), tm.tm_mday, cadrega_sidebar::month_short(tm.tm_mon.rem_euclid(12) as usize))
}

/// The local hour, minute and day of a moment (the process's time zone, `TZ`).
pub fn local_time(ms: f64) -> (i32, i32, i32) {
    let secs = (ms / 1000.).floor() as libc::time_t;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    unsafe { libc::localtime_r(&secs, &mut tm) };
    (tm.tm_hour, tm.tm_min, tm.tm_yday + tm.tm_year * 400)
}

// ── Cards (Ragionamento, Dettagliata) ────────────────────────────────────────────────────

/// The name on a card: the provider's tool, or what the activity is (`toolLabel`).
fn tool_label(item: &Item) -> String {
    let a = item.activity.as_ref();
    if let Some(tool) = a.and_then(|a| a.rest.get("tool")).and_then(Value::as_str).filter(|t| !t.is_empty()) {
        return tool.to_string();
    }
    match a.map(|a| a.kind.as_str()) {
        Some("command") => "Shell".into(),
        Some("file.read") => cadrega_i18n::t("shell.timeline.read").into(),
        Some("file.change") => cadrega_i18n::t("shell.menu.edit").into(),
        Some("search") => "Search".into(),
        Some("web") => cadrega_i18n::t("shell.timeline.web").into(),
        Some("mcp") => match a.and_then(|a| a.rest.get("server")).and_then(Value::as_str).filter(|s| !s.is_empty()) {
            Some(server) => format!("{server} · {}", item.title),
            None => item.title.clone(),
        },
        Some("plan") => cadrega_i18n::t("shell.timeline.toDoList").into(),
        _ => {
            if item.title.is_empty() {
                cadrega_i18n::t("shell.timeline.tool").into()
            } else {
                item.title.clone()
            }
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum DiffKind {
    Add,
    Del,
    Hunk,
    Same,
}

struct DiffRow {
    kind: DiffKind,
    n: String,
    text: String,
}

/// `diffRows`: a unified diff with its numbers, or plain text written whole or replaced.
fn diff_rows(text: &str, sign: Option<DiffKind>) -> Vec<DiffRow> {
    let text = text.strip_suffix('\n').unwrap_or(text);
    let lines: Vec<&str> = text.split('\n').collect();
    if let Some(kind) = sign {
        return lines.iter().enumerate().map(|(i, l)| DiffRow { kind, n: (i + 1).to_string(), text: l.to_string() }).collect();
    }
    let (mut old_n, mut new_n, mut numbered) = (0i64, 0i64, false);
    let mut out = Vec::new();
    for line in lines {
        if let Some(rest) = line.strip_prefix("@@ -") {
            let parse = |s: &str| s.split(|c: char| c == ',' || c == ' ').next().and_then(|n| n.parse::<i64>().ok());
            if let Some((old, new)) = rest.split_once(" +")
                && let (Some(o), Some(n)) = (parse(old), parse(new))
                && rest.contains(" @@")
            {
                numbered = true;
                old_n = o;
                new_n = n;
                out.push(DiffRow { kind: DiffKind::Hunk, n: String::new(), text: line.into() });
                continue;
            }
        }
        let at = |n: i64| if numbered { n.to_string() } else { String::new() };
        if line.starts_with("+++") || line.starts_with("---") {
            out.push(DiffRow { kind: DiffKind::Hunk, n: String::new(), text: line.into() });
        } else if let Some(t) = line.strip_prefix('+') {
            out.push(DiffRow { kind: DiffKind::Add, n: at(new_n), text: t.into() });
            new_n += 1;
        } else if let Some(t) = line.strip_prefix('-') {
            out.push(DiffRow { kind: DiffKind::Del, n: at(old_n), text: t.into() });
            old_n += 1;
        } else {
            out.push(DiffRow { kind: DiffKind::Same, n: at(new_n), text: line.strip_prefix(' ').unwrap_or(line).into() });
            new_n += 1;
            old_n += 1;
        }
    }
    out
}

fn truncated(p: &cadrega_core_client::ItemPart) -> bool {
    (p.text.chars().count() as u64) < p.length
}

/// A field inside a card (`.flow-card-command`, `-params`, `.flow-diff`): its ground, edge and
/// corners, 8px in from the card's sides.
fn field(cx: &mut Cx, r: Rect) {
    let s = cx.look.field.clone();
    cx.out.op(Paint::Surface { rect: r, surface: Box::new(s), corners: cx.look.corners });
}

fn field_st(cx: &Cx, color: Hsla, pad: [f32; 4]) -> St {
    let s = &cx.look.field;
    let (bw, bc) = s.border.unwrap_or((1., cx.look.ring));
    let bg = match &s.fill {
        crate::kit::css::Paint::Solid(c) => Some(*c),
        _ => None,
    };
    St::new(MONO, Some(MONO_LINE), color).pad(pad).border([bw; 4], bc).radius(s.radius).bg(bg).ws("pre-wrap")
}

/// An activity's card, open (`ToolCard`).
fn tool_card(cx: &mut Cx, item: &Item, y: f32, x: f32, w: f32) -> f32 {
    let look = cx.look;
    let a = item.activity.as_ref();
    let kind = a.map(|a| a.kind.as_str()).unwrap_or("");
    let running = item.status == ItemStatus::Running;
    let parts = item.parts.clone().unwrap_or_default();
    let input = parts.iter().find(|p| p.kind == "input");
    let outputs: Vec<_> = parts.iter().filter(|p| p.kind == "output").collect();
    let errors: Vec<_> = parts.iter().filter(|p| p.kind == "error").collect();
    let diffs: Vec<_> = parts.iter().filter(|p| p.kind == "diff").collect();
    let patch: Vec<_> = diffs.iter().filter(|p| p.id != "before" && p.id != "after").copied().collect();
    let before = diffs.iter().find(|p| p.id == "before").copied();
    let after = diffs.iter().find(|p| p.id == "after").copied();
    let command = if kind == "command" { a.and_then(|a| a.command.clone()).or_else(|| input.filter(|i| i.format != "json").map(|i| i.text.clone())) } else { None };
    let mut written = None;
    if kind == "file.change" && diffs.is_empty() && input.is_some_and(|i| i.format == "json")
        && let Ok(v) = serde_json::from_str::<Value>(&input.unwrap().text)
        && let Some(c) = v.get("content").and_then(Value::as_str)
    {
        written = Some(c.to_string());
    }
    let steps = if kind == "plan" { plan_of(item).0 } else { None };
    let output = if !outputs.is_empty() {
        outputs.iter().map(|p| p.text.as_str()).filter(|t| !js_blank(t)).collect::<Vec<_>>().join("\n")
    } else if steps.is_some() {
        String::new()
    } else {
        item.text.clone()
    };
    let paths: Vec<String> = a.and_then(|a| a.files.as_ref()).map(|f| f.iter().map(|f| f.path.clone()).collect()).unwrap_or_default();
    let file = kind == "file.change" || kind == "file.read";
    let shown = !patch.is_empty() || before.is_some() || after.is_some() || written.is_some();
    let quiet = kind == "file.change" && shown && item.status != ItemStatus::Failed;
    let named = !patch.is_empty() && patch.iter().all(|p| p.label.is_some());
    let cut = outputs.iter().chain(diffs.iter()).any(|p| truncated(p));
    let exit_code = a.and_then(|a| a.rest.get("exitCode")).and_then(Value::as_i64).filter(|c| *c != 0);

    let card_mark = cx.out.mark();
    let ground = cx.out.ops.len();
    let surface = look.card.clone();
    let inset = surface.inset().max(if surface.border.is_some() || surface.rim.is_some() { 1. } else { 0. });
    let border_w = surface.border.map_or(1., |b| b.0);
    let bg = match &surface.fill {
        crate::kit::css::Paint::Solid(c) => Some(*c),
        _ => None,
    };
    let card_st = St::new(Font::sans(16.), Some(normal(16.)), look.ink).border([border_w; 4], surface.border.map_or(gpui::transparent_black(), |b| b.1)).radius(surface.radius).bg(bg);
    let card = cx.out.block("flow-card", rect(x, y, w, 0.), card_st);
    let parent = cx.out.parent.replace(card);
    let ix = x + border_w;
    let iw = w - 2. * border_w;
    let _ = inset;
    let mut h = border_w;
    // The label: 13px on 18px, 9 12 7.
    {
        let font = Font::sans(13.);
        let st = St::new(font, Some(18.), look.card_label).pad([9., 12., 7., 12.]);
        let laid = cx.text(&[span(tool_label(item), font, look.card_label, "flow-card-label", &st)], Flow::wrapping(18., font, Wrap::Normal), Some(iw - 24.), Role::Block);
        let lh = laid.height();
        let t = cx.out.text(laid, ix + 12., y + h + 9., Vec::new());
        cx.out.text_block("flow-card-label", rect(ix, y + h, iw, lh + 16.), st, t);
        h += lh + 16.;
    }
    if let Some(command) = command {
        let st = field_st(cx, look.command, [9., 11., 9., 11.]);
        let fw = iw - 16.;
        let spans = [span("$ ", MONO, look.prompt, "flow-card-prompt", &st), span(command, MONO, look.command, "flow-card-command", &st)];
        let laid = cx.text(&spans, Flow::wrapping(MONO_LINE, MONO, Wrap::PreWrap), Some(fw - 24.), Role::Block);
        let full = laid.height();
        let content = full.min(240. - 20.);
        let r = rect(ix + 8., y + h, fw, content + 20.);
        // A long command scrolls in its 240px (`overflow: auto`).
        let key = format!("command:{}", item.id);
        let scroll = scroller(cx, &key, full, content, false);
        field(cx, r);
        let mark = cx.out.mark();
        let t = cx.out.text(laid, ix + 8. + 12., y + h + 10. - scroll, Vec::new());
        cx.out.clip_since(&mark, rect(r.x + 1., r.y + 1., r.w - 2., r.h - 2.));
        cx.out.text_block("flow-card-command", r, st, t);
        if full > content {
            cx.out.hit(r, HitKind::Scroll(key), false);
        }
        h += r.h + 8.;
    } else if let Some(input) = input
        && steps.is_none()
        && !(file && !paths.is_empty())
        && !shown
    {
        h += params(cx, &format!("params:{}", item.id), input, y + h, ix, iw);
    }
    if !paths.is_empty() && !named && file {
        h += card_path(cx, &paths.join(", "), y + h, ix, iw);
    }
    if !patch.is_empty() {
        for p in &patch {
            if named && let Some(label) = &p.label {
                h += card_path(cx, label, y + h, ix, iw);
            }
            h += diff(cx, &format!("diff:{}:{}", item.id, p.id), &p.text, None, y + h, ix, iw);
        }
    } else if before.is_some() || after.is_some() {
        if let Some(b) = before.filter(|b| !b.text.is_empty()) {
            h += diff(cx, &format!("diff:{}:{}", item.id, b.id), &b.text, Some(DiffKind::Del), y + h, ix, iw);
        }
        if let Some(a) = after.filter(|a| !a.text.is_empty()) {
            h += diff(cx, &format!("diff:{}:{}", item.id, a.id), &a.text, Some(DiffKind::Add), y + h, ix, iw);
        }
    }
    if let Some(written) = &written {
        h += diff(cx, &format!("diff:{}:written", item.id), written, Some(DiffKind::Add), y + h, ix, iw);
    }
    if let Some(steps) = &steps {
        let live = cx.data.turns.get(&item.run_id).is_some_and(|t| t.status == TurnStatus::Running);
        h += plan_steps(cx, steps, false, y + h, ix, iw, live);
    }
    // `.flow-card-media { padding: 0 12px 10px }`, its list `padding: 8px 12px 0`.
    let media = pictures(cx, item, ix + 24., y + h + 8., iw - 48., true);
    if media > 0. {
        h += 8. + media + 10.;
    }
    if !quiet && !js_blank(&output) {
        h += card_output(cx, &format!("output:{}", item.id), &output, look.output, "flow-card-output", y + h, ix, iw);
    }
    for e in &errors {
        h += card_output(cx, &format!("error:{}:{}", item.id, e.id), &e.text, look.error, "flow-card-error", y + h, ix, iw);
    }
    if cut {
        let font = Font::sans(12.);
        let st = St::new(font, Some(normal(12.)), look.note).pad([0., 12., 8., 12.]);
        let spans = [span(cadrega_i18n::t("shell.timeline.latestPrefix"), font, look.note, "flow-card-note", &st), span(item.id.clone(), Font::mono(Fam::Mono, 12.), look.note, "code", &st), span(".", font, look.note, "flow-card-note", &st)];
        let laid = cx.text(&spans, Flow::wrapping(normal(12.), font, Wrap::Normal), Some(iw - 24.), Role::Block);
        let lh = laid.height();
        let t = cx.out.text(laid, ix + 12., y + h, Vec::new());
        cx.out.text_block("flow-card-note", rect(ix, y + h, iw, lh + 8.), st, t);
        h += lh + 8.;
    }
    if running || exit_code.is_some() {
        let font = Font::sans(13.);
        let color = if running { look.foot } else { look.failed };
        let st = St::new(font, Some(18.), color).pad([7., 12., 8., 12.]).border([1., 0., 0., 0.], look.ring);
        let text = if running { cadrega_i18n::t("shell.timeline.running").to_string() } else { cadrega_i18n::tf("shell.timeline.exitCode", &[("value", &(exit_code.unwrap_or(0)).to_string())]) };
        let laid = cx.text(&[span(text, font, color, if running { "span" } else { "flow-card-foot" }, &st)], Flow::one_line(18., font), None, Role::Block);
        let lw = laid.width;
        let len = laid.para.text.len();
        cx.out.op(Paint::Quad { rect: rect(ix, y + h, iw, 1.), fill: look.ring, radius: 0., border: [0.; 4], border_color: look.ring });
        let shimmers = if running { vec![Shimmer { range: 0..len, x: 0., w: lw, base: look.shimmer_base, shine: look.shimmer_shine, band: 0.15 }] } else { Vec::new() };
        let t = cx.out.text(laid, ix + 12., y + h + 8., shimmers);
        let _ = lw;
        cx.out.text_block("flow-card-foot", rect(ix, y + h, iw, 34.), st.clone(), t);
        h += 34.;
    }
    h += border_w;
    cx.out.parent = parent;
    cx.out.blocks[card].rect.h = h;
    let card_rect = rect(x, y, w, h);
    cx.out.ops.insert(ground, Op { paint: Paint::Surface { rect: card_rect, surface: Box::new(surface), corners: look.corners }, alpha: cx.out.alpha, clip: cx.out.clip, vis: cx.out.vis, dy: 0. });
    // `overflow: hidden` on the card's rounded box.
    cx.out.clip_since(&Mark0 { ops: card_mark.ops + 1, ..card_mark }, rect(x + border_w, y + border_w, w - 2. * border_w, h - 2. * border_w));
    h
}

/// A tool's input as "key: value" lines (`Params`), or as it came.
fn params(cx: &mut Cx, key: &str, input: &cadrega_core_client::ItemPart, y: f32, ix: f32, iw: f32) -> f32 {
    let look = cx.look;
    let st = field_st(cx, look.command, [9., 11., 9., 11.]);
    let fw = iw - 16.;
    let lines: Option<Vec<(String, String)>> = (input.format == "json")
        .then(|| serde_json::from_str::<Value>(&input.text).ok())
        .flatten()
        .and_then(|v| match v {
            Value::Object(map) => Some(
                map.into_iter()
                    .map(|(k, v)| {
                        let text = match v {
                            Value::String(s) => s,
                            other => other.to_string(),
                        };
                        let text = if text.encode_utf16().count() > 4000 { format!("{}…", text.chars().take(4000).collect::<String>()) } else { text };
                        (k, text)
                    })
                    .collect(),
            ),
            _ => None,
        });
    if lines.as_ref().is_some_and(|l| l.is_empty()) {
        return 0.;
    }
    let block_mark = cx.out.mark();
    let ground = cx.out.ops.len();
    let b = cx.out.block("flow-card-params", rect(ix + 8., y, fw, 0.), st.clone());
    let parent = cx.out.parent.replace(b);
    let inner = cx.out.mark();
    let mut h = 10.;
    match lines {
        Some(lines) => {
            for (k, v) in lines {
                let dst = St::new(MONO, Some(MONO_LINE), look.command).ws("pre-wrap");
                let spans = [span(format!("{k}:"), MONO, look.prompt, "flow-card-key", &dst), span(format!(" {v}"), MONO, look.command, "div", &dst)];
                let laid = cx.text(&spans, Flow::wrapping(MONO_LINE, MONO, Wrap::PreWrap), Some(fw - 24.), Role::Block);
                let lh = laid.height();
                let t = cx.out.text(laid, ix + 8. + 12., y + h, Vec::new());
                cx.out.text_block("div", rect(ix + 8. + 12., y + h, fw - 24., lh), dst, t);
                h += lh;
            }
        }
        None => {
            let laid = cx.text(&[span(input.text.clone(), MONO, look.command, "flow-card-params", &st)], Flow::wrapping(MONO_LINE, MONO, Wrap::PreWrap), Some(fw - 24.), Role::Block);
            let lh = laid.height();
            let t = cx.out.text(laid, ix + 8. + 12., y + h, Vec::new());
            cx.out.blocks[b].text = Some(t);
            h += lh;
        }
    }
    let content = (h - 10.).min(220.);
    let total = content + 20.;
    // More than its 240px scrolls (`overflow: auto`).
    let scroll = scroller(cx, key, h - 10., content, false);
    if scroll != 0. {
        cx.out.shift(&inner, 0., -scroll);
    }
    let scrolls = h - 10. > content;
    cx.out.parent = parent;
    cx.out.blocks[b].rect.h = total;
    let r = rect(ix + 8., y, fw, total);
    let s = look.field.clone();
    cx.out.ops.insert(ground, Op { paint: Paint::Surface { rect: r, surface: Box::new(s), corners: look.corners }, alpha: cx.out.alpha, clip: cx.out.clip, vis: cx.out.vis, dy: 0. });
    cx.out.clip_since(&Mark0 { ops: block_mark.ops + 1, ..block_mark }, rect(r.x + 1., r.y + 1., r.w - 2., r.h - 2.));
    if scrolls {
        cx.out.hit(r, HitKind::Scroll(key.to_string()), false);
    }
    total + 8.
}

/// `.flow-card-path`: the file, in the mono at 13px, 12px in, 8px under.
fn card_path(cx: &mut Cx, path: &str, y: f32, ix: f32, iw: f32) -> f32 {
    let st = St::new(MONO, Some(MONO_LINE), cx.look.path).pad([0., 12., 8., 12.]);
    let laid = cx.text(&[span(path, MONO, cx.look.path, "flow-card-path", &st)], Flow::wrapping(MONO_LINE, MONO, Wrap::Normal), Some(iw - 24.), Role::Block);
    let lh = laid.height();
    let t = cx.out.text(laid, ix + 12., y, Vec::new());
    cx.out.text_block("flow-card-path", rect(ix, y, iw, lh + 8.), st, t);
    lh + 8.
}

/// A change line by line (`Diff`): numbers in a 56px gutter, additions and removals tinted.
fn diff(cx: &mut Cx, key: &str, text: &str, sign: Option<DiffKind>, y: f32, ix: f32, iw: f32) -> f32 {
    let look = cx.look;
    let rows = diff_rows(text, sign);
    let fw = iw - 16.;
    let st = field_st(cx, look.ink, [4., 0., 4., 0.]).ws("normal");
    let block_mark = cx.out.mark();
    let ground = cx.out.ops.len();
    let b = cx.out.block("flow-diff", rect(ix + 8., y, fw, 0.), st);
    let parent = cx.out.parent.replace(b);
    let inner = cx.out.mark();
    let rx = ix + 8. + 1.;
    let rw = fw - 2.;
    let mut h = 1. + 4.;
    for row in rows {
        let (color, ncolor, bg) = match row.kind {
            DiffKind::Add => (look.diff_add, look.diff_add_n, Some(look.diff_add_bg)),
            DiffKind::Del => (look.diff_del, look.diff_del_n, Some(look.diff_del_bg)),
            DiffKind::Hunk => (look.diff_n, look.diff_n, None),
            DiffKind::Same => (look.diff_row, look.diff_n, None),
        };
        let n = format!("{}{}", match row.kind {
            DiffKind::Add => "+",
            DiffKind::Del => "−",
            _ => "",
        }, if row.n.is_empty() { String::new() } else { format!(" {}", row.n) });
        let tst = St::new(MONO, Some(MONO_LINE), color).pad([0., 12., 0., 0.]).ws("pre-wrap");
        let text = if row.text.is_empty() { " ".to_string() } else { row.text.clone() };
        let laid = cx.text(&[span(text.clone(), MONO, color, "flow-diff-text", &tst)], Flow::wrapping(MONO_LINE, MONO, Wrap::PreWrap), Some(rw - 56. - 12.), Role::Block);
        let lh = laid.height();
        let row_parent = if let Some(bg) = bg {
            cx.out.op(Paint::Quad { rect: rect(rx, y + h, rw, lh), fill: bg, radius: 0., border: [0.; 4], border_color: bg });
            let rb = cx.out.block("flow-diff-row", rect(rx, y + h, rw, lh), St::new(MONO, Some(MONO_LINE), color).bg(Some(bg)));
            cx.out.parent.replace(rb)
        } else {
            cx.out.parent
        };
        if !n.is_empty() {
            let nst = St::new(MONO.tnum(), Some(MONO_LINE), ncolor).pad([0., 10., 0., 0.]).align("right");
            let nl = cx.text(&[span(n, MONO, ncolor, "flow-diff-n", &nst)], Flow::one_line(MONO_LINE, MONO), None, Role::Marker);
            let nw = nl.width;
            let t = cx.out.text(nl, rx + 56. - 10. - nw, y + h, Vec::new());
            // The gutter is the row's grid cell: as tall as its wrapped text.
            cx.out.text_block("flow-diff-n", rect(rx, y + h, 56., lh), nst, t);
        }
        let t = cx.out.text(laid, rx + 56., y + h, Vec::new());
        if !js_blank(&text) {
            cx.out.text_block("flow-diff-text", rect(rx + 56., y + h, rw - 56., lh), tst, t);
        }
        cx.out.parent = row_parent;
        if bg.is_some() {
            cx.out.parent = Some(b);
        }
        h += lh;
    }
    h += 4. + 1.;
    let max = (440f32).min(cx.settings.viewport * 0.58).max(0.);
    let total = h.min(max.max(0.)).max(if max <= 0. { h } else { 0. });
    let total = if cx.settings.viewport <= 0. { h } else { total };
    // A change longer than its box scrolls in it (`overflow: auto`): before, only its first
    // lines could be read.
    let scroll = scroller(cx, key, h, total, false);
    if scroll != 0. {
        cx.out.shift(&inner, 0., -scroll);
    }
    cx.out.parent = parent;
    cx.out.blocks[b].rect.h = total;
    let r = rect(ix + 8., y, fw, total);
    let s = look.field.clone();
    cx.out.ops.insert(ground, Op { paint: Paint::Surface { rect: r, surface: Box::new(s), corners: look.corners }, alpha: cx.out.alpha, clip: cx.out.clip, vis: cx.out.vis, dy: 0. });
    cx.out.clip_since(&Mark0 { ops: block_mark.ops + 1, ..block_mark }, rect(r.x + 1., r.y + 1., r.w - 2., r.h - 2.));
    if h > total {
        cx.out.hit(r, HitKind::Scroll(key.to_string()), false);
    }
    total + 8.
}

/// What a tool printed (`Output`), following its last line: at most 360px, scrolled to
/// its end, as the page scrolls it on every new line.
#[allow(clippy::too_many_arguments)]
fn card_output(cx: &mut Cx, key: &str, text: &str, color: Hsla, role: &'static str, y: f32, ix: f32, iw: f32) -> f32 {
    let st = St::new(MONO, Some(MONO_LINE), color).pad([2., 12., 10., 12.]).ws("pre-wrap");
    let laid = cx.text(&[span(text, MONO, color, role, &st)], Flow::wrapping(MONO_LINE, MONO, Wrap::PreWrap), Some(iw - 24.), Role::Block);
    let full = laid.height() + 12.;
    let h = full.min(360.);
    let max_scroll = full - h;
    let scroll = scroller(cx, key, full, h, true);
    let mark = cx.out.mark();
    let t = cx.out.text(laid, ix + 12., y + 2. - scroll, Vec::new());
    cx.out.clip_since(&mark, rect(ix, y, iw, h));
    cx.out.text_block(role, rect(ix, y, iw, h), st, t);
    if max_scroll > 0. {
        cx.out.hit(rect(ix, y, iw, h), HitKind::Scroll(key.to_string()), false);
    }
    h
}

/// `planOf`: a to-do list's steps from its JSON part, or its Markdown.
pub fn plan_of(item: &Item) -> (Option<Vec<Value>>, String) {
    let parts: Vec<_> = item.parts.iter().flatten().filter(|p| p.kind == "plan").collect();
    for p in &parts {
        if p.format != "json" {
            continue;
        }
        if let Ok(v) = serde_json::from_str::<Value>(&p.text) {
            let steps = match &v {
                Value::Array(a) => Some(a.clone()),
                Value::Object(o) => o.get("plan").or_else(|| o.get("steps")).and_then(Value::as_array).cloned(),
                _ => None,
            };
            if let Some(steps) = steps {
                return (Some(steps), String::new());
            }
        }
    }
    let md = parts.iter().map(|p| p.text.as_str()).collect::<Vec<_>>().join("\n\n");
    (None, if md.is_empty() { item.text.clone() } else { md })
}

/// `stepState`: the four states a card knows.
fn step_state(status: &str) -> &'static str {
    let s = status.to_ascii_lowercase();
    if ["done", "complete", "completed"].contains(&s.as_str()) {
        "completed"
    } else if ["in_progress", "inprogress", "running", "active"].contains(&s.as_str()) {
        "running"
    } else if ["failed", "error", "canceled", "cancelled", "skipped"].contains(&s.as_str()) {
        "failed"
    } else {
        "idle"
    }
}

/// A to-do list (`.plan-steps`, plan-marks.css): a 16px column of marks, 9px, the step; 4px
/// between. The step at work in the text's ink, those to do in the verb's grey, those done
/// quieter (in the live row's card `look.checklist_inks`, a touch crisper and a touch quieter);
/// each mark (`PlanMark`) one file of the family, in its row's ink: a dashed ring to do, the ring
/// with three dots at work, the ring with a check done, with a cross stopped.
/// `checklist`: the live row's, which names a step at work by its `activeForm`.
fn plan_steps(cx: &mut Cx, steps: &[Value], checklist: bool, y: f32, ix: f32, iw: f32, live: bool) -> f32 {
    let _ = live;
    let look = cx.look;
    let font = Font::sans(16.);
    let mut h = 0.;
    for (i, step) in steps.iter().enumerate() {
        if i > 0 {
            h += 4.;
        }
        let status = step.get("status").and_then(Value::as_str).unwrap_or("");
        let state = step_state(status);
        let label = if checklist && state == "running" && step.get("activeForm").and_then(Value::as_str).is_some() {
            step["activeForm"].as_str().unwrap_or("").to_string()
        } else {
            step.get("step").or_else(|| step.get("content")).and_then(Value::as_str).unwrap_or("").to_string()
        };
        // The live row's card has its own three (`look.checklist_inks`, plan-marks.css).
        let inks = if checklist { look.checklist_inks } else { super::look::PlanInks { running: look.text, pending: look.verb, done: look.detail } };
        let color = match state {
            "completed" => inks.done,
            "running" => inks.running,
            _ => inks.pending,
        };
        let st = St::new(font, Some(24.), color);
        let laid = cx.text(&[span(label, font, color, "span", &st)], Flow::wrapping(24., font, Wrap::Normal), Some(iw - 25.), Role::Block);
        let lh = laid.height().max(24.);
        // The mark: 16px, 4px down the 24px line.
        let (icon, ink) = match state {
            "completed" => ("planDone", color),
            "running" => ("planRunning", color),
            "failed" => ("planFailed", look.step_failed),
            _ => ("planPending", color),
        };
        let r = rect(ix, y + h + 4., 16., 16.);
        let mst = St::new(font, Some(24.), ink);
        let b = cx.out.block("plan-step-mark", r, mst.clone());
        let p = cx.out.parent.replace(b);
        cx.out.icon(r, icon, ink, mst);
        cx.out.parent = p;
        let t = cx.out.text(laid, ix + 25., y + h, Vec::new());
        cx.out.text_block("span", rect(ix + 25., y + h, iw - 25., lh), st, t);
        h += lh;
    }
    h
}

// ── Compatta's details ───────────────────────────────────────────────────────────────────

/// A record's details in Compatta (`ActivityDetails`): its facts, its parts each under a
/// heading that opens it, and the event's provenance, closed.
fn activity_details(cx: &mut Cx, item: &Item, y: f32, x: f32, w: f32) -> f32 {
    let look = cx.look;
    let surface = look.details.clone();
    let (bw, bc) = surface.border.unwrap_or((1., look.ring));
    let bg = match &surface.fill {
        crate::kit::css::Paint::Solid(c) => Some(*c),
        _ => None,
    };
    let st = St::new(Font::sans(16.), Some(normal(16.)), look.ink).border([bw; 4], bc).radius(surface.radius).bg(bg);
    let mark = cx.out.mark();
    let ground = cx.out.ops.len();
    let b = cx.out.block("activity-details", rect(x, y, w, 0.), st);
    let parent = cx.out.parent.replace(b);
    let ix = x + bw;
    let iw = w - 2. * bw;
    let mut h = bw;
    // Facts: the directory, the server, the exit, the time, the files, the searches.
    if let Some(a) = &item.activity {
        let font = Font::sans(13.);
        let fst = St::new(font, Some(normal(13.)), look.muted);
        let mut facts: Vec<Vec<Span>> = Vec::new();
        // A `<code>` of the user agent's: `monospace` (Menlo), the facts' size.
        let code = Font::mono(Fam::Mono, 13.);
        let get = |k: &str| a.rest.get(k).and_then(|v| v.as_str().map(str::to_string).or_else(|| v.as_i64().map(|n| n.to_string())));
        if let Some(cwd) = get("cwd") {
            facts.push(vec![span(cadrega_i18n::t("shell.timeline.directory"), font, look.muted, "span", &fst), span(cwd, code, look.text, "code", &fst)]);
        }
        if let Some(server) = get("server") {
            facts.push(vec![span(cadrega_i18n::t("shell.timeline.server"), font, look.muted, "span", &fst), span(server, code, look.text, "code", &fst)]);
        }
        if let Some(exit) = a.rest.get("exitCode").and_then(Value::as_i64) {
            facts.push(vec![span(cadrega_i18n::t("shell.timeline.exit"), font, look.muted, "span", &fst), span(exit.to_string(), code, look.text, "code", &fst)]);
        }
        let elapsed = a.duration_ms.or_else(|| a.rest.get("elapsedMs").and_then(Value::as_f64));
        if let Some(ms) = elapsed {
            let extra = if a.duration_ms.is_none() && item.status == ItemStatus::Running { cadrega_i18n::t("shell.timeline.elapsed") } else { "" };
            facts.push(vec![span(format!("{}s{extra}", cadrega_transcript::js::to_fixed(ms / 1000., 1)), font, look.muted, "span", &fst)]);
        }
        if a.rest.get("background").and_then(Value::as_bool) == Some(true) {
            facts.push(vec![span(cadrega_i18n::t("shell.timeline.backgroundTask"), font, look.muted, "span", &fst)]);
        }
        // A file is a line of its own (`.activity-file { display: flex; gap: 8px; width:
        // 100% }`): its path wrapping, what was done to it at 0.6, its counts, where it went.
        let first_file = facts.len();
        let files: Vec<&cadrega_core_client::FileRef> = a.files.iter().flatten().collect();
        for f in &files {
            facts.push(vec![span(f.path.clone(), code, look.text, "code", &fst)]);
        }
        for q in a.queries.iter().flatten() {
            facts.push(vec![span(cadrega_i18n::t("shell.timeline.search"), font, look.muted, "span", &fst), span(q.clone(), code, look.text, "code", &fst)]);
        }
        // The addresses it went to, links (`.activity-facts a { color: inherit }`).
        let urls: Vec<String> = a.rest.get("urls").and_then(Value::as_array).map(|u| u.iter().filter_map(Value::as_str).filter(|u| u.to_ascii_lowercase().starts_with("http://") || u.to_ascii_lowercase().starts_with("https://")).map(str::to_string).collect()).unwrap_or_default();
        let first_url = facts.len();
        for u in &urls {
            let mut a = span(u.clone(), font, look.muted, "a", &fst);
            a.underline = true;
            a.st.decoration = "underline";
            facts.push(vec![a]);
        }
        if !facts.is_empty() {
            // `flex-wrap: wrap; gap: 8px 16px; padding: 8px 12px`.
            let mut fx = ix + 12.;
            let mut fy = y + h + 8.;
            let line = normal(13.);
            let diffs = file_activity_diffs(item);
            for (k, spans) in facts.into_iter().enumerate() {
                if let Some(f) = k.checked_sub(first_file).and_then(|i| files.get(i)) {
                    let i = k - first_file;
                    if fx > ix + 12. {
                        fx = ix + 12.;
                        fy += line + 8.;
                    }
                    let avail = iw - 24.;
                    // The small words and the counts keep their width; the path wraps in the rest.
                    let sfont = Font::sans(13. * 0.8333);
                    let sline = normal(13. * 0.8333);
                    let sst = St::new(sfont, Some(sline), look.muted).opacity(0.6);
                    let op = f.rest.get("operation").and_then(Value::as_str).filter(|o| !o.is_empty()).map(str::to_string);
                    let small = op.map(|o| cx.text(&[span(o, sfont, look.muted, "small", &sst)], Flow::one_line(sline, sfont), None, Role::Block));
                    let counts = diffs.get(i).and_then(|d| d.diff);
                    let counts_w = counts.map_or(0., |(a, d)| diff_numbers(cx, a, d).0);
                    let dest = f.rest.get("destination").and_then(Value::as_str).map(|d| format!("→ {d}"));
                    let dest_laid = dest.map(|d| cx.text(&[span(d, code, look.text, "code", &fst)], Flow::one_line(line, code), None, Role::Block));
                    let fixed = small.as_ref().map_or(0., |l| l.width + 8.) + counts.map_or(0., |_| counts_w + 8.) + dest_laid.as_ref().map_or(0., |l| l.width + 8.);
                    let cw = (avail - fixed).max(0.);
                    let path = cx.text(&spans, Flow::wrapping(line, code, Wrap::Normal), Some(cw), Role::Block);
                    let ph = path.height();
                    // A flex item shrunk from its one line keeps the width it shrank to.
                    let pw = if path.lines() > 1 { cw } else { path.max_width().min(cw) };
                    let row_h = ph.max(line);
                    let t = cx.out.text(path, fx, fy, Vec::new());
                    let cst = St::new(code, Some(line), look.text);
                    cx.out.text_block("code", rect(fx, fy, pw, row_h), cst.clone(), t);
                    let mut sx = fx + pw + 8.;
                    if let Some(l) = small {
                        let sw = l.width;
                        let m = cx.out.mark();
                        let t = cx.out.text(l, sx, fy, Vec::new());
                        cx.out.fade_since(&m, 0.6);
                        cx.out.text_block("small", rect(sx, fy, sw, row_h), sst.clone(), t);
                        sx += sw + 8.;
                    }
                    if let Some((a, d)) = counts {
                        roll_diff_numbers(cx, &format!("fact:{}:{i}", item.id), a, d, sx, fy + (line - 19.2) / 2.);
                        sx += counts_w + 8.;
                    }
                    if let Some(l) = dest_laid {
                        let dw = l.width;
                        let t = cx.out.text(l, sx, fy, Vec::new());
                        cx.out.text_block("code", rect(sx, fy, dw, row_h), cst, t);
                    }
                    fy += row_h - line;
                    fx = ix + iw;
                    continue;
                }
                let laid = cx.text(&spans, Flow::wrapping(line, font, Wrap::Normal), Some(iw - 24.), Role::Block);
                let lw = laid.max_width().min(iw - 24.);
                if fx > ix + 12. && fx + lw > ix + iw - 12. {
                    fx = ix + 12.;
                    fy += line + 8.;
                }
                let lh = laid.height();
                let t = cx.out.text(laid, fx, fy, Vec::new());
                let url = k.checked_sub(first_url).and_then(|u| urls.get(u));
                let bst = if url.is_some() { St { decoration: "underline", ..fst.clone() } } else { fst.clone() };
                cx.out.text_block(if url.is_some() { "a" } else { "span" }, rect(fx, fy, lw, lh), bst, t);
                if let Some(u) = url {
                    cx.out.hit(rect(fx, fy, lw, lh), HitKind::Url(u.clone()), true);
                }
                fx += lw + 16.;
            }
            h = fy + line + 8. - y;
        }
    }
    // The pictures it returned (`.activity-media { padding: 4px 14px 12px }`).
    let media = pictures(cx, item, ix + 14., y + h + 4., iw - 28., false);
    if media > 0. {
        h += 4. + media + 12.;
    }
    // Parts.
    let parts = item.parts.clone().unwrap_or_default();
    if parts.is_empty() && media == 0. {
        let font = Font::mono(Fam::UiMono, 13.);
        let text = if item.text.is_empty() { cadrega_i18n::t("shell.timeline.waitingForOutput").to_string() } else { item.text.clone() };
        h += details_output(cx, &format!("out:{}", item.id), &text, y + h, ix, iw, font);
    }
    for (k, p) in parts.iter().enumerate() {
        // `.activity-media + .activity-part, .activity-part + .activity-part { border-top }`:
        // a section that paints its rule is a block of the page's.
        let section = if k > 0 || media > 0. {
            cx.out.op(Paint::Quad { rect: rect(ix, y + h, iw, 1.), fill: look.border, radius: 0., border: [0.; 4], border_color: look.border });
            let b = cx.out.block("activity-part", rect(ix, y + h, iw, 0.), St::new(Font::sans(16.), Some(normal(16.)), look.ink).border([1., 0., 0., 0.], look.border));
            let top = h;
            h += 1.;
            Some((b, top, cx.out.parent.replace(b)))
        } else {
            None
        };
        let key = format!("part:{}:{}", item.id, p.id);
        // Kept as drawn, so the press reads the same answer: it guessed the default from the
        // key, which names the part's id and not its kind, and a closed "Details" or "Prompt"
        // took two presses to open.
        let open = *cx.state.local.entry(key.clone()).or_insert(!["metadata", "input"].contains(&p.kind.as_str()));
        let font = Font::sans(13.);
        let line = normal(13.);
        let hst = St::new(font, Some(line), look.muted);
        let label = p.label.clone().unwrap_or_else(|| part_label(&p.kind).to_string());
        let heading = cx.text(&[span(format!("{} {label}", if open { "⌄" } else { "›" }), font, look.muted, "span", &hst)], Flow::one_line(line, font), None, Role::Block);
        let hw = heading.width;
        let t = cx.out.text(heading, ix + 12., y + h + 7., Vec::new());
        cx.out.text_block("span", rect(ix + 12., y + h + 7., hw, line), hst.clone(), t);
        if p.kind != "progress" {
            let small = Font::sans(12.);
            let sst = St::new(small, Some(normal(12.)), look.faint);
            let count = group_thousands(p.length);
            let laid = cx.text(&[span(cadrega_i18n::tf("shell.timeline.characters", &[("count", &(count).to_string())]), small, look.faint, "small", &sst)], Flow::one_line(normal(12.), small), None, Role::Block);
            let sw = laid.width;
            let sy = y + h + 7. + (line - normal(12.)) / 2.;
            let t = cx.out.text(laid, ix + iw - 12. - sw, sy, Vec::new());
            cx.out.text_block("small", rect(ix + iw - 12. - sw, sy, sw, normal(12.)), sst, t);
        }
        let ph = cx.out.hit(rect(ix, y + h, iw, line + 14.), HitKind::Local(key.clone()), true);
        let at = cx.out.blocks.len().saturating_sub(if p.kind != "progress" { 2 } else { 1 });
        cx.out.focusable(ph, "activity-part-heading", Ring::Outline { width: 1., offset: 2., color: look.focus_button, radius: 0. }, at, hst.clone().pad([7., 12., 7., 12.]).align("left"));
        h += line + 14.;
        if open {
            let font = Font::mono(Fam::UiMono, 13.);
            // Its history, a page at a time, once asked for (`history.show`).
            let hkey = format!("{}:{}", item.id, p.id);
            let asked = cx.state.reading.get(&hkey).copied();
            let page = asked.and_then(|o| cx.data.extra.history.get(&hkey).filter(|pg| pg.get("offset").and_then(Value::as_u64) == Some(o as u64) && pg.get("text").is_some()));
            let shown = page.and_then(|pg| pg.get("text").and_then(Value::as_str)).unwrap_or(&p.text);
            let text = if shown.is_empty() { cadrega_i18n::t("shell.timeline.noContent").to_string() } else { shown.to_string() };
            if page.is_some() {
                // A page is read from its top (`scrollTop = 0`).
                let pk = format!("{key}:page");
                if cx.state.follow.insert(pk.clone(), false).is_none() {
                    cx.state.scroll.insert(pk, 0.);
                }
            }
            let okey = if page.is_some() { format!("{key}:page") } else { key.clone() };
            h += details_output(cx, &okey, &text, y + h, ix, iw, font);
            let truncated = (p.text.chars().count() as u64) < p.length;
            if truncated || asked.is_some() {
                h += history_page(cx, item, p, page, asked.is_some() && page.is_none(), y + h, ix, iw);
            }
            if let Some(e) = asked.and_then(|_| cx.data.extra.history.get(&hkey)).and_then(|pg| pg.get("error")).and_then(Value::as_str) {
                // `.activity-read-error { padding: 8px 14px; font-size: 11px }`.
                let font = Font::sans(11.);
                let est = St::new(font, Some(normal(11.)), look.read_error).pad([8., 14., 8., 14.]);
                let laid = cx.text(&[span(e.to_string(), font, look.read_error, "activity-read-error", &est)], Flow::wrapping(normal(11.), font, Wrap::Normal), Some(iw - 28.), Role::Block);
                let eh = laid.height();
                let t = cx.out.text(laid, ix + 14., y + h + 8., Vec::new());
                cx.out.text_block("activity-read-error", rect(ix, y + h, iw, eh + 16.), est, t);
                h += eh + 16.;
            }
        }
        if let Some((b, top, parent)) = section {
            cx.out.blocks[b].rect.h = h - top;
            cx.out.parent = parent;
        }
    }
    // The provenance, closed: "Event details".
    {
        let font = Font::sans(12.);
        let line = normal(12.);
        let pst = St::new(font, Some(line), look.faint);
        let key = format!("provenance:{}", item.id);
        let open = *cx.state.local.get(&key).unwrap_or(&false);
        h += 8.;
        let laid = cx.text(&[span(cadrega_i18n::t("shell.timeline.eventDetails"), font, look.faint, "summary", &pst)], Flow::one_line(line, font), None, Role::Block);
        cx.out.op(Paint::Triangle { rect: triangle(ix + 14., y + h + laid.baseline(), 12., open), open, color: look.faint });
        let marker = triangle_width(12.);
        let t = cx.out.text(laid, ix + 14. + marker, y + h, Vec::new());
        cx.out.text_block("summary", rect(ix + 14., y + h, iw - 28., line), pst.clone(), t);
        let sh = cx.out.hit(rect(ix + 14., y + h, iw - 28., line), HitKind::Local(key), true);
        let at = cx.out.blocks.len() - 1;
        cx.out.focusable(sh, "summary", Ring::Auto { color: look.focus_auto }, at, pst.clone());
        h += line;
        if open {
            // ActivityDetails's list: "Native activity" first, the native record's own fields
            // (a number is written as the page writes it), "Completion source" last.
            let said = |v: &Value| match v {
                Value::String(s) => Some(s.clone()),
                Value::Number(n) => n.as_f64().map(cadrega_transcript::js::number),
                _ => None,
            };
            let of = |name: &str| item.activity.as_ref().and_then(|a| a.rest.get(name)).and_then(Value::as_str).filter(|s| !s.is_empty());
            let mut native: Vec<(String, String)> = of("nativeType").map(|t| (cadrega_i18n::t("shell.timeline.nativeActivity").to_string(), t.to_string())).into_iter().collect();
            native.extend(item.native.as_ref().and_then(|n| serde_json::to_value(n).ok()).and_then(|v| v.as_object().cloned()).into_iter().flatten().filter_map(|(k, v)| said(&v).map(|s| (k, s))));
            native.extend(of("resolution").map(|r| (cadrega_i18n::t("shell.timeline.completionSource").to_string(), r.to_string())));
            h += 8.;
            for (k, v) in native {
                let dst = St::new(font, Some(line), look.muted);
                let dt = cx.text(&[span(k, font, look.muted, "dt", &dst)], Flow::wrapping(line, font, Wrap::Normal), Some(iw - 28.), Role::Block);
                let dh = dt.height();
                let t = cx.out.text(dt, ix + 14., y + h, Vec::new());
                cx.out.text_block("dt", rect(ix + 14., y + h, iw - 28., dh), dst, t);
                h += dh + 2.;
                let mono = Font::mono(Fam::Mono, 12.);
                let ddst = St::new(mono, Some(line), look.faint);
                let dd = cx.text(&[span(v, mono, look.faint, "dd", &ddst)], Flow::wrapping(line, font, Wrap::Normal), Some(iw - 28.), Role::Block);
                let ddh = dd.height();
                let t = cx.out.text(dd, ix + 14., y + h, Vec::new());
                cx.out.text_block("dd", rect(ix + 14., y + h, iw - 28., ddh), ddst, t);
                h += ddh + 7.;
            }
        }
        h += 8.;
    }
    h += bw;
    cx.out.parent = parent;
    cx.out.blocks[b].rect.h = h;
    let r = rect(x, y, w, h);
    cx.out.ops.insert(ground, Op { paint: Paint::Surface { rect: r, surface: Box::new(surface), corners: look.corners }, alpha: cx.out.alpha, clip: cx.out.clip, vis: cx.out.vis, dy: 0. });
    cx.out.clip_since(&Mark0 { ops: mark.ops + 1, ..mark }, rect(x + bw, y + bw, w - 2. * bw, h - 2. * bw));
    h
}

fn group_thousands(n: u64) -> String {
    // `toLocaleString()` in the page's locale (it): a dot every three digits, from five digits
    // on (Italian groups no four-digit number: 1234, 12.345).
    let s = n.to_string();
    if s.len() < 5 {
        return s;
    }
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i) % 3 == 0 {
            out.push('.');
        }
        out.push(c);
    }
    out
}

fn part_label(kind: &str) -> &'static str {
    match kind {
        "text" => "Text",
        "reasoning" => cadrega_i18n::t("shell.timeline.thinking"),
        "input" => cadrega_i18n::t("shell.timeline.input"),
        "output" => cadrega_i18n::t("shell.timeline.output"),
        "progress" => cadrega_i18n::t("shell.timeline.progress"),
        "diff" => cadrega_i18n::t("shell.timeline.changes"),
        "plan" => cadrega_i18n::t("shell.timeline.plan"),
        "error" => cadrega_i18n::t("shell.timeline.error"),
        "summary" => cadrega_i18n::t("shell.timeline.summary"),
        _ => cadrega_i18n::t("shell.timeline.details"),
    }
}

/// `disclosure-closed`'s marker and its space: the text starts 0.859em in (12.03px at
/// 14px, read from the page).
fn triangle_width(size: f32) -> f32 {
    size * 0.859
}

/// The marker's triangle as Chromium draws it: 0.564em wide, 0.64em tall, sitting on the
/// baseline (read from the page's pixels at 14px); turned down when open.
fn triangle(x: f32, baseline: f32, size: f32, open: bool) -> Rect {
    let (w, h) = (size * 0.564, size * 0.64);
    if open { rect(x, baseline - 0.4 - w, h, w) } else { rect(x, baseline - 0.4 - h, w, h) }
}

#[allow(clippy::too_many_arguments)]
fn details_output(cx: &mut Cx, key: &str, text: &str, y: f32, ix: f32, iw: f32, font: Font) -> f32 {
    let color = cx.look.details_output;
    let st = St::new(font, Some(20.8), color).pad([8., 12., 10., 12.]).ws("pre-wrap");
    let laid = cx.text(&[span(text, font, color, "tool-output", &st)], Flow::wrapping(20.8, font, Wrap::PreWrap), Some(iw - 24.), Role::Block);
    let full = laid.height() + 18.;
    let h = full.min(280.);
    let scroll = scroller(cx, key, full, h, true);
    let mark = cx.out.mark();
    let t = cx.out.text(laid, ix + 12., y + 8. - scroll, Vec::new());
    cx.out.clip_since(&mark, rect(ix, y, iw, h));
    cx.out.text_block("tool-output", rect(ix, y, iw, h), st, t);
    // More than its 280px scrolls (`overflow: auto`): without this only its last lines, or a
    // page's first, could be read.
    if full > h {
        cx.out.hit(rect(ix, y, iw, h), HitKind::Scroll(key.to_string()), false);
    }
    h
}

/// Under a part cut to its latest characters (`.activity-page`): "Showing latest N
/// characters." and "Read from beginning"; reading a page, where it is, "Previous", "Next"
/// and "Back to latest". Buttons of the part's own (1px rule, 5px corners), dimmed while a
/// page is asked for and where there is no page that way. Returns its height.
#[allow(clippy::too_many_arguments)]
fn history_page(cx: &mut Cx, item: &Item, p: &cadrega_core_client::ItemPart, page: Option<&Value>, busy: bool, y: f32, ix: f32, iw: f32) -> f32 {
    let look = cx.look;
    let font = Font::sans(look.page_size);
    let line = normal(look.page_size);
    let st = St::new(font, Some(line), look.muted);
    let bst = St::new(font, Some(line), look.text).border([1.; 4], look.border).radius(5.).pad([3., 7., 3., 7.]);
    let bh = line + 8.;
    let row_h = bh.max(line);
    let (mut x, top) = (ix + 14., y + 8.);
    let mut items: Vec<(String, Option<Option<usize>>, bool)> = Vec::new();
    match page {
        Some(pg) => {
            let offset = pg.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
            let chars = pg.get("text").and_then(Value::as_str).map_or(0, |t| t.chars().count());
            let earlier = pg.get("revision").and_then(Value::as_u64).is_some_and(|r| r != p.revision);
            items.push((cadrega_i18n::tf("shell.timeline.characterRange", &[("value", &(offset + 1).to_string()), ("second", &(offset + chars).to_string()), ("third", &(if earlier { cadrega_i18n::t("shell.timeline.earlierRevision") } else { "" }).to_string())]), None, true));
            items.push((cadrega_i18n::t("shell.timeline.previous").into(), Some(Some(offset.saturating_sub(16384))), !busy && offset > 0));
            let next = pg.get("nextOffset").and_then(Value::as_u64);
            items.push((cadrega_i18n::t("shell.composer.next").into(), Some(next.map(|n| n as usize)), !busy && next.is_some()));
            items.push((cadrega_i18n::t("shell.timeline.backToLatest").into(), Some(None), true));
        }
        None => {
            items.push((cadrega_i18n::tf("shell.timeline.showingLatestCharacters", &[("value", &(group_thousands(p.text.chars().count() as u64)).to_string())]), None, true));
            items.push((if busy { cadrega_i18n::t("shell.timeline.loading").into() } else { cadrega_i18n::t("shell.timeline.readFromBeginning").into() }, Some(Some(0)), !busy));
        }
    }
    // `flex-wrap: wrap; gap: 8px; align-items: center` in 8px 14px.
    let mut line_top = top;
    let mut tallest = 0f32;
    for (text, target, enabled) in items {
        let button = target.is_some();
        let laid = cx.text(&[span(text, font, if button { look.text } else { look.muted }, if button { "button" } else { "span" }, if button { &bst } else { &st })], Flow::one_line(line, font), None, Role::Block);
        let w = laid.width + if button { 16. } else { 0. };
        let h = if button { bh } else { line };
        if x > ix + 14. && x + w > ix + iw - 14. {
            x = ix + 14.;
            line_top += tallest + 8.;
            tallest = 0.;
        }
        tallest = tallest.max(h);
        let by = line_top + (row_h - h) / 2.;
        let mark = cx.out.mark();
        let at = cx.out.blocks.len();
        if button {
            cx.out.op(Paint::Quad { rect: rect(x, by, w, h), fill: gpui::transparent_black(), radius: 5., border: [1.; 4], border_color: look.border });
            let t = cx.out.text(laid, x + 8., by + 4., Vec::new());
            cx.out.text_block("button", rect(x, by, w, h), bst.clone(), t);
            if enabled && let Some(offset) = target {
                let hk = cx.out.hit(rect(x, by, w, h), HitKind::History { conversation: item.conversation_id.clone(), item: item.id.clone(), part: p.id.clone(), offset }, true);
                cx.out.focusable(hk, "button", Ring::Outline { width: 1., offset: 2., color: look.focus_button, radius: 5. }, at, bst.clone());
            } else {
                // `.activity-page button:disabled { opacity: 0.4 }`.
                cx.out.fade_since(&mark, 0.4);
                for b in &mut cx.out.blocks[mark.blocks..] {
                    b.visible = true;
                    b.st.opacity = 0.4;
                }
            }
        } else {
            let t = cx.out.text(laid, x, by, Vec::new());
            cx.out.text_block("span", rect(x, by, w, h), st.clone(), t);
        }
        x += w + 8.;
    }
    line_top + tallest + 8. - y
}

/// An approval under its tool (`ApprovalReceipt`): a `<details>` closed, its summary the
/// approval's headline, 14px.
fn approval_receipt(cx: &mut Cx, item: &Item, y: f32, x: f32, w: f32) -> f32 {
    let look = cx.look;
    let font = Font::sans(14.);
    let line = normal(14.);
    let key = format!("receipt:{}", item.id);
    let open = *cx.state.local.get(&key).unwrap_or(&false);
    let st = St::new(font, Some(line), look.muted);
    let title = activity_headline(item, false).title;
    let laid = cx.text(&[span(title, font, look.muted, "summary", &st)], Flow::one_line(line, font), None, Role::Block);
    let marker = triangle_width(14.);
    cx.out.op(Paint::Triangle { rect: triangle(x, y + laid.baseline(), 14., open), open, color: look.muted });
    let t = cx.out.text(laid, x + marker, y, Vec::new());
    cx.out.text_block("summary", rect(x, y, w, line), st.clone(), t);
    let sh = cx.out.hit(rect(x, y, w, line), HitKind::Local(key), true);
    let at = cx.out.blocks.len() - 1;
    cx.out.focusable(sh, "summary", Ring::Auto { color: look.focus_auto }, at, st.clone());
    let mut h = line;
    if open {
        h += 8. + activity_details(cx, item, y + h + 8., x, w);
    }
    h
}

// ── Groups ───────────────────────────────────────────────────────────────────────────────

/// A group of records (`ActivityGroup`): one line for all of them, the verb and the counts;
/// open, the records in a list of their own, at most min(280px, 32vh), scrolled.
#[allow(clippy::too_many_arguments)]
fn group(cx: &mut Cx, e: &WorkEntry, live: bool, y: f32, width: f32, view: TranscriptView, groups_open: bool) -> f32 {
    let items: Vec<&Item> = e.ids.iter().filter_map(|id| cx.data.items.get(id)).collect();
    if items.is_empty() {
        return 0.;
    }
    let key0 = format!("group:{}", e.id);
    let seen = cx.state.seen_live.contains(&key0);
    let gs = group_shape(&items, live, seen);
    if gs.seen_live {
        cx.state.seen_live.insert(key0.clone());
    }
    let d = group_disclosure(e, view, groups_open, gs.seen_live);
    let open = cx.disclosures.resolve(&d.key, &d.aliases, d.fallback);
    let first = items[0];
    let mark0 = cx.out.mark();
    let (rise, alpha) = cx.fresh(&first.id, first.created_at);
    let look = cx.look;
    let active = gs.active.is_some();
    let x = INSET;
    let w = width - 2. * INSET;
    let title_at = cx.out.blocks.len();
    // The leading glyph (the record at work's, else the last's), when the setting shows them.
    let x = if look.icons && let Some(icon) = gs.icon { x + event_icon(cx, icon, x, y, if active { 0.92 } else { 1. }) + 8. } else { x };
    // The title: the verb, 0.3em, the detail's words and its numbers.
    let st = St::new(BODY, Some(BODY_LINE), look.secondary).align("left").ws("nowrap");
    let verb = cx.text(&[span(gs.phrase.verb.clone(), BODY, look.verb, "work-verb", &st)], Flow::one_line(BODY_LINE, BODY), None, Role::Block);
    let vw = verb.width;
    let vlen = verb.para.text.len();
    let shimmers = if active { vec![Shimmer { range: 0..vlen, x: 0., w: vw, base: look.shimmer_base, shine: look.shimmer_shine, band: 0.15 }] } else { Vec::new() };
    let t = cx.out.text(verb, x, y, shimmers);
    cx.out.text_block("work-verb", rect(x, y, vw, BODY_LINE), st.clone().color(look.verb), t);
    // The pictures its records returned, at the line's end while it is closed (the native
    // list's, marked): their room goes to the words as it opens, and they leave with it.
    let files: Vec<&Value> = items.iter().flat_map(|i| image_media(i)).collect();
    let strip = strip(cx, &files);
    let f = cx.motion(&d.key, open);
    let room = strip.as_ref().map_or(0., |s| (s.width + STRIP_GAP) * (1. - f));
    let mut tx = x + vw + 5.4;
    let avail = INSET + w - 8. - 15. - room;
    for (index, token) in phrase_tokens(&gs.phrase.detail).into_iter().enumerate() {
        let (text, number) = token;
        let text_key = text.clone();
        let font = if number { BODY } else { BODY };
        let wst = St::new(BODY, Some(BODY_LINE), look.detail).ws("pre");
        if number {
            // PhraseDetail's `NumericText`, keyed by its place: a count that changes rolls.
            let mark = cx.out.mark();
            let w = cx.roll(&format!("num:{}:{index}", e.id), &text, None, font, look.detail, tx, y, BODY_LINE);
            cx.out.clip_since(&mark, rect(x, y, (avail - x).max(0.), BODY_LINE));
            tx += w;
            continue;
        }
        let laid = cx.text(&[span(text, font, look.detail, "work-detail-word", &wst)], Flow::one_line(BODY_LINE, BODY), None, Role::Block);
        // Flex items that keep their width (`white-space: pre`): past the line's end they
        // overflow, clipped by the title.
        let lw = laid.width;
        let mark = cx.out.mark();
        let t = cx.out.text(laid, tx, y, Vec::new());
        cx.out.clip_since(&mark, rect(x, y, (avail - x).max(0.), BODY_LINE));
        if !number {
            cx.out.text_block("work-detail-word", rect(tx, y, lw, BODY_LINE), wst, t);
            // `work-detail-word-in`: a word eases in from 0.3 over 160 ms when it comes
            // (React keys it by its place and text).
            let key = format!("word:{}:{index}:{text_key}", e.id);
            let since = *cx.state.words.entry(key).or_insert(cx.now);
            let p = ((cx.now - since) / 160.) as f32;
            if p < 1. && !cx.settings.frozen && !cx.settings.reduced_motion {
                cx.out.fade_since(&mark, 0.3 + 0.7 * ease_out(p.max(0.)));
                cx.out.animating = true;
            }
        }
        tx += lw;
    }
    let hit = cx.out.hit(rect(INSET, y, w, BODY_LINE), HitKind::Toggle { key: d.key.clone(), aliases: d.aliases.clone(), open }, true);
    cx.out.focusable(hit, "cadrega-timeline-activity-group__title", Ring::Outline { width: look.focus_group.0, offset: 2., color: look.focus_group.1, radius: 0. }, title_at, St::new(BODY, Some(BODY_LINE), look.secondary).align("left"));
    {
        let mark = cx.out.mark();
        cx.out.icon(rect(tx.min(avail) + 8., y + 6.5, 15., 15.), if open { "down" } else { "right" }, look.muted_work, St::new(BODY, Some(BODY_LINE), look.muted_work).align("left"));
        if !open {
            cx.out.vis_since(&mark, Vis::Hover(hit), false);
        }
    }
    if let Some(s) = &strip
        && f < 1.
    {
        place_strip(cx, &format!("group:{}", e.id), s, &e.ids, INSET + w, y, 1. - f);
    }
    let mut h = BODY_LINE;
    let live_id = gs.live_id.clone();
    let ids = e.ids.clone();
    let approvals = e.approvals.clone();
    h += cx.squeezed(y + h, f, 6., |cx, top| {
        // The list: 1px in, its rule, 15px to the records (the page keeps no gutter for its
        // scrollbar: the records' boxes reach the list's right edge, as its details show).
        let lx = INSET + 1.;
        let lw = w - 1.;
        let ring = cx.look.ring;
        let list = cx.out.block("cadrega-timeline-activity-group__items", rect(lx, top, lw, 0.), St::new(Font::sans(16.), Some(normal(16.)), cx.look.ink).border([0., 0., 0., 1.], ring).pad([0., 0., 0., 15.]));
        let parent = cx.out.parent.replace(list);
        let mark = cx.out.mark();
        let ix = lx + 1. + 15.;
        let iw = lw - 1. - 15.;
        let mut hh = 0.;
        cx.in_list = true;
        for id in &ids {
            let Some(item) = cx.data.items.get(id) else { continue };
            let a = approvals.get(id).map(Vec::as_slice).unwrap_or(&[]);
            let ih = work_item(cx, item, live_id.as_deref() == Some(id.as_str()), a, top + hh + 3.5, ix, iw, view);
            hh += ih + 7.;
        }
        cx.in_list = false;
        let max = 280f32.min(0.32 * cx.settings.viewport);
        let shown = hh.min(max);
        let key = format!("list:{}", e.id);
        let scroll = scroller(cx, &key, hh, shown, false);
        if scroll != 0. {
            cx.out.shift(&mark, 0., -scroll);
        }
        cx.out.clip_since(&mark, rect(lx + 1., top, lw - 1., shown));
        // Inside a group's virtual list the page's probe never looks: its blocks are the
        // geometry's "outside" row.
        for b in &mut cx.out.blocks[mark.blocks..] {
            b.role = format!("\u{1}{}", b.role);
        }
        cx.out.parent = parent;
        cx.out.blocks[list].rect.h = shown;
        cx.out.op(Paint::Quad { rect: rect(lx, top, 1., shown), fill: ring, radius: 0., border: [0.; 4], border_color: ring });
        if hh > shown {
            cx.out.hit(rect(lx, top, lw, shown), HitKind::Scroll(key.clone()), false);
            // The thumb (`::-webkit-scrollbar` 6px, a 1px transparent border).
            let track = shown;
            let th = (track * shown / hh).max(18.);
            let ty = top + (track - th) * (scroll / (hh - shown));
            cx.out.op(Paint::Quad { rect: rect(lx + lw - 5., ty + 1., 4., th - 2.), fill: cx.look.thumb, radius: 2., border: [0.; 4], border_color: cx.look.thumb });
            // The fades, 14px, from 7px in to the scrollbar.
            let s = cx.look.fade_surface;
            let stops = |a: f32, b: f32| vec![(Hsla { a: a * s.a, ..s }, 0.), (Hsla { a: b * s.a, ..s }, 0.52), (Hsla { a: 0., ..s }, 1.)];
            if scroll > 1. {
                cx.out.op(Paint::Gradient { rect: rect(lx + 7., top, lw - 7. - 6., 14.), stops: stops(0.92, 0.46), radius: [0.; 4] });
            }
            if hh - shown - scroll > 1. {
                let mut st = stops(0.92, 0.46);
                st.reverse();
                for (i, s) in st.iter_mut().enumerate() {
                    s.1 = [0., 0.48, 1.][i];
                }
                cx.out.op(Paint::Gradient { rect: rect(lx + 7., top + shown - 14., lw - 7. - 6., 14.), stops: st, radius: [0.; 4] });
            }
        }
        shown
    });
    if rise != 0. || alpha < 1. {
        cx.out.rise_since(&mark0, rise, alpha);
    }
    h
}

/// PhraseDetail's split: words, and the numbers that roll (`(?<![\w.-])(\d+)(?![\w.-])`).
pub fn phrase_tokens(text: &str) -> Vec<(String, bool)> {
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-';
    let mut out = Vec::new();
    let mut last = 0;
    let mut i = 0;
    while i < chars.len() {
        let (at, c) = chars[i];
        if c.is_ascii_digit() && (i == 0 || !word(chars[i - 1].1)) {
            let mut j = i;
            while j < chars.len() && chars[j].1.is_ascii_digit() {
                j += 1;
            }
            let end = chars.get(j).map_or(text.len(), |c| c.0);
            if j == chars.len() || !word(chars[j].1) {
                if at > last {
                    out.push((text[last..at].to_string(), false));
                }
                out.push((text[at..end].to_string(), true));
                last = end;
            }
            i = j;
            continue;
        }
        i += 1;
    }
    if last < text.len() {
        out.push((text[last..].to_string(), false));
    }
    out
}

// ── Agents ───────────────────────────────────────────────────────────────────────────────

/// Agents started or finished together (`AgentsRow`): their marks, their names, the event.
/// Chats the agent started (docs/orchestra.md) are drawn by `chats_row`, on the same line.
fn agents_row(cx: &mut Cx, e: &WorkEntry, y: f32, width: f32) -> f32 {
    let items: Vec<&Item> = e.ids.iter().filter_map(|id| cx.data.items.get(id)).collect();
    if items.is_empty() {
        return 0.;
    }
    let chats: Vec<ChatLine> = items.iter().filter_map(|item| chat_line(cx, item)).collect();
    if chats.len() == items.len() {
        return chats_row(cx, &chats, y, width);
    }
    let shape = agents_row_shape(e, &items, cx.data.executions);
    let look = cx.look;
    let x = INSET;
    let w = width - 2. * INSET;
    let mut mx = x;
    let st = St::new(BODY, Some(BODY_LINE), look.secondary).align("left");
    let toggle_at = cx.out.blocks.len();
    for (a, item) in shape.agents.iter().zip(&items) {
        let r = rect(mx, y + 6., 16., 16.);
        // A chat the agent started, on a line with its agents: its provider's mark, as on a
        // line of its own (Orchestra's when the provider is not known), not a creature.
        if let Some(chat) = chat_line(cx, item) {
            cx.out.op(Paint::Svg { rect: r, markup: crate::sidebar::marks::markup(&chat.provider), color: look.secondary });
            cx.out.block("icon.agent-mark", r, st.clone());
            mx += 16. + 3.;
            continue;
        }
        let provider = serde_json::to_value(item.provider).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
        // A Mistral cat takes its own width on the line (4:3, `avatar::width`), as the web build's box.
        let r = rect(mx, y + 6., super::avatar::width(&provider, 16.), 16.);
        let tones = cx.data.tint.and_then(|tint| tint(Some(&item.conversation_id), &provider));
        cx.out.op(Paint::Mark { rect: r, id: a.id.clone(), provider, live: a.live && cx.settings.activity_at.is_none(), tones });
        cx.out.block("icon.agent-mark", r, st.clone());
        // It breathes as it is painted (marks_t): drawn again at its beat, not laid out again.
        if a.live && !cx.settings.frozen {
            cx.out.paint_every(super::out::MARK_MS);
        }
        mx += r.w + 3.;
    }
    let tx = mx - 3. + 8.;
    let tst = st.clone().ws("nowrap");
    let spans = [span(join_names(&shape.agents.iter().map(|a| a.name.clone()).collect::<Vec<_>>()), BODY, look.secondary, "work-agents-names", &tst), span(shape.event.clone(), BODY, look.muted_work, "work-agents-event", &tst)];
    let laid = cx.text(&spans, Flow::one_line(BODY_LINE, BODY).ellipsis(), Some(x + w - tx), Role::Block);
    let tw = laid.width;
    let names = laid.para.text.len() - shape.event.len();
    let total = laid.para.text.len();
    let ew = laid.para.items.iter().filter(|i| i.range.start >= names).map(|i| i.width()).sum::<f32>();
    let shimmers = if shape.live { vec![Shimmer { range: names..total, x: tw - ew, w: ew, base: look.shimmer_base, shine: look.shimmer_shine, band: 0.15 }] } else { Vec::new() };
    // `.work-item-title { position: relative; top: 1px }`: drawn a pixel low.
    let t = cx.out.text(laid, tx, y + 1., shimmers);
    cx.out.text_block("work-item-title", rect(tx, y + 1., tw, BODY_LINE), tst, t);
    if let Some(open) = shape.opens {
        let h = cx.out.hit(rect(x, y, w, BODY_LINE), HitKind::Agent(open), true);
        cx.out.focusable(h, "work-item-toggle", Ring::Outline { width: 2., offset: 3., color: look.focus_toggle, radius: 0. }, toggle_at, st.clone());
    }
    BODY_LINE
}

/// A chat the agent started, as one of its rows in the starter's chat shows it: the row of its
/// latest turn says what the chat is doing now (its `ChatPresence`, from the executions); the
/// rows of turns before say how those ended.
pub(crate) struct ChatLine {
    pub id: String,
    pub provider: String,
    pub title: String,
    /// Its role, else its model.
    pub purpose: Option<String>,
    /// Not done: in a turn, waiting for a place, for an answer or for chats of its own.
    pub at_work: bool,
    /// Its state in a word when it is not plainly working; else what it is doing, when it says.
    pub state: Option<&'static str>,
    pub doing: Option<String>,
    /// Its own agents: still running, and in all (its `ChatPresence`).
    pub agents: usize,
    pub agents_total: usize,
    /// Commands and watchers it left in the background, still running.
    pub jobs: usize,
    /// What is worth a look, after its state: why it failed, since when it shows no step, the
    /// notes its starter has not read, a branch past its budget (docs/orchestra.md, "Dove la
    /// persona vede gli avvisi"). The Orchestra menu says the same words.
    pub signs: Vec<String>,
    stalled_since: Option<f64>,
    /// A fork's memory of a chat that stayed with the original (`ChatPresence.elsewhere`): in
    /// the quiet ink, as it was at the fork, never at work, opened where it lives.
    pub elsewhere: bool,
}

/// The chat a delegation row stands for, if it stands for one.
/// The started chat a row stands for. A fork's row naming a chat its source started, which
/// came along as a copy, stands for the copy (its state, its words, a press): the core's pages
/// name the copy already, but a record the window had before its page (the same record, of
/// the same seq) may name the original, and is kept over the page's.
fn started_of(cx: &Cx, item: &Item) -> Option<ChatPresence> {
    let mut started = started_chat_of_item(item)?;
    if !cx.data.executions.iter().any(|e| e.id == started.id)
        && let Some(copy) = cx.data.extra.chats.get(&item.conversation_id).and_then(|c| copy_in(c, &started.id))
    {
        started.id = copy;
    }
    Some(started)
}

/// The copy a fork brought along of `original`, as the window keeps the fork: the core's whole
/// record (`orchestraForked`, from a bootstrap) or the few fields a later event leaves (`copies`,
/// native.rs's `chat_value`).
fn copy_in(fork: &Value, original: &str) -> Option<String> {
    fork["copies"][original]
        .as_str()
        .or_else(|| fork["orchestraForked"]["chats"].as_array()?.iter().find(|c| c["id"] == original)?["copy"].as_str())
        .map(str::to_string)
}

/// Every id a row may name for the chat `started` stands for: itself, and each original the fork
/// brought along as that copy, unless the original is at work here itself (then a row naming it
/// is its own, as `started_of` reads it). What the latest-row index is asked under (§6 l).
pub(super) fn ids_of_chat(fork: Option<&Value>, executions: &[Execution], started: &str) -> Vec<String> {
    let mut ids = vec![started.to_string()];
    let Some(fork) = fork else { return ids };
    let originals = fork["copies"].as_object().into_iter().flatten().filter(|(_, copy)| copy.as_str() == Some(started)).map(|(original, _)| original.clone());
    let listed = fork["orchestraForked"]["chats"].as_array().into_iter().flatten().filter(|c| c["copy"].as_str() == Some(started)).filter_map(|c| c["id"].as_str().map(str::to_string));
    for original in originals.chain(listed) {
        if original != started && !ids.contains(&original) && !executions.iter().any(|e| e.id == original) {
            ids.push(original);
        }
    }
    ids
}

/// Whether a fork could not copy `original` (`OrchestraForked.chats[].error`), in either shape.
fn uncopied(fork: &Value, original: &str) -> bool {
    fork["uncopied"].as_array().is_some_and(|ids| ids.iter().any(|id| id == original))
        || fork["orchestraForked"]["chats"].as_array().is_some_and(|chats| chats.iter().any(|c| c["id"] == original && c["error"].is_string()))
}

/// Why a fork's copy stopped, as the window keeps the copy: "cut" (at work at the cut) or
/// "unstarted" (it had ended no turn); none when the fork did not stop it.
fn fork_stop(chat: &Value) -> Option<&'static str> {
    if let Some(said) = chat["fork"].as_str() {
        return Some(if said == "unstarted" { "unstarted" } else { "cut" });
    }
    let report = &chat["orchestra"]["report"];
    (report["reason"] == "fork").then_some(if report["unstarted"] == true { "unstarted" } else { "cut" })
}

pub(super) fn chat_line(cx: &Cx, item: &Item) -> Option<ChatLine> {
    let started = started_of(cx, item)?;
    let execution = cx.data.executions.iter().find(|e| e.id == started.id);
    // The chat's latest row in this window: an older turn's row keeps how that turn ended. From
    // the window's index, under the id the row names and the copy it stands for (§6 l).
    let latest = match cx.data.latest {
        // Under the chat it stands for and every original a fork copied as that chat: a later row
        // naming the original stands for the copy too.
        Some(index) => ids_of_chat(cx.data.extra.chats.get(&item.conversation_id), cx.data.executions, &started.id).iter().all(|id| index.get(id).is_none_or(|&order| order <= item.order)),
        None => !cx.data.items.values().any(|other| other.order > item.order && started_of(cx, other).is_some_and(|o| o.id == started.id)),
    };
    let presence = execution.and_then(|e| e.chat.as_ref()).filter(|_| latest);
    // Its mark: its provider's, or Orchestra's when none is known (never the diagnostic one,
    // which a fork's rows once showed).
    let provider = presence.and_then(|p| p.provider.clone()).or_else(|| execution.and_then(|e| e.provider.clone())).unwrap_or_else(|| serde_json::to_value(item.provider).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default());
    let provider = crate::sidebar::marks::of_started(Some(&provider)).to_string();
    let title = presence.and_then(|p| p.title.clone()).or_else(|| execution.map(|e| e.name.clone())).filter(|t| !t.trim().is_empty()).unwrap_or_else(|| item.title.clone());
    let purpose = presence.and_then(|p| p.purpose().map(str::to_string)).or_else(|| started.purpose().map(str::to_string));
    let (at_work, state, doing) = match presence {
        // A fork's memory: the state the chat had at the cut, in the past, never at work.
        Some(p) if p.elsewhere.is_some() => (false, memory_state(p.state.as_deref()), None),
        Some(p) => {
            // Waiting for chats of its own: how many, when it says; a queued chat with a
            // priority, before or after the others.
            let state = match (p.state.as_deref(), p.chats_at_work.or(p.chats).map(|n| n as usize), p.priority.and_then(cadrega_sidebar::priority_label)) {
                (Some("waiting"), Some(n), _) if n > 1 && p.asks != Some(true) => Some(waiting_for(n)),
                (Some("queued"), _, Some(when)) => Some(if Some(when) == cadrega_sidebar::priority_label(1.) { cadrega_i18n::t("shell.timeline.queuedFirst") } else { cadrega_i18n::t("shell.timeline.queuedLater") }),
                _ => p.state_label(),
            };
            // What it was doing is over once it only waits for what it left running.
            (p.at_work(), state, p.doing.clone().filter(|d| p.state.as_deref() == Some("running") && p.lingers != Some(true) && !d.trim().is_empty()))
        }
        // Without its presence (an older turn, an older core): the row's own word.
        None => match item.activity.as_ref().and_then(|a| a.agent_status.as_deref()) {
            // A newer turn of the chat has its own row: this one's "running" was never closed
            // (a restart cut it), and says nothing true now.
            Some("running" | "waiting") if !latest => (false, None, None),
            Some("running") => (true, None, None),
            Some("waiting") => (true, Some(cadrega_i18n::t("shell.orchestra.queuedLower")), None),
            Some("completed") => (false, Some(cadrega_i18n::t("shell.orchestra.finishedOne")), None),
            Some("failed") => (false, Some(cadrega_i18n::t("shell.orchestra.failedOne")), None),
            Some("stopped") => (false, Some(cadrega_i18n::t("shell.orchestra.stoppedOne")), None),
            _ => (false, None, None),
        },
    };
    // A copy a fork brought along that was at work at the cut, or had ended no turn: the fork
    // stopped it, not the person (its record says, as the window's chats keep it: chat_value).
    let forked = cx.data.extra.chats.get(&started.id).and_then(fork_stop);
    let state = match (state, forked) {
        (Some(s), Some("unstarted")) if s == cadrega_i18n::t("shell.orchestra.stoppedOne") => Some(cadrega_i18n::t("shell.header.stoppedNeverStarted")),
        (Some(s), Some("cut")) if s == cadrega_i18n::t("shell.orchestra.stoppedOne") => Some(cadrega_i18n::t("shell.header.stoppedInterruptedByFork")),
        (state, _) => state,
    };
    let count = |n: Option<f64>| n.filter(|n| n.is_finite() && *n > 0.).map_or(0, |n| n as usize);
    let (agents, agents_total, jobs) = presence.map_or((0, 0, 0), |p| (count(p.agents), count(p.agents_total), count(p.jobs)));
    let elsewhere = presence.and_then(|p| p.elsewhere.as_ref()).is_some();
    let mut signs = presence.map(|p| presence_signs(p, at_work, cx.now)).unwrap_or_default();
    // A fork's row of a chat whose copy could not be made: it leads nowhere new, and says why.
    if cx.data.extra.chats.get(&item.conversation_id).is_some_and(|fork| uncopied(fork, &started.id)) {
        signs.push(cadrega_i18n::t("shell.timeline.copyFailed").into());
    }
    let id = presence.and_then(|p| p.elsewhere.clone()).unwrap_or(started.id);
    let stalled_since = presence.and_then(|p| p.stalled).filter(|_| at_work && !elsewhere);
    Some(ChatLine { id, provider, title, purpose, at_work, state, doing, agents, agents_total, jobs, signs, stalled_since, elsewhere })
}

/// The state a fork's memory of a chat had at the cut: what it was doing then, in the past
/// for what was under way (the core may say `running`: it is not running for this chat).
fn memory_state(state: Option<&str>) -> Option<&'static str> {
    Some(match state? {
        "running" => cadrega_i18n::t("shell.timeline.wasWorking"),
        "queued" => cadrega_i18n::t("shell.timeline.wasQueued"),
        "waiting" => cadrega_i18n::t("shell.timeline.wasWaitingForItsChats"),
        "approval" => cadrega_i18n::t("shell.timeline.neededAResponse"),
        "completed" => cadrega_i18n::t("shell.orchestra.finishedOne"),
        "failed" => cadrega_i18n::t("shell.orchestra.failedOne"),
        "interrupted" => cadrega_i18n::t("shell.orchestra.stoppedOne"),
        _ => return None,
    })
}

/// What a started chat's presence says is worth a look, in the Orchestra menu's words: why it
/// failed, since when it shows no step, a branch past its budget, its unread notes.
fn presence_signs(p: &cadrega_transcript::ChatPresence, at_work: bool, now: f64) -> Vec<String> {
    let mut out = Vec::new();
    if let (Some("failed"), Some(f)) = (p.state.as_deref(), p.failure.as_ref()) {
        out.push(cadrega_sidebar::failure_label(f, p.account.as_deref(), now));
    }
    if let Some(since) = p.stalled.filter(|_| at_work) {
        out.push(cadrega_sidebar::stalled_label(since, now));
    }
    if p.over_budget == Some(true) {
        out.push(p.budget.map_or(cadrega_i18n::t("shell.timeline.overBudget").into(), |b| cadrega_i18n::tf("shell.timeline.overSBudget", &[("value", &(cadrega_sidebar::budget_label(b)).to_string())])));
    }
    out.extend(p.notes.and_then(cadrega_sidebar::notes_label));
    out
}

/// A started chat's own work in one short piece: its agents, then what it left open in the
/// background ("3 subagenti · 1 processo aperto"); nothing when it has neither.
pub(crate) fn own_work_piece(running: usize, total: usize, jobs: usize) -> Option<String> {
    let jobs = match jobs {
        0 => None,
        1 => Some(cadrega_i18n::t("shell.timeline.1OpenProcess").to_string()),
        n => Some(cadrega_i18n::tf("shell.timeline.openProcesses", &[("n", &(n).to_string())])),
    };
    let pieces: Vec<String> = subagents_piece(running, total).into_iter().chain(jobs).collect();
    (!pieces.is_empty()).then(|| pieces.join(" · "))
}

/// A started chat's own agents in one short piece: "2 subagenti al lavoro" while some run,
/// else "3 subagenti" it has had; nothing when it has had none.
pub(crate) fn subagents_piece(running: usize, total: usize) -> Option<String> {
    let word = |n: usize| if n == 1 { cadrega_i18n::t("shell.panel.subagent") } else { cadrega_i18n::t("shell.panel.subagentsLower") };
    match (running, total.max(running)) {
        (0, 0) => None,
        (0, n) => Some(format!("{n} {}", word(n))),
        (r, _) => Some(cadrega_i18n::tf("shell.timeline.subagentsWorking", &[("r", &(r).to_string()), ("value", &(word(r)).to_string())])),
    }
}

/// "aspetta le sue N chat", kept for the process: a few numbers at most.
fn waiting_for(n: usize) -> &'static str {
    thread_local! {
        static SAID: std::cell::RefCell<HashMap<(u8, usize), &'static str>> = std::cell::RefCell::new(HashMap::new());
    }
    SAID.with(|said| *said.borrow_mut().entry((cadrega_i18n::locale() as u8, n.min(99))).or_insert_with(|| Box::leak(cadrega_i18n::tf("shell.timeline.waitingForChats", &[("value", &(n.min(99)).to_string())]).into_boxed_str())))
}

/// What several chats on one line are doing, counted: "2 al lavoro · 1 finita".
fn chats_summary(chats: &[ChatLine]) -> String {
    // Each word with its plural, in the order they are told.
    let words: [(&str, &str); 8] = [
        (cadrega_i18n::t("shell.orchestra.running"), cadrega_i18n::t("shell.orchestra.running")),
        (cadrega_i18n::t("shell.orchestra.needsAResponse"), cadrega_i18n::t("shell.orchestra.needResponses")),
        (cadrega_i18n::t("shell.orchestra.queuedLower"), cadrega_i18n::t("shell.orchestra.queuedLower")),
        (cadrega_i18n::t("shell.orchestra.waitingForChatsLower"), cadrega_i18n::t("shell.timeline.waitingMany")),
        (cadrega_i18n::t("shell.timeline.waitsForWork"), cadrega_i18n::t("shell.timeline.waitForWork")),
        (cadrega_i18n::t("shell.orchestra.finishedOne"), cadrega_i18n::t("shell.orchestra.finishedMany")),
        (cadrega_i18n::t("shell.orchestra.stoppedOne"), cadrega_i18n::t("shell.orchestra.stoppedMany")),
        (cadrega_i18n::t("shell.orchestra.failedOne"), cadrega_i18n::t("shell.orchestra.failedMany")),
    ];
    let word = |c: &ChatLine| match c.state {
        Some(s) if [cadrega_i18n::t("shell.timeline.waitingForSubagents"), cadrega_i18n::t("shell.timeline.waitingForAProcess"), cadrega_i18n::t("shell.timeline.waitingForProcesses")].contains(&s) => cadrega_i18n::t("shell.timeline.waitsForWork"),
        Some(s) if s.starts_with(cadrega_i18n::t("shell.timeline.waitingPrefix")) => cadrega_i18n::t("shell.orchestra.waitingForChatsLower"),
        Some(s) if s.starts_with(cadrega_i18n::t("shell.orchestra.queuedLower")) => cadrega_i18n::t("shell.orchestra.queuedLower"),
        Some(s) if s.starts_with(cadrega_i18n::t("shell.orchestra.stoppedOne")) => cadrega_i18n::t("shell.orchestra.stoppedOne"),
        Some(s) => s,
        None if c.at_work => cadrega_i18n::t("shell.orchestra.running"),
        None => cadrega_i18n::t("shell.orchestra.finishedOne"),
    };
    let mut out = Vec::new();
    for (one, many) in words {
        let n = chats.iter().filter(|c| word(c) == one).count();
        match n {
            0 => {}
            n if n == chats.len() => out.push(if n == 1 || one == cadrega_i18n::t("shell.orchestra.running") {
                one.to_owned()
            } else {
                cadrega_i18n::tf("shell.timeline.all", &[("many", many)])
            }),
            1 => out.push(format!("1 {one}")),
            n => out.push(format!("{n} {many}")),
        }
    }
    out.join(" · ")
}

/// Chats the agent started, on one line as its agents are (`AgentsRow`): each chat's provider
/// mark where an agent's creature would be, still (a mark that does not move asks for no
/// frames), their titles, and beside them in one line what is useful: for one chat its role or
/// model, then what it is doing while it works or its state when it is not plainly working;
/// for several, how many are in each state. That part shimmers while any is at work, as the
/// agents' event does. A press on a mark, or on the line of one chat, brings that chat in front
/// (it is a conversation, not a lane); the line of several opens the Subagenti panel's list.
fn chats_row(cx: &mut Cx, chats: &[ChatLine], y: f32, width: f32) -> f32 {
    let look = cx.look;
    let x = INSET;
    let w = width - 2. * INSET;
    let st = St::new(BODY, Some(BODY_LINE), look.secondary).align("left");
    let toggle_at = cx.out.blocks.len();
    let hit = cx.out.hit(rect(x, y, w, BODY_LINE), match chats {
        [one] => HitKind::Agent(one.id.clone()),
        _ => HitKind::Agents,
    }, true);
    cx.out.focusable(hit, "work-item-toggle", Ring::Outline { width: 2., offset: 3., color: look.focus_toggle, radius: 0. }, toggle_at, st.clone());
    let mut mx = x;
    for c in chats {
        let r = rect(mx, y + 6., 16., 16.);
        let at = cx.out.blocks.len();
        cx.out.op(Paint::Svg { rect: r, markup: crate::sidebar::marks::markup(&c.provider), color: if c.elsewhere { look.muted_work } else { look.secondary } });
        cx.out.block("icon.agent-mark", r, st.clone());
        if chats.len() > 1 {
            let h = cx.out.hit(r, HitKind::Agent(c.id.clone()), true);
            cx.out.focusable(h, "wait-mark", Ring::Outline { width: 1., offset: -1., color: look.focus_toggle, radius: 4. }, at, st.clone().radius(4.));
        }
        mx += 16. + 3.;
    }
    let tx = mx - 3. + 8.;
    let tst = st.clone().ws("nowrap");
    let names = join_names(&chats.iter().map(|c| c.title.clone()).collect::<Vec<_>>());
    // Their own agents first: the piece the starter's row lost before (docs/orchestra.md), short,
    // so a long title cuts its role and what it is doing before it.
    let agents = own_work_piece(chats.iter().map(|c| c.agents).sum(), chats.iter().map(|c| c.agents_total).sum(), chats.iter().map(|c| c.jobs).sum());
    let piece = agents.clone();
    let stalled = |cx: &mut Cx, laid: &Laid1| {
        let [one] = chats else { return };
        let Some(since) = one.stalled_since.filter(|_| cx.settings.activity_at.is_some()) else { return };
        let visible = laid.cut.as_ref().map_or(laid.para.text.len(), |(at, ..)| *at);
        if laid.para.text.find(cadrega_i18n::t("shell.timeline.stalledPrefix")).is_some_and(|at| at + cadrega_i18n::t("shell.timeline.stalledPrefix").len() < visible) {
            let unit = if cx.now - since < 3_600_000. { 60_000. } else { 3_600_000. };
            // The first minute says “1 min” until the second minute starts.
            let at = super::out::next_label_change(since, cx.now, unit).max(since + 120_000.);
            cx.out.clocks.push((cx.out.texts.len(), at));
        }
    };
    let detail = match chats {
        [one] => {
            // Its state's word, then its step while it works (design D's vocabulary: «al lavoro
            // · Esegue pnpm bench»).
            let word = one.state.map(str::to_string).or_else(|| one.at_work.then(|| cadrega_i18n::t("shell.orchestra.running").to_string()));
            let now = match (word, one.doing.clone()) {
                (Some(w), Some(d)) => Some(format!("{w} · {d}")),
                (w, d) => w.or(d),
            };
            // A fork's memory says where the chat lives, and only the state it had: its notes,
            // its budget and its agents are the original's, not this chat's.
            if one.elsewhere {
                one.purpose.iter().cloned().chain(now).chain([cadrega_i18n::t("shell.timeline.inTheOriginalChat").to_string()]).collect::<Vec<_>>().join(" · ")
            } else {
                agents.into_iter().chain(one.purpose.iter().cloned()).chain(now).chain(one.signs.iter().cloned()).collect::<Vec<_>>().join(" · ")
            }
        }
        _ => agents.into_iter().chain(chats_summary(chats).split(" · ").filter(|s| !s.is_empty()).map(str::to_string)).collect::<Vec<_>>().join(" · "),
    };
    let detail = if detail.is_empty() { String::new() } else { format!(" · {detail}") };
    let live = chats.iter().any(|c| c.at_work);
    // Memories alone on the line: their names in the quiet ink too.
    let names_ink = if chats.iter().all(|c| c.elsewhere) { look.muted_work } else { look.secondary };
    let room = x + w - tx;
    // A title too long for the line with its agents' piece is the part cut, not the piece: the
    // title ellipsized to leave it room, the rest after it (cut in its turn).
    if let Some(piece) = piece {
        let one = |cx: &mut Cx, text: String, ink, class| cx.text(&[span(text, BODY, ink, class, &tst)], Flow::one_line(BODY_LINE, BODY), None, Role::Block).width;
        // With room for the ellipsis that cuts what follows it.
        let piece_w = one(cx, format!(" · {piece} …"), look.muted_work, "work-agents-event");
        let names_w = one(cx, names.clone(), names_ink, "work-agents-names");
        if names_w + piece_w > room {
            let cut = (room - piece_w).max(48.).min(names_w);
            let laid = cx.text(&[span(names, BODY, names_ink, "work-agents-names", &tst)], Flow::one_line(BODY_LINE, BODY).ellipsis(), Some(cut), Role::Block);
            let nw = laid.width;
            let t = cx.out.text(laid, tx, y + 1., Vec::new());
            cx.out.text_block("work-item-title", rect(tx, y + 1., nw, BODY_LINE), tst.clone(), t);
            let laid = cx.text(&[span(detail.clone(), BODY, look.muted_work, "work-agents-event", &tst)], Flow::one_line(BODY_LINE, BODY).ellipsis(), Some((room - nw).max(0.)), Role::Block);
            let dw = laid.width;
            let len = laid.para.text.len();
            let shimmers = if live { vec![Shimmer { range: 0..len, x: 0., w: dw, base: look.shimmer_base, shine: look.shimmer_shine, band: 0.15 }] } else { Vec::new() };
            stalled(cx, &laid);
            let t = cx.out.text(laid, tx + nw, y + 1., shimmers);
            cx.out.text_block("work-item-title", rect(tx + nw, y + 1., dw, BODY_LINE), tst, t);
            cx.out.reads_executions = true;
            return BODY_LINE;
        }
    }
    let spans = [span(names, BODY, names_ink, "work-agents-names", &tst), span(detail.clone(), BODY, look.muted_work, "work-agents-event", &tst)];
    let laid = cx.text(&spans, Flow::one_line(BODY_LINE, BODY).ellipsis(), Some(x + w - tx), Role::Block);
    let tw = laid.width;
    let total = laid.para.text.len();
    let names_end = total.saturating_sub(detail.len());
    let ew = laid.para.items.iter().filter(|i| i.range.start >= names_end).map(|i| i.width()).sum::<f32>();
    stalled(cx, &laid);
    let shimmers = if live && !detail.is_empty() { vec![Shimmer { range: names_end..total, x: tw - ew, w: ew, base: look.shimmer_base, shine: look.shimmer_shine, band: 0.15 }] } else { Vec::new() };
    let t = cx.out.text(laid, tx, y + 1., shimmers);
    cx.out.text_block("work-item-title", rect(tx, y + 1., tw, BODY_LINE), tst, t);
    cx.out.reads_executions = true;
    BODY_LINE
}

// ── The plan card ────────────────────────────────────────────────────────────────────────

/// An actionable plan (`PlanCard`): "Plan", its title, copy and expand; the plan cropped to
/// 240px and fading until expanded.
fn plan_card(cx: &mut Cx, item: &Item, y: f32, x: f32, w: f32) -> f32 {
    let look = cx.look;
    let (steps, markdown) = plan_of(item);
    let key = format!("plan:{}", item.id);
    let expanded = *cx.state.local.get(&key).unwrap_or(&false);
    let surface = look.plan.clone();
    let bw = surface.border.map_or(1., |b| b.0);
    let bg = match &surface.fill {
        crate::kit::css::Paint::Solid(c) => Some(*c),
        _ => None,
    };
    let st = St::new(Font::sans(16.), Some(normal(16.)), look.ink).border([bw; 4], surface.border.map_or(gpui::transparent_black(), |b| b.1)).radius(surface.radius).bg(bg);
    let mark = cx.out.mark();
    let ground = cx.out.ops.len();
    let card = cx.out.block("plan-card", rect(x, y, w, 0.), st);
    let parent = cx.out.parent.replace(card);
    let ix = x + bw;
    let iw = w - 2. * bw;
    // The header: 42px at least, 9 10 4 14, its items centred, 8px apart.
    let hy = y + bw;
    let content_h = 42. - 13.;
    let badge_font = Font::sans(15.).weight(500);
    let line = normal(15.);
    let bst = St::new(badge_font, Some(line), look.verb);
    let badge = cx.text(&[span(cadrega_i18n::t("shell.timeline.plan"), badge_font, look.verb, "plan-card-badge", &bst)], Flow::one_line(line, badge_font), None, Role::Block);
    let bx = ix + 14.;
    let by = hy + 9. + (content_h - line) / 2.;
    let bw_text = badge.width;
    let badge_block_w = 15. + 6. + bw_text;
    let bt = cx.out.text(badge, bx + 21., by, Vec::new());
    let bb = cx.out.text_block("plan-card-badge", rect(bx, by, badge_block_w, line), bst.clone(), bt);
    let p = cx.out.parent.replace(bb);
    cx.out.icon(rect(bx, by + 3., 15., 15.), "list", look.verb, bst.clone());
    cx.out.parent = p;
    let title = markdown.lines().find_map(|l| {
        let t = l.trim_start_matches('#');
        let hashes = l.len() - t.len();
        ((1..=3).contains(&hashes) && t.starts_with(char::is_whitespace)).then(|| t.trim().chars().take(96).collect::<String>())
    });
    let title = title.unwrap_or_else(|| cadrega_i18n::t("shell.timeline.proposedPlan").into());
    let actions_w = 26. + 8. + 26.;
    let tx = bx + badge_block_w + 8.;
    let tw = (ix + iw - 10. - actions_w - 8. - tx).max(0.);
    let tfont = Font::sans(15.);
    let tst = St::new(tfont, Some(line), look.detail).ws("nowrap");
    let tl = cx.text(&[span(title, tfont, look.detail, "plan-card-title", &tst)], Flow::one_line(line, tfont).ellipsis(), Some(tw), Role::Block);
    let t = cx.out.text(tl, tx, by, Vec::new());
    cx.out.text_block("plan-card-title", rect(tx, by, tw, line), tst, t);
    // The two actions, 26px, their icons 14px.
    let text = match &steps {
        Some(s) => s.iter().map(|s| format!("- {}", s.get("step").or_else(|| s.get("content")).and_then(Value::as_str).unwrap_or(""))).collect::<Vec<_>>().join("\n"),
        None => markdown.clone(),
    };
    let ax = ix + iw - 10. - actions_w;
    let ay = hy + 9. + (content_h - 26.) / 2.;
    let ist = St::new(Font::sans(16.), Some(normal(16.)), look.detail);
    let action_st = ist.clone().radius(7.).align("left");
    let ring = Ring::Outline { width: 1., offset: 2., color: look.focus_button, radius: 7. };
    let at = cx.out.blocks.len();
    let copy = cx.out.hit(rect(ax, ay, 26., 26.), HitKind::CopyPlan(text), true);
    cx.out.focusable(copy, "plan-card-action", ring.clone(), at, action_st.clone());
    hover_ground(cx, rect(ax, ay, 26., 26.), 7., look.plan_hover, copy);
    inked_icon(cx, rect(ax + 6., ay + 6., 14., 14.), "copy", look.detail, look.text, copy, ist.clone());
    let at = cx.out.blocks.len();
    let exp = cx.out.hit(rect(ax + 34., ay, 26., 26.), HitKind::PlanExpand(key.clone()), true);
    cx.out.focusable(exp, "plan-card-action", ring, at, action_st);
    hover_ground(cx, rect(ax + 34., ay, 26., 26.), 7., look.plan_hover, exp);
    inked_icon(cx, rect(ax + 40., ay + 6., 14., 14.), if expanded { "minimize" } else { "expand" }, look.detail, look.text, exp, ist);
    let mut h = bw + 42.;
    // The body: 8 14 14.
    h += 8.;
    match &steps {
        Some(s) => {
            let live = cx.data.turns.get(&item.run_id).is_some_and(|t| t.status == TurnStatus::Running);
            h += plan_steps(cx, s, false, y + h, ix + 14., iw - 28., live);
        }
        None => {
            let docs = vec![parse(&markdown)];
            let (laid, escape) = markdown_at(cx.shaper, &look.md, &docs, iw - 28., 14., 24.5, look.plan_md);
            // `.plan-card-markdown > :first-child { margin-top: 0 }`; the last child's
            // margin is the card's (it is no grid).
            let lh = absorb_markdown(cx, laid, ix + 14., y + h + escape.0);
            h += escape.0 + lh + laid_last_margin(&docs);
        }
    }
    h += 14. + bw;
    let full = h;
    let shown = if expanded { full } else { full.min(240.) };
    cx.out.parent = parent;
    cx.out.blocks[card].rect.h = shown;
    let r = rect(x, y, w, shown);
    cx.out.ops.insert(ground, Op { paint: Paint::Surface { rect: r, surface: Box::new(surface), corners: look.corners }, alpha: cx.out.alpha, clip: cx.out.clip, vis: cx.out.vis, dy: 0. });
    cx.out.clip_since(&Mark0 { ops: mark.ops + 1, ..mark }, rect(x + bw, y + bw, w - 2. * bw, shown - 2. * bw));
    if !expanded {
        // `::after`: 62px over the bottom, inside the border, fading to the card.
        let (mid, end) = look.plan_fade;
        cx.out.op(Paint::Gradient { rect: rect(x + bw, y + shown - bw - 62., w - 2. * bw, 62.), stops: vec![(Hsla { a: 0., ..mid }, 0.), (mid, 0.44), (end, 1.)], radius: [0., 0., 11., 11.] });
    }
    shown
}

/// The bottom margin a plan's Markdown keeps inside its card (`p:last-child` has none).
fn laid_last_margin(_docs: &[crate::timeline::markdown::Doc]) -> f32 {
    0.
}

/// An action's icon: grey, inked under the pointer or with the keyboard (`:hover`,
/// `:focus-visible { color: var(--text) }`). One block, the grey one's.
#[allow(clippy::too_many_arguments)]
fn inked_icon(cx: &mut Cx, r: Rect, name: &str, color: Hsla, ink: Hsla, hit: usize, st: St) {
    let vis = cx.out.vis;
    cx.out.vis = Vis::NotHover(hit);
    let b = cx.out.icon(r, name, color, st);
    cx.out.blocks[b].vis = vis;
    cx.out.blocks[b].hover_ink = Some((hit, ink));
    cx.out.blocks[b].visible = vis == Vis::Always && cx.out.alpha > 0.;
    cx.out.vis = Vis::Hover(hit);
    cx.out.op(Paint::Icon { rect: r, path: format!("icons/{name}.svg").into(), color: ink });
    cx.out.vis = vis;
    let _ = ink;
}

fn hover_ground(cx: &mut Cx, r: Rect, radius: f32, color: Hsla, hit: usize) {
    let vis = cx.out.vis;
    cx.out.vis = Vis::Hover(hit);
    cx.out.op(Paint::Quad { rect: r, fill: color, radius, border: [0.; 4], border_color: color });
    cx.out.vis = vis;
}

// ── The turn's actions ───────────────────────────────────────────────────────────────────

/// Whether a turn's fork is drawn, and pressable: this Mac's timeline draws it, faded without a
/// checkpoint to fork from; a paired Computer's reader forks nothing (timeline/reader.rs), so it
/// draws no fork at all, not even a faded one that would promise it later.
fn fork_drawn(serves: crate::timeline::reader::Serves, run: &str, forkable: bool) -> Option<bool> {
    serves.hit(&HitKind::Fork(run.to_string())).then_some(forkable)
}

/// Copy, fork and the time the turn ended (`TurnActions`): seen on the latest turn, else
/// under the pointer; laid out either way.
fn turn_actions(cx: &mut Cx, turn: &Turn, answer: &[String], latest: bool, y: f32) -> f32 {
    let look = cx.look;
    let top = y + 16.;
    let mark = cx.out.mark();
    let mut ax = -2.;
    let ist = St::new(Font::sans(16.), Some(normal(16.)), look.muted).align("left");
    let replies: Vec<&Item> = answer.iter().filter_map(|id| cx.data.items.get(id)).filter(|i| i.kind == ItemKind::Assistant).collect();
    // A turn's action with the keyboard shows its hover (`.turn-action:focus-visible`), and in
    // the light theme the button rule's outline too.
    let ring = Ring::Hover((!look.dark()).then_some((1., 2., look.focus_button, 8.)));
    let action_st = ist.clone().color(look.text).bg(Some(look.action_hover)).radius(8.);
    if replies.iter().any(|i| !js_blank(&i.text)) {
        let at = cx.out.blocks.len();
        let hit = cx.out.hit(rect(ax, top, 30., 30.), HitKind::CopyAnswer(replies.iter().map(|i| i.id.clone()).collect()), true);
        cx.out.focusable(hit, "turn-action", ring.clone(), at, action_st.clone());
        hover_ground(cx, rect(ax, top, 30., 30.), 8., look.action_hover, hit);
        inked_icon(cx, rect(ax + 6.5, top + 6.5, 17., 17.), "copy", look.muted, look.text, hit, ist.clone());
        ax += 35.;
    }
    // ForkTurnAction: disabled (`opacity: 0.38`) without a checkpoint to fork from.
    let provider = turn.rest.get("selection").and_then(|s| s.get("provider")).and_then(Value::as_str);
    let forkable = if provider == Some("antigravity") { turn.end_seq.is_some() } else { turn.checkpoint.as_ref().is_some_and(|c| !c.is_null()) };
    match fork_drawn(cx.settings.serves, &turn.run_id, forkable) {
        Some(true) => {
            let at = cx.out.blocks.len();
            let hit = cx.out.hit(rect(ax, top, 30., 30.), HitKind::Fork(turn.run_id.clone()), true);
            cx.out.focusable(hit, "turn-action", ring.clone(), at, action_st.clone());
            hover_ground(cx, rect(ax, top, 30., 30.), 8., look.action_hover, hit);
            inked_icon(cx, rect(ax + 6.5, top + 6.5, 17., 17.), "forkChat", look.muted, look.text, hit, ist.clone());
            ax += 30. + 5.;
        }
        Some(false) => {
            let icon = cx.out.mark();
            cx.out.icon(rect(ax + 6.5, top + 6.5, 17., 17.), "forkChat", look.muted, ist.clone());
            cx.out.fade_since(&icon, 0.38);
            ax += 30. + 5.;
        }
        None => {}
    }
    // The turn among the chat's chapters, or not (Claude's «Aggiungi ai capitoli»): the
    // ruler's tick comes or goes (timeline/chapters.rs).
    if !turn.run_id.is_empty() {
        let chapter = cx.data.extra.chapters.contains(&turn.run_id);
        let at = cx.out.blocks.len();
        let hit = cx.out.hit(rect(ax, top, 30., 30.), HitKind::Chapter(turn.run_id.clone()), true);
        cx.out.focusable(hit, "turn-action", ring, at, action_st);
        hover_ground(cx, rect(ax, top, 30., 30.), 8., look.action_hover, hit);
        inked_icon(cx, rect(ax + 6.5, top + 6.5, 17., 17.), if chapter { "sidebar/pinFilled" } else { "sidebar/pin" }, look.muted, look.text, hit, ist.clone());
        ax += 30. + 5.;
    }
    let mut extra = 0.;
    let mut top = top;
    if let Some(done) = replies.iter().find_map(|i| i.goal_completed.as_ref()) {
        let font = Font::sans(14.).tnum();
        let line = normal(14.);
        let st = St::new(font, Some(line), look.muted);
        let label = cadrega_i18n::tf("composer.goal.achieved", &[("duration", &crate::goal::duration(done.elapsed_seconds))]);
        let laid = cx.text(&[span(label, font, look.muted, "goal-completed", &st)], Flow::one_line(line, font), None, Role::Block);
        let width = laid.width;
        if ax + width + 94. > cx.out.width {
            extra = 26.;
            top += extra;
            ax = -6.;
        } else {
            cx.out.op(Paint::Quad { rect: rect(ax + 1., top + 8., 1., 14.), fill: look.muted.opacity(0.3), radius: 0., border: [0.; 4], border_color: look.muted });
        }
        cx.out.icon(rect(ax + 8., top + 7., 16., 16.), "checkCircle", look.muted, ist.clone());
        ax += 30.;
        let text_y = top + (30. - line) / 2.;
        let t = cx.out.text(laid, ax, text_y, Vec::new());
        cx.out.text_block("goal-completed", rect(ax, text_y, width, line), st, t);
        ax += width;
    }
    let ended = turn.ended_at.unwrap_or(turn.started_at);
    if ended.is_finite() {
        let (h, m, _) = local_time(ended);
        let font = Font::sans(15.).tnum();
        let line = normal(15.);
        let tst = St::new(font, Some(line), look.muted);
        let laid = cx.text(&[span(format!("{h:02}:{m:02}"), font, look.muted, "turn-actions__time", &tst)], Flow::one_line(line, font), None, Role::Block);
        let w = laid.width;
        let t = cx.out.text(laid, ax + 7., top + (30. - line) / 2., Vec::new());
        cx.out.text_block("turn-actions__time", rect(ax + 7., top + (30. - line) / 2., w, line), tst, t);
    }
    if !latest {
        cx.out.vis_since(&mark, Vis::RowHover, false);
    }
    16. + 30. + extra
}

// ── The turn's files ─────────────────────────────────────────────────────────────────────

/// Rows shown before the rest fold behind "Mostra altri N file"; rows a page once expanded.
const FIRST_ROWS: usize = 3;
const PAGE_ROWS: usize = 50;

fn rgba(c: Hsla) -> String {
    let r = gpui::Rgba::from(c);
    format!("rgba({},{},{},{})", (r.r * 255.).round(), (r.g * 255.).round(), (r.b * 255.).round(), r.a)
}

/// The page glyph of the card's band (`RunFileSummaryDocumentIcon`, Cadrega 2's), in the
/// card's colours, at the box's 60×78 (its 52×68 view centred in it, as `meet` centres it).
fn document_icon(fill: Hsla, border: Hsla, glyph: Hsla, highlight: Hsla) -> String {
    let (f, b, g, h) = (rgba(fill), rgba(border), rgba(glyph), rgba(highlight));
    let body = "M46 67C48.7614 67 51 64.7614 51 62V12.5068L42.1543 12.5762C40.2297 12.5912 38.6537 11.0494 38.627 9.125L38.5137 1H6C3.23858 1 1 3.23858 1 6V62C1 64.7614 3.23858 67 6 67H46Z";
    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="60" height="78" viewBox="0 0 52 68" fill="none"><g clip-path="url(#c)"><path d="M39.627 9.11133C39.6461 10.4859 40.7718 11.5878 42.1465 11.5771L50.001 11.5156L39.5254 1.8457L39.627 9.11133Z" fill="{f}"/><path d="{body}" fill="{h}" fill-opacity="0.12"/><path d="{body}" fill="{f}"/><path d="{body}" fill="url(#g)"/><path fill-rule="evenodd" clip-rule="evenodd" d="M0 6V62C0 65.3137 2.68629 68 6 68V67C3.23858 67 1 64.7614 1 62V6C1 3.23858 3.23858 1 6 1H38.5137L38.627 9.125C38.6537 11.0494 40.2297 12.5912 42.1543 12.5762L51 12.5068V62C51 64.7614 48.7614 67 46 67V68C49.3137 68 52 65.3137 52 62V12L39 0H6C2.68629 0 0 2.68629 0 6ZM42.1465 11.5771C40.7718 11.5878 39.6461 10.4859 39.627 9.11133L39.5254 1.8457L50.001 11.5156L42.1465 11.5771Z" fill="{b}"/><path d="M6 68H46V67H6V68Z" fill="{b}"/><path d="M26 21.75V34.5833" stroke="{g}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M19.5833 28.1665H32.4166" stroke="{g}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M19.5833 38.25H32.4166" stroke="{g}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></g><defs><linearGradient id="g" x1="26" y1="0" x2="26" y2="68" gradientUnits="userSpaceOnUse"><stop stop-color="{h}" stop-opacity="0.03"/><stop offset="1" stop-color="{h}" stop-opacity="0"/></linearGradient><clipPath id="c"><rect width="52" height="68" fill="white"/></clipPath></defs></svg>"##
    )
}

/// A file of the turn's summary (ReviewFile), as the card reads it.
struct CardFile {
    path: String,
    previous: Option<String>,
    /// None: a large untracked file listed without reading it.
    counts: Option<(u64, u64)>,
    binary: bool,
}

fn card_files(summary: &Value) -> Vec<CardFile> {
    summary.get("files").and_then(Value::as_array).map_or_else(Vec::new, |files| {
        files
            .iter()
            .map(|f| CardFile {
                path: f.get("path").and_then(Value::as_str).unwrap_or("").to_string(),
                previous: f.get("previousPath").and_then(Value::as_str).map(str::to_string),
                counts: f.get("additions").and_then(Value::as_u64).zip(f.get("deletions").and_then(Value::as_u64)),
                binary: f.get("binary").and_then(Value::as_bool).unwrap_or(false),
            })
            .collect()
    })
}

/// `DiffNumbers` at (x, top) on a line of 19.2: "+3 −2", 6px apart, counting up from 0 the
/// first time they are drawn (`AnimatedDiffNumber`). Returns its width at rest.
fn roll_diff_numbers(cx: &mut Cx, key: &str, add: u64, del: u64, x: f32, top: f32) -> f32 {
    let (w, a, _) = diff_numbers(cx, add, del);
    let font = Font::sans(16.).tnum();
    let (additions, deletions) = (cx.look.additions, cx.look.deletions);
    cx.roll(&format!("{key}:+"), &format!("+{add}"), Some("+0"), font, additions, x, top, 19.2);
    cx.roll(&format!("{key}:-"), &format!("-{del}"), Some("-0"), font, deletions, x + a.width + 6., top, 19.2);
    w
}

/// The files a finished turn changed (`WorkspaceDiffCard`), 16px under what is above: a band
/// with the page glyph cut by its lower edge, the count at 18px, the counts and «Controllo»;
/// 38px rows, the folder quiet and the name bright; a band for the rest. The band, «Controllo»
/// and a row open the Revisione tab; the glyph tips back while the card is pointed at. The
/// preview that opens over a row the pointer rests on is Pierre's code in an island of its own
/// (timeline/islands.rs `DiffPreview`), told the card (`HitKind::Region`) and its rows.
fn diff_card(cx: &mut Cx, turn: &Turn, y: f32) -> f32 {
    let Some(diff) = cx.data.extra.diffs.get(&turn.run_id) else { return 0. };
    let state = diff.get("state").and_then(Value::as_str).unwrap_or("complete");
    let count = diff.get("files").and_then(Value::as_u64).unwrap_or(0);
    if turn.status == TurnStatus::Running || state == "unavailable" || (state == "complete" && count == 0) {
        return 0.;
    }
    let look = cx.look;
    let width = cx.out.width;
    let run = turn.run_id.clone();
    let has_files = count > 0;
    let summary = cx.data.summaries.get(&run).filter(|(revision, _)| revision.as_ref() == diff.get("revision")).and_then(|(_, value)| value.as_ref());
    let files = summary.map(card_files).unwrap_or_default();
    let all_key = format!("diff:{run}:all");
    let all = *cx.state.local.get(&all_key).unwrap_or(&false);
    let offset = cx.state.pages.get(&format!("diff:{run}")).copied().unwrap_or(0);
    let total = if summary.is_some() { files.len() } else { count as usize };
    let rows: Vec<&CardFile> = if all { files.iter().skip(offset).take(PAGE_ROWS).collect() } else { files.iter().take(FIRST_ROWS).collect() };
    let placeholders = if summary.is_some() { 0 } else { FIRST_ROWS.min(count as usize) };
    let hidden = total.saturating_sub(FIRST_ROWS);

    let top = y + 16.;
    let surface = look.diff_card.clone();
    let bw = surface.border.map_or(1., |b| b.0);
    let solid = |s: &crate::kit::theme::Surface| match &s.fill {
        crate::kit::css::Paint::Solid(c) => Some(*c),
        _ => None,
    };
    let body = Font::sans(16.);
    let st = St::new(body, Some(normal(16.)), look.ink).border([bw; 4], surface.border.map_or(gpui::transparent_black(), |b| b.1)).radius(surface.radius).bg(solid(&surface));
    let ground = cx.out.ops.len();
    let mark = cx.out.mark();
    let region = cx.out.hit(rect(0., top, width, 0.), HitKind::Region(run.clone()), false);
    let card = cx.out.block("diff-card", rect(0., top, width, 0.), st);
    let parent = cx.out.parent.replace(card);
    let (ix, iw) = (bw, width - 2. * bw);
    let inner = (surface.radius - bw).max(0.);

    // The band: 64px and its rule, 10 14 inside, its items centred 14px apart.
    let hy = top + bw;
    let band = look.diff_band;
    cx.out.op(Paint::Gradient { rect: rect(ix, hy, iw, 64.), stops: vec![(band, 0.), (band, 1.)], radius: [inner, inner, 0., 0.] });
    cx.out.op(Paint::Quad { rect: rect(ix, hy + 64., iw, 1.), fill: look.diff_rule, radius: 0., border: [0.; 4], border_color: look.diff_rule });
    let hst = St::new(body, Some(normal(16.)), look.ink).bg(Some(band)).border([0., 0., 1., 0.], look.diff_rule).pad([10., 14., 10., 14.]);
    let header = cx.out.block("diff-card__header", rect(ix, hy, iw, 65.), hst);
    let hp = cx.out.parent.replace(header);
    if has_files {
        cx.out.hit(rect(ix, hy, iw, 65.), HitKind::Review { run: run.clone(), path: None }, false);
    }
    // The glyph, 60×78 in the 44px content box: the band cuts what passes its lower edge.
    let icon = rect(ix + 14., hy + 10., 60., 78.);
    let first_hit = region;
    let glyph = cx.out.mark();
    let markup: std::sync::Arc<str> = document_icon(look.document_fill, look.border_strong, look.muted, look.text).into();
    cx.out.op(Paint::Picture { rect: icon, markup, tilt: Some(Tilt { hits: first_hit..first_hit, deg: -3., dy: 1., origin: (0.5, 0.78) }) });
    cx.out.clip_since(&glyph, rect(ix, hy, iw, 64.));
    cx.out.block("icon.cadrega-run-file-summary__document-icon", icon, St::new(body, Some(normal(16.)), look.ink));
    // «Controllo», 32px, 12px in, 14px from the right.
    let bfont = body;
    let label = cx.text(&[span(cadrega_i18n::t("shell.timeline.review"), bfont, look.text, "diff-card__review", &St::new(bfont, Some(16.), look.text))], Flow::one_line(16., bfont), None, Role::Block);
    let bwid = label.width + 24.;
    let button = rect(ix + iw - 14. - bwid, hy + 10. + 6., bwid, 32.);
    // The heading: the count at 18px on 22.5, 2px, the counts on their 19.2 line.
    let hx = ix + 14. + 60. + 14.;
    let heading_h = 22.5 + 2. + 19.2;
    let htop = hy + 10. + (44. - heading_h) / 2.;
    let title = if count == 1 { cadrega_i18n::t("shell.timeline.1FileChanged").to_string() } else { cadrega_i18n::tf("shell.timeline.filesChanged", &[("count", &(count).to_string())]) };
    cx.roll(&format!("diff:{run}:title"), &title, None, Font::sans(18.).weight(500), look.text, hx, htop, 22.5);
    let stop = htop + 22.5 + 2.;
    let additions = diff.get("additions").and_then(Value::as_u64).unwrap_or(0);
    let deletions = diff.get("deletions").and_then(Value::as_u64).unwrap_or(0);
    let (_, numbers, _) = diff_numbers(cx, additions, deletions);
    let baseline = stop + numbers.baseline();
    let mut sx = hx + roll_diff_numbers(cx, &format!("diff:{run}:sum"), additions, deletions, hx, stop) + 10.;
    let binaries = diff.get("binaryFiles").and_then(Value::as_u64).unwrap_or(0);
    let state_label = match state {
        "live" => Some(cadrega_i18n::t("shell.sidebar.running")),
        "reconciling" => Some(cadrega_i18n::t("shell.timeline.checking")),
        "incomplete" => Some(cadrega_i18n::t("shell.timeline.incomplete")),
        _ => None,
    };
    let small = Font::sans(13.);
    let words: Vec<String> = [(binaries > 0).then(|| format!("{binaries} {}", if binaries == 1 { cadrega_i18n::t("shell.timeline.binary") } else { cadrega_i18n::t("shell.timeline.binaries") })), state_label.map(str::to_string)].into_iter().flatten().collect();
    for w in words {
        let wst = St::new(small, Some(13. * 1.2), look.muted);
        let laid = cx.text(&[span(w, small, look.muted, "span", &wst)], Flow::one_line(13. * 1.2, small), None, Role::Block);
        let (lw, wy) = (laid.width, baseline - laid.baseline());
        let t = cx.out.text(laid, sx, wy, Vec::new());
        cx.out.text_block("span", rect(sx, wy, lw, 13. * 1.2), wst, t);
        sx += lw + 10.;
    }
    {
        let at = cx.out.blocks.len();
        let surface = look.diff_button.clone();
        let bbw = surface.border.map_or(0., |b| b.0);
        let ground = cx.out.ops.len();
        let h = cx.out.hit(button, HitKind::Review { run: run.clone(), path: None }, true);
        let (hover, hover_rule) = look.diff_button_hover;
        let vis = cx.out.vis;
        cx.out.vis = Vis::Hover(h);
        cx.out.op(Paint::Quad { rect: button, fill: hover, radius: surface.radius, border: [bbw; 4], border_color: hover_rule });
        cx.out.vis = vis;
        cx.out.ops.insert(ground, Op { paint: Paint::Surface { rect: button, surface: Box::new(surface.clone()), corners: look.corners }, alpha: cx.out.alpha, clip: cx.out.clip, vis: cx.out.vis, dy: 0. });
        let bst = St::new(bfont, Some(16.), look.text).pad([0., 12., 0., 12.]).radius(surface.radius).bg(solid(&surface)).border([bbw; 4], surface.border.map_or(gpui::transparent_black(), |b| b.1));
        let t = cx.out.text(label, button.x + 12., button.y + 8., Vec::new());
        cx.out.text_block("diff-card__review", button, bst.clone(), t);
        // `.diff-card__review:focus-visible` is its hover, no outline; the light theme's
        // `button:focus-visible` outlines it.
        let ring = Ring::Hover((!look.dark()).then_some((1., 2., look.focus_button, surface.radius)));
        cx.out.focusable(h, "diff-card__review", ring, at, bst.bg(Some(hover)).border([bbw; 4], hover_rule));
    }
    cx.out.parent = hp;

    // The rows: 38px, 14px in, the path and its counts 16px apart.
    let mut ry = hy + 65.;
    let line = 16. * 1.3;
    let button_ring = Ring::Outline { width: 1., offset: 2., color: look.focus_button, radius: 0. };
    for f in &rows {
        let r = rect(ix, ry, iw, 38.);
        let at = cx.out.blocks.len();
        let h = cx.out.hit(r, HitKind::Review { run: run.clone(), path: Some(f.path.clone()) }, true);
        cx.out.focusable(h, "diff-card__file", button_ring.clone(), at, St::new(body, Some(line), look.text).align("left").pad([0., 14., 0., 14.]));
        hover_ground(cx, r, 0., look.diff_row_hover, h);
        // What is on the right: the counts, or why there are none.
        let right_w = match (f.binary, f.counts) {
            (false, Some((a, d))) => diff_numbers(cx, a, d).0,
            _ => {
                let w = if f.binary { cadrega_i18n::t("shell.timeline.binaryTitle") } else { cadrega_i18n::t("shell.timeline.notCounted") };
                let wst = St::new(small, Some(13. * 1.3), look.muted);
                let laid = cx.text(&[span(w, small, look.muted, "diff-card__binary", &wst)], Flow::one_line(13. * 1.3, small), None, Role::Block);
                laid.width
            }
        };
        let rx = ix + iw - 14. - right_w;
        // The path gives way from its folder first (`flex: 0 100 auto` against `0 1 auto`).
        let (slash, name) = match f.path.rfind('/') {
            Some(i) => (format!("{}{}", f.previous.as_ref().map(|p| format!("{p} → ")).unwrap_or_default(), &f.path[..=i]), f.path[i + 1..].to_string()),
            None => (f.previous.as_ref().map(|p| format!("{p} → ")).unwrap_or_default(), f.path.clone()),
        };
        let avail = (rx - 16. - (ix + 14.)).max(0.);
        let dst = St::new(body, Some(line), look.muted).ws("nowrap");
        let nst = St::new(body, Some(line), look.text).ws("nowrap");
        let dn = cx.text(&[span(slash.clone(), body, look.muted, "diff-card__dir", &dst)], Flow::one_line(line, body), None, Role::Block).width;
        let nn = cx.text(&[span(name.clone(), body, look.text, "diff-card__name", &nst)], Flow::one_line(line, body), None, Role::Block).width;
        let (mut dw, mut nw) = (if slash.is_empty() { 0. } else { dn }, nn);
        let over = dw + nw - avail;
        if over > 0. {
            let (sd, sn) = (100. * dw, nw);
            let cut = (over * sd / (sd + sn)).min(dw);
            dw -= cut;
            nw = (nw - (over - cut)).max(0.);
        }
        let ty = ry + (38. - line) / 2.;
        let mut px = ix + 14.;
        if !slash.is_empty() {
            let laid = cx.text(&[span(slash, body, look.muted, "diff-card__dir", &dst)], Flow::one_line(line, body).ellipsis(), Some(dw), Role::Block);
            let t = cx.out.text(laid, px, ty, Vec::new());
            cx.out.text_block("diff-card__dir", rect(px, ty, dw, line), dst.clone(), t);
            px += dw;
        }
        let laid = cx.text(&[span(name, body, look.text, "diff-card__name", &nst)], Flow::one_line(line, body).ellipsis(), Some(nw), Role::Block);
        let t = cx.out.text(laid, px, ty, Vec::new());
        cx.out.text_block("diff-card__name", rect(px, ty, nw, line), nst.clone(), t);
        match (f.binary, f.counts) {
            (false, Some((a, d))) => {
                roll_diff_numbers(cx, &format!("diff:{run}:{}", f.path), a, d, rx, ry + (38. - 19.2) / 2.);
            }
            _ => {
                let w = if f.binary { cadrega_i18n::t("shell.timeline.binaryTitle") } else { cadrega_i18n::t("shell.timeline.notCounted") };
                let wl = 13. * 1.3;
                let wst = St::new(small, Some(wl), look.muted);
                let laid = cx.text(&[span(w, small, look.muted, "diff-card__binary", &wst)], Flow::one_line(wl, small), None, Role::Block);
                let lw = laid.width;
                let wy = ry + (38. - wl) / 2.;
                let t = cx.out.text(laid, rx, wy, Vec::new());
                cx.out.text_block("diff-card__binary", rect(rx, wy, lw, wl), wst, t);
            }
        }
        ry += 38.;
    }
    ry += 38. * placeholders as f32;
    let mut bottom_round = true;
    // The rest behind a band: "Mostra altri N file", its chevron 8px after.
    if !all && hidden > 0 {
        let r = rect(ix, ry, iw, 38.);
        let more = if hidden == 1 { cadrega_i18n::t("shell.timeline.showOneMoreFile").to_string() } else { cadrega_i18n::tf("shell.timeline.showMoreFiles", &[("hidden", &(hidden).to_string())]) };
        let mst = St::new(body, Some(normal(16.)), look.text).bg(Some(band)).border([1., 0., 0., 0.], look.diff_rule).pad([0., 14., 0., 14.]);
        let at = cx.out.blocks.len();
        let fade = cx.out.mark();
        cx.out.op(Paint::Gradient { rect: r, stops: vec![(band, 0.), (band, 1.)], radius: [0., 0., inner, inner] });
        let enabled = summary.is_some();
        let h = enabled.then(|| cx.out.hit(r, HitKind::Local(all_key.clone()), true));
        if let Some(h) = h {
            let vis = cx.out.vis;
            cx.out.vis = Vis::Hover(h);
            cx.out.op(Paint::Gradient { rect: r, stops: vec![(look.diff_more_hover, 0.), (look.diff_more_hover, 1.)], radius: [0., 0., inner, inner] });
            cx.out.vis = vis;
        }
        cx.out.op(Paint::Quad { rect: rect(ix, ry, iw, 1.), fill: look.diff_rule, radius: 0., border: [0.; 4], border_color: look.diff_rule });
        let b = cx.out.block("diff-card__more", r, mst.clone());
        let mp = cx.out.parent.replace(b);
        let ly = ry + 1. + (37. - normal(16.)) / 2.;
        let tw = cx.roll(&format!("diff:{run}:more"), &more, None, body, look.text, ix + 14., ly, normal(16.));
        cx.out.icon(rect(ix + 14. + tw + 8., ry + 1. + (37. - 14.) / 2., 14., 14.), "down", look.muted, St::new(body, Some(normal(16.)), look.muted));
        cx.out.parent = mp;
        if let Some(h) = h {
            cx.out.focusable(h, "diff-card__more", button_ring.clone(), at, mst);
        } else {
            // `button:disabled { opacity: .42 }` while the files are asked for.
            cx.out.fade_since(&fade, 0.42);
        }
        ry += 38.;
        bottom_round = false;
    }
    // Pages of fifty once expanded: "Precedenti", where, "Successivi".
    if all && total > PAGE_ROWS {
        let nl = 13. * 1.4;
        let nst = St::new(small, Some(nl), look.muted);
        let ny = ry + 6.;
        let shown = rows.len();
        let mid = cadrega_i18n::tf("shell.timeline.of", &[("value", &(offset + 1).to_string()), ("second", &(offset + shown).to_string()), ("total", &(total).to_string())]);
        let place = |cx: &mut Cx, text: &str, x: Option<f32>, right: bool, target: Option<usize>| {
            let color = if target.is_some() || x.is_none() { if x.is_none() { look.muted } else { look.text } } else { look.faint };
            let laid = cx.text(&[span(text.to_string(), small, color, "", &nst)], Flow::one_line(nl, small), None, Role::Block);
            let lw = laid.width;
            let lx = match x {
                Some(x) if right => x - lw,
                Some(x) => x,
                None => ix + iw / 2. - lw / 2.,
            };
            let mark = cx.out.mark();
            let t = cx.out.text(laid, lx, ny, Vec::new());
            cx.out.text_block(if x.is_none() { "span" } else { "button" }, rect(lx, ny, lw, nl), nst.clone().color(color), t);
            match target {
                Some(o) => {
                    let h = cx.out.hit(rect(lx, ny, lw, nl), HitKind::Page { key: format!("diff:{run}"), offset: o }, true);
                    cx.out.focusable(h, "button", Ring::Outline { width: 1., offset: 2., color: look.focus_button, radius: 0. }, mark.blocks, nst.clone().color(color));
                }
                None if x.is_some() => cx.out.fade_since(&mark, 0.42),
                None => {}
            }
        };
        place(cx, cadrega_i18n::t("shell.sidebar.older"), Some(ix + 14.), false, (offset > 0).then(|| offset.saturating_sub(PAGE_ROWS)));
        place(cx, &mid, None, false, None);
        place(cx, cadrega_i18n::t("shell.timeline.next"), Some(ix + iw - 14.), true, (offset + PAGE_ROWS < total).then_some(offset + PAGE_ROWS));
        ry += 6. + nl + 10.;
    }
    // What the card says of itself: other chats in the folder, a partial list, an error.
    let shared = diff.get("sharedWith").and_then(Value::as_array).map_or(0, |a| a.len());
    let mut notes = Vec::new();
    if shared == 1 {
        notes.push(cadrega_i18n::t("shell.timeline.sharedFolderOne").to_string());
    } else if shared > 1 {
        notes.push(cadrega_i18n::tf("shell.timeline.sharedFolderMany", &[("shared", &(shared).to_string())]));
    }
    if summary.and_then(|s| s.get("truncated")).and_then(Value::as_bool) == Some(true) {
        notes.push(cadrega_i18n::t("shell.timeline.tooManyNewFilesThe").into());
    }
    if let Some(e) = diff.get("error").and_then(Value::as_str).filter(|e| !e.is_empty()) {
        notes.push(e.to_string());
    }
    for n in notes {
        let nl = 13. * 1.4;
        let nst = St::new(small, Some(nl), look.muted).pad([8., 14., 10., 14.]);
        let laid = cx.text(&[span(n, small, look.muted, "diff-card__note", &nst)], Flow::wrapping(nl, small, Wrap::Normal), Some(iw - 28.), Role::Block);
        let lh = laid.height();
        let t = cx.out.text(laid, ix + 14., ry + 8., Vec::new());
        cx.out.text_block("diff-card__note", rect(ix, ry, iw, lh + 18.), nst, t);
        ry += lh + 18.;
    }
    let _ = bottom_round;
    let h = ry + bw - top;
    cx.out.parent = parent;
    cx.out.blocks[card].rect.h = h;
    cx.out.hits[region].rect.h = h;
    let end = cx.out.hits.len();
    for op in &mut cx.out.ops[mark.ops..] {
        if let Paint::Picture { tilt: Some(t), .. } = &mut op.paint {
            t.hits = region..end;
        }
    }
    let r = rect(0., top, width, h);
    cx.out.ops.insert(ground, Op { paint: Paint::Surface { rect: r, surface: Box::new(surface), corners: look.corners }, alpha: cx.out.alpha, clip: cx.out.clip, vis: cx.out.vis, dy: 0. });
    // `overflow: hidden`: the card's inside clips what it holds (and what rings it draws).
    cx.out.clip_since(&Mark0 { ops: mark.ops + 1, ..mark }, rect(ix, top + bw, iw, h - 2. * bw));
    16. + h
}

// ── Pictures, and a Bot's words ──────────────────────────────────────────────────────────

/// A picture cut to a box's proportions (`object-fit: cover`), about its centre; kept by the
/// picture and the box's shape.
fn covered(id: &str, image: &std::sync::Arc<gpui::RenderImage>, w: f32, h: f32) -> std::sync::Arc<gpui::RenderImage> {
    use std::sync::{Arc, Mutex, OnceLock};
    static CACHE: OnceLock<Mutex<HashMap<(String, u32, u32), Arc<gpui::RenderImage>>>> = OnceLock::new();
    let size = image.size(0);
    let (iw, ih) = (size.width.0.max(1) as f32, size.height.0.max(1) as f32);
    let target = w / h.max(0.01);
    let (cw, ch) = if iw / ih > target { ((ih * target).round().max(1.), ih) } else { (iw, (iw / target).round().max(1.)) };
    if cw >= iw && ch >= ih {
        return image.clone();
    }
    let key = (id.to_string(), cw as u32, ch as u32);
    let cache = CACHE.get_or_init(Default::default);
    if let Some(c) = cache.lock().ok().and_then(|c| c.get(&key).cloned()) {
        return c;
    }
    let Some(bytes) = image.as_bytes(0) else { return image.clone() };
    let (x0, y0) = (((iw - cw) / 2.).floor() as usize, ((ih - ch) / 2.).floor() as usize);
    let (cw, ch, stride) = (cw as usize, ch as usize, iw as usize * 4);
    let mut data = Vec::with_capacity(cw * ch * 4);
    for row in y0..y0 + ch {
        let start = row * stride + x0 * 4;
        data.extend_from_slice(&bytes[start..start + cw * 4]);
    }
    let Some(buffer) = image::ImageBuffer::from_raw(cw as u32, ch as u32, data) else { return image.clone() };
    let cut = Arc::new(gpui::RenderImage::new(smallvec::smallvec![image::Frame::new(buffer)]));
    if let Ok(mut c) = cache.lock() {
        if c.len() > 64 {
            // Their textures go too (`take_dropped_cuts`): a cut let go here stayed on the GPU.
            let mut dropped = dropped_cuts().lock().unwrap_or_else(|e| e.into_inner());
            dropped.extend(c.drain().map(|(_, cut)| cut));
        }
        c.insert(key, cut.clone());
    }
    cut
}

fn dropped_cuts() -> &'static std::sync::Mutex<Vec<std::sync::Arc<gpui::RenderImage>>> {
    static DROPPED: std::sync::OnceLock<std::sync::Mutex<Vec<std::sync::Arc<gpui::RenderImage>>>> = std::sync::OnceLock::new();
    DROPPED.get_or_init(Default::default)
}

/// The cut pictures `covered` let go since last asked, for the timeline to free their textures.
pub fn take_dropped_cuts() -> Vec<std::sync::Arc<gpui::RenderImage>> {
    std::mem::take(&mut *dropped_cuts().lock().unwrap_or_else(|e| e.into_inner()))
}

/// The pictures a record returned (`Attachments` over `item.media`), from (x, y), wrapping at
/// `w`: in a flow card 144 × 82 frames (124 × 72 in a narrow column) 6px apart, the picture covering each; in the details one
/// row height (`clamp(120px, 22vh, 240px)`) at the file's proportions, 8px apart, the picture
/// contained. Returns the height they take.
fn pictures(cx: &mut Cx, item: &Item, x: f32, y: f32, w: f32, in_card: bool) -> f32 {
    let look = cx.look;
    let files: Vec<&Value> = item.media.iter().flatten().filter(|f| f.get("type").and_then(Value::as_str).is_some_and(|t| ["image/png", "image/jpeg", "image/gif", "image/webp"].contains(&t))).collect();
    if files.is_empty() {
        return 0.;
    }
    // A card's frames are 124 × 72 in a narrow column (design.css's `@container (max-width:
    // 500px)` on `.attachment-preview`, which the details' own rule outranks).
    let (card_w, card_h) = if look.md.narrow { (124., 72.) } else { (144., 82.) };
    let row_h = if in_card { card_h } else { (cx.settings.viewport * 0.22).clamp(120., 240.) };
    let gap = if in_card { 6. } else { 8. };
    let surface = look.preview.clone();
    let (bw, bc) = surface.border.unwrap_or((1., look.border));
    let bg = surface.fill.solid();
    let font = Font::sans(16.);
    let st = St::new(font, Some(normal(16.)), look.ink);
    let (mut px, mut py) = (x, y);
    for f in files {
        let id = f.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        let kind = f.get("type").and_then(Value::as_str).unwrap_or("image/png").to_string();
        let image = cx.data.extra.pictures.get(&id).cloned();
        let natural = image.as_ref().map(|i| {
            let s = i.size(0);
            (s.width.0 as f32, s.height.0 as f32)
        });
        let declared = f.get("width").and_then(Value::as_f64).zip(f.get("height").and_then(Value::as_f64)).map(|(a, b)| (a as f32, b as f32));
        let ratio = declared.or(natural).map_or(4. / 3., |(a, b)| a / b.max(1.));
        let bw_box = if in_card { card_w } else { (row_h * ratio).min(w) };
        if px > x && px + bw_box > x + w + 0.01 {
            px = x;
            py += row_h + gap;
        }
        let r = rect(px, py, bw_box, row_h);
        let at = cx.out.blocks.len();
        cx.out.op(Paint::Surface { rect: r, surface: Box::new(surface.clone()), corners: look.corners });
        let b = cx.out.block("attachment-preview", r, st.clone().bg(Some(bg)).border([bw; 4], bc).radius(surface.radius));
        let parent = cx.out.parent.replace(b);
        let inner = rect(r.x + bw, r.y + bw, r.w - 2. * bw, r.h - 2. * bw);
        // The picture: covering its frame in a card; contained, its own width at the frame's
        // height and no wider, in the details (`width: auto; max-width: 100%`).
        let shown = if in_card {
            inner
        } else {
            let nr = natural.map_or(ratio, |(a, b)| a / b.max(1.));
            rect(inner.x, inner.y, (inner.h * nr).min(inner.w), inner.h)
        };
        match image {
            Some(image) => {
                let image = if in_card { covered(&id, &image, inner.w, inner.h) } else { image };
                let fitted = if in_card {
                    shown
                } else {
                    // `object-fit: contain` inside the picture's own box.
                    let s = image.size(0);
                    let nr = s.width.0 as f32 / (s.height.0 as f32).max(1.);
                    let (fw, fh) = if shown.w / shown.h > nr { (shown.h * nr, shown.h) } else { (shown.w, shown.w / nr) };
                    rect(shown.x + (shown.w - fw) / 2., shown.y + (shown.h - fh) / 2., fw, fh)
                };
                cx.out.op(Paint::Image { rect: fitted, image, radius: (surface.radius - bw).max(0.) });
            }
            None => {
                if !cx.out.wanted.iter().any(|(w, _)| *w == id) {
                    cx.out.wanted.push((id.clone(), kind));
                }
            }
        }
        cx.out.block("img", shown, st.clone());
        cx.out.parent = parent;
        let h = cx.out.hit(r, HitKind::Picture(id), true);
        cx.out.focusable(h, "attachment-preview", Ring::Outline { width: 1., offset: 2., color: look.focus_button, radius: surface.radius }, at, st.clone().bg(Some(bg)).border([bw; 4], bc).radius(surface.radius));
        px += bw_box + gap;
    }
    py + row_h - y
}

// ── Thumbnails on the lines ──────────────────────────────────────────────────────────────

/// The native list's (marked), as Claude's app shows the pictures a line read or made: a
/// thumbnail `THUMB_H` tall on the 28px line, 6px apart, the last three of them and "+N" 8px
/// before them for the others, 12px after the line's chevron.
pub const THUMB_H: f32 = 26.;
const THUMB_GAP: f32 = 6.;
const THUMB_RADIUS: f32 = 5.;
const THUMBS_SHOWN: usize = 3;
const STRIP_GAP: f32 = 12.;

/// A thumbnail's proportions: the picture's own, held between 1.2 and 1.8 (the picture is cut
/// to them: a page taller than that shows its top, a wider one its middle).
pub fn thumb_ratio(w: f32, h: f32) -> f32 {
    (w / h.max(1.)).clamp(1.2, 1.8)
}

/// The pictures a record returned that the viewer opens (`Attachments`' images).
fn image_media(item: &Item) -> impl Iterator<Item = &Value> {
    item.media.iter().flatten().filter(|f| f.get("type").and_then(Value::as_str).is_some_and(|t| ["image/png", "image/jpeg", "image/gif", "image/webp"].contains(&t)) && f.get("loading").and_then(Value::as_bool) != Some(true))
}

/// A line's strip measured: the thumbnails it shows (each picture's entry, its width), how
/// many more there are and the width of their "+N", and the whole width.
struct Strip<'v> {
    files: Vec<(&'v Value, f32)>,
    more: usize,
    more_w: f32,
    width: f32,
}

/// Measures the strip of these pictures (None without any): the same before and after they
/// come, from the sizes their entries declare, so a line never moves when they do.
fn strip<'v>(cx: &mut Cx, files: &[&'v Value]) -> Option<Strip<'v>> {
    if files.is_empty() {
        return None;
    }
    let more = files.len().saturating_sub(THUMBS_SHOWN);
    let shown: Vec<(&Value, f32)> = files[more..]
        .iter()
        .map(|f| {
            let declared = f.get("width").and_then(Value::as_f64).zip(f.get("height").and_then(Value::as_f64)).map(|(w, h)| (w as f32, h as f32));
            let id = f.get("id").and_then(Value::as_str).unwrap_or("");
            let kept = cx.data.extra.thumbs.get(id).map(|(i, _)| {
                let s = i.size(0);
                (s.width.0 as f32, s.height.0 as f32)
            });
            (*f, THUMB_H * declared.or(kept).map_or(1.6, |(w, h)| thumb_ratio(w, h)))
        })
        .collect();
    let (font, ink) = (BODY.tnum(), cx.look.detail);
    let more_w = if more > 0 { cx.text(&[span(format!("+{more}"), font, ink, "", &St::new(font, Some(BODY_LINE), ink))], Flow::one_line(BODY_LINE, font), None, Role::Marker).width } else { 0. };
    let width = shown.iter().map(|s| s.1).sum::<f32>() + THUMB_GAP * (shown.len() - 1) as f32 + if more > 0 { more_w + 8. } else { 0. };
    Some(Strip { files: shown, more, more_w, width })
}

/// Places a strip on the line at `y`, ending at `right`, faded to `alpha` (it leaves as the
/// line opens). Each thumbnail rises in once its picture has come as a wait's marks do
/// (`wait-mark-in`: from 0.6 of its size and nothing, over 200 ms ease-out), one already there
/// as the line is drawn shows at once; when one more joins, the others move to their places.
/// A thumbnail opens the viewer among `items`' pictures; "+N" is the line's (it opens it).
#[allow(clippy::too_many_arguments)]
fn place_strip(cx: &mut Cx, key: &str, s: &Strip, items: &[String], right: f32, y: f32, alpha: f32) {
    let look = cx.look;
    let mark = cx.out.mark();
    let top = y + (BODY_LINE - THUMB_H) / 2.;
    let (bw, bc) = look.preview.border.unwrap_or((1., look.border));
    let st = St::new(Font::sans(16.), Some(normal(16.)), look.ink).radius(THUMB_RADIUS);
    let mut x = right - s.width;
    if s.more > 0 {
        let font = BODY.tnum();
        let at = right - cx.glide(&format!("thumbs:{key}:more"), right - x);
        cx.out.block("\u{1}work-thumbs-more", rect(at, y, s.more_w, BODY_LINE), St::new(font, Some(BODY_LINE), look.detail));
        // NumericText's: a count that changes rolls, as the group's own numbers do.
        cx.roll(&format!("thumbs:{key}:count"), &format!("+{}", s.more), None, font, look.detail, at, y, BODY_LINE);
        x += s.more_w + 8.;
    }
    let instant = cx.settings.frozen || cx.settings.reduced_motion;
    for (f, w) in &s.files {
        let id = f.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        let r = rect(right - cx.glide(&format!("thumbs:{key}:{id}"), right - x), top, *w, THUMB_H);
        let at = cx.out.blocks.len();
        cx.out.block("\u{1}work-thumb", r, st.clone());
        match cx.data.extra.thumbs.get(&id).cloned() {
            Some((image, came)) => {
                let p = if instant { 1. } else { (((cx.now - came) / 200.) as f32).clamp(0., 1.) };
                let e = ease_out(p);
                let k = 0.6 + 0.4 * e;
                let shown = rect(r.x + r.w * (1. - k) / 2., r.y + r.h * (1. - k) / 2., r.w * k, r.h * k);
                let m0 = cx.out.mark();
                cx.out.op(Paint::Image { rect: shown, image, radius: THUMB_RADIUS * k });
                cx.out.op(Paint::Quad { rect: shown, fill: gpui::transparent_black(), radius: THUMB_RADIUS * k, border: [bw; 4], border_color: bc });
                if p < 1. {
                    cx.out.fade_since(&m0, e);
                    cx.out.animating = true;
                }
            }
            None => {
                let kind = f.get("type").and_then(Value::as_str).unwrap_or("image/png").to_string();
                if !cx.out.thumbs.iter().any(|(w, _)| *w == id) {
                    cx.out.thumbs.push((id.clone(), kind));
                }
            }
        }
        let h = cx.out.hit(r, HitKind::Thumb { id, items: items.to_vec() }, true);
        cx.out.focusable(h, "work-thumb", Ring::Outline { width: 1., offset: 2., color: look.focus_button, radius: THUMB_RADIUS }, at, st.clone());
        x += w + THUMB_GAP;
    }
    if alpha < 1. {
        cx.out.fade_since(&mark, alpha);
    }
}

/// A message with a Bot inside a run (`BotMessageLine`): "Messaggio da", the peers' faces
/// overlapping, their names, at 13px; the words under it behind a 2px rule, 15px on 1.5.
fn bot_line(cx: &mut Cx, item: &Item, m: &Value, y: f32, x: f32, w: f32) -> f32 {
    let look = cx.look;
    let top = y + 4.;
    let font = Font::sans(13.);
    let line = 18.;
    // `.bot-notice { text-align: center }`, its items flex-start in a work row.
    let st = St::new(font, Some(line), look.muted).align("center");
    let chats = &cx.data.extra.chats;
    let peers: Vec<String> = m.get("peers").and_then(Value::as_array).map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default();
    let name_of = |id: &str| {
        chats.get(id).and_then(|c| c.get("bot").and_then(|b| b.get("name")).and_then(Value::as_str).filter(|n| !n.is_empty()).or_else(|| c.get("title").and_then(Value::as_str).filter(|n| !n.is_empty()))).map_or_else(|| item.title.clone(), str::to_string)
    };
    let who = peers.iter().map(|p| name_of(p)).collect::<Vec<_>>().join(", ");
    // The faces: a group's members (not this chat), else the peer; three at most.
    let mut faces: Vec<String> = Vec::new();
    for p in &peers {
        let members: Vec<String> = chats.get(p).and_then(|c| c.get("group")).and_then(|g| g.get("members")).and_then(Value::as_array).map(|a| a.iter().filter_map(|v| v.as_str()).filter(|m| *m != item.conversation_id).map(str::to_string).collect()).unwrap_or_else(|| vec![p.clone()]);
        for m in members {
            if !faces.contains(&m) {
                faces.push(m);
            }
        }
    }
    faces.truncate(3);
    let dir = if m.get("direction").and_then(Value::as_str) == Some("in") { cadrega_i18n::t("shell.timeline.messageFrom") } else { cadrega_i18n::t("shell.timeline.messageTo") };
    let laid = cx.text(&[span(dir, font, look.muted, "span", &st)], Flow::one_line(line, font), None, Role::Block);
    let dw = laid.width;
    let t = cx.out.text(laid, x, top, Vec::new());
    cx.out.text_block("span", rect(x, top, dw, line), st.clone(), t);
    // `.bot-notice-avatars { margin: -4px -4px }`; a Bot's 17px face overlaps the one before
    // by 4px, a chat's 16px glyph or a gone peer's disc keeps 4.5px around it (3px less beside
    // another).
    let mode = if look.dark() { crate::kit::Mode::Dark } else { crate::kit::Mode::Light };
    let tall = faces.iter().any(|f| chats.get(f).is_none_or(|c| c.get("bot").is_none()));
    let box_h = if tall { 25. } else { 17. };
    let fy = top + (line - (box_h - 8.)) / 2. - 4.;
    let mut fx = x + dw + 6. - 4.;
    let ist = St::new(font, Some(0.), look.muted).align("center");
    for (i, f) in faces.iter().enumerate() {
        let chat = chats.get(f);
        match chat.and_then(|c| c.get("bot")) {
            Some(bot) => {
                if i > 0 {
                    fx -= 4.;
                }
                let shape = crate::kit::faces::shape(bot.get("shape").and_then(Value::as_str).unwrap_or(""));
                let color = crate::kit::faces::color(bot.get("color").and_then(Value::as_str).unwrap_or(""));
                let r = rect(fx, fy + (box_h - 17.) / 2., 17., 17.);
                if let Some(markup) = crate::kit::faces::still_markup(shape, color, mode, 17.) {
                    cx.out.op(Paint::Picture { rect: r, markup: markup.into(), tilt: None });
                }
                cx.out.block("icon", r, ist.clone());
                fx += 17.;
            }
            None => {
                fx += if i > 0 { -3. } else { 4.5 };
                let r = rect(fx, fy + 4.5, 16., 16.);
                match chat {
                    // A chat that is no Bot: its provider's glyph.
                    Some(c) => {
                        // The provider marks' own drawing (sidebar/marks.rs): every provider has
                        // one there, the kit's icons only some (a started chat's was blank).
                        let provider = crate::sidebar::marks::of_started(c.get("provider").and_then(Value::as_str));
                        cx.out.op(Paint::Svg { rect: r, markup: crate::sidebar::marks::markup(provider), color: look.muted });
                        cx.out.block("icon", r, ist.clone());
                    }
                    None => {
                        cx.out.op(Paint::Quad { rect: r, fill: look.border_strong, radius: 8., border: [0.; 4], border_color: look.border_strong });
                        cx.out.block("bot-notice-gone", r, ist.clone().bg(Some(look.border_strong)).radius(8.));
                    }
                }
                fx += 16. + 4.5;
            }
        }
    }
    let nx = fx - 4. + 6.;
    let laid = cx.text(&[span(who, font, look.muted, "span", &st)], Flow::one_line(line, font), None, Role::Block);
    let nw = laid.width;
    let t = cx.out.text(laid, nx, top, Vec::new());
    cx.out.text_block("span", rect(nx, top, nw, line), st, t);
    // From a chat this chat's agent started (no Bot: its provider's glyph above): the line opens
    // that chat (docs/orchestra.md), beside the chat in front.
    if let [peer] = peers.as_slice()
        && m.get("direction").and_then(Value::as_str) == Some("in")
        && chats.get(peer).is_some_and(|c| c.get("bot").is_none() && c.get("group").is_none())
    {
        cx.out.hit(rect(x, top, (nx + nw - x).max(dw), line), HitKind::Chat(peer.clone()), true);
    }
    // The words: 6px under, 2px rule, 12px in.
    let by = top + line + 6.;
    let qfont = Font::sans(15.);
    let ql = 22.5;
    let qst = St::new(qfont, Some(ql), look.text).pad([2., 0., 2., 12.]).border([0., 0., 0., 2.], look.border_strong).ws("pre-wrap");
    let text = m.get("text").and_then(Value::as_str).unwrap_or("").to_string();
    let laid = cx.text(&[span(text, qfont, look.text, "bot-line-text", &qst)], Flow::wrapping(ql, qfont, Wrap::PreWrap), Some(w - 14.), Role::Block);
    let qh = laid.height() + 4.;
    cx.out.op(Paint::Quad { rect: rect(x, by, 2., qh), fill: look.border_strong, radius: 0., border: [0.; 4], border_color: look.border_strong });
    let t = cx.out.text(laid, x + 14., by + 2., Vec::new());
    cx.out.text_block("bot-line-text", rect(x, by, w, qh), qst, t);
    4. + line + 6. + qh + 20.
}

// ── What is still at work ────────────────────────────────────────────────────────────────

/// The chat's executions at work, in the wait's order (`waitOrder`: agents, then the
/// background work, each kind by age).
fn live_executions<'b>(cx: &Cx<'_, 'b>) -> Vec<&'b Execution> {
    let live: Vec<Execution> = cx.data.executions.iter().filter(|e| is_live_execution(e)).cloned().collect();
    let order: Vec<String> = wait_order(&live).iter().map(|e| e.id.clone()).collect();
    order.iter().filter_map(|id| cx.data.executions.iter().find(|e| e.id == *id)).collect()
}

/// What opens a press on the wait's words: one at work as itself, several on their list.
fn open_live(live: &[&Execution]) -> HitKind {
    match live {
        [one] => HitKind::Agent(one.id.clone()),
        _ => HitKind::Agents,
    }
}

/// `WaitTasks` and, in Dettagliata, `WaitDetail` on a 24px line from `x` to `right`: the chip
/// of the marks (agents first, a few shown, the next fading at the edge, "+N"), "N task in
/// esecuzione" shimmering, then since when the oldest began, the tokens they used when the
/// provider says, and their names in what is left (`flex: 1 1 0`; hidden under 96px). The
/// words give way before the chip does.
fn wait_line(cx: &mut Cx, live: &[&Execution], x: f32, top: f32, right: f32, detailed: bool) {
    let look = cx.look;
    cx.out.reads_executions = true;
    let font = Font::sans(16.);
    let line = 24.;
    let n = live.len();
    let shown = wait_marks_shown(n);
    let hidden = n.saturating_sub(shown);
    // The strip of marks: 18px, 4px apart, a few in view (the next one's edge past them).
    let content = n as f32 * 18. + n.saturating_sub(1) as f32 * 4.;
    let max = match (hidden > 0, shown) {
        (false, 5) => 106.,
        (false, _) => 62.,
        (true, 5) => 118.,
        (true, _) => 74.,
    };
    let strip = content.min(max);
    let chip = look.chip.clone();
    let cbw = chip.border.map_or(1., |b| b.0);
    let more_font = Font::sans(13.).tnum();
    let more = (hidden > 0).then(|| cx.text(&[span(format!("+{hidden}"), more_font, look.verb, "wait-more", &St::new(more_font, Some(22.), look.verb))], Flow::one_line(22., more_font), None, Role::Block));
    let box_w = 2. * cbw + 12. + strip + more.as_ref().map_or(0., |m| 5. + m.width);
    let label_text = cadrega_i18n::tf("shell.timeline.tasksRunning", &[("n", &(n).to_string())]);
    let label_natural = cx.text(&[span(label_text.clone(), font, look.verb, "span", &St::new(font, Some(line), look.verb))], Flow::one_line(line, font), None, Role::Block).width;
    // Dettagliata: since when, the tokens, the names.
    let since = live.iter().filter_map(|e| e.started_at).fold(f64::INFINITY, f64::min);
    let reported: Vec<&&Execution> = live.iter().filter(|e| e.tokens.is_some()).collect();
    let tokens = format_tokens(reported.iter().map(|e| e.tokens.unwrap_or(0.)).sum());
    let unit = tokens.rfind(' ').unwrap_or(tokens.len());
    let tnum = font.tnum();
    let sep_st = St::new(font, Some(line), look.detail);
    let elapsed = since.is_finite().then(|| format_elapsed(cx.now - since));
    let mut fixed = box_w + 1. + 7. + label_natural;
    let (sep_w, elapsed_w, unit_w, count_w) = if detailed {
        let sep_w = cx.text(&[span("·", font, look.detail, "flow-footer-sep", &sep_st)], Flow::one_line(line, font), None, Role::Block).width;
        let digit_w = |cx: &mut Cx, t: &str| cx.text(&[span(t.to_string(), tnum, look.verb, "", &St::new(tnum, Some(line), look.verb))], Flow::one_line(line, tnum), None, Role::Block).width;
        let elapsed_w = elapsed.as_ref().map(|e| super::numeric::graphemes_width(e, &mut |g| digit_w(cx, g)));
        let unit_w = cx.text(&[span(tokens[unit..].to_string(), font, look.verb, "flow-footer-number", &St::new(font, Some(line), look.verb).ws("pre"))], Flow::one_line(line, font), None, Role::Block).width;
        let count_w = super::numeric::graphemes_width(&tokens[..unit], &mut |g| digit_w(cx, g));
        if let Some(w) = elapsed_w {
            fixed += 7. + sep_w + 7. + w;
        }
        if !reported.is_empty() {
            fixed += 7. + sep_w + 7. + count_w + unit_w;
        }
        fixed += 7. + 3.;
        (sep_w, elapsed_w, unit_w, count_w)
    } else {
        (0., None, 0., 0.)
    };
    let free = right - x - fixed;
    let label_w = if free >= 0. { label_natural } else { (label_natural + free).max(0.) };
    let names_w = free.max(0.);

    // It rises in once, when first drawn (`flow-footer-enter`).
    let rise = cx.appear("wait-tasks", 180.);
    let mark = cx.out.mark();
    // The chip, its marks clipped to their strip.
    let b = rect(x, top, box_w, line);
    let solid = match &chip.fill {
        crate::kit::css::Paint::Solid(c) => Some(*c),
        _ => None,
    };
    cx.out.op(Paint::Surface { rect: b, surface: Box::new(chip.clone()), corners: look.corners });
    let bst = St::new(font, Some(line), look.verb).pad([0., 6., 0., 6.]).border([cbw; 4], chip.border.map_or(gpui::transparent_black(), |c| c.1)).radius(chip.radius).bg(solid);
    let chip_block = cx.out.block("wait-box", b, bst);
    let parent = cx.out.parent.replace(chip_block);
    let sx = x + cbw + 6.;
    let strip_mark = cx.out.mark();
    let accent_ring = |width: f32, offset: f32, radius: f32| if look.dark() { Ring::Outline { width, offset, color: look.accent, radius } } else { Ring::Outline { width: 1., offset, color: look.focus_button, radius } };
    for (i, e) in live.iter().enumerate() {
        let mx = sx + i as f32 * 22.;
        if mx > sx + strip {
            break;
        }
        // `wait-mark-in`: from 0.6 of its size and nothing, over 200 ms ease-out.
        let p = cx.appear(&format!("wait-mark:{}", e.id), 200.);
        let s = 0.6 + 0.4 * p;
        let r = rect(mx, top + 3., 18., 18.);
        let shown_r = rect(mx + 9. - 9. * s, top + 12. - 9. * s, 18. * s, 18. * s);
        let at = cx.out.blocks.len();
        let m0 = cx.out.mark();
        let e_live = is_live_execution(e);
        let nature = execution_nature(e);
        if let Some(chat) = &e.chat {
            // A chat the agent started: its provider's mark, still (docs/orchestra.md).
            let provider = crate::sidebar::marks::of_started(chat.provider.as_deref().or(e.provider.as_deref()));
            cx.out.op(Paint::Svg { rect: shown_r, markup: crate::sidebar::marks::markup(provider), color: look.verb });
            cx.out.block("icon.agent-mark", r, St::new(font, Some(line), look.verb));
        } else if nature == ExecutionNature::Agent {
            let tones = cx.data.tint.and_then(|tint| tint(None, e.provider.as_deref().unwrap_or_default()));
            cx.out.op(Paint::Mark { rect: shown_r, id: e.id.clone(), provider: e.provider.clone().unwrap_or_default(), live: e_live && cx.settings.activity_at.is_none(), tones });
            cx.out.block("icon.agent-mark", r, St::new(font, Some(line), look.verb));
        } else {
            let kind = match nature {
                ExecutionNature::Monitor => "monitor",
                ExecutionNature::Mcp => "mcp",
                ExecutionNature::Workflow => "workflow",
                _ => "shell",
            };
            let color = if e_live { look.text } else { look.muted };
            cx.out.op(Paint::Process { rect: shown_r, kind, live: e_live && cx.settings.activity_at.is_none(), color });
            cx.out.block("icon.process-mark", r, St::new(font, Some(line), color));
        }
        if p < 1. {
            cx.out.fade_since(&m0, p);
        }
        if e_live && e.chat.is_none() && !cx.settings.frozen {
            cx.out.paint_every(super::out::MARK_MS);
        }
        let h = cx.out.hit(r, HitKind::Agent(e.id.clone()), true);
        cx.out.focusable(h, "wait-mark", accent_ring(1., -1., 4.), at, St::new(font, Some(line), look.verb).radius(4.));
    }
    cx.out.clip_since(&strip_mark, rect(sx, top + 3., strip, 18.));
    if hidden > 0 {
        // `mask-image`: the strip's last 16px fade to the chip.
        cx.out.op(Paint::Fade { rect: rect(sx + strip - 16., top + 3., 16., 18.), color: chip.fill.solid(), to_right: true });
    }
    if let Some(m) = more {
        let mw = m.width;
        let mx = sx + strip + 5.;
        let my = top + (line - 22.) / 2.;
        let at = cx.out.blocks.len();
        let t = cx.out.text(m, mx, my, Vec::new());
        let mst = St::new(more_font, Some(22.), look.verb);
        cx.out.text_block("wait-more", rect(mx, my, mw, 22.), mst.clone(), t);
        let h = cx.out.hit(rect(mx, my, mw, 22.), HitKind::Agents, true);
        cx.out.focusable(h, "wait-more", accent_ring(2., 2., 0.), at, mst);
    }
    cx.out.parent = parent;
    // "N task in esecuzione", shimmering, cut with an ellipsis when the line is short.
    let lx = x + box_w + 1. + 7.;
    let lst = St::new(font, Some(line), look.verb).ws("nowrap");
    let clear = St::new(font, Some(line), gpui::transparent_black()).ws("nowrap");
    let digits = n.to_string();
    let mut a = span(digits.clone(), font, look.verb, "span", &clear);
    a.st = clear.clone();
    let mut bspan = span(label_text[digits.len()..].to_string(), font, look.verb, "span", &clear);
    bspan.st = clear.clone();
    let laid = cx.text(&[a, bspan], Flow::one_line(line, font).ellipsis(), Some(label_w), Role::Block);
    let len = laid.para.text.len();
    let at = cx.out.blocks.len();
    let t = cx.out.text(laid, lx, top, vec![Shimmer { range: 0..len, x: 0., w: label_natural.min(label_w), base: look.shimmer_base, shine: look.shimmer_shine, band: 0.15 }]);
    cx.out.text_block("wait-label", rect(lx, top, label_w, line), lst.clone(), t);
    let h = cx.out.hit(rect(lx, top, label_w, line), open_live(live), true);
    cx.out.focusable(h, "wait-label", accent_ring(2., 2., 0.), at, lst);
    // Its shimmer is painted from the row's clock: the row drawn again at the beat, laid out again
    // only for what changes as it is laid out (the elapsed time's digits at each second).
    if !cx.settings.frozen {
        cx.out.paint_every(super::out::AMBIENT_MS);
    }
    let mut dx = lx + label_w;
    if detailed {
        let sep = |cx: &mut Cx, at: f32| {
            let s = cx.text(&[span("·", font, look.detail, "flow-footer-sep", &sep_st)], Flow::one_line(line, font), None, Role::Block);
            let t = cx.out.text(s, at, top, Vec::new());
            cx.out.text_block("flow-footer-sep", rect(at, top, sep_w, line), sep_st.clone(), t);
        };
        if let (Some(e), Some(w)) = (&elapsed, elapsed_w) {
            sep(cx, dx + 7.);
            dx += 7. + sep_w + 7.;
            let first = cx.out.texts.len();
            cx.roll("wait:elapsed", e, None, tnum, look.verb, dx, top, line);
            cx.elapsed_label(first, since, 1000.);
            // Its row no longer laid out at the marks' and the shimmer's beat (`paint_every`):
            // its digits ask for their next second themselves (a held instant's: `elapsed_label`).
            if !cx.settings.frozen {
                cx.out.relay_label(since, cx.now, 1000.);
            }
            dx += w;
        }
        if !reported.is_empty() {
            sep(cx, dx + 7.);
            dx += 7. + sep_w + 7.;
            let cw = cx.roll("wait:tokens", &tokens[..unit], None, tnum, look.verb, dx, top, line);
            let nst = St::new(font, Some(line), look.verb).ws("pre");
            let u = cx.text(&[span(tokens[unit..].to_string(), font, look.verb, "flow-footer-number", &nst)], Flow::one_line(line, font), None, Role::Block);
            let t = cx.out.text(u, dx + cw, top, Vec::new());
            cx.out.text_block("flow-footer-number", rect(dx, top, cw + unit_w, line), nst, t);
            dx += count_w + unit_w;
        }
        // The names in what is left; under 96px, none (`@container (max-width: 96px)`).
        let nx = dx + 7. + 3.;
        let names = live.iter().map(|e| execution_name(e)).collect::<Vec<_>>().join(", ");
        let nst = St::new(font, Some(line), look.detail).ws("nowrap");
        let laid = cx.text(&[span(names, font, look.detail, "span", &nst)], Flow::one_line(line, font).ellipsis(), Some(names_w), Role::Block);
        let at = cx.out.blocks.len();
        let m0 = cx.out.mark();
        let t = cx.out.text(laid, nx, top, Vec::new());
        cx.out.text_block("span", rect(nx, top, names_w, line), nst.clone(), t);
        if names_w <= 96. {
            cx.out.fade_since(&m0, 0.);
        }
        let h = cx.out.hit(rect(nx, top, names_w, line), open_live(live), true);
        cx.out.focusable(h, "wait-names", accent_ring(2., 2., 0.), at, St::new(font, Some(line), look.detail));
    }
    if rise < 1. {
        let e = ease_out(rise);
        cx.out.rise_since(&mark, 6. * (1. - e), e);
    }
}

// ── A chat's orchestra on its wait line (design D, waitline.mjs) ─────────────────────────

/// A started chat on the wait line (`dMark`): its mark in its provider's colour, a dot when it
/// asks the person (attention) or failed (red, the mark faint), then what it runs itself now:
/// each of its subagents and processes with its own mark, the one it has in its own chat's
/// timeline, moving while it works (the owner, 15 November 2026: «invece che avere l'icona
/// dell'agente generico, mettimi proprio quelli dei subagenti che sto usando, così se sono
/// animati li vedo, e idem dei terminali»), and the small Orchestra mark with its chats at work.
struct WaitChat<'b> {
    e: &'b Execution,
    provider: &'static str,
    /// Its provider as the core names it, what its agents' marks are drawn for: a Claude
    /// chat's agent is a creature, another provider's a shape (`avatar::svg`).
    agent_provider: String,
    asks: bool,
    failed: bool,
    /// At work (not asking, failed or queued): the Orchestra mark ahead of it beats.
    works: bool,
    /// Its own agents and jobs at work, the oldest first (`ChatPresence.running`): each
    /// execution's id in its own chat, and whether it is an agent. Absent, none: the counts are
    /// never drawn in their place (the core says them only while its session lives).
    running: Vec<(String, bool)>,
    /// Those past the core's list (it sends at most 48): `agents + jobs − running`, as «+N».
    more_running: usize,
    signs: [usize; 3],
}

pub(crate) fn execution_working(e: &Execution) -> bool {
    e.status == "running" && is_live_execution(e)
        && e.chat.as_ref().is_none_or(|c| c.asks != Some(true) && c.state.as_deref() != Some("approval"))
}

/// The chats on the wait line, in the order they were started: those at work, and while
/// anything else is, those that failed (design D: then only «Per te» keeps them). A fork's
/// memories and the chats now the person's own are not this chat's work.
fn wait_chats<'b>(cx: &Cx<'_, 'b>, live: &[&'b Execution]) -> Vec<WaitChat<'b>> {
    if live.is_empty() {
        return Vec::new();
    }
    let count = |v: Option<f64>| v.filter(|n| n.is_finite() && *n > 0.).map_or(0, |n| n as usize);
    let mut out: Vec<WaitChat<'b>> = cx
        .data
        .executions
        .iter()
        .filter_map(|e| {
            let p = e.chat.as_ref().filter(|p| p.elsewhere.is_none() && p.detached != Some(true))?;
            let state = p.state.as_deref();
            let failed = e.status == "failed" || state == Some("failed");
            if !failed && !is_live_execution(e) {
                return None;
            }
            if failed && !failed_on_line(p) {
                return None;
            }
            let asks = !failed && (p.asks == Some(true) || state == Some("approval"));
            // Its chats at work: the core's count at any depth, or, from an older core, those it
            // started while it waits for them.
            let chats = if p.chats_at_work.is_some() { count(p.chats_at_work) } else if state == Some("waiting") { count(p.chats) } else { 0 };
            let provider = crate::sidebar::marks::of_started(p.provider.as_deref().or(e.provider.as_deref()));
            let agent_provider = p.provider.clone().or_else(|| e.provider.clone()).unwrap_or_default();
            let running: Vec<(String, bool)> = if failed { Vec::new() } else { p.running.iter().flatten().filter(|w| !w.id.is_empty()).map(|w| (w.id.clone(), w.kind == "agent")).collect() };
            let more_running = if p.running.is_some() { (count(p.agents) + count(p.jobs)).saturating_sub(running.len()) } else { 0 };
            let resting = cx.data.extra.chats.get(&p.id).is_some_and(|c| c["silent"] == true || c["state"] == "approval");
            Some(WaitChat { e, provider, agent_provider, asks, failed, works: !failed && execution_working(e) && !resting && state != Some("queued"), running, more_running, signs: [count(p.agents), count(p.jobs), chats] })
        })
        .collect();
    out.sort_by(|a, b| a.e.start_seq.total_cmp(&b.e.start_seq));
    out
}

/// A started chat that failed stays on the line only while it is news (the owner, 15 November
/// 2026: failed chats «rimangono aperte»): while its starter's agent has not read how it ended.
/// Read, it is one of the finished, and «N non riuscite» no longer counts it.
fn failed_on_line(p: &ChatPresence) -> bool {
    p.unread == Some(true)
}

/// The chat's own work on the line, apart from the chats it started.
fn own_live<'b>(live: &[&'b Execution]) -> Vec<&'b Execution> {
    live.iter().copied().filter(|e| e.chat.is_none()).collect()
}

/// What the line says (`dWords`): the chat's own subagents and processes, its chats at work,
/// those that ask (attention ink) and those that failed (red), each counted apart. The ink: 0
/// the line's, 1 attention, 2 red.
fn wait_words(own: &[&Execution], chats: &[WaitChat]) -> Vec<(String, u8)> {
    let agents = own.iter().filter(|e| execution_nature(e) == ExecutionNature::Agent).count();
    let processes = own.len() - agents;
    let working = chats.iter().filter(|c| !c.asks && !c.failed).count();
    let asks = chats.iter().filter(|c| c.asks).count();
    let failed = chats.iter().filter(|c| c.failed).count();
    let said = |n: usize, one: &str, many: &str| format!("{n} {}", if n == 1 { one } else { many });
    [
        (agents, said(agents, cadrega_i18n::t("shell.panel.subagent"), cadrega_i18n::t("shell.panel.subagentsLower")), 0),
        (processes, said(processes, cadrega_i18n::t("shell.panel.process"), cadrega_i18n::t("shell.panel.processes")), 0),
        (working, cadrega_i18n::tf("shell.timeline.chatsWorking", &[("working", &(working).to_string())]), 0),
        (asks, said(asks, cadrega_i18n::t("shell.orchestra.needsAResponse"), cadrega_i18n::t("shell.orchestra.needResponses")), 1),
        (failed, said(failed, cadrega_i18n::t("shell.orchestra.failedOne"), cadrega_i18n::t("shell.orchestra.failedMany")), 2),
    ]
    .into_iter()
    .filter(|(n, ..)| *n > 0)
    .map(|(_, text, ink)| (text, ink))
    .collect()
}

/// A sign's count at 11px in tabular figures, and how wide.
fn sign_count(cx: &mut Cx, n: usize) -> Laid1 {
    let font = Font::sans(11.).tnum();
    let look = cx.look;
    cx.text(&[span(n.to_string(), font, look.verb, "gp", &St::new(font, Some(24.), look.verb))], Flow::one_line(24., font), None, Role::Block)
}

/// A started chat's own agent or process on the line: 12px, the pixel creature's own grid.
const SUB: f32 = 12.;

/// «+N» after a chat's own marks, at 11px: those past the core's list.
fn more_running(cx: &mut Cx, n: usize) -> Laid1 {
    let font = Font::sans(11.).tnum();
    let look = cx.look;
    cx.text(&[span(format!("+{n}"), font, look.verb, "gp", &St::new(font, Some(24.), look.verb))], Flow::one_line(24., font), None, Role::Block)
}

/// What follows a chat's mark: each agent and process of its own at work, «+N» past the core's
/// list, then its chats at work as the small Orchestra mark and a number. Each piece's width;
/// 3px apart.
fn chat_subs(cx: &mut Cx, c: &WaitChat) -> Vec<f32> {
    let mut parts: Vec<f32> = c.running.iter().map(|_| SUB).collect();
    if c.more_running > 0 {
        parts.push(more_running(cx, c.more_running).width);
    }
    if c.signs[2] > 0 {
        parts.push(10. + 1. + sign_count(cx, c.signs[2]).width);
    }
    parts
}

/// How wide a chat's piece is: its mark, then what follows it (3px after the mark, 2px after
/// the last).
fn chat_piece_w(cx: &mut Cx, c: &WaitChat) -> f32 {
    let parts = chat_subs(cx, c);
    if parts.is_empty() {
        return 18.;
    }
    18. + 3. + parts.iter().sum::<f32>() + 3. * (parts.len() - 1) as f32 + 2.
}

/// A chat's piece at `x` on the 24px line at `top`: its mark (scaling in once, `wait-mark-in`),
/// its dot, its agents and processes, each moving while it works as in its own chat, and its
/// chats at work. A press anywhere on it opens the chat.
fn chat_piece(cx: &mut Cx, c: &WaitChat, x: f32, top: f32) -> f32 {
    let look = cx.look;
    let font = Font::sans(16.);
    let p = cx.appear(&format!("wait-mark:{}", c.e.id), 200.);
    let s = 0.6 + 0.4 * p;
    let r = rect(x, top + 3., 18., 18.);
    let shown_r = rect(x + 9. - 9. * s, top + 12. - 9. * s, 18. * s, 18. * s);
    let at = cx.out.blocks.len();
    let m0 = cx.out.mark();
    let color = crate::sidebar::marks::tint(c.provider, look.text, !look.dark());
    let alpha = cx.out.alpha;
    // A failed chat's mark is faint (0.45), its dot is not.
    if c.failed {
        cx.out.alpha = alpha * 0.45;
    }
    cx.out.op(Paint::Svg { rect: shown_r, markup: crate::sidebar::marks::markup(c.provider), color });
    cx.out.alpha = alpha;
    cx.out.block("icon.agent-mark", r, St::new(font, Some(24.), color));
    if c.asks || c.failed {
        // 7px at 12px in and 1px above the mark, ringed 1.5px in the timeline's ground.
        let dot = if c.failed { look.danger } else { look.attention };
        cx.out.op(Paint::Quad { rect: rect(x + 10.5, top + 0.5, 10., 10.), fill: look.ground, radius: 5., border: [0.; 4], border_color: look.ground });
        cx.out.op(Paint::Quad { rect: rect(x + 12., top + 2., 7., 7.), fill: dot, radius: 3.5, border: [0.; 4], border_color: dot });
    }
    if p < 1. {
        cx.out.fade_since(&m0, p);
    }
    let ring = if look.dark() { Ring::Outline { width: 1., offset: -1., color: look.accent, radius: 4. } } else { Ring::Outline { width: 1., offset: -1., color: look.focus_button, radius: 4. } };
    let h = cx.out.hit(r, HitKind::Agent(c.e.id.clone()), true);
    cx.out.focusable(h, "wait-mark", ring, at, St::new(font, Some(24.), look.verb).radius(4.));
    let parts = chat_subs(cx, c);
    if parts.is_empty() {
        return 18.;
    }
    let mut sx = x + 18. + 3.;
    let frozen = cx.settings.frozen;
    for (id, agent) in &c.running {
        let sr = rect(sx, top + (24. - SUB) / 2., SUB, SUB);
        if *agent {
            // The mark its row has in its own chat: drawn from its execution's id, stepping
            // or breathing while it works (avatar.rs), on the timeline's own clock.
            // In the colour of the started chat's account, as its own timeline shows them.
            let tones = cx.data.tint.and_then(|tint| tint(c.e.chat.as_ref().map(|p| p.id.as_str()), &c.agent_provider));
            cx.out.op(Paint::Mark { rect: sr, id: id.clone(), provider: c.agent_provider.clone(), live: c.works, tones });
            cx.out.block("icon.agent-mark", sr, St::new(font, Some(24.), look.verb));
        } else {
            cx.out.op(Paint::Process { rect: sr, kind: "shell", live: c.works, color: look.text });
            cx.out.block("icon.process-mark", sr, St::new(font, Some(24.), look.text));
        }
        if c.works && !frozen {
            cx.out.child_marks_live = true;
            cx.out.paint_every(super::out::MARK_MS);
        }
        sx += SUB + 3.;
    }
    if c.more_running > 0 {
        let laid = more_running(cx, c.more_running);
        let w = laid.width;
        let t = cx.out.text(laid, sx, top, Vec::new());
        cx.out.text_block("gp", rect(sx, top, w, 24.), St::new(Font::sans(11.).tnum(), Some(24.), look.verb), t);
        sx += w + 3.;
    }
    if c.signs[2] > 0 {
        cx.out.op(Paint::Orchestra { rect: rect(sx, top + 7., 10., 10.), key: format!("wait-sign:{}", c.e.id), color: look.verb, working: false });
        sx += 11.;
        let laid = sign_count(cx, c.signs[2]);
        let w = laid.width;
        let t = cx.out.text(laid, sx, top, Vec::new());
        cx.out.text_block("gp", rect(sx, top, w, 24.), St::new(Font::sans(11.).tnum(), Some(24.), look.verb), t);
        sx += w + 3.;
    }
    let w = sx - 3. + 2. - x;
    // Its agents and processes open the chat too: they live there.
    cx.out.hit(rect(x + 18., top, w - 18., 24.), HitKind::Agent(c.e.id.clone()), true);
    w
}

/// A piece of the chip: one of the chat's own agents or processes, the thread between them and
/// the started chats, a started chat, the small Orchestra mark (a running turn's), «+N».
enum Bit<'c, 'b> {
    Own(&'b Execution),
    Thread,
    Chat(&'c WaitChat<'b>),
    Small(bool),
    More(usize),
}

/// The chip, its pieces 4px apart (none after the small mark), laid in rows `room` wide: all of
/// them, none cut; a row is 24px, the next 2px under it. Its width and height.
fn draw_chip(cx: &mut Cx, bits: &[Bit], x: f32, top: f32, room: f32, draw: bool) -> (f32, f32) {
    let look = cx.look;
    let cbw = look.chip.border.map_or(1., |b| b.0);
    let more_laid = |cx: &mut Cx, n: usize| wait_more(cx, n);
    let widths: Vec<f32> = bits
        .iter()
        .map(|b| match b {
            Bit::Own(_) => 18.,
            Bit::Thread => 7.,
            Bit::Chat(c) => chat_piece_w(cx, c),
            Bit::Small(_) => 13.,
            Bit::More(n) => more_laid(cx, *n).map_or(0., |m| m.width + 1.),
        })
        .collect();
    // Greedy rows: a piece goes on the row while it fits, else it starts the next.
    let inner = (room - 2. * cbw - 12.).max(18.);
    let mut rows: Vec<Vec<(usize, f32)>> = vec![Vec::new()];
    let mut at = 0.;
    for (i, w) in widths.iter().enumerate() {
        let gap = if i == 0 || matches!(bits[i - 1], Bit::Small(_)) { 0. } else { 4. };
        let row = rows.last_mut().unwrap();
        if !row.is_empty() && at + gap + w > inner {
            rows.push(vec![(i, 0.)]);
            at = *w;
        } else {
            let x0 = if row.is_empty() { 0. } else { at + gap };
            row.push((i, x0));
            at = x0 + w;
        }
    }
    let row_w = |row: &Vec<(usize, f32)>| row.last().map_or(0., |(i, x0)| x0 + widths[*i]);
    let inner_w = rows.iter().map(row_w).fold(0., f32::max);
    let (w, h) = (2. * cbw + 12. + inner_w, 24. * rows.len() as f32 + 2. * (rows.len() - 1) as f32);
    if !draw {
        return (w, h);
    }
    let chip = wait_chip(cx, x, top, w, h);
    let parent = cx.out.parent.replace(chip);
    for (r, row) in rows.iter().enumerate() {
        let y = top + 26. * r as f32;
        for (i, x0) in row {
            let bx = x + cbw + 6. + x0;
            match &bits[*i] {
                Bit::Own(e) => own_mark(cx, e, bx, y),
                Bit::Thread => cx.out.op(Paint::Quad { rect: rect(bx + 3., y + 5., 1., 14.), fill: look.border, radius: 0., border: [0.; 4], border_color: look.border }),
                Bit::Chat(c) => {
                    chat_piece(cx, c, bx, y);
                }
                Bit::Small(working) => {
                    let key = wait_mark_key(cx);
                    cx.out.op(Paint::Orchestra { rect: rect(bx, y + 5.5, 13., 13.), key, color: look.glyph, working: *working && !cx.settings.frozen });
                }
                Bit::More(n) => {
                    if let Some(m) = wait_more(cx, *n) {
                        draw_more(cx, m, bx + 1., y);
                    }
                }
            }
        }
    }
    cx.out.parent = parent;
    (w, h)
}

/// The chip's ground at `x`, `w` by `h`, as today's wait line's (`look.chip`); its block, to
/// parent the marks.
fn wait_chip(cx: &mut Cx, x: f32, top: f32, w: f32, h: f32) -> usize {
    let look = cx.look;
    let chip = look.chip.clone();
    let cbw = chip.border.map_or(1., |b| b.0);
    let b = rect(x, top, w, h);
    let solid = match &chip.fill {
        crate::kit::css::Paint::Solid(c) => Some(*c),
        _ => None,
    };
    cx.out.op(Paint::Surface { rect: b, surface: Box::new(chip.clone()), corners: look.corners });
    let bst = St::new(Font::sans(16.), Some(24.), look.verb).pad([0., 6., 0., 6.]).border([cbw; 4], chip.border.map_or(gpui::transparent_black(), |c| c.1)).radius(chip.radius).bg(solid);
    cx.out.block("wait-box", b, bst)
}

/// «+N», 13px, after the chats shown: the others open the Subagenti panel's list.
fn wait_more(cx: &mut Cx, hidden: usize) -> Option<Laid1> {
    let look = cx.look;
    let font = Font::sans(13.).tnum();
    (hidden > 0).then(|| cx.text(&[span(format!("+{hidden}"), font, look.verb, "wait-more", &St::new(font, Some(22.), look.verb))], Flow::one_line(22., font), None, Role::Block))
}

fn draw_more(cx: &mut Cx, m: Laid1, x: f32, top: f32) {
    let look = cx.look;
    let font = Font::sans(13.).tnum();
    let (mw, my) = (m.width, top + 1.);
    let at = cx.out.blocks.len();
    let t = cx.out.text(m, x, my, Vec::new());
    let mst = St::new(font, Some(22.), look.verb);
    cx.out.text_block("wait-more", rect(x, my, mw, 22.), mst.clone(), t);
    let h = cx.out.hit(rect(x, my, mw, 22.), HitKind::Agents, true);
    let ring = if look.dark() { Ring::Outline { width: 2., offset: 2., color: look.accent, radius: 0. } } else { Ring::Outline { width: 1., offset: 2., color: look.focus_button, radius: 0. } };
    cx.out.focusable(h, "wait-more", ring, at, mst);
}

/// The Orchestra mark's key on this chat's line: its beats keep their rhythm from frame to frame.
fn wait_mark_key(cx: &Cx) -> String {
    format!("wait-orchestra:{}", cx.data.items.values().next().map_or("", |i| i.conversation_id.as_str()))
}

/// The chip's pieces at rest: all of the chat's own agents and processes, the thread, the
/// started chats (three, five from eight, then «+N»).
fn rest_bits<'c, 'b>(own: &[&'b Execution], chats: &'c [WaitChat<'b>]) -> Vec<Bit<'c, 'b>> {
    let shown = chats.len().min(wait_marks_shown(chats.len()));
    let mut bits: Vec<Bit> = own.iter().map(|e| Bit::Own(e)).collect();
    if !own.is_empty() && shown > 0 {
        bits.push(Bit::Thread);
    }
    bits.extend(chats[..shown].iter().map(Bit::Chat));
    if chats.len() > shown {
        bits.push(Bit::More(chats.len() - shown));
    }
    bits
}

/// Design D's wait line (`dLine`), for a chat whose agent started chats; its height. At rest
/// (`lead`) the Orchestra mark leads, beating only while a chat under it works; in a turn paused
/// for its work the run's glyph leads instead and the line starts at `x` after it. Then the
/// chip: every one of the chat's own subagents and processes with its own mark, a thread, its
/// chats in their providers' colours, each with its own agents and processes (three chats,
/// five from eight, then «+N»); then the words, still. Narrow, the words give way first; then
/// the chip goes on a second row rather than lose a mark. Nothing asks for frames but the
/// Orchestra mark's beats and the agents' marks while they work.
fn orchestra_line(cx: &mut Cx, live: &[&Execution], chats: &[WaitChat], x: f32, top: f32, right: f32, lead: bool) -> f32 {
    let look = cx.look;
    cx.out.reads_executions = true;
    let font = Font::sans(16.);
    let line = 24.;
    let own = own_live(live);
    let rise = cx.appear("wait-tasks", 180.);
    let mark = cx.out.mark();
    let mut cx0 = x;
    if lead {
        let working = chats.iter().any(|c| c.works);
        let key = wait_mark_key(cx);
        cx.out.op(Paint::Orchestra { rect: rect(x + 2.25, top + 3., 18., 18.), key, color: look.glyph, working: working && !cx.settings.frozen });
        cx.out.block("wait-orchestra", rect(x, top, 22.5, line), St::new(font, Some(line), look.glyph));
        cx0 += 22.5 + 10.;
    }
    let bits = rest_bits(&own, chats);
    let (w, h) = draw_chip(cx, &bits, cx0, top, right - cx0, true);
    // The words, 8px after a chip of one row, still; cut where the line ends. A chip of more
    // rows has taken their place.
    if h <= line {
        let mut lx = cx0 + w + 8.;
        let label_x = lx;
        let sep_st = St::new(font, Some(line), look.detail);
        for (i, (text, ink)) in wait_words(&own, chats).into_iter().enumerate() {
            if i > 0 {
                let s = cx.text(&[span("·", font, look.detail, "flow-footer-sep", &sep_st)], Flow::one_line(line, font), None, Role::Block);
                let sw = s.width;
                if lx + 7. + sw + 7. + 12. > right {
                    break;
                }
                let t = cx.out.text(s, lx + 7., top, Vec::new());
                cx.out.text_block("flow-footer-sep", rect(lx + 7., top, sw, line), sep_st.clone(), t);
                lx += 7. + sw + 7.;
            }
            let ink = match ink {
                1 => look.attention,
                2 => look.danger,
                _ => look.verb,
            };
            let st = St::new(font, Some(line), ink).ws("nowrap");
            let natural = cx.text(&[span(text.clone(), font, ink, "wait-label", &st)], Flow::one_line(line, font), None, Role::Block).width;
            let room = right - lx;
            if room < 12. {
                break;
            }
            let laid = cx.text(&[span(text, font, ink, "wait-label", &st)], Flow::one_line(line, font).ellipsis(), Some(room), Role::Block);
            let lw = laid.width;
            let t = cx.out.text(laid, lx, top, Vec::new());
            cx.out.text_block("wait-label", rect(lx, top, lw, line), st, t);
            lx += lw;
            if natural > room {
                break;
            }
        }
        if lx > label_x {
            let hh = cx.out.hit(rect(label_x, top, lx - label_x, line), open_live(live), true);
            let lst = St::new(font, Some(line), look.verb);
            let ring = if look.dark() { Ring::Outline { width: 2., offset: 2., color: look.accent, radius: 0. } } else { Ring::Outline { width: 1., offset: 2., color: look.focus_button, radius: 0. } };
            let at = cx.out.blocks.len();
            cx.out.block("wait-label", rect(label_x, top, lx - label_x, line), lst.clone());
            cx.out.focusable(hh, "wait-label", ring, at, lst);
        }
    }
    if rise < 1. {
        let e = ease_out(rise);
        cx.out.rise_since(&mark, 6. * (1. - e), e);
    }
    h
}

/// One of the chat's own agents or processes on the line, as today's wait line draws it.
fn own_mark(cx: &mut Cx, e: &Execution, x: f32, top: f32) {
    let look = cx.look;
    let font = Font::sans(16.);
    let p = cx.appear(&format!("wait-mark:{}", e.id), 200.);
    let s = 0.6 + 0.4 * p;
    let r = rect(x, top + 3., 18., 18.);
    let shown_r = rect(x + 9. - 9. * s, top + 12. - 9. * s, 18. * s, 18. * s);
    let at = cx.out.blocks.len();
    let m0 = cx.out.mark();
    let e_live = is_live_execution(e);
    let nature = execution_nature(e);
    if nature == ExecutionNature::Agent {
        let tones = cx.data.tint.and_then(|tint| tint(None, e.provider.as_deref().unwrap_or_default()));
        cx.out.op(Paint::Mark { rect: shown_r, id: e.id.clone(), provider: e.provider.clone().unwrap_or_default(), live: e_live && cx.settings.activity_at.is_none(), tones });
        cx.out.block("icon.agent-mark", r, St::new(font, Some(24.), look.verb));
    } else {
        let kind = match nature {
            ExecutionNature::Monitor => "monitor",
            ExecutionNature::Mcp => "mcp",
            ExecutionNature::Workflow => "workflow",
            _ => "shell",
        };
        let color = if e_live { look.text } else { look.muted };
        cx.out.op(Paint::Process { rect: shown_r, kind, live: e_live && cx.settings.activity_at.is_none(), color });
        cx.out.block("icon.process-mark", r, St::new(font, Some(24.), color));
    }
    if p < 1. {
        cx.out.fade_since(&m0, p);
    }
    if e_live && !cx.settings.frozen {
        cx.out.paint_every(super::out::MARK_MS);
    }
    let h = cx.out.hit(r, HitKind::Agent(e.id.clone()), true);
    let ring = if look.dark() { Ring::Outline { width: 1., offset: -1., color: look.accent, radius: 4. } } else { Ring::Outline { width: 1., offset: -1., color: look.focus_button, radius: 4. } };
    cx.out.focusable(h, "wait-mark", ring, at, St::new(font, Some(24.), look.verb).radius(4.));
}

/// A running turn's chats (design D, «La chat lavora, e anche le sue chat»): the small Orchestra
/// mark, a thread, the chats with their own agents and processes, «+N». At the end of the
/// run's line from `mx` to `right` when the chip fits there in one row with 12px before it (the
/// run's words give way first); else on rows of its own under that line, after the glyph. Where
/// the run's words end, and the height it adds under the line.
fn run_chats(cx: &mut Cx, chats: &[WaitChat], mx: f32, right: f32, top: f32) -> (f32, f32) {
    let shown = chats.len().min(wait_marks_shown(chats.len()));
    let mut bits = vec![Bit::Small(chats.iter().any(|c| c.works)), Bit::Thread];
    bits.extend(chats[..shown].iter().map(Bit::Chat));
    if chats.len() > shown {
        bits.push(Bit::More(chats.len() - shown));
    }
    let (one, h1) = draw_chip(cx, &bits, 0., top, f32::INFINITY, false);
    if h1 <= 24. && one <= right - mx - 12. {
        draw_chip(cx, &bits, right - one, top, one, true);
        return (right - one - 12., 0.);
    }
    let x = INSET + 22.5 + 10.;
    let (_, h) = draw_chip(cx, &bits, x, top + 24. + 4., right - x, true);
    (right, 4. + h)
}

/// Under the latest closed turn, what is still at work in the chat (`AgentsStatusRow`), 8px
/// and the row gap under the actions, 16px in: the wait's line; design D's when the chat's
/// agent started chats.
fn agents_status(cx: &mut Cx, y: f32) -> f32 {
    let live = live_executions(cx);
    if live.is_empty() {
        return 0.;
    }
    let width = cx.out.width;
    let top = y + 8. + GAP;
    let chats = wait_chats(cx, &live);
    let h = if chats.is_empty() {
        let detailed = cx.settings.view == TranscriptView::Detailed;
        wait_line(cx, &live, INSET, top, width - INSET, detailed);
        24.
    } else {
        orchestra_line(cx, &live, &chats, INSET, top, width - INSET, true)
    };
    8. + GAP + h
}

// ── The live row ─────────────────────────────────────────────────────────────────────────

/// The plan above the live row (`Checklist`, `.flow-checklist.plan-veil`): the events' frame with
/// its ground veiled at 60 % and its edge quieter (`look.checklist`), 8px 36px 8px 12px in, its
/// steps; at its top right, while the pointer is over the card or the arrow has the keyboard, the
/// sidebar's «Sposta i Bot» arrow (`inline/cc/right`) that docks it in the chat's Riepilogo
/// (`HitKind::PlanDock`). Its height.
fn checklist_card(cx: &mut Cx, steps: &[Value], y: f32, width: f32) -> f32 {
    let look = cx.look;
    let surface = look.checklist.clone();
    let bw = surface.border.map_or(1., |b| b.0);
    let ground = cx.out.ops.len();
    let bg = match &surface.fill {
        crate::kit::css::Paint::Solid(c) => Some(*c),
        _ => None,
    };
    let w = width - 2. * INSET;
    let b = cx.out.block("flow-checklist", rect(INSET, y, w, 0.), St::new(Font::sans(16.), Some(normal(16.)), look.ink).pad([8., 36., 8., 12.]).border([bw; 4], surface.border.map_or(gpui::transparent_black(), |b| b.1)).radius(surface.radius).bg(bg));
    // The card's own area: what reveals its arrow (made first, so the arrow is over it).
    let zone = cx.out.hit(rect(INSET, y, w, 0.), HitKind::PlanZone, false);
    let parent = cx.out.parent.replace(b);
    let sh = plan_steps(cx, steps, true, y + bw + 8., INSET + bw + 12., w - 2. * bw - 12. - 36., true);
    let ch = sh + 16. + 2. * bw;
    cx.out.blocks[b].rect.h = ch;
    cx.out.hits[zone].rect.h = ch;
    let r = rect(INSET, y, w, ch);
    cx.out.ops.insert(ground, Op { paint: Paint::Surface { rect: r, surface: Box::new(surface), corners: look.corners }, alpha: cx.out.alpha, clip: cx.out.clip, vis: cx.out.vis, dy: 0. });
    if cx.settings.serves.hit(&HitKind::PlanDock) {
        let d = rect(INSET + w - bw - 6. - 24., y + bw + 6., 24., 24.);
        let dock = cx.out.hit(d, HitKind::PlanDock, true);
        let shown = Vis::Within(zone, dock);
        let mark = cx.out.mark();
        let ist = St::new(Font::sans(16.), Some(normal(16.)), look.verb);
        cx.out.op(Paint::Quad { rect: d, fill: look.action_hover, radius: 7., border: [0.; 4], border_color: look.action_hover });
        if let Some(op) = cx.out.ops.last_mut() {
            op.vis = Vis::Hover(dock);
        }
        let i = rect(d.x + 4., d.y + 4., 16., 16.);
        cx.out.op(Paint::Icon { rect: i, path: "icons/inline/cc/right.svg".into(), color: look.verb });
        cx.out.op(Paint::Icon { rect: i, path: "icons/inline/cc/right.svg".into(), color: look.text });
        if let Some(op) = cx.out.ops.last_mut() {
            op.vis = Vis::Hover(dock);
        }
        cx.out.vis_since(&mark, shown, false);
        let at = cx.out.blocks.len();
        cx.out.block("plan-dock", d, ist.clone().radius(7.));
        cx.out.blocks[at].vis = shown;
        cx.out.blocks[at].visible = false;
        cx.out.focusable(dock, "plan-dock", Ring::Hover((!look.dark()).then_some((1., 2., look.focus_button, 7.))), at, ist.color(look.text).bg(Some(look.action_hover)).radius(7.));
    }
    cx.out.parent = parent;
    ch
}

/// The live row at the end of a running turn (`RunFooter`): the to-do list above it in the
/// open views, the glyph, the time, the tokens and what the run is doing, shimmering.
fn run_footer(cx: &mut Cx, turn: &Turn, y: f32) -> f32 {
    let look = cx.look;
    let width = cx.out.width;
    let items: Vec<&Item> = cx.data.items.values().filter(|i| i.run_id == turn.run_id).collect();
    let mut items = items;
    items.sort_by_key(|i| i.order);
    let mut h = GAP;
    // The plan above it in the open views (Compatta keeps it in its fold), unless it is docked in
    // the chat's open Riepilogo (planPlacement.ts).
    if cx.settings.view != TranscriptView::Compact
        && !cx.settings.plan_docked
        && let Some(list) = latest_checklist(&items)
        && let (Some(steps), _) = plan_of(list)
        && !steps.is_empty()
    {
        h += checklist_card(cx, &steps, y + h, width) + 14.;
    }
    // The footer's line: 16px on 24px, its glyph 1.25em wide at 18px.
    let mark = cx.out.mark();
    let fy = y + h;
    let font = Font::sans(16.);
    let line = 24.;
    let st = St::new(font, Some(line), look.verb);
    let elapsed_ms = cx.settings.activity_at.unwrap_or(cx.now) - turn.started_at;
    let frame = super::glyph::frame(&turn.run_id, elapsed_ms, cx.settings.reduced_motion);
    let gfont = Font::mono(Fam::Symbols, 18.);
    let gst = St::new(gfont, Some(18.), look.glyph);
    // Laid out at its scaled size (a transform on the page); its style is the 18px one.
    let gsize = moving_size(18. * frame.scale);
    let mut gspan = span(frame.glyph.to_string(), Font { size: gsize, ..gfont }, look.glyph, "cadrega-run-progress-glyph__layer", &gst);
    gspan.st = gst.clone();
    let glyph = cx.text(&[gspan], Flow::one_line(gsize, Font { size: gsize, ..gfont }), None, Role::Marker);
    let host = rect(INSET, fy + (line - 19.8) / 2., 22.5, 19.8);
    // Centred in its host by its ink, then scaled about the centre.
    let gw = glyph.width;
    let gh = glyph.height();
    let t = cx.out.text(glyph, host.x + (host.w - gw) / 2., host.y + (host.h - gh) / 2. - frame.ink * frame.scale, Vec::new());
    let shown = rect(host.x + host.w / 2. - host.w * frame.scale / 2., host.y + host.h / 2. - host.h * frame.scale / 2. - frame.ink * frame.scale, host.w * frame.scale, host.h * frame.scale);
    let gb = cx.out.text_block("cadrega-run-progress-glyph__layer", host, gst, t);
    cx.out.blocks[gb].shown = Some(shown);
    if !cx.settings.frozen && !cx.settings.reduced_motion {
        cx.out.ambient_every(super::out::AMBIENT_MS);
    }
    let mut mx = host.x + host.w + 10.;
    let elapsed = format_duration(cx.now - turn.started_at);
    let tokens = format_tokens(run_output_tokens(&items) as f64);
    let unit = tokens.rfind(' ').unwrap_or(tokens.len());
    let tnum = font.tnum();
    let nst = st.clone().ws("pre");
    // The time (numeric-text alone: no text the probe sees), rolling as it changes.
    let first = cx.out.texts.len();
    let dw = cx.roll(&format!("time:{}", turn.run_id), &elapsed, None, tnum, look.verb, mx, fy, line);
    cx.elapsed_label(first, turn.started_at, 1000.);
    mx += dw + 7.;
    let sep_st = St::new(font, Some(line), look.detail);
    for k in 0..2 {
        let s = cx.text(&[span("·", font, look.detail, "flow-footer-sep", &sep_st)], Flow::one_line(line, font), None, Role::Block);
        let sw = s.width;
        let t = cx.out.text(s, mx, fy, Vec::new());
        cx.out.text_block("flow-footer-sep", rect(mx, fy, sw, line), sep_st.clone(), t);
        mx += sw + 7.;
        if k == 0 {
            // The count rolls (`NumericText` keyed by the run); " tokens" is plain text.
            let cw = cx.roll(&format!("tokens:{}", turn.run_id), &tokens[..unit], None, tnum, look.verb, mx, fy, line);
            let unit_text = cx.text(&[span(tokens[unit..].to_string(), font, look.verb, "flow-footer-number", &nst)], Flow::one_line(line, font), None, Role::Block);
            let uw = unit_text.width;
            let t = cx.out.text(unit_text, mx + cw, fy, Vec::new());
            cx.out.text_block("flow-footer-number", rect(mx, fy, cw + uw, line), nst.clone(), t);
            mx += cw + uw + 7.;
        }
    }
    // Paused, its last words become what it waits for: all the live work of the chat.
    let awaited = if turn.phase == Some(TurnPhase::WaitingForAgents) { live_executions(cx) } else { Vec::new() };
    if !awaited.is_empty() {
        let chats = wait_chats(cx, &awaited);
        let lh = if chats.is_empty() {
            let detailed = cx.settings.view == TranscriptView::Detailed;
            wait_line(cx, &awaited, mx, fy, width - INSET, detailed);
            line
        } else {
            orchestra_line(cx, &awaited, &chats, mx, fy, width - INSET, false)
        };
        return footer_rise(cx, turn, &mark, h + lh);
    }
    // The chats the agent started that work meanwhile: at the line's end, behind the small
    // Orchestra mark (design D); the run's words keep the rest, 12px from them at least.
    let live = live_executions(cx);
    let chats = wait_chats(cx, &live);
    let mut end = width - INSET;
    let mut below = 0.;
    if !chats.is_empty() {
        let (until, extra) = run_chats(cx, &chats, mx, end, fy);
        end = until.max(mx);
        below = extra;
    }
    let status = run_status(&items, Some(turn));
    let sst = St::new(font, Some(line), gpui::transparent_black()).ws("nowrap");
    let s = cx.text(&[span(status, font, look.verb, "flow-footer-status", &sst)], Flow::one_line(line, font).ellipsis(), Some((end - mx).max(0.)), Role::Block);
    let sw = s.width;
    let len = s.para.text.len();
    let t = cx.out.text(s, mx, fy, vec![Shimmer { range: 0..len, x: 0., w: sw, base: look.shimmer_base, shine: look.shimmer_shine, band: 0.15 }]);
    cx.out.text_block("flow-footer-status", rect(mx, fy, sw, line), sst, t);
    footer_rise(cx, turn, &mark, h + line + below)
}

/// The live row rises in once, when first drawn (`flow-footer-enter`).
fn footer_rise(cx: &mut Cx, turn: &Turn, mark: &Mark0, h: f32) -> f32 {
    let since = match &cx.state.footer {
        Some((run, since)) if *run == turn.run_id => *since,
        _ => {
            cx.state.footer = Some((turn.run_id.clone(), cx.now));
            cx.now
        }
    };
    let p = ((cx.now - since) / 180.) as f32;
    if p < 1. && !cx.settings.frozen && !cx.settings.reduced_motion && cx.settings.activity_at.is_none() {
        let e = ease_out(p.max(0.));
        cx.out.rise_since(mark, 6. * (1. - e), e);
        cx.out.animating = true;
    }
    h
}

// ── A person's questionnaire ─────────────────────────────────────────────────────────────

/// QuestionSummary's own icon, written inline there.
const QUESTION_ICON: &str = r#"<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="{color}" stroke-width="1.5"><path d="M9 12.5V8a6 6 0 0 1 12 0v6h-6a6 6 0 0 1-6-6M9 8a7 7 0 0 0-7 7v7h7a7 7 0 0 0 7-7"/></svg>"#;

/// The answers to a questionnaire, or that it was skipped (`QuestionSummary`), in the
/// person's row: 8px above, 16px and the empty attachment list's 8px below.
fn question_summary(cx: &mut Cx, q: &Value) -> f32 {
    let look = cx.look;
    let width = cx.out.width;
    let y = 8.;
    let surface = look.summary.clone();
    let bw = surface.border.map_or(1., |b| b.0);
    let bg = match &surface.fill {
        crate::kit::css::Paint::Solid(c) => Some(*c),
        _ => None,
    };
    let font = Font::sans(16.);
    let line = 24.8;
    let st = St::new(font, Some(line), look.question).pad([12., 10., 12., 10.]).border([bw; 4], surface.border.map_or(gpui::transparent_black(), |b| b.1)).radius(surface.radius).bg(bg);
    let ground = cx.out.ops.len();
    let b = cx.out.block("question-summary", rect(0., y, width, 0.), st);
    let parent = cx.out.parent.replace(b);
    let ix = bw + 10.;
    let iw = width - 2. * bw - 20.;
    let mut h = bw + 12.;
    let skipped = q.get("state").and_then(Value::as_str) == Some("skipped");
    // The header: the icon, 12px, the words; 5px in, 10px under.
    {
        let hst = St::new(font, Some(line), look.question_header);
        let laid = cx.text(&[span(if skipped { cadrega_i18n::t("shell.timeline.questionsSkipped") } else { cadrega_i18n::t("shell.timeline.answers") }, font, look.question_header, "header", &hst)], Flow::one_line(line, font), None, Role::Block);
        let t = cx.out.text(laid, ix + 5. + 18. + 12., y + h, Vec::new());
        let hb = cx.out.text_block("header", rect(ix + 5., y + h, iw - 10., line), hst.clone(), t);
        let p = cx.out.parent.replace(hb);
        let icon = rect(ix + 5., y + h + (line - 18.) / 2., 18., 18.);
        cx.out.op(Paint::Svg { rect: icon, markup: QUESTION_ICON, color: look.question_header });
        cx.out.block("icon", icon, hst);
        cx.out.parent = p;
        h += line + 10.;
    }
    let questions = q.get("questions").and_then(Value::as_array).cloned().unwrap_or_default();
    let answers = q.get("answers").cloned().unwrap_or(Value::Null);
    let skipped_ids: Vec<String> = q.get("skipped").and_then(Value::as_array).map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default();
    for (i, question) in questions.iter().enumerate() {
        let id = question.get("id").and_then(Value::as_str).unwrap_or("");
        let values: Vec<String> = match answers.get(id) {
            Some(Value::Array(a)) => a.iter().filter_map(|v| v.as_str()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect(),
            Some(Value::String(s)) => Some(s.trim().to_string()).filter(|s| !s.is_empty()).into_iter().collect(),
            _ => Vec::new(),
        };
        let skip = skipped_ids.iter().any(|s| s == id) || values.is_empty();
        let mut div = None;
        let p = cx.out.parent;
        if i > 0 {
            h += 14.;
            cx.out.op(Paint::Quad { rect: rect(ix, y + h, iw, 1.), fill: look.question_rule, radius: 0., border: [0.; 4], border_color: look.question_rule });
            let d = cx.out.block("div", rect(ix, y + h, iw, 0.), St::new(font, Some(line), look.question).border([1., 0., 0., 0.], look.question_rule).pad([14., 0., 0., 0.]));
            cx.out.parent = Some(d);
            div = Some((d, h));
            h += 15.;
        }
        let dst = St::new(font, Some(line), look.question_dt);
        let dt = cx.text(&[span(question.get("question").and_then(Value::as_str).unwrap_or(""), font, look.question_dt, "dt", &dst)], Flow::wrapping(line, font, Wrap::Normal), Some(iw), Role::Block);
        let dh = dt.height();
        let t = cx.out.text(dt, ix, y + h, Vec::new());
        cx.out.text_block("dt", rect(ix, y + h, iw, dh), dst, t);
        h += dh + 2.;
        let ddst = St::new(font, Some(line), look.question).ws("pre-wrap");
        let spans = if skip { vec![span(cadrega_i18n::t("shell.timeline.skipped"), font.italic(), look.question_em, "em", &ddst)] } else { vec![span(values.join(", "), font, look.question, "dd", &ddst)] };
        let dd = cx.text(&spans, Flow::wrapping(line, font, Wrap::PreWrap), Some(iw), Role::Block);
        let ddh = dd.height();
        let t = cx.out.text(dd, ix, y + h, Vec::new());
        cx.out.text_block("dd", rect(ix, y + h, iw, ddh), ddst, t);
        h += ddh;
        if let Some((d, top)) = div {
            cx.out.blocks[d].rect.h = h - top;
        }
        cx.out.parent = p;
    }
    if let Some(details) = q.get("details").and_then(Value::as_str).filter(|d| !d.is_empty()) {
        h += 14.;
        cx.out.op(Paint::Quad { rect: rect(ix, y + h, iw, 1.), fill: look.question_rule, radius: 0., border: [0.; 4], border_color: look.question_rule });
        h += 15.;
        let dst = St::new(font, Some(line), look.question).ws("pre-wrap");
        let laid = cx.text(&[span(details, font, look.question, "question-summary-details", &dst)], Flow::wrapping(line, font, Wrap::PreWrap), Some(iw), Role::Block);
        let dh = laid.height();
        let t = cx.out.text(laid, ix, y + h, Vec::new());
        cx.out.text_block("question-summary-details", rect(ix, y + h - 15., iw, dh + 15.), dst, t);
        h += dh;
    }
    h += 12. + bw;
    cx.out.parent = parent;
    cx.out.blocks[b].rect.h = h;
    let r = rect(0., y, width, h);
    cx.out.ops.insert(ground, Op { paint: Paint::Surface { rect: r, surface: Box::new(surface), corners: look.corners }, alpha: cx.out.alpha, clip: cx.out.clip, vis: cx.out.vis, dy: 0. });
    y + h + 16. + 8.
}

// ── Ports of small helpers ───────────────────────────────────────────────────────────────

pub struct FileDiff {
    pub path: String,
    pub diff: Option<(u64, u64)>,
}

/// `fileActivityDiffs` (packages/client/src/file-activity.ts).
pub fn file_activity_diffs(item: &Item) -> Vec<FileDiff> {
    let Some(a) = &item.activity else { return Vec::new() };
    if a.kind != "file.change" || a.scope.as_deref() == Some("turn") {
        return Vec::new();
    }
    a.files
        .iter()
        .flatten()
        .map(|f| {
            if matches!(item.status, ItemStatus::Failed | ItemStatus::Interrupted) {
                return FileDiff { path: f.path.clone(), diff: None };
            }
            if let Some(d) = f.rest.get("diff") {
                let n = |k: &str| d.get(k).and_then(Value::as_u64).unwrap_or(0);
                return FileDiff { path: f.path.clone(), diff: (!d.is_null()).then(|| (n("additions"), n("deletions"))) };
            }
            let part = item.parts.iter().flatten().find(|p| p.kind == "diff" && p.label.as_deref() == Some(f.path.as_str()));
            FileDiff { path: f.path.clone(), diff: part.filter(|p| p.length == p.text.chars().count() as u64).and_then(|p| patch_stats(&p.text)) }
        })
        .collect()
}

/// `patchStats` (contracts/diff-stats.ts).
pub fn patch_stats(patch: &str) -> Option<(u64, u64)> {
    if patch.lines().any(|l| l == "GIT binary patch" || (l.starts_with("Binary files ") && l.ends_with(" differ"))) {
        return None;
    }
    let (mut add, mut del, mut hunk) = (0, 0, false);
    for line in patch.split('\n') {
        if line.starts_with("diff --git ") {
            hunk = false;
            continue;
        }
        if line.starts_with("@@") {
            hunk = true;
            continue;
        }
        if !hunk && (line.starts_with("--- ") || line.starts_with("+++ ")) {
            continue;
        }
        if line.starts_with('+') {
            add += 1;
        } else if line.starts_with('-') {
            del += 1;
        }
    }
    Some((add, del))
}

#[cfg(test)]
mod subagents_tests {
    use super::{own_work_piece, subagents_piece};

    #[test]
    fn what_a_chat_left_in_the_background_is_not_an_agent_of_its() {
        assert_eq!(own_work_piece(0, 0, 0), None);
        assert_eq!(own_work_piece(0, 2, 0).as_deref(), Some("2 subagenti"));
        assert_eq!(own_work_piece(0, 2, 1).as_deref(), Some("2 subagenti · 1 processo aperto"));
        assert_eq!(own_work_piece(1, 2, 2).as_deref(), Some("1 subagente al lavoro · 2 processi aperti"));
        assert_eq!(own_work_piece(0, 0, 1).as_deref(), Some("1 processo aperto"));
    }

    #[test]
    fn a_started_chat_s_own_agents_in_one_short_piece() {
        assert_eq!(subagents_piece(0, 0), None);
        assert_eq!(subagents_piece(0, 3).as_deref(), Some("3 subagenti"));
        assert_eq!(subagents_piece(0, 1).as_deref(), Some("1 subagente"));
        assert_eq!(subagents_piece(2, 3).as_deref(), Some("2 subagenti al lavoro"));
        assert_eq!(subagents_piece(1, 0).as_deref(), Some("1 subagente al lavoro"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_minute_of_the_glyph_and_its_numbers_is_drawn_at_a_few_sizes() {
        // At thirty frames a second, a minute of the run's glyph breathing and a number rolling:
        // without the quarter points each frame was a size of its own, and its glyphs were kept.
        let mut sizes = std::collections::BTreeSet::new();
        for frame in 0..30 * 60 {
            let at = frame as f64 * 1000. / 30.;
            let g = super::super::glyph::frame("run-1", at, false);
            sizes.insert((moving_size(18. * g.scale) * 100.) as i32);
            let scale = 0.6 + 0.4 * ((at / 550.).fract() as f32);
            sizes.insert((moving_size(16. * scale) * 100.) as i32);
        }
        assert!(sizes.len() <= 80, "{} sizes", sizes.len());
        assert_eq!(moving_size(18. * 0.9731), 17.5);
    }

    #[test]
    fn a_paired_computer_s_reader_draws_no_fork() {
        use crate::timeline::reader::Serves;
        assert_eq!(fork_drawn(Serves::All, "run-1", true), Some(true));
        assert_eq!(fork_drawn(Serves::All, "run-1", false), Some(false));
        assert_eq!(fork_drawn(Serves::Reading, "run-1", true), None);
        assert_eq!(fork_drawn(Serves::Reading, "run-1", false), None);
    }

    #[test]
    fn what_moves_on_its_clock_asks_for_its_beat_not_every_frame() {
        let mut out = super::super::out::Out::new(100.);
        out.ambient_every(super::super::out::MARK_MS);
        out.ambient_every(super::super::out::AMBIENT_MS);
        out.ambient_every(super::super::out::MARK_MS);
        assert_eq!(out.ambient, Some(super::super::out::AMBIENT_MS));
        assert!(!out.animating);
    }

    #[test]
    fn numbers_roll_apart_from_words() {
        let t = phrase_tokens("journal-v2.json, read migrate-journals.mjs, ran 1 command · 1 failed");
        let numbers: Vec<_> = t.iter().filter(|t| t.1).map(|t| t.0.as_str()).collect();
        assert_eq!(numbers, ["1", "1"]);
        assert_eq!(t[0].0, "journal-v2.json, read migrate-journals.mjs, ran ");
        assert_eq!(phrase_tokens("2 files"), vec![("2".to_string(), true), (" files".to_string(), false)]);
        assert_eq!(phrase_tokens("v2 files").len(), 1);
    }

    #[test]
    fn ease_out_is_css() {
        assert!((ease_out(0.5) - 0.684).abs() < 0.01);
        assert_eq!(ease_out(0.), 0.);
        assert_eq!(ease_out(1.), 1.);
    }

    #[test]
    fn diffs_number_their_lines() {
        let rows = diff_rows("@@ -10,3 +10,4 @@\n a\n-b\n+c\n+d\n", None);
        let ns: Vec<_> = rows.iter().map(|r| r.n.as_str()).collect();
        assert_eq!(ns, ["", "10", "11", "11", "12"]);
    }
}
#[cfg(test)]
mod markdown_marks {
    /// A mark that opens a tight list item keeps its run (it was lost: the plan card's bold).
    #[test]
    fn a_list_item_may_open_bold() {
        let doc = crate::timeline::markdown::parse("1. **Corpus.** Chat che coprono.");
        let crate::timeline::markdown::Block::List(list) = &doc.blocks[0] else { panic!() };
        let crate::timeline::markdown::Block::Plain(inline) = &list.items[0].blocks[0] else { panic!() };
        assert!(inline.runs[0].mark.strong);
        assert_eq!(&inline.text[..inline.runs[0].len], "Corpus.");
    }
}

#[cfg(test)]
mod chats_tests {
    use super::*;

    fn line(state: Option<&'static str>, at_work: bool) -> ChatLine {
        ChatLine { id: "c".into(), provider: "codex".into(), title: "T".into(), purpose: None, at_work, state, doing: None, agents: 0, agents_total: 0, jobs: 0, signs: vec![], stalled_since: None, elsewhere: false }
    }

    #[test]
    fn a_chat_that_waits_for_what_it_left_open_says_so() {
        let chat = |agents: Option<f64>| cadrega_transcript::work_log::ChatPresence { id: "c".into(), state: Some("running".into()), lingers: Some(true), agents, ..Default::default() };
        assert_eq!(chat(None).state_label(), Some("aspetta un suo processo"));
        assert_eq!(chat(Some(2.)).state_label(), Some("aspetta i suoi subagenti"));
        assert_eq!(chats_summary(&[line(chat(None).state_label(), true), line(None, true)]), "1 al lavoro · 1 aspetta ciò che ha lasciato aperto");
    }

    #[test]
    fn the_wait_line_counts_the_chat_s_own_work_and_its_chats_apart() {
        let exec = |id: &str, kind: &str, task: Option<&str>| -> Execution {
            serde_json::from_value(serde_json::json!({ "id": id, "kind": kind, "name": id, "status": "running", "startSeq": 1, "taskType": task })).unwrap()
        };
        let own = [exec("a1", "agent", None), exec("a2", "agent", None), exec("b1", "task", Some("local_bash"))];
        let own: Vec<&Execution> = own.iter().collect();
        let chat = exec("c", "agent", None);
        let piece = |asks: bool, failed: bool| WaitChat { e: &chat, provider: "claude", agent_provider: "claude".into(), asks, failed, works: !asks && !failed, running: Vec::new(), more_running: 0, signs: [0; 3] };
        let words = |own: &[&Execution], chats: &[WaitChat]| wait_words(own, chats).into_iter().map(|(t, ink)| format!("{t}/{ink}")).collect::<Vec<_>>();
        assert_eq!(words(&own, &[piece(false, false), piece(true, false), piece(false, true)]), ["2 subagenti/0", "1 processo/0", "1 chat al lavoro/0", "1 chiede una risposta/1", "1 non riuscita/2"]);
        assert_eq!(words(&[], &[piece(true, false), piece(true, false), piece(false, false)]), ["1 chat al lavoro/0", "2 chiedono una risposta/1"]);
    }

    #[test]
    fn a_failed_chat_is_on_the_line_only_while_its_starter_has_not_read_it() {
        let failed = |unread: Option<bool>| ChatPresence { id: "c".into(), state: Some("failed".into()), unread, ..Default::default() };
        assert!(failed_on_line(&failed(Some(true))));
        assert!(!failed_on_line(&failed(None)) && !failed_on_line(&failed(Some(false))));
    }

    #[test]
    fn several_chats_on_a_line_are_counted_by_state() {
        assert_eq!(chats_summary(&[line(None, true), line(None, true), line(Some("finita"), false)]), "2 al lavoro · 1 finita");
        assert_eq!(chats_summary(&[line(Some("finita"), false), line(Some("finita"), false)]), "tutte finite");
        assert_eq!(chats_summary(&[line(None, true), line(None, true)]), "al lavoro");
        assert_eq!(chats_summary(&[line(Some("in coda"), true), line(Some(waiting_for(3)), true), line(Some("non riuscita"), false)]), "1 in coda · 1 aspetta le sue chat · 1 non riuscita");
        assert_eq!(waiting_for(3), "aspetta le sue 3 chat");
        assert_eq!(chats_summary(&[line(Some("in coda · prima"), true), line(Some("in coda"), true)]), "tutte in coda");
    }

    #[test]
    fn a_started_chat_says_why_it_failed_since_when_it_is_still_its_notes_and_its_budget() {
        use cadrega_transcript::work_log::ChatPresence;
        let now = 1_763_100_000_000.;
        let failure = cadrega_core_client::TurnFailure { class: "transport".into(), message: String::new(), code: None, reset_at: None, windows: vec![], evidence: "text".into(), retryable: true, need: None };
        let failed = ChatPresence { id: "c".into(), state: Some("failed".into()), failure: Some(failure), notes: Some(2.), ..Default::default() };
        assert_eq!(presence_signs(&failed, false, now), ["connessione interrotta", "2 note"]);
        let limit = cadrega_core_client::TurnFailure { class: "usage_limit".into(), message: String::new(), code: None, reset_at: None, windows: vec![], evidence: "text".into(), retryable: false, need: None };
        let tired = ChatPresence { id: "c".into(), state: Some("failed".into()), failure: Some(limit), account: Some("Lavoro".into()), ..Default::default() };
        assert_eq!(presence_signs(&tired, false, now), ["limite d'uso di Lavoro"]);
        assert_eq!((memory_state(Some("running")), memory_state(Some("completed")), memory_state(None)), (Some("era al lavoro"), Some("finita"), None));
        // A fork as the window keeps it: the core's whole record, or the fields an event leaves.
        let whole = serde_json::json!({ "orchestraForked": { "mode": "copy", "chats": [{ "id": "a", "copy": "a2" }, { "id": "b", "error": "no history" }] } });
        let left = serde_json::json!({ "copies": { "a": "a2" }, "uncopied": ["b"] });
        for fork in [&whole, &left] {
            assert_eq!((copy_in(fork, "a").as_deref(), copy_in(fork, "b"), uncopied(fork, "b"), uncopied(fork, "a")), (Some("a2"), None, true, false));
        }
        assert_eq!(fork_stop(&serde_json::json!({ "orchestra": { "report": { "reason": "fork", "unstarted": true } } })), Some("unstarted"));
        assert_eq!((fork_stop(&serde_json::json!({ "fork": "cut" })), fork_stop(&serde_json::json!({}))), (Some("cut"), None));
        let still = ChatPresence { id: "c".into(), state: Some("running".into()), stalled: Some(now - 12. * 60_000.), budget: Some(5.), over_budget: Some(true), ..Default::default() };
        assert_eq!(presence_signs(&still, true, now), ["ferma da 12 min", "oltre il budget di $5"]);
        // A chat no longer at work is not "ferma".
        assert_eq!(presence_signs(&still, false, now), ["oltre il budget di $5"]);
    }
}

#[cfg(test)]
mod latest_tests {
    use super::*;

    fn execution(id: &str) -> Execution {
        serde_json::from_value(serde_json::json!({ "id": id, "kind": "agent", "name": id, "status": "running", "startSeq": 0 })).unwrap()
    }

    #[test]
    fn a_later_row_naming_the_original_stands_for_its_copy() {
        // A fork copied «orig» as «copy»: a row naming either is the copy's, unless «orig» is at work here.
        let fork = serde_json::json!({ "copies": { "orig": "copy", "other": "elsewhere" } });
        assert_eq!(ids_of_chat(Some(&fork), &[], "copy"), ["copy", "orig"]);
        assert_eq!(ids_of_chat(Some(&fork), &[execution("orig")], "copy"), ["copy"]);
        // The bootstrap's whole record says the same.
        let whole = serde_json::json!({ "orchestraForked": { "chats": [{ "id": "orig", "copy": "copy" }, { "id": "gone", "error": "x" }] } });
        assert_eq!(ids_of_chat(Some(&whole), &[], "copy"), ["copy", "orig"]);
        // No fork: the chat alone.
        assert_eq!(ids_of_chat(None, &[], "copy"), ["copy"]);
        // With the index: the copy-named row at 5 is not the latest once a row naming «orig» came at 9.
        let index: HashMap<String, u64> = [("copy".to_string(), 5), ("orig".to_string(), 9)].into();
        let latest = |order: u64| ids_of_chat(Some(&fork), &[], "copy").iter().all(|id| index.get(id).is_none_or(|&o| o <= order));
        assert!(!latest(5));
        assert!(latest(9));
    }
}

#[cfg(test)]
pub(super) mod paint_tick_tests {
    use super::*;

    struct Host;
    impl gpui::Render for Host {
        fn render(&mut self, _: &mut gpui::Window, _: &mut gpui::Context<Self>) -> impl gpui::IntoElement {
            gpui::div()
        }
    }

    const NOW: f64 = 1_796_860_000_000.;

    /// The wait line's own drawing at `now` (`wait_line`), its executions as the core says them.
    pub(crate) fn waited(executions: &[serde_json::Value], detailed: bool, frozen: bool) -> Out {
        let live: Vec<Execution> = executions.iter().map(|e| serde_json::from_value(e.clone()).unwrap()).collect();
        let live: Vec<&Execution> = live.iter().collect();
        let mut app = gpui::TestAppContext::single();
        app.update(crate::timeline::fonts::register);
        let (_, cx) = app.add_window_view(|_, _| Host);
        let (items, turns, summaries, extra) = (indexmap::IndexMap::new(), indexmap::IndexMap::new(), HashMap::new(), Extra::default());
        let data = Data { items: &items, turns: &turns, summaries: &summaries, executions: &[], extra: &extra, tint: None, latest: None };
        let settings = Settings { view: TranscriptView::Reasoning, serves: Default::default(), viewport: 1000., reduced_motion: false, frozen, activity_at: None, plan_docked: false };
        let look = super::super::look::WorkLook::new(crate::kit::Mode::Dark, &crate::kit::style::StyleDoc::certified_one("fume").unwrap(), None, false);
        let (mut disclosures, mut state) = (Disclosures::default(), RowState::default());
        cx.update(|window, _| {
            let mut shaper = GpuiShaper::new(window.text_system().clone());
            let mut cx = Cx { shaper: &mut shaper, look: &look, data: &data, settings, disclosures: &mut disclosures, state: &mut state, now: NOW, out: Out::new(760.), in_list: false };
            wait_line(&mut cx, &live, 16., 0., 744., detailed);
            cx.out
        })
    }

    fn chat(id: &str) -> serde_json::Value {
        serde_json::json!({ "id": id, "kind": "agent", "name": id, "status": "running", "startSeq": 1, "startedAt": NOW - 90_000., "chat": { "id": format!("chat-{id}"), "provider": "codex", "state": "running" } })
    }

    /// A record with a call's card as `work_item` draws it (`call_row`), in the Fumé look: on a
    /// Bot's chat or not, open or folded (`open`), with what `voice.call.get` said (`record`).
    fn pill_with(call: serde_json::Value, bot: bool, open: bool, record: Option<serde_json::Value>) -> (Out, f32) {
        let item: Item = serde_json::from_value(serde_json::json!({ "id": "n1", "conversationId": "c", "runId": "r", "kind": "notice", "status": "completed", "title": "Chiamata", "call": call })).unwrap();
        let mut app = gpui::TestAppContext::single();
        app.update(crate::timeline::fonts::register);
        let (_, cx) = app.add_window_view(|_, _| Host);
        let (items, turns, summaries) = (indexmap::IndexMap::new(), indexmap::IndexMap::new(), HashMap::new());
        let mut extra = Extra::default();
        if bot {
            extra.chats.insert("c".into(), serde_json::json!({ "id": "c", "bot": { "name": "Nuovo Bot", "shape": "blob", "color": "cyan" } }));
        }
        if let (Some(record), Some(id)) = (record, item.call.as_ref().map(|c| c.call_id.clone())) {
            extra.calls.insert(id, record);
        }
        let data = Data { items: &items, turns: &turns, summaries: &summaries, executions: &[], extra: &extra, tint: None, latest: None };
        let settings = Settings { view: TranscriptView::Reasoning, serves: Default::default(), viewport: 1000., reduced_motion: false, frozen: true, activity_at: None, plan_docked: false };
        let look = super::super::look::WorkLook::new(crate::kit::Mode::Dark, &crate::kit::style::StyleDoc::certified_one("fume").unwrap(), None, false);
        let (mut disclosures, mut state) = (Disclosures::default(), RowState::default());
        if open {
            disclosures.carry(&call_key(&item.call.as_ref().unwrap().call_id), &[], Some(true));
        }
        cx.update(|window, _| {
            let mut shaper = GpuiShaper::new(window.text_system().clone());
            let mut cx = Cx { shaper: &mut shaper, look: &look, data: &data, settings, disclosures: &mut disclosures, state: &mut state, now: NOW, out: Out::new(760.), in_list: false };
            let h = work_item(&mut cx, &item, false, &[], 0., 8., 700., TranscriptView::Reasoning);
            (cx.out, h)
        })
    }

    fn pill(call: serde_json::Value) -> (Out, f32) {
        pill_with(call, true, false, None)
    }

    #[test]
    fn ordinary_chats_skip_legacy_call_cards_even_when_open() {
        for kind in ["chat", "linked", "video", "bot"] {
            let card = serde_json::json!({ "callId": "k", "kind": kind, "status": "ended", "durationMs": 5000 });
            for open in [false, true] {
                let (out, h) = pill_with(card.clone(), false, open, None);
                assert_eq!(h, 0.);
                assert!(out.blocks.is_empty() && out.ops.is_empty() && out.hits.is_empty());
            }
        }
    }

    fn roles(out: &Out) -> Vec<&str> {
        out.blocks.iter().map(|b| b.role.as_str()).collect()
    }

    fn icons(out: &Out) -> Vec<String> {
        out.ops.iter().filter_map(|op| match &op.paint { Paint::Icon { path, .. } => Some(path.to_string()), _ => None }).collect()
    }

    /// Voce & Chiamate 3.5 (videoA/videoB): folded, a call's card is one quiet line centred on
    /// the column, «Titolo · 00:34» after the waveform, no big card on the left; pressed, it opens
    /// in place and asks for its transcript once.
    #[test]
    fn a_calls_card_is_one_centred_line_that_opens_in_place() {
        let card = serde_json::json!({ "callId": "k1", "kind": "bot", "direction": "outgoing", "durationMs": 34_000, "status": "ended", "summaryStatus": "ready", "summary": "Fatto.", "title": "Korean it is", "engine": "grok", "voice": "ara", "videoEnabled": false, "entryCount": 4, "startedAt": NOW });
        let (out, h) = pill(card.clone());
        assert_eq!(h, CALL_ROW_H);
        assert!(roles(&out).contains(&"call-row") && roles(&out).contains(&"call-row-title"), "{:?}", roles(&out));
        assert!(!roles(&out).iter().any(|r| r.starts_with("call-card")), "folded: no card");
        assert!(icons(&out).iter().any(|p| p.ends_with("wave.svg")), "{:?}", icons(&out));
        let title = out.blocks.iter().find(|b| b.role == "call-row-title").unwrap();
        // Centred on the column (8 + 700 / 2), not at its left edge.
        let middle = 8. + 350.;
        assert!(title.rect.x > 8. + 100. && (title.rect.x + title.rect.w / 2. - middle).abs() < 30., "{:?}", title.rect);
        let hit = out.hits.iter().position(|h| matches!(&h.kind, HitKind::Call { call, open: false, asked: false } if call == "k1")).expect("pressable");
        assert!(out.hits[hit].hand);
        // Pressed: open, and its transcript is asked for (once).
        let (mut disclosures, mut state) = (Disclosures::default(), RowState::default());
        assert!(matches!(super::super::press(&out, hit, &mut disclosures, &mut state), Some(super::super::Action::ReadCall(id)) if id == "k1"));
        assert_eq!(disclosures.initial(&call_key("k1"), &[]), Some(true));
        // A missed call says only that; a video call wears the camera.
        let (missed, _) = pill(serde_json::json!({ "callId": "k2", "kind": "video", "status": "missed", "summaryStatus": "unavailable", "videoEnabled": true, "durationMs": 0 }));
        assert!(icons(&missed).iter().any(|p| p.ends_with("video.svg")));
    }

    /// Open, the card has a hairline round it, its head (the same words, a ×), and its
    /// transcript as bubbles: the person's on the right in the Bot's colour, the voice's on the
    /// left; «Carico trascrizione…» until it comes; the × folds it back without asking again.
    #[test]
    fn an_open_calls_card_shows_its_transcript_and_folds_back() {
        let card = serde_json::json!({ "callId": "k1", "kind": "bot", "status": "ended", "durationMs": 34_000, "summaryStatus": "ready", "title": "Chat vocale" });
        // On its way.
        let (loading, h) = pill_with(card.clone(), true, true, Some(serde_json::json!({ "loading": true })));
        let note = loading.blocks.iter().find(|b| b.role == "call-card-note").expect("its note");
        assert!(h > CALL_ROW_H && roles(&loading).contains(&"call-card") && roles(&loading).contains(&"call-card-title"));
        assert!(note.rect.w > 0.);
        let close = loading.hits.iter().position(|h| matches!(&h.kind, HitKind::Call { open: true, asked: true, .. }) && h.rect.w <= 24.).expect("its ×");
        assert!(icons(&loading).iter().any(|p| p.ends_with("close.svg")));
        let (mut disclosures, mut state) = (Disclosures::default(), RowState::default());
        disclosures.carry(&call_key("k1"), &[], Some(true));
        assert!(matches!(super::super::press(&loading, close, &mut disclosures, &mut state), Some(super::super::Action::Relayout)));
        assert_eq!(disclosures.initial(&call_key("k1"), &[]), Some(false), "folded back");
        // Come: the bubbles, the person's on the right in the Bot's colour.
        let record = serde_json::json!({ "id": "k1", "entries": [
            { "id": "1", "role": "user", "text": "Adesso vai.", "at": 1 },
            { "id": "2", "role": "assistant", "text": "Ok, parto. …cosa vuoi che faccia?", "at": 2 },
            { "id": "3", "role": "system", "text": "end_call", "at": 3 },
            { "id": "4", "role": "user", "text": "Eh, per adesso niente, termina pure la chiamata.", "at": 4 },
            { "id": "5", "role": "assistant", "text": "Ciao Vitali, a dopo.", "at": 5 },
        ] });
        let (open, h) = pill_with(card.clone(), true, true, Some(record));
        let mine: Vec<_> = open.blocks.iter().filter(|b| b.role == "call-bubble-user").collect();
        let theirs: Vec<_> = open.blocks.iter().filter(|b| b.role == "call-bubble-voice").collect();
        assert_eq!((mine.len(), theirs.len()), (2, 2));
        assert!(mine.iter().all(|b| b.rect.x + b.rect.w > 8. + 700. - 40.), "the person's on the right");
        assert!(theirs.iter().all(|b| b.rect.x < 8. + 40.), "the voice's on the left");
        let accent = crate::kit::faces::accent("blob", "cyan", crate::kit::Mode::Dark);
        assert!(open.ops.iter().any(|op| matches!(op.paint, Paint::Quad { fill, .. } if fill == accent)), "the Bot's own colour");
        assert!(h <= CALL_ROW_H + 38. + CALL_BODY_MAX);
        // A long call scrolls in its card, never taller than its most.
        let long: Vec<_> = (0..40).map(|i| serde_json::json!({ "id": format!("{i}"), "role": if i % 2 == 0 { "user" } else { "assistant" }, "text": format!("Riga {i} della chiamata"), "at": i })).collect();
        let (scrolled, h) = pill_with(card.clone(), true, true, Some(serde_json::json!({ "id": "k1", "entries": long })));
        assert_eq!(h, 38. + CALL_BODY_MAX);
        assert!(scrolled.hits.iter().any(|h| matches!(&h.kind, HitKind::Scroll(k) if k == "call:k1:body")));
        // Not readable: said so.
        let (failed, _) = pill_with(card, true, true, Some(serde_json::json!({ "error": "x" })));
        assert!(failed.blocks.iter().any(|b| b.role == "call-card-note"));
    }

    /// The wait line moves only as it is painted: «N task in esecuzione» shimmers from the row's
    /// clock, its subagents' and processes' marks breathe from it. The row is drawn again at the
    /// soonest of their beats (it stays endless; the list wakes the window for it) and never laid
    /// out again for them; only the elapsed time's digits ask for it, at their next second.
    #[test]
    fn a_wait_line_moves_as_it_is_painted_and_is_laid_out_only_for_its_seconds() {
        let out = waited(&[chat("a"), chat("b")], false, false);
        assert!(super::super::endless(&out), "the shimmer still moves");
        assert_eq!((out.ambient, out.paint_beat), (None, Some(AMBIENT_MS)), "drawn at the shimmer's beat, never laid out for it");
        let detailed = waited(&[chat("a"), chat("b")], true, false);
        assert_eq!(detailed.paint_beat, Some(AMBIENT_MS));
        let relay = detailed.ambient.expect("the elapsed time ticks");
        assert!(relay > 0. && relay <= 1000., "laid out again at its next second, not at each beat: {relay}");
        let subagent = serde_json::json!({ "id": "s", "kind": "agent", "name": "s", "status": "running", "startSeq": 2, "provider": "claude" });
        let process = serde_json::json!({ "id": "p", "kind": "task", "name": "p", "status": "running", "startSeq": 3, "taskType": "local_bash" });
        let marks = waited(&[subagent.clone(), process.clone()], false, false);
        assert_eq!((marks.ambient, marks.paint_beat), (None, Some(AMBIENT_MS)), "live marks: no layout at their beat");
        assert!(marks.ops.iter().any(|op| matches!(op.paint, Paint::Mark { live: true, .. })));
        assert!(marks.ops.iter().any(|op| matches!(op.paint, Paint::Process { live: true, .. })));
        let frozen = waited(&[chat("a"), subagent], false, true);
        assert_eq!((frozen.ambient, frozen.paint_beat), (None, None), "a picture asks for nothing");
    }
}

/// Smart Continuity: the session bridge's receipt (`item.bridge`) on the «Modello» notice, in
/// the words WorkLog.tsx writes after the notice's text.
#[cfg(test)]
mod bridge_notice_tests {
    use super::*;
    use serde_json::json;

    struct Host;
    impl gpui::Render for Host {
        fn render(&mut self, _: &mut gpui::Window, _: &mut gpui::Context<Self>) -> impl gpui::IntoElement {
            gpui::div()
        }
    }

    const NOW: f64 = 1_796_860_000_000.;
    const MODEL: &str = "Claude · Fable 5.2";

    /// Each record as `work_item` draws it 700 wide in the Fumé look: the words of its title,
    /// the words under it (`.runtime-notice`'s `<pre>`), and its height.
    fn drawn(records: &[&Item]) -> Vec<(String, String, f32)> {
        let mut app = gpui::TestAppContext::single();
        app.update(crate::timeline::fonts::register);
        let (_, cx) = app.add_window_view(|_, _| Host);
        let (items, turns, summaries, extra) = (indexmap::IndexMap::new(), indexmap::IndexMap::new(), HashMap::new(), Extra::default());
        let data = Data { items: &items, turns: &turns, summaries: &summaries, executions: &[], extra: &extra, tint: None, latest: None };
        let settings = Settings { view: TranscriptView::Reasoning, serves: Default::default(), viewport: 1000., reduced_motion: false, frozen: true, activity_at: None, plan_docked: false };
        let look = super::super::look::WorkLook::new(crate::kit::Mode::Dark, &crate::kit::style::StyleDoc::certified_one("fume").unwrap(), None, false);
        cx.update(|window, _| {
            let mut shaper = GpuiShaper::new(window.text_system().clone());
            records
                .iter()
                .map(|item| {
                    let (mut disclosures, mut state) = (Disclosures::default(), RowState::default());
                    let mut cx = Cx { shaper: &mut shaper, look: &look, data: &data, settings, disclosures: &mut disclosures, state: &mut state, now: NOW, out: Out::new(760.), in_list: false };
                    let h = work_item(&mut cx, item, false, &[], 0., 8., 700., TranscriptView::Reasoning);
                    let out = cx.out;
                    let words = |role: &str| {
                        let block = out.blocks.iter().find(|b| b.role == role).unwrap_or_else(|| panic!("{}: no {role}", item.id));
                        out.texts[block.text.expect("its text")].para.text.to_string()
                    };
                    (words("runtime-notice"), words("pre"), h)
                })
                .collect()
        })
    }

    fn notice(title: &str, text: &str, bridge: Option<Value>) -> Item {
        let mut v = json!({ "id": "n", "conversationId": "c", "runId": "r", "kind": "notice", "status": "completed", "title": title, "text": text, "provider": "claude", "seq": 5, "order": 5 });
        if let Some(bridge) = bridge {
            v["bridge"] = bridge;
        }
        serde_json::from_value(v).unwrap()
    }

    fn receipt(mode: &str, missed: u64) -> Value {
        json!({ "mode": mode, "missed": missed, "fromOrdinal": 1, "toOrdinal": missed, "afterSeq": 0, "throughSeq": 44, "providers": ["codex"], "chars": 812, "truncated": false, "masked": 0 })
    }

    /// As it comes with the chat's page: each mode, one turn and several, as the page words them.
    #[test]
    fn modello_draws_its_receipt_after_its_text_in_every_mode() {
        let cases = [
            ("short_bridge", 1, "Claude · Fable 5.2 · il nuovo modello ha ricevuto in breve il turno che non aveva visto"),
            ("short_bridge", 7, "Claude · Fable 5.2 · il nuovo modello ha ricevuto in breve i 7 turni che non aveva visto"),
            ("long_index", 1, "Claude · Fable 5.2 · il nuovo modello ha ricevuto l'indice dei 1 turni che non aveva visto e li legge dalla cronologia se servono"),
            ("long_index", 120, "Claude · Fable 5.2 · il nuovo modello ha ricevuto l'indice dei 120 turni che non aveva visto e li legge dalla cronologia se servono"),
            ("history_off", 1, "Claude · Fable 5.2 · cronologia spenta: il nuovo modello non vede il turno precedente"),
            ("history_off", 9, "Claude · Fable 5.2 · cronologia spenta: il nuovo modello non vede i 9 turni precedenti"),
        ];
        let records: Vec<Item> = cases.iter().map(|(mode, missed, _)| notice("Modello", MODEL, Some(receipt(mode, *missed)))).collect();
        let shown = drawn(&records.iter().collect::<Vec<_>>());
        for ((mode, missed, words), (title, said, h)) in cases.iter().zip(&shown) {
            assert_eq!((title.as_str(), said.as_str()), ("Modello", *words), "{mode} {missed}");
            assert!(*h > 0., "{mode} {missed}");
        }
    }

    /// A notice that is not «Modello», or has no receipt it can read, is drawn as it was.
    #[test]
    fn every_other_notice_is_drawn_as_before() {
        let plain = notice("Modello", MODEL, None);
        let limit = notice("Limite d'uso", "Hai raggiunto il limite.", None);
        let own = notice("Continuità", "il nuovo modello ha ricevuto in breve i 2 turni che non aveva visto", Some(receipt("short_bridge", 2)));
        let other = notice("Limite d'uso", "Hai raggiunto il limite.", Some(receipt("history_off", 3)));
        let later = notice("Modello", MODEL, Some(receipt("folded_index", 3)));
        let broken = notice("Modello", MODEL, Some(json!({ "mode": "short_bridge", "missed": "?" })));
        let shown = drawn(&[&plain, &limit, &own, &other, &later, &broken]);
        let said: Vec<(&str, &str)> = shown.iter().map(|(title, said, _)| (title.as_str(), said.as_str())).collect();
        assert_eq!(said, [
            ("Modello", MODEL),
            ("Limite d'uso", "Hai raggiunto il limite."),
            ("Continuità", "il nuovo modello ha ricevuto in breve i 2 turni che non aveva visto"),
            ("Limite d'uso", "Hai raggiunto il limite."),
            ("Modello", MODEL),
            ("Modello", MODEL),
        ]);
        // The same box with a receipt it does not word as without one.
        assert_eq!((shown[3].2, shown[4].2, shown[5].2), (shown[1].2, shown[0].2, shown[0].2));
    }

    /// Live: the notice is drawn, then `item.update { patch: { bridge } }` comes (`sayBridge`):
    /// the same record, its text untouched, drawn again with the receipt's words.
    #[test]
    fn a_live_update_adds_the_receipt_to_the_notice_already_drawn() {
        let before = notice("Modello", MODEL, None);
        let update = |id: &str, seq: u64, bridge: Value| cadrega_core_client::SavedEvent::from_value(json!({ "type": "item.update", "seq": seq, "conversationId": "c", "itemId": id, "patch": { "bridge": bridge } })).unwrap();
        let merged = |item: &Item, event: &cadrega_core_client::SavedEvent| match merge_item_event(Some(item), event) {
            Merged::Item(item) => *item,
            other => panic!("not merged: {other:?}"),
        };
        let after = merged(&before, &update("n", 6, receipt("short_bridge", 3)));
        let off = merged(&before, &update("n", 6, receipt("history_off", 1)));
        // A long receipt on a long text wraps: the notice grows by its lines.
        let long = notice("Modello", &"Antigravity · Gemini 3 Pro (alta) · sessione ripresa da un altro account ".repeat(2), None);
        let wrapped = merged(&long, &update("n", 6, receipt("long_index", 48)));
        assert_eq!((after.text.as_str(), after.seq, wrapped.text.as_str()), (MODEL, 6, long.text.as_str()));
        let shown = drawn(&[&before, &after, &off, &long, &wrapped]);
        assert_eq!(shown[0].1, MODEL);
        assert_eq!(shown[1].1, "Claude · Fable 5.2 · il nuovo modello ha ricevuto in breve i 3 turni che non aveva visto");
        assert_eq!(shown[2].1, "Claude · Fable 5.2 · cronologia spenta: il nuovo modello non vede il turno precedente");
        assert_eq!(shown[4].1, format!("{} · il nuovo modello ha ricevuto l'indice dei 48 turni che non aveva visto e li legge dalla cronologia se servono", long.text));
        // One line stays one line (700 wide); the wrapped one is taller than it was.
        assert_eq!(shown[1].2, shown[0].2);
        assert!(shown[4].2 > shown[3].2, "{} > {}", shown[4].2, shown[3].2);
    }
}
