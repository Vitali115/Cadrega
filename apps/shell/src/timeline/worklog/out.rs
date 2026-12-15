//! What a laid out row is: its text boxes (in reading order, for selection and copy, as the
//! prototype's `Laid` keeps them), what it paints in order, its blocks in the web's words
//! (for the corpus's geometry), and where the pointer does something. Built by `rows.rs`
//! with a cursor going down the row; a block that moves (a disclosure opening) is laid out
//! whole and then squeezed, as the page's `grid-template-rows: 0fr → 1fr` squeezes it.
use crate::kit::style::Corners;
use crate::kit::theme::Surface;
use crate::timeline::layout::{BoxLook, Deco, Rect, Role, TextBox};
use crate::timeline::markdown::Mark;
use crate::timeline::shaper::{Glyphs, GpuiShaper};
use crate::timeline::style::TRACKING;
use crate::timeline::text::{BlockText, Face, FontSpec, Paragraph, Shaper, Style, TextAlign, Wrap, itemize, lay_out};
use gpui::{Hsla, SharedString};
use std::ops::Range;
use std::sync::Arc;

/// The families of the stylesheets, as Chromium resolves them on a Mac.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fam {
    /// `var(--font)`: Inter.
    Sans,
    /// `ui-monospace, SFMono-Regular, Menlo, monospace`: Menlo, as the page draws it (its
    /// Chromium takes neither `ui-monospace` nor `SFMono-Regular`; the widths and the tab
    /// stops of the corpus's cards are Menlo's).
    UiMono,
    /// `"SFMono-Regular", Consolas, monospace`: Menlo.
    MdMono,
    /// `monospace`: Menlo.
    Mono,
    /// The run glyph's list: Apple Symbols.
    Symbols,
}

impl Fam {
    /// The computed `font-family`, as the page reports it.
    pub fn css(self) -> &'static str {
        match self {
            Fam::Sans => "\"Inter Variable\", -apple-system, \"system-ui\", \"Segoe UI\", Arial, sans-serif",
            Fam::UiMono => "ui-monospace, SFMono-Regular, Menlo, monospace",
            Fam::MdMono => "SFMono-Regular, Consolas, monospace",
            Fam::Mono => "monospace",
            Fam::Symbols => "\"Noto Sans Symbols 2\", \"Segoe UI Symbol\", \"Apple Symbols\", \"DejaVu Sans\", sans-serif",
        }
    }
    fn mono(self) -> bool {
        matches!(self, Fam::UiMono | Fam::MdMono | Fam::Mono)
    }
}

/// A font as a stylesheet asks for it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Font {
    pub fam: Fam,
    pub size: f32,
    pub weight: u16,
    pub italic: bool,
    /// `font-variant-numeric: tabular-nums`.
    pub tnum: bool,
}

impl Font {
    pub const fn sans(size: f32) -> Font {
        Font { fam: Fam::Sans, size, weight: 400, italic: false, tnum: false }
    }
    pub const fn mono(fam: Fam, size: f32) -> Font {
        Font { fam, size, weight: 400, italic: false, tnum: false }
    }
    pub const fn weight(self, weight: u16) -> Font {
        Font { weight, ..self }
    }
    pub const fn tnum(self) -> Font {
        Font { tnum: true, ..self }
    }
    pub const fn italic(self) -> Font {
        Font { italic: true, ..self }
    }
    fn face(self) -> Option<Face> {
        match self.fam {
            Fam::Symbols => Some(Face::Symbols),
            Fam::Sans if self.tnum => Some(Face::InterTnum),
            _ => None,
        }
    }
    pub fn spec(self) -> FontSpec {
        let face = self.face().unwrap_or(if self.fam.mono() { Face::Menlo } else { Face::Inter });
        FontSpec { face, weight: self.weight, italic: self.italic }
    }
}

/// A block's or a run's resolved style, as the corpus's geometry writes it (the properties
/// the judge compares).
#[derive(Clone, Debug, PartialEq)]
pub struct St {
    pub fam: Fam,
    pub size: f32,
    pub weight: u16,
    pub italic: bool,
    /// None: `normal`.
    pub line: Option<f32>,
    pub color: Hsla,
    pub bg: Option<Hsla>,
    pub border: [f32; 4],
    pub border_color: Hsla,
    /// A top border of its own colour (a spinner's lit arc).
    pub border_top: Option<Hsla>,
    pub radius: f32,
    pub pad: [f32; 4],
    pub opacity: f32,
    pub decoration: &'static str,
    pub align: &'static str,
    pub white_space: &'static str,
}

impl St {
    pub fn new(font: Font, line: Option<f32>, color: Hsla) -> St {
        St {
            fam: font.fam,
            size: font.size,
            weight: font.weight,
            italic: font.italic,
            line,
            color,
            bg: None,
            border: [0.; 4],
            border_color: color,
            border_top: None,
            radius: 0.,
            pad: [0.; 4],
            opacity: 1.,
            decoration: "none",
            align: "start",
            white_space: "normal",
        }
    }
    pub fn font(mut self, font: Font) -> St {
        self.fam = font.fam;
        self.size = font.size;
        self.weight = font.weight;
        self.italic = font.italic;
        self
    }
    pub fn color(mut self, color: Hsla) -> St {
        self.color = color;
        self.border_color = color;
        self
    }
    pub fn line(mut self, line: Option<f32>) -> St {
        self.line = line;
        self
    }
    pub fn pad(mut self, pad: [f32; 4]) -> St {
        self.pad = pad;
        self
    }
    pub fn bg(mut self, bg: Option<Hsla>) -> St {
        self.bg = bg;
        self
    }
    pub fn border(mut self, border: [f32; 4], color: Hsla) -> St {
        self.border = border;
        self.border_color = color;
        self
    }
    pub fn radius(mut self, radius: f32) -> St {
        self.radius = radius;
        self
    }
    pub fn ws(mut self, white_space: &'static str) -> St {
        self.white_space = white_space;
        self
    }
    pub fn align(mut self, align: &'static str) -> St {
        self.align = align;
        self
    }
    pub fn opacity(mut self, opacity: f32) -> St {
        self.opacity = opacity;
        self
    }
    pub fn deco(mut self, decoration: &'static str) -> St {
        self.decoration = decoration;
        self
    }
}

/// A run of a text box: what it says, how, and its element's role (`""` for text the page
/// draws in a shadow root, a rolling number, which its geometry never sees).
#[derive(Clone, Debug)]
pub struct Span {
    pub text: String,
    pub font: Font,
    pub color: Hsla,
    pub role: &'static str,
    pub st: St,
    pub underline: bool,
}

/// What a text box's runs are, by its paragraph's style index.
#[derive(Clone, Debug, Default)]
pub struct Meta {
    pub roles: Vec<&'static str>,
    pub sts: Vec<St>,
    /// The bytes a shimmer fills: their elements' colour is transparent.
    pub shimmers: Vec<Range<usize>>,
}

/// When something painted shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Vis {
    Always,
    /// Under the pointer, or held open (`:hover`, `[aria-expanded=true]`): the hit's index.
    Hover(usize),
    /// While the row is under the pointer (`.work-turn:hover .turn-actions`), or a button of
    /// its actions has the keyboard (`:focus-within`).
    RowHover,
    /// Unless the hit is under the pointer or has the keyboard: what its hover replaces (an
    /// action's grey icon, which a hover inks).
    NotHover(usize),
    /// While a hit from the first to the second (both included) is under the pointer or has
    /// the keyboard: a card's «⋯», shown over the card and over itself (cards.rs).
    Within(usize, usize),
    /// As `Within`, rising `RISE` px into place as it shows (a closed card's actions, cards.rs:
    /// v6's `.rise`, `translateY(calc(100% + 10px))` to none).
    Rise(usize, usize),
    /// As `Hover`, coming from (dx, dy) px into place as it shows (a card's words on hover,
    /// cards.rs: v7's `.go-hint` `translate(5px, -50%)`, `.ext-hint` `translate(-50%, 5px)`).
    Nudge(usize, i8, i8),
}

/// How far what shows with `Vis::Rise` comes up from.
pub const RISE: f32 = 40.;

/// Text filled with a moving gradient (`background-clip: text`): the element's box along x,
/// the bytes it covers in its text box, and its colours.
#[derive(Clone, Debug, PartialEq)]
pub struct Shimmer {
    pub range: Range<usize>,
    pub x: f32,
    pub w: f32,
    pub base: Hsla,
    pub shine: Hsla,
    /// Half the band's width, in the gradient's share (0.15 of its 200 %).
    pub band: f32,
}

#[derive(Clone, Debug)]
pub enum Paint {
    /// A text box: its index, the stretches filled by a gradient, and where an ellipsis
    /// cuts it (`text-overflow: ellipsis`: the byte, the x, the ellipsis's glyphs); `hover`:
    /// how it reads while a hit is under the pointer (a card's head).
    Text { index: usize, shimmers: Vec<Shimmer>, cut: Option<Cut>, hover: Option<TextHover> },
    Surface { rect: Rect, surface: Box<Surface>, corners: Corners },
    Quad { rect: Rect, fill: Hsla, radius: f32, border: [f32; 4], border_color: Hsla },
    /// A vertical gradient, top to bottom, at stops in 0..1.
    Gradient { rect: Rect, stops: Vec<(Hsla, f32)>, radius: [f32; 4] },
    /// A kit icon, a mask in one colour.
    Icon { rect: Rect, path: SharedString, color: Hsla },
    /// An agent's mark, drawn in its colours.
    /// `tones`: its account's shades, with the switch on (tint.rs).
    Mark { rect: Rect, id: String, provider: String, live: bool, tones: Option<std::sync::Arc<super::tint::Tones>> },
    /// An SVG a component writes inline (QuestionSummary's), in one colour: `{color}` in
    /// its text is replaced by it.
    Svg { rect: Rect, markup: &'static str, color: Hsla },
    /// The Orchestra mark (`orchestra_mark`), beating while `working`: it asks its window for
    /// the frames of a beat itself, and for none at rest.
    Orchestra { rect: Rect, key: String, color: Hsla, working: bool },
    /// A to-do step at work: a ring with its top arc lit, turning once in 760 ms.
    Spinner { rect: Rect, ring: Hsla, top: Hsla, moving: bool },
    /// The rule under a run's header, with the light that runs along it as it appears.
    Rule { rect: Rect, base: Hsla, shine: Hsla, intro: bool },
    /// Markdown's own decorations (the prototype's).
    Deco(Deco),
    /// A disclosure's triangle (`summary::marker`, `disclosure-closed`/`-open`).
    Triangle { rect: Rect, open: bool, color: Hsla },
    /// A picture a record returned, in its frame's inside (already cut to cover it).
    Image { rect: Rect, image: Arc<gpui::RenderImage>, radius: f32 },
    /// The tile of background work (`ProcessMark`): a prompt, an eye, a plug, three nodes;
    /// its cursor blinking and its plug pulsing while it runs.
    Process { rect: Rect, kind: &'static str, live: bool, color: Hsla },
    /// `mask-image` fading a strip's end: the ground's colour over its last pixels, from none
    /// on the left to all on the right (or the other way).
    Fade { rect: Rect, color: Hsla, to_right: bool },
    /// An SVG in its own colours (a component's glyph: the diff card's page), drawn by resvg;
    /// tilted while the pointer or the keyboard is in the box it belongs to.
    Picture { rect: Rect, markup: Arc<str>, tilt: Option<Tilt> },
}

/// Where an ellipsis cuts a text box: the byte, the x, the ellipsis's glyphs.
pub type Cut = (usize, f32, Arc<Paragraph<Glyphs>>);

/// A text box under the pointer over hit `hit` (a card's head, v7's `.head:hover .nm`): all of
/// it takes `ink` as the hover fades in, and from half way it is cut at `cut` (the room the
/// head's words on hover leave it: «Apri la chat ↗» never over its end; None: whole).
#[derive(Clone, Debug)]
pub struct TextHover {
    pub hit: usize,
    pub ink: Hsla,
    pub cut: Option<Cut>,
}

/// A `transform` a box takes while what holds it is pointed at or holds the keyboard
/// (`.diff-card:hover .diff-card__icon { transform: rotate(-3deg) translateY(1px) }`), over
/// 180 ms of `cubic-bezier(0.22, 1, 0.36, 1)`: the hits of the holder, the turn in degrees,
/// the drop, the origin (fractions of the box).
#[derive(Clone, Debug, PartialEq)]
pub struct Tilt {
    pub hits: std::ops::Range<usize>,
    pub deg: f32,
    pub dy: f32,
    pub origin: (f32, f32),
}

impl Tilt {
    /// The box `r` turned `p` of the way: the bounds the page reports (`getBoundingClientRect`).
    pub fn bounds(&self, r: Rect, p: f32) -> Rect {
        let a = (self.deg * p).to_radians();
        let (sin, cos) = a.sin_cos();
        let (ox, oy) = (r.x + self.origin.0 * r.w, r.y + self.origin.1 * r.h);
        let corners = [(r.x, r.y), (r.x + r.w, r.y), (r.x, r.y + r.h), (r.x + r.w, r.y + r.h)].map(|(x, y)| {
            let (dx, dy) = (x - ox, y - oy + self.dy * p);
            (ox + dx * cos - dy * sin, oy + dx * sin + dy * cos)
        });
        let (x0, x1) = corners.iter().fold((f32::INFINITY, f32::NEG_INFINITY), |(a, b), c| (a.min(c.0), b.max(c.0)));
        let (y0, y1) = corners.iter().fold((f32::INFINITY, f32::NEG_INFINITY), |(a, b), c| (a.min(c.1), b.max(c.1)));
        Rect { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
    }
}

#[derive(Clone, Debug)]
pub struct Op {
    pub paint: Paint,
    pub alpha: f32,
    pub clip: Option<Rect>,
    pub vis: Vis,
    /// Moved down while it rises in (`flow-footer-enter`).
    pub dy: f32,
}

/// What a press does, for the row (`rows::press`) or for whoever holds the timeline.
#[derive(Clone, Debug, PartialEq)]
pub enum HitKind {
    /// A disclosure: its key, its aliases, and how it is drawn now.
    Toggle { key: String, aliases: Vec<String>, open: bool },
    /// A delegation or an agents' line: the agent in the Subagenti panel.
    Agent(String),
    /// A chat this chat's agent started, named by a message from it («Messaggio da»): that
    /// chat (docs/orchestra.md).
    Chat(String),
    /// Copy the answer: the records whose text is copied (the caller copies; nothing here
    /// touches the clipboard).
    CopyAnswer(Vec<String>),
    /// Fork the turn: its run.
    Fork(String),
    /// The turn's pin: the run made a chapter, or taken out (timeline/chapters.rs).
    Chapter(String),
    CopyPlan(String),
    /// The plan card's own state.
    PlanExpand(String),
    /// A record's part in the details (`activity-part-heading`), or a `<details>`.
    Local(String),
    /// A scroller inside the row (a group's items, an output): its key.
    Scroll(String),
    /// The Subagenti panel on its list of what is at work (the wait's words, "+N").
    Agents,
    /// A picture a record returned, in the image viewer: its attachment.
    Picture(String),
    /// A line's thumbnail (the native list's, marked), in the image viewer among the pictures
    /// of these records (a group's, or the record's own): its attachment.
    Thumb { id: String, items: Vec<String> },
    /// An address a record went to (a details' fact), routed as a link.
    Url(String),
    /// A part's history: read from `offset` (`history.show`), or back to its latest (None).
    History { conversation: String, item: String, part: String, offset: Option<usize> },
    /// A box the pointer is in, that does nothing pressed: the diff card, its run's, for the
    /// preview its hover shows (an island, timeline/islands.rs).
    Region(String),
    /// The Revisione tab on this run's files, at a file when there is one (the diff card's
    /// band, «Controllo», a file's row).
    Review { run: String, path: Option<String> },
    /// A page of a list kept by the row (the diff card's files): its key, its first entry.
    Page { key: String, offset: usize },
    /// A message between chats as a card (cards.rs): its sheet, whose press extends or reduces it
    /// (`card:<item>`, the chat's disclosure), unless it ends a text selection (v7: «Testo →
    /// estendi»). `label`: what a reader hears for it («Estendi il messaggio»); its title is said
    /// after it (the words inside it).
    Card { item: String, open: bool, tip: Option<String>, label: Option<String> },
    /// A card's menu (Vai alla chat or Vai a …, Estendi or Riduci, Copia il messaggio), anchored to
    /// the card (`rect`: its box): opened by a right click at the pointer, by ⌃Return or ⇧F10 on the
    /// card's head or sheet, by VoiceOver's «show menu», and by a press on the head of a card sent
    /// to several chats here. The pointer never finds it (`hit_at`): it covers the card's targets.
    CardMenu { item: String, open: bool },
    /// «Il resto è nella chat» under a cut card: its peer, beside this chat (with ⌘ in front), as
    /// the menu's «Vai alla chat» opens it.
    CardGo { item: String, peer: String },
    /// A card's head (v7: «Header → vai alla chat»): `peers`, the chats it names that this timeline
    /// has. One: a press opens it, as `CardGo`. Several: a press opens the card's menu at the head,
    /// a row for each. None: no target, only the place of `tip` (what a sent card's chat is doing,
    /// shown beside the head). `label`: what a reader hears («Apri la chat …», or the choice), `help`
    /// said after it (who, the state, the time).
    CardHead { item: String, peers: Vec<String>, open: bool, label: String, help: String, tip: Option<String> },
    /// One of a card's menu's acts, for VoiceOver (the head's and the sheet's custom actions):
    /// `go`, open that chat; none, copy the message. No room of its own.
    CardAction { item: String, label: String, go: Option<String> },
    /// The plan's card above the live row: does nothing pressed; the pointer over it shows its
    /// arrow (`Vis::Within`).
    PlanZone,
    /// The plan's arrow: the plan docked in the chat's Riepilogo, which opens if it was closed
    /// (planPlacement.ts `movePlan`).
    PlanDock,
    /// Voce & Chiamate 3.5: a call's row or its open card's head (or ×): opens it in place, or
    /// closes it. `open`: drawn open now; `asked`: its transcript was asked for already.
    Call { call: String, open: bool, asked: bool },
}

#[derive(Clone, Debug)]
pub struct Hit {
    pub rect: Rect,
    pub kind: HitKind,
    /// A hand over it (`cursor: pointer`), else the default arrow.
    pub hand: bool,
    pub clip: Option<Rect>,
    /// Reached by Tab (a button of the page's), and how it shows it has the keyboard.
    pub focus: Option<Focus>,
}

/// What `:focus-visible` draws.
#[derive(Clone, Debug, PartialEq)]
pub enum Ring {
    /// `outline: <width> solid <color>; outline-offset: <offset>`, round with the box's corners.
    Outline { width: f32, offset: f32, color: Hsla, radius: f32 },
    /// `outline: auto`: Chromium's own ring, 1px inside the box, rounded.
    Auto { color: Hsla },
    /// Nothing of its own: what its hover shows (a turn's action's ground), with an outline
    /// where a rule gives it one (the light theme's `button:focus-visible`).
    Hover(Option<(f32, f32, Hsla, f32)>),
}

/// A focusable button: its element's class (the selector a page's focus names), its ring,
/// where its block goes among the row's (the button becomes a block when it paints a ring),
/// and that block's style.
#[derive(Clone, Debug, PartialEq)]
pub struct Focus {
    pub class: &'static str,
    pub ring: Ring,
    pub block_at: usize,
    pub st: St,
}

impl Focus {
    /// Whether the keyboard shows what the pointer shows (a `:focus-visible` rule beside the
    /// `:hover` one): a line's chevron, a turn's action's ground and ink.
    pub fn reveals(&self) -> bool {
        matches!(self.class, "work-item-toggle" | "cadrega-timeline-activity-group__title" | "turn-action" | "diff-card__review")
    }
}

/// A block of the page, in its words, for the geometry.
#[derive(Clone, Debug)]
pub struct Block {
    pub role: String,
    pub rect: Rect,
    pub parent: Option<usize>,
    pub text: Option<usize>,
    pub st: St,
    pub visible: bool,
    /// A Markdown block the prototype laid out: its look, as the prototype's geometry reads it.
    pub proto: Option<BoxLook>,
    pub marker: Option<usize>,
    /// The bounds the page reports when a transform moves the box (the run glyph).
    pub shown: Option<Rect>,
    /// What shows it, for what a focus reveals as a hover does.
    pub vis: Vis,
    /// Its ink while hit `.0` is hovered or focused (an action's icon).
    pub hover_ink: Option<(usize, Hsla)>,
}

/// A row laid out.
#[derive(Clone, Debug, Default)]
pub struct Out {
    pub width: f32,
    pub height: f32,
    pub texts: Vec<TextBox<Glyphs>>,
    pub metas: Vec<Meta>,
    pub ops: Vec<Op>,
    pub blocks: Vec<Block>,
    pub hits: Vec<Hit>,
    /// Whether anything moves: the caller asks for frames while it does.
    pub animating: bool,
    /// It changes on its own clock as it is laid out, slowly enough not to need the display's
    /// every frame: a glyph that steps, a number rolling, a time that ticks. Laid out again and drawn
    /// this many ms later (the least any part asked), not at the display's rate: while a chat
    /// works only this moves, and the whole window drew 120 times a second for it
    /// (docs/shell.md, «Quanto costa»).
    pub ambient: Option<f64>,
    /// What moves on its own clock only as it is painted (a shimmer, a spinner, a live mark:
    /// from the row's clock, paint.rs `Moment::t` and `marks_t`): drawn again this many ms later
    /// (the least asked wins), never laid out again for it (`paint_every`). The list wakes the
    /// window at the sooner of this and `ambient` (native.rs `beat_of`); only `ambient`, a
    /// clock or a change lays the row out again.
    pub paint_beat: Option<f64>,
    /// Independently moving agent/process marks of a started chat are painted in this piece.
    pub child_marks_live: bool,
    /// Text index and next change (epoch ms) of a visible elapsed label during a permission wait.
    pub clocks: Vec<(usize, f64)>,
    /// A short run will gain a header at six seconds, once.
    pub header_at: Option<f64>,
    /// The cards a band draws (cards.rs), where each one's box is in the row: (record, top,
    /// height, extended). The reading position holds the card in view by them.
    pub anchors: Vec<(String, f32, f32, bool)>,
    /// It draws what the executions say (an agents' line, the wait's): laid out again when
    /// they change, which nothing else of the row tells.
    pub reads_executions: bool,
    /// Pictures the row draws and `Data.extra.pictures` has not: (attachment, its type), for
    /// the caller to read and decode, then lay the row out again.
    pub wanted: Vec<(String, String)>,
    /// Thumbnails the row's lines draw and `Data.extra.thumbs` has not: (attachment, its type),
    /// for the caller to read, cut and shrink off the frame, then lay the row out again.
    pub thumbs: Vec<(String, String)>,
    // While building.
    pub clip: Option<Rect>,
    pub alpha: f32,
    pub parent: Option<usize>,
    pub vis: Vis,
}

impl Default for Vis {
    fn default() -> Self {
        Vis::Always
    }
}

pub fn intersect(a: Option<Rect>, b: Rect) -> Rect {
    match a {
        None => b,
        Some(a) => {
            let x0 = a.x.max(b.x);
            let y0 = a.y.max(b.y);
            let x1 = (a.x + a.w).min(b.x + b.w);
            let y1 = (a.y + a.h).min(b.y + b.h);
            Rect { x: x0, y: y0, w: (x1 - x0).max(0.), h: (y1 - y0).max(0.) }
        }
    }
}

/// The beat of what moves on its own clock (a glyph, a number rolling, a shimmer, a spinner):
/// thirty frames a second, smooth to the eye at those sizes.
pub const AMBIENT_MS: f64 = 1000. / 30.;

/// First instant at which a floored elapsed label displays a different value.
pub fn next_label_change(since: f64, now: f64, unit: f64) -> f64 {
    since + (((now - since).max(0.) / unit).floor() + 1.) * unit
}
/// A live mark's beat: its breathing is twenty steps over 1.6 s (a process's pulse fourteen over
/// 1.1 s, its cursor two): laid out again and drawn that often, and no more.
pub const MARK_MS: f64 = 80.;

impl Out {
    pub fn new(width: f32) -> Out {
        Out { width, alpha: 1., ..Default::default() }
    }

    /// Laid out again and drawn in `ms` (the least asked wins): see `ambient`. For what changes
    /// as it is laid out (a number rolling, the run's glyph, a time's digits); what only moves as
    /// it is painted asks `paint_every`.
    pub fn ambient_every(&mut self, ms: f64) {
        self.ambient = Some(self.ambient.map_or(ms, |a| a.min(ms)));
    }

    /// Drawn again in `ms` (the least asked wins), not laid out again: see `paint_beat`. A live
    /// mark breathing at `MARK_MS`, a shimmer or a spinner at `AMBIENT_MS`, at the same beat as
    /// when they laid their row out again at each one.
    pub fn paint_every(&mut self, ms: f64) {
        self.paint_beat = Some(self.paint_beat.map_or(ms, |p| p.min(ms)));
    }

    /// Laid out again when the time `since` shows in `unit`s next changes (an elapsed time that
    /// ticks each second): a row whose beat is only painted keeps its digits going.
    pub fn relay_label(&mut self, since: f64, now: f64, unit: f64) {
        if since.is_finite() {
            self.ambient_every((next_label_change(since, now, unit) - now).max(1.));
        }
    }

    /// The last reported plan step keeps its mark when its owning turn settles: it turns as it
    /// is painted (paint.rs), its row not laid out again for it.
    pub fn plan_spinner(&mut self, rect: Rect, ring: Hsla, top: Hsla, moving: bool) {
        self.op(Paint::Spinner { rect, ring, top, moving });
        if moving { self.paint_every(AMBIENT_MS); }
    }

    pub fn op(&mut self, paint: Paint) {
        self.ops.push(Op { paint, alpha: self.alpha, clip: self.clip, vis: self.vis, dy: 0. });
    }

    pub fn block(&mut self, role: &str, rect: Rect, st: St) -> usize {
        self.blocks.push(Block { role: role.to_string(), rect, parent: self.parent, text: None, st, visible: self.vis == Vis::Always && self.alpha > 0., proto: None, marker: None, shown: None, vis: self.vis, hover_ink: None });
        self.blocks.len() - 1
    }

    /// A block that holds a text box.
    pub fn text_block(&mut self, role: &str, rect: Rect, st: St, text: usize) -> usize {
        let b = self.block(role, rect, st);
        self.blocks[b].text = Some(text);
        b
    }

    pub fn icon(&mut self, rect: Rect, name: &str, color: Hsla, st: St) -> usize {
        self.op(Paint::Icon { rect, path: SharedString::from(format!("icons/{name}.svg")), color });
        self.block("icon", rect, st.color(color))
    }

    pub fn hit(&mut self, rect: Rect, kind: HitKind, hand: bool) -> usize {
        self.hits.push(Hit { rect, kind, hand, clip: self.clip, focus: None });
        self.hits.len() - 1
    }

    /// Makes hit `h` reachable by Tab.
    pub fn focusable(&mut self, h: usize, class: &'static str, ring: Ring, block_at: usize, st: St) {
        self.hits[h].focus = Some(Focus { class, ring, block_at, st });
    }

    /// The row as the page's probe sees it while hit `h` has the keyboard: the button a block
    /// of its own (it paints its ring), what its focus reveals seen, an action's icon inked.
    pub fn focused(&self, h: usize) -> Out {
        let mut out = self.clone();
        let Some(focus) = self.hits.get(h).and_then(|x| x.focus.clone()) else { return out };
        let within = focus.class == "turn-action";
        let reveals = focus.reveals();
        for b in &mut out.blocks {
            if (reveals && b.vis == Vis::Hover(h)) || (within && b.vis == Vis::RowHover) {
                b.visible = true;
            }
            if let Some((hit, ink)) = b.hover_ink
                && hit == h
                && reveals
            {
                b.st = b.st.clone().color(ink);
            }
        }
        // What a tilt turns while the keyboard is in its holder (`:focus-within`) reports its
        // turned box.
        let tilts: Vec<(Rect, Tilt)> = self.ops.iter().filter_map(|op| match &op.paint {
            Paint::Picture { rect, tilt: Some(t), .. } if t.hits.contains(&h) => Some((*rect, t.clone())),
            _ => None,
        }).collect();
        for (r, t) in tilts {
            for b in out.blocks.iter_mut().filter(|b| b.rect == r && b.role.starts_with("icon")) {
                b.shown = Some(t.bounds(r, 1.));
            }
        }
        // A button that is a block already (it paints a ground) takes the focus's style.
        let own = out.blocks.get(focus.block_at).is_some_and(|b| b.role == focus.class && b.rect == self.hits[h].rect);
        if own {
            out.blocks[focus.block_at].st = focus.st.clone();
        } else if focus.class != "summary" {
            let at = focus.block_at.min(out.blocks.len());
            for b in &mut out.blocks {
                if let Some(p) = &mut b.parent
                    && *p >= at
                {
                    *p += 1;
                }
            }
            let parent = out.blocks.get(at).and_then(|b| b.parent);
            out.blocks.insert(at, Block { role: focus.class.to_string(), rect: self.hits[h].rect, parent, text: None, st: focus.st.clone(), visible: true, proto: None, marker: None, shown: None, vis: Vis::Always, hover_ink: None });
        }
        out
    }

    /// The hits Tab goes through, in the page's order.
    pub fn focus_order(&self) -> Vec<usize> {
        let mut order: Vec<(usize, usize)> = self.hits.iter().enumerate().filter_map(|(i, h)| h.focus.as_ref().map(|f| (f.block_at, i))).collect();
        order.sort();
        order.into_iter().map(|(_, i)| i).collect()
    }

    /// Adds a text box at (x, y) and paints it.
    pub fn text(&mut self, laid: Laid1, x: f32, y: f32, shimmers: Vec<Shimmer>) -> usize {
        let index = self.texts.len();
        let mut shimmers = shimmers;
        for s in &mut shimmers {
            s.x += x;
        }
        let cut = laid.cut.map(|(at, cx, p)| (at, cx, Arc::new(p)));
        self.texts.push(TextBox { x, y, width: laid.width, para: laid.para, role: laid.role, tag: "span", path: String::new(), clip: None });
        let mut meta = laid.meta;
        meta.shimmers = shimmers.iter().map(|s| s.range.clone()).collect();
        self.metas.push(meta);
        self.op(Paint::Text { index, shimmers, cut, hover: None });
        index
    }

    /// Everything added since `from` (texts, ops, blocks, hits) moved by (dx, dy).
    pub fn shift(&mut self, mark: &Mark0, dx: f32, dy: f32) {
        for t in &mut self.texts[mark.texts..] {
            t.x += dx;
            t.y += dy;
            if let Some(c) = &mut t.clip {
                c.x += dx;
                c.y += dy;
            }
        }
        for op in &mut self.ops[mark.ops..] {
            if let Some(c) = &mut op.clip {
                c.x += dx;
                c.y += dy;
            }
            match &mut op.paint {
                Paint::Text { shimmers, .. } => shimmers.iter_mut().for_each(|s| s.x += dx),
                Paint::Surface { rect, .. }
                | Paint::Quad { rect, .. }
                | Paint::Gradient { rect, .. }
                | Paint::Icon { rect, .. }
                | Paint::Mark { rect, .. }
                | Paint::Svg { rect, .. }
                | Paint::Orchestra { rect, .. }
                | Paint::Spinner { rect, .. }
                | Paint::Rule { rect, .. }
                | Paint::Triangle { rect, .. }
                | Paint::Picture { rect, .. }
                | Paint::Process { rect, .. }
                | Paint::Image { rect, .. }
                | Paint::Fade { rect, .. } => {
                    rect.x += dx;
                    rect.y += dy;
                }
                Paint::Deco(d) => {
                    let r = match d {
                        Deco::Fill { rect, .. } | Deco::Rule { rect, .. } | Deco::Check { rect, .. } | Deco::Surface { rect, .. } => rect,
                    };
                    r.x += dx;
                    r.y += dy;
                }
            }
        }
        for b in &mut self.blocks[mark.blocks..] {
            b.rect.x += dx;
            b.rect.y += dy;
            if let Some(s) = &mut b.shown {
                s.x += dx;
                s.y += dy;
            }
        }
        for h in &mut self.hits[mark.hits..] {
            h.rect.x += dx;
            h.rect.y += dy;
            if let Some(c) = &mut h.clip {
                c.x += dx;
                c.y += dy;
            }
        }
    }

    pub fn mark(&self) -> Mark0 {
        Mark0 { texts: self.texts.len(), ops: self.ops.len(), blocks: self.blocks.len(), hits: self.hits.len() }
    }

    /// What was added since `mark` clipped to `rect` (an `overflow: hidden` box).
    pub fn clip_since(&mut self, mark: &Mark0, rect: Rect) {
        for op in &mut self.ops[mark.ops..] {
            op.clip = Some(intersect(op.clip, rect));
        }
        for t in &mut self.texts[mark.texts..] {
            t.clip = Some(intersect(t.clip, rect));
        }
        for h in &mut self.hits[mark.hits..] {
            h.clip = Some(intersect(h.clip, rect));
        }
    }

    /// What was added since `mark` takes no press, no pointer and no focus (a card not shown yet):
    /// its hits keep their place, with no room.
    pub fn inert_since(&mut self, mark: &Mark0) {
        for h in &mut self.hits[mark.hits..] {
            h.rect.w = 0.;
            h.rect.h = 0.;
            h.hand = false;
            h.focus = None;
        }
    }

    /// What was added since `mark` faded by `alpha` and seen only with `vis`.
    pub fn fade_since(&mut self, mark: &Mark0, alpha: f32) {
        for op in &mut self.ops[mark.ops..] {
            op.alpha *= alpha;
        }
        if alpha <= 0. {
            for b in &mut self.blocks[mark.blocks..] {
                b.visible = false;
            }
        }
    }

    pub fn vis_since(&mut self, mark: &Mark0, vis: Vis, shown: bool) {
        for op in &mut self.ops[mark.ops..] {
            if op.vis == Vis::Always {
                op.vis = vis;
            }
        }
        for b in &mut self.blocks[mark.blocks..] {
            if b.vis == Vis::Always {
                b.vis = vis;
            }
            if !shown {
                b.visible = false;
            }
        }
    }

    pub fn rise_since(&mut self, mark: &Mark0, dy: f32, alpha: f32) {
        for op in &mut self.ops[mark.ops..] {
            op.dy += dy;
            op.alpha *= alpha;
        }
    }
}

/// Where the output stood before a piece was built.
#[derive(Clone, Copy, Debug)]
pub struct Mark0 {
    pub texts: usize,
    pub ops: usize,
    pub blocks: usize,
    pub hits: usize,
}

/// One text box laid out, not placed yet.
pub struct Laid1 {
    pub para: Paragraph<Glyphs>,
    pub meta: Meta,
    pub role: Role,
    pub width: f32,
    pub cut: Option<(usize, f32, Paragraph<Glyphs>)>,
}

impl Laid1 {
    pub fn height(&self) -> f32 {
        self.para.height
    }
    /// Its widest line: what it takes in a box that shrinks to fit (`max-content`).
    pub fn max_width(&self) -> f32 {
        self.para.max_width
    }
    pub fn lines(&self) -> usize {
        self.para.lines.len()
    }
    pub fn baseline(&self) -> f32 {
        self.para.lines.first().map_or(0., |l| l.top + l.baseline)
    }
}

/// How a text box's lines go.
#[derive(Clone, Copy, Debug)]
pub struct Flow {
    pub line: f32,
    pub wrap: Wrap,
    /// The block's own font (its strut).
    pub strut: Font,
    /// `text-overflow: ellipsis` on one line.
    pub ellipsis: bool,
    pub align: TextAlign,
}

impl Flow {
    pub fn one_line(line: f32, strut: Font) -> Flow {
        Flow { line, wrap: Wrap::Pre, strut, ellipsis: false, align: TextAlign::Left }
    }
    pub fn wrapping(line: f32, strut: Font, wrap: Wrap) -> Flow {
        Flow { line, wrap, strut, ellipsis: false, align: TextAlign::Left }
    }
    pub fn ellipsis(mut self) -> Flow {
        self.ellipsis = true;
        self
    }
}

/// Whether a span's white space collapses (`normal`, `nowrap`: not one of the `pre` kinds).
fn collapses(st: &St) -> bool {
    !matches!(st.white_space, "pre" | "pre-wrap" | "pre-line" | "break-spaces")
}

/// One line's spans as CSS gives them to it under `white-space: nowrap` (or `normal`): each
/// run of spaces, tabs and line breaks one space, across the spans' edges too, none at the
/// line's start or end; a `pre` span's own kept as they are. A command of many lines in a
/// record's line is then one line, cut with one "…" at the width (`.work-item-title`).
fn collapse_line(spans: &[Span]) -> Vec<String> {
    let mut out: Vec<String> = Vec::with_capacity(spans.len());
    // A collapsible space before here (or the line's start): the next is dropped.
    let mut after_space = true;
    let mut last_space: Option<usize> = None;
    for s in spans {
        if !collapses(&s.st) {
            out.push(s.text.clone());
            if !s.text.is_empty() {
                after_space = false;
                last_space = None;
            }
            continue;
        }
        let mut text = String::with_capacity(s.text.len());
        for c in s.text.chars() {
            if matches!(c, ' ' | '\t' | '\n' | '\r' | '\u{c}') {
                if !after_space {
                    text.push(' ');
                    after_space = true;
                    last_space = Some(out.len());
                }
            } else {
                text.push(c);
                after_space = false;
                last_space = None;
            }
        }
        out.push(text);
    }
    // The space a line ends with is not drawn.
    if let Some(i) = last_space {
        out[i].pop();
    }
    out
}

/// Lays text out: runs of their own fonts and colours in one block's lines.
pub fn lay_text(shaper: &mut GpuiShaper, spans: &[Span], flow: Flow, width: Option<f32>, role: Role) -> Laid1 {
    let mut inline = crate::timeline::markdown::Inline::default();
    let mut styles = Vec::with_capacity(spans.len());
    let mut map = Vec::with_capacity(spans.len());
    let mut meta = Meta::default();
    // One line (`Flow::one_line`): white space as CSS collapses it, never a second line.
    let one_line = flow.wrap == Wrap::Pre && spans.iter().any(|s| collapses(&s.st) && s.text.contains(|c: char| matches!(c, '\t' | '\n' | '\r' | '\u{c}') || c == ' '));
    let texts: Vec<String> = if one_line { collapse_line(spans) } else { spans.iter().map(|s| s.text.clone()).collect() };
    for (i, s) in spans.iter().enumerate() {
        let text = &texts[i];
        if text.is_empty() {
            continue;
        }
        inline.text.push_str(text);
        inline.runs.push(crate::timeline::markdown::Run { len: text.len(), mark: Mark::default() });
        styles.push(Style {
            mono: s.font.fam.mono(),
            weight: s.font.weight,
            italic: s.font.italic,
            size: s.font.size,
            line_height: flow.line,
            color: s.color,
            underline: s.underline,
            strike: false,
            boxed: None,
            mark: Mark::default(),
            face: s.font.face(),
        });
        map.push(styles.len() - 1);
        meta.roles.push(s.role);
        meta.sts.push(s.st.clone());
        let _ = i;
    }
    let strut_spec = flow.strut.spec();
    let block = BlockText { strut: strut_spec, size: flow.strut.size, line_height: flow.line, tracking: TRACKING, wrap: flow.wrap, align: flow.align, scale: shaper.scale() };
    let items = itemize(shaper, &inline, &styles, &map, &block);
    let strut = shaper.strut(strut_spec, flow.strut.size);
    let unbounded = flow.ellipsis || matches!(flow.wrap, Wrap::Pre);
    let para = lay_out(&inline.text, styles, items, &block, if unbounded { None } else { width }, strut);
    let mut cut = None;
    let mut box_width = width.unwrap_or(para.max_width);
    if flow.ellipsis {
        let avail = width.unwrap_or(f32::INFINITY);
        box_width = para.max_width.min(avail);
        if para.max_width > avail + 0.01 {
            // The ellipsis in the block's own font and colour, after the last cluster that
            // leaves it room (Chromium keeps whole clusters).
            let first = spans.first();
            let font = first.map_or(flow.strut, |_| flow.strut);
            let color = first.map_or(gpui::white(), |s| s.color);
            let dots = lay_text(shaper, &[Span { text: "…".into(), font, color, role: "", st: St::new(font, Some(flow.line), color), underline: false }], Flow::one_line(flow.line, flow.strut), None, Role::Marker);
            let room = avail - dots.para.max_width;
            let mut at = 0;
            let mut x = 0.;
            if let Some(line) = para.lines.first() {
                for frag in &line.frags {
                    let item = &para.items[frag.item];
                    let Some(shaped) = &item.shaped else { continue };
                    for c in &shaped.carets {
                        let byte = item.range.start + c.at;
                        let cx = frag.x + c.x;
                        if cx > room {
                            break;
                        }
                        at = byte;
                        x = cx;
                    }
                    let end = frag.x + item.width();
                    if end <= room {
                        at = item.range.end;
                        x = end;
                    }
                }
            }
            cut = Some((at, x, dots.para));
        }
    }
    Laid1 { para, meta, role, width: box_width, cut }
}

/// A span in a block's style, its role and colour.
pub fn span(text: impl Into<String>, font: Font, color: Hsla, role: &'static str, st: &St) -> Span {
    Span { text: text.into(), font, color, role, st: st.clone().font(font).color(color), underline: false }
}

pub fn shaper_scale(s: &GpuiShaper) -> f32 {
    s.scale()
}

pub const fn rect(x: f32, y: f32, w: f32, h: f32) -> Rect {
    Rect { x, y, w, h }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spans(parts: &[(&str, &'static str)]) -> Vec<Span> {
        let font = Font::sans(18.);
        parts.iter().map(|(t, ws)| span(*t, font, gpui::white(), "", &St::new(font, Some(28.), gpui::white()).ws(ws))).collect()
    }

    #[test]
    fn a_line_of_many_lines_is_one_line() {
        let s = spans(&[("Ran", "nowrap"), (" ", "nowrap"), ("python3 - <<'EOF'\nimport json\n\n  print(1)\nEOF\n", "nowrap")]);
        assert_eq!(collapse_line(&s), ["Ran", " ", "python3 - <<'EOF' import json print(1) EOF"]);
    }

    /// What only moves as it is painted asks for no layout, at its own beat, whatever else of the
    /// row is laid out on a beat of its own; an elapsed time asks for one at its next second.
    #[test]
    fn what_moves_only_as_it_is_painted_asks_for_no_layout() {
        let mut out = Out::new(100.);
        out.paint_every(MARK_MS);
        out.plan_spinner(rect(0., 0., 14., 14.), gpui::black(), gpui::white(), true);
        out.paint_every(MARK_MS);
        assert_eq!((out.ambient, out.paint_beat), (None, Some(AMBIENT_MS)), "no layout, the soonest paint");
        let mut out = Out::new(100.);
        out.paint_every(AMBIENT_MS);
        out.ambient_every(MARK_MS);
        assert_eq!((out.ambient, out.paint_beat), (Some(MARK_MS), Some(AMBIENT_MS)), "each beat its own");
        let mut out = Out::new(100.);
        out.relay_label(1_000., 4_400., 1_000.);
        assert_eq!(out.ambient, Some(600.), "the digits at their next second");
        out.relay_label(f64::INFINITY, 4_400., 1_000.);
        assert_eq!(out.ambient, Some(600.), "a time never started asks for nothing");
    }

    #[test]
    fn spaces_collapse_across_spans_and_pre_keeps_its_own() {
        let s = spans(&[("  a ", ""), (" b\t", ""), ("  c  ", "pre"), (" d ", "")]);
        assert_eq!(collapse_line(&s), ["a ", "b ", "  c  ", " d"]);
    }
}
