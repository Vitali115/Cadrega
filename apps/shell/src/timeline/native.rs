//! The native timeline in the window (stage 6.3a of docs/shell.md, "The timeline: the native
//! list"), behind `CADREGA_NATIVE_TIMELINE=1`: the chat in front read from the core as the web
//! client reads it (feed.rs), its rows as blocks (blocks.rs) in a list that scrolls and follows
//! as the web one does (list.rs), drawn with the prototype's text and selected and copied as a
//! page is, in each column's timeline area above the composer surface's footer (column.rs).
//!
//! One timeline window (`Feed`) reads the chat in front, with its own connection to the core
//! (its own client id, for `events.scopes`), as the web build's one `Client` does: a chat
//! coming in front is selected, its latest page read (at once when the neighbours' pages were
//! read ahead, as the moveset does). Each chat keeps its blocks, their layout and where it was
//! read (`ChatView`), so a chat comes back where it was left and the switch's crossing paints
//! both from what is laid out; the chats not in front are kept within a budget of bytes.
use cadrega_core_client::capability::ReadElement;
use super::blocks::{self, Action, Drawn, Kind, Spec};
use super::feed::{Feed, call_of};
use super::layout::{Laid, Rect, Role};
use super::links::{LinkTarget, route};
use super::list::{self, Item, List, Page};
use super::select::{self, Pos, Selection, Unit};
use super::shaper::{Glyphs, GpuiShaper};
use super::view::{Placed, paint_decos, paint_text, selection_color};
use super::worklog::paint::Hover;
use super::worklog::{self, Data as LogData, HitKind, Moment, RowState, Settings as LogSettings, WorkLook};
use cadrega_transcript::Execution;
use cadrega_transcript::disclosure::ChatDisclosures;
use cadrega_core_client::{Client, Endpoint, EventStream, StreamEvent, TranscriptView};
use cadrega_transcript::smooth::SmoothDriver;
use gpui::{
    AnyElement, App, Bounds, ClipboardItem, Context, CursorStyle, Entity, EventEmitter, FocusHandle, HitboxBehavior, IntoElement, KeyDownEvent, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, ParentElement,
    Pixels, Point, Styled, Window, canvas, div, point, prelude::*, px, size,
};
use indexmap::IndexMap;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// What `canvas.access` answers a window that reads at its client, as the web transport keeps it: a mark that a capability is made per still.
const AT_CLIENT: &str = "at-client";

/// The key the stills are read with, from the core's answer to `canvas.access`: its asset key, or
/// on a window on another Computer (`atClient`) the mark that each still is read with a capability.
fn asset_key_of(answer: &Value) -> Option<String> {
    if answer.get("atClient").and_then(Value::as_bool) == Some(true) {
        return Some(AT_CLIENT.to_string());
    }
    answer.get("key").and_then(Value::as_str).map(str::to_string)
}

/// The still of a page an agent showed, in the theme drawn (VisualBlock's `<picture>`: light's in
/// the light, else dark's): its path of the core's, with the key, or where the boards are read at
/// the client a capability for that still of that element, as the page signs it (`sign`: the
/// client's `read_capability`; GPT-6.2 Astra's F5).
fn still_path(visual: &Value, light: bool, key: &str, sign: impl Fn(&ReadElement, &str, &[(&str, &str)]) -> Option<String>) -> Option<String> {
    let posters = visual.get("posters")?;
    let pick = |a: &str, b: &str| posters.get(a).and_then(Value::as_str).or_else(|| posters.get(b).and_then(Value::as_str)).map(str::to_string);
    let file = if light { pick("light", "dark") } else { pick("dark", "light") }?;
    let enc = |s: &str| super::links::encode_component(s);
    let at_client = key == AT_CLIENT;
    Some(match (visual.get("kind").and_then(Value::as_str), visual.get("artifactId").and_then(Value::as_str)) {
        (Some("board"), Some(artifact)) => {
            let key = if at_client {
                let board = visual.get("board").and_then(Value::as_str)?;
                sign(&ReadElement::Board { canvas: artifact, board }, "canvas.posters", &[("id", artifact), ("name", &file)])?
            } else {
                key.to_string()
            };
            format!("/canvas/{}/posters/{}?key={}", enc(artifact), enc(&file), enc(&key))
        }
        _ => {
            let key = if at_client {
                let sha256 = visual.get("sha256").and_then(Value::as_str)?;
                sign(&ReadElement::Widget { sha256 }, "widgets.poster", &[("name", &file)])?
            } else {
                key.to_string()
            };
            format!("/widgets/posters/{}?key={}", enc(&file), enc(&key))
        }
    })
}

/// The bytes the chats out of sight may keep laid out, all together.
pub const BUDGET: usize = 48 * 1024 * 1024;
/// At most this many chats keep their blocks.
pub const KEPT: usize = 12;
/// Layout work a frame may do for blocks out of view, in milliseconds.
const IDLE_LAYOUT_MS: f64 = 3.;
/// While the reader's hand moves the view (`List::scrolling`), layout work a frame may do for the
/// blocks near the view and past it, in milliseconds: what the view shows is laid out whatever
/// it costs, the rest within a 120 Hz frame's share.
const SCROLL_LAYOUT_MS: f64 = 1.5;
/// Blocks within this of the view are laid out before it is drawn.
const OVERSCAN: f32 = 600.;
/// Pictures kept decoded: `budget::PICTURES`, within `budget::PICTURE_BYTES`.
/// The lines' thumbnails kept (about 20 KB each), and how many are read and shrunk at once: a
/// chat opening on fifty screenshots decodes two at a time off the frame, never fifty.
const THUMBS: usize = 512;
const THUMBS_AT_ONCE: usize = 2;
/// The narrowest the page narrows a column to beside the activity panel (activityMotion.ts).
const MIN_COLUMN: f32 = 600.;
/// A click on nothing (`Event::EmptyClick`): let go within this many points of the press, and
/// sooner than this (held longer, it is a hold; moved further, a drag).
const EMPTY_SLOP: f32 = 4.;
const EMPTY_HOLD: std::time::Duration = std::time::Duration::from_millis(350);
/// Pages' stills kept decoded: `budget::STILLS`, within `budget::STILL_BYTES`, those of other
/// chats first.
/// After a page of earlier or later records could not be read, none is asked for this long.
use cadrega_transcript::timeline::PAGE_RETRY_MS;

mod ahead;
mod camera;
mod finding;

/// A chat's rows in its column: `w` wide, `narrow` less beside the docked activity panel, a view
/// `h` high (`place`, and the chats laid out ahead at their home column).
fn fit_column(view: &mut ChatView, w: f32, narrow: f32, h: f32) {
    // The page narrows the column only when that leaves it MIN_COLUMN (activityMotion.ts): a
    // narrowing it measured at another width (the panel opening, a frame before it says again)
    // leaving less is not this width's, and laid the rows out a letter wide.
    let full = super::style::row_width(w);
    // (Half a point of slack: a dock beside our Riepilogo lands its rows on the floor exactly,
    // poses.rs `summary_dock`, and a float's last bit must not throw the narrowing away.)
    let narrow = if full - narrow.max(0.) >= MIN_COLUMN - 0.5 { narrow.max(0.) } else { 0. };
    view.row_width = (full - narrow).max(1.);
    view.leaf = w;
    view.narrow = super::style::narrow(w);
    view.list.set_viewport(h);
}

/// The last characters of an id, for the logs.
fn tail(id: &str) -> &str {
    &id[id.len().saturating_sub(6)..]
}

pub fn enabled() -> bool {
    crate::column::enabled()
}

/// CADREGA_LIST_LOG=1: the list of the chat in front, frame by frame (the checks).
pub fn list_log() -> bool {
    static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ON.get_or_init(|| std::env::var_os("CADREGA_LIST_LOG").is_some())
}

pub fn epoch_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs_f64() * 1000.
}

/// What the window asks of the timeline, or tells it.
#[derive(Clone, Debug)]
pub enum Event {
    /// A link to a file of the chat's folder: a File tab, as `files.openLocal`.
    OpenFile { cwd: String, path: String },
    OpenLink { source: String, destination: super::links::Destination },
    /// The timeline took the keyboard: no page has it.
    Focused,
    /// ⌃O on the timeline: the chat moves to its next view (the page does it when it has the keyboard).
    CycleView(String),
    /// An agent's row: the agent in the chat's Subagenti tab (`agents.show`).
    OpenAgent { execution: String, name: String },
    /// An attached chat: it comes in front.
    OpenChatReference(crate::references::Chip),
    /// An attached artifact's tile pressed (Artefatti v3): what it points to opens in `chat`'s
    /// panel, or the window's viewer.
    OpenArtifact { chat: String, artifact: cadrega_core_client::ArtifactRef },
    /// A chat this chat's agent started (docs/orchestra.md), pressed on its row, its mark in the
    /// wait line or its «Messaggio da»: beside the chat in front as a side chat, or in front
    /// itself when ⌘ was held (`front`).
    OpenStarted { chat: String, front: bool },
    /// A click on space plainly nobody's (`empty_at`): the Panoramica opens, as a click on the
    /// desktop shows what is under the windows (the owner's recording 2026-11-08 15.00.33).
    EmptyClick,
    /// The Revisione tab on a turn's changes, at a file (`review.open`, as `openReview`).
    OpenReview { run: String, path: Option<String> },
    /// The Subagenti panel on its list (`agents.show` with no agent, as `showExecution(null)`).
    OpenAgents,
    ReaderPanel { source:String, exposure:u64, op:crate::protocol::RemoteOpen },
    ReaderPanelChanged,
    /// The image viewer on a record's pictures (`overlay.open` kind `image`, as the chat page
    /// opens it from `openImage`): the record's viewable files, the one pressed.
    OpenImages { images: Vec<Value>, index: usize },
    /// Browser evidence, the file under the data folder's `browser/evidence` (as
    /// `browser.openEvidence`: the system's own application).
    OpenEvidence(std::path::PathBuf),
    /// The fork's destinations in the overlay (`overlay.open` kind `fork`): from the end of a
    /// turn (`turn`), or from a person's message (`item`).
    Fork { conversation: String, turn: Option<Value>, item: Option<Value> },
    /// The pointer over an island: its page's, as the workspace's input gives a page its own.
    IslandPointer { id: String, kind: &'static str, position: Point<Pixels>, clicks: usize, held: bool },
    /// A person's message opened in place in its editor: the keyboard goes to its page.
    EditOpened,
    /// The pointer on a chapter's tick of the ruler (chapters.rs), with the tick's place in the
    /// window (x, y, width, height), or off the ruler (`run` None): its card, or none.
    Chapter { chat: String, run: Option<String>, anchor: Option<(f32, f32, f32, f32)> },
    /// A card's «⋯» (worklog/cards.rs): its menu beside it (the «⋯»'s place in the window),
    /// for the card of record `item` in `chat`, extended or not; its peers (whom «Vai alla
    /// chat» offers) and its stored text (what «Copia il messaggio» copies).
    CardMenu { serial: u64, chat: String, item: String, open: bool, peers: Vec<(String, String)>, text: String, anchor: (f32, f32, f32, f32) },
    /// «Il resto è nella chat» under a card: its peer, opened as the menu's «Vai alla chat» opens
    /// it (beside, ⌘ in front), resolved by the timeline's own window.
    CardGo { serial: u64, chat: String, item: String, peer: String, front: bool },
    /// The pointer on or off a sent card whose chat says what it is doing: its tip (the
    /// card's head's place in the window), as a control of the chrome shows its own.
    CardTip { item: String, text: crate::tips::Tip, anchor: (f32, f32, f32, f32), hovered: bool },
    /// The plan's arrow above the live row: the plan docked in this chat's Riepilogo, which the
    /// window opens if it was closed (planPlacement.ts `movePlan`).
    DockPlan(String),
}

/// A block of a chat's list: what the rows made it, and its layout once laid out.
#[derive(Clone, Debug)]
pub struct Block {
    pub spec: Spec,
    pub drawn: Option<Arc<Drawn>>,
}

/// Tooltip key, text and anchor in window coordinates.
type HoverTip = (String, crate::tips::Tip, (f32, f32, f32, f32));

struct LinkHit<'a> {
    href: &'a str,
    info: Option<&'a super::text::ReplyLink>,
    label: &'a str,
    rect: Rect,
    position: (usize, usize, u16),
}

impl LinkHit<'_> {
    fn preview(&self) -> Option<crate::tips::Tip> {
        use crate::tips::Tip;
        let info = self.info?;
        match info.icon {
            Some("file") => Some(Tip::new(self.href.to_owned()).reply("file", cadrega_i18n::t("shell.timeline.file").into())),
            Some("codexPage") => Some(Tip::new(self.label.to_owned()).reply("codexPage", cadrega_i18n::t("shell.timeline.page").into())),
            _ => {
                let url = url::Url::parse(self.href).ok()?;
                if !url.has_host() { return None; }
                let host = &url[url::Position::BeforeHost..url::Position::AfterPort];
                let title = info.source.as_deref().and_then(|s| s.split_once(" · ").map(|(_, title)| title))
                    .or_else(|| info.title.as_deref().filter(|_| info.source.is_none())).unwrap_or(self.label);
                Some(Tip::new(title.to_owned()).reply("globe", host.into()))
            }
        }
    }
}

/// A chat as the native timeline keeps it: its blocks and their layout, where it is read, what
/// is selected, the answers rolling in.
pub struct ChatView {
    pub id: String,
    /// What its timeline serves (reader.rs): everything for this Mac's chat, reading for a
    /// paired Computer's. Its controls are found, hovered, pressed and drawn through it.
    pub serves: super::reader::Serves,
    pub list: List<Block>,
    /// A chapter asked for that is not loaded yet: its run, since when, and whether it lies in
    /// earlier pages (`go_to_chapter`).
    pub jump_to: Option<(String, f64, bool)>,
    /// What the blocks were last made from: the rows' revision, the view, the width, the look.
    made: Option<(u64, TranscriptView, (i32, u64))>,
    pub view: TranscriptView,
    /// The phase held by this run’s decorations while it waits or its core reports silence.
    activity: ActivityClock,
    /// Old label layouts for the frame in which the displayed text ticks. A thumbnail can
    /// keep its old label if painting these boxes proves the rest of the screen is identical.
    before_label: HashMap<usize, Arc<Drawn>>,
    /// Last live pixel fingerprint and the one the thumbnail stands for.
    clock_screen: Option<(u64, u64)>,
    pub row_width: f32,
    /// The column the rows sit in (the page's `.leaf`).
    pub leaf: f32,
    /// The column is narrow (style.rs `narrow`): its rows and its look follow the narrow rules.
    pub narrow: bool,
    pub selection: Selection,
    /// The search open on this chat in this timeline (⌘F, find.rs), if one is: its query, its
    /// hits in the blocks as laid out, the one it stands on. Each timeline's own (the chat in
    /// front's and a side chat's are searched apart).
    pub find: Option<super::find::Find>,
    /// The transcript row under the pointer: its actions show.
    pub hover: Option<usize>,
    smooth: HashMap<String, SmoothDriver>,
    /// Each answer's pieces as last cut.
    chunks: blocks::Chunks,
    /// The answers' text as last made into blocks: (seq, shown bytes).
    seen: HashMap<String, (u64, usize)>,
    following_until: f64,
    /// Copied: the chip shows until then.
    pub copied: HashMap<String, f64>,
    pub touched: f64,
    /// The fade and the button back to the latest: 0 at the end, 1 away from it.
    pub foot: f32,
    foot_at: f64,
    /// Earlier records are loading (the history's edge says so).
    pub loading_older: bool,
    /// Since when (ms): the edge's shimmer runs from there.
    pub older_since: f64,
    /// What each piece of the work log keeps between frames (its React components' state), by
    /// the block's key; pieces whose own state changed (a press, a scroller), to lay out again.
    states: HashMap<String, RowState>,
    dirty: HashSet<String>,
    /// Its blocks' signatures as last read, while what they are read from holds.
    signed: Signed,
    summaries: worklog::rows::Summaries,
    /// The agents, as the work log reads them, from the window's summaries.
    executions: (Vec<Value>, Vec<Execution>),
    /// The block and the work log's hit under the pointer, those before, and since when.
    pub hit: Option<(usize, Option<usize>)>,
    was: Option<(usize, Option<usize>)>,
    hover_since: f64,
    /// The sent card's tip currently announced as hovered (`Event::CardTip`), so scrolling or
    /// rebuilding blocks always dismisses the exact tip that was opened.
    card_tip: Option<HoverTip>,
    /// A reply target under the pointer (block, paragraph, link).
    hot_link: Option<(usize, usize, u16)>,
    /// When the reader last moved the list (`List::stirred`: a stream it follows is not that):
    /// the islands change only once it has been still for a while (islands.rs).
    moved_at: f64,
    /// Answers that arrived while the chat was on screen rise in (`data-fresh`, 180 ms), by
    /// record, from when; the records already seen.
    fresh: HashMap<String, f64>,
    seen_items: HashSet<String>,
}

#[derive(Clone, Copy, Default)]
struct ActivityClock(Option<f64>);
impl ActivityClock {
    fn update(&mut self, resting: bool, now: f64) {
        if resting { self.0.get_or_insert(now); } else { self.0 = None; }
    }
    fn at(self, now: f64) -> f64 { self.0.unwrap_or(now) }
}

impl ChatView {
    /// What a block's layout depends on beside its own content: the rows' width, the narrow
    /// rules, the look. A block laid out for another is laid out again (it keeps its height
    /// meanwhile, so what is in view stays put).
    fn laid_for(&self, look_generation: u64) -> (i32, u64) {
        (((self.row_width * 4.).round() as i32) << 1 | self.narrow as i32, look_generation)
    }

    fn picture_after_label(&mut self, actual: u64, before_label: Option<u64>) -> u64 {
        self.before_label.clear();
        if self.activity.0.is_none() {
            self.clock_screen = None;
            return actual;
        }
        let screen = self.clock_screen.filter(|(last, _)| *last == actual || Some(*last) == before_label)
            .map_or(actual, |(_, screen)| screen);
        self.clock_screen = Some((actual, screen));
        screen
    }

    fn new(id: &str) -> ChatView {
        ChatView {
            id: id.to_owned(),
            serves: Default::default(),
            list: List::default(),
            made: None,
            activity: ActivityClock::default(),
            before_label: HashMap::new(),
            clock_screen: None,
            view: TranscriptView::Reasoning,
            row_width: 0.,
            leaf: 0.,
            narrow: false,
            moved_at: 0.,
            selection: Selection::default(),
            find: None,
            hover: None,
            smooth: HashMap::new(),
            chunks: HashMap::new(),
            seen: HashMap::new(),
            following_until: 0.,
            copied: HashMap::new(),
            jump_to: None,
            touched: 0.,
            foot: 0.,
            foot_at: 0.,
            loading_older: false,
            older_since: 0.,
            states: HashMap::new(),
            dirty: HashSet::new(),
            signed: Signed::default(),
            summaries: Default::default(),
            executions: (Vec::new(), Vec::new()),
            hit: None,
            was: None,
            hover_since: 0.,
            card_tip: None,
            hot_link: None,
            fresh: HashMap::new(),
            seen_items: HashSet::new(),
        }
    }

    pub fn bytes(&self) -> usize {
        self.list.bytes() + self.list.items.iter().filter_map(|b| b.data.drawn.as_ref()).map(|d| d.bytes()).sum::<usize>() + self.states.values().map(|s| s.bytes()).sum::<usize>()
    }

    /// A work log piece's own state, by its block's key (access/: a part opened, a plan
    /// expanded; marked).
    pub fn row_state(&self, key: &str) -> Option<&RowState> {
        self.states.get(key)
    }

    /// The blocks as the selection walks them: each at its place in the content, from the row's left.
    pub fn placed(&self) -> Vec<Placed> {
        static EMPTY: std::sync::OnceLock<Arc<Laid<Glyphs>>> = std::sync::OnceLock::new();
        let empty = EMPTY.get_or_init(|| Arc::new(Laid::default()));
        self.list.items.iter().map(|item| Placed { laid: item.data.drawn.as_ref().map_or_else(|| empty.clone(), |d| d.laid.clone()), user: matches!(item.data.spec.kind, Kind::User { .. }), x: 0., y: item.y }).collect()
    }

    /// What ⌘C copies: each block's part as the page copies it; an answer's pieces joined as
    /// its own blocks are, other blocks apart by an empty line.
    pub fn copied_text(&self) -> String {
        let Some((a, b)) = self.selection.ordered() else { return String::new() };
        let mut out = String::new();
        // The answer the last piece belonged to, and how its last text ends a copy.
        let mut last: Option<(String, &'static str)> = None;
        for r in a.row..=b.row.min(self.list.items.len().saturating_sub(1)) {
            // No block at all: a chat still loading, where ⌘A selects its first row all the same.
            let Some(item) = self.list.items.get(r) else { break };
            let block = &item.data;
            let Some(drawn) = &block.drawn else { continue };
            let texts = &drawn.laid.texts;
            if texts.is_empty() {
                continue;
            }
            // The selection's ends within the text as it is laid out now, on its characters:
            // made on another layout of the block (laid out again since, or the list made
            // again under it), they would cut the text out of range.
            let within = |(t, at): (usize, usize)| (t, texts.get(t).map_or(at, |x| x.para.text.floor_char_boundary(at)));
            let from = if r == a.row { within((a.text, a.at)) } else { (0, 0) };
            let end = texts.len() - 1;
            let to = if r == b.row { within((b.text, b.at)) } else { (end, texts[end].para.text.len()) };
            let part = super::layout::copy_text(texts, from, to);
            if part.is_empty() {
                continue;
            }
            let item = match &block.spec.kind {
                Kind::Prose { item, .. } => Some(item.clone()),
                _ => None,
            };
            if !out.is_empty() {
                match (&last, &item) {
                    (Some((prev, sep)), Some(this)) if prev == this => out.push_str(sep),
                    _ => out.push_str("\n\n"),
                }
            }
            out.push_str(&part);
            // Headers and copy labels are decorations, even when placed last for painting.
            let last_role = texts[..=to.0.min(end)].iter().rev().find(|t| t.role != Role::Marker).map(|t| t.role);
            let sep = if last_role == Some(Role::Paragraph) { "\n\n" } else { "\n" };
            last = item.map(|i| (i, sep));
        }
        out
    }
}

/// A widget's block asked for (`go_to_item`): found once its page is laid out.
#[derive(Clone, Debug)]
struct ItemJump {
    chat: String,
    item: String,
    run: Option<String>,
    since: f64,
    /// Its turn asked for already (`go_to_chapter`).
    chapter: bool,
}

pub struct NativeTimeline {
    /// Which timeline this is, among every one the shell made in its life: what its pictures are
    /// fenced by (pictures.rs `Entry::owner`).
    pub serial: u64,
    pub(crate) panel_exposure: u64,
    references: crate::references::NativeLabels,
    /// What it serves (reader.rs): this Mac's timeline everything; a paired Computer's reader,
    /// reading only. Every chat it keeps is served so.
    pub serves: super::reader::Serves,
    /// A reader's own: each chat's view chosen with ⌃O here, in memory only (never this Mac's
    /// appearance, whose views name this Mac's chats), and its Computer's chats with their runs
    /// as the catalog says them (what a recovery reads instead of `bootstrap`, §19.5).
    reader_views: HashMap<String, TranscriptView>,
    /// The chats whose plan is docked in their open Riepilogo (`Frame::docked`): their live row
    /// draws no plan (rows.rs `Settings::plan_docked`).
    plan_docked: HashSet<String>,
    catalog: Option<Vec<(String, Option<String>)>>,
    item_jump: Option<ItemJump>,
    client: Option<Client>,
    stream: Option<EventStream>,
    /// Counted up at every connection, and when a reader is spent: what a stream or an answer of
    /// an older connection still says is dropped (`pump`, `send`).
    connection: u64,
    /// The conversation the stream is open on.
    opened: Option<String>,
    /// Watches waiting for the stream to open: (request id, conversation).
    watch: Option<(u64, String, Started)>,
    pub feed: Option<Feed>,
    pub chats: IndexMap<String, ChatView>,
    pub front: String,
    shaper: Option<GpuiShaper>,
    /// The work log's look, the timeline's Markdown look inside it (`md`); the same with the
    /// narrow column's rules (style.rs `Look::narrow`).
    pub look: Option<WorkLook>,
    narrow_look: Option<WorkLook>,
    /// The shell's window, in CSS px: what the web's pages answer their media queries for
    /// and measure their in-flow viewport units against (surfaces/media.ts).
    window: (f32, f32),
    /// What the person opened or closed, per chat (the 50 seen last), as WorkLog keeps it.
    pub disclosures: ChatDisclosures,
    /// Every endless motion at its first frame and every transition done (the check's).
    pub frozen: bool,
    /// The pictures of people's messages, by attachment: read from the core, decoded, kept
    /// (at most `PICTURES` of them, the first read let go, but none a block near the view
    /// draws: `pictures_near`, the chat in front's as of its last frame), and their natural
    /// sizes, kept for every picture read (a block is laid out the same once its picture went).
    pictures: IndexMap<String, Option<Arc<gpui::RenderImage>>>,
    picture_sizes: HashMap<String, (f32, f32)>,
    pictures_near: HashSet<String>,
    /// Artefatti v3: a message's artifacts drawn as tiles here (this Mac's chats, its core to
    /// ask), what the core said of each (artifact_thumbs.rs), as of its `revision`, and the tiles
    /// in sight this frame, asked for once the frame is laid out.
    artifact_on: bool,
    artifact_tiles: crate::artifact_thumbs::Tiles,
    artifact_mode: crate::artifact_thumbs::Appearance,
    artifact_rev: u64,
    artifact_pictures: u64,
    artifact_wanted: Vec<cadrega_core_client::ArtifactRef>,
    /// "Copiato", laid out once, for the chip under a turn just copied.
    copied_label: Option<super::text::Paragraph<Glyphs>>,
    /// "Loading earlier activity", laid out once, for the history's edge (`HistoryEdge`).
    loading_label: Option<super::text::Paragraph<Glyphs>>,
    /// Pictures a layout asked for this frame (attachment, type).
    wanted: Vec<(String, String)>,
    /// The lines' thumbnails being asked for and read (those read are in `extra.thumbs`).
    thumbs: Thumbs,
    /// What the work log reads besides the records (worklog::Extra): the turns' diffs (the
    /// window's) and their files (`review.summary`), the pictures records returned, the chats
    /// a Bot's message names (the bootstrap's and the pushes'), the history pages asked for;
    /// the diffs as last copied (their signature), each summary asked at a diff's revision.
    pub extra: worklog::Extra,
    /// The pages of the rows the list does not draw, live by the pool's rule (islands.rs).
    pub islands: super::islands::Islands,
    /// The cursor each island's page asks for (the shell's, from the pages).
    pub island_cursors: HashMap<String, CursorStyle>,
    /// The diff card's hover preview, an island of its own (islands.rs `DiffPreview`).
    pub diff: super::islands::DiffPreview,
    /// A person's message edited in place, with the Composer in an island (islands.rs `Edit`).
    pub edit: Option<super::islands::Edit>,
    /// The key that reads canvas sources and stills (`canvas.access`), and the stills of the
    /// pages shown, by their path (None while read or when it could not be).
    asset_key: Option<String>,
    /// Least recently shown first (`load_stills` moves the front chat's to the end).
    stills: IndexMap<String, Option<Arc<gpui::RenderImage>>>,
    /// The still's path of each page whose still is kept, by record, as last read from its
    /// chat's window (`load_stills`): a chat the window no longer reads (the one a switch is
    /// leaving, as it crosses) or does not read yet (the one coming) draws its pages' stills
    /// by it, where its record is not there to name it.
    still_paths: HashMap<String, String>,
    diffs_seen: u64,
    /// What it asked of its connection besides its window's pages (`Marks`).
    marks: Marks,
    look_key: String,
    look_generation: u64,
    pub focus: FocusHandle,
    /// The chat a pointer press began in, its drag selecting; where the pointer is.
    dragging: Option<String>,
    /// A drag's autoscroll is running (one loop, however many moves ask for it).
    autoscrolling: bool,
    /// When the rows last changed on screen are still enough to be pictured, and whether a
    /// wake for it is pending.
    still_due: Option<Instant>,
    still_waiting: bool,
    mouse: Point<Pixels>,
    press: Option<(String, Press)>,
    /// The island a press began in: the gesture is its page's until it is let go.
    island_press: Option<String>,
    /// A press on space plainly nobody's (`empty_at`): where and when, while it may still be a
    /// click (let go where it was, soon, alone).
    empty_press: Option<(Point<Pixels>, std::time::Instant)>,
    /// Where each chat was drawn this frame: its timeline's rectangle in the window and its
    /// rows' left, for the pointer.
    pub drawn_at: HashMap<String, (Rect, f32)>,
    /// Where a chat's timeline shows when that is less than where it is laid out (the floating
    /// card opening, its chat laid out as tall as it is open): drawn, pointed at and its pages
    /// shown only there.
    pub clips: HashMap<String, Rect>,
    /// What a chat's timeline is drawn on, where not on the look's background: its fade's colour.
    unders: HashMap<String, gpui::Hsla>,
    /// How far a chat's rows go on being drawn above its rectangle, under the header and its
    /// fade (poses.rs `underlap`): what scrolls up passes under the header instead of being cut
    /// at the column's top. Nothing else moves: the list, its scroll and the pointer keep the
    /// rectangle.
    pub underlaps: HashMap<String, f32>,
    /// How far a chat's rows go on being drawn below its rectangle, under its composer, whose
    /// page is clear but for the composer itself: what scrolls down passes under it through the
    /// fade into it (poses.rs `FootFade`) instead of being cut at the footer's top. As with the
    /// underlap, nothing else moves: the list's view, its end and the pointer keep the rectangle.
    pub footers: HashMap<String, f32>,
    /// Reading ahead (`warm_next`): the chats the moveset may bring next as last given, those
    /// of them still to read, the likeliest first, and the one being read (since when).
    warmed: Vec<String>,
    warm_queue: Vec<String>,
    warming: Option<(String, f64)>,
    /// Frame costs, for the checks: what `prepare` took, in ms.
    pub costs: Vec<f64>,
    /// What painting the chats took, frame by frame (ms), for the checks.
    pub paint_costs: std::cell::RefCell<Vec<f64>>,
    /// The chat in front's frame in parts, for the checks (ms): the window's drain and rows,
    /// the smoothed answers, the blocks made or updated, their layout, the rest.
    pub parts: [Vec<f64>; 5],
    pub reduced_motion: bool,
    /// What a screen reader reads of the timeline (access/, stage 6.4c; marked).
    pub access: super::access::Access,
    /// The chapters the person chose (chapters.rs), the ruler of the chat in front, and what
    /// the work log was last told of them (the chat, its rows' revision, the store's).
    pub chapters: super::chapters::Store,
    ruler: Ruler,
    chapters_made: (String, u64, u64),
    /// What `refresh_chapters` last looked at (the chat; its rows, loading, failure, listing,
    /// list and the chapters' store): unchanged, it does nothing.
    chapters_seen: Option<(String, (u64, bool, bool, bool, usize, u64))>,
    /// Each loaded turn's message top in `front`, computed once per `prepare` after layout and
    /// reused across `chase_chapter`, `chase_item`, `ruler_follow`, `ruler_element` and
    /// `ruler_hovered` in the same frame.
    frame_tops: Option<(String, HashMap<String, f32>)>,
    /// `CADREGA_WALK_LOG`: the chat in front, since when, and whether its first rows were said.
    walk_front: (String, f64, bool),
    /// The moveset moving this frame (`Frame::moving`).
    moving: bool,
    /// The chats laid out ahead of a swipe, and what from (ahead.rs).
    ahead: HashMap<String, ahead::Ahead>,
    /// The chats laid out for a picture alone, and what from (camera.rs).
    shots: HashMap<String, ahead::Ahead>,
    /// Each chat's turns as the core listed them, and the chats asked for meanwhile.
    listed: HashMap<String, ListedChat>,
    /// What the chats out of sight were last counted against, and when (`trim`).
    trimmed: Option<Trimmed>,

    /// Whose the fingers' gesture over the timeline is: a row's scroller, or the list (`wheel`).
    latch: list::Latch,
    /// When a page of earlier or later records last could not be read (ms, 0 never).
    page_failed: f64,
    /// Out of sight (a side chat whose tab is not shown, side.rs): its stream reads no chat,
    /// and nothing it hears asks the window for a frame.
    asleep: bool,
    /// ⌘ was held at the last press: a started chat pressed comes in front.
    press_command: bool,
    /// A right click on a card, while its menu is asked for: where, in the window.
    context_at: Option<(f32, f32)>,
    /// `CADREGA_TIMELINE_COSTS`: since when, and from where in `costs`, `paint_costs` and
    /// `parts`, the next line counts.
    costs_said: Option<(Instant, usize, usize, [usize; 5])>,
    /// When something in view moving on its own clock next wants a frame (epoch ms): the window
    /// is woken then (`wake_for_ambient`), not drawn at every frame of the display meanwhile.
    pub ambient_at: Option<f64>,
    /// The sub-agents' shades while the switch is on (worklog/tint.rs `TintFollow`), as of these
    /// settings and the catalogue last read; the catalogue (its accounts) read once the switch is
    /// on, and again when the accounts or their colours change.
    tinting: super::worklog::tint::TintFollow,
    /// The account each chat runs on (`Frame::accounts`), read while the switch is on, again when
    /// the chats' list moves; the chats a mark asked for and did not find, to lay out again once
    /// they come.
    accounts: Accounts,
    accounts_for: Option<(u64, usize)>,
    missed: std::cell::RefCell<HashSet<String>>,
    /// The wake already on its way, for that moment.
    wake: Option<f64>,
    /// What it hears asks the window for no frame: whoever shows it steps it at its own pace
    /// (a side chat followed in the Panoramica, side_pictures.rs). And whether something was
    /// heard, or a frame wanted, since it was last stepped.
    quiet: bool,
    stale: bool,
}

/// Where a timeline's drawing of a chat is told for its pictures: the book, and the chat's key
/// there (the window's `ChatKey`, a side chat's id).
#[derive(Clone)]
pub struct Watch<K: super::pictures::BookKey> {
    pub book: std::rc::Rc<std::cell::RefCell<super::pictures::Book<K>>>,
    pub key: K,
}

/// What a timeline asked of its connection besides its window's pages (Astra's review of S1, 8):
/// the chats whose turns are being listed, or could not be lately, and each finished turn's
/// summary still in flight. A fresh connection starts with empty marks.
#[derive(Debug, Default)]
pub(crate) struct Marks {
    listing: HashSet<Started>,
    listing_failed: HashMap<String, f64>,
    summaries: HashSet<Started>,
}

const SUMMARIES_AT_ONCE: usize = 2;

impl Marks {
    fn ask_summary(&mut self, request: &Started) -> bool {
        self.summaries.len() < SUMMARIES_AT_ONCE && self.summaries.insert(request.clone())
    }
}

/// Every asynchronous S1 read returns to the same owner check. Stream events belong to
/// the connection, chat reads to a selection, and a summary to one revision of its turn.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct Started {
    connection: u64,
    selection: Option<(String, u64)>,
    summary: Option<(String, Option<Value>)>,
}

impl Started {
    fn connection(connection: u64) -> Self {
        Self { connection, selection: None, summary: None }
    }

    fn selected(connection: u64, feed: &Feed) -> Self {
        Self { selection: Some((feed.timeline.selected().to_owned(), feed.timeline.selection_generation())), ..Self::connection(connection) }
    }

    fn summary(connection: u64, feed: &Feed, run: &str, diff: &Value) -> Self {
        Self { summary: Some((run.to_owned(), diff.get("revision").cloned())), ..Self::selected(connection, feed) }
    }

    fn current(&self, connection: u64, feed: Option<&Feed>) -> bool {
        if self.connection != connection {
            return false;
        }
        let Some((chat, generation)) = &self.selection else { return true };
        let Some(feed) = feed else { return false };
        if feed.timeline.selected() != chat || feed.timeline.selection_generation() != *generation {
            return false;
        }
        self.summary.as_ref().is_none_or(|(run, revision)| {
            summary_diff(feed, run).is_some_and(|diff| diff.get("revision") == revision.as_ref())
        })
    }
}

fn summary_diff<'a>(feed: &'a Feed, run: &str) -> Option<&'a Value> {
    let diff = feed.timeline.diffs.get(run)?.as_ref()?;
    let finished = feed.timeline.turns.get(run).is_some_and(|t| t.status != cadrega_core_client::TurnStatus::Running);
    let files = diff.get("files").is_some_and(|f| match f {
        Value::Null | Value::Bool(false) => false,
        Value::Number(n) => n.as_f64() != Some(0.),
        Value::Array(a) => !a.is_empty(),
        Value::String(s) => !s.is_empty(),
        _ => true,
    });
    let available = diff.get("state").and_then(Value::as_str) != Some("unavailable");
    (finished && files && available).then_some(diff)
}

fn finish_summary(marks: &mut Marks, connection: u64, feed: Option<&Feed>, chats: &mut IndexMap<String, ChatView>, started: Started, answer: Option<Value>) -> bool {
    if !marks.summaries.remove(&started) || !started.current(connection, feed) {
        return false;
    }
    let (Some((chat, _)), Some((run, revision))) = (started.selection, started.summary) else { return false };
    let Some(view) = chats.get_mut(&chat) else { return false };
    view.summaries.insert(run, (revision, answer));
    true
}

fn trim_chats(chats: &mut IndexMap<String, ChatView>, visible: impl Fn(&str) -> bool) {
    let mut total: usize = 0;
    let mut drop: Vec<String> = Vec::new();
    let mut kept = 0;
    for (id, chat) in chats.iter().rev() {
        if visible(id) {
            continue;
        }
        total += chat.bytes();
        kept += 1;
        if total > BUDGET || kept > KEPT {
            drop.push(id.clone());
        }
    }
    for id in drop {
        chats.shift_remove(&id);
    }
}

/// The chats out of sight are counted again (`trim_chats`: every block of every chat kept)
/// at the latest this long after they were, whatever else stands.
const TRIM_EVERY: Duration = Duration::from_secs(1);

/// What the chats out of sight were last counted against (`NativeTimeline::trim`), and when:
/// how many chats are kept, the one in front, those in sight (`seen_mark`). While these stand
/// nothing that is counted has moved but the blocks laid out ahead of a swipe, a few
/// milliseconds a frame: counted again at each frame, they cost every block of up to `KEPT`
/// chats and more, sixty times a second, to let nothing go.
struct Trimmed {
    at: Instant,
    chats: usize,
    front: String,
    seen: u64,
}

impl Trimmed {
    /// Whether the count still stands: the same chats kept, in front and in sight, less than
    /// `TRIM_EVERY` ago.
    fn stands(&self, chats: usize, front: &str, seen: u64, now: Instant) -> bool {
        self.chats == chats && self.front == front && self.seen == seen && now.saturating_duration_since(self.at) < TRIM_EVERY
    }
}

/// The chats in sight this frame as one number, whatever the order they were placed in: how
/// many, and their ids.
fn seen_mark<'a>(seen: impl Iterator<Item = &'a String>) -> u64 {
    use std::hash::{Hash, Hasher};
    seen.fold(0, |mark: u64, id| {
        let mut h = std::collections::hash_map::DefaultHasher::new();
        id.hash(&mut h);
        mark.wrapping_add(h.finish()).wrapping_add(1)
    })
}

/// Foreground work between turns of the GPUI dispatcher. A frame larger than the
/// byte budget runs alone, so even the largest legal event can make progress.
#[derive(Default)]
struct PumpTurn {
    items: usize,
    bytes: usize,
}

impl PumpTurn {
    async fn before<F: Future<Output = ()>>(&mut self, size: usize, yield_turn: impl FnOnce() -> F) {
        const ITEMS: usize = 64;
        const BYTES: usize = 1 << 20;
        if self.items >= ITEMS || (self.items > 0 && (self.bytes >= BYTES || size > BYTES - self.bytes)) {
            yield_turn().await;
            *self = Self::default();
        }
        self.items += 1;
        self.bytes += size;
    }
}

/// What a timeline may be given by another instead of asking the core again: the chats' names
/// (a Bot's message names them) and the key the stills are read with.
pub type Shared = (HashMap<String, Value>, Option<String>);

/// A turn as `chapters.list` gives it (the core's `ChatChapter`).
#[derive(Clone, Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Listed {
    run_id: String,
    text: String,
    provider: String,
    answer: String,
}

struct ListedChat {
    turns: Vec<Listed>,
    runs: HashSet<String>,
    /// The turns loaded when it was asked.
    asked: HashSet<String>,
}

/// The ruler of chapters of the chat in front (chapters.rs).
#[derive(Default)]
struct Ruler {
    chat: String,
    /// The pointer on it, from the timeline's top.
    pointer: Option<f32>,
    scroll: f32,
    /// When fingers last scrolled it: a moment after, it follows the reading again.
    wheeled: f64,
    /// The chapter whose card was asked for.
    hovered: Option<String>,
    /// A chapter a jump brought to the view (its chat, its run, when): read while the reader
    /// has not moved the view since, though the view could not bring it to its top (one of the
    /// last view of a chat).
    landed: Option<(String, String, f64)>,
    /// When its window last glided (`chapters::glide`); 0 for none yet.
    glided: f64,
}

/// What a chapter's card says (sidebar/cards.rs, `Card::Chapter`).
pub struct ChapterCard {
    /// The provider of its answer (`ProviderMark`'s name).
    pub provider: String,
    /// The person's message, its first line.
    pub title: String,
    /// The answer's beginning, as plain text.
    pub preview: String,
    pub saved: bool,
}

#[derive(Clone, Debug)]
struct ReaderHit {
    block: String,
    kind: worklog::HitKind,
    open: Option<crate::protocol::RemoteOpen>,
    exposure: u64,
}

impl ReaderHit {
    fn current(&self, block: &str, kind: &worklog::HitKind, open: Option<crate::protocol::RemoteOpen>, exposure: u64) -> bool {
        self.block == block && self.kind == *kind && self.exposure == exposure && self.open == open
    }
}

#[derive(Clone, Debug)]
enum Press {
    Button(Action),
    Link(String),
    /// The work log's hit (block, hit), or a link in it.
    Log(usize, usize, Option<ReaderHit>),
    /// A card between chats (block, hit, its record): pressed, it extends or reduces, unless the
    /// press ends a text selection in it (its text selects as any other's).
    Card(usize, usize, String),
    /// A link in a card's text: followed on release over the same link, never after a drag
    /// (which selects); the card's record.
    CardLink(LinkTarget, String),
    LogLink(LinkTarget),
    /// A picture (record, attachment) opens the viewer, or its surrounding link.
    Picture(String, String, Option<String>),
    Jump,
    Text,
}

impl EventEmitter<Event> for NativeTimeline {}

/// What the window gives the timeline each frame.
pub struct Frame<'a> {
    /// The chat in front ("new" for the new chat's page, which has no timeline).
    pub front: &'a str,
    /// Its running run, as the chats' list has it.
    pub run: Option<&'a str>,
    /// What the catalogue says about the current run’s decorative motion.
    pub activity: cadrega_core_client::RunActivity,
    /// Pending requests delivered separately on this Mac. Each names its own chat and run.
    pub approvals: &'a [cadrega_core_client::Approval],
    /// The front reader is actually on screen, rather than laid out to take its miniature.
    pub labels_on_screen: bool,
    pub appearance: Option<&'a cadrega_core_client::Appearance>,
    /// What the look is made from, and how to make it.
    pub look_key: &'a str,
    pub make_look: &'a dyn Fn() -> WorkLook,
    /// The chats next in the moveset's order, nearest first, to read ahead.
    pub neighbours: &'a [String],
    /// Where each chat at home is drawn: its timeline's rectangle in the window, and its
    /// column (left, width) the rows are centred in.
    /// Each chat's place, and its column: left, width, and how much narrower its rows are
    /// beside the docked activity panel.
    pub places: &'a [(String, Rect, (f32, f32, f32))],
    /// Where a chat's timeline shows, if that is less than its rectangle.
    pub clips: &'a [(String, Rect)],
    /// What a chat's timeline is drawn on where it is not the look's background (the floating
    /// card's colour).
    pub unders: &'a [(String, gpui::Hsla)],
    /// The shell's window, in CSS px (what the pages are told: surfaces.rs `set_window`).
    pub window: (f32, f32),
    pub now: f64,
    /// The moveset is moving (a switch waits or crosses): only what is in view is laid out.
    pub moving: bool,
    /// The chats laid out ahead of a swipe, the likeliest first, each with its column at home:
    /// its width, how much narrower its rows are beside its activity panel, its view's height.
    pub ahead: &'a [(String, (f32, f32, f32))],
    /// The chats' list's revision (`State::revision`, and its length), and the account each chat
    /// runs on (its provider, its account if not the default): what tints its sub-agents' marks
    /// with the switch on (worklog/tint.rs). Read only while the switch is on, when it moves.
    pub chats_rev: (u64, usize),
    /// The provider accounts' revision (`State::accounts_revision`): their catalog is read again
    /// when it moves, while the switch is on.
    pub accounts_rev: u64,
    pub accounts: &'a dyn Fn() -> Accounts,
    /// The chats (by their ids here) whose plan is docked in their open Riepilogo
    /// (`Appearance.planPlacement` "panel" and that chat's Riepilogo pinned): planPlacement.ts.
    pub docked: &'a [String],
    /// How far each chat's rows go on above its rectangle, under the header (poses.rs).
    pub underlaps: &'a [(String, f32)],
    /// How far each chat's rows go on below its rectangle, under its composer (poses.rs
    /// `FootFade`).
    pub footers: &'a [(String, f32)],
}

/// The account each chat runs on, by chat: its provider and its account if not the default.
pub type Accounts = HashMap<String, (String, Option<String>)>;

impl NativeTimeline {
    pub fn new(cx: &mut Context<Self>) -> Self {
        Self::serving(super::reader::Serves::All, cx)
    }

    /// A paired Computer's reader: read only (reader.rs), its chapters kept in memory only.
    pub fn reader(cx: &mut Context<Self>) -> Self {
        Self::serving(super::reader::Serves::Reading, cx)
    }

    fn serving(serves: super::reader::Serves, cx: &mut Context<Self>) -> Self {
        static SERIAL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        NativeTimeline {
            panel_exposure: 0,
            references: Default::default(),
            serial: SERIAL.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            serves,
            reader_views: HashMap::new(),
            plan_docked: HashSet::new(),
            catalog: None,
            item_jump: None,
            client: None,
            stream: None,
            connection: 0,
            opened: None,
            watch: None,
            feed: None,
            chats: IndexMap::new(),
            front: String::new(),
            shaper: None,
            look: None,
            narrow_look: None,
            window: (0., 0.),
            disclosures: ChatDisclosures::default(),
            frozen: false,
            pictures: IndexMap::new(),
            picture_sizes: HashMap::new(),
            pictures_near: HashSet::new(),
            artifact_on: false,
            artifact_tiles: Default::default(),
            artifact_mode: Default::default(),
            artifact_rev: 0,
            artifact_pictures: 0,
            artifact_wanted: Vec::new(),
            copied_label: None,
            loading_label: None,
            wanted: Vec::new(),
            thumbs: Thumbs::default(),
            extra: worklog::Extra::default(),
            islands: Default::default(),
            island_cursors: HashMap::new(),
            diff: Default::default(),
            edit: None,
            asset_key: None,
            stills: IndexMap::new(),
            still_paths: HashMap::new(),
            diffs_seen: 0,
            marks: Marks::default(),
            look_key: String::new(),
            look_generation: 0,
            focus: cx.focus_handle(),
            dragging: None,
            autoscrolling: false,
            still_due: None,
            still_waiting: false,
            mouse: Point::default(),
            press: None,
            island_press: None,
            empty_press: None,
            drawn_at: HashMap::new(),
            clips: HashMap::new(),
            unders: HashMap::new(),
            underlaps: HashMap::new(),
            footers: HashMap::new(),
            warmed: Vec::new(),
            warm_queue: Vec::new(),
            warming: None,
            costs: Vec::new(),
            paint_costs: Default::default(),
            parts: Default::default(),
            reduced_motion: false,
            access: Default::default(),
            chapters: if serves.reading() { super::chapters::Store::none() } else { super::chapters::Store::load() },
            ruler: Ruler::default(),
            chapters_made: Default::default(),
            chapters_seen: None,
            frame_tops: None,
            walk_front: (String::new(), 0., false),
            moving: false,
            ahead: HashMap::new(),
            shots: HashMap::new(),
            listed: HashMap::new(),
            trimmed: None,

            latch: list::Latch::default(),
            page_failed: 0.,
            asleep: false,
            press_command: false,
            context_at: None,
            costs_said: None,
            ambient_at: None,
            tinting: Default::default(),
            accounts: HashMap::new(),
            accounts_for: None,
            missed: Default::default(),
            wake: None,
            quiet: false,
            stale: false,
        }
    }

    /// Quiet: pushes are kept and ask for no frame; `is_stale` says there is something to step.
    pub fn set_quiet(&mut self, quiet: bool) {
        self.quiet = quiet;
    }

    pub fn is_stale(&self) -> bool {
        self.stale
    }

    /// Stepped by whoever shows it: stale again if it wants another frame, or if something in
    /// it moves on its own clock (a spinner, a number rolling): a quiet timeline wakes no window
    /// for that (`wake_for_ambient`), so it stays stale for whoever shows it to step it again.
    pub fn stepped(&mut self, more: bool) {
        self.stale = stale_after_step(more, self.ambient_at);
    }

    /// What another timeline may be given of this one's (`connect_as`).
    pub fn shared(&self) -> Shared {
        (self.extra.chats.clone(), self.asset_key.clone())
    }

    /// `CADREGA_TIMELINE_COSTS=1`: every two seconds it draws, what this timeline's frames
    /// cost (ms, the mean): reading and laying out (`prepare`, and of it the chat in front's
    /// parts: the window drained and its rows, the answers smoothed, the blocks made, their
    /// layout, the rest) and painting. One line a timeline, named by its chat in front.
    fn say_costs(&mut self) {
        static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        if !*ON.get_or_init(|| std::env::var_os("CADREGA_TIMELINE_COSTS").is_some()) {
            return;
        }
        let now = Instant::now();
        let lens = |t: &Self| (t.costs.len(), t.paint_costs.borrow().len(), [0, 1, 2, 3, 4].map(|k| t.parts[k].len()));
        let Some((since, c, p, parts)) = self.costs_said else {
            let (c, p, parts) = lens(self);
            self.costs_said = Some((now, c, p, parts));
            return;
        };
        if now.duration_since(since) < Duration::from_secs(2) {
            return;
        }
        let mean = |v: &[f64], from: usize| {
            let v = &v[from.min(v.len())..];
            (v.len(), if v.is_empty() { 0. } else { v.iter().sum::<f64>() / v.len() as f64 }, v.iter().cloned().fold(0., f64::max))
        };
        let (frames, prepare, longest) = mean(&self.costs, c);
        let (paints, paint, paint_longest) = mean(&self.paint_costs.borrow(), p);
        let part: Vec<String> = ["drain", "smooth", "blocks", "layout", "rest"].iter().enumerate().map(|(k, name)| format!("{name} {:.2}", mean(&self.parts[k], parts[k]).1)).collect();
        eprintln!(
            "costs {} {}: {frames} frames in {:.1} s, prepare {prepare:.2} ms (longest {longest:.1}; {}), {paints} paints {paint:.2} ms (longest {paint_longest:.1})",
            if self.asleep { "asleep" } else { "awake" },
            tail(&self.front),
            now.duration_since(since).as_secs_f64(),
            part.join(", "),
        );
        let (c, p, parts) = lens(self);
        self.costs_said = Some((now, c, p, parts));
    }

    /// Out of sight: the stream reads no chat (the core sends it nothing of the chat's), and
    /// what it still hears (every window's events) asks for no frame. Woken, the chat is read
    /// again where it was left (`wake`).
    pub fn sleep(&mut self) {
        if self.asleep {
            return;
        }
        self.asleep = true;
        if let Some(feed) = &mut self.feed {
            feed.clear_record();
            if let Some((id, _, _)) = self.watch.take() { feed.timeline.discard(id); }
        }
        self.opened = None;
        if let Some(stream) = self.stream.as_ref() {
            stream.watch("");
        }
    }

    /// In sight again: the next frame selects its chat anew (the same chat keeps its window on
    /// screen until its latest page replaces it), which watches it again.
    pub fn wake(&mut self) {
        if !self.asleep {
            return;
        }
        self.asleep = false;
        self.front = String::new();
    }

    pub fn is_asleep(&self) -> bool {
        self.asleep
    }

    /// Reads the core at this address: a connection of the timeline's own.
    pub fn connect(&mut self, url: &str, token: &str, cx: &mut Context<Self>) {
        self.connect_as(url, token, None, cx);
    }

    /// As `connect`; with what another timeline already has (`shared`), the chats' names and
    /// the stills' key are not asked of the core again: several side chats followed at once
    /// would each read every chat of the app for them.
    pub fn connect_as(&mut self, url: &str, token: &str, shared: Option<Shared>, cx: &mut Context<Self>) {
        let Ok(endpoint) = Endpoint::new(url, token) else { return };
        let client = Client::new(endpoint);
        let (stream, events) = client.events("");
        self.feed = Some(Feed::new("", client.client_id()));
        let connection = self.fresh_connection();
        let known = shared.is_some();
        if let Some((chats, key)) = shared {
            self.extra.chats = chats;
            self.asset_key = key;
        }
        // The key the stills of the pages agents showed are read with (VisualBlock's useAssetKey):
        // asked unless the other timeline had it already.
        if self.asset_key.is_none() {
            let access = client.call("canvas.access", serde_json::json!({}));
            cx.spawn(async move |this, cx| {
                if let Ok(value) = access.await {
                    let _ = this.update(cx, |this, cx| {
                        if !Started::connection(connection).current(this.connection, this.feed.as_ref()) { return }
                        this.asset_key = asset_key_of(&value);
                        cx.notify();
                    });
                }
            })
            .detach();
        }
        match known {
            true => {}
            false => {
                // The chats, for whom a Bot's message names: the bootstrap's, then the pushes'.
                let bootstrap = client.call("bootstrap", serde_json::json!({}));
                cx.spawn(async move |this, cx| {
                    if let Ok(value) = bootstrap.await {
                        let _ = this.update(cx, |this, cx| {
                            if !Started::connection(connection).current(this.connection, this.feed.as_ref()) { return }
                            this.chats_from(&value);
                            cx.notify();
                        });
                    }
                })
                .detach();
            }
        }
        self.client = Some(client);
        self.stream = Some(stream);
        self.pump(events, cx);
    }

    /// What a connection's stream says, heard while it is the timeline's connection: one spent or
    /// replaced since says nothing more.
    fn pump(&mut self, mut events: cadrega_core_client::Events, cx: &mut Context<Self>) {
        let mine = Started::connection(self.connection);
        cx.spawn(async move |this, cx| {
            let mut overflows = 0;
            let mut turn = PumpTurn::default();
            while let Some((event, bytes)) = events.next_sized().await {
                turn.before(bytes, || cx.background_executor().timer(Duration::from_millis(1))).await;
                if matches!(event, StreamEvent::Push(cadrega_core_client::Push::Reset)) {
                    let reported = events.overflows();
                    if reported > overflows {
                        crate::motion::frame_log(|| format!("reader inbox reset after {} overflows", reported - overflows));
                        overflows = reported;
                    }
                }
                let Ok(true) = this.update(cx, |this, cx| {
                    if !mine.current(this.connection, this.feed.as_ref()) {
                        return false;
                    }
                    if this.heard(event) {
                        this.drive_reader(cx);
                        cx.notify();
                    }
                    true
                }) else {
                    break;
                };
            }
        })
        .detach();
    }

    /// A reader's connection to its Computer's door: the client the lease names (its id), the
    /// chats' names from its Computer's catalog (`bootstrap` is never asked), no key for stills
    /// (no media in S1). Its own stream, watching the chat in front only.
    pub fn connect_reader(&mut self, url: &str, token: &str, client_id: String, rows: &[cadrega_core_client::Conversation], cx: &mut Context<Self>) {
        let Ok(endpoint) = Endpoint::new(url, token) else { return };
        // Its commands bounded before any thread is made, its answers bounded (CallLimits::READER).
        let client = Client::limited(endpoint, client_id, cadrega_core_client::CallLimits::READER);
        let (stream, events) = client.events("");
        // Read again under a new lease (its Computer's next live generation): what it read stays
        // drawn, its window keeps its chat, and it reads everything again as after a cut (a
        // `Reset`: the runs from the catalog, then watch, page and executions; §19.5).
        let again = self.feed.is_some();
        match self.feed.as_mut() {
            Some(feed) => feed.timeline.client_id = Some(client.client_id().to_owned()),
            None => self.feed = Some(Feed::new("", client.client_id())),
        }
        self.fresh_connection();
        self.set_catalog(rows);

        self.client = Some(client);
        self.stream = Some(stream);
        self.pump(events, cx);
        if again && let Some(feed) = self.feed.as_mut() {
            feed.push(cadrega_core_client::Push::Reset);
            cx.notify();
        }
    }

    /// Select a paired chat when the window's model selects it, with or without a frame.
    pub fn read_chat(&mut self, chat: &str, cx: &mut Context<Self>) {
        if self.client.is_none() {
            return;
        }
        if let Some(feed) = self.feed.as_mut().filter(|feed| feed.id != chat) {
            feed.id = chat.to_string();
            feed.select();
            self.frame_tops = None;
            cx.notify();
        }
        // A reconnect can have queued a reset even when the selected id stayed the same.
        self.send_reader_requests(cx);
    }

    /// A paired reader applies its stream's pushes and sends every resulting request as they
    /// arrive. Layout still builds the visual rows when the window next draws.
    fn drive_reader(&mut self, cx: &mut Context<Self>) {
        if !self.serves.reading() || self.client.is_none() {
            return;
        }
        if let Some(feed) = self.feed.as_mut() {
            feed.timeline.drain();
        }
        self.send_reader_requests(cx);
    }

    fn send_reader_requests(&mut self, cx: &mut Context<Self>) {
        while self.feed.as_ref().is_some_and(|feed| !feed.timeline.requests.out.is_empty()) {
            self.send(cx);
        }
    }

    /// A reader whose lease ended or was refused: its stream closed and its connection gone, what
    /// it read still drawn, until a new lease connects it again (`connect_reader`).
    pub fn spend(&mut self) {
        self.retire_connection();
        self.stream = None;
        self.client = None;

    }

    fn retire_connection(&mut self) {
        self.connection += 1;
        self.watch = None;
        self.opened = None;
        self.frame_tops = None;
        self.marks = Marks::default();
        if let Some(feed) = &mut self.feed {
            feed.clear_record();
            feed.timeline.disconnect();
        }
    }

    fn fresh_connection(&mut self) -> u64 {
        self.retire_connection();
        for chat in self.chats.values_mut() {
            chat.summaries.clear();
        }
        self.chapters_seen = None;
        self.listed.clear();
        self.dirty_logs();
        self.connection
    }

    /// The committed ending in the live transcript at the placed home size.
    pub(crate) fn presented_outcome(&self, chat: &str) -> Option<u64> {
        let feed = self.feed.as_ref()?;
        let through = feed.timeline.displayed_outcome()?;
        let drawn = self.drawn_front().filter(|(_, rect)| rect.w > 0. && rect.h > 0.).map(|(id, _)| id);
        (self.subscribed_chat() == Some(chat)
            && content_presented(chat, drawn, !feed.rows.is_empty(), self.settled(chat))).then_some(through)
    }

    /// Whether it reads now: a connection of its own (a reader spent has none).
    pub fn connected(&self) -> bool {
        self.client.is_some()
    }

    /// The chat whose event stream has opened and is still selected.
    pub(crate) fn lists_agent(&self, chat:&str, execution:&str) -> bool {
        self.chats.get(chat).is_some_and(|c| c.executions.1.iter().any(|e| e.id == execution && e.chat.is_none()))
    }

    /// Whether this chat lists `execution` as background work that opens on its command, not on
    /// a lane: what the Subagenti page of another Computer lists and never opens (its output is
    /// read on that Computer). The page's own rule, word for word (agentsWindow.ts
    /// `opensAsProcess`): background work, unless it is an agent's record that agents ran inside
    /// (a workflow with `items`), which keeps its lane. Both sides are held to one list of cases
    /// (packages/contracts/src/fixtures/computer-agents/lanes.json): a tab named after a lane
    /// the page would draw as its list is the disagreement this rules out.
    pub(crate) fn lists_process(&self, chat:&str, execution:&str) -> bool {
        let Some(view) = self.chats.get(chat) else { return false };
        let Some(listed) = view.executions.1.iter().find(|e| e.id == execution && e.chat.is_none()) else { return false };
        // The count of records inside it, as the summary says it (the work log's own type keeps none).
        let items = view.executions.0.iter().find(|e| e["id"] == execution).and_then(|e| e["items"].as_f64()).unwrap_or(0.);
        cadrega_transcript::is_background_process(listed) && !(listed.kind == "agent" && items > 0.)
    }

    /// The name of a subagent this chat lists, as its rows say it (`execution_name`): what its
    /// tab is titled with. None for one it does not list, or one with no name yet.
    pub(crate) fn agent_name(&self, chat:&str, execution:&str) -> Option<String> {
        let listed = self.chats.get(chat)?.executions.1.iter().find(|e| e.id == execution && e.chat.is_none())?;
        Some(cadrega_transcript::execution_name(listed)).filter(|name| !name.trim().is_empty())
    }

    pub fn subscribed_chat(&self) -> Option<&str> {
        let opened = self.opened.as_deref()?;
        let selected = self.feed.as_ref()?.timeline.selected();
        (opened == selected && self.stream.as_ref()?.conversation_id() == opened).then_some(opened)
    }

    /// A reader's Computer's chats as its catalog says them now: their runs (what a recovery
    /// reads instead of `bootstrap`) and their names (whom a Bot's message names; never asked of
    /// the Computer, whose door passes only the watched chat's events: §19.2).
    pub fn set_catalog(&mut self, rows: &[cadrega_core_client::Conversation]) {
        self.catalog = Some(rows.iter().map(|c| (c.id.clone(), c.run_id.clone())).collect());
        let names: HashMap<String, Value> = rows.iter().map(|c| (c.id.clone(), chat_value(c))).collect();
        // Voce & Chiamate 3.5: a Bot's chat leaves what was spoken in its calls to their cards.
        if let Some(feed) = self.feed.as_mut() {
            let selected = feed.timeline.selected().to_owned();
            if let Some(row) = rows.iter().find(|c| c.id == selected) {
                feed.set_bot(row.bot.is_some());
            }
        }
        if names != self.extra.chats {
            self.extra.chats = names;
            self.dirty_logs();
        }
    }

    /// What it asks of the window, if it serves it (reader.rs): a reader never asks more.
    fn say(&mut self, cx: &mut Context<Self>, event: Event) {
        if self.serves.event(&event) {
            cx.emit(event);
        }
    }

    /// The view a chat is drawn in: this Mac's appearance's choice for this Mac's chats; for a
    /// reader's, the one chosen here in memory, else the default.
    fn view_for(&self, appearance: &cadrega_core_client::Appearance, chat: &str) -> TranscriptView {
        match self.serves {
            super::reader::Serves::All => cadrega_transcript::views::view_of(appearance, Some(chat)),
            super::reader::Serves::Reading => self.reader_views.get(chat).copied().unwrap_or_else(|| cadrega_transcript::views::view_of(appearance, None)),
        }
    }

    /// The event stream: pushes go to the chat in front's window (it keeps only its own),
    /// an open answers the watches waiting for it. Whether the window wants a frame for it:
    /// not while asleep.
    fn heard(&mut self, event: StreamEvent) -> bool {
        if self.asleep {
            // The chats' names are still kept (a Bot's message names them); nothing else.
            if let StreamEvent::Push(cadrega_core_client::Push::Events(events)) = &event
                && !self.serves.reading()
            {
                for e in events {
                    if let cadrega_core_client::Event::Conversation(c) = &e.event {
                        self.extra.chats.insert(c.id.clone(), chat_value(c));
                    }
                }
            }
            return false;
        }
        match event {
            StreamEvent::Opened { conversation_id } => {
                self.opened = Some(conversation_id.clone());
                let now = epoch_ms();
                if self.watch.as_ref().is_some_and(|(_, chat, _)| chat == &conversation_id)
                    && let Some((id, _, started)) = self.watch.take()
                    && let Some(feed) = self.feed.as_mut()
                {
                    if started.current(self.connection, Some(feed)) {
                        feed.timeline.answer(id, Ok(Value::Null), now);
                    } else {
                        feed.timeline.discard(id);
                    }
                }
            }
            StreamEvent::Push(push) => {
                if let cadrega_core_client::Push::Events(events) = &push
                    && !self.serves.reading()
                {
                    for e in events {
                        if let cadrega_core_client::Event::Conversation(c) = &e.event {
                            // Laid out again only when what the work log reads of the chat
                            // changed. Every chat says itself again at each step of its run:
                            // with agents at work elsewhere, the whole work log of the chat in
                            // front was laid out again several times a turn.
                            let value = chat_value(c);
                            if self.extra.chats.get(&c.id) != Some(&value) {
                                self.extra.chats.insert(c.id.clone(), value);
                                self.dirty_logs();
                            }
                        }
                    }
                }
                if let Some(feed) = self.feed.as_mut() {
                    feed.push(push);
                }
            }
            StreamEvent::Lost(_) => {
                self.opened = None;
                if let Some(feed) = &mut self.feed {
                    feed.clear_record();
                    feed.timeline.invalidate_read();
                }
            }
        }
        // Quiet: kept for the next step, which whoever shows it takes when it likes.
        if self.quiet {
            self.stale = true;
            return false;
        }
        true
    }

    /// Sends what the window asks: a watch to the stream, the rest to the core.
    fn send(&mut self, cx: &mut Context<Self>) {
        let Some(feed) = self.feed.as_mut() else { return };
        let requests = feed.take_requests();
        for request in requests {
            if let cadrega_transcript::timeline::Command::Watch { conversation } = &request.command {
                let stream = self.stream.as_ref();
                if self.opened.as_deref() == Some(conversation.as_str()) && stream.is_some_and(|s| s.conversation_id() == *conversation) {
                    feed.timeline.answer(request.id, Ok(Value::Null), epoch_ms());
                } else {
                    let started = Started::selected(self.connection, feed);
                    if let Some((id, _, _)) = self.watch.replace((request.id, conversation.clone(), started)) {
                        feed.timeline.discard(id);
                    }
                    if let Some(stream) = stream {
                        if stream.conversation_id() != *conversation {
                            self.opened = None;
                        }
                        stream.watch(conversation);
                    }
                }
                continue;
            }
            // A reader asks its Computer no `bootstrap` (its door refuses it): the runs come from
            // the catalog, and the reducer reselects through watch, page and executions (§19.5).
            if self.serves.reading() && request.command == cadrega_transcript::timeline::Command::Bootstrap {
                let answer = super::reader::catalog_snapshot(self.catalog.as_deref());
                feed.timeline.answer(request.id, answer, epoch_ms());
                continue;
            }
            let Some((method, params)) = call_of(&request.command) else { continue };
            let Some(client) = self.client.clone() else { continue };
            let said = crate::switches::walk_log().map(|_| (format!("{method} {}", params.get("conversationId").and_then(Value::as_str).map(tail).unwrap_or_default()), crate::switches::since_start()));
            let target = params.get("conversationId").and_then(Value::as_str).map(str::to_owned);
            let call = client.call(&method, params);
            let id = request.id;
            let bootstrap = method == "bootstrap";
            let started = if self.serves.reading() { Started::selected(self.connection, feed) } else { Started::connection(self.connection) };
            cx.spawn(async move |this, cx| {
                let result = call.await;
                let unreadable = match &result {
                    Err(cadrega_core_client::Error::Http { status: 422, message }) => Some(message.clone()),
                    _ => None,
                };
                let answer = result.map_err(|e| e.to_string());
                if let Some((what, at)) = said {
                    let now = crate::switches::since_start();
                    eprintln!("walk {now:.0} {what} answered in {:.0} ms", now - at);
                }
                let _ = this.update(cx, |this, cx| {
                    // Asked on a connection spent or replaced since: its answer stands for nothing.
                    if !started.current(this.connection, this.feed.as_ref()) {
                        if started.connection == this.connection && let Some(feed) = &mut this.feed { feed.timeline.discard(id); }
                        return;
                    }
                    if bootstrap && let Ok(value) = &answer {
                        this.chats_from(value);
                    }
                    if let Some(feed) = this.feed.as_mut() {
                        feed.read_result(target.as_deref(), &method, unreadable, answer.is_ok());
                        feed.timeline.answer(id, answer, epoch_ms());
                    }
                    this.drive_reader(cx);
                    cx.notify();
                });
            })
            .detach();
        }
        // Answers given at once may have asked again.
        if self.feed.as_ref().is_some_and(|f| !f.timeline.requests.out.is_empty()) {
            cx.notify();
        }
    }

    pub(crate) fn reference_context(&mut self, directory: &std::sync::Arc<std::collections::BTreeMap<crate::front::Pin, String>>, visit: crate::references::NativeVisit) {
        let renamed = !std::sync::Arc::ptr_eq(&self.references.directory, directory);
        let moved = self.references.visit != visit;
        if !renamed && !moved { return; }
        if renamed { self.references.directory = directory.clone(); }
        if moved { self.references.visit = visit; self.references.refusal = None; }
        for view in self.chats.values_mut() {
            for block in &view.list.items {
                if block.data.drawn.as_ref().is_some_and(|d| !d.mentions.is_empty()) {
                    view.dirty.insert(block.key.clone());
                }
            }
        }
    }

    pub(crate) fn holds_reference(&self, chip: &crate::references::Chip) -> bool {
        if chip.visit != self.references.visit { return false; }
        let Some(item) = self.feed.as_ref().filter(|f| f.timeline.selected() == chip.source).and_then(|f| f.item(&chip.item)) else { return false };
        chip.still_in(item)
    }

    pub(crate) fn reference_refused(&mut self, chip: &crate::references::Chip, status: crate::references::Status) {
        let previous = self.references.refusal.replace((chip.clone(), status));
        for reference in previous.as_ref().map(|(c,_)| c).into_iter().chain(std::iter::once(chip)) {
            if let Some(view) = self.chats.get_mut(&reference.source) { view.dirty.insert(format!("user:{}", reference.item)); }
        }
    }

    /// One frame: the chat in front read, its blocks made and laid out near the view, the
    /// scroll stepped, pages asked for. Answers whether another frame is wanted at once.
    pub fn prepare(&mut self, frame: Frame, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let started = Instant::now();
        let now = frame.now;
        if self.shaper.is_none() {
            let mut shaper = GpuiShaper::new(window.text_system().clone());
            shaper.scale = window.scale_factor();
            self.shaper = Some(shaper);
        }
        if self.look_key != frame.look_key || self.look.is_none() {
            self.look_key = frame.look_key.to_string();
            let look = (frame.make_look)();
            let mut narrow = look.clone();
            narrow.md.narrow = true;
            self.look = Some(look);
            self.narrow_look = Some(narrow);
            self.look_generation += 1;
        }
        self.follow_tint(frame.appearance, frame.accounts_rev, cx);
        self.follow_accounts(frame.chats_rev, frame.accounts);
        let front = frame.front.to_string();
        let mut more = false;
        self.ambient_at = None;
        self.frame_tops = None;
        self.window = frame.window;
        self.moving = frame.moving;
        self.drawn_at.clear();
        self.clips = frame.clips.iter().cloned().collect();
        self.unders = frame.unders.iter().cloned().collect();
        self.underlaps = frame.underlaps.iter().filter(|(_, u)| *u > 0.).cloned().collect();
        self.footers = frame.footers.iter().filter(|(_, u)| *u > 0.).cloned().collect();
        // A plan moved between the chat and its Riepilogo: that chat's live row is laid out again.
        if frame.docked.len() != self.plan_docked.len() || frame.docked.iter().any(|c| !self.plan_docked.contains(c)) {
            let docked: HashSet<String> = frame.docked.iter().cloned().collect();
            for (id, chat) in self.chats.iter_mut() {
                if docked.contains(id) != self.plan_docked.contains(id) {
                    chat.dirty.extend(chat.list.items.iter().map(|i| i.key.clone()));
                }
            }
            self.plan_docked = docked;
        }
        if front != self.front {
            if let Some(previous) = self.chats.get_mut(&self.front) {
                previous.hover = None;
                previous.hot_link = None;
                previous.hit = None;
                previous.was = None;
                if let Some((item, text, anchor)) = previous.card_tip.take() {
                    self.say(cx, Event::CardTip { item, text, anchor, hovered: false });
                }
            }
            if crate::switches::walk_log().is_some() {
                let warm = self.feed.as_ref().is_some_and(|f| f.timeline.has_warm(&front));
                eprintln!("walk {:.0} front {} warm {warm}", crate::switches::since_start(), tail(&front));
                self.walk_front = (front.clone(), crate::switches::since_start(), false);
            }
            self.front = front.clone();
            // Another chat in front: no message is edited any more (Transcript's own reset).
            if self.edit.as_ref().is_some_and(|e| e.chat != front) {
                self.edit_close(false);
            }
            if !crate::model::is_draft(&front) && !front.is_empty() {
                if !self.serves.reading() && let Some(feed) = self.feed.as_mut() {
                    feed.id = front.clone();
                    feed.select();
                }
                let serves = self.serves;
                let chat = self.chats.shift_remove(&front).unwrap_or_else(|| ChatView { serves, ..ChatView::new(&front) });
                self.chats.insert(front.clone(), chat);
            }
        }
        // Read ahead what the moveset may bring in next (Moveset.tsx's `warm`).
        self.warm_next(frame.neighbours, now);
        for (chat, rect, column) in frame.places {
            self.place(chat, *rect, *column);
        }
        let drained = Instant::now();
        if let Some(feed) = self.feed.as_mut() {
            feed.frame(now, frame.run);
            if crate::switches::walk_log().is_some() && !self.walk_front.2 && self.walk_front.0 == front && !feed.rows.is_empty() {
                self.walk_front.2 = true;
                eprintln!("walk {:.0} rows {} after {:.0} ms ({} rows)", crate::switches::since_start(), tail(&front), crate::switches::since_start() - self.walk_front.1, feed.rows.len());
            }
        }
        // Bounded as the other parts are (`rows`): a check reads them, a long session does not grow.
        if self.parts[0].len() < 100_000 {
            self.parts[0].push(drained.elapsed().as_secs_f64() * 1000.);
        }
        self.refresh_chapters(&front, cx);
        let fallback;
        let appearance = match frame.appearance {
            Some(a) => a,
            None => {
                fallback = Default::default();
                &fallback
            }
        };
        let view = self.view_for(appearance, &front);
        if self.chats.contains_key(&front) {
            let label_viewport = frame.places.iter().find(|(id, ..)| *id == front && frame.labels_on_screen).and_then(|(_, home, _)| {
                let clip = self.clips.get(&front).unwrap_or(home);
                (clip.w > 0. && clip.h > 0.).then_some(((clip.y - home.y).max(0.), (clip.y + clip.h - home.y).min(home.h)))
            });
            let resting = self.feed.as_ref().is_some_and(|feed| feed.decoration_rests(frame.activity, frame.approvals));
            self.artifacts_known(cx);
            more |= self.step_front(&front, view, now, resting, label_viewport);
            // The search open on it reads what was just laid out, and brings its hit in view.
            more |= self.find_frame(&front, now);
        } else {
            // No timeline in front (the new chat's page, a Bot's own chat): the islands' frame is
            // empty, so none of the chat before's pages is placed over what is there now, and
            // those not used are let go.
            self.islands.frame(&[], true, now);
            more |= self.islands.waiting();
        }
        if self.client.is_some() && self.drawn_at.contains_key(&front)
            && let Some(feed) = &mut self.feed
            && let Some(at) = feed.timeline.retry_latest(&front, now) {
            self.ambient_at = Some(self.ambient_at.map_or(at, |next| next.min(at)));
        }
        // The chats a swipe may bring next, laid out ahead from their pages read ahead (ahead.rs).
        let views: HashMap<String, TranscriptView> = frame.ahead.iter().map(|(chat, _)| (chat.clone(), self.view_for(appearance, chat))).collect();
        more |= self.lay_out_ahead(frame.ahead, &|chat| views.get(chat).copied().unwrap_or_else(|| cadrega_transcript::views::view_of(appearance, None)), now);
        // Compute loaded turn tops once per `prepare` for `front` when chapters or a jump need
        // them; reused by `chase_chapter`, `chase_item`, `ruler_follow`, `ruler_element` and
        // `ruler_hovered` in the same frame instead of re-scanning `list.items`.
        let needs_tops = !self.extra.chapters.is_empty()
            || self.chats.get(&front).is_some_and(|v| v.jump_to.is_some())
            || self.item_jump.as_ref().is_some_and(|j| j.chat == front);
        if needs_tops && self.chats.contains_key(&front) {
            self.frame_tops = Some((front.clone(), self.loaded_tops(&front)));
        }
        self.chase_chapter(&front);
        self.chase_item();
        more |= self.ruler_follow(&front, now);
        self.diff_frame(window.is_window_active());
        more |= self.hover_frame(window.is_window_active(), cx);
        self.load_pictures(cx);
        // The artifacts' tiles near the view: asked once each, their pictures read once known.
        let tiles = std::mem::take(&mut self.artifact_wanted);
        if self.artifact_on && !tiles.is_empty() {
            crate::artifact_thumbs::want(cx, tiles, self.artifact_mode);
        }
        self.load_thumbs(cx);
        self.load_stills(window, cx);
        for cut in super::worklog::rows::take_dropped_cuts().into_iter().chain(super::worklog::paint::take_dropped_marks()) {
            cx.drop_image(cut, Some(&mut *window));
        }
        if self.copied_label.is_none()
            && let (Some(shaper), Some(work)) = (self.shaper.as_mut(), self.look.as_ref())
        {
            self.copied_label = Some(super::layout::label(shaper, &work.md, cadrega_i18n::t("shell.timeline.copied"), 13., 18.2, 400, work.md.ink, false));
        }
        // `.history-edge`: 13 px, `line-height: 1`, centred in its band. Laid out 18 high and
        // centred the same, its baseline is where the page's is, and the shimmer, painted
        // through strips a line high, keeps the descenders the page's background-clip covers.
        if self.loading_label.is_none()
            && let (Some(shaper), Some(work)) = (self.shaper.as_mut(), self.look.as_ref())
        {
            self.loading_label = Some(super::layout::label(shaper, &work.md, cadrega_i18n::t("shell.timeline.loadingEarlierActivity"), 13., 18., 400, work.shimmer_base, false));
        }
        // Chats out of sight: within the budget, the oldest let go first.
        self.trim();
        self.send(cx);
        self.sync_extra(cx);
        self.costs.push(started.elapsed().as_secs_f64() * 1000.);
        if self.costs.len() > 4096 {
            self.costs.drain(..2048);
            self.costs_said = None;
        }
        self.say_costs();
        if !more {
            self.wake_for_ambient(window, cx);
        }
        more
    }

    /// Share the transcript's palette and account lookup with the summary card.
    pub(crate) fn agent_tones(&self, chat: &str, provider: &str) -> Option<Arc<super::worklog::tint::Tones>> {
        tinter(&self.tinting.tints, &self.accounts, &self.missed, chat)(None, provider)
    }

    /// Follows Settings › Providers' switch for the sub-agents' marks: on, the accounts (the
    /// catalogue) are read once and again when their colours change, and the shades are made
    /// once; on or off, every block is laid out again once, so the marks change at once.
    fn follow_tint(&mut self, appearance: Option<&cadrega_core_client::Appearance>, accounts_rev: u64, cx: &mut Context<Self>) {
        let prefs = appearance.map(|a| &a.providers).filter(|p| p.subagent_tint);
        // The accounts and their colours read again when the person's choices change or the
        // accounts themselves do (one added, renamed, signed in or out: `State::accounts_revision`),
        // the latest answer kept if two cross; nothing cloned at a frame where neither changed.
        // A reader asks its Computer no `models.list` (§19.4): the default tint.
        let (relaid, ask) = self.tinting.frame(prefs, accounts_rev, self.client.is_some() && !self.serves.reading());
        if relaid {
            self.look_generation += 1;
        }
        if let (Some(asked), Some(client)) = (ask, self.client.clone()) {
            let call = client.models_list(false);
            cx.spawn(async move |this, cx| {
                if let Ok(catalog) = call.await {
                    let _ = this.update(cx, |t, cx| {
                        if t.tinting.answered(asked, catalog) {
                            cx.notify();
                        }
                    });
                }
            })
            .detach();
        }
    }

    /// The chats' accounts, while the switch is on: read again when the chats' list moves, and
    /// the marks laid out again only if a chat they were laid out for moved to another account
    /// or came after a mark asked for it.
    fn follow_accounts(&mut self, rev: (u64, usize), accounts: &dyn Fn() -> Accounts) {
        if self.tinting.tints.is_none() {
            if self.accounts_for.take().is_some() {
                self.accounts = HashMap::new();
                self.missed.get_mut().clear();
            }
            return;
        }
        if self.accounts_for == Some(rev) {
            return;
        }
        let read = accounts();
        let missed = self.missed.get_mut();
        let came = missed.iter().any(|c| read.contains_key(c));
        missed.retain(|c| !read.contains_key(c));
        let moved = self.accounts.iter().any(|(c, a)| read.get(c) != Some(a));
        if self.accounts_for.is_some() && (came || moved) {
            self.look_generation += 1;
        }
        self.accounts = read;
        self.accounts_for = Some(rev);
    }

    /// Nothing asks for the display's next frame, but something in view moves on its own clock:
    /// the window is drawn again when that clock next ticks. A window not drawn (hidden,
    /// minimised, covered, the app not visible) asks for nothing more, so the clock stops with it.
    fn wake_for_ambient(&mut self, window: &Window, cx: &mut Context<Self>) {
        // A quiet timeline (a side chat the Panoramica follows) or one asleep wakes no window: it
        // is only stale, and whoever shows it steps it at its own pace.
        if (self.quiet || self.asleep) && self.ambient_at.is_some() {
            self.stale = true;
        }
        let Some(at) = ambient_wake(self.ambient_at, self.wake, self.quiet, self.asleep) else { return };
        self.wake = Some(at);
        // `at` comes from the chat's dates: bounded (refresh.rs `wait_ms`), never past what a clock adds.
        let Some(wait) = crate::refresh::wait_ms((at - epoch_ms()).max(2.)) else { return };
        crate::refresh::ambient(window, cx, Instant::now() + wait, |timeline, cx| {
            timeline.wake = None;
            cx.notify();
        });
    }

    // The chat in front's frame: rows into blocks, answers rolling, layout, scroll, paging.
    // ── Chapters (chapters.rs) ──────────────────────────────────────────────────────────

    /// The chat in front's turns as the core lists them (`chapters.list`): asked when the chat
    /// comes in front and when a turn the list does not have is read; the runs that are
    /// chapters told to the work log (each turn's pin), the turns' actions laid out again when
    /// they change.
    fn refresh_chapters(&mut self, front: &str, cx: &mut Context<Self>) {
        let Some(feed) = self.feed.as_ref().filter(|f| f.timeline.selected() == front) else { return };
        // Looked at again only when something it reads changed: not every loaded record each frame.
        let started = Started::selected(self.connection, feed);
        let failed = self.marks.listing_failed.get(front).is_some_and(|at| epoch_ms() - at < 30_000.);
        let gate = (feed.rows_revision, feed.timeline.loading(), failed, self.marks.listing.contains(&started), self.listed.get(front).map_or(0, |l| l.turns.len()), self.chapters.revision);
        if self.chapters_seen.as_ref().is_some_and(|(chat, g)| chat == front && *g == gate) {
            return;
        }
        self.chapters_seen = Some((front.to_string(), gate));
        let loaded: Vec<&cadrega_core_client::Item> = feed.timeline.items.values().filter(|i| i.kind == cadrega_core_client::ItemKind::User && !i.run_id.is_empty() && i.conversation_id == front).collect();
        // Asked again only for a turn neither listed nor loaded when it was last asked (a new
        // one), and after a failure not before a while.
        let listed = self.listed.get(front);
        let stale = listed.is_none_or(|l| loaded.iter().any(|i| !l.runs.contains(&i.run_id) && !l.asked.contains(&i.run_id)));
        // Once the chat's first page is read: the list never comes before what is read.
        if stale && !failed && !feed.timeline.loading() && !loaded.is_empty() && !self.marks.listing.contains(&started) && !crate::model::is_draft(front) {
            if let Some(client) = self.client.clone() {
                self.marks.listing.insert(started.clone());
                let asked: HashSet<String> = loaded.iter().map(|i| i.run_id.clone()).collect();
                let call = client.call("chapters.list", json!({ "conversationId": front }));
                let chat = front.to_string();
                cx.spawn(async move |this, cx| {
                    let answer = call.await;
                    let _ = this.update(cx, |t, cx| {
                        t.marks.listing.remove(&started);
                        if !started.current(t.connection, t.feed.as_ref()) { return }
                        let turns = answer.map_err(|e| e.to_string()).and_then(|v| serde_json::from_value::<Vec<Listed>>(v).map_err(|e| e.to_string()));
                        match turns {
                            Ok(turns) => {
                                let runs = turns.iter().map(|t| t.run_id.clone()).collect();
                                t.listed.insert(chat, ListedChat { turns, runs, asked });
                                t.chapters_made = Default::default();
                                t.chapters_seen = None;
                                cx.notify();
                            }
                            // The ruler keeps what is loaded (a core without the call).
                            Err(error) => {
                                eprintln!("Shell: chapters of {chat} not listed ({error})");
                                t.marks.listing_failed.insert(chat, epoch_ms());
                                t.chapters_seen = None;
                            }
                        }
                    });
                })
                .detach();
            }
        }
        let key = (front.to_string(), feed.rows_revision + self.listed.get(front).map_or(0, |l| l.turns.len() as u64 * 1_000_003), self.chapters.revision);
        if self.chapters_made == key {
            return;
        }
        self.chapters_made = key;
        let mut chapters: HashSet<String> = loaded.iter().filter(|i| self.chapters.is_chapter(front, &i.run_id, &i.text)).map(|i| i.run_id.clone()).collect();
        if let Some(listed) = self.listed.get(front) {
            chapters.extend(listed.turns.iter().filter(|t| self.chapters.is_chapter(front, &t.run_id, &t.text)).map(|t| t.run_id.clone()));
            // A turn taken out since: the loaded one says the same as the listed one.
            chapters.retain(|run| listed.turns.iter().find(|t| t.run_id == *run).is_none_or(|t| self.chapters.is_chapter(front, run, &t.text)));
        }
        if chapters == self.extra.chapters {
            return;
        }
        self.extra.chapters = chapters;
        if let Some(view) = self.chats.get_mut(front) {
            for block in &view.list.items {
                if matches!(block.data.spec.kind, Kind::Log { piece: Some(worklog::Piece::Actions { .. }), .. }) {
                    view.dirty.insert(block.key.clone());
                }
            }
        }
    }

    /// Reads ahead the chats the moveset may bring next, one page at a time, the likeliest
    /// first. Given whole to `Timeline::warm`, the list started a chain of reads each time it
    /// changed (every swipe) while the chains before went on: the same chat read three or four
    /// times over, and the core, one reader, answered the page wanted 0.5 s late (2026-11-07).
    /// A new list replaces what was left to read; each chat is read once a list, unless read
    /// within `WARM_FRESH` already.
    fn warm_next(&mut self, ahead: &[String], now: f64) {
        use cadrega_transcript::timeline::WARM_FRESH;
        let Some(feed) = self.feed.as_mut() else { return };
        let fresh = |id: &str| feed.timeline.warm_at(id).is_some_and(|at| now - at < WARM_FRESH);
        if self.warmed.as_slice() != ahead {
            self.warmed = ahead.to_vec();
            self.warm_queue = ahead.iter().filter(|id| !fresh(id)).cloned().collect();
        }
        // One read in flight: asked, not answered yet, not given up on (a failed read says nothing).
        if let Some((id, at)) = &self.warming {
            let answered = feed.timeline.warm_at(id).is_some_and(|read| read >= *at);
            if !answered && now - at < WARM_FRESH {
                return;
            }
            self.warming = None;
        }
        while !self.warm_queue.is_empty() {
            let id = self.warm_queue.remove(0);
            if id == feed.timeline.selected() || fresh(&id) {
                continue;
            }
            feed.timeline.warm(std::slice::from_ref(&id), now);
            self.warming = Some((id, now));
            return;
        }
    }

    /// Reads ahead `neighbours` outside a frame's `prepare` (the Panoramica at rest lays nothing
    /// out): data only, on the connection the timeline has, one read in flight at a time
    /// (`warm_next`); its answer notifies, and the next frame asks the next.
    pub fn read_ahead(&mut self, neighbours: &[String], now: f64, cx: &mut Context<Self>) {
        self.warm_next(neighbours, now);
        self.send(cx);
    }

    /// Whether a chat would show something the moment it came in front: its latest page is
    /// held from a read ahead, or its blocks from the last time it was (they stay drawn while
    /// it is read again). A switch waits for this (`HOLD` at most): no empty timeline.
    pub fn can_draw(&self, chat: &str) -> bool {
        let held = self.feed.as_ref().is_some_and(|f| f.timeline.has_warm(chat) || (f.timeline.selected() == chat && !f.rows.is_empty()));
        held || self.chats.get(chat).is_some_and(|c| c.list.items.iter().any(|b| b.data.drawn.is_some()))
    }

    /// The fade into the composer a chat's pages go under, in the window (poses.rs `FootFade`):
    /// drawn always where its rows go on under the composer, else only while the fade shows
    /// (away from the end).
    pub fn foot_fade(&self, chat: &str) -> Option<crate::poses::FootFade> {
        let (rect, _) = self.drawn_at.get(chat)?;
        let below = if self.clips.contains_key(chat) { 0. } else { self.footers.get(chat).copied().unwrap_or(0.) };
        let fade = crate::poses::FootFade::of(rect.y + rect.h, below);
        (fade.clear_at_rest() || self.chats.get(chat).is_some_and(|v| v.foot >= 0.5)).then_some(fade)
    }

    /// The live front and its placed rectangle when it has content to draw. A side tab can
    /// stand in with an earlier picture while its timeline is prepared at the same rectangle.
    pub fn drawn_front(&self) -> Option<(&str, Rect)> {
        let (rect, _) = self.drawn_at.get(&self.front)?;
        self.can_draw(&self.front).then_some((self.front.as_str(), *rect))
    }

    /// The person's message that opens a run: as the core listed it, else as loaded.
    fn message_text(&self, chat: &str, run: &str) -> Option<String> {
        if let Some(t) = self.listed.get(chat).and_then(|l| l.turns.iter().find(|t| t.run_id == run)) {
            return Some(t.text.clone());
        }
        let feed = self.feed.as_ref().filter(|f| f.timeline.selected() == chat)?;
        feed.timeline.items.values().filter(|i| i.kind == cadrega_core_client::ItemKind::User && i.run_id == run).min_by_key(|i| i.order).map(|i| i.text.clone())
    }

    /// Where each loaded turn's message is in the list: its run and its top.
    fn loaded_tops(&self, chat: &str) -> HashMap<String, f32> {
        let (Some(view), Some(feed)) = (self.chats.get(chat), self.feed.as_ref().filter(|f| f.timeline.selected() == chat)) else { return HashMap::new() };
        let mut tops = HashMap::new();
        for block in &view.list.items {
            if let Kind::User { item } = &block.data.spec.kind
                && let Some(record) = feed.item(item)
            {
                tops.entry(record.run_id.clone()).or_insert(block.y);
            }
        }
        tops
    }

    /// A chat's chapters in the order read, given its loaded turns' tops.
    fn chapter_list_with(&self, chat: &str, tops: &HashMap<String, f32>) -> Vec<(String, Option<f32>)> {
        match self.listed.get(chat) {
            Some(listed) => listed.turns.iter().filter(|t| self.extra.chapters.contains(&t.run_id)).map(|t| (t.run_id.clone(), tops.get(&t.run_id).copied())).collect(),
            None => {
                let mut list: Vec<(String, Option<f32>)> = tops.iter().filter(|(run, _)| self.extra.chapters.contains(*run)).map(|(run, y)| (run.clone(), Some(*y))).collect();
                list.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));
                list
            }
        }
    }

    /// A chat's chapters in the order read: each one's run, and its message's top in the list
    /// where it is loaded. All of the chat's as the core listed them; what is loaded until then.
    fn chapter_list(&self, chat: &str) -> Vec<(String, Option<f32>)> {
        if self.extra.chapters.is_empty() {
            return Vec::new();
        }
        if let Some((_, tops)) = self.frame_tops.as_ref().filter(|(c, _)| c == chat) {
            return self.chapter_list_with(chat, tops);
        }
        let tops = self.loaded_tops(chat);
        self.chapter_list_with(chat, &tops)
    }

    /// The chapter being read in a chat (chapters.rs `current`), as its view shows it this
    /// frame: the one a jump brought to the view while the reader has not moved it since, else
    /// the one the read line has reached (the last at the end, the first at the top).
    fn ruler_current(&self, chat: &str, list: &[(String, Option<f32>)]) -> Option<usize> {
        let view = self.chats.get(chat)?;
        let l = &view.list;
        if let Some((_, run, at)) = self.ruler.landed.as_ref().filter(|(c, ..)| c == chat)
            && !l.pinned
            && l.read_at() <= *at
            && let Some(i) = list.iter().position(|(r, _)| r == run)
        {
            return Some(i);
        }
        let tops: Vec<Option<f32>> = list.iter().map(|(_, y)| *y).collect();
        super::chapters::current(&tops, super::chapters::View { scroll: l.scroll, over: l.over, max: l.max(), viewport: l.viewport, at_end: l.at_end() })
    }

    /// The ruler follows the chapter being read, gliding there, unless the pointer is on it or
    /// fingers moved it a moment ago; another chat in front has its own. Whether it still
    /// glides (another frame wanted).
    fn ruler_follow(&mut self, front: &str, now: f64) -> bool {
        if self.ruler.chat != front {
            // A jump's chapter in the chat coming in front stays (a chapter reached from another chat).
            let landed = self.ruler.landed.take().filter(|(c, ..)| c == front);
            self.ruler = Ruler { chat: front.to_string(), landed, ..Default::default() };
        }
        let first = self.ruler.glided <= 0.;
        let dt = now - self.ruler.glided;
        self.ruler.glided = now;
        // The reader moved the view since the jump (fingers, keys, the way back to the latest).
        if let Some((chat, _, at)) = &self.ruler.landed
            && self.chats.get(chat).is_some_and(|v| v.list.pinned || v.list.read_at() > *at)
        {
            self.ruler.landed = None;
        }
        if self.ruler.pointer.is_some() || now - self.ruler.wheeled < 1500. {
            return false;
        }
        let Some((rect, _)) = self.drawn_at.get(front).copied() else { return false };
        let list = self.chapter_list(front);
        let Some(current) = self.ruler_current(front, &list) else { return false };
        let target = super::chapters::follow(list.len(), rect.h, self.ruler.scroll, current);
        self.ruler.scroll = if first { target } else { super::chapters::glide(self.ruler.scroll, target, dt) };
        (self.ruler.scroll - target).abs() > 1e-3
    }

    /// The pointer on the ruler (from the timeline's top), or off it: the ticks grow under it
    /// and the chapter nearest it is asked its card.
    fn ruler_pointer(&mut self, chat: &str, y: Option<f32>, cx: &mut Context<Self>) {
        use super::chapters as ch;
        // A check's own pointer only, as the rest of the list (script.rs).
        if crate::script::from_person() {
            return;
        }
        let Some((rect, _)) = self.drawn_at.get(chat).copied() else { return };
        self.ruler.pointer = y;
        let list = self.chapter_list(chat);
        let hovered = y.and_then(|y| ch::nearest(list.len(), rect.h, self.ruler.scroll, y));
        let run = hovered.map(|i| list[i].0.clone());
        if run != self.ruler.hovered {
            self.ruler.hovered = run.clone();
            let anchor = hovered.map(|i| (rect.x + ch::LEFT - 6., rect.y + ch::tick_y(i, list.len(), rect.h, self.ruler.scroll) - ch::PITCH / 2., ch::ZONE, ch::PITCH));
            self.say(cx, Event::Chapter { chat: chat.to_string(), run, anchor });
        }
        cx.notify();
    }

    /// The chapter under the pointer on the ruler, and its tick's place in the window (x, y,
    /// width, height): its card's anchor, recorded each frame (sidebar/cards.rs).
    pub fn ruler_hovered(&self) -> Option<(String, String, (f32, f32, f32, f32))> {
        use super::chapters as ch;
        let run = self.ruler.hovered.clone()?;
        let chat = self.ruler.chat.clone();
        let (rect, _) = self.drawn_at.get(&chat).copied()?;
        let list = self.chapter_list(&chat);
        let i = list.iter().position(|(r, _)| *r == run)?;
        let y = ch::tick_y(i, list.len(), rect.h, self.ruler.scroll);
        Some((chat, run, (rect.x + ch::LEFT - 6., rect.y + y - ch::PITCH / 2., ch::ZONE, ch::PITCH)))
    }

    /// A press on the ruler: the chapter under the pointer is read.
    fn ruler_press(&mut self, chat: &str, cx: &mut Context<Self>) {
        if crate::script::from_person() {
            return;
        }
        if let Some(run) = self.ruler.hovered.clone() {
            self.go_to_chapter(chat, &run);
            cx.notify();
        }
    }

    /// Fingers on the ruler while it has more than it shows: it scrolls (true), and follows
    /// the reading again a moment after.
    fn ruler_wheel(&mut self, chat: &str, dy: f32, cx: &mut Context<Self>) -> bool {
        let Some((rect, _)) = self.drawn_at.get(chat).copied() else { return false };
        let n = self.chapter_list(chat).len();
        let (_, max) = super::chapters::frame(n, rect.h);
        if max <= 0. {
            return false;
        }
        self.ruler.scroll = (self.ruler.scroll + dy).clamp(0., max);
        self.ruler.wheeled = epoch_ms();
        let pointer = self.ruler.pointer;
        self.ruler_pointer(chat, pointer, cx);
        true
    }

    /// The chat read from a chapter: its message near the view's top, the stream's tail let
    /// go. One not loaded yet is reached page by page (`step_front`, `chase_chapter`).
    pub fn go_to_chapter(&mut self, chat: &str, run: &str) {
        let list = self.chapter_list(chat);
        let Some(at) = list.iter().position(|(r, _)| r == run) else { return };
        let Some(view) = self.chats.get_mut(chat) else { return };
        view.list.pinned = false;
        view.list.following = false;
        match list[at].1 {
            Some(top) => {
                view.jump_to = None;
                view.list.scroll_to(top - 16.);
                // Read from now, wherever the view could bring it (chapters.rs `current`).
                self.ruler.landed = Some((chat.to_string(), run.to_string(), epoch_ms()));
            }
            None => {
                // Before the first loaded chapter it is in an earlier page, else a later one.
                let first_loaded = list.iter().position(|(_, y)| y.is_some());
                let older = first_loaded.is_none_or(|f| at < f);
                view.jump_to = Some((run.to_string(), epoch_ms(), older));
            }
        }
    }

    /// «Vai alla chat» from the Widget panel (docs/visivi.md): the chat read from the block of the
    /// page `item` showed, a little below the view's top. One not laid out yet (its page not
    /// read, the chat not in front yet) is reached through its turn, then found (`chase_item`).
    pub fn go_to_item(&mut self, chat: &str, item: &str, run: Option<&str>) {
        self.item_jump = Some(ItemJump { chat: chat.into(), item: item.into(), run: run.map(Into::into), since: epoch_ms(), chapter: false });
        self.chase_item();
    }

    /// The block `go_to_item` asked for, each frame until it is laid out (20 s at most).
    fn chase_item(&mut self) {
        let Some(jump) = self.item_jump.clone() else { return };
        if epoch_ms() - jump.since > 20_000. {
            self.item_jump = None;
            return;
        }
        let Some(view) = self.chats.get_mut(&jump.chat) else { return };
        let top = view.list.items.iter().find(|b| b.data.drawn.is_some() && matches!(&b.data.spec.kind, Kind::Visual { item } if *item == jump.item)).map(|b| b.y);
        if let Some(y) = top {
            view.list.pinned = false;
            view.list.following = false;
            view.jump_to = None;
            view.list.scroll_to((y - 96.).max(0.));
            self.item_jump = None;
            return;
        }
        // Not laid out: its turn is read first, page by page, once the chat knows that turn.
        if !jump.chapter
            && let Some(run) = jump.run.as_deref()
            && self.chapter_list(&jump.chat).iter().any(|(r, _)| r == run)
        {
            self.go_to_chapter(&jump.chat, run);
            if let Some(j) = self.item_jump.as_mut() {
                j.chapter = true;
            }
        }
    }

    /// A chapter asked for and loaded since: the chat is read from it.
    fn chase_chapter(&mut self, chat: &str) {
        let Some((run, since, _)) = self.chats.get(chat).and_then(|v| v.jump_to.clone()) else { return };
        if epoch_ms() - since > 20_000. {
            if let Some(view) = self.chats.get_mut(chat) {
                view.jump_to = None;
            }
            return;
        }
        let top = match self.frame_tops.as_ref().filter(|(c, _)| c == chat) {
            Some((_, tops)) => tops.get(&run).copied(),
            None => self.loaded_tops(chat).get(&run).copied(),
        };
        if let Some(top) = top
            && let Some(view) = self.chats.get_mut(chat)
        {
            view.jump_to = None;
            view.list.scroll_to(top - 16.);
            self.ruler.landed = Some((chat.to_string(), run, epoch_ms()));
        }
    }

    /// A turn made a chapter, or taken out (its pin under the answer).
    pub fn toggle_chapter(&mut self, chat: &str, run: &str, cx: &mut Context<Self>) {
        let text = self.message_text(chat, run).unwrap_or_default();
        self.chapters.toggle_chapter(chat, run, &text);
        self.refresh_chapters(chat, cx);
    }

    /// A chapter saved, or no longer (its card's bookmark).
    pub fn toggle_saved(&mut self, chat: &str, run: &str) {
        self.chapters.toggle_saved(chat, run);
    }

    /// What a chapter's card says: its answer's provider, the message's first line, the
    /// answer's beginning as plain text, as the core listed them or as loaded.
    pub fn chapter_card(&self, chat: &str, run: &str) -> Option<ChapterCard> {
        use cadrega_core_client::ItemKind;
        let saved = self.chapters.is_saved(chat, run);
        let first_line = |text: &str| text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("").to_string();
        if let Some(t) = self.listed.get(chat).and_then(|l| l.turns.iter().find(|t| t.run_id == run)) {
            return Some(ChapterCard { provider: t.provider.clone(), title: first_line(&t.text), preview: plain(&t.answer, 240), saved });
        }
        let feed = self.feed.as_ref().filter(|f| f.timeline.selected() == chat)?;
        let message = feed.timeline.items.values().filter(|i| i.kind == ItemKind::User && i.run_id == run).min_by_key(|i| i.order)?;
        let answer = feed.timeline.items.values().filter(|i| i.run_id == run && i.kind == ItemKind::Assistant && !i.text.trim().is_empty()).max_by_key(|i| i.order);
        let provider = answer.map_or(message.provider, |i| i.provider);
        Some(ChapterCard { provider: format!("{provider:?}").to_lowercase(), title: first_line(&message.text), preview: plain(answer.map_or("", |a| a.text.as_str()), 240), saved })
    }

    /// The ruler of a chat in front: its ticks where the chapters are, taking the pointer
    /// there (chapters.rs). None with fewer than two chapters.
    fn ruler_element(&self, entity: &Entity<Self>, chat: &str, rect: Rect) -> Option<AnyElement> {
        use super::chapters as ch;
        let look = self.look.as_ref()?;
        let list = self.chapter_list(chat);
        let view = self.chats.get(chat)?;
        // A narrow column keeps 12 px each side: no room for it there.
        if list.len() < 2 || view.narrow {
            return None;
        }
        let saved: Vec<bool> = list.iter().map(|(r, _)| self.chapters.is_saved(chat, r)).collect();
        let current = self.ruler_current(chat, &list);
        let ticks = ch::ticks(&saved, current, rect.h, self.ruler.scroll, self.ruler.pointer);
        let (top, bottom) = (ticks.first()?.y - ch::PITCH, ticks.last()?.y + ch::PITCH);
        let mut zone = div().id("chapters").absolute().left(px(ch::LEFT - 6.)).top(px(top)).w(px(ch::ZONE)).h(px(bottom - top)).occlude().cursor_pointer();
        for t in &ticks {
            let color = if t.hovered { look.text } else {
                match t.kind {
                    ch::Kind::Current => look.text,
                    ch::Kind::Saved => look.muted,
                    ch::Kind::Rest => look.faint,
                }
            };
            let y = t.y - top - 1.;
            zone = zone.child(div().absolute().left(px(6.)).top(px(y)).w(px(t.len)).h(px(2.)).rounded(px(1.)).bg(color.opacity(t.alpha)));
            if saved[t.index] {
                zone = zone.child(div().absolute().left(px(6. + t.len + 3.)).top(px(y - 0.5)).size(px(3.)).rounded_full().bg(color.opacity(t.alpha)));
            }
        }
        let (moved, left, pressed, wheeled) = (entity.clone(), entity.clone(), entity.clone(), entity.clone());
        let (c1, c2, c3, c4) = (chat.to_string(), chat.to_string(), chat.to_string(), chat.to_string());
        Some(
            zone.on_mouse_move(move |e: &MouseMoveEvent, _, cx| moved.update(cx, |t, cx| t.ruler_pointer(&c1, Some(f32::from(e.position.y) - rect.y), cx)))
                .on_hover(move |hovered, _, cx| {
                    if !*hovered {
                        left.update(cx, |t, cx| t.ruler_pointer(&c2, None, cx));
                    }
                })
                .on_mouse_down(MouseButton::Left, move |_, _, cx| {
                    cx.stop_propagation();
                    pressed.update(cx, |t, cx| t.ruler_press(&c3, cx));
                })
                .on_scroll_wheel(move |e: &gpui::ScrollWheelEvent, _, cx| {
                    let dy = -f32::from(e.delta.pixel_delta(px(16.)).y);
                    if wheeled.update(cx, |t, cx| t.ruler_wheel(&c4, dy, cx)) {
                        cx.stop_propagation();
                    }
                })
                .into_any_element(),
        )
    }

    fn step_front(&mut self, id: &str, view: TranscriptView, now: f64, resting: bool, label_viewport: Option<(f32, f32)>) -> bool {
        // The sub-agents' marks in their account's shades (the switch on), from what is kept.
        let tint_of = tinter(&self.tinting.tints, &self.accounts, &self.missed, id);
        let tint: Option<&dyn Fn(Option<&str>, &str) -> Option<Arc<super::worklog::tint::Tones>>> = self.tinting.tints.is_some().then_some(&tint_of);
        let narrow = self.chats.get(id).is_some_and(|c| c.narrow);
        let (window_h, look_generation) = (self.window.1, self.look_generation);
        let (Some(feed), Some(work), Some(shaper)) = (self.feed.as_mut(), if narrow { self.narrow_look.as_ref() } else { self.look.as_ref() }, self.shaper.as_mut()) else {
            // Nothing to step its list with (no window read yet): its islands' frame is not
            // left as the frame before had it, another chat's or this one's somewhere else.
            self.islands.frame_unplaced(id, now);
            return false;
        };
        let look = &work.md;
        let disclosures = self.disclosures.chat(Some(id));
        let (reduced, frozen) = (self.reduced_motion, self.frozen);
        let chat = self.chats.get_mut(id).unwrap();
        chat.touched = now;
        chat.before_label.clear();
        let was_resting = chat.activity.0.is_some();
        let mut more = false;
        // The window is this chat's (not the one before's, nor still empty while it loads).
        let ours = feed.timeline.selected() == id && (!feed.timeline.loading() || !feed.timeline.ids.is_empty());
        // Answers rolling in: useSmoothText's rhythm for each one that streams.
        let t0 = Instant::now();
        let mut moved: Vec<String> = Vec::new();
        if ours {
            for item in feed.timeline.items.values() {
                if item.kind != cadrega_core_client::ItemKind::Assistant {
                    continue;
                }
                let active = item.status == cadrega_core_client::ItemStatus::Running;
                let tracked = chat.smooth.contains_key(&item.id);
                if !active && !tracked {
                    continue;
                }
                let driver = chat.smooth.entry(item.id.clone()).or_insert_with(|| SmoothDriver::new(&item.text, reduced));
                driver.render(&item.text, active);
                driver.commit(now);
                if let Some(f) = driver.frame(now) {
                    more |= f.more;
                }
                let shown = driver.text.shown(&item.text).len();
                let key = (item.seq, shown);
                if chat.seen.get(&item.id) != Some(&key) {
                    chat.seen.insert(item.id.clone(), key);
                    moved.push(item.id.clone());
                }
                // Done rolling and done: the plain text from now on.
                if !active && !driver.rolling && driver.text.hidden == 0 {
                    chat.smooth.remove(&item.id);
                    moved.push(item.id.clone());
                }
            }
        }
        let t1 = Instant::now();
        let laid_for = chat.laid_for(look_generation);
        let made = (feed.rows_revision, view, laid_for);
        // Only answers' text moved: their pieces updated in place when they are as many, each laid
        // out again below if its text changed; else the blocks are made again.
        let mut in_place = chat.made == Some(made) && !moved.is_empty();
        if in_place {
            for id in &moved {
                let Some(item) = feed.timeline.items.get(id) else { in_place = false; break };
                let Some((pieces, streaming)) = blocks::pieces_of(item, &chat.smooth, &mut chat.chunks) else { in_place = false; break };
                let prefix = format!("prose:{id}:");
                let Some(first) = chat.list.position(&format!("{prefix}0")) else { in_place = false; break };
                let count = chat.list.items[first..].iter().take_while(|b| b.key.starts_with(&prefix)).count();
                if count != pieces.len() {
                    in_place = false;
                    break;
                }
                // Only the pieces whose text changed (at the writing edge) are touched.
                for (n, c) in pieces.iter().enumerate() {
                    if let Kind::Prose { src, hash, open_fence, streaming: st, .. } = &mut chat.list.items[first + n].data.spec.kind
                        && (*hash != c.hash || *open_fence != c.open || *st != streaming)
                    {
                        *src = c.src.clone();
                        *hash = c.hash;
                        *open_fence = c.open;
                        *st = streaming;
                        chat.signed.forget(first + n);
                    }
                }
            }
        }
        if ours && chat.row_width > 0. && (chat.made != Some(made) || (!moved.is_empty() && !in_place)) {
            chat.made = Some(made);
            chat.view = view;
            let specs = blocks::specs(feed, view, chat.row_width, &chat.smooth, &mut chat.chunks, now);
            chat.chunks.retain(|id, _| feed.timeline.items.contains_key(id));
            // The blocks' layouts carried over by key; the blocks stay in the list until
            // `replace`, which reads there the block at the view's top to hold it (and the
            // selection its keys).
            let mut old: HashMap<String, Option<Arc<Drawn>>> = chat.list.items.iter().map(|i| (i.key.clone(), i.data.drawn.clone())).collect();
            // The card at the view's top (§7 u), and the cards last laid out extended: a band a
            // page of history renamed is estimated with them, and holds that card in view.
            let held_card = chat.list.holds_position().then(|| chat.list.anchor().and_then(|(key, _)| card_at_top(&chat.list, chat.list.position(&key)?).map(|c| (key, c)))).flatten();
            let extended: HashMap<String, f32> = chat.list.items.iter().filter_map(|b| b.data.drawn.as_ref()?.out.as_ref()).flat_map(|o| o.anchors.iter().filter(|a| a.3).map(|a| (a.0.clone(), a.2))).collect();
            let band_of = |spec: &Spec| match feed.rows.get(spec.row) {
                Some(cadrega_transcript::TranscriptRow::Messages(band)) => Some(band.ids.clone()),
                _ => None,
            };
            let row_width = chat.row_width;
            let items: Vec<Item<Block>> = specs
                .into_iter()
                .map(|spec| {
                    let drawn = old.remove(&spec.key).flatten();
                    let estimate = match band_of(&spec) {
                        Some(ids) if drawn.is_none() && ids.iter().any(|id| extended.contains_key(id)) => worklog::cards::estimate(&ids, &extended, row_width).1,
                        _ => spec.estimate,
                    };
                    let height = drawn.as_ref().map_or(estimate, |d| d.laid.height);
                    Item::new(spec.key.clone(), spec.gap, height, Block { spec, drawn })
                })
                .collect();
            let top = list::PAD_TOP + if feed.timeline.before.is_some() { list::HISTORY_EDGE } else { 0. };
            // The selection stays on the blocks it was on, found by their keys.
            let keyed = |p: Option<Pos>, list: &List<Block>| p.and_then(|p| list.items.get(p.row).map(|i| (i.key.clone(), p)));
            let (anchor, head) = (keyed(chat.selection.anchor, &chat.list), keyed(chat.selection.head, &chat.list));
            let origin = chat.selection.origin.and_then(|(a, b)| Some((keyed(Some(a), &chat.list)?, keyed(Some(b), &chat.list)?)));
            // CADREGA_LIST_LOG: the block at the view's top, where it shows before and after.
            let log_before = list_log().then(|| chat.list.anchor().map(|(k, _)| (k.clone(), chat.list.get(&k).map_or(0., |i| i.y) - chat.list.shown()))).flatten();
            let (first_before, count_before) = (chat.list.items.first().map(|i| i.key.clone()), chat.list.items.len());
            chat.list.replace(items, top);
            // Its band renamed (a card put before it): the same card where it was in the view.
            if let Some((key, (card, offset))) = held_card.filter(|(key, _)| chat.list.get(key).is_none()) {
                let _ = key;
                let found = chat.list.items.iter().find_map(|b| {
                    let ids = band_of(&b.data.spec)?;
                    let n = ids.iter().position(|id| *id == card)?;
                    let top = match b.data.drawn.as_ref().and_then(|d| d.out.as_ref()).and_then(|o| o.anchors.iter().find(|a| a.0 == card)) {
                        Some(a) => a.1,
                        None => worklog::cards::estimate(&ids, &extended, row_width).0[n],
                    };
                    Some(b.y + top)
                });
                if let Some(y) = found {
                    chat.list.scroll = (y + offset).clamp(0., chat.list.max());
                }
            }
            if let Some((key, y)) = log_before {
                let after = chat.list.get(&key).map(|i| i.y - chat.list.shown());
                let prepended = first_before.and_then(|f| chat.list.position(&f)).unwrap_or(0);
                eprintln!("list {now:.1} replace: {count_before} → {} blocks, {prepended} before the first; {key} at {y:.1} → {after:?}", chat.list.items.len());
            }
            // What arrives while the chat is on screen rises in, in the open views (WorkLog's
            // `useFresh`); what was there when it was read simply is.
            for b in &chat.list.items {
                if let Kind::Prose { item, chunk: 0, .. } = &b.data.spec.kind
                    && chat.seen_items.insert(item.clone())
                    && !reduced
                    && !frozen
                    && feed.item(item).is_some_and(|i| cadrega_transcript::disclosure::is_fresh(i.created_at, view, now))
                {
                    chat.fresh.insert(item.clone(), now);
                }
            }
            let back = |k: Option<(String, Pos)>, list: &List<Block>| k.and_then(|(key, p)| list.position(&key).map(|row| Pos { row, ..p }));
            chat.selection.anchor = back(anchor, &chat.list);
            chat.selection.head = back(head, &chat.list);
            chat.selection.origin = origin.and_then(|(a, b)| Some((back(Some(a), &chat.list)?, back(Some(b), &chat.list)?)));
            if chat.selection.anchor.is_none() || chat.selection.head.is_none() {
                chat.selection.clear();
            }
        }
        let t2 = Instant::now();
        // The view's own state from the window's.
        let streaming = feed.streaming();
        if streaming {
            chat.following_until = now + list::FOLLOW_AFTER_MS;
        }
        chat.list.following = streaming || now < chat.following_until;
        chat.list.live = feed.timeline.live;
        // The agents as the work log reads them.
        if chat.executions.0 != feed.timeline.executions {
            chat.executions = (feed.timeline.executions.clone(), feed.timeline.executions.iter().filter_map(|e| serde_json::from_value(e.clone()).ok()).collect());
            // The pieces that draw them (an agents' line, the wait's) are laid out again: a
            // chat an agent started tells what it does only there (docs/orchestra.md).
            for block in &chat.list.items {
                if block.data.drawn.as_ref().and_then(|d| d.out.as_ref()).is_some_and(|o| o.reads_executions) {
                    chat.dirty.insert(block.data.spec.key.clone());
                }
            }
        }
        chat.activity.update(resting, now);
        // Lay out what is in view (and near), then a little more each frame.
        let budget_from = Instant::now();
        let viewport = chat.list.viewport;
        if was_resting != resting {
            // Resting starts the labels' clocks; resuming releases their decorations.
            chat.dirty.extend(chat.list.items.iter().map(|item| item.key.clone()));
        }
        // A copy shows its check or its chip for a moment: the block of the record copied is laid
        // out with it (its signature reads its own record's copy), and frames go on until it goes.
        // Those gone are let go of.
        chat.copied.retain(|_, until| *until > now);
        let copying = chat.copied.keys().any(|key| !key.starts_with("prose:"));
        let mut wanted: Vec<(String, String)> = Vec::new();
        let mut log = blocks::LogCx {
            references: &self.references,
            look: work,
            data: LogData { items: &feed.timeline.items, turns: &feed.timeline.turns, executions: &chat.executions.1, summaries: &chat.summaries, extra: &self.extra, tint, latest: Some(&feed.latest_sent) },
            settings: LogSettings { view, serves: self.serves, viewport: viewport.max(1.), reduced_motion: reduced, frozen, activity_at: chat.activity.0, plan_docked: self.plan_docked.contains(id) },
            disclosures,
            states: &mut chat.states,
            pictures: &self.picture_sizes,
            wanted: &mut wanted,
            copied: &chat.copied,
            islands: &self.islands.heights,
            editing: self.edit.as_ref().filter(|e| e.chat == id).map(|e| (e.item.as_str(), e.height)),
            artifact_tiles: self.artifact_on.then_some(&self.artifact_tiles),
        };
        let copies = blocks::Copies { until: &chat.copied, now };
        let range = chat.list.visible(chat.list.scroll - OVERSCAN, chat.list.scroll + viewport + OVERSCAN);
        // While the reader's hand moves the view, only what it shows is laid out whatever it
        // costs; what is near it (`OVERSCAN`), nearest first the way the view goes, then the
        // rest, within a frame's share (`SCROLL_LAYOUT_MS`): a fling into history never laid
        // out laid out the 600 px either side of the view in the frame it got there, and missed
        // the display's next. At rest the view and what is near it are laid out whole, as ever.
        let scrolling = chat.list.scrolling(now);
        let (range, view_range) = if scrolling {
            let (scroll, shown) = (chat.list.scroll, chat.list.shown());
            let view_range = chat.list.visible(scroll.min(shown), scroll.max(shown) + viewport);
            (range.start.min(view_range.start)..range.end.max(view_range.end), view_range)
        } else {
            (range.clone(), range)
        };
        let near: Vec<usize> = if chat.list.heading_up() {
            (range.start..view_range.start).rev().chain(view_range.end..range.end).collect()
        } else {
            (view_range.end..range.end).chain((range.start..view_range.start).rev()).collect()
        };
        // A miniature may be inspected while another chat animates. The last rendered
        // digits are good until a live reader shows them again. Content, width and input
        // changes still invalidate the layout during this check.
        let check_at = |block: &Block| if resting && label_viewport.is_none() {
            block.drawn.as_ref().map_or(now, |d| d.laid_at)
        } else { now };
        let dirty = &mut chat.dirty;
        // Each block's signature read again only when what it is read from moved (`Signed`).
        let signed = &mut chat.signed;
        if ours {
            signed.frame(SignKey::of(feed, &chat.list, laid_for, &chat.copied, now), chat.list.items.len());
        }
        let items = &chat.list.items;
        let mut stale_at = |i: usize| {
            let block = &items[i].data;
            let at = check_at(block);
            ours && needs_layout(block, at, dirty, laid_for, || signed.read(i, at, || blocks::signature_until(feed, &block.spec, at, copies)))
        };
        // Only against the chat's own window (`ours`). While its page is read the window is
        // empty: laid out against it, the blocks kept from the last time found none of their
        // records, people's messages and the work log's pieces fell to nothing, and everything
        // was laid out from scratch once the page came. They stay as they were laid out.
        let mut stale: Vec<usize> = view_range.clone().filter(|&i| stale_at(i)).collect();
        let in_view = stale.len();
        stale.extend(near.into_iter().filter(|&i| stale_at(i)));
        let near_end = stale.len();
        // Out of view, nearest first: below the view, then above.
        stale.extend((range.end..items.len()).chain((0..range.start).rev()).filter(|&i| stale_at(i)));
        // CADREGA_WALK_LOG: why the first block in view is laid out again.
        if crate::switches::walk_log().is_some() && in_view > 0 {
            let b = &chat.list.items[stale[0]].data;
            let why = match &b.drawn {
                None => "never laid".to_string(),
                Some(d) if d.laid_for != laid_for => format!("width/look {:?} → {:?}", d.laid_for, laid_for),
                Some(d) if d.animating => "animating".into(),
                Some(d) if dirty.contains(&b.spec.key) => "dirty".into(),
                Some(_) => "content".into(),
            };
            eprintln!("walk {:.0} stale {} {in_view} in view: {why}", crate::switches::since_start(), tail(id));
        }
        for (n, i) in stale.into_iter().enumerate() {
            // Out of view, a little each frame; nothing while the moveset moves: a chat that just
            // came laid out its whole history 3–7 ms a frame for a second, swipe after swipe.
            // Scrolling, what is near the view too, within the scroll's share.
            let budget = if scrolling { SCROLL_LAYOUT_MS } else { IDLE_LAYOUT_MS };
            if n >= in_view && ((self.moving && n >= near_end) || budget_from.elapsed().as_secs_f64() * 1000. > budget) {
                more = true;
                break;
            }
            let spec = chat.list.items[i].data.spec.clone();
            let dirtied = dirty.remove(&spec.key);
            if resting && !dirtied && let Some(old) = &chat.list.items[i].data.drawn
                && !old.animating && old.laid_for == laid_for && old.clocks.iter().any(|(_, at)| *at <= now)
                && old.signature == blocks::signature(feed, &spec, old.laid_at, copies)
            {
                chat.before_label.insert(i, old.clone());
            }
            // The card at the view's top holds still while its band is laid out again (a width
            // changed, a card above it extended): its record and how far into it the view is.
            let held = chat.list.holds_position().then(|| card_at_top(&chat.list, i)).flatten();
            let mut drawn = blocks::lay_out(shaper, look, &mut log, feed, &spec, chat.row_width, window_h, now);
            drawn.laid_for = laid_for;
            let height = drawn.laid.height;
            let held = held.and_then(|(card, offset)| Some((drawn.out.as_ref()?.anchors.iter().find(|a| a.0 == card)?.1, offset)));
            // A selection inside a block laid out again stays only where its text still is.
            for p in [chat.selection.anchor, chat.selection.head].into_iter().flatten() {
                if p.row == i && drawn.laid.texts.get(p.text).is_none_or(|t| p.at > t.para.text.len() || !t.para.text.is_char_boundary(p.at)) {
                    chat.selection.clear();
                    break;
                }
            }
            chat.list.items[i].data.drawn = Some(Arc::new(drawn));
            chat.list.set_height(i, height);
            if let Some((top, offset)) = held {
                chat.list.scroll = (chat.list.items[i].y + top + offset).clamp(0., chat.list.max());
            }
            collapse(&mut chat.list, i);
            if i + 1 < chat.list.items.len() {
                collapse(&mut chat.list, i + 1);
            }
            empty_entries(&mut chat.list, i);
        }
        // A picture never read is read wherever its block is: its size shapes the layout. One
        // read before and let go since (`load_pictures`) is read again only for a block near
        // the view, below. Asked for by every layout that missed it, a chat laid out with more
        // pictures than are kept read one and let another go without end.
        self.wanted.extend(wanted.into_iter().filter(|(id, _)| !self.picture_sizes.contains_key(id)));
        // The thumbnails the blocks in view and near still want (none for those out of sight:
        // a chat's history laid out ahead never reads its pictures; one passed by in a fling
        // and not yet read is not read).
        self.thumbs.needs.clear();
        self.pictures_near.clear();
        for i in chat.list.visible(chat.list.scroll - OVERSCAN, chat.list.scroll + viewport + OVERSCAN) {
            let block = &chat.list.items[i].data;
            for (thumb, kind) in block.drawn.as_ref().and_then(|d| d.out.as_ref()).map_or(&[][..], |o| &o.thumbs[..]) {
                self.thumbs.needs.push((id.to_string(), (thumb.clone(), kind.clone(), block.spec.key.clone())));
            }
            // The pictures these blocks draw, kept while they do; those of them let go while out
            // of view are read again: a person's (its box keeps its size without it, so nothing
            // else asks), and the work log's (those its piece was laid out without).
            let Some(drawn) = &block.drawn else { continue };
            if let Kind::User { item } | Kind::Prose { item, .. } = &block.spec.kind {
                self.artifact_wanted.extend(drawn.attachments.iter().filter_map(|a| a.artifact.as_ref()).map(|t| t.reference.clone()));
                for a in drawn.attachments.iter().filter(|a| a.picture) {
                    self.pictures_near.insert(a.id.clone());
                    let file = || {
                        let record = feed.item(item)?;
                        let files = if matches!(block.spec.kind, Kind::User { .. }) { &record.attachments } else { &record.media };
                        files.iter().flatten().find(|f| f.get("id").and_then(Value::as_str) == Some(a.id.as_str()))
                    };
                    if !self.pictures.contains_key(&a.id)
                        && let Some(kind) = file().and_then(|f| f.get("type")).and_then(Value::as_str)
                    {
                        self.wanted.push((a.id.clone(), kind.to_string()));
                    }
                }
            }
            if let Some(out) = &drawn.out {
                self.pictures_near.extend(out.hits.iter().filter_map(|h| match &h.kind {
                    HitKind::Picture(picture) => Some(picture.clone()),
                    _ => None,
                }));
                self.wanted.extend(out.wanted.iter().cloned());
            }
        }
        if crate::switches::walk_log().is_some() {
            let ms = budget_from.elapsed().as_secs_f64() * 1000.;
            if ms > 2. {
                eprintln!("walk {:.0} laid {} ({} blocks) in {ms:.1} ms", crate::switches::since_start(), tail(id), chat.list.items.len());
            }
        }
        let t3 = Instant::now();
        // What moves in view: the work log's motion (laid out again each frame), the answers
        // rising in, the pointer's fades, at the display's rate; what moves on its own clock (a
        // glyph, a number rolling, a shimmer, a spinner, a live mark) at that clock's beat only,
        // the window asked to draw then (`ambient_at`), not at every frame of the display.
        let (top, bottom) = (chat.list.shown(), chat.list.shown() + viewport);
        let drawn = chat.list.visible(top, bottom).filter_map(|i| chat.list.items[i].data.drawn.as_deref());
        // A blocked provider has no work to animate. A packet, scroll or disclosure still
        // draws immediately. An independently working child keeps its activity on screen.
        let (moving, mut ambient) = beat_of(drawn, now, frozen, resting);
        let mut sooner = |at: f64| ambient = Some(ambient.map_or(at, |a: f64| a.min(at)));
        if resting && let Some((from, to)) = label_viewport {
            let (visible_top, visible_bottom) = (top + from, (top + to).min(bottom));
            for i in chat.list.visible(visible_top, visible_bottom) {
                let item = &chat.list.items[i];
                if let Some(d) = &item.data.drawn {
                    let hover = d.hover_always || chat.hover == Some(item.data.spec.row);
                    if let Some(at) = d.next_label_in(visible_top - item.y, visible_bottom - item.y, hover) {
                        sooner(at);
                    }
                }
            }
        }
        chat.fresh.retain(|_, since| now - *since < 180.);
        more |= moving || !chat.fresh.is_empty() || now - chat.hover_since < 120. || copying;
        // The history's edge shimmers while it shows.
        if chat.loading_older && !frozen && top < list::PAD_TOP + list::HISTORY_EDGE {
            sooner(now + worklog::out::AMBIENT_MS);
        }
        self.ambient_at = match (self.ambient_at, ambient) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        };
        // The scroll: the stream followed, the edge springing back.
        if chat.list.animating() {
            chat.list.frame(now);
            more = true;
        } else {
            chat.list.frame(now);
        }
        // The fade and the button: 150 ms each way.
        let target = if chat.list.at_end() && chat.list.live { 0. } else { 1. };
        if chat.foot != target {
            let step = ((now - chat.foot_at).clamp(0., 64.) / 150.) as f32;
            chat.foot = if target > chat.foot { (chat.foot + step).min(1.) } else { (chat.foot - step).max(0.) };
            more = true;
        }
        chat.foot_at = now;
        // The islands: the pages in view where the list draws them, live once the reader has
        // left it still. A stream followed is the list's own way, not that: a page shown while
        // a turn runs goes live then, moved with the list as it glides, not after the turn.
        let stirred = chat.list.stirred();
        if stirred {
            chat.moved_at = now;
        }
        if let Some(&(rect, left)) = self.drawn_at.get(id) {
            // Its pages stop at the column's top, under the fade's foot (surfaces.rs `set_fade`):
            // a page lies over everything GPUI draws, so one under the header would lie over its
            // title and buttons, which stay crisp. Only its rows go on under the header. Under
            // the composer they go on as its rows do: the composer's page lies over them (they
            // are placed under it), clear but for the composer, and their mask has the fade's
            // foot (surfaces.rs `set_foot`).
            let below = if self.clips.contains_key(id) { 0. } else { self.footers.get(id).copied().unwrap_or(0.) };
            let seen = self.clips.get(id).copied().unwrap_or(Rect { h: rect.h + below, ..rect });
            let shown = chat.list.shown();
            let mut candidates = Vec::new();
            for i in chat.list.visible(shown, shown + viewport + below) {
                let block = &chat.list.items[i];
                let (Kind::Visual { item }, Some(v)) = (&block.data.spec.kind, block.data.drawn.as_ref().and_then(|d| d.visual)) else { continue };
                candidates.push(island_candidate(id, item, Rect { x: left + v.x, y: rect.y + block.y - shown + v.y, w: v.w, h: v.h }, seen, ours.then(|| blocks::names_still(feed, item))));
            }
            let settled = now - chat.moved_at >= super::islands::SETTLE_MS;
            // The reader's hand on this list: its pages come first in the window's budget.
            if stirred {
                self.islands.acted();
            }
            self.islands.frame(&candidates, settled, now);
            // A frame once the list has settled, and one to let go of a page out of the pool.
            if (!settled && !candidates.is_empty()) || self.islands.waiting() {
                more = true;
            }
            // A message edited in place: its editor's frame, pinned at the top while the turn
            // under it scrolls by, until the next message sent carries it away.
            if let Some(edit) = self.edit.as_mut().filter(|e| e.chat == id) {
                edit.width(chat.row_width, chat.leaf);
                edit.frame = None;
                let key = format!("user:{}", edit.item);
                if let Some(i) = chat.list.position(&key) {
                    let block = &chat.list.items[i];
                    // The editor's frame, or the bubble's block while its page opens.
                    let r = block.data.drawn.as_ref().and_then(|d| d.edit).unwrap_or(Rect { x: 0., y: 0., w: chat.row_width, h: (block.height - 22.).max(1.) });
                    let sends = |b: &Item<Block>| match &b.data.spec.kind {
                        Kind::User { item } => feed.item(item).is_some_and(|it| it.user_input.is_none() && it.questionnaire.is_none()),
                        _ => false,
                    };
                    let end = chat.list.items[i + 1..].iter().find(|b| sends(b)).map_or(chat.list.content, |b| b.y);
                    let y = super::islands::pinned(block.y + r.y - shown, r.h, end - shown);
                    edit.frame = Some(Rect { x: left + r.x, y: rect.y + y, w: r.w, h: r.h });
                    edit.clip = Some(Rect { x: left, y: seen.y, w: r.w, h: (self.window.1 - seen.y).max(1.) });
                }
            }
        } else {
            // In front with no place for its list this frame (its column shows no timeline: the
            // floating card closed over a tool in the full view): the islands' last frame is the
            // chat before's, whose pages would stay placed where they were, over this chat's page.
            self.islands.frame_unplaced(id, now);
            more |= self.islands.waiting();
        }
        // Pages before and after, as the reader nears an end; earlier records on their way show
        // at the history's edge (`HistoryEdge`), as long as their page is.
        let more_above = feed.timeline.before.is_some_and(|b| b != 0);
        chat.list.more_above = ours && more_above;
        // A chapter asked for that is not loaded: its pages are read first (`go_to_chapter`).
        let chasing = chat.jump_to.as_ref().filter(|(run, ..)| !feed.timeline.items.values().any(|i| i.run_id == *run && i.kind == cadrega_core_client::ItemKind::User)).map(|(_, _, older)| *older);
        // A page that could not be read (the core busy, or gone) is not asked for again at once:
        // with the reader still near that end every frame asked anew, a call and its thread
        // each. What the window throws is read here and nowhere else.
        if !feed.timeline.thrown.is_empty() {
            feed.timeline.thrown.clear();
            self.page_failed = now;
        }
        let may_page = ours && now - self.page_failed >= PAGE_RETRY_MS;
        if may_page && chasing.is_some() && !feed.timeline.loading() && !feed.timeline.paging() {
            match chasing {
                Some(true) if more_above => {
                    feed.timeline.older();
                    chat.loading_older = feed.timeline.paging();
                }
                Some(false) if feed.timeline.after.is_some_and(|a| a != 0) => feed.timeline.newer(),
                _ => chat.jump_to = None,
            }
        } else if may_page && !feed.timeline.loading() && !feed.timeline.paging() {
            match chat.list.wants(more_above, feed.timeline.after.is_some_and(|a| a != 0), now) {
                Some(Page::Older) => {
                    feed.timeline.older();
                    if !chat.loading_older {
                        chat.older_since = now;
                    }
                    chat.loading_older = feed.timeline.paging();
                    if list_log() {
                        eprintln!("list {now:.1} older asked at scroll {:.0}, speed {:.2} px/ms", chat.list.scroll, chat.list.speed(now));
                    }
                }
                Some(Page::Newer) => feed.timeline.newer(),
                None => {}
            }
        }
        if chat.loading_older && !(ours && feed.timeline.paging()) {
            chat.loading_older = false;
        }
        // The web client evicts from the head only while the view follows the tail.
        feed.timeline.follow_tail = chat.list.pinned;
        let ms = |a: Instant, b: Instant| b.duration_since(a).as_secs_f64() * 1000.;
        let t4 = Instant::now();
        for (k, v) in [ms(t0, t1), ms(t1, t2), ms(t2, t3), ms(t3, t4)].into_iter().enumerate() {
            if self.parts[k + 1].len() < 100_000 {
                self.parts[k + 1].push(v);
            }
        }
        // CADREGA_LIST_LOG: each frame of the chat in front, for the checks (scroll, the pull
        // past an edge, the content, the block at the view's top and where it shows, the
        // window's ends, what is being read in).
        if list_log() {
            let l = &chat.list;
            let shown = l.shown();
            let top = l.items.get(l.visible(shown, shown + 1.).start).map(|i| (i.key.as_str(), i.y - shown));
            let rect = self.drawn_at.get(id).map(|(r, left)| (r.x, r.y, r.w, r.h, *left)).unwrap_or_default();
            let last = l.items.last().map(|i| (i.key.as_str(), rect.1 + i.bottom() - shown));
            eprintln!(
                "list {now:.1} chat {id} rect {:.1},{:.1},{:.1},{:.1} left {:.1} width {:.1} last {:?} input {:.1} scroll {:.1} over {:.1} content {:.0} view {:.0} blocks {} top {:?} pinned {} older {} loading {} laid {}/{}",
                rect.0,
                rect.1,
                rect.2,
                rect.3,
                rect.4,
                chat.row_width,
                last,
                l.input,
                l.scroll,
                l.over,
                l.content,
                l.viewport,
                l.items.len(),
                top,
                l.pinned,
                feed.timeline.before.is_some_and(|b| b != 0),
                feed.timeline.loading(),
                l.items.iter().filter(|i| i.data.drawn.is_some()).count(),
                l.items.len()
            );
            chat.list.input = 0.;
        }
        if crate::switches::timeline_debug().is_some() {
            thread_local!(static SAID: std::cell::RefCell<String> = Default::default());
            let l = &chat.list;
            let line = format!("timeline {id}: {} blocks, scroll {:.0}/{:.0} (content {:.0}, view {:.0}), pinned {}, live {}, following {}, at end {}, loading {}, foot {:.1}", l.items.len(), l.scroll, l.max(), l.content, l.viewport, l.pinned, l.live, l.following, l.at_end(), feed.timeline.loading(), chat.foot);
            SAID.with(|said| {
                if *said.borrow() != line {
                    eprintln!("{line}");
                    *said.borrow_mut() = line;
                }
            });
        }
        more
    }

    /// Reads the pictures the rows asked for from the core and decodes them, off this thread;
    /// each one read lays its row out again at its proportions.
    fn load_pictures(&mut self, cx: &mut Context<Self>) {
        if !self.serves.media() {
            return;
        }
        // Those a block near the view draws are the most recently drawn: the budget lets go of
        // the others first.
        for id in &self.pictures_near {
            if let Some(at) = self.pictures.get_index_of(id) {
                let last = self.pictures.len() - 1;
                self.pictures.move_index(at, last);
            }
        }
        let Some(client) = self.client.clone() else { return };
        for (id, kind) in std::mem::take(&mut self.wanted) {
            if self.pictures.contains_key(&id) {
                continue;
            }
            self.pictures.insert(id.clone(), None);
            let format = match kind.as_str() {
                "image/jpeg" => gpui::ImageFormat::Jpeg,
                "image/gif" => gpui::ImageFormat::Gif,
                "image/webp" => gpui::ImageFormat::Webp,
                _ => gpui::ImageFormat::Png,
            };
            let call = client.attachment(&id, 64 * 1024 * 1024);
            let renderer = cx.svg_renderer();
            cx.spawn(async move |this, cx| {
                let decoded = match call.await {
                    // Kept no larger than the column shows it, its own size told for the layout.
                    Ok(bytes) => {
                        cx.background_spawn(async move {
                            let image = gpui::Image::from_bytes(format, bytes).to_image_data(renderer).ok()?;
                            let size = image.size(0);
                            Some((super::budget::shrink(image, super::budget::PICTURE_SIDE), size))
                        })
                        .await
                    }
                    Err(_) => None,
                };
                let _ = this.update(cx, |t, cx| {
                    // Not read: its box stays at 4:3, empty, as the page's "Image unavailable".
                    let Some((image, size)) = decoded else {
                        t.picture_sizes.insert(id.clone(), (4., 3.));
                        t.relayout_picture(&id);
                        t.extra.failed_pictures.insert(id);
                        cx.notify();
                        return;
                    };
                    t.picture_sizes.insert(id.clone(), (size.width.0 as f32, size.height.0 as f32));
                    t.extra.pictures.insert(id.clone(), image.clone());
                    t.relayout_picture(&id);
                    t.pictures.insert(id, Some(image));
                    t.dirty_logs();
                    // Past the budget (a count and bytes) the least recently drawn go, but none a
                    // block near the view draws: it would be asked for again at once. Each keeps
                    // its size: what is laid out by it stays as it is, and asks for nothing.
                    let entries: Vec<(String, usize)> = t.pictures.iter().map(|(id, image)| (id.clone(), image.as_ref().map_or(0, |i| super::budget::bytes(i)))).collect();
                    let entries: Vec<(&str, usize)> = entries.iter().map(|(id, b)| (id.as_str(), *b)).collect();
                    let gone: Vec<String> = super::budget::over(&entries, |id| t.pictures_near.contains(id), super::budget::PICTURES, super::budget::PICTURE_BYTES).into_iter().map(str::to_string).collect();
                    for old in gone {
                        if let Some(image) = t.pictures.shift_remove(&old) {
                            t.extra.pictures.remove(&old);
                            // Its texture too: GPUI keeps an image's tiles until told.
                            if let Some(image) = image {
                                cx.drop_image(image, None);
                            }
                        }
                    }
                    cx.notify();
                });
            })
            .detach();
        }
    }

    /// Reads the thumbnails the blocks in view still want (`thumbs.needs`, this frame's),
    /// `THUMBS_AT_ONCE` at a time, and cuts and shrinks each off this thread (`thumbnail`):
    /// only the blocks waiting for one are laid out again when it comes, and it rises in from
    /// then. One read since its block was laid out lays it out again at once. Past `THUMBS`
    /// kept, the first read go down to three quarters, their textures too, and the work log is
    /// laid out again once (a block may still draw one of them).
    fn load_thumbs(&mut self, cx: &mut Context<Self>) {
        if !self.serves.media() {
            self.thumbs.needs.clear();
            return;
        }
        let needs = std::mem::take(&mut self.thumbs.needs);
        let mut start: Vec<(String, String)> = Vec::new();
        for (chat, (id, kind, key)) in &needs {
            if self.extra.thumbs.contains_key(id) {
                if let Some(view) = self.chats.get_mut(chat) {
                    view.dirty.insert(key.clone());
                }
            } else if !self.thumbs.failed.contains(id) && !self.thumbs.flying.contains(id) && !start.iter().any(|(s, _)| s == id) {
                start.push((id.clone(), kind.clone()));
            }
        }
        let free = THUMBS_AT_ONCE.saturating_sub(self.thumbs.flying.len());
        self.thumbs.queued = start.len().saturating_sub(free);
        start.truncate(free);
        for (chat, (id, _, key)) in needs {
            if self.thumbs.flying.contains(&id) || start.iter().any(|(s, _)| *s == id) {
                self.thumbs.waiting.entry(id).or_default().insert((chat, key));
            }
        }
        let Some(client) = self.client.clone() else { return };
        for (id, kind) in start {
            self.thumbs.flying.insert(id.clone());
            let format = match kind.as_str() {
                "image/jpeg" => image::ImageFormat::Jpeg,
                "image/gif" => image::ImageFormat::Gif,
                "image/webp" => image::ImageFormat::WebP,
                _ => image::ImageFormat::Png,
            };
            let call = client.attachment(&id, 64 * 1024 * 1024);
            cx.spawn(async move |this, cx| {
                let thumb = match call.await {
                    Ok(bytes) => cx.background_spawn(async move { thumbnail(&bytes, format) }).await,
                    Err(_) => None,
                };
                let _ = this.update(cx, |t, cx| {
                    t.thumbs.flying.remove(&id);
                    match thumb {
                        Some(image) => {
                            t.extra.thumbs.insert(id.clone(), (image, epoch_ms()));
                            t.thumbs.order.push_back(id.clone());
                        }
                        // Not read: its place on the line stays empty.
                        None => {
                            t.thumbs.failed.insert(id.clone());
                        }
                    }
                    for (chat, key) in t.thumbs.waiting.remove(&id).into_iter().flatten() {
                        if let Some(view) = t.chats.get_mut(&chat) {
                            view.dirty.insert(key);
                        }
                    }
                    if t.extra.thumbs.len() > THUMBS {
                        while t.extra.thumbs.len() > THUMBS * 3 / 4 {
                            let Some(old) = t.thumbs.order.pop_front() else { break };
                            if let Some((image, _)) = t.extra.thumbs.remove(&old) {
                                cx.drop_image(image, None);
                            }
                        }
                        t.dirty_logs();
                    }
                    cx.notify();
                });
            })
            .detach();
        }
    }

    /// An island's page told its height for a generation: its block is laid out again. False
    /// when the height is not taken (another generation's, or the one it has).
    pub fn island_size(&mut self, surface: &str, generation: u64, height: f32) -> bool {
        let Some(item) = self.islands.told(surface, generation, height) else { return false };
        let key = format!("visual:{item}");
        for view in self.chats.values_mut() {
            if view.list.position(&key).is_some() {
                view.dirty.insert(key.clone());
            }
        }
        true
    }

    /// The island under a window point, if one is placed there this frame: its surface.
    pub fn island_at(&self, position: Point<Pixels>) -> Option<String> {
        let (x, y) = (f32::from(position.x), f32::from(position.y));
        // The diff card's preview, over the list (and its other islands) where it shows; a
        // message's editor with its menus.
        if self.diff.at(x, y) {
            return Some(super::islands::DIFF_SURFACE.to_string());
        }
        if let Some(e) = self.edit.as_ref().filter(|e| e.at(x, y)) {
            return Some(super::islands::edit_surface(&e.item));
        }
        self.islands.at(x, y).map(|s| s.id.clone())
    }

    /// The diff card under a point of a chat's content and its file row there, in the window:
    /// the card's run and frame, the row's path and frame.
    fn diff_at(&self, chat: &str, x: f32, y: f32) -> Option<(String, Rect, Option<(String, Rect)>)> {
        let view = self.chats.get(chat)?;
        let (rect, left) = *self.drawn_at.get(chat)?;
        let shown = view.list.shown();
        for i in view.list.visible(y - 1., y + 1.) {
            let item = &view.list.items[i];
            let Some(out) = item.data.drawn.as_ref().and_then(|d| d.out.as_ref()) else { continue };
            if y < item.y || y >= item.bottom() {
                continue;
            }
            let (lx, ly) = (x, y - item.y);
            let inside = |r: &Rect| lx >= r.x && lx < r.x + r.w && ly >= r.y && ly < r.y + r.h;
            let window = |r: &Rect| Rect { x: left + r.x, y: rect.y + item.y - shown + r.y, w: r.w, h: r.h };
            let Some((run, card)) = out.hits.iter().find_map(|h| match &h.kind {
                HitKind::Region(run) if inside(&h.rect) => Some((run.clone(), window(&h.rect))),
                _ => None,
            }) else {
                continue;
            };
            let row = out.hits.iter().find_map(|h| match &h.kind {
                HitKind::Review { run: r, path: Some(path) } if *r == run && inside(&h.rect) => Some((path.clone(), window(&h.rect))),
                _ => None,
            });
            return Some((run, card, row));
        }
        None
    }

    /// The diff card of a run in a chat's view, in the window, if it is laid out in view.
    fn diff_card(&self, chat: &str, run: &str) -> Option<Rect> {
        let view = self.chats.get(chat)?;
        let (rect, left) = *self.drawn_at.get(chat)?;
        let shown = view.list.shown();
        view.list.visible(shown, shown + rect.h).find_map(|i| {
            let item = &view.list.items[i];
            let out = item.data.drawn.as_ref().and_then(|d| d.out.as_ref())?;
            out.hits.iter().find_map(|h| match &h.kind {
                HitKind::Region(r) if r == run => Some(Rect { x: left + h.rect.x, y: rect.y + item.y - shown + h.rect.y, w: h.rect.w, h: h.rect.h }),
                _ => None,
            })
        })
    }

    /// Updates `view.hover`, `view.hit` and `Event::CardTip` for the chat in front against
    /// `position` (window coordinates). Called on pointer motion (`allow_new_tip = true`) and
    /// each frame while the timeline scrolls or shifts under a stationary pointer
    /// (`allow_new_tip = false` so scrolling clears stale card hover/tips without flashing new
    /// tooltips on cards gliding underneath).
    fn sync_hover(&mut self, position: Option<Point<Pixels>>, allow_new_tip: bool, cx: &mut Context<Self>) -> bool {
        let front = self.front.clone();
        let point = position.and_then(|pos| self.at(pos)).filter(|(c, ..)| *c == front);
        let hovered_row = point.as_ref().and_then(|(_, _, y)| {
            let view = self.chats.get(&front)?;
            let i = view.list.items.partition_point(|b| b.y <= *y).checked_sub(1)?;
            Some(view.list.items[i].data.spec.row)
        });
        let at = self.drawn_at.get(&front).copied();
        let mut changed = false;
        let mut hide_tip = None;
        let mut show_tip = None;
        if let Some(view) = self.chats.get_mut(&front) {
            if view.hover != hovered_row {
                view.hover = hovered_row;
                changed = true;
            }
            // What the work log reveals under the pointer fades in and out (120 ms).
            let hit = point.as_ref().and_then(|(_, x, y)| Self::log_hit(view, *x, *y));
            if view.hit != hit {
                view.was = view.hit;
                view.hit = hit;
                view.hover_since = epoch_ms();
                changed = true;
            }
            // A sent card's tip: what its chat is doing (cards.rs). Dismiss when the pointer is
            // no longer over that tip or when scrolling moved its anchor away from where the
            // tooltip popover was anchored.
            let mut hot_link = None;
            let now_tip = Self::card_tip(view, hit, at).or_else(|| {
                if hit.is_some() { return None; }
                let (_, x, y) = point.as_ref()?;
                let (area, left) = at?;
                let link = Self::prose_link(view, *x, *y)?;
                hot_link = Some(link.position);
                let r = link.rect;
                let anchor = (left + r.x, area.y + r.y - view.list.shown(), r.w, r.h);
                Some(("reply-link".into(), link.preview()?, anchor))
            });
            if view.hot_link != hot_link {
                view.hot_link = hot_link;
                changed = true;
            }
            let same_tip = match (&view.card_tip, &now_tip) {
                (Some((item_a, text_a, anchor_a)), Some((item_b, text_b, anchor_b))) => {
                    item_a == item_b && text_a == text_b && (anchor_a.1 - anchor_b.1).abs() <= 1.0 && (anchor_a.0 - anchor_b.0).abs() <= 1.0
                }
                (None, None) => true,
                _ => false,
            };
            if !same_tip {
                if let Some(was) = view.card_tip.take() {
                    hide_tip = Some(was);
                }
                if allow_new_tip
                    && let Some(now) = now_tip
                {
                    view.card_tip = Some(now.clone());
                    show_tip = Some(now);
                }
                changed = true;
            }
        }
        if let Some((item, text, anchor)) = hide_tip {
            self.say(cx, Event::CardTip { item, text, anchor, hovered: false });
        }
        if let Some((item, text, anchor)) = show_tip {
            self.say(cx, Event::CardTip { item, text, anchor, hovered: true });
        }
        changed
    }

    /// Reconciles hover, card-head hit and `CardTip` under a stationary pointer after scroll or
    /// layout shifts, mirroring `diff_frame` so v7 card headers never remain stuck in hover/tip.
    fn hover_frame(&mut self, active: bool, cx: &mut Context<Self>) -> bool {
        let front = self.front.clone();
        let has_hover = self.chats.get(&front).is_some_and(|v| v.hover.is_some() || v.hit.is_some() || v.card_tip.is_some());
        if !has_hover {
            return false;
        }
        let over_list = active
            && self.dragging.is_none()
            && !self.diff.over
            && self.island_at(self.mouse).is_none()
            && self.contains(f32::from(self.mouse.x), f32::from(self.mouse.y));
        self.sync_hover(over_list.then_some(self.mouse), false, cx)
    }

    /// The row under the pointer shows its actions, and the work log's hit reveals hover/tip.
    fn mouse_move_hover(&mut self, position: Point<Pixels>, cx: &mut Context<Self>) {
        if self.sync_hover(Some(position), true, cx) {
            cx.notify();
        }
    }

    /// Each frame, the diff card's preview: what is under a still pointer once the content
    /// moved, a card in view (the page is opened for it), and what closes it.
    fn diff_frame(&mut self, active: bool) {
        let front = self.front.clone();
        if !self.diff.over && (self.diff.card.is_some() || self.diff.row.is_some()) {
            let (x, y) = (f32::from(self.mouse.x), f32::from(self.mouse.y));
            let under = self.at(self.mouse).and_then(|(chat, cx_, cy)| self.diff_at(&chat, cx_, cy)).filter(|_| self.contains(x, y));
            self.diff.pointed(&front, under, false);
        }
        self.diff.card_in_view = self.chats.get(&front).zip(self.drawn_at.get(&front)).is_some_and(|(view, &(rect, left))| {
            let clip = self.clips.get(&front).unwrap_or(&rect);
            let shown = view.list.shown();
            view.list.visible(shown, shown + rect.h).any(|i| {
                let block = &view.list.items[i];
                let top = rect.y + block.y - shown;
                block.data.drawn.as_ref().and_then(|d| d.out.as_ref()).is_some_and(|out| out.hits.iter().any(|hit| {
                    let r = &hit.rect;
                    matches!(hit.kind, HitKind::Region(_)) && left + r.x < clip.x + clip.w && left + r.x + r.w > clip.x
                        && top + r.y < clip.y + clip.h && top + r.y + r.h > clip.y
                }))
            })
        });
        let card = self.diff.run.clone().and_then(|run| self.diff_card(&front, &run));
        self.diff.frame(&front, card, active);
    }

    /// What the work log reads besides the records changed: its pieces are laid out again.
    fn dirty_logs(&mut self) {
        for view in self.chats.values_mut() {
            let keys: Vec<String> = view.list.items.iter().filter(|b| matches!(b.data.spec.kind, Kind::Log { .. })).map(|b| b.key.clone()).collect();
            view.dirty.extend(keys);
        }
    }

    /// Use the same work-log fields for a snapshot and its subsequent stream records.
    fn chats_from(&mut self, bootstrap: &Value) {
        let Some(list) = bootstrap.get("conversations").and_then(Value::as_array) else { return };
        for c in list {
            if let Some(id) = c.get("id").and_then(Value::as_str) {
                let value = <cadrega_core_client::Conversation as serde::Deserialize>::deserialize(c)
                    .map(|row| chat_value(&row)).unwrap_or_else(|_| c.clone());
                self.extra.chats.insert(id.to_string(), value);
            }
        }
        self.dirty_logs();
    }

    /// The turns' diffs into what the work log reads, when they changed; and the files of
    /// each finished turn with files, asked for as the diff card asks (`review.summary` on
    /// the turn, again at each revision of its diff).
    fn sync_extra(&mut self, cx: &mut Context<Self>) {
        let Some(feed) = self.feed.as_ref() else { return };
        let mut h = std::collections::hash_map::DefaultHasher::new();
        {
            use std::hash::Hash;
            // A diff changes with its revision (the counts, the files and the state with it).
            for (run, diff) in &feed.timeline.diffs {
                run.hash(&mut h);
                diff.as_ref().map(|d| (d.get("revision").map(|r| r.to_string()), d.get("state").map(|r| r.to_string()))).hash(&mut h);
            }
            feed.timeline.selected().hash(&mut h);
        }
        let seen = std::hash::Hasher::finish(&h);
        if seen != self.diffs_seen {
            self.diffs_seen = seen;
            self.extra.diffs = feed.timeline.diffs.iter().filter_map(|(run, d)| Some((run.clone(), d.clone()?))).collect();
            self.dirty_logs();
        }
        let Some(feed) = self.feed.as_ref() else { return };
        let Some(client) = self.client.clone() else { return };
        let conversation = feed.timeline.selected().to_string();
        let Some(chat) = self.chats.get(&conversation) else { return };
        for run in feed.timeline.diffs.keys() {
            if self.marks.summaries.len() == SUMMARIES_AT_ONCE {
                break;
            }
            let Some(diff) = summary_diff(feed, run) else { continue };
            if chat.summaries.get(run).is_some_and(|(revision, _)| revision.as_ref() == diff.get("revision")) {
                continue;
            }
            let started = Started::summary(self.connection, feed, run, diff);
            if !self.marks.ask_summary(&started) {
                continue;
            }
            let call = client.call("review.summary", json!({ "scope": { "kind": "turn", "conversationId": conversation, "runId": run } }));
            cx.spawn(async move |this, cx| {
                let answer = call.await;
                let _ = this.update(cx, |t, cx| {
                    if finish_summary(&mut t.marks, t.connection, t.feed.as_ref(), &mut t.chats, started, answer.ok()) {
                        t.dirty_logs();
                    }
                    cx.notify();
                });
            })
            .detach();
        }
    }

    /// A page of a part's history (`history show`), for the row that asked; an error is said
    /// under the part, as the details say it.
    fn read_history(&mut self, chat: &str, key: String, conversation: String, item: String, part: String, offset: usize, cx: &mut Context<Self>) {
        if !self.serves.history() {
            return;
        }
        let Some(client) = self.client.clone() else { return };
        let call = client.call("history", json!({ "action": "show", "conversationId": conversation, "itemId": item, "partId": part, "offset": offset }));
        let (chat, slot) = (chat.to_string(), format!("{item}:{part}"));
        cx.spawn(async move |this, cx| {
            let page = match call.await {
                Ok(page) => page,
                Err(error) => json!({ "error": cadrega_i18n::tf("shell.worklog.errorDetail", &[("error", &(error).to_string())]) }),
            };
            let _ = this.update(cx, |t, cx| {
                t.extra.history.insert(slot, page);
                if let Some(view) = t.chats.get_mut(&chat) {
                    view.dirty.insert(key);
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// Voce & Chiamate 3.5: a call's card opened in place for the first time: its transcript
    /// (`voice.call.get`) into `Extra.calls`, kept for the window's life (the card opens again at
    /// once), «Carico trascrizione…» until it comes; a failure says so in the card.
    fn read_call(&mut self, chat: &str, key: String, call: String, cx: &mut Context<Self>) {
        if self.extra.calls.get(&call).is_some_and(|v| v.get("loading").is_none() && v.get("error").is_none()) {
            return;
        }
        let Some(client) = self.client.clone() else {
            self.extra.calls.insert(call, json!({ "error": "no core" }));
            return;
        };
        self.extra.calls.insert(call.clone(), json!({ "loading": true }));
        let asked = client.voice_call_get(&call);
        let chat = chat.to_string();
        cx.spawn(async move |this, cx| {
            let record = match asked.await {
                Ok(record) if record.is_object() => record,
                Ok(_) => json!({ "error": "not a call" }),
                Err(error) => json!({ "error": cadrega_i18n::tf("shell.worklog.errorDetail", &[("error", &(error).to_string())]) }),
            };
            let _ = this.update(cx, |t, cx| {
                t.extra.calls.insert(call, record);
                if let Some(view) = t.chats.get_mut(&chat) {
                    view.dirty.insert(key);
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// Whether a turn of the chat in front runs (for the islands' log).
    pub fn streaming(&self) -> bool {
        self.feed.as_ref().is_some_and(|f| f.streaming())
    }

    /// The still of a page an agent showed, in the theme drawn (VisualBlock's `<picture>`:
    /// light's in the light, else dark's): its path of the core's, with the key.
    ///
    /// Of a record the window does not hold (its chat is not the one read: the chat a switch is
    /// leaving, the one coming before its page is read), the path its still was last read by,
    /// while that still is kept: its page, no island there, would be drawn as nothing.
    fn still_of(&self, item: &str) -> Option<String> {
        self.still_read(item).or_else(|| self.still_paths.get(item).cloned())
    }

    /// The still's path as the record in the window names it.
    fn still_read(&self, item: &str) -> Option<String> {
        let key = self.asset_key.as_ref()?;
        let visual = self.feed.as_ref()?.item(item)?.rest.get("visual").filter(|v| !v.is_null())?;
        let light = self.look.as_ref().is_some_and(|l| l.md.mode == crate::kit::Mode::Light);
        let client = self.client.as_ref();
        still_path(visual, light, key, |element, route, params| client.map(|c| c.read_capability(element, route, params, &[])))
    }


    /// What shows of each page in view, for the checks (`picture` in script.rs, with
    /// CADREGA_SHELL_CHECK=1): its live island (`live`), the island opening over its still
    /// (`opening`), its still (`still`), or nothing at all (`hole`).
    pub fn visual_report(&self) -> String {
        self.islands
            .seen
            .iter()
            .map(|c| {
                let slot = self.islands.slots.iter().find(|s| s.item == c.item);
                let still = self.still_of(&c.item).and_then(|p| self.stills.get(&p).cloned().flatten()).is_some();
                let shows = match (slot.map(|s| s.shown), still) {
                    (Some(true), _) => "live",
                    (Some(false), true) => "opening",
                    (None, true) => "still",
                    _ => "hole",
                };
                format!("visual {}: {shows} {:.0}x{:.0}", c.item, c.clip.w, c.clip.h)
            })
            .collect::<Vec<_>>()
            .join("; ")
    }

    /// Reads the stills of the front chat's pages in its list, once each.
    fn load_stills(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.serves.media() {
            return;
        }
        let Some(client) = self.client.clone() else { return };
        let Some(view) = self.chats.get(&self.front) else { return };
        // Only the pages in view and within `OVERSCAN` of it are read and kept: the rest of the
        // chat's history goes as any other chat's (it pinned the whole history over the budget).
        let items = visuals_near(&view.list);
        // Each record's path as the window names it now, kept for when it no longer does.
        for item in &items {
            if let Some(path) = self.still_read(item) {
                self.still_paths.insert(item.clone(), path);
            }
        }
        // Those near the view are the most recently shown; past the budget (a count and bytes)
        // the least recently shown go, their textures with them: they were kept decoded for good,
        // every page still of every chat read this session.
        let here: HashSet<String> = items.iter().filter_map(|i| self.still_of(i)).collect();
        for path in &here {
            if let Some(at) = self.stills.get_index_of(path) {
                let last = self.stills.len() - 1;
                self.stills.move_index(at, last);
            }
        }
        let entries: Vec<(String, usize)> = self.stills.iter().map(|(p, image)| (p.clone(), image.as_ref().map_or(0, |i| super::budget::bytes(i)))).collect();
        let entries: Vec<(&str, usize)> = entries.iter().map(|(p, b)| (p.as_str(), *b)).collect();
        let gone: Vec<String> = super::budget::over(&entries, |p| here.contains(p), super::budget::STILLS, super::budget::STILL_BYTES).into_iter().map(str::to_string).collect();
        for path in gone {
            if let Some(Some(image)) = self.stills.shift_remove(&path) {
                // This runs in the window's own frame, when GPUI holds the window apart
                // from its others: named, or its tile would stay.
                cx.drop_image(image, Some(&mut *window));
            }
        }
        for item in items {
            let Some(path) = self.still_of(&item) else { continue };
            if self.stills.contains_key(&path) {
                continue;
            }
            self.stills.insert(path.clone(), None);
            let call = client.fetch(&path, 32 * 1024 * 1024);
            let renderer = cx.svg_renderer();
            cx.spawn(async move |this, cx| {
                let decoded = match call.await {
                    Ok(bytes) => {
                        // The core's stills are JPEG; read what the bytes are.
                        let format = if bytes.starts_with(b"\x89PNG") { gpui::ImageFormat::Png } else { gpui::ImageFormat::Jpeg };
                        cx.background_spawn(async move { gpui::Image::from_bytes(format, bytes).to_image_data(renderer).ok() }).await
                    }
                    Err(error) => {
                        if crate::switches::island_log().is_some() {
                            eprintln!("still {path}: {error}");
                        }
                        None
                    }
                };
                let _ = this.update(cx, |t, cx| {
                    if crate::switches::island_log().is_some() {
                        eprintln!("still {path}: {}", if decoded.is_some() { "read" } else { "not read" });
                    }
                    t.stills.insert(path, decoded);
                    cx.notify();
                });
            })
            .detach();
        }
        // A path is kept as long as its still is.
        let stills = &self.stills;
        self.still_paths.retain(|_, path| stills.contains_key(path));
    }

    /// A picture was read: people's messages are laid out again at its proportions.
    /// Artefatti v3: whether a message's artifacts are tiles here (this Mac's chats, a core to
    /// ask), and what the core has said of them since the last frame: the people's messages are
    /// laid out again when it has (a tile's shape, a picture come, a sketch no longer).
    fn artifacts_known(&mut self, cx: &App) {
        use crate::artifact_thumbs::{Appearance, Tiles, answers_revision, pictures_revision, ready_paths};
        let on = self.serves.media() && crate::artifact_thumbs::serves(cx);
        let mode = Appearance::of(self.look.as_ref().map_or(crate::kit::Mode::Dark, |l| l.md.mode));
        let (answers, pictures) = (answers_revision(cx), pictures_revision(cx));
        if on != self.artifact_on || mode != self.artifact_mode || (on && answers != self.artifact_rev) {
            self.artifact_on = on;
            self.artifact_mode = mode;
            self.artifact_rev = answers;
            self.artifact_pictures = pictures;
            self.artifact_tiles = if on { Tiles::of(cx, mode) } else { Tiles::default() };
            self.relayout_people();
            return;
        }
        // Only pictures read or let go: laid out again, only the messages whose tiles change
        // between their picture and their sketch.
        if on && pictures != self.artifact_pictures {
            self.artifact_pictures = pictures;
            self.artifact_tiles.ready = ready_paths(cx);
            let tiles = &self.artifact_tiles;
            for view in self.chats.values_mut() {
                let changed: Vec<String> = view
                    .list
                    .items
                    .iter()
                    .filter(|b| b.data.drawn.as_ref().is_some_and(|d| d.attachments.iter().filter_map(|a| a.artifact.as_ref()).any(|t| t.sketch != tiles.sketch(&t.paths))))
                    .map(|b| b.key.clone())
                    .collect();
                view.dirty.extend(changed);
            }
        }
    }

    fn relayout_people(&mut self) {
        for view in self.chats.values_mut() {
            let keys: Vec<String> = view.list.items.iter().filter(|b| matches!(b.data.spec.kind, Kind::User { .. })).map(|b| b.key.clone()).collect();
            view.dirty.extend(keys);
        }
    }

    /// Reflow just the messages and replies that used this picture's provisional size.
    fn relayout_picture(&mut self, id: &str) {
        for view in self.chats.values_mut() {
            let keys = view.list.items.iter().filter(|b| b.data.drawn.as_ref().is_some_and(|d| d.attachments.iter().any(|a| a.id == id))).map(|b| b.key.clone());
            view.dirty.extend(keys);
        }
    }

    /// Lets go of the chats out of sight past the budget, the least recent first. They are
    /// counted when what the count is of may have moved (`Trimmed`): a chat kept or let go,
    /// another in front, another in or out of sight, or a second gone by; the same chats go as
    /// at every frame, the blocks laid out ahead meanwhile a second later at most. True when
    /// counted.
    fn trim(&mut self) -> bool {
        let now = Instant::now();
        let seen = seen_mark(self.drawn_at.keys());
        let counted = !self.trimmed.as_ref().is_some_and(|t| t.stands(self.chats.len(), &self.front, seen, now));
        if counted {
            trim_chats(&mut self.chats, |id| id == self.front || self.drawn_at.contains_key(id));
            // Against the chats left: the count stands for them.
            self.trimmed = Some(Trimmed { at: now, chats: self.chats.len(), front: self.front.clone(), seen });
        }
        // The chapters listed for a chat let go with it (`chapters.list`: every turn's text).
        let chats = &self.chats;
        self.listed.retain(|id, _| chats.contains_key(id));
        self.marks.listing_failed.retain(|id, _| chats.contains_key(id));
        counted
    }

    /// The chat's place on screen this frame (the rows' left and width from the column, as
    /// `.message-list` sits in it), and its viewport.
    pub fn place(&mut self, chat: &str, rect: Rect, column: (f32, f32, f32)) {
        let Some(view) = self.chats.get_mut(chat) else { return };
        let (x, w, narrow) = column;
        // `.message-list`: `calc(100% - 2 * --timeline-gutter)` up to `--timeline-width`, `calc(100% - 24px)` in a narrow
        // column, 5 px right of centre while the column has the room (runtime.css); narrower
        // by `narrow` beside the docked activity panel, still centred (activityMotion.ts).
        fit_column(view, w, narrow, rect.h);
        let row_w = view.row_width;
        let left = x + super::style::row_center(w) - row_w / 2. + 5.;
        self.drawn_at.insert(chat.to_string(), (rect, left));
    }

    /// The pointer: the chat under it, and the point in its content (from the rows' left).
    fn at(&self, position: Point<Pixels>) -> Option<(String, f32, f32)> {
        let (x, y) = (f32::from(position.x), f32::from(position.y));
        let (chat, (rect, left)) = self.drawn_at.iter().find(|(id, (r, _))| **id == self.front && x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h && self.seen(id, x, y))?;
        let view = self.chats.get(chat)?;
        Some((chat.clone(), x - left, y - rect.y + view.list.shown()))
    }

    /// The link under a point of a chat's content.
    fn link_at(view: &ChatView, x: f32, y: f32) -> Option<String> {
        Self::prose_link(view, x, y).map(|link| link.href.to_owned())
    }

    fn prose_link(view: &ChatView, x: f32, y: f32) -> Option<LinkHit<'_>> {
        let range = view.list.visible(y - 1., y + 1.);
        for i in range {
            let item = &view.list.items[i];
            let Some(drawn) = &item.data.drawn else { continue };
            if drawn.out.is_some() {
                continue;
            }
            let ly = y - item.y;
            for (ti, t) in drawn.laid.texts.iter().enumerate() {
                if t.role == Role::Marker || ly < t.y || ly > t.y + t.para.height {
                    continue;
                }
                for line in &t.para.lines {
                    if ly < t.y + line.top || ly > t.y + line.top + line.height {
                        continue;
                    }
                    for frag in &line.frags {
                        let run = &t.para.items[frag.item];
                        let mark = t.para.styles[run.style].mark;
                        let Some(id) = mark.link.map(usize::from) else { continue };
                        let pad = if mark.citation.is_some() { super::citations::PAD } else { 0. };
                        let fx = t.x + line.x + frag.x;
                        let left = fx - run.leading(frag.range.start) - pad;
                        let right = fx + frag.width + run.trailing(frag.range.end) + pad;
                        if x < left || x > right { continue; }
                        let href = t.para.links.get(id)?;
                        if href.is_empty() || !view.serves.link(&route(href)) { return None; }
                        let info = t.para.reply_links.get(id);
                        let label = info.and_then(|info| t.para.text.get(info.label.clone())).unwrap_or(href);
                        let (start, end) = super::text::link_bounds(&t.para, line, id as u16)?;
                        let rect = Rect { x: t.x + line.x + start, y: item.y + t.y + line.top, w: end - start, h: line.height };
                        return Some(LinkHit { href, info, label, rect, position: (i, ti, id as u16) });
                    }
                }
            }
        }
        None
    }

    /// A sent card's tip under a hit (worklog/cards.rs): its record, what its chat is doing, and
    /// its head's place in the window.
    fn card_tip(view: &ChatView, hit: Option<(usize, Option<usize>)>, at: Option<(Rect, f32)>) -> Option<HoverTip> {
        let (i, h) = hit?;
        let block = view.list.items.get(i)?;
        let out = block.data.drawn.as_ref()?.out.as_ref()?;
        let hit = out.hits.get(h?)?;
        let (rect, left) = at?;
        let top = rect.y + block.y + hit.rect.y - view.list.shown();
        match &hit.kind {
            worklog::HitKind::Card { item, tip: Some(tip), .. } => Some((item.clone(), crate::tips::Tip::new(tip.clone()), (left + hit.rect.x, top, hit.rect.w, 26.))),
            // A sent card's head: what its chat is doing, by the head (v7: its state gives way to
            // «Apri la chat ↗» under the pointer).
            worklog::HitKind::CardHead { item, tip: Some(tip), .. } => Some((item.clone(), crate::tips::Tip::new(tip.clone()), (left + hit.rect.x, top, hit.rect.w, hit.rect.h))),
            // The plan's arrow says where it takes the plan, as the page's `data-tip` does.
            worklog::HitKind::PlanDock => Some(("plan-dock".into(), crate::tips::Tip::new(cadrega_i18n::t("shell.timeline.moveToSummary")), (left + hit.rect.x, top, hit.rect.w, hit.rect.h))),
            _ => None,
        }
    }

    /// The work log's hit under a point of a chat's content: the block, the hit.
    fn log_hit(view: &ChatView, x: f32, y: f32) -> Option<(usize, Option<usize>)> {
        for i in view.list.visible(y - 1., y + 1.) {
            let item = &view.list.items[i];
            let Some(out) = item.data.drawn.as_ref().and_then(|d| d.out.as_ref()) else { continue };
            if y >= item.y && y < item.bottom() {
                // A control the view does not serve is none: no hover, no hand, no press.
                return Some((i, worklog::hit_at(out, x, y - item.y).filter(|h| view.serves.hit(&out.hits[*h].kind))));
            }
        }
        None
    }

    fn reader_open(view: &ChatView, feed: Option<&Feed>, kind: &worklog::HitKind) -> Option<crate::protocol::RemoteOpen> {
        use crate::protocol::RemoteOpen;
        if !view.serves.reading() { return None; }
        match kind {
            worklog::HitKind::Chat(id) => Some(RemoteOpen::Child { child: id.clone() }),
            worklog::HitKind::Agents => Some(RemoteOpen::Agents { execution_id: None }),
            worklog::HitKind::Agent(id) => {
                let started = view.executions.1.iter().any(|e| e.chat.as_ref().is_some_and(|c| e.id == *id || c.elsewhere.as_ref() == Some(id)))
                    || feed.is_some_and(|f| f.timeline.items.values().any(|i| cadrega_transcript::started_chat_of_item(i).is_some_and(|c| c.id == *id)));
                Some(if started { RemoteOpen::Child { child: id.clone() } } else { RemoteOpen::Agents { execution_id: Some(id.clone()) } })
            }
            _ => None,
        }
    }

    /// A press on a piece of the work log: its disclosures and own state change there (it is
    /// laid out again); what it asks of the window is asked.
    fn log_press(&mut self, chat: &str, i: usize, h: usize, cx: &mut Context<Self>) {
        let Some(view) = self.chats.get_mut(chat) else { return };
        let Some(block) = view.list.items.get(i) else { return };
        let Some(out) = block.data.drawn.as_ref().and_then(|d| d.out.clone()) else { return };
        if let Some(op) = out.hits.get(h).and_then(|hit| Self::reader_open(view, self.feed.as_ref(), &hit.kind)) {
            self.say(cx, Event::ReaderPanel { source: chat.into(), exposure: self.panel_exposure, op });
            return;
        }
        let key = block.key.clone();
        let state = view.states.entry(key.clone()).or_default();
        let action = worklog::press(&out, h, self.disclosures.chat(Some(chat)), state);
        match action {
            Some(worklog::Action::Relayout) => {
                // A disclosure is read by the reading position: what is read holds still.
                view.list.read(epoch_ms());
                // A run's fold is one state wherever it is drawn: every piece of the run's
                // segments that read it is laid out again, not only the one pressed.
                if let Some(worklog::HitKind::Toggle { key: fold, .. }) = out.hits.get(h).map(|hit| &hit.kind)
                    && let Some(feed) = self.feed.as_ref()
                {
                    let rows: HashSet<&str> = feed.rows.iter().filter_map(|r| match r {
                        cadrega_transcript::TranscriptRow::Work(w) if w.disclosure_key() == fold.as_str() => Some(w.id.as_str()),
                        _ => None,
                    }).collect();
                    for b in &view.list.items {
                        if rows.contains(b.data.spec.row_id.as_str()) {
                            view.dirty.insert(b.key.clone());
                        }
                    }
                }
                view.dirty.insert(key);
            }
            Some(worklog::Action::CardMenu { item, open, hit }) => {
                // At the pointer for a right click (`context_down`), else at its control.
                let anchor = self.context_at.map(|(x, y)| (x, y, 1., 1.)).or_else(|| self.drawn_at.get(chat).copied().zip(out.hits.get(hit)).map(|((rect, left), hit)| {
                    let shown = view.list.shown();
                    (left + hit.rect.x, rect.y + block.y + hit.rect.y - shown, hit.rect.w, hit.rect.h)
                }));
                let record = self.feed.as_ref().and_then(|f| f.item(&item));
                let m = record.and_then(|r| r.rest.get("botMessage"));
                // Each destination by its title, as this timeline's own chats name it.
                let title = |id: &str| self.extra.chats.get(id).and_then(|c| c["bot"]["name"].as_str().or_else(|| c["title"].as_str())).filter(|t| !t.trim().is_empty()).map(str::to_string).unwrap_or_else(|| cadrega_i18n::t("shell.menu.chat").into());
                let peers: Vec<(String, String)> = m.and_then(|m| m.get("peers")).and_then(Value::as_array).map(|a| a.iter().filter_map(|v| v.as_str().map(|id| (id.to_string(), title(id)))).collect()).unwrap_or_default();
                // «Copia»: the text the card draws, as stored (§6 i, §6 m).
                let text = record.map(|r| cadrega_transcript::card_text(r).0).unwrap_or_default();
                if let Some(anchor) = anchor {
                    let serial = self.serial;
                    self.say(cx, Event::CardMenu { serial, chat: chat.to_string(), item, open, peers, text, anchor });
                }
            }
            Some(worklog::Action::CardGo { item, peer }) => {
                let (serial, front) = (self.serial, self.press_command);
                self.say(cx, Event::CardGo { serial, chat: chat.to_string(), item, peer, front });
            }
            // «Copia il messaggio» from VoiceOver: the text the card draws, as stored (§6 i, §6 m),
            // as the menu's own copies it.
            Some(worklog::Action::CopyCard(item)) => {
                if let Some(record) = self.feed.as_ref().and_then(|f| f.item(&item)) {
                    cx.write_to_clipboard(ClipboardItem::new_string(cadrega_transcript::card_text(record).0));
                }
            }
            Some(worklog::Action::OpenAgent(execution)) => {
                // A chat the agent started is a conversation, not a lane: it comes in front.
                // A fork's memory of a chat names the chat it was, which lives with the original.
                let started = view.executions.1.iter().any(|e| (e.id == execution && e.chat.is_some()) || e.chat.as_ref().is_some_and(|c| c.elsewhere.as_deref() == Some(execution.as_str())))
                    || self.feed.as_ref().is_some_and(|f| f.timeline.items.values().any(|i| cadrega_transcript::started_chat_of_item(i).is_some_and(|c| c.id == execution)));
                if started {
                    self.say(cx, Event::OpenStarted { chat: execution, front: self.press_command });
                } else {
                    let name = view.executions.1.iter().find(|e| e.id == execution).map(cadrega_transcript::execution_name).unwrap_or_default();
                    self.say(cx, Event::OpenAgent { execution, name });
                }
            }
            Some(worklog::Action::CopyAnswer(ids)) => self.act(chat, Action::CopyAnswer(ids), cx),
            Some(worklog::Action::CopyPlan(text)) => cx.write_to_clipboard(ClipboardItem::new_string(text)),
            Some(worklog::Action::DockPlan) => self.say(cx, Event::DockPlan(chat.to_string())),
            Some(worklog::Action::ReadCall(call)) => self.read_call(chat, key, call, cx),
            Some(worklog::Action::Fork(run)) => {
                // ForkTurnAction: only a turn that can be forked has its button.
                if let Some(turn) = self.feed.as_ref().and_then(|f| f.timeline.turns.get(&run)) {
                    self.say(cx, Event::Fork { conversation: turn.conversation_id.clone(), turn: serde_json::to_value(turn).ok(), item: None });
                }
            }
            Some(worklog::Action::Chapter(run)) => {
                self.toggle_chapter(chat, &run, cx);
                cx.notify();
            }
            Some(worklog::Action::Link(target)) => self.follow(chat, target, cx),
            Some(worklog::Action::OpenReview { run, path }) => self.say(cx, Event::OpenReview { run, path }),
            Some(worklog::Action::OpenAgents) => self.say(cx, Event::OpenAgents),
            Some(worklog::Action::OpenChat(chat)) => self.say(cx, Event::OpenStarted { chat, front: self.press_command }),
            Some(worklog::Action::OpenPicture(id)) => {
                // Among the record's pictures (`<Attachments files={item.media}>`).
                let item = self.feed.as_ref().and_then(|f| f.timeline.items.values().find(|i| media_of(i).iter().any(|m| m.get("id").and_then(Value::as_str) == Some(id.as_str()))).cloned());
                if let Some(item) = item {
                    self.open_images(&media_of(&item), &id, cx);
                }
            }
            Some(worklog::Action::OpenPictures { id, items }) => {
                // A thumbnail: among its line's records' pictures, in their order.
                let files: Vec<Value> = self.feed.as_ref().map(|f| items.iter().filter_map(|i| f.timeline.items.get(i)).flat_map(media_of).collect()).unwrap_or_default();
                self.open_images(&files, &id, cx);
            }
            Some(worklog::Action::ReadHistory { conversation, item, part, offset }) => self.read_history(chat, key, conversation, item, part, offset, cx),
            None => {}
        }
        cx.notify();
    }

    /// A right click on a card between chats (worklog/cards.rs, v7): its menu (Vai alla chat,
    /// Estendi or Riduci, Copia il messaggio), anchored at the pointer.
    fn context_down(&mut self, e: &MouseDownEvent, cx: &mut Context<Self>) {
        if crate::script::from_person() || self.island_at(e.position).is_some() {
            return;
        }
        let Some((chat, x, y)) = self.at(e.position) else { return };
        let Some(view) = self.chats.get(&chat) else { return };
        let Some((i, Some(h))) = Self::log_hit(view, x, y) else { return };
        let Some(out) = view.list.items.get(i).and_then(|b| b.data.drawn.as_ref()).and_then(|d| d.out.clone()) else { return };
        let item = match &out.hits[h].kind {
            worklog::HitKind::Card { item, .. } | worklog::HitKind::CardGo { item, .. } | worklog::HitKind::CardHead { item, .. } | worklog::HitKind::CardMenu { item, .. } => item.clone(),
            _ => return,
        };
        let Some(menu) = out.hits.iter().position(|hit| matches!(&hit.kind, worklog::HitKind::CardMenu { item: it, .. } if *it == item)) else { return };
        self.mouse = e.position;
        self.context_at = Some((f32::from(e.position.x), f32::from(e.position.y)));
        self.log_press(&chat, i, menu, cx);
        self.context_at = None;
        cx.stop_propagation();
    }

    /// A card between chats extended or reduced from its menu (worklog/cards.rs): as a press on
    /// it. Its band is laid out again; what is read holds still.
    pub fn toggle_card(&mut self, chat: &str, item: &str, cx: &mut Context<Self>) {
        let Some(view) = self.chats.get_mut(chat) else { return };
        let key = format!("card:{item}");
        let disclosures = self.disclosures.chat(Some(chat));
        let open = disclosures.resolve(&key, &[], false);
        disclosures.toggle(&key, &[], open);
        view.list.read(epoch_ms());
        let bands: Vec<String> = view.list.items.iter().filter(|b| b.key.starts_with("log:messages:")).map(|b| b.key.clone()).collect();
        view.dirty.extend(bands);
        cx.notify();
    }

    /// Where a link goes, as MarkdownContent and the window route it: a file of the chat's
    /// folder in a File tab (`files.openLocal`: a file inside the folder, its real place), browser
    /// evidence in the system's application (`browser.openEvidence`), a place in the page (a
    /// footnote and back) scrolled to. The panel resolves other links for this chat.
    fn follow(&mut self, chat: &str, target: LinkTarget, cx: &mut Context<Self>) {
        if !self.serves.link(&target) {
            return;
        }
        match target {
            LinkTarget::LocalFile { cwd, path } => {
                if let Some((cwd, path)) = file_inside(&cwd, &path) {
                    self.say(cx, Event::OpenFile { cwd, path });
                }
            }
            LinkTarget::Evidence(uri) => {
                if let Some(path) = evidence_path(&uri) {
                    self.say(cx, Event::OpenEvidence(path));
                }
            }
            LinkTarget::Address(url) if url.starts_with('#') => self.go_to_anchor(chat, &url[1..]),
            LinkTarget::Address(url) => {
                if let Some(destination) = super::links::destination(&url) {
                    self.say(cx, Event::OpenLink { source: chat.into(), destination });
                }
            }
            LinkTarget::None => {}
        }
    }

    /// A place in the page, as a fragment's navigation scrolls the chat's scroller: the first
    /// element with that id at its top. Footnotes' ids: a note's item (`user-content-fn-x`,
    /// found by its way back) and a reference (`user-content-fnref-x`, `-2` on: the nth link to
    /// its note).
    fn go_to_anchor(&mut self, chat: &str, id: &str) {
        let Some(view) = self.chats.get_mut(chat) else { return };
        let (href, nth) = if let Some(rest) = id.strip_prefix("user-content-fnref-") {
            match rest.rsplit_once('-').filter(|(_, n)| n.parse::<usize>().is_ok_and(|n| n > 1)) {
                Some((label, n)) => (format!("#user-content-fn-{label}"), n.parse::<usize>().unwrap_or(1)),
                None => (format!("#user-content-fn-{rest}"), 1),
            }
        } else if let Some(rest) = id.strip_prefix("user-content-fn-") {
            (format!("#user-content-fnref-{rest}"), 0)
        } else {
            return;
        };
        let mut seen = 0;
        let mut target: Option<f32> = None;
        'blocks: for item in &view.list.items {
            let Some(drawn) = &item.data.drawn else { continue };
            for t in &drawn.laid.texts {
                for (k, link) in t.para.links.iter().enumerate() {
                    if *link != href {
                        continue;
                    }
                    if nth == 0 {
                        // The note's item: the paragraph that holds its way back starts it.
                        target = Some(item.y + t.y);
                        break 'blocks;
                    }
                    seen += 1;
                    if seen == nth {
                        // The reference: its line's box, where the link is.
                        let line = t.para.lines.iter().find(|l| t.para.styles.iter().enumerate().any(|(si, st)| st.mark.link == Some(k as u16) && l.frags.iter().any(|f| t.para.items[f.item].style == si)));
                        target = Some(item.y + t.y + line.map_or(0., |l| l.top));
                        break 'blocks;
                    }
                }
            }
        }
        if let Some(y) = target {
            let now = epoch_ms();
            view.list.read(now);
            let dy = y - view.list.scroll;
            view.list.scroll_by(dy, now);
        }
    }

    /// The image viewer on these files' pictures (the viewable ones, those read), at `id`.
    fn open_images(&mut self, files: &[Value], id: &str, cx: &mut Context<Self>) {
        let images: Vec<Value> = files
            .iter()
            .filter(|f| {
                let kind = f.get("type").and_then(Value::as_str).unwrap_or_default();
                let fid = f.get("id").and_then(Value::as_str).unwrap_or_default();
                matches!(kind, "image/png" | "image/jpeg" | "image/gif" | "image/webp") && !f.get("loading").and_then(Value::as_bool).unwrap_or(false) && !self.extra.failed_pictures.contains(fid)
            })
            .cloned()
            .collect();
        if let Some(index) = images.iter().position(|f| f.get("id").and_then(Value::as_str) == Some(id)) {
            self.say(cx, Event::OpenImages { images, index });
        }
    }

    /// The button under a point of a chat's content, if its actions show there.
    fn button_at(view: &ChatView, x: f32, y: f32) -> Option<Action> {
        for i in view.list.visible(y - 1., y + 1.) {
            let item = &view.list.items[i];
            let Some(drawn) = &item.data.drawn else { continue };
            let shows = drawn.hover_always || view.hover == Some(item.data.spec.row);
            for icon in &drawn.icons {
                let Some((r, action)) = icon.button.as_ref().filter(|(_, a)| view.serves.button(a)) else { continue };
                if (!icon.hover || shows) && x >= r.x && x < r.x + r.w && y - item.y >= r.y && y - item.y < r.y + r.h {
                    return Some(action.clone());
                }
            }
        }
        None
    }

    /// The picture under a point, in its own record.
    fn picture_at(view: &ChatView, x: f32, y: f32) -> Option<(&str, &blocks::Attachment)> {
        if !view.serves.media() {
            return None;
        }
        for i in view.list.visible(y - 1., y + 1.) {
            let item = &view.list.items[i];
            let (Kind::User { item: record } | Kind::Prose { item: record, .. }) = &item.data.spec.kind else { continue };
            let Some(drawn) = &item.data.drawn else { continue };
            for a in &drawn.attachments {
                let r = a.rect;
                if a.picture && x >= r.x && x < r.x + r.w && y - item.y >= r.y && y - item.y < r.y + r.h {
                    return Some((record, a));
                }
            }
        }
        None
    }

    /// Whether a point is on the button back to the latest.
    fn on_jump(&self, chat: &str, position: Point<Pixels>) -> bool {
        let Some(view) = self.chats.get(chat) else { return false };
        let Some((rect, left)) = self.drawn_at.get(chat) else { return false };
        if view.foot < 0.5 {
            return false;
        }
        let j = jump_rect(view, *rect, *left);
        let (x, y) = (f32::from(position.x), f32::from(position.y));
        x >= j.x && x < j.x + j.w && y >= j.y && y < j.y + j.h
    }

    fn mouse_down(&mut self, e: &MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if crate::script::from_person() {
            return;
        }
        self.mouse = e.position;
        self.empty_press = None;
        // Over an island the press is its page's, until it is let go (one owner per gesture).
        let island = self.island_at(e.position);
        // A press outside the message's editor closes it (the Composer's own `outside`).
        if self.edit.is_some() && !island.as_deref().is_some_and(|i| i.starts_with("island:edit:")) {
            self.edit_close(false);
            cx.notify();
        }
        if let Some(id) = island {
            if id != super::islands::DIFF_SURFACE && !id.starts_with("island:edit:") {
                self.islands.used(&id);
            }
            self.say(cx, Event::IslandPointer { id: id.clone(), kind: "mouseDown", position: e.position, clicks: e.click_count, held: false });
            self.island_press = Some(id);
            return;
        }
        // A press on a page shown by its still (out of the three, or the reader still moving)
        // wakes that page at once and keeps it live; the press itself is not the page's, which
        // was not there to take it (islands.rs `wake`).
        if let Some(item) = self.islands.sleeping_at(f32::from(e.position.x), f32::from(e.position.y)) {
            if crate::switches::island_log().is_some() {
                eprintln!("island {:.1} {} woken by a press", epoch_ms(), super::islands::surface_id(&item));
            }
            self.islands.wake(&item);
            cx.notify();
            return;
        }
        window.focus(&self.focus);
        self.say(cx, Event::Focused);
        self.press_command = e.modifiers.platform;
        let front = self.front.clone();
        if self.on_jump(&front, e.position) {
            self.press = Some((front, Press::Jump));
            return;
        }
        let Some((chat, x, y)) = self.at(e.position) else { return };
        let now = epoch_ms();
        let Some(view) = self.chats.get_mut(&chat) else { return };
        view.list.read(now);
        let card = Self::log_hit(view, x, y).and_then(|(i, h)| {
            let h = h?;
            let out = view.list.items[i].data.drawn.as_ref()?.out.as_ref()?;
            match &out.hits[h].kind {
                worklog::HitKind::Card { item, .. } => Some((i, h, item.clone())),
                _ => None,
            }
        });
        // The plan card's own area only reveals its arrow: a press there selects its text, as before.
        let passive = |i: usize, h: usize| view.list.items[i].data.drawn.as_ref().and_then(|d| d.out.as_ref()).and_then(|o| o.hits.get(h)).is_some_and(|hit| matches!(hit.kind, worklog::HitKind::PlanZone));
        if let Some((i, Some(h))) = Self::log_hit(view, x, y).filter(|_| card.is_none()).filter(|(i, h)| h.is_none_or(|h| !passive(*i, h))) {
            let captured = view.serves.reading().then(|| {
                let block = &view.list.items[i];
                let kind = &block.data.drawn.as_ref()?.out.as_ref()?.hits.get(h)?.kind;
                Some(ReaderHit { block: block.key.clone(), kind: kind.clone(), open: Self::reader_open(view, self.feed.as_ref(), kind), exposure: self.panel_exposure })
            }).flatten();
            self.press = Some((chat, Press::Log(i, h, captured)));
            return;
        }
        // A link of the work log, where it is painted (a card's: the topmost card's, inside its
        // clip). In a card it is followed on release; a drag from it selects.
        let log_link = Self::log_hit(view, x, y)
            .filter(|(i, h)| h.is_none_or(|h| passive(*i, h)) || card.is_some())
            .and_then(|(i, _)| worklog::link_at(view.list.items[i].data.drawn.as_ref()?.out.as_ref()?, x, y - view.list.items[i].y))
            .filter(|t| view.serves.link(t) && !e.modifiers.shift);
        if let Some(target) = log_link.clone().filter(|_| card.is_none()) {
            self.press = Some((chat, Press::LogLink(target)));
            return;
        }
        if let Some(action) = Self::button_at(view, x, y) {
            self.press = Some((chat, Press::Button(action)));
            return;
        }
        if let Some((item, a)) = Self::picture_at(view, x, y) {
            self.press = Some((chat, Press::Picture(item.to_string(), a.id.clone(), a.href.clone())));
            return;
        }
        let link = if e.modifiers.shift { None } else { Self::link_at(view, x, y) };
        // Beside the column or below the last row, with nothing selected, in a window already
        // in front: a click there may be one on nothing (`EmptyClick`, on its release).
        if link.is_none() && e.click_count == 1 && !e.modifiers.modified() && window.is_window_active() && view.selection.is_empty() && Self::empty_at(view, x, y) {
            self.empty_press = Some((e.position, std::time::Instant::now()));
        }
        let placed = view.placed();
        let pos = select::hit(&placed, x, y);
        match (pos, e.click_count) {
            (Some(pos), 2) => {
                let t = &placed[pos.row].laid.texts[pos.text];
                let (a, b) = select::word_at(t, pos.at);
                let (a, b) = (Pos { at: a, ..pos }, Pos { at: b, ..pos });
                view.selection = Selection { anchor: Some(a), head: Some(b), unit: Unit::Word, origin: Some((a, b)), goal_x: None };
            }
            (Some(pos), n) if n >= 3 => {
                let len = placed[pos.row].laid.texts[pos.text].para.text.len();
                let (a, b) = (Pos { at: 0, ..pos }, Pos { at: len, ..pos });
                view.selection = Selection { anchor: Some(a), head: Some(b), unit: Unit::Block, origin: Some((a, b)), goal_x: None };
            }
            (Some(pos), _) if e.modifiers.shift && view.selection.anchor.is_some() => view.selection.head = Some(pos),
            (Some(pos), _) => view.selection = Selection { anchor: Some(pos), head: Some(pos), ..Default::default() },
            (None, _) => view.selection.clear(),
        }
        self.dragging = Some(chat.clone());
        self.press = Some((chat, match (card, link) {
            (_, Some(link)) => Press::Link(link),
            (Some((_, _, item)), None) if let Some(target) = log_link => Press::CardLink(target, item),
            (Some((i, h, item)), None) => Press::Card(i, h, item),
            (None, None) => Press::Text,
        }));
        cx.notify();
    }

    fn drag_to(&mut self, position: Point<Pixels>) {
        // Moved: a selection being dragged, not a click on nothing.
        if self.empty_press.is_some_and(|(at, _)| (f32::from(at.x) - f32::from(position.x)).hypot(f32::from(at.y) - f32::from(position.y)) > EMPTY_SLOP) {
            self.empty_press = None;
        }
        let Some(chat) = self.dragging.clone() else { return };
        let Some((rect, left)) = self.drawn_at.get(&chat).copied() else { return };
        let Some(view) = self.chats.get_mut(&chat) else { return };
        let (x, y) = (f32::from(position.x) - left, f32::from(position.y) - rect.y + view.list.shown());
        let placed = view.placed();
        let Some(pos) = select::hit(&placed, x, y) else { return };
        match (view.selection.unit, view.selection.origin) {
            (Unit::Char, _) | (_, None) => view.selection.head = Some(pos),
            (unit, Some((a, b))) => {
                let t = &placed[pos.row].laid.texts[pos.text];
                let (wa, wb) = if unit == Unit::Word { select::word_at(t, pos.at) } else { (0, t.para.text.len()) };
                let (wa, wb) = (Pos { at: wa, ..pos }, Pos { at: wb, ..pos });
                if wa < a {
                    view.selection.anchor = Some(b);
                    view.selection.head = Some(wa);
                } else {
                    view.selection.anchor = Some(a);
                    view.selection.head = Some(wb.max(b));
                }
            }
        }
    }

    /// The pointer has left the list: what it lit goes as on a move away from everything, unless
    /// a press holds it (a selection being dragged, a press in a page in the list).
    fn pointer_left(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.dragging.is_some() || self.island_press.is_some() {
            return;
        }
        let away = MouseMoveEvent { position: Window::POINTER_AWAY, pressed_button: None, modifiers: window.modifiers() };
        self.mouse_move(&away, window, cx);
    }

    fn mouse_move(&mut self, e: &MouseMoveEvent, _: &mut Window, cx: &mut Context<Self>) {
        if crate::script::from_person() {
            return;
        }
        // On the rows the pointer is off the ruler (its zone takes the pointer over it), whose own
        // leaving may never have been told (its zone gone or moved from under the pointer): its
        // ticks stop growing there and it follows the reading again.
        if self.ruler.pointer.is_some() {
            let chat = self.ruler.chat.clone();
            self.ruler_pointer(&chat, None, cx);
        }
        self.mouse = e.position;
        let held = e.pressed_button == Some(MouseButton::Left);
        // Off the diff card's preview: its page sees the pointer go (its pointerleave).
        let over = self.diff.at(f32::from(e.position.x), f32::from(e.position.y));
        if self.diff.over && !over && self.island_press.is_none() {
            self.say(cx, Event::IslandPointer { id: super::islands::DIFF_SURFACE.into(), kind: "mouseMove", position: e.position, clicks: 0, held });
        }
        self.diff.over = over;
        if let Some(id) = self.island_press.clone().or_else(|| self.island_at(e.position)) {
            let preview = id == super::islands::DIFF_SURFACE;
            self.say(cx, Event::IslandPointer { id, kind: "mouseMove", position: e.position, clicks: 0, held });
            if self.island_press.is_some() {
                return;
            }
            // Over the preview, what is under it is not pointed at: the card and its row are left.
            if preview {
                let front = self.front.clone();
                if self.diff.pointed(&front, None, true) {
                    cx.notify();
                }
                return;
            }
        }
        // The diff card and the file row the pointer moved onto (its preview's hover).
        let front = self.front.clone();
        let under = self.at(e.position).filter(|(c, ..)| *c == front).and_then(|(chat, x, y)| self.diff_at(&chat, x, y));
        if self.diff.pointed(&front, under, true) {
            cx.notify();
        }
        // The row under the pointer shows its actions, and the work log's hit reveals hover/tip.
        self.mouse_move_hover(e.position, cx);
        if self.dragging.is_some() && e.pressed_button == Some(MouseButton::Left) {
            if matches!(self.press, Some((_, Press::Link(_) | Press::CardLink(..)))) {
                self.press = None;
            }
            self.drag_to(e.position);
            self.autoscroll(cx);
            cx.notify();
        }
    }

    /// While a drag is above or below the view, the view scrolls, faster the further out.
    fn autoscroll(&mut self, cx: &mut Context<Self>) {
        // A loop already running scrolls for this move too: one per move made it go faster.
        if self.autoscrolling {
            return;
        }
        self.autoscrolling = true;
        cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor().timer(Duration::from_millis(16)).await;
                let go = this
                    .update(cx, |this, cx| {
                        let over = this.dragging.clone().and_then(|chat| this.drawn_at.get(&chat).copied()).map_or(0., |(rect, _)| {
                            let y = f32::from(this.mouse.y);
                            if y < rect.y + 4. { y - rect.y - 4. } else if y > rect.y + rect.h - 4. { y - rect.y - rect.h + 4. } else { 0. }
                        });
                        if over == 0. {
                            this.autoscrolling = false;
                            return false;
                        }
                        let Some(chat) = this.dragging.clone() else { return false };
                        let now = epoch_ms();
                        if let Some(view) = this.chats.get_mut(&chat) {
                            view.list.scroll_by(over.signum() * (over.abs() * 0.5).clamp(2., 60.), now);
                        }
                        let mouse = this.mouse;
                        this.drag_to(mouse);
                        cx.notify();
                        true
                    })
                    .unwrap_or(false);
                if !go {
                    break;
                }
            }
        })
        .detach();
    }

    fn mouse_up(&mut self, e: &MouseUpEvent, _: &mut Window, cx: &mut Context<Self>) {
        if crate::script::from_person() {
            return;
        }
        if let Some(id) = self.island_press.take() {
            self.say(cx, Event::IslandPointer { id, kind: "mouseUp", position: e.position, clicks: e.click_count, held: false });
            return;
        }
        self.dragging = None;
        let Some((chat, press)) = self.press.take() else { return };
        match press {
            Press::Jump => {
                if self.on_jump(&chat, e.position) {
                    self.jump(&chat);
                }
            }
            Press::Button(action) => {
                let Some((_, x, y)) = self.at(e.position) else { return };
                let Some(view) = self.chats.get(&chat) else { return };
                if Self::button_at(view, x, y).as_ref() == Some(&action) {
                    self.act(&chat, action, cx);
                }
            }
            Press::Link(href) => {
                let Some((_, x, y)) = self.at(e.position) else { return };
                let Some(view) = self.chats.get(&chat) else { return };
                if view.selection.is_empty() && Self::link_at(view, x, y).as_deref() == Some(href.as_str()) {
                    self.follow(&chat, route(&href), cx);
                }
            }
            Press::Log(i, h, captured) => {
                let Some((at, x, y)) = self.at(e.position) else { return };
                let Some(view) = self.chats.get(&chat) else { return };
                if let Some(press) = captured {
                    let same = at == chat && view.list.items.get(i).is_some_and(|block|
                        block.data.drawn.as_ref().and_then(|d| d.out.as_ref()).and_then(|out| out.hits.get(h)).is_some_and(|hit|
                            press.current(&block.key, &hit.kind, Self::reader_open(view, self.feed.as_ref(), &hit.kind), self.panel_exposure)));
                    if !same {
                        if press.open.is_some() { self.say(cx, Event::ReaderPanelChanged); }
                        return;
                    }
                    if let Some(op) = press.open {
                        if Self::log_hit(view, x, y) == Some((i, Some(h))) {
                            self.say(cx, Event::ReaderPanel { source: chat, exposure: press.exposure, op });
                        }
                        return;
                    }
                }
                if Self::log_hit(view, x, y) == Some((i, Some(h))) {
                    self.log_press(&chat, i, h, cx);
                }
            }
            // Followed only when let go over the same link, in the same chat.
            Press::LogLink(target) | Press::CardLink(target, _) => {
                let Some((at, x, y)) = self.at(e.position) else { return };
                let Some(view) = self.chats.get(&chat).filter(|_| at == chat) else { return };
                let under = Self::log_hit(view, x, y).and_then(|(i, _)| worklog::link_at(view.list.items[i].data.drawn.as_ref()?.out.as_ref()?, x, y - view.list.items[i].y));
                if under.as_ref() == Some(&target) && view.selection.is_empty() {
                    self.follow(&chat, target, cx);
                }
            }
            // A press that ends a selection in the card is the selection's; let go over the same
            // card of the same chat (whatever was laid out again meanwhile).
            Press::Card(_, _, item) => {
                let Some((at, x, y)) = self.at(e.position) else { return };
                let Some(view) = self.chats.get(&chat).filter(|_| at == chat) else { return };
                let same = Self::log_hit(view, x, y).and_then(|(i, h)| {
                    let h = h?;
                    let out = view.list.items[i].data.drawn.as_ref()?.out.as_ref()?;
                    matches!(&out.hits[h].kind, worklog::HitKind::Card { item: it, .. } if *it == item).then_some((i, h))
                });
                if let Some((i, h)) = same.filter(|_| view.selection.is_empty()) {
                    self.log_press(&chat, i, h, cx);
                }
            }
            Press::Picture(item, id, href) => {
                let Some((at, x, y)) = self.at(e.position) else { return };
                let Some(view) = self.chats.get(&chat) else { return };
                if at == chat && Self::picture_at(view, x, y).is_some_and(|(r, a)| r == item && a.id == id && a.href == href)
                    && let Some(record) = self.feed.as_ref().and_then(|f| f.item(&item))
                {
                    if let Some(href) = href {
                        self.follow(&chat, route(&href), cx);
                    } else {
                        self.open_images(&super::reply_images::files(record), &id, cx);
                    }
                }
            }
            // A click on nothing: let go where it was pressed, before it became a hold, alone,
            // still with nothing selected.
            Press::Text if self.empty_press.take().is_some_and(|(at, since)| {
                (f32::from(at.x) - f32::from(e.position.x)).hypot(f32::from(at.y) - f32::from(e.position.y)) <= EMPTY_SLOP && since.elapsed() < EMPTY_HOLD && e.click_count == 1
            }) && self.chats.get(&chat).is_some_and(|v| v.selection.is_empty()) => self.say(cx, Event::EmptyClick),
            // A click on a person's message that opened a turn, with nothing selected, opens it
            // in place in the editor (UserMessage's `onClick`).
            Press::Text => {
                let Some((_, x, y)) = self.at(e.position) else { return };
                if let Some(item) = self.chats.get(&chat).filter(|v| v.selection.is_empty() && self.serves.edit()).and_then(|v| self.editable_at(&chat, v, x, y)) {
                    self.edit_open(&chat, &item);
                    self.say(cx, Event::EditOpened);
                }
            }
        }
        cx.notify();
    }

    /// Space plainly nobody's, in a chat's content (from the rows' left): beside the column, past
    /// the ruler of chapters on the left (style.rs `GUTTER`) and the rows' width on the right, or
    /// below the last row. Between rows is not: a press there starts a selection.
    fn empty_at(view: &ChatView, x: f32, y: f32) -> bool {
        let end = view.list.items.iter().rev().find(|b| !matches!(b.data.spec.kind, Kind::End)).map_or(0., |b| b.y + b.height);
        x < -(super::style::GUTTER + 12.) || x > view.row_width + 24. || y > end + 24.
    }

    /// The person's message under a point of a chat's content whose bubble opens the editor: a
    /// message that opened a turn (not a steer or an answer given mid-turn), not a Bot's.
    fn editable_at(&self, chat: &str, view: &ChatView, x: f32, y: f32) -> Option<String> {
        let feed = self.feed.as_ref().filter(|f| f.timeline.selected() == chat)?;
        view.list.visible(y - 1., y + 1.).find_map(|i| {
            let block = &view.list.items[i];
            let Kind::User { item } = &block.data.spec.kind else { return None };
            let b = block.data.drawn.as_ref()?.laid.bubble?;
            let (ly, it) = (y - block.y, feed.item(item)?);
            let inside = x >= b.x && x < b.x + b.w && ly >= b.y && ly < b.y + b.h;
            (inside && it.user_input.is_none() && it.questionnaire.is_none() && it.rest.get("botMessage").is_none_or(Value::is_null)).then(|| item.clone())
        })
    }

    /// Opens a person's message in place in the editor (the web's `onEdit`), one at a time.
    pub fn edit_open(&mut self, chat: &str, item: &str) {
        if let Some(old) = self.edit.take() {
            self.relayout_user(&old.chat, &old.item);
        }
        self.edit = Some(super::islands::Edit::new(chat, item));
        self.relayout_user(chat, item);
    }

    /// The editor closed (it said so, a press outside it, another chat): the bubble again; once
    /// sent, the list follows the new turn to its end (Transcript's `closeEdit`).
    pub fn edit_close(&mut self, sent: bool) {
        let Some(e) = self.edit.take() else { return };
        self.relayout_user(&e.chat, &e.item);
        if sent {
            self.jump(&e.chat);
        }
    }

    /// What a message edited in place opens with (timeline/edit.rs): its record's text, files
    /// and chats, while the window reads that chat.
    pub fn edit_draft(&self, chat: &str, item: &str) -> Option<super::edit::EditDraft> {
        let feed = self.feed.as_ref().filter(|f| f.timeline.selected() == chat)?;
        feed.item(item).map(super::edit::draft_of)
    }

    /// A run's diff card as the window last read it: its revision (what changes with its files)
    /// and the review summary read for that revision, if one was (`review.summary`, read for a
    /// finished turn's card), for the card's native preview (timeline/diffview.rs).
    pub fn diff_summary(&self, chat: &str, run: &str) -> (Option<String>, Option<&Value>) {
        let Some(feed) = self.feed.as_ref().filter(|f| f.timeline.selected() == chat) else { return (None, None) };
        let revision = feed.timeline.diffs.get(run).and_then(|d| d.as_ref()?.get("revision")).map(Value::to_string);
        let summary = self.chats.get(chat).and_then(|v| v.summaries.get(run)).filter(|(r, _)| r.as_ref().map(Value::to_string) == revision).and_then(|(_, s)| s.as_ref());
        (revision, summary)
    }

    /// The core this timeline reads from.
    pub fn core(&self) -> Option<Client> {
        self.client.clone()
    }

    /// The editor's page told its height for a generation: its block is laid out again.
    pub fn edit_size(&mut self, generation: u64, height: f32) {
        let Some(e) = self.edit.as_mut() else { return };
        if e.told(generation, height) {
            let (chat, item) = (e.chat.clone(), e.item.clone());
            self.relayout_user(&chat, &item);
        }
    }

    fn relayout_user(&mut self, chat: &str, item: &str) {
        if let Some(view) = self.chats.get_mut(chat) {
            view.dirty.insert(format!("user:{item}"));
        }
    }

    /// The button back to the latest: pinned again, at the end (the tail read again when the
    /// window slid away from it).
    fn jump(&mut self, chat: &str) {
        let Some(view) = self.chats.get_mut(chat) else { return };
        view.list.pinned = true;
        if let Some(feed) = self.feed.as_mut().filter(|f| !f.timeline.live && f.timeline.selected() == chat) {
            feed.timeline.latest();
            return;
        }
        view.list.jump_to_end();
    }

    /// A press asked by a screen reader (access/, marked): what the pointer's press on the
    /// same thing does, in block `key` of a chat.
    pub fn access_press(&mut self, chat: &str, key: &str, press: super::access::Press, cx: &mut Context<Self>) {
        use super::access::Press as P;
        let Some(i) = self.chats.get(chat).and_then(|v| v.list.position(key)) else { return };
        match press {
            P::Hit(h) => self.log_press(chat, i, h, cx),
            P::Button(action) => self.act(chat, action, cx),
            P::Link(href) => self.follow(chat, route(&href), cx),
            P::Picture(item, id) => {
                if let Some(record) = self.feed.as_ref().and_then(|f| f.item(&item)) {
                    self.open_images(&super::reply_images::files(record), &id, cx);
                }
            }
            P::Jump => self.jump(chat),
            P::Edit(item) => {
                self.edit_open(chat, &item);
                self.say(cx, Event::EditOpened);
            }
        }
        cx.notify();
    }

    /// A snippet is already whole in its box. Copy the text that was shown, even on a
    /// read-only computer, without asking history for the rest of the message.
    fn copy_code(&mut self, chat: &str, block: &str, index: usize, cx: &mut Context<Self>) {
        let Some(view) = self.chats.get_mut(chat) else { return };
        let Some(drawn) = view.list.get(block).and_then(|b| b.data.drawn.as_ref()) else { return };
        let Some(text) = blocks::code_text(&drawn.laid, index) else { return };
        cx.write_to_clipboard(ClipboardItem::new_string(text.to_string()));
        view.copied.insert(blocks::code_key(block, index), epoch_ms() + 1400.);
        view.dirty.insert(block.to_string());
        cx.notify();
    }

    /// A button of a block: copy an answer or a message (their whole text, read from the
    /// history when the window keeps only its end), fork (not native yet).
    fn act(&mut self, chat: &str, action: Action, cx: &mut Context<Self>) {
        let (Some(client), Some(feed)) = (self.client.clone(), self.feed.as_ref()) else { return };
        let (ids, key) = match &action {
            Action::CopyAnswer(ids) => (ids.clone(), ids.first().cloned().unwrap_or_default()),
            Action::CopyMessage(id) => (vec![id.clone()], id.clone()),
            Action::CopyCode { block, index } => return self.copy_code(chat, block, *index, cx),
            Action::Fork(id) => {
                if let Some(item) = feed.item(id) {
                    self.say(cx, Event::Fork { conversation: item.conversation_id.clone(), turn: None, item: serde_json::to_value(item).ok() });
                }
                return;
            }
            Action::OpenChatReference(chip) => {
                if chip.source == chat && self.holds_reference(chip) { self.say(cx, Event::OpenChatReference(chip.clone())); }
                return;
            }
            Action::OpenArtifact(artifact) => {
                self.say(cx, Event::OpenArtifact { chat: chat.to_string(), artifact: artifact.clone() });
                return;
            }
        };
        let items: Vec<cadrega_core_client::Item> = ids.iter().filter_map(|id| feed.item(id)).filter(|i| matches!(action, Action::CopyMessage(_)) || i.kind == cadrega_core_client::ItemKind::Assistant).cloned().collect();
        let chat = chat.to_string();
        // A reader copies what it holds: an answer's whole text is read from `history`, which a
        // paired Computer's door does not serve in S1.
        let whole = self.serves.history();
        let started = Started::selected(self.connection, feed);
        cx.spawn(async move |this, cx| {
            let mut texts = Vec::new();
            for item in items {
                texts.push(if whole { full_text(&client, &item).await } else { item.text.clone() });
            }
            let text = texts.join("\n\n");
            let _ = this.update(cx, |this, cx| {
                if !started.current(this.connection, this.feed.as_ref()) { return }
                cx.write_to_clipboard(ClipboardItem::new_string(text));
                if let Some(view) = this.chats.get_mut(&chat) {
                    view.copied.insert(key, epoch_ms() + 1400.);
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// ⌘C: the selection of the chat in front to the clipboard, when there is one.
    fn copy_selection(&mut self, cx: &mut Context<Self>) {
        let Some(view) = self.chats.get(&self.front) else { return };
        let text = view.copied_text();
        // The checks say what would be copied and leave the person's clipboard alone.
        if crate::switches::shell_check().is_some() {
            eprintln!("check: copy {} chars: {:?}", text.chars().count(), text.chars().take(24).collect::<String>());
            return;
        }
        if !text.is_empty() {
            cx.write_to_clipboard(ClipboardItem::new_string(text));
        }
    }

    /// ⌘A: the whole chat in front selected.
    fn select_all(&mut self, cx: &mut Context<Self>) {
        let Some(view) = self.chats.get_mut(&self.front) else { return };
        let placed = view.placed();
        view.selection = Selection { anchor: Some(select::start_of(&placed)), head: Some(select::end_of(&placed)), ..Default::default() };
        cx.notify();
    }

    fn key_down(&mut self, e: &KeyDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        let k = &e.keystroke;
        let m = k.modifiers;
        // Escape closes the diff card's preview and does only that.
        if k.key == "escape" && self.diff.shown.is_some() {
            self.diff.escape += 1;
            cx.stop_propagation();
            cx.notify();
            return;
        }
        let front = self.front.clone();
        if !self.chats.contains_key(&front) {
            return;
        }
        if k.key == "o" && m.control && !m.platform && !m.alt {
            // A reader's chat changes its view here only, in memory (§19.8: never this Mac's
            // appearance, nor its Computer's).
            if self.serves.reading() {
                let now = self.reader_views.get(&front).copied().unwrap_or_else(|| self.chats.get(&front).map_or(TranscriptView::Reasoning, |v| v.view));
                self.reader_views.insert(front, cadrega_transcript::views::next_view(now));
                cx.stop_propagation();
                cx.notify();
                return;
            }
            self.say(cx, Event::CycleView(front));
            cx.stop_propagation();
            return;
        }
        // Return and Space press the control VoiceOver gave the keyboard (access/, marked); a
        // card's head opens its chat on Return only, as a link (v7), and Space scrolls. ⌃Return
        // and ⇧F10 open the menu of what has it (a card's head or sheet: the card's menu).
        let link = k.key == "space" && self.access.focused_id().is_some_and(|id| id.starts_with("card-head:"));
        let menu = opens_menu(k);
        let pressing = matches!(k.key.as_str(), "enter" | "space") && !m.platform && !m.control && !link;
        if menu || pressing {
            let shown = self.feed.as_ref().map_or("", |f| f.timeline.selected());
            let found = if menu { self.access.focused_menu(&front, shown) } else { self.access.focused_press(&front, shown) };
            if let Some((key, press)) = found {
                self.access_press(&front, &key, press, cx);
                cx.stop_propagation();
                return;
            }
        }
        let Some(view) = self.chats.get_mut(&front) else { return };
        let now = epoch_ms();
        let page = view.list.viewport * 0.875;
        match (k.key.as_str(), m.platform, m.shift) {
            ("escape", ..) => view.selection.clear(),
            ("up", false, false) => view.list.scroll_by(-40., now),
            ("down", false, false) => view.list.scroll_by(40., now),
            ("pageup", ..) | ("space", false, true) => view.list.scroll_by(-page, now),
            ("pagedown", ..) | ("space", false, false) => view.list.scroll_by(page, now),
            ("home", ..) | ("up", true, false) => view.list.scroll_by(-view.list.content, now),
            ("end", ..) | ("down", true, false) => view.list.scroll_by(view.list.content, now),
            _ => return,
        }
        cx.stop_propagation();
        cx.notify();
    }

    /// Two fingers over the chat in front's timeline, as the window's gesture gives them.
    pub fn wheel(&mut self, phase: gpui::TouchPhase, dy: f32, now: f64) {
        let front = self.front.clone();
        let point = self.at(self.mouse);
        if let Some(view) = self.chats.get_mut(&front) {
            // A scroller inside a row (a group's list, an output) takes the fingers first, as
            // the page's nested scrolling does: the innermost under them that can still go
            // their way (`worklog::wheel_at`). Whoever takes a gesture's first move keeps the
            // gesture (`list::Latch`).
            let row = self.latch.row(phase, dy, now, || {
                let Some((_, x, y)) = point else { return false };
                let Some((i, _)) = Self::log_hit(view, x, y) else { return false };
                let item = &view.list.items[i];
                let Some(out) = item.data.drawn.as_ref().and_then(|d| d.out.clone()) else { return false };
                let (key, top) = (item.key.clone(), item.y);
                let took = worklog::wheel_at(&out, x, y - top, -dy, view.states.entry(key.clone()).or_default());
                if took {
                    view.dirty.insert(key);
                }
                took
            });
            if row {
                // The list still hears the fingers come and go: nothing moves under them, and
                // its follow waits for them, while they turn the row's scroller.
                if !matches!(phase, gpui::TouchPhase::Moved) {
                    view.list.wheel(phase, 0., now);
                }
                return;
            }
            view.list.wheel(phase, -dy, now);
        }
    }

    /// A wheel of lines (a mouse), not the trackpad.
    pub fn wheel_lines(&mut self, dy: f32, now: f64) {
        let front = self.front.clone();
        if let Some(view) = self.chats.get_mut(&front) {
            view.list.scroll_by(-dy, now);
        }
    }

    /// Whether a point of the window is on the chat in front's timeline.
    pub fn contains(&self, x: f32, y: f32) -> bool {
        self.drawn_at.get(&self.front).is_some_and(|(r, _)| x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) && self.seen(&self.front, x, y)
    }

    /// Whether a point of a chat's timeline is in what shows of it.
    fn seen(&self, chat: &str, x: f32, y: f32) -> bool {
        self.clips.get(chat).is_none_or(|c| x >= c.x && x < c.x + c.w && y >= c.y && y < c.y + c.h)
    }

    /// Whether a chat in front shows what it is: its window read, its blocks made, those in
    /// view laid out (a picture of it then is a picture of it, not of it loading).
    pub fn settled(&self, chat: &str) -> bool {
        let (Some(feed), Some(view)) = (self.feed.as_ref(), self.chats.get(chat)) else { return false };
        if self.front != chat || feed.timeline.selected() != chat || feed.timeline.loading() || view.made.is_none() {
            return false;
        }
        let shown = view.list.shown();
        view.list.visible(shown, shown + view.list.viewport).all(|i| view.list.items[i].data.drawn.is_some())
    }

    /// The stills for the `Kind::Visual` blocks in the range `paint_chat` actually paints:
    /// a page out of the live pool shows its still, and so does one whose island has not shown
    /// its part yet (a page opening); a picture has no live pages so every visible one shows its
    /// still. Blocks outside the painted range are never touched.
    fn painted_stills(&self, view: &ChatView, height: f32, under: f32, under_footer: f32, pass: TimelinePaint) -> HashMap<String, Arc<gpui::RenderImage>> {
        let mut stills = HashMap::new();
        if self.stills.is_empty() {
            return stills;
        }
        let live = |item: &str| pass != TimelinePaint::Picture && self.islands.slots.iter().any(|s| s.shown && s.item == item);
        for i in painted_range(&view.list, height, under, under_footer) {
            let Kind::Visual { item } = &view.list.items[i].data.spec.kind else { continue };
            if live(item) {
                continue;
            }
            if let Some(image) = self.still_of(item).and_then(|p| self.stills.get(&p).cloned().flatten()) {
                stills.insert(item.clone(), image);
            }
        }
        stills
    }

    /// Paints a chat's timeline in `bounds` as laid out: with a page an agent showed by its
    /// still where its island is not live, or everywhere for a `picture`.
    fn paint_view(&self, chat_id: &str, bounds: Bounds<Pixels>, pass: TimelinePaint, window: &mut Window, cx: &mut App) {
        let Some(view) = self.chats.get(chat_id) else { return };
        let Some(work) = self.look.as_ref() else { return };
        let Some((_, left)) = self.drawn_at.get(chat_id).copied() else { return };
        // Under the header too, on screen; a picture is of the column alone.
        let under = if pass == TimelinePaint::Picture { 0. } else { self.underlaps.get(chat_id).copied().unwrap_or(0.) };
        let under_footer = if pass == TimelinePaint::Picture { 0. } else { self.footers.get(chat_id).copied().unwrap_or(0.) };
        let stills = self.painted_stills(view, f32::from(bounds.size.height), under, under_footer, pass);
        let paints = Paints { under_header: under, under_footer, before_label: pass == TimelinePaint::BeforeLabel, pictures: &self.pictures, stills, copied: self.copied_label.as_ref(), loading: self.loading_label.as_ref(), focus: self.access.ring(chat_id, self.feed.as_ref().map_or("", |f| f.timeline.selected()), view), under: self.unders.get(chat_id).copied() };
        paint_chat(view, work, self.frozen, &paints, bounds, left - f32::from(bounds.origin.x), window, cx);
    }

    /// The element for a chat's timeline at `rect`, at an opacity (the switch's crossing).
    /// With `watch`, what it draws is told to the pictures' book (pictures.rs): a chat in front
    /// at home, whose picture is taken once it has been still a moment.
    pub fn element<K: super::pictures::BookKey>(entity: &Entity<Self>, chat: &str, rect: Rect, opacity: f32, watch: Option<Watch<K>>, cx: &App) -> AnyElement {
        let this = entity.read(cx);
        let serial = this.serial;
        let front = chat == this.front;
        let paint_entity = entity.clone();
        let chat_id = chat.to_string();
        let focus = this.focus.clone();
        let cursor_entity = entity.clone();
        // Shown in part: drawn inside what shows, laid out where it is.
        let clip = this.clips.get(chat).copied();
        let (ox, oy) = clip.map_or((0., 0.), |c| (c.x, c.y));
        let mut root = div().id(gpui::SharedString::from(format!("timeline:{chat}"))).absolute().left(px(rect.x - ox)).top(px(rect.y - oy)).w(px(rect.w)).h(px(rect.h));
        if clip.is_none() {
            root = root.opacity(opacity);
        }
        if front {
            let e1 = entity.clone();
            let e2 = entity.clone();
            let e3 = entity.clone();
            let e4 = entity.clone();
            let e5 = entity.clone();
            let e6 = entity.clone();
            let e7 = entity.clone();
            // The root's own hitbox blocks what is under it (the workspace's input), not its
            // canvas's: one in front of the root's would leave the root's handlers unhovered.
            root = root
                .block_mouse_except_scroll()
                // The pointer gone from the list (to the chrome, a menu over it, out of the
                // window): no row is under it any more, as a page's rows lose `:hover`.
                .on_hover(move |hovered, window, cx| {
                    if !*hovered {
                        e6.update(cx, |t, cx| t.pointer_left(window, cx));
                    }
                })
                .track_focus(&focus)
                .on_mouse_down(MouseButton::Left, move |e, window, cx| e1.update(cx, |t, cx| t.mouse_down(e, window, cx)))
                // A right click on a card between chats: its menu (worklog/cards.rs).
                .on_mouse_down(MouseButton::Right, move |e, _, cx| e7.update(cx, |t, cx| t.context_down(e, cx)))
                .on_mouse_move(move |e, window, cx| e2.update(cx, |t, cx| t.mouse_move(e, window, cx)))
                .on_mouse_up(MouseButton::Left, move |e, window, cx| e3.update(cx, |t, cx| t.mouse_up(e, window, cx)))
                .on_mouse_up_out(MouseButton::Left, move |e, window, cx| e4.update(cx, |t, cx| t.mouse_up(e, window, cx)))
                .on_key_down(move |e, window, cx| e5.update(cx, |t, cx| t.key_down(e, window, cx)))
                // ⌘C, ⌘A and the Edit menu's items are actions, which GPUI dispatches before any
                // key listener and the window's root takes for the page with the keyboard: the
                // list answers them itself while it has the keyboard, nearer the focus.
                .on_action({
                    let entity = entity.clone();
                    move |_: &crate::textfield::Copy, _, cx| entity.update(cx, |t, cx| t.copy_selection(cx))
                })
                .on_action({
                    let entity = entity.clone();
                    move |_: &crate::textfield::SelectAll, _, cx| entity.update(cx, |t, cx| t.select_all(cx))
                });
        }
        let root = root.child(
            canvas(
                move |bounds, window, _| window.insert_hitbox(bounds, HitboxBehavior::Normal),
                move |bounds, hitbox, window, cx| {
                    if front {
                        let cursor = cursor_at(&cursor_entity, cx);
                        window.set_cursor_style(cursor, &hitbox);
                    }
                    paint_entity.update(cx, |this, cx| {
                        let started = Instant::now();
                        match &watch {
                            Some(Watch { book, key }) => {
                                let ((), mark) = window.paint_picture(bounds, true, |window| this.paint_view(&chat_id, bounds, TimelinePaint::Screen, window, cx));
                                // Something new on screen: once still for a moment, it is pictured
                                // (the window draws nothing meanwhile unless asked).
                                // One wake for the last change, not a timer for each frame that changed.
                                let actual = mark.fingerprint;
                                let Some(view) = this.chats.get(&chat_id) else { return };
                                let previous = if !view.before_label.is_empty() && view.clock_screen.is_some_and(|(last, _)| last != actual) {
                                    // Once per label change, compare the same live frame with the previous
                                    // digits. A simultaneous scroll, edit, hover or style change still wins.
                                    Some(window.paint_picture(bounds, false, |w| this.paint_view(&chat_id, bounds, TimelinePaint::BeforeLabel, w, cx)).1.fingerprint)
                                } else { None };
                                let screen = this.chats.get_mut(&chat_id).unwrap().picture_after_label(actual, previous);
                                if book.borrow_mut().seen(key, serial, screen, Instant::now()) {
                                    this.still_due = Some(Instant::now() + super::pictures::STILL + Duration::from_millis(30));
                                    if !this.still_waiting {
                                        this.still_waiting = true;
                                        cx.spawn(async move |this, cx| {
                                            let mut wait = super::pictures::STILL + Duration::from_millis(30);
                                            loop {
                                                cx.background_executor().timer(wait).await;
                                                let next = this
                                                    .update(cx, |t, cx| match t.still_due {
                                                        Some(due) if due > Instant::now() => Some(due - Instant::now()),
                                                        _ => {
                                                            t.still_due = None;
                                                            t.still_waiting = false;
                                                            cx.notify();
                                                            None
                                                        }
                                                    })
                                                    .ok()
                                                    .flatten();
                                                match next {
                                                    Some(w) => wait = w,
                                                    None => break,
                                                }
                                            }
                                        })
                                        .detach();
                                    }
                                }
                            }
                            None => this.paint_view(&chat_id, bounds, TimelinePaint::Screen, window, cx),
                        }
                        let mut costs = this.paint_costs.borrow_mut();
                        if costs.len() < 100_000 {
                            costs.push(started.elapsed().as_secs_f64() * 1000.);
                        }
                    });
                },
            )
            .size_full(),
        );
        // The ruler of chapters, over the rows and out of the timeline's picture (chapters.rs).
        let ruler = if front && clip.is_none() { this.ruler_element(entity, chat, rect) } else { None };
        let root = match ruler {
            Some(ruler) => root.child(ruler),
            None => root,
        };
        let notice = this.feed.as_ref().filter(|f| front && f.id == chat).and_then(|f| f.unreadable.as_ref());
        let root = root.children(notice.map(|(_,message)| div().absolute().top(px(8.)).left(px(8.)).right(px(8.))
            .px_3().py_2().rounded_md().bg(gpui::rgb(0xffefc7)).text_color(gpui::rgb(0x422e08)).text_sm().child(message.clone())));
        match clip {
            // What is outside is neither drawn nor hit: the clip is the content mask of both.
            Some(c) => div().absolute().left(px(c.x)).top(px(c.y)).w(px(c.w.max(0.))).h(px(c.h.max(0.))).overflow_hidden().opacity(opacity).child(root).into_any_element(),
            None => root.into_any_element(),
        }
    }

    /// A chat's timeline drawn at `rect` (where it is laid out) for a picture only: nothing of
    /// it shows in the frame, nothing of it takes the pointer. The book (pictures.rs) notes what
    /// it drew and says whether to take its picture; `on_screen`: the chat is drawn on screen
    /// this frame too.
    pub fn picture_element<K: super::pictures::BookKey>(entity: &Entity<Self>, chat: &str, rect: Rect, watch: Watch<K>, take: super::pictures::Take, on_screen: bool) -> AnyElement {
        let paint_entity = entity.clone();
        let chat_id = chat.to_string();
        let Watch { book, key } = watch;
        div()
            .absolute()
            .left(px(rect.x))
            .top(px(rect.y))
            .w(px(rect.w))
            .h(px(rect.h))
            .child(
                canvas(
                    |_, _, _| (),
                    move |bounds, _, window, cx| {
                        paint_entity.update(cx, |this, cx| {
                            let started = Instant::now();
                            let ((), mark) = window.paint_picture(bounds, false, |window| this.paint_view(&chat_id, bounds, TimelinePaint::Picture, window, cx));
                            let size = (f32::from(bounds.size.width), f32::from(bounds.size.height));
                            if book.borrow().log {
                                eprintln!("picture {:.1} {chat_id}: drawn apart in {:.2} ms", epoch_ms(), started.elapsed().as_secs_f64() * 1000.);
                            }
                            let done = book.borrow_mut().drawn(&key, this.serial, mark.fingerprint, on_screen, size, take, Instant::now());
                            if let Some(done) = done {
                                window.take_picture(&mark, done);
                            }
                        });
                    },
                )
                .size_full(),
            )
            .into_any_element()
    }
}

/// The pointer's shape over the chat in front: a hand on a link or a button, an I-beam on text.
fn cursor_at(entity: &Entity<NativeTimeline>, cx: &App) -> CursorStyle {
    let this = entity.read(cx);
    // Over an island, its page's.
    if let Some(id) = this.island_at(this.mouse) {
        return this.island_cursors.get(&id).cloned().unwrap_or(CursorStyle::Arrow);
    }
    let Some((chat, x, y)) = this.at(this.mouse) else { return CursorStyle::Arrow };
    let Some(view) = this.chats.get(&chat) else { return CursorStyle::Arrow };
    if let Some((i, hit)) = NativeTimeline::log_hit(view, x, y)
        && let Some(out) = view.list.items[i].data.drawn.as_ref().and_then(|d| d.out.as_ref())
    {
        let hand = hit.is_some_and(|h| out.hits[h].hand) || worklog::link_at(out, x, y - view.list.items[i].y).is_some();
        return if hand { CursorStyle::PointingHand } else if out.texts.is_empty() { CursorStyle::Arrow } else { CursorStyle::IBeam };
    }
    if this.on_jump(&chat, this.mouse) || NativeTimeline::button_at(view, x, y).is_some() || NativeTimeline::link_at(view, x, y).is_some() {
        return CursorStyle::PointingHand;
    }
    // `.user-turn-media .attachment-preview { cursor: zoom-in }`, which the shell shows as the
    // arrow for a page (shell.rs `cursor_style`).
    if NativeTimeline::picture_at(view, x, y).is_some() {
        return CursorStyle::Arrow;
    }
    CursorStyle::IBeam
}

/// A record's pictures (`item.media`), as the work log's cards show them.
fn media_of(item: &cadrega_core_client::Item) -> Vec<Value> {
    item.media.clone().unwrap_or_default()
}

/// The lines' thumbnails on their way (worklog `Extra.thumbs` holds them once read): what the
/// blocks in view and near still want, this frame's (chat, (attachment, type, block key)); how
/// many of them wait for a turn (the checks wait for none); those being read; those read, in
/// the order they came (the first go past `THUMBS`); the blocks waiting for each one being read
/// (chat, block key); those not read.
#[derive(Default)]
struct Thumbs {
    needs: Vec<(String, (String, String, String))>,
    queued: usize,
    flying: HashSet<String>,
    order: std::collections::VecDeque<String>,
    waiting: HashMap<String, HashSet<(String, String)>>,
    failed: HashSet<String>,
}

/// A picture as a line's thumbnail, off the frame: decoded (a GIF's first frame), cut to its
/// line's proportions (`thumb_ratio`: a tall picture from its top, a wide one about its
/// middle), shrunk to `THUMB_H` at twice the pixels, in GPUI's BGRA. A 3456 × 2234 screenshot
/// becomes 94 × 52 pixels: 20 KB kept where the picture would hold 31 MB.
fn thumbnail(bytes: &[u8], format: image::ImageFormat) -> Option<Arc<gpui::RenderImage>> {
    let picture = image::load_from_memory_with_format(bytes, format).ok()?;
    let (w, h) = (picture.width() as f32, picture.height() as f32);
    let ratio = worklog::rows::thumb_ratio(w, h);
    let (cw, ch) = if w / h.max(1.) > ratio { ((h * ratio).round().max(1.), h) } else { (w, (w / ratio).round().max(1.)) };
    let th = (worklog::rows::THUMB_H * 2.).round() as u32;
    let tw = (th as f32 * ratio).round() as u32;
    let cut = picture.crop_imm(((w - cw) / 2.).floor() as u32, 0, cw as u32, ch as u32);
    let mut small = cut.thumbnail_exact(tw, th).into_rgba8();
    for pixel in small.chunks_exact_mut(4) {
        pixel.swap(0, 2);
    }
    Some(Arc::new(gpui::RenderImage::new(smallvec::smallvec![image::Frame::new(small)])))
}

/// `fileInside` of the desktop: a file in the folder (the folder absolute, the path relative
/// and not empty), its real place inside the folder's, a file; as the File tab opens it, its
/// folder and its name.
pub(crate) fn file_inside(cwd: &str, path: &str) -> Option<(String, String)> {
    // The chat's folder is another Computer's: the same path here may be another file.
    if crate::core::window().is_some() {
        return None;
    }
    let (cwd, rel) = (std::path::Path::new(cwd), std::path::Path::new(path));
    if !cwd.is_absolute() || rel.is_absolute() || path.is_empty() {
        return None;
    }
    let root = std::fs::canonicalize(cwd).ok()?;
    let file = std::fs::canonicalize(root.join(rel)).ok()?;
    if file != root && !file.starts_with(&root) {
        return None;
    }
    if !std::fs::metadata(&file).ok()?.is_file() {
        return None;
    }
    Some((file.parent()?.to_string_lossy().to_string(), file.file_name()?.to_string_lossy().to_string()))
}

/// `browser.openEvidence`: `cadrega-evidence:<hash>/<n>-<uuid>.png` under the data folder's
/// `browser/evidence`, its real place inside it.
fn evidence_path(uri: &str) -> Option<std::path::PathBuf> {
    // A file of this Mac opened with its app: never for a window on another Computer, whose
    // chat names it (docs/connect.md, the table of powers: files).
    if crate::core::window().is_some() || !super::links::is_evidence(uri) {
        return None;
    }
    let root = std::fs::canonicalize(crate::core::app_data_dir().join("browser").join("evidence")).ok()?;
    let path = std::fs::canonicalize(root.join(uri.strip_prefix("cadrega-evidence:")?)).ok()?;
    path.starts_with(&root).then_some(path).filter(|p| *p != root)
}

fn content_presented(selected: &str, drawn: Option<&str>, rows: bool, settled: bool) -> bool {
    rows && settled && drawn == Some(selected)
}

#[test]
fn a_side_or_main_timeline_reads_only_its_own_presented_content() {
    assert!(!content_presented("a",None,true,true));
    assert!(!content_presented("a",Some("b"),true,true));
    assert!(!content_presented("a",Some("a"),false,true));
    assert!(!content_presented("a",Some("a"),true,false));
    assert!(content_presented("a",Some("a"),true,true));
}

/// A chat pushed, as `conversations` holds it for whom a Bot's message names: its title, its
/// provider, a Bot's name and look, a group's members.
/// The keys that open the menu of the control with the keyboard: ⌃Return (AppKit's) and ⇧F10.
pub(crate) fn opens_menu(k: &gpui::Keystroke) -> bool {
    let m = k.modifiers;
    (k.key == "enter" && m.control && !m.platform && !m.alt && !m.shift) || (k.key == "f10" && m.shift && !m.platform && !m.control && !m.alt)
}

fn chat_value(c: &cadrega_core_client::Conversation) -> Value {
    let mut v = json!({ "id": c.id, "outcome": c.outcome, "title": c.title, "provider": serde_json::to_value(c.provider).unwrap_or(Value::Null) });
    if c.orchestra.is_some() && c.run_activity().rests() { v["silent"] = Value::Bool(true); }
    // A fork whose source had started chats: the copies that came along, by the original's id,
    // for its rows to lead to them (worklog/rows.rs, `chat_line`).
    if let Some(forked) = c.orchestra_forked.as_ref() {
        let copies: serde_json::Map<String, Value> = forked.chats.iter().filter_map(|f| Some((f.id.clone(), json!(f.copy.as_ref()?)))).collect();
        if !copies.is_empty() {
            v["copies"] = Value::Object(copies);
        }
        // Those whose copy could not be made: their rows say so.
        let uncopied: Vec<&str> = forked.chats.iter().filter(|f| f.error.is_some()).map(|f| f.id.as_str()).collect();
        if !uncopied.is_empty() {
            v["uncopied"] = json!(uncopied);
        }
    }
    // A copy a fork brought along, stopped by the fork: its row says so (worklog/rows.rs).
    if let Some(report) = c.orchestra.as_ref().and_then(|l| l.report.as_ref()).filter(|r| r.reason.as_deref() == Some("fork")) {
        v["fork"] = json!(if report.unstarted { "unstarted" } else { "cut" });
    }
    if let Some(b) = &c.bot {
        v["bot"] = json!({ "name": b.name, "label": b.label, "shape": b.shape, "color": b.color, "photo": b.photo });
    }
    if let Some(g) = &c.group {
        v["group"] = json!({ "members": g.members });
    }
    v
}

/// Whether a block must be laid out (again): never laid out, or what it shows changed.
/// The sub-agents' shades for the marks of `own`'s timeline (`chat` none) or of a chat it started:
/// its account as read (`NativeTimeline::accounts`), else its provider's default account, the
/// chat noted to lay out again once it is known.
fn tinter<'a>(tints: &'a Option<Arc<super::worklog::tint::AgentTints>>, accounts: &'a Accounts, missed: &'a std::cell::RefCell<HashSet<String>>, own: &'a str) -> impl Fn(Option<&str>, &str) -> Option<Arc<super::worklog::tint::Tones>> + 'a {
    move |chat: Option<&str>, provider: &str| {
        let tints = tints.as_ref()?;
        let chat = chat.unwrap_or(own);
        let account = accounts.get(chat);
        if account.is_none() && !chat.is_empty() {
            missed.borrow_mut().insert(chat.to_string());
        }
        tints.tones_for(account.map(|(p, i)| (p.as_str(), i.as_deref())), provider)
    }
}

/// What the blocks in view ask of the frames to come: whether one moves (a transition: the display's
/// rate), and when one moving on its own clock next wants a frame. A block is woken at the sooner
/// of its layout's beat (`relay_at`, laid out again then) and its paint's (`paint_beat`: a live
/// mark, a shimmer, a spinner, only drawn again), its endless marks with it; only an endless one
/// with neither takes the ambient beat (docs/shell.md, «Quanto costa»).
fn beat_of<'a>(drawn: impl Iterator<Item = &'a Drawn>, now: f64, frozen: bool, resting: bool) -> (bool, Option<f64>) {
    let mut ambient: Option<f64> = None;
    let mut moving = false;
    for d in drawn {
        moving |= d.animating;
        let at = if resting {
            d.out.as_ref().filter(|o| o.child_marks_live && !frozen).map(|_| now + worklog::out::MARK_MS)
        } else {
            let painted = d.paint_beat.filter(|_| !frozen).map(|ms| now + ms);
            d.relay_at.into_iter().chain(painted).reduce(f64::min)
                .or_else(|| (d.endless && !frozen).then_some(now + worklog::out::AMBIENT_MS))
        };
        if let Some(at) = at {
            ambient = Some(ambient.map_or(at, |a: f64| a.min(at)));
        }
    }
    (moving, ambient)
}

/// Whether a timeline stepped by whoever shows it is still to be stepped: it wants another frame,
/// or something in it moves on its own clock (`ambient_at`).
fn stale_after_step(more: bool, ambient_at: Option<f64>) -> bool {
    more || ambient_at.is_some()
}

/// When the window is to be woken for what moves on its own clock: never for a quiet timeline or
/// one asleep, never twice for the same moment.
fn ambient_wake(ambient_at: Option<f64>, pending: Option<f64>, quiet: bool, asleep: bool) -> Option<f64> {
    let at = ambient_at.filter(|_| !quiet && !asleep)?;
    if pending.is_some_and(|w| w <= at + 1.) {
        return None;
    }
    Some(at)
}

/// The pages an agent showed (`Kind::Visual`) in view or within `OVERSCAN` of it, the only ones
/// whose stills are read and kept from the budget.
/// A block of `chat`'s list that may be an island: its page's frame in the window, cut to what
/// the timeline shows of it (`seen`) on every side. Its chat is the list's own, never the one
/// the window reads: a chat just come in front is laid out from its kept blocks before its
/// window is read (`ours`), and named by the window it was the chat before's, whose pins and
/// pages it then took. `still`: whether its record names one, or none where the window read is
/// not this chat's yet. Unread, a record is not taken for a page with no still: every page in
/// view would be wanted live at once (up to `MAX_LIVE`), each a renderer's work, for the moment
/// its chat takes to be read.
fn island_candidate(chat: &str, item: &str, frame: Rect, seen: Rect, still: Option<bool>) -> super::islands::Candidate {
    super::islands::Candidate { item: item.to_string(), conversation: chat.to_string(), frame, clip: super::islands::clipped(frame, seen), still: still.unwrap_or(true) }
}

fn visuals_near(list: &List<Block>) -> Vec<String> {
    list.visible(list.scroll - OVERSCAN, list.scroll + list.viewport + OVERSCAN)
        .filter_map(|i| match &list.items[i].data.spec.kind {
            Kind::Visual { item } => Some(item.clone()),
            _ => None,
        })
        .collect()
}

/// Whether a block is laid out again. `signature`: what it shows now (`blocks::signature`, or
/// as `Signed` read it), asked only when nothing else already says so.
fn needs_layout(block: &Block, now: f64, dirty: &HashSet<String>, laid_for: (i32, u64), signature: impl FnOnce() -> u64) -> bool {
    match &block.drawn {
        None => true,
        // A piece of an answer is laid out again when its text changed (it grew while
        // streaming, or settled); the work log's while it moves, or when its own state changed
        // (a press, a scroller); anything when what it shows did.
        Some(d) => match &block.spec.kind {
            Kind::End => false,
            // Laid out for another width, column or look, too.
            _ => d.laid_for != laid_for || d.animating || d.clocks.iter().any(|(_, at)| now >= *at) || d.relay_at.is_some_and(|t| now + 0.5 >= t) || dirty.contains(&block.spec.key) || d.signature != signature(),
        },
    }
}

/// What every block's signature is read from, besides its own spec and its clock: the window's
/// records, turns and agents (`Timeline::revision`), the rows made of them, the blocks made of
/// those (`List::revision`), the width and look, and the copies showing (by record and until
/// when, in any order). While none of it moves, a block's signature is the one last read.
#[derive(Clone, Copy, Debug, PartialEq)]
struct SignKey {
    timeline: u64,
    rows: u64,
    blocks: u64,
    laid_for: (i32, u64),
    copies: (usize, u64),
}

impl SignKey {
    fn of(feed: &Feed, list: &List<Block>, laid_for: (i32, u64), copied: &HashMap<String, f64>, now: f64) -> SignKey {
        use std::hash::BuildHasher;
        let hasher = std::hash::BuildHasherDefault::<std::collections::hash_map::DefaultHasher>::default();
        let showing = copied.iter().filter(|(_, until)| **until > now);
        let copies = showing.fold((0, 0u64), |(n, sum), (id, until)| (n + 1, sum.wrapping_add(hasher.hash_one((id, until.to_bits())))));
        SignKey { timeline: feed.timeline.revision, rows: feed.rows_revision, blocks: list.revision, laid_for, copies }
    }
}

/// A block's signature as last read: at which moment of its clock, and until when it holds.
#[derive(Clone, Copy, Debug)]
struct Reading {
    signature: u64,
    from: f64,
    until: f64,
}

impl Reading {
    const UNREAD: Reading = Reading { signature: 0, from: f64::INFINITY, until: f64::NEG_INFINITY };
}

/// Each block's signature as last read (`needs_layout`), by its place in the list, kept while
/// the key it was read under holds (`SignKey`). Every frame asked each of a long chat's ~6,000
/// blocks for its signature, hashing its records, its row and the words it wrote, to find the
/// one or two that changed; now a frame whose window, rows, blocks and copies are where they
/// were reads none, but those its own clock moved (a receipt's minute, a running run's second,
/// the live row's half second), at the moment it moves. What says a block is laid out again
/// besides (never laid out, another width, moving, its beat, `dirty`) is asked as before.
#[derive(Debug, Default)]
struct Signed {
    key: Option<SignKey>,
    of: Vec<Reading>,
    /// How many signatures were read again since the chat's view was made: what its frames
    /// cost (the tests read it).
    read_again: usize,
}

impl Signed {
    /// A frame under `key`, of a list `len` blocks long: what was read under another key, or of
    /// another list, is forgotten.
    fn frame(&mut self, key: SignKey, len: usize) {
        if self.key != Some(key) || self.of.len() != len {
            self.key = Some(key);
            self.of.clear();
            self.of.resize(len, Reading::UNREAD);
        }
    }

    /// Block `i`'s signature at `at` (the moment its clock is read at): the one read, while `at`
    /// is within the time it holds for; else `sign` (the signature, until when it holds).
    fn read(&mut self, i: usize, at: f64, sign: impl FnOnce() -> (u64, f64)) -> u64 {
        if let Some(r) = self.of.get(i)
            && r.from <= at
            && at < r.until
        {
            return r.signature;
        }
        self.read_again += 1;
        let (signature, until) = sign();
        if let Some(r) = self.of.get_mut(i) {
            *r = Reading { signature, from: at, until };
        }
        signature
    }

    /// Block `i` changed in place (an answer's piece took its new text): read again.
    fn forget(&mut self, i: usize) {
        if let Some(r) = self.of.get_mut(i) {
            *r = Reading::UNREAD;
        }
    }
}

/// Entries of the work log that draw nothing (`entries_flow` gives them no place): the block
/// after them takes their gap, as the web's grid gives the next one no gap of its own.
fn empty_entries(list: &mut List<Block>, i: usize) {
    let item = &list.items[i];
    if item.height > 0. || !matches!(&item.data.spec.kind, Kind::Log { piece: Some(worklog::Piece::Entries { .. }), .. }) || item.gap == 0. {
        return;
    }
    let (gap, row) = (item.gap, item.data.spec.row);
    list.set_gap(i, 0.);
    if let Some(next) = list.items.get(i + 1).filter(|n| n.data.spec.row == row && matches!(n.data.spec.kind, Kind::Prose { .. } | Kind::Log { piece: Some(worklog::Piece::Entries { .. }), .. })) {
        let own = next.gap;
        // The row's first: what the row before owes; else nothing more than the next's own.
        let first = list.items[..i].last().is_none_or(|p| p.data.spec.row != row);
        list.set_gap(i + 1, if first { gap } else { own });
    }
}

/// The margins between an answer's pieces collapse as between its blocks.
/// The card of block `i` at the view's top (worklog/cards.rs anchors): its record and how far the
/// view's top is into it. None when the view's top is not in that block, or it draws no card.
fn card_at_top(list: &List<Block>, i: usize) -> Option<(String, f32)> {
    let item = list.items.get(i)?;
    let local = list.scroll - item.y;
    if local < 0. || local >= item.height {
        return None;
    }
    let anchors = &item.data.drawn.as_ref()?.out.as_ref()?.anchors;
    // The last card that starts at or above the view's top, else the first below it.
    let a = anchors.iter().filter(|a| a.1 <= local).max_by(|x, y| x.1.total_cmp(&y.1)).or_else(|| anchors.iter().min_by(|x, y| x.1.total_cmp(&y.1)))?;
    Some((a.0.clone(), local - a.1))
}

fn collapse(list: &mut List<Block>, i: usize) {
    if i == 0 {
        return;
    }
    let (prev, this) = (&list.items[i - 1].data, &list.items[i].data);
    let (Kind::Prose { item: a, .. }, Kind::Prose { item: b, chunk, .. }) = (&prev.spec.kind, &this.spec.kind) else { return };
    if a != b || *chunk == 0 {
        return;
    }
    if let (Some(p), Some(t)) = (&prev.drawn, &this.drawn) {
        let gap = p.margins.1.max(t.margins.0);
        list.set_gap(i, gap);
    }
}

/// The button back to the latest: 36 px, 3 px over the view's bottom (or the list's end),
/// centred on the rows, 5 px to the left (`.only-pane .timeline-foot .jump-latest`).
fn jump_rect(view: &ChatView, rect: Rect, left: f32) -> Rect {
    let end = view.list.items.last().map_or(view.list.content, |l| l.bottom()) - view.list.shown();
    let bottom = rect.y + end.min(rect.h);
    Rect { x: left + view.row_width / 2. - 18. - 5., y: bottom - 3. - 36., w: 36., h: 36. }
}

/// Paints a chat's timeline into `bounds`: its blocks in view, the history's edge, the fade
/// and the button back to the latest.
/// What the chats are painted with besides their own blocks: the pictures read, the chip's label.
#[derive(Clone, Copy, PartialEq)]
enum TimelinePaint { Screen, BeforeLabel, Picture }

struct Paints<'a> {
    /// How far above `bounds` the rows go on (`NativeTimeline::underlaps`).
    under_header: f32,
    /// How far below `bounds` the rows go on, under the composer (`NativeTimeline::footers`).
    under_footer: f32,
    before_label: bool,
    pictures: &'a IndexMap<String, Option<Arc<gpui::RenderImage>>>,
    /// The stills of the pages out of the live pool, by record.
    stills: HashMap<String, Arc<gpui::RenderImage>>,
    copied: Option<&'a super::text::Paragraph<Glyphs>>,
    /// "Loading earlier activity", while a page of earlier records is on its way.
    loading: Option<&'a super::text::Paragraph<Glyphs>>,
    /// The work log's hit VoiceOver gave the keyboard: (block, hit) (access/, marked).
    focus: Option<(usize, usize)>,
    /// The ground under the timeline where it is not the look's background: the fade's colour.
    under: Option<gpui::Hsla>,
}

#[allow(clippy::too_many_arguments)]
/// An attached artifact's tile (Artefatti v3, blocks.rs `lay_tile`): its cards back to front in
/// the pictures' frames, each its picture when read (filling its card, cut about its centre when
/// its proportions are not the card's), and the chip under its kind's glyph in the front card's
/// corner. Its glyph, its button and its sketch's title are the block's icons and texts.
fn paint_tile(tile: &super::blocks::Tile, r: Bounds<Pixels>, look: &super::style::Look, window: &mut Window, cx: &App) {
    let (fill, edge) = if look.mode == crate::kit::Mode::Dark { (gpui::rgb(0x191919), gpui::rgb(0x292929)) } else { (gpui::rgb(0xf6f6f6), gpui::rgb(0xe4e4e4)) };
    let (x, y) = (f32::from(r.origin.x), f32::from(r.origin.y));
    let boxes = crate::artifact_thumbs::cards(tile.deck, (x, y, f32::from(r.size.width), f32::from(r.size.height)));
    for ((cx_, cy, cw, ch), path) in boxes.iter().copied().zip(&tile.paths) {
        let card = Bounds { origin: point(px(cx_), px(cy)), size: size(px(cw), px(ch)) };
        window.paint_quad(gpui::quad(card, gpui::Corners::all(px(8.)), gpui::Hsla::from(fill), gpui::Edges::all(px(1.)), gpui::Hsla::from(edge), gpui::BorderStyle::Solid));
        let Some(image) = path.as_deref().and_then(|p| crate::artifact_thumbs::picture(cx, p)) else { continue };
        let inner = Bounds { origin: card.origin + point(px(1.), px(1.)), size: size(card.size.width - px(2.), card.size.height - px(2.)) };
        let s = image.size(0);
        let (iw, ih) = (s.width.0.max(1) as f32, s.height.0.max(1) as f32);
        let (bw, bh) = (f32::from(inner.size.width).max(1.), f32::from(inner.size.height).max(1.));
        if ((iw / ih) / (bw / bh) - 1.).abs() < 0.02 {
            let _ = window.paint_image(inner, gpui::Corners::all(px(7.)), image, 0, false);
        } else {
            // Covering the card, cut to it about its centre.
            let k = (bw / iw).max(bh / ih);
            let (sw, sh) = (iw * k, ih * k);
            let scaled = Bounds { origin: inner.origin + point(px((bw - sw) / 2.), px((bh - sh) / 2.)), size: size(px(sw), px(sh)) };
            window.with_content_mask(Some(gpui::ContentMask { bounds: inner }), |window| {
                let _ = window.paint_image(scaled, gpui::Corners::default(), image, 0, false);
            });
        }
    }
    if let Some((fx, fy, _, fh)) = boxes.last().copied() {
        let chip = Bounds { origin: point(px(fx + 5.), px(fy + fh - 25.)), size: size(px(20.), px(20.)) };
        let ground = if look.mode == crate::kit::Mode::Dark { gpui::rgba(0x000000b8) } else { gpui::rgba(0xffffffe0) };
        window.paint_quad(gpui::quad(chip, gpui::Corners::all(px(6.)), gpui::Hsla::from(ground), gpui::Edges::all(px(1.)), gpui::Hsla::from(edge), gpui::BorderStyle::Solid));
    }
}

/// The items `paint_chat` paints (and whose stills `painted_stills` resolves): the viewport
/// extended above by `under_header` and below by `under_footer`.
fn painted_range(list: &List<Block>, height: f32, under_header: f32, under_footer: f32) -> std::ops::Range<usize> {
    let shown = list.shown();
    list.visible(shown - under_header.max(0.), shown + height + under_footer.max(0.))
}

fn paint_chat(view: &ChatView, work: &WorkLook, frozen: bool, paints: &Paints, bounds: Bounds<Pixels>, left: f32, window: &mut Window, cx: &mut App) {
    let look = &work.md;
    let shown = view.list.shown();
    let height = f32::from(bounds.size.height);
    let origin = bounds.origin + point(px(left), px(-shown));
    let highlight = selection_color(window.is_window_active());
    let now = epoch_ms();
    // The card whose menu is open: its «⋯» stays shown until the menu closes.
    let card_menu = crate::sidebar::menu::open_menu_key().and_then(|k| k.strip_prefix("card-menu:").map(str::to_string));
    // The search's marks (find.rs): every hit, and the one it stands on, under the glyphs.
    let (found_fill, found_lit) = super::find::colors(look.mode == crate::kit::Mode::Dark);
    let found = view.find.as_ref().filter(|f| !f.hits().is_empty());
    // The rows go on above the rectangle by the underlap, under the header and its fade, and
    // below it under the composer, through the fade into it.
    let under = paints.under_header.max(0.);
    let below = paints.under_footer.max(0.);
    let masked = Bounds { origin: point(bounds.origin.x, bounds.origin.y - px(under)), size: size(bounds.size.width, bounds.size.height + px(under + below)) };
    window.with_content_mask(Some(gpui::ContentMask { bounds: masked }), |window| {
        for i in painted_range(&view.list, height, under, below) {
            let item = &view.list.items[i];
            let previous = paints.before_label.then(|| view.before_label.get(&i)).flatten();
            let Some(drawn) = previous.or(item.data.drawn.as_ref()) else { continue };
            let at = origin + point(px(0.), px(item.y));
            let shows = drawn.hover_always || view.hover == Some(item.data.spec.row);
            // Its marks, on its layout as it is now (never on the one before a label's tick).
            let marks = found.filter(|_| previous.is_none()).map(|f| super::find::Marks { hits: f.in_row(i), active: f.active(), fill: found_fill, lit: found_lit }).filter(|m| !m.hits.is_empty());
            // The work log's own drawing, at its moment: what the pointer is over, what it was
            // over and how long ago, the row's clock (its shimmers, spinners and glyph).
            if let Some(out) = &drawn.out {
                let hover = view.hit.filter(|h| h.0 == i);
                let was = view.was.filter(|h| h.0 == i);
                let age = now - view.hover_since;
                let row_hover = view.hover == Some(item.data.spec.row);
                let selected = |t: usize, len: usize| view.selection.range_in(Pos { row: i, text: t, at: 0 }, len);
                let m = Moment {
                    origin: at,
                    hover: hover.and_then(|h| h.1),
                    row_hover,
                    was: Hover { hit: was.and_then(|h| h.1), row: was.is_some(), hit_age: age, row_age: if hover.is_some() != was.is_some() { age } else { f64::INFINITY } },
                    // The work log's (marked): the hit VoiceOver gave the keyboard (access/).
                    focus: paints.focus.filter(|f| f.0 == i).map(|f| f.1),
                    // A card's «⋯» whose menu is open (cards.rs): held shown.
                    held: card_menu.as_deref().and_then(|open| out.hits.iter().position(|h| matches!(&h.kind, worklog::HitKind::CardMenu { item, .. } if item == open))),
                    t: if frozen { 0. } else { (view.activity.at(now) - drawn.born).max(0.) },
                    marks_t: (now - drawn.born).max(0.),
                    frozen,
                    selected: &selected,
                    highlight,
                    found: marks.as_ref(),
                };
                // Never over another row: what a row paints stays in its box and the space
                // around it (its rings and shadows reach into the gaps, no further).
                let below = view.list.items.get(i + 1).map_or(list::PAD_BOTTOM, |n| n.gap);
                let row = Bounds { origin: point(bounds.origin.x, at.y - px(item.gap)), size: size(bounds.size.width, px(item.gap + item.height + below)) };
                window.with_content_mask(Some(gpui::ContentMask { bounds: row }), |window| worklog::paint(out, work, &m, window, cx));
                // Copied: "✓ Copiato" after the turn's time for a moment (`.turn-actions__copied`).
                if let Kind::Log { piece: Some(worklog::Piece::Actions { answer, .. }), .. } = &item.data.spec.kind
                    && answer.iter().any(|id| view.copied.get(id).is_some_and(|u| *u > now))
                    && let (Some(label), Some(time)) = (paints.copied, out.blocks.iter().find(|b| b.role == "turn-actions__time"))
                {
                    let (x, y) = (time.rect.x + time.rect.w + 4., 16. + 2.);
                    let w = 9. + 13. + 5. + label.max_width + 9.;
                    let chip = Bounds { origin: at + point(px(x), px(y)), size: size(px(w), px(26.)) };
                    let (fill, edge) = if look.mode == crate::kit::Mode::Dark { (gpui::rgb(0x1d1d1d), gpui::rgb(0x303030)) } else { (gpui::rgb(0xf0f0f0), gpui::rgb(0xdddddd)) };
                    window.paint_quad(gpui::quad(chip, gpui::Corners::all(px(13.)), gpui::Hsla::from(fill), gpui::Edges::all(px(1.)), gpui::Hsla::from(edge), gpui::BorderStyle::Solid));
                    let icon = Bounds { origin: at + point(px(x + 9.), px(y + 6.5)), size: size(px(13.), px(13.)) };
                    let _ = window.paint_svg(icon, "icons/check.svg".into(), gpui::TransformationMatrix::unit(), look.ink, cx);
                    let tb = super::layout::TextBox { x: x + 9. + 13. + 5., y: y + (26. - label.height) / 2., width: label.max_width, para: label.clone(), role: Role::Marker, tag: "span", path: String::new(), clip: None };
                    paint_text(&tb, at, None, highlight, window);
                }
                continue;
            }
            // An answer that has just arrived rises 6 px into place as it fades in (180 ms).
            let rise = match &item.data.spec.kind {
                Kind::Prose { item, .. } => view.fresh.get(item).map(|since| worklog::rows::ease_out((((now - since) / 180.) as f32).clamp(0., 1.))),
                _ => None,
            };
            let at = at + point(px(0.), px(rise.map_or(0., |e| 6. * (1. - e))));
            window.with_element_opacity(rise, |window| {
            // A page's still (`.visual-still`: the page's width, from its top, cut at its frame).
            if let (Kind::Visual { item: record }, Some(v)) = (&item.data.spec.kind, drawn.visual)
                && let Some(image) = paints.stills.get(record)
            {
                let frame = Bounds { origin: at + point(px(v.x), px(v.y)), size: size(px(v.w), px(v.h)) };
                let s = image.size(0);
                let h = v.w * s.height.0 as f32 / (s.width.0 as f32).max(1.);
                let scaled = Bounds { origin: frame.origin, size: size(px(v.w), px(h.max(v.h))) };
                // Taller than the still's own height: the still fills it, centred across (`cover`).
                let scaled = if h >= v.h {
                    scaled
                } else {
                    let w = v.h * s.width.0 as f32 / (s.height.0 as f32).max(1.);
                    Bounds { origin: frame.origin + point(px((v.w - w) / 2.), px(0.)), size: size(px(w), px(v.h)) }
                };
                window.with_content_mask(Some(gpui::ContentMask { bounds: frame }), |window| {
                    let _ = window.paint_image(scaled, gpui::Corners::default(), image.clone(), 0, false);
                });
            }
            // A person's pictures in their frames, and files on their cards.
            for a in &drawn.attachments {
                let r = Bounds { origin: at + point(px(a.rect.x), px(a.rect.y)), size: size(px(a.rect.w), px(a.rect.h)) };
                if let Some(tile) = &a.artifact {
                    paint_tile(tile, r, look, window, cx);
                    continue;
                }
                if a.picture {
                    let (fill, edge) = if look.mode == crate::kit::Mode::Dark { (gpui::rgb(0x191919), gpui::rgb(0x292929)) } else { (gpui::rgb(0xf6f6f6), gpui::rgb(0xe4e4e4)) };
                    window.paint_quad(gpui::quad(r, gpui::Corners::all(px(8.)), gpui::Hsla::from(fill), gpui::Edges::all(px(1.)), gpui::Hsla::from(edge), gpui::BorderStyle::Solid));
                    if let Some(Some(image)) = paints.pictures.get(&a.id) {
                        let inner = Bounds { origin: r.origin + point(px(1.), px(1.)), size: size(r.size.width - px(2.), r.size.height - px(2.)) };
                        let _ = window.paint_image(inner, gpui::Corners::all(px(7.)), image.clone(), 0, false);
                    }
                } else {
                    crate::kit::elements::paint_surface(r, &work.card, look.corners, window);
                }
            }
            if let Some(p) = drawn.placeholder {
                // What the work log will draw: a quiet stand-in of its size.
                let r = Bounds { origin: at + point(px(p.x), px(p.y)), size: size(px(p.w), px(p.h.max(1.))) };
                window.paint_quad(gpui::quad(r, gpui::Corners::all(px(8.)), look.detail.opacity(0.08), gpui::Edges::default(), gpui::transparent_black(), gpui::BorderStyle::Solid));
            }
            paint_decos(&drawn.laid.decos, at, look, window);
            for (t, text) in drawn.laid.texts.iter().enumerate() {
                if t >= drawn.hover_from && !shows {
                    continue;
                }
                let range = if text.role == Role::Marker { None } else { view.selection.range_in(Pos { row: i, text: t, at: 0 }, text.para.text.len()) };
                let hot = view.hot_link.filter(|&(row, index, _)| row == i && index == t).map(|(_, _, id)| (id, look.text));
                super::view::paint_text_found(text, at, range, highlight, marks.as_ref().map(|m| (m, t)), hot, window);
            }
            for icon in &drawn.icons {
                if icon.hover && !shows || icon.button.as_ref().is_some_and(|(_, a)| !view.serves.button(a)) {
                    continue;
                }
                let r = Bounds { origin: at + point(px(icon.rect.x), px(icon.rect.y)), size: size(px(icon.rect.w), px(icon.rect.h)) };
                if icon.name.is_empty() {
                    // An attachment, drawn as a stand-in of its size.
                    window.paint_quad(gpui::quad(r, gpui::Corners::all(px(8.)), look.detail.opacity(0.12), gpui::Edges::all(px(1.)), look.detail.opacity(0.25), gpui::BorderStyle::Solid));
                    continue;
                }
                let _ = window.paint_svg(r, format!("icons/{}.svg", icon.name).into(), gpui::TransformationMatrix::unit(), icon.color, cx);
            }
            });
        }
        // The history's edge (`HistoryEdge`): while a page of earlier records is on its way, its
        // words shimmer in the 28 px over the rows (`.history-edge`, centred; `.work-shimmer`).
        if view.loading_older
            && let Some(label) = paints.loading
            && list::PAD_TOP + list::HISTORY_EDGE > shown
        {
            let x = (view.row_width - label.max_width) / 2.;
            let y = list::PAD_TOP + (list::HISTORY_EDGE - label.height) / 2.;
            let tb = super::layout::TextBox { x, y, width: label.max_width, para: label.clone(), role: Role::Marker, tag: "span", path: String::new(), clip: None };
            let shimmer = worklog::out::Shimmer { range: 0..label.text.len(), x, w: label.max_width, base: work.shimmer_base, shine: work.shimmer_shine, band: 0.15 };
            let none = |_: usize, _: usize| None;
            let m = Moment { origin, hover: None, row_hover: false, was: Hover::SETTLED, focus: None, held: None, t: if frozen { 0. } else { now - view.older_since }, marks_t: 0., frozen, selected: &none, highlight, found: None };
            worklog::paint::paint_text_op(&tb, origin, None, highlight, 1., &[shimmer], None, &m, window);
        }
        // The timeline dissolves into the composer through the top fade's curve read upwards
        // (poses.rs `FootFade`): going on under it, the fade stays, its foot inside the footer;
        // cut at the footer's top, it reaches 7 % there and comes only away from the end.
        let fade = crate::poses::FootFade::of(f32::from(bounds.origin.y) + height, below);
        let strength = if fade.clear_at_rest() { 1. } else { view.foot };
        if strength > 0. {
            let bg = paints.under.unwrap_or(look.background);
            for (y0, y1, a0, a1) in fade.bands() {
                let band = Bounds { origin: point(bounds.origin.x, px(y0)), size: size(bounds.size.width, px(y1 - y0)) };
                window.paint_quad(gpui::fill(band, gpui::linear_gradient(180., gpui::linear_color_stop(bg.opacity(a0 * strength), 0.), gpui::linear_color_stop(bg.opacity(a1 * strength), 1.))));
            }
        }
        // And it offers a way back to the latest, crisp over the fade.
        if view.foot > 0. {
            let o = view.foot;
            let rect = Rect { x: f32::from(bounds.origin.x), y: f32::from(bounds.origin.y), w: f32::from(bounds.size.width), h: height };
            let j = jump_rect(view, rect, f32::from(bounds.origin.x) + left);
            let jb = Bounds { origin: point(px(j.x), px(j.y)), size: size(px(j.w), px(j.h)) };
            let (chip, edge, ink) = if look.mode == crate::kit::Mode::Dark { (gpui::rgb(0x1a1a1a), gpui::rgb(0x2e2e2e), gpui::rgb(0xd0d0d0)) } else { (gpui::rgb(0xffffff), gpui::rgb(0xe0e0e0), gpui::rgb(0x3a3a3a)) };
            let chip: gpui::Hsla = chip.into();
            let edge: gpui::Hsla = edge.into();
            let ink: gpui::Hsla = ink.into();
            window.paint_quad(gpui::quad(jb, gpui::Corners::all(px(18.)), chip.opacity(o), gpui::Edges::all(px(1.)), edge.opacity(o), gpui::BorderStyle::Solid));
            let icon = Bounds { origin: point(px(j.x + 9.5), px(j.y + 9.5)), size: size(px(17.), px(17.)) };
            let _ = window.paint_svg(icon, "icons/arrowDown.svg".into(), gpui::TransformationMatrix::unit(), ink.opacity(o), cx);
        }
    });
}

/// An item's whole text: the window keeps only the last 32 KB of a long one (TurnActions.tsx's
/// `fullText`), so the rest is read from the history, page by page.
pub async fn full_text(client: &Client, item: &cadrega_core_client::Item) -> String {
    if cadrega_transcript::js::code_points(&item.text) >= item.length {
        return item.text.clone();
    }
    let mut text = String::new();
    let mut offset: Option<u64> = Some(0);
    while let Some(at) = offset {
        let page = client.call("history", json!({ "action": "show", "conversationId": item.conversation_id, "itemId": item.id, "offset": at })).await;
        let Ok(page) = page else { return item.text.clone() };
        text.push_str(page.get("text").and_then(Value::as_str).unwrap_or_default());
        offset = page.get("nextOffset").and_then(Value::as_u64);
    }
    text
}

impl NativeTimeline {
    /// For the checks: a chat's list as it is.
    pub fn view(&self, chat: &str) -> Option<&ChatView> {
        self.chats.get(chat)
    }

    pub fn view_mut(&mut self, chat: &str) -> Option<&mut ChatView> {
        if self.frame_tops.as_ref().is_some_and(|(c, _)| c == chat) {
            self.frame_tops = None;
        }
        self.chats.get_mut(chat)
    }

    /// Lays out every block of a chat now, whatever the budget (the checks' geometry).
    pub fn lay_out_all(&mut self, chat: &str, now: f64) {
        self.frame_tops = None;
        let narrow = self.chats.get(chat).is_some_and(|c| c.narrow);
        let (window_h, look_generation) = (self.window.1, self.look_generation);
        let (Some(feed), Some(work), Some(shaper)) = (self.feed.as_mut(), if narrow { self.narrow_look.as_ref() } else { self.look.as_ref() }, self.shaper.as_mut()) else { return };
        let disclosures = self.disclosures.chat(Some(chat));
        let Some(view) = self.chats.get_mut(chat) else { return };
        let laid_for = view.laid_for(look_generation);
        let settings = LogSettings { view: view.view, serves: self.serves, viewport: view.list.viewport.max(1.), reduced_motion: self.reduced_motion, frozen: self.frozen, activity_at: view.activity.0, plan_docked: self.plan_docked.contains(chat) };
        let mut wanted = Vec::new();
        let mut log = blocks::LogCx { references: &self.references, look: work, data: LogData { items: &feed.timeline.items, turns: &feed.timeline.turns, executions: &view.executions.1, summaries: &view.summaries, extra: &self.extra, tint: None, latest: Some(&feed.latest_sent) }, settings, disclosures, states: &mut view.states, pictures: &self.picture_sizes, wanted: &mut wanted, copied: &view.copied, islands: &self.islands.heights, editing: self.edit.as_ref().filter(|e| e.chat == chat).map(|e| (e.item.as_str(), e.height)) , artifact_tiles: self.artifact_on.then_some(&self.artifact_tiles) };
        let copies = blocks::Copies { until: &view.copied, now };
        for i in 0..view.list.items.len() {
            let block = &view.list.items[i].data;
            if !needs_layout(block, now, &view.dirty, laid_for, || blocks::signature(feed, &block.spec, now, copies)) {
                continue;
            }
            let spec = view.list.items[i].data.spec.clone();
            let mut drawn = blocks::lay_out(shaper, &work.md, &mut log, feed, &spec, view.row_width, window_h, now);
            drawn.laid_for = laid_for;
            let height = drawn.laid.height;
            view.list.items[i].data.drawn = Some(Arc::new(drawn));
            view.list.set_height(i, height);
            collapse(&mut view.list, i);
            if i + 1 < view.list.items.len() {
                collapse(&mut view.list, i + 1);
            }
            empty_entries(&mut view.list, i);
        }
        // As in `step_front`: only the pictures never read.
        self.wanted.extend(wanted.into_iter().filter(|(id, _)| !self.picture_sizes.contains_key(id)));
    }

    /// Whether every picture asked for has been read (the check waits for them, as the
    /// reference waits for the page's).
    pub fn pictures_settled(&self) -> bool {
        self.wanted.is_empty() && self.pictures.iter().all(|(id, p)| p.is_some() || self.extra.failed_pictures.contains(id)) && self.thumbs.queued == 0 && self.thumbs.flying.is_empty()
    }

    pub fn shaper_mut(&mut self) -> Option<&mut GpuiShaper> {
        self.shaper.as_mut()
    }
}


/// Markdown as the plain words a card shows: no marks, one line, at most `max` characters.
fn plain(markdown: &str, max: usize) -> String {
    let mut out = String::new();
    for line in markdown.lines() {
        let line = line.trim().trim_start_matches(['#', '>', '-', '*', '+']).trim();
        if line.is_empty() || line.starts_with("```") || line.starts_with('|') {
            continue;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.extend(line.chars().filter(|c| !matches!(c, '*' | '`' | '_')));
        if out.chars().count() >= max {
            break;
        }
    }
    if out.chars().count() > max {
        out = out.chars().take(max).collect::<String>().trim_end().to_string() + "…";
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sidebar_at_120_hz_keeps_the_layout_key_of_capped_rows() {
        let mut view = ChatView::new("wide");
        for (window, summary) in [(1500., false), (1850., true)] {
            fit_column(&mut view, window, 0., 800.);
            let key = view.laid_for(1);
            for k in 0..=36 {
                let w = window - 320. * crate::chrome_motion::smooth(k as f32 / 36.);
                let dock = if summary { crate::poses::summary_dock(w).unwrap() } else { crate::poses::Dock::default() };
                fit_column(&mut view, w, dock.narrow, 800.);
                assert_eq!(view.row_width, crate::timeline::style::TIMELINE_WIDTH);
                assert_eq!(view.laid_for(1), key);
            }
        }
    }

    impl NativeTimeline {
        /// For a test of what the window reads of a chat's subagents (computer_helpers.rs): the
        /// chat as if its stream had listed these. Here, after the file's code: the scan of
        /// timeline/access reads a file's code up to its first cfg(test).
        pub(crate) fn test_list(&mut self, chat: &str, executions: &[Value]) {
            let view = self.chats.entry(chat.to_string()).or_insert_with(|| ChatView::new(chat));
            view.executions = (executions.to_vec(), executions.iter().filter_map(|e| serde_json::from_value(e.clone()).ok()).collect());
        }
    }

    // From GPT-6 Astra's review of ec034197 (review-tests/run-native.py), on the real functions
    // instead of their text extracted.
    fn drawn(animating: bool, relay_at: Option<f64>, endless: bool) -> Drawn {
        Drawn { animating, relay_at, endless, ..Default::default() }
    }

    #[test]
    fn a_declared_beat_is_kept_and_only_an_endless_one_without_one_takes_thirty_frames() {
        // A live mark that declared its beat wakes at it, not at thirty frames a second.
        assert_eq!(beat_of([drawn(false, Some(1000.), true)].iter(), 0., false, false), (false, Some(1000.)));
        // The run's glyph at its own thirty.
        assert_eq!(beat_of([drawn(false, Some(1000. / 30.), false)].iter(), 0., false, false), (false, Some(1000. / 30.)));
        // An endless one with no beat of its own takes the ambient beat; frozen, none.
        assert_eq!(beat_of([drawn(false, None, true)].iter(), 5., false, false), (false, Some(5. + worklog::out::AMBIENT_MS)));
        assert_eq!(beat_of([drawn(false, None, true)].iter(), 5., true, false), (false, None));
        // The soonest of several, and a transition says it moves.
        assert_eq!(beat_of([drawn(false, Some(80.), false), drawn(true, Some(1000.), false)].iter(), 0., false, false), (true, Some(80.)));
    }

    #[test]
    fn elapsed_labels_keep_their_own_boundaries_and_only_the_digits_may_lag_in_a_thumbnail() {
        let next = worklog::out::next_label_change;
        assert_eq!(next(125., 3_999., 1_000.), 4_125.);
        assert_eq!(next(125., 4_125., 1_000.), 5_125.);
        assert_eq!(next(125., 75_300., 60_000.), 120_125.);
        let mut view = ChatView::new("permitted");
        view.activity.update(true, 1.);
        assert_eq!(view.picture_after_label(10, None), 10);
        assert_eq!(view.picture_after_label(20, Some(10)), 10);
        assert_eq!(view.picture_after_label(20, None), 10);
        assert_eq!(view.picture_after_label(30, Some(21)), 30, "scroll or content changed on the very same tick");
        view.activity.update(false, 5.);
        assert_eq!(view.picture_after_label(40, None), 40);
    }

    #[test]
    fn a_thumbnail_taken_during_approval_reads_the_same_activity_time_until_resume() {
        let mut clock = ActivityClock::default();
        clock.update(true, 1200.);
        for now in [1210., 1690., 2480., 73000.] {
            clock.update(true, now);
            assert_eq!(clock.at(now), 1200.);
        }
        clock.update(false, 75000.);
        assert_eq!(clock.at(75100.), 75100.);
        clock.update(true, 78000.);
        assert_eq!(clock.at(91500.), 78000.);
    }

    #[test]
    fn approval_stops_the_ambient_wake_and_keeps_transitions_and_working_children() {
        let footer = drawn(false, Some(33.), true);
        assert_eq!(beat_of([&footer].into_iter(), 5., false, true), (false, None));
        let moving = drawn(true, None, false);
        assert_eq!(beat_of([&footer, &moving].into_iter(), 5., false, true), (true, None));
        assert_eq!(beat_of([&footer].into_iter(), 5., false, false), (false, Some(33.)));
        use worklog::rows::execution_working;
        let child = |status, chat| serde_json::from_value::<Execution>(json!({
            "id":"child", "kind":"agent", "status":status, "chat":chat
        })).unwrap();
        assert!(execution_working(&child("running", Value::Null)));
        assert!(execution_working(&child("running", json!({"id":"side","state":"running"}))));
        // orchestra.ts::decorate reports a held chat as a running execution whose presence
        // says waiting. The starter must still draw the marks of the chats below it.
        assert!(execution_working(&child("running", json!({"id":"side","state":"waiting","chats":2,"chatsAtWork":1}))));
        assert!(!execution_working(&child("waiting", Value::Null)));
        assert!(!execution_working(&child("running", json!({"id":"side","asks":true}))));
        assert!(!execution_working(&child("running", json!({"id":"side","state":"approval"}))));
    }

    #[test]
    fn a_chat_s_pages_out_of_view_are_evictable_under_the_byte_budget() {
        // One chat in front, 60 pages an agent showed, 4 MiB each, one in view: only those within
        // the overscan are kept from the budget, the rest goes as any other chat's.
        let spec = |i: usize| Spec { key: format!("visual:page-{i}"), row: i, row_id: format!("row-{i}"), kind: Kind::Visual { item: format!("page-{i}") }, gap: 0., estimate: 480. };
        let mut list: List<Block> = List::default();
        list.replace((0..60).map(|i| Item::new(format!("visual:page-{i}"), 0., 480., Block { spec: spec(i), drawn: None })).collect(), 0.);
        list.viewport = 400.;
        list.scroll = 0.;
        let near = visuals_near(&list);
        assert!(near.len() < 5, "{near:?}");
        let ids: Vec<String> = (0..60).map(|i| format!("page-{i}")).collect();
        let entries: Vec<(&str, usize)> = ids.iter().map(|p| (p.as_str(), 4 << 20)).collect();
        let gone = super::super::budget::over(&entries, |p| near.iter().any(|n| n == p), super::super::budget::STILLS, super::super::budget::STILL_BYTES);
        assert!((entries.len() - gone.len()) * (4 << 20) <= super::super::budget::STILL_BYTES);
        assert!(near.iter().all(|n| !gone.contains(&n.as_str())));
    }

    // The second review of d33fdf22 (Astra, review-tests/run-edges-v2.py): a quiet timeline
    // left with only a spinner or a number of its own wakes no window, and the step side_follow
    // gives it right after keeps it stale, so the Panoramica pictures its next frame. Adapted:
    // `wake_for_ambient`'s decision and `stepped`'s are their pure parts (`ambient_wake`,
    // `stale_after_step`); the harness ran them on a stand-in timeline.
    #[test]
    fn quiet_ambient_survives_the_real_side_follow_stepped_call() {
        assert_eq!(ambient_wake(Some(80.), None, true, false), None, "no private wake for a quiet timeline");
        assert!(stale_after_step(false, Some(80.)), "ambient work erased: the overview never pictures the next spinner/number frame without another push");
    }

    #[test]
    fn quiet_no_animation_really_rests() {
        assert_eq!(ambient_wake(None, None, true, false), None);
        assert!(!stale_after_step(false, None));
        assert!(stale_after_step(true, None));
    }

    #[test]
    fn a_quiet_or_sleeping_timeline_wakes_no_window() {
        assert_eq!(ambient_wake(Some(100.), None, false, false), Some(100.));
        assert_eq!(ambient_wake(Some(100.), None, true, false), None);
        assert_eq!(ambient_wake(Some(100.), None, false, true), None);
        // One already on its way for that moment: none more.
        assert_eq!(ambient_wake(Some(100.), Some(100.), false, false), None);
        assert_eq!(ambient_wake(Some(50.), Some(100.), false, false), Some(50.));
    }

    fn png(w: u32, h: u32, top: [u8; 4], rest: [u8; 4], band: u32) -> Vec<u8> {
        let picture = image::RgbaImage::from_fn(w, h, |_, y| image::Rgba(if y < band { top } else { rest }));
        let mut bytes = std::io::Cursor::new(Vec::new());
        picture.write_to(&mut bytes, image::ImageFormat::Png).unwrap();
        bytes.into_inner()
    }

    fn pixel(thumb: &gpui::RenderImage, x: usize, y: usize) -> [u8; 4] {
        let w = thumb.size(0).width.0 as usize;
        let b = thumb.as_bytes(0).unwrap();
        let at = (y * w + x) * 4;
        [b[at], b[at + 1], b[at + 2], b[at + 3]]
    }

    #[test]
    fn a_tall_picture_shows_its_top_at_the_line_s_height() {
        // 400 × 1600, red over its top 300 rows: cut to 1.2 from the top (400 × 333), shrunk.
        let thumb = thumbnail(&png(400, 1600, [255, 0, 0, 255], [0, 0, 255, 255], 300), image::ImageFormat::Png).unwrap();
        let s = thumb.size(0);
        assert_eq!((s.width.0, s.height.0), (62, 52));
        // GPUI's order is BGRA: red's 255 is the third byte.
        assert_eq!(pixel(&thumb, 31, 10), [0, 0, 255, 255]);
        // Its last rows are the blue under the red band.
        assert_eq!(pixel(&thumb, 31, 51), [255, 0, 0, 255]);
    }

    #[test]
    fn a_wide_picture_keeps_its_middle_at_most_1_8_wide() {
        let thumb = thumbnail(&png(3456, 900, [9, 9, 9, 255], [9, 9, 9, 255], 0), image::ImageFormat::Png).unwrap();
        let s = thumb.size(0);
        assert_eq!((s.width.0, s.height.0), (94, 52));
        assert!(thumbnail(b"not a picture", image::ImageFormat::Png).is_none());
    }
}

#[cfg(test)]
mod signed_tests {
    use super::*;

    fn key(timeline: u64) -> SignKey {
        SignKey { timeline, rows: 1, blocks: 1, laid_for: (2800, 0), copies: (0, 0) }
    }

    /// A frame reads a block's signature again only when what it is read from moved (the
    /// window's revision, its rows, its blocks, the width and look, the copies), when its own
    /// clock moved past when it holds, or when the block changed in place.
    #[test]
    fn a_signature_is_read_again_only_when_its_key_or_its_clock_moves() {
        let reads = std::cell::Cell::new(0);
        let sign = |signature: u64, until: f64| {
            reads.set(reads.get() + 1);
            (signature, until)
        };
        let mut signed = Signed::default();
        signed.frame(key(1), 3);
        assert_eq!(signed.read(0, 1000., || sign(7, f64::INFINITY)), 7);
        assert_eq!(signed.read(1, 1000., || sign(8, 1999.)), 8);
        assert_eq!(reads.get(), 2);
        // The next frames, nothing moved: none read, whatever the clock of a block without one.
        for now in [1000., 1500., 1998.9] {
            signed.frame(key(1), 3);
            assert_eq!(signed.read(0, now, || sign(0, 0.)), 7);
            assert_eq!(signed.read(1, now, || sign(0, 0.)), 8);
        }
        assert_eq!(reads.get(), 2, "the key held: no signature read");
        // Its clock past when it holds: that block alone.
        assert_eq!(signed.read(1, 1999., || sign(9, 2999.)), 9);
        assert_eq!(signed.read(0, 1999., || sign(0, 0.)), 7);
        assert_eq!(reads.get(), 3);
        // A moment before the one it was read at (a block's own, as laid out): read again.
        assert_eq!(signed.read(1, 1500., || sign(8, 1999.)), 8);
        assert_eq!(reads.get(), 4);
        // Changed in place (an answer's piece took new text): that block alone.
        signed.forget(0);
        assert_eq!(signed.read(0, 1600., || sign(70, f64::INFINITY)), 70);
        assert_eq!(signed.read(1, 1600., || sign(0, 0.)), 8);
        assert_eq!(reads.get(), 5);
        // Each part of the key moved, or the list made longer: every block read again.
        let moved = [
            key(2),
            SignKey { rows: 2, ..key(1) },
            SignKey { blocks: 2, ..key(1) },
            SignKey { laid_for: (2801, 0), ..key(1) },
            SignKey { copies: (1, 42), ..key(1) },
        ];
        for k in moved {
            signed.frame(key(1), 3);
            signed.read(0, 1600., || sign(70, f64::INFINITY));
            let before = reads.get();
            signed.frame(k, 3);
            signed.read(0, 1600., || sign(70, f64::INFINITY));
            assert_eq!(reads.get(), before + 1, "{k:?}");
        }
        signed.frame(key(1), 4);
        signed.read(0, 1600., || sign(70, f64::INFINITY));
        signed.frame(key(1), 4);
        signed.read(0, 1600., || sign(70, f64::INFINITY));
        let before = reads.get();
        signed.frame(key(1), 5);
        signed.read(0, 1600., || sign(70, f64::INFINITY));
        assert_eq!(reads.get(), before + 1, "a block more");
    }

    /// A row whose live marks, shimmer or spinner only move as they are painted (`paint_beat`)
    /// wakes the window at their beat and is never laid out again for it: 100 beats, 100 wakes,
    /// no layout; the same marks asking as they did before (`relay_at` at their beat) laid their
    /// row out at each one.
    #[test]
    fn a_painted_beat_wakes_the_window_and_lays_nothing_out_again() {
        use worklog::out::{AMBIENT_MS, MARK_MS};
        let laid_for = (2800, 0);
        let spec = || Spec { key: "log:w".into(), row: 0, row_id: "w".into(), kind: Kind::Log { row: "w".into(), piece: None }, gap: 0., estimate: 0. };
        let painted = Block { spec: spec(), drawn: Some(Arc::new(Drawn { signature: 7, laid_for, endless: true, paint_beat: Some(MARK_MS), ..Default::default() })) };
        let drawn = painted.drawn.as_deref().unwrap();
        let (mut now, mut wakes, mut layouts) = (1_000., 0, 0);
        for _ in 0..100 {
            let (moving, at) = beat_of([drawn].into_iter(), now, false, false);
            assert!(!moving);
            assert_eq!(at, Some(now + MARK_MS), "woken at its own beat");
            now = at.unwrap();
            wakes += 1;
            layouts += usize::from(needs_layout(&painted, now, &HashSet::new(), laid_for, || 7));
        }
        assert_eq!((wakes, layouts), (100, 0));
        let (mut now, mut relaid) = (1_000., 0);
        for _ in 0..100 {
            let before = Drawn { signature: 7, laid_for, endless: true, relay_at: Some(now + MARK_MS), ..Default::default() };
            now = beat_of([&before].into_iter(), now, false, false).1.unwrap();
            let block = Block { spec: spec(), drawn: Some(Arc::new(before)) };
            relaid += usize::from(needs_layout(&block, now, &HashSet::new(), laid_for, || 7));
        }
        assert_eq!(relaid, 100, "as it was: a layout at each beat");
        // A picture asks for nothing; a row also laid out on a clock (an elapsed time) is woken at
        // the sooner of the two, and laid out only at its own.
        assert_eq!(beat_of([drawn].into_iter(), now, true, false), (false, None));
        let both = Drawn { signature: 7, laid_for, endless: true, relay_at: Some(now + 600.), paint_beat: Some(AMBIENT_MS), ..Default::default() };
        assert_eq!(beat_of([&both].into_iter(), now, false, false).1, Some(now + AMBIENT_MS));
        let block = Block { spec: spec(), drawn: Some(Arc::new(both)) };
        assert!(!needs_layout(&block, now + AMBIENT_MS, &HashSet::new(), laid_for, || 7));
        assert!(needs_layout(&block, now + 600., &HashSet::new(), laid_for, || 7));
    }

    /// What says a block is laid out again besides its signature is asked first, gate or not:
    /// a dirty block (a press, a disclosure) is laid out again without its signature read.
    #[test]
    fn a_dirty_block_is_laid_out_again_without_its_signature_read() {
        let laid_for = (2800, 0);
        let spec = Spec { key: "user:u1".into(), row: 0, row_id: "u1".into(), kind: Kind::User { item: "u1".into() }, gap: 0., estimate: 0. };
        let block = Block { spec, drawn: Some(Arc::new(Drawn { signature: 7, laid_for, ..Default::default() })) };
        let dirty = HashSet::from(["user:u1".to_string()]);
        assert!(needs_layout(&block, 0., &dirty, laid_for, || unreachable!("not asked")));
        assert!(!needs_layout(&block, 0., &HashSet::new(), laid_for, || 7));
        assert!(needs_layout(&block, 0., &HashSet::new(), laid_for, || 8));
        assert!(needs_layout(&block, 0., &HashSet::new(), (2801, 0), || unreachable!("not asked")));
    }

    /// The key moves with the window's records, its rows, its blocks and the copies showing, and
    /// with nothing else: a frame of a chat at rest finds it where it was.
    #[test]
    fn the_key_moves_with_the_window_its_rows_its_blocks_and_its_copies() {
        let mut feed = Feed::new("c", "reader");
        feed.select();
        feed.frame(0., None);
        let mut list: List<Block> = List::default();
        let mut copied: HashMap<String, f64> = HashMap::new();
        let laid_for = (2800, 0);
        let at = |feed: &Feed, list: &List<Block>, copied: &HashMap<String, f64>, now| SignKey::of(feed, list, laid_for, copied, now);
        let k = at(&feed, &list, &copied, 1000.);
        feed.frame(1016., None);
        assert_eq!(at(&feed, &list, &copied, 1016.), k, "a frame with nothing pushed");
        feed.push(cadrega_core_client::Push::from_value(json!({"type":"events","events":[
            {"type":"item.start","seq":1,"item":{"id":"u1","conversationId":"c","runId":"r","kind":"user","status":"completed","text":"ciao","seq":1,"order":1}}]})));
        let watch = feed.take_requests().into_iter().find(|r| matches!(r.command, cadrega_transcript::timeline::Command::Watch { .. })).unwrap();
        feed.timeline.answer(watch.id, Ok(Value::Null), 1000.);
        let page = feed.take_requests().into_iter().find(|r| matches!(r.command, cadrega_transcript::timeline::Command::Page { .. })).unwrap();
        feed.timeline.answer(page.id, Ok(json!({"items":[],"state":{"outcome":0,"seen":0}})), 1000.);
        let k1 = at(&feed, &list, &copied, 1032.);
        assert_ne!(k1.timeline, k.timeline, "the window read");
        feed.frame(1032., None);
        let k2 = at(&feed, &list, &copied, 1032.);
        assert!(k2.rows != k1.rows && k2.timeline == k1.timeline, "the rows made again");
        list.replace(Vec::new(), 0.);
        let k3 = at(&feed, &list, &copied, 1032.);
        assert!(k3.blocks != k2.blocks && k3.rows == k2.rows, "the blocks made again");
        copied.insert("u1".into(), 2000.);
        let k4 = at(&feed, &list, &copied, 1032.);
        assert_ne!(k4, k3, "a copy shows");
        assert_eq!(at(&feed, &list, &copied, 1999.), k4, "and still does");
        assert_eq!(at(&feed, &list, &copied, 2000.), k3, "its check gone: as before it");
    }
}

#[cfg(test)]
mod idle_tests;

#[cfg(test)]
mod island_tests;

#[cfg(test)]
mod still_tests {
    use super::*;
    use cadrega_core_client::capability::read_capability;

    // GPT-6.2 Astra's fourth reading (review-tests/fourth-native.py), F5: the same still, local
    // and on a window on another Computer. Ported from her script, which compiled the reading of
    // `canvas.access` and `still_of` out of this file: they are these two functions now, and the
    // widget carries its page's sha256 as every widget does (contracts' VisualRef).
    fn picture(answer: Value, visual: Value) -> Option<String> {
        let key = asset_key_of(&answer)?;
        still_path(&visual, false, &key, |element, route, params| Some(read_capability(&"f00d".repeat(16), element, route, params, &[])))
    }

    #[test]
    fn local_control() {
        let path = picture(json!({"key": "local-fixture"}), json!({"kind": "widget", "sha256": "ab".repeat(32), "posters": {"dark": "poster.jpg"}}));
        assert_eq!(path.as_deref(), Some("/widgets/posters/poster.jpg?key=local-fixture"));
    }

    #[test]
    fn remote_native_timeline_can_draw_the_same_still() {
        let widget = picture(json!({"key": null, "atClient": true}), json!({"kind": "widget", "sha256": "ab".repeat(32), "posters": {"dark": "abababababababababab-k.400x300.dark.jpg"}}));
        let expected = read_capability(&"f00d".repeat(16), &ReadElement::Widget { sha256: &"ab".repeat(32) }, "widgets.poster", &[("name", "abababababababababab-k.400x300.dark.jpg")], &[]);
        assert_eq!(widget, Some(format!("/widgets/posters/abababababababababab-k.400x300.dark.jpg?key={expected}")), "the native timeline produced no path for the remote poster");
        let canvas = "0f8e2a3c-1b2d-4e5f-8a9b-0c1d2e3f4a5b";
        let board = picture(json!({"key": null, "atClient": true}), json!({"kind": "board", "artifactId": canvas, "board": "one.html", "sha256": "cd".repeat(32), "posters": {"dark": "s.jpg"}})).unwrap();
        assert!(board.starts_with(&format!("/canvas/{canvas}/posters/s.jpg?key=r2.")), "{board}");
        // Never the core's key, never the window's token.
        assert!(!board.contains("f00d"));
    }

    #[test]
    fn painted_stills_resolves_only_blocks_in_the_painted_range() {
        let mut cx = gpui::TestAppContext::single();
        let timeline = cx.new(NativeTimeline::new);
        let image = Arc::new(gpui::RenderImage::new(smallvec::smallvec![image::Frame::new(image::RgbaImage::new(2, 2))]));
        timeline.update(&mut cx, |t, _| {
            t.asset_key = Some("k".into());
            let mut feed = Feed::new("c", "reader");
            let mut view = ChatView::new("c");
            // 6 visual blocks, each 100 px tall (y = 0, 100, 200, 300, 400, 500).
            let mut items = Vec::new();
            for n in 0..6 {
                let id = format!("vis-{n}");
                let poster = format!("p{n}.jpg");
                let record = serde_json::from_value(json!({
                    "id": id,
                    "conversationId": "c",
                    "runId": format!("run-{n}"),
                    "kind": "tool",
                    "status": "completed",
                    "text": "",
                    "seq": n as u64 + 1,
                    "order": n as u64 + 1,
                    "visual": { "kind": "widget", "sha256": "ab".repeat(32), "posters": { "dark": poster } },
                })).unwrap();
                feed.timeline.items.insert(id.clone(), record);
                let path = format!("/widgets/posters/p{n}.jpg?key=k");
                t.stills.insert(path, Some(image.clone()));
                let spec = Spec { key: format!("visual:{id}"), row: n, row_id: id.clone(), kind: Kind::Visual { item: id }, gap: 0., estimate: 100. };
                items.push(Item::new(spec.key.clone(), 0., 100., Block { spec, drawn: None }));
            }
            view.list.replace(items, 0.);
            view.list.viewport = 180.;
            // Viewport shows y in [210, 390) -> blocks 2 ([200, 300]) and 3 ([300, 400]).
            view.list.scroll = 210.;
            // Block 2 is live & shown; block 3 is live & still opening (not shown yet).
            t.islands.slots.push(crate::timeline::islands::Slot { id: "island:vis-2".into(), conversation: "c".into(), item: "vis-2".into(), frame: Rect::default(), clip: Rect::default(), generation: 0, shown: true });
            t.islands.slots.push(crate::timeline::islands::Slot { id: "island:vis-3".into(), conversation: "c".into(), item: "vis-3".into(), frame: Rect::default(), clip: Rect::default(), generation: 0, shown: false });
            t.feed = Some(feed);

            // Screen pass with no underlap: only block 3 (block 2 is live & shown; 0, 1, 4, 5 are offscreen).
            let screen = t.painted_stills(&view, 180., 0., 0., TimelinePaint::Screen);
            assert_eq!(screen.keys().cloned().collect::<HashSet<_>>(), HashSet::from(["vis-3".into()]));

            // Screen pass with header/footer underlap reaching blocks 1 and 4 ([160, 440)): 1, 3, 4 included; 0 and 5 still offscreen.
            let under = t.painted_stills(&view, 180., 50., 50., TimelinePaint::Screen);
            assert_eq!(under.keys().cloned().collect::<HashSet<_>>(), HashSet::from(["vis-1".into(), "vis-3".into(), "vis-4".into()]));

            // Picture pass (no live islands, no underlap): both visible blocks 2 and 3 included, offscreen still excluded.
            let picture = t.painted_stills(&view, 180., 0., 0., TimelinePaint::Picture);
            assert_eq!(picture.keys().cloned().collect::<HashSet<_>>(), HashSet::from(["vis-2".into(), "vis-3".into()]));
        });
        cx.quit();
    }
}

#[cfg(test)]
mod marks_tests {
    use super::*;

    fn ask(feed: &mut Feed, marks: &mut Marks, revision: usize) -> Started {
        let diff = json!({ "revision": revision, "files": 1 });
        let turn = serde_json::from_value(json!({"id": "turn", "status": "completed"})).unwrap();
        feed.timeline.turns.insert("turn".into(), turn);
        feed.timeline.diffs.insert("turn".into(), Some(diff.clone()));
        let started = Started::summary(2, feed, "turn", &diff);
        assert!(marks.ask_summary(&started));
        started
    }

    #[test]
    fn ready_events_yield_between_turns_on_either_budget() {
        use futures::executor::block_on;
        let mut turn = PumpTurn::default();
        let mut yields = Vec::new();
        let sizes = std::iter::repeat_n(0, 64).chain([2, (1 << 20) - 1, 1, 2 << 20, 0]);
        for (i, size) in sizes.enumerate() {
            block_on(turn.before(size, || async { yields.push(i) }));
        }
        assert_eq!(yields, [64, 65, 67, 68]);
    }

    #[test]
    fn an_older_summary_finishing_last_cannot_replace_the_new_one() {
        let mut feed = Feed::new("A", "reader");
        feed.select();
        let mut marks = Marks::default();
        let mut chats = IndexMap::from([("A".into(), ChatView::new("A"))]);
        let old = ask(&mut feed, &mut marks, 1);
        let new = ask(&mut feed, &mut marks, 2);
        assert!(!marks.ask_summary(&Started::connection(8)), "at most two in flight");
        assert!(finish_summary(&mut marks, 2, Some(&feed), &mut chats, new, Some(json!(2))));
        assert!(!finish_summary(&mut marks, 2, Some(&feed), &mut chats, old, Some(json!(1))));
        assert_eq!(chats["A"].summaries["turn"].1, Some(json!(2)));
        assert!(marks.summaries.is_empty());
    }

    #[test]
    fn leaving_then_returning_can_request_the_same_revision_again() {
        let mut feed = Feed::new("A", "reader");
        feed.select();
        let mut marks = Marks::default();
        let mut chats = IndexMap::from([("A".into(), ChatView::new("A"))]);
        let old = ask(&mut feed, &mut marks, 1);
        feed.timeline.select("B");
        assert!(!finish_summary(&mut marks, 2, Some(&feed), &mut chats, old, Some(json!(1))));
        assert!(marks.summaries.is_empty());
        feed.timeline.select("A");
        let old = ask(&mut feed, &mut marks, 1);
        feed.timeline.select("B");
        feed.timeline.select("A");
        let new = ask(&mut feed, &mut marks, 1);
        assert!(!finish_summary(&mut marks, 2, Some(&feed), &mut chats, old, Some(json!(1))));
        assert!(marks.summaries.contains(&new));
        assert!(!new.current(3, Some(&feed)), "retired connection");
        assert!(finish_summary(&mut marks, 2, Some(&feed), &mut chats, new, Some(json!(2))));
    }

    #[test]
    fn removing_the_turn_before_its_summary_returns_releases_the_slot() {
        let mut feed = Feed::new("A", "reader");
        feed.select();
        let mut marks = Marks::default();
        let mut chats = IndexMap::from([("A".into(), ChatView::new("A"))]);
        let request = ask(&mut feed, &mut marks, 3);
        feed.timeline.turns.clear();
        assert!(!finish_summary(&mut marks, 2, Some(&feed), &mut chats, request, Some(json!(3))));
        assert!(chats["A"].summaries.is_empty());
        assert!(marks.summaries.is_empty());
    }

    #[test]
    fn a_drawn_job_press_expires_when_its_row_or_its_destination_changes() {
        use crate::protocol::RemoteOpen;
        let kind = worklog::HitKind::Agent("a".into());
        let child = Some(RemoteOpen::Child { child: "a".into() });
        let hit = ReaderHit { block: "work".into(), kind: kind.clone(), open: child.clone(), exposure: 12 };
        assert!(hit.current("work", &kind, child.clone(), 12));
        assert!(!hit.current("work", &kind, Some(RemoteOpen::Agents { execution_id: Some("a".into()) }), 12));
        assert!(!hit.current("work", &kind, Some(RemoteOpen::Child { child: "b".into() }), 12));
        assert!(!hit.current("another work block", &kind, child.clone(), 12));
        assert!(!hit.current("work", &kind, child, 14));
    }

    #[test]
    fn evicted_chats_take_their_files_with_them() {
        let mut chats = IndexMap::new();
        for i in 0..KEPT + 2 {
            let id = i.to_string();
            let mut view = ChatView::new(&id);
            view.summaries.insert("turn".into(), (None, Some(json!([format!("file-{i}")]))));
            chats.insert(id, view);
        }
        trim_chats(&mut chats, |_| false);
        assert_eq!(chats.len(), KEPT);
        assert!(!chats.contains_key("0"));
        assert!(!chats.contains_key("1"));
    }

    #[test]
    fn a_count_of_the_chats_out_of_sight_stands_until_they_move_or_a_second_goes_by() {
        let at = Instant::now();
        let seen = |ids: &[&str]| {
            let ids: Vec<String> = ids.iter().map(|id| id.to_string()).collect();
            seen_mark(ids.iter())
        };
        let counted = Trimmed { at, chats: 5, front: "a".into(), seen: seen(&["a", "b"]) };
        assert!(counted.stands(5, "a", seen(&["a", "b"]), at));
        // In sight in another order (a map's): the same chats.
        assert!(counted.stands(5, "a", seen(&["b", "a"]), at + Duration::from_millis(999)));
        // A chat kept or let go, another in front, one more or one fewer in sight, another one
        // in sight, a second gone by: counted again.
        assert!(!counted.stands(6, "a", seen(&["a", "b"]), at));
        assert!(!counted.stands(4, "a", seen(&["a", "b"]), at));
        assert!(!counted.stands(5, "b", seen(&["a", "b"]), at));
        assert!(!counted.stands(5, "a", seen(&["a"]), at));
        assert!(!counted.stands(5, "a", seen(&["a", "b", "c"]), at));
        assert!(!counted.stands(5, "a", seen(&["a", "c"]), at));
        assert!(!counted.stands(5, "a", seen(&["a", "b"]), at + TRIM_EVERY));
        assert_eq!(seen(&[]), 0);
    }

    #[test]
    fn the_chats_out_of_sight_are_counted_when_they_may_have_moved_and_the_same_ones_go() {
        let mut cx = gpui::TestAppContext::single();
        let timeline = cx.new(NativeTimeline::new);
        timeline.update(&mut cx, |t, _| {
            let add = |t: &mut NativeTimeline, id: &str| {
                t.chats.insert(id.into(), ChatView::new(id));
            };
            let in_sight = |t: &mut NativeTimeline, id: &str| {
                t.drawn_at.insert(id.into(), (Rect { x: 0., y: 0., w: 600., h: 400. }, 0.));
            };
            // More chats than are kept, the last in front and in sight: counted, and of the
            // thirteen out of sight the least recent goes, as `trim_chats` lets it.
            for i in 0..KEPT + 2 {
                add(t, &i.to_string());
            }
            let front = (KEPT + 1).to_string();
            t.front = front.clone();
            in_sight(t, &front);
            assert!(t.trim());
            assert_eq!(t.chats.len(), KEPT + 1);
            assert!(!t.chats.contains_key("0") && t.chats.contains_key("1"));
            // Nothing moved: a frame after the other counts nothing, and nothing goes.
            for _ in 0..3 {
                assert!(!t.trim());
            }
            assert_eq!(t.chats.len(), KEPT + 1);
            // A chat kept more (laid out ahead of a swipe, read for a picture): counted at once.
            add(t, "ahead");
            assert!(t.trim());
            assert_eq!(t.chats.len(), KEPT + 1);
            assert!(!t.chats.contains_key("1") && t.chats.contains_key("2") && t.chats.contains_key("ahead"));
            assert!(!t.trim());
            // A crossing draws another chat too: in sight, it is not counted, and a chat more
            // is kept beside it.
            in_sight(t, "2");
            assert!(t.trim());
            add(t, "more");
            assert!(t.trim());
            assert_eq!(t.chats.len(), KEPT + 2);
            assert!(!t.trim());
            // The crossing over, it is out of sight again: counted on that frame, and it goes
            // (the least recent of thirteen), with no chat let go or kept nor another in front.
            t.drawn_at.remove("2");
            assert!(t.trim());
            assert_eq!(t.chats.len(), KEPT + 1);
            assert!(!t.chats.contains_key("2") && t.chats.contains_key("3"));
            assert!(!t.trim());
            // Another chat in front (the frame moves it last, here only named): counted.
            t.front = "more".into();
            assert!(t.trim());
            assert!(!t.trim());
            // Blocks laid out ahead meanwhile take the chats past the bytes kept, and nothing
            // else moves: they are counted once the second has gone by, and the least recent
            // goes as it would have gone.
            let spec = Spec { key: String::new(), row: 0, row_id: String::new(), kind: Kind::End, gap: 0., estimate: 0. };
            t.chats.get_mut("3").unwrap().list.items.push(Item::new("k".repeat(BUDGET), 0., 0., Block { spec, drawn: None }));
            assert!(t.chats["3"].bytes() > BUDGET);
            assert!(!t.trim());
            assert!(t.chats.contains_key("3"));
            let counted = t.trimmed.as_mut().unwrap();
            counted.at = counted.at.checked_sub(TRIM_EVERY).expect("a clock older than a second");
            assert!(t.trim());
            assert!(!t.chats.contains_key("3") && t.chats.contains_key("4"));
            assert!(!t.trim());
        });
        cx.quit();
    }

    #[test]
    fn frame_tops_is_reused_for_chapters_and_chasing_and_cleared_when_invalidated() {
        let mut cx = gpui::TestAppContext::single();
        let timeline = cx.new(NativeTimeline::new);
        timeline.update(&mut cx, |t, _| {
            let mut feed = Feed::new("c", "reader");
            feed.select();
            let mut view = ChatView::new("c");
            let mut items = Vec::new();
            for n in 0..3 {
                let id = format!("u-{n}");
                let run = format!("run-{n}");
                let record = serde_json::from_value(json!({
                    "id": id,
                    "conversationId": "c",
                    "runId": run,
                    "kind": "user",
                    "status": "completed",
                    "text": format!("msg {n}"),
                    "seq": n as u64 + 1,
                    "order": n as u64 + 1,
                })).unwrap();
                feed.timeline.items.insert(id.clone(), record);
                let spec = Spec { key: format!("user:{id}"), row: n, row_id: id.clone(), kind: Kind::User { item: id }, gap: 0., estimate: 120. };
                items.push(Item::new(spec.key.clone(), 0., 120., Block { spec, drawn: None }));
            }
            view.list.replace(items, 0.);
            view.list.viewport = 200.;
            t.front = "c".into();
            t.feed = Some(feed);
            t.chats.insert("c".into(), view);

            // Empty chapters: returns empty without touching or needing `frame_tops`.
            assert!(t.chapter_list("c").is_empty());

            // Mark two chapters and populate `frame_tops` once, matching `loaded_tops`.
            t.extra.chapters.insert("run-0".into());
            t.extra.chapters.insert("run-2".into());
            let fresh = t.loaded_tops("c");
            assert_eq!(fresh.get("run-0").copied(), Some(0.));
            assert_eq!(fresh.get("run-2").copied(), Some(240.));

            // Populate `frame_tops` with a sentinel offset for `run-2` to prove both
            // `chapter_list` and `chase_chapter` read from `frame_tops` instead of rescanning.
            let mut cached = fresh.clone();
            cached.insert("run-2".into(), 260.);
            t.frame_tops = Some(("c".into(), cached));
            assert_eq!(t.chapter_list("c"), vec![("run-0".into(), Some(0.)), ("run-2".into(), Some(260.))]);

            t.chats.get_mut("c").unwrap().jump_to = Some(("run-2".into(), epoch_ms(), false));
            t.chase_chapter("c");
            let view = t.chats.get("c").unwrap();
            assert!(view.jump_to.is_none());
            assert_eq!(view.list.scroll, (260.0_f32 - 16.).clamp(0., view.list.max()));

            // Another chat does not reuse `c`'s `frame_tops`, and `retire_connection` clears it.
            assert!(t.chapter_list("other").is_empty());
            t.retire_connection();
            assert!(t.frame_tops.is_none());
            // Without `frame_tops`, `chapter_list` falls back cleanly to `loaded_tops`.
            assert_eq!(t.chapter_list("c"), vec![("run-0".into(), Some(0.)), ("run-2".into(), Some(240.))]);
        });
        cx.quit();
    }

    #[test]
    fn hovering_two_adjacent_sources_uses_distinct_targets_and_the_full_markdown_title() {
        use crate::timeline::{layout::answer_at, markdown::parse, style::Look, text::{Face, FontSpec, Shaped, Shaper, tests::Fixed}};
        use crate::kit::{Mode, style::StyleDoc};
        struct TestShaper;
        impl Shaper for TestShaper {
            type Glyphs = Glyphs;
            fn shape(&mut self, text: &str, font: FontSpec, size: f32, tracking: f32) -> Shaped<Glyphs> {
                let s = Fixed.shape(text, font, size, tracking);
                Shaped { carets: s.carets, width: s.width, glyphs: Glyphs(Arc::new(vec![]), false) }
            }
            fn covers(&mut self, face: Face, ch: char) -> bool { Fixed.covers(face, ch) }
            fn metrics(&mut self, font: FontSpec, size: f32) -> (f32, f32) { Fixed.metrics(font, size) }
        }
        let doc = parse("[W3C](https://one.test/a \"Source: First\") [**M**DN](https://two.test/b \"Fonte: The full title\")");
        let look = Look::new(Mode::Light, StyleDoc::flat(), None);
        let (laid, _) = answer_at(&mut TestShaper, &look, &[doc], 400.);
        let spec = Spec { key: "p".into(), row: 0, row_id: "r".into(), kind: Kind::Stand { estimate: 100. }, gap: 0., estimate: 100. };
        let row = Block { spec, drawn: Some(Arc::new(Drawn { laid: Arc::new(laid), ..Default::default() })) };
        let mut cx = gpui::TestAppContext::single();
        let timeline = cx.new(NativeTimeline::new);
        timeline.update(&mut cx, |t, cx| {
            t.front = "chat".into();
            let mut view = ChatView::new("chat");
            view.list.viewport = 400.;
            view.list.replace(vec![Item::new("p", 0., 100., row)], 0.);
            let y = view.list.items[0].y - view.list.shown() + 10.;
            t.chats.insert("chat".into(), view);
            t.drawn_at.insert("chat".into(), (Rect { x: 0., y: 0., w: 400., h: 400. }, 0.));
            for (x, id, label, href) in [(12., 0, "First", "https://one.test/a"), (75., 1, "The full title", "https://two.test/b")] {
                t.mouse = point(px(x), px(y));
                t.mouse_move_hover(t.mouse, cx);
                let view = &t.chats["chat"];
                assert_eq!(view.hot_link, Some((0, 0, id)));
                assert_eq!(view.card_tip.as_ref().unwrap().1.text.as_ref(), label);
                assert_eq!(NativeTimeline::link_at(view, x, y + view.list.shown()).as_deref(), Some(href));
            }
            assert!(t.hover_frame(false, cx));
            assert!(t.chats["chat"].card_tip.is_none());
            assert!(t.chats["chat"].hot_link.is_none());
        });
        cx.quit();
    }

    #[test]
    fn orchestra_v7_card_hover_and_tip_clear_when_timeline_scrolls_under_still_pointer() {
        let mut cx = gpui::TestAppContext::single();
        let tips: std::rc::Rc<std::cell::RefCell<Vec<(String, bool)>>> = Default::default();
        let timeline = cx.new(NativeTimeline::new);
        let seen = tips.clone();
        cx.update(|cx| {
            cx.subscribe(&timeline, move |_, event: &Event, _| {
                if let Event::CardTip { item, hovered, .. } = event {
                    seen.borrow_mut().push((item.clone(), *hovered));
                }
            })
            .detach();
        });

        let head_hit = worklog::out::Hit {
            rect: Rect { x: 16., y: 0., w: 280., h: 36. },
            kind: worklog::HitKind::CardHead {
                item: "card-1".into(),
                peers: vec!["peer-1".into()],
                open: false,
                label: "Peer 1".into(),
                help: "Apri la chat".into(),
                tip: Some("Sta lavorando".into()),
            },
            hand: true,
            clip: None,
            focus: None,
        };
        let mut out = worklog::Out::default();
        out.width = 400.;
        out.height = 100.;
        out.hits.push(head_hit);
        let spec = |row: usize, key: &str| Spec {
            key: key.into(),
            row,
            row_id: key.into(),
            kind: Kind::Log { row: key.into(), piece: None },
            gap: 0.,
            estimate: 100.,
        };
        let card_block = Block { spec: spec(0, "card:1"), drawn: Some(std::sync::Arc::new(Drawn { out: Some(std::sync::Arc::new(out)), ..Default::default() })) };
        let plain_block = Block { spec: spec(1, "plain:2"), drawn: Some(std::sync::Arc::new(Drawn::default())) };

        let mut pointer = point(px(100.), px(20.));
        timeline.update(&mut cx, |t, cx| {
            t.front = "chat-1".into();
            let mut view = ChatView::new("chat-1");
            view.list.viewport = 400.;
            view.list.replace(
                vec![
                    Item::new("card:1", 0., 100., card_block),
                    Item::new("plain:2", 0., 400., plain_block),
                ],
                0.,
            );
            view.list.pinned = false;
            view.list.scroll = 0.;
            pointer = point(px(100.), px(view.list.items[0].y + 10.));
            t.chats.insert("chat-1".into(), view);
            t.drawn_at.insert("chat-1".into(), (Rect { x: 0., y: 0., w: 600., h: 400. }, 0.));
            t.mouse = pointer;

            // 1. Pointer moves onto the v7 card header: hit, row hover, and CardTip activate.
            t.mouse_move_hover(pointer, cx);
            assert_eq!(t.chats["chat-1"].hit, Some((0, Some(0))));
            assert_eq!(t.chats["chat-1"].hover, Some(0));
            assert!(t.chats["chat-1"].card_tip.is_some());
        });
        assert_eq!(&*tips.borrow(), &[("card-1".into(), true)]);

        // 2. Timeline scrolls 10 px under the stationary pointer: pointer is still on the header,
        //    so header hover stays, while the scrolled CardTip dismisses rather than floating stale.
        timeline.update(&mut cx, |t, cx| {
            t.chats.get_mut("chat-1").unwrap().list.scroll = 10.;
            assert!(t.hover_frame(true, cx));
            assert_eq!(t.chats["chat-1"].hit, Some((0, Some(0))));
            assert!(t.chats["chat-1"].card_tip.is_none());
        });
        assert_eq!(&*tips.borrow(), &[("card-1".into(), true), ("card-1".into(), false)]);

        // 3. Re-hover at the scrolled position, then scroll 120 px so the card header leaves the pointer.
        timeline.update(&mut cx, |t, cx| {
            t.mouse_move_hover(pointer, cx);
            assert!(t.chats["chat-1"].card_tip.is_some());
            t.chats.get_mut("chat-1").unwrap().list.scroll = 120.;
            assert!(t.hover_frame(true, cx));
            assert_eq!(t.chats["chat-1"].hit, None, "card header hover must clear once scrolled away");
            assert_eq!(t.chats["chat-1"].hover, Some(1), "row hover updates to the block now under the pointer");
            assert!(t.chats["chat-1"].card_tip.is_none(), "card tip dismissed on scroll");
        });
        assert_eq!(
            &*tips.borrow(),
            &[("card-1".into(), true), ("card-1".into(), false), ("card-1".into(), true), ("card-1".into(), false)]
        );

        // 4. Window losing focus clears any active hover/tip too.
        timeline.update(&mut cx, |t, cx| {
            t.chats.get_mut("chat-1").unwrap().list.scroll = 0.;
            t.mouse_move_hover(pointer, cx);
            assert_eq!(t.chats["chat-1"].hit, Some((0, Some(0))));
            assert!(t.hover_frame(false, cx));
            assert_eq!(t.chats["chat-1"].hit, None);
            assert_eq!(t.chats["chat-1"].hover, None);
            assert!(t.chats["chat-1"].card_tip.is_none());
        });
        cx.quit();
    }
}

#[cfg(test)]
impl NativeTimeline {
    /// The chat whose page a read ahead asked and is waiting for (`warm_next`).
    pub(crate) fn reading_ahead(&self) -> Option<&str> {
        self.warming.as_ref().map(|(id, _)| id.as_str())
    }

    /// The chat whose stream a Watch asked for, if one was ever sent.
    pub(crate) fn watching(&self) -> Option<&str> {
        self.watch.as_ref().map(|(_, chat, _)| chat.as_str())
    }
}
