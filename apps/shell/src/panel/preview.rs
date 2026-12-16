//! The card under a hovered tab (TabPreview.tsx), as the app shows it: 300 ms after the pointer
//! settles on a tab it comes whole at once, under the tab and 1 in from its left (kept 8 inside
//! the panel); moving to another tab it slides along the strip with a critically damped spring
//! (ω 60 rad/s) while the old content fades into the new; over a tab without a card it slides
//! there and fades, and leaving the strip fades it where it is (120 ms).
//!
//! The card is drawn here, natively (tabPreviews.tsx, workspace-panel.css `.tab-preview`): a
//! title, a line under it and a body in the thumbnail's place, on the card's own ground and
//! hairline over the glass. It stands over the panel's pages, which are layers composed over
//! everything GPUI draws in the window, so it is a window of its own (popover.rs): one that
//! never takes the pointer or the keyboard, the strip keeps both. No page draws it: nothing of
//! it is opened in the helper.
//!
//! What a card shows of a tab is its still when there is one, as the app's: a browser page
//! pictured as the card shows it, a tool drawn in a page (a canvas, a file, a side chat)
//! pictured as the pointer reaches the strip while it is in front. The helper pictures the
//! tab's page; the shell cuts it to the thumbnail's shape and keeps it small. Where the tab's
//! content is state that moves while nobody looks (Revisione, Subagenti, Terminale) the body is
//! a summary read from the core as the card is asked for, never an old picture.
use super::{file_icon, is_new_tab, tab_title};
use crate::kit::elements::surface;
use crate::kit::fonts::Tracking;
use crate::kit::panel_theme::windowed;
use crate::kit::text::{Type, Typeset};
use crate::kit::{Theme, icon};
use crate::model::CHAT_TAB;
use crate::motion::Rect;
use crate::popover::{self, Place as PopoverPlace};
use crate::protocol::ToHelper;
use crate::shell::{Shell, browser_page, tab_surface};
use crate::sidebar::style::kind;
use cadrega_core_client::{Conversation, NEW_CHAT, ReviewScope, RunState, TabKind, WorkspaceTab};
use cadrega_sidebar::basename;
use gpui::{
    AnyElement, AnyWindowHandle, AppContext as _, Context, Div, Entity, ImageSource, IntoElement, ObjectFit, ParentElement, Render, RenderImage, Styled, StyledImage as _,
    Task, Window, div, img, prelude::FluentBuilder, px,
};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// The card (`.tab-preview`).
pub const W: f32 = 367.;
pub const H: f32 = 275.;
/// The thumbnail's box in it (`.tab-preview-thumb`): 11 in from the sides, from 74 down.
const THUMB: Rect = Rect { x: 11., y: 74., w: 345., h: 181. };
const DELAY: Duration = Duration::from_millis(300);
const FADE: Duration = Duration::from_millis(120);
const OMEGA: f32 = 60.;
/// A tab pictured this recently is not pictured again (tabStills.ts `FRESH`).
const FRESH: Duration = Duration::from_millis(1000);
/// A picture asked of the helper and not answered in this long is asked again.
const CAPTURE_PATIENCE: Duration = Duration::from_secs(5);
/// What is beneath the card is blurred this far (`backdrop-filter: blur(24px)`).
const BLUR: f32 = 24.;
/// A browser tab that has gone nowhere (workspaceState.ts `NEW_TAB_TITLE`).
fn new_tab_title() -> &'static str { cadrega_i18n::t("shell.panel.newTab") }

/// The tab under the pointer as the strip last drew it: its id (or the full view's chat) and
/// its box in the window.
#[derive(Clone, Debug, PartialEq)]
pub struct Hovered {
    pub key: String,
    pub rect: Rect,
}

#[derive(Default)]
pub struct Preview {
    /// What the strip says: the tab under the pointer, the strip's room (the panel's frame).
    pub hovered: Option<Hovered>,
    pub room: Option<Rect>,
    /// The hover last acted on.
    heard: Option<Hovered>,
    /// The card shown, and since when it fades out.
    shown: Option<Hovered>,
    fading: Option<Instant>,
    waiting: Option<Task<()>>,
    /// The card's left edge: a spring from `from` to `to` set off at `t0` with speed `v0`.
    x: Spring,
    y: f32,
    /// Stills by tab id: when they were pictured, and the picture cut to the thumbnail.
    pub(crate) stills: HashMap<String, (Instant, Picture)>,
    /// Pictures asked of the helper, by path.
    asked: HashSet<String>,
    /// The tabs being pictured, since when: one picture at a time for each tab, however many
    /// times its card is asked for meanwhile; one the helper never answers is asked again after
    /// `CAPTURE_PATIENCE`.
    capturing: HashMap<String, Instant>,
    /// The card's window while it shows, where it stands and how much of it shows.
    open: Option<Open>,
    /// What the frame last decided of it (`place_preview`): the card, where and how much of it,
    /// or none. Its window is made, moved and closed once that frame is over (`preview_sync`).
    want: Option<Want>,
    syncing: bool,
    /// What the core said for the card asked for last (`preview_read`).
    facts: Facts,
    reading: Option<Task<()>>,
    /// Stills replaced or let go, until the next frame gives their tiles back to the windows.
    gone: Vec<Arc<RenderImage>>,
}

struct Open {
    handle: AnyWindowHandle,
    view: Entity<CardView>,
    at: (f32, f32),
    opacity: f32,
}

#[derive(Clone, PartialEq)]
struct Want {
    card: Card,
    at: (f32, f32),
    opacity: f32,
}

#[derive(Default, Clone, Copy)]
struct Spring {
    from: f32,
    to: f32,
    t0: Option<Instant>,
    v0: f32,
}

impl Preview {
    /// The strip says what the card has not heard yet.
    pub fn unheard(&self) -> bool {
        self.hovered != self.heard
    }

    /// Where an open card's left edge is, how much of it shows, and whether it still moves.
    fn placement(&self, now: Instant) -> (f32, f32, bool) {
        let (x, sliding) = self.x.at(now);
        let opacity = self.fading.map_or(1., |t| 1. - ease_out(now.duration_since(t).as_secs_f32() / FADE.as_secs_f32()));
        (x, opacity, sliding || self.fading.is_some())
    }

    /// The helper is gone with the pictures asked of it: a tab left as asked would never be
    /// pictured again (`picture_tab` asks once per path).
    pub(crate) fn forget_asked(&mut self) {
        self.asked.clear();
        self.capturing.clear();
    }

    /// Whether a picture of `tab` may be asked for now: none is on its way for it (or the one
    /// on its way is long overdue). Marks it on its way when it may.
    fn may_capture(&mut self, tab: &str, now: Instant) -> bool {
        if self.capturing.get(tab).is_some_and(|since| now.duration_since(*since) < CAPTURE_PATIENCE) {
            return false;
        }
        self.capturing.insert(tab.to_string(), now);
        true
    }

    /// The card goes at once, wherever it was in coming or going, and the hover it was for is
    /// taken as heard: it comes again only when the pointer moves to another tab. Its window
    /// goes with it (`Shell::close_preview`).
    fn dismiss(&mut self) {
        self.waiting = None;
        self.shown = None;
        self.fading = None;
        self.want = None;
        self.heard = self.hovered.clone();
    }

    /// Only the stills of tabs that still are; the others' tiles go back at the next frame.
    pub(crate) fn retain_stills(&mut self, still: impl Fn(&str) -> bool) {
        let gone = &mut self.gone;
        self.stills.retain(|id, (_, picture)| {
            let kept = still(id);
            if !kept {
                gone.push(picture.0.clone());
            }
            kept
        });
    }

    /// The card is in sight (its window open), for the checks.
    #[cfg(test)]
    pub(crate) fn window(&self) -> Option<AnyWindowHandle> {
        self.open.as_ref().map(|o| o.handle)
    }
}

impl Spring {
    /// Where it is at `t`, and whether it still moves.
    fn at(&self, t: Instant) -> (f32, bool) {
        let Some(t0) = self.t0 else { return (self.to, false) };
        let dt = t.duration_since(t0).as_secs_f32();
        let a = self.from - self.to;
        let value = self.to + (a + (self.v0 + OMEGA * a) * dt) * (-OMEGA * dt).exp();
        (value, (value - self.to).abs() > 0.3 || dt < 0.04)
    }
    /// Its speed at `t`: the derivative of `at`, `(a + k·dt)·e^(−ω·dt)`, which is
    /// `(v0 − ω·k·dt)·e^(−ω·dt)` (the `−ω·a` of the product rule cancels the `ω·a` in `k`).
    fn speed(&self, t: Instant) -> f32 {
        let Some(t0) = self.t0 else { return 0. };
        let dt = t.duration_since(t0).as_secs_f32();
        let a = self.from - self.to;
        let k = self.v0 + OMEGA * a;
        (self.v0 - OMEGA * k * dt) * (-OMEGA * dt).exp()
    }
    /// To `to` with its motion, unless it already goes there (within half a point): a tab's box
    /// that moves by a fraction each frame does not start the spring over each frame.
    fn retarget(&mut self, to: f32, t: Instant) {
        if (self.to - to).abs() > 0.5 {
            self.go(to, true, t);
        }
    }
    /// To `to`, from where it is now and at its speed; at once without `animate`.
    fn go(&mut self, to: f32, animate: bool, t: Instant) {
        if animate {
            let (at, _) = self.at(t);
            *self = Spring { from: at, to, t0: Some(t), v0: self.speed(t) };
        } else {
            *self = Spring { from: to, to, t0: None, v0: 0. };
        }
    }
}

/// Whether a tab has a hover card, following tabPreviews.tsx `hasPreview`.
pub fn has_card(tab: &WorkspaceTab) -> bool {
    match tab.kind {
        TabKind::Browser | TabKind::Launcher | TabKind::Canvas | TabKind::Chat | TabKind::Review | TabKind::Agents | TabKind::Terminal => true,
        TabKind::Files => tab.file.is_some(),
        _ => false,
    }
}

/// The tabs whose still is pictured while they are in front (`capturesStill`).
fn captures_still(tab: &WorkspaceTab) -> bool {
    matches!(tab.kind, TabKind::Canvas | TabKind::Chat) || (tab.kind == TabKind::Files && tab.file.is_some())
}

/// Where the card goes under a tab (TabPreview's `target`): 1 in from the tab's left, kept 8
/// inside the strip's room, 2 under the tab.
pub fn target(room: Rect, tab: Rect) -> (f32, f32) {
    let x = (tab.x - room.x + 1.).min(room.w - W - 8.).max(0.);
    (room.x + x, tab.y + tab.h + 2.)
}

/// A card's place kept inside its window (`bounds`, its logical size): a narrow panel whose
/// room is narrower than the card, or a short window, never puts it out over the desktop or
/// another app. A window smaller than the card keeps its top left corner.
pub fn inside(at: (f32, f32), bounds: (f32, f32)) -> (f32, f32) {
    (at.0.min(bounds.0 - W).max(0.), at.1.min(bounds.1 - H).max(0.))
}

/// Text drawn on one line (a title, a meta line, a row's name or what it says): every run of
/// line breaks and tabs is one space. One line is shaped as one (`shape_line` asserts it has no
/// break in debug builds, and in release a second line would be drawn over the next row).
pub fn one_line(text: &str) -> std::borrow::Cow<'_, str> {
    if !text.contains(['\n', '\r', '\t']) {
        return std::borrow::Cow::Borrowed(text);
    }
    let mut out = String::with_capacity(text.len());
    let mut breaking = false;
    for c in text.chars() {
        if matches!(c, '\n' | '\r' | '\t') {
            if !breaking {
                out.push(' ');
            }
            breaking = true;
        } else {
            out.push(c);
            breaking = false;
        }
    }
    std::borrow::Cow::Owned(out)
}

/// A line of code or of a terminal in a card's thumbnail: its tabs as four spaces (its
/// indentation shows), any other break a space.
pub fn code_line(text: &str) -> String {
    text.replace('\t', "    ").replace(['\n', '\r'], " ")
}

// ── What a card shows ───────────────────────────────────────────────────────────

/// A still: the tab's picture, cut to the thumbnail's shape. Two are the same when they are the
/// same picture, not when their pixels are.
#[derive(Clone)]
pub struct Picture(pub Arc<RenderImage>);

impl PartialEq for Picture {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }
}
impl std::fmt::Debug for Picture {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Picture({:?})", self.0.id)
    }
}

/// Which part of a still taller than the thumbnail stays in sight (`object-position`): a
/// page's top, a canvas's middle, the end of a conversation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Anchor {
    Top,
    Center,
    Bottom,
}

/// The part of a tab's picture its still keeps, by the kind of tab (tabPreviews.tsx).
pub fn anchor_of(kind: TabKind) -> Anchor {
    match kind {
        TabKind::Canvas => Anchor::Center,
        TabKind::Chat => Anchor::Bottom,
        _ => Anchor::Top,
    }
}

/// A changed file's row in Revisione's card (`ReviewRow`).
#[derive(Clone, Debug, PartialEq)]
pub struct FileRow {
    pub status: Status,
    pub name: String,
    pub dir: String,
    pub counts: Option<(u64, u64)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Added,
    Deleted,
    Renamed,
    Modified,
}

impl Status {
    /// `fileStatus`: how a change's kind shows.
    fn of(kind: &str) -> Status {
        match kind {
            "create" => Status::Added,
            "delete" => Status::Deleted,
            "rename" => Status::Renamed,
            _ => Status::Modified,
        }
    }
    pub fn letter(self) -> &'static str {
        match self {
            Status::Added => "A",
            Status::Deleted => "D",
            Status::Renamed => "R",
            Status::Modified => "M",
        }
    }
}

/// An execution's row in Subagenti's card.
#[derive(Clone, Debug, PartialEq)]
pub struct AgentRow {
    pub provider: String,
    pub name: String,
    pub said: String,
}

/// What stands in the thumbnail's place.
#[derive(Clone, Debug, PartialEq)]
pub enum Thumb {
    Still(Picture),
    /// What the tab knows without a still: its glyph and a word.
    Placeholder { icon: &'static str, label: String },
    /// A file's first lines, or with `end` a terminal's last (drawn from the bottom).
    Lines { lines: Vec<String>, end: bool },
    Files { rows: Vec<FileRow>, more: usize },
    Agents(Vec<AgentRow>),
}

#[derive(Clone, Debug, PartialEq)]
pub enum Body {
    /// The chat's own tab: its title and its line alone.
    None,
    /// What is being typed in the chat, in its bubble.
    Bubble(String),
    Thumb(Thumb),
}

/// One tab's card: a title, a line under it (with Revisione's added and deleted lines after
/// it) and a body.
#[derive(Clone, Debug, PartialEq)]
pub struct Card {
    /// One card per tab: sliding to another tab cross-fades two of them (`previewKey`).
    pub key: String,
    pub title: String,
    pub meta: String,
    pub counts: Option<(u64, u64)>,
    pub body: Body,
}

/// What the core said for the card asked for last: each read once as the card is asked for,
/// for the hover of a few seconds.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Facts {
    /// The tab they were read for.
    pub key: String,
    /// `canvas.list`: the artifacts' counts.
    pub canvas: Option<Value>,
    /// `executions.list` of the tab's chat.
    pub executions: Option<Value>,
    /// `environment.list` of the tab's chat, and the tail of the terminal it shows.
    pub environment: Option<Value>,
    pub tail: Option<Vec<String>>,
    /// `review.summary` of the comparison the tab shows, or why there is none.
    pub review: Option<Result<Value, String>>,
    /// A file's first lines, read from its folder.
    pub lines: Option<Vec<String>>,
}

/// Codex's counters: «34.650», «1499» (Italian grouping starts at five digits).
pub fn count(n: u64) -> String {
    let digits = n.to_string();
    if digits.len() < 5 {
        return digits;
    }
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            out.push('.');
        }
        out.push(c);
    }
    out
}

fn plural(n: u64, one: &str, many: &str) -> String {
    format!("{} {}", count(n), if n == 1 { one } else { many })
}

/// The parts that are there, with « · » between them.
fn join(parts: &[Option<String>]) -> String {
    parts.iter().flatten().filter(|p| !p.is_empty()).cloned().collect::<Vec<_>>().join(" · ")
}

/// An address's host, as `new URL(url).host` reads it (its port with it); what does not read as
/// an address, whole.
pub fn host_of(url: &str) -> String {
    let Some((scheme, rest)) = url.split_once("://") else { return url.to_string() };
    if scheme.is_empty() || !scheme.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')) {
        return url.to_string();
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let host = authority.rsplit_once('@').map_or(authority, |(_, host)| host);
    host.to_lowercase()
}

/// The chat's own tab in the full view (`ChatTabPreview`): its title, and its folder or, while
/// something is being typed in it, «Bozza» and what is typed.
pub fn chat_card(title: &str, subtitle: &str, draft: &str) -> Card {
    let typed = !draft.trim().is_empty();
    Card {
        key: CHAT_TAB.into(),
        title: title.to_string(),
        meta: if typed { cadrega_i18n::t("shell.panel.draftTitle").into() } else { subtitle.to_string() },
        counts: None,
        body: if typed { Body::Bubble(draft.to_string()) } else { Body::None },
    }
}

/// What a tab's card is made from: the tab, its page as the browser's row knows it (title and
/// address), its still, the chat it belongs to, the side chat it shows, and what the core said.
pub struct Of<'a> {
    pub tab: &'a WorkspaceTab,
    pub page: Option<(&'a str, &'a str)>,
    pub still: Option<&'a Picture>,
    pub owner: Option<&'a Conversation>,
    pub side: Option<&'a Conversation>,
    pub facts: &'a Facts,
    pub now: f64,
}

/// A tab's card (tabPreviews.tsx `PreviewContent`), or none for a kind of tab that has none.
pub fn tab_card(of: Of) -> Option<Card> {
    let tab = of.tab;
    if !has_card(tab) {
        return None;
    }
    let facts = if of.facts.key == tab.id { of.facts.clone() } else { Facts::default() };
    let still = |otherwise: Thumb| Body::Thumb(of.still.cloned().map_or(otherwise, Thumb::Still));
    let placeholder = |icon: &'static str, label: &str| Thumb::Placeholder { icon, label: label.to_string() };
    let card = |title: String, meta: String, body: Body| Card { key: tab.id.clone(), title, meta, counts: None, body };
    Some(match tab.kind {
        TabKind::Browser | TabKind::Launcher => {
            let live = of.page.filter(|(_, url)| *url != "about:blank" && !url.is_empty());
            let title = match live {
                Some((title, _)) if !title.is_empty() => title.to_string(),
                Some(_) => tab_title(tab),
                None => new_tab_title().to_string(),
            };
            let host = live.map_or(String::new(), |(_, url)| host_of(url));
            // A still is the page's: a tab that has gone nowhere has none to show.
            let body = if live.is_some() { still(placeholder("globe", &title)) } else { Body::Thumb(placeholder("globe", new_tab_title())) };
            card(title, host, body)
        }
        TabKind::Canvas => {
            let id = tab.canvas.as_ref().map(|c| c.artifact_id.as_str());
            let summary = facts.canvas.as_ref().and_then(Value::as_array).and_then(|list| list.iter().find(|a| a["id"].as_str() == id && id.is_some()));
            let title = summary.and_then(|s| s["title"].as_str()).filter(|t| !t.is_empty()).map_or_else(|| tab_title(tab), str::to_string);
            let meta = match summary {
                Some(s) => {
                    let n = |key: &str| s[key].as_u64().unwrap_or(0);
                    join(&[(n("pages") > 1).then(|| plural(n("pages"), cadrega_i18n::t("shell.panel.page"), cadrega_i18n::t("shell.panel.pages"))), Some(plural(n("boards"), cadrega_i18n::t("shell.panel.board"), cadrega_i18n::t("shell.panel.boards"))), (n("notes") > 0).then(|| plural(n("notes"), cadrega_i18n::t("shell.panel.note"), "note"))])
                }
                None => "Canvas".into(),
            };
            let body = still(placeholder("palette", &title));
            card(title, meta, body)
        }
        TabKind::Files => {
            let file = tab.file.as_ref()?;
            let root = file.cwd.as_deref().or(of.owner.map(|c| c.cwd.as_str())).unwrap_or_default();
            let folder = match file.path.rfind('/') {
                Some(slash) if slash > 0 => file.path[..slash].to_string(),
                _ => basename(root).to_string(),
            };
            let lines = facts.lines.clone().filter(|l| !l.is_empty());
            let body = still(lines.map_or_else(|| placeholder(file_icon(Some(&file.path)), &tab.title), |lines| Thumb::Lines { lines, end: false }));
            card(tab_title(tab), folder, body)
        }
        TabKind::Chat => {
            let c = of.side;
            let running = c.is_some_and(|c| matches!(c.state, RunState::Running | RunState::Approval));
            let meta = join(&[c.map(|c| basename(&c.cwd).to_string()), running.then(|| cadrega_i18n::t("shell.sidebar.running").to_string())]);
            // The end of the conversation: where it stands, and the composer.
            card(c.map_or_else(|| tab_title(tab), |c| c.title.clone()), meta, still(placeholder("cxChatPlus", cadrega_i18n::t("shell.header.sideChat"))))
        }
        TabKind::Review => {
            let level = review_level(tab, of.owner);
            let summary = facts.review.as_ref().and_then(|r| r.as_ref().ok());
            let files: Vec<&Value> = summary.and_then(|s| s["files"].as_array()).map(|f| f.iter().collect()).unwrap_or_default();
            let meta = join(&[Some(level_label(level).to_string()), summary.map(|_| cadrega_i18n::t_plural("shell.panel.file", files.len() as i64, &[]))]);
            let counts = summary.filter(|_| !files.is_empty()).map(|s| (s["additions"].as_u64().unwrap_or(0), s["deletions"].as_u64().unwrap_or(0)));
            let body = if files.is_empty() {
                let label = match (&facts.review, review_scope(tab, of.owner)) {
                    (_, None) => cadrega_i18n::t("shell.panel.chooseAProject"),
                    (Some(Ok(_)), _) => cadrega_i18n::t("shell.panel.noChanges"),
                    (Some(Err(error)), _) if is_not_repository(error) => cadrega_i18n::t("shell.panel.notAGitRepository"),
                    (Some(Err(_)), _) => cadrega_i18n::t("shell.panel.comparisonUnavailable"),
                    (None, _) => cadrega_i18n::t("common.loading"),
                };
                placeholder("cxReview", label)
            } else {
                let rows = files
                    .iter()
                    .take(7)
                    .map(|f| {
                        let path = f["path"].as_str().unwrap_or_default();
                        let (dir, name) = path.rsplit_once('/').unwrap_or(("", path));
                        let counts = f["additions"].as_u64().zip(f["deletions"].as_u64());
                        FileRow { status: Status::of(f["kind"].as_str().unwrap_or_default()), name: name.to_string(), dir: dir.to_string(), counts }
                    })
                    .collect::<Vec<_>>();
                Thumb::Files { more: files.len() - rows.len(), rows }
            };
            Card { counts, ..card(tab_title(tab), meta, Body::Thumb(body)) }
        }
        TabKind::Agents => {
            let (meta, rows) = agents(tab, of.owner, facts.executions.as_ref(), of.now);
            let body = if rows.is_empty() { placeholder("automation", cadrega_i18n::t("shell.panel.noSubagents")) } else { Thumb::Agents(rows) };
            card(tab_title(tab), meta, Body::Thumb(body))
        }
        TabKind::Terminal => {
            if of.owner.is_none() {
                return Some(card(tab_title(tab), String::new(), Body::Thumb(placeholder("terminal", cadrega_i18n::t("shell.panel.noConversation")))));
            }
            let current = facts.environment.as_ref().and_then(current_terminal);
            let title = current.and_then(|c| c["title"].as_str()).map_or_else(|| tab_title(tab), str::to_string);
            let meta = match current {
                Some(c) => {
                    let ports = c["ports"].as_array().map(|p| p.iter().filter_map(Value::as_u64).map(|p| format!(":{p}")).collect::<Vec<_>>().join(" "));
                    join(&[Some(resource_status(c)), ports, c["cwd"].as_str().filter(|d| !d.is_empty()).map(|d| basename(d).to_string())])
                }
                None => cadrega_i18n::t("shell.panel.noTerminal").into(),
            };
            let body = match (current, facts.tail.clone()) {
                (Some(_), Some(lines)) => Thumb::Lines { lines, end: true },
                (Some(_), None) => Thumb::Lines { lines: Vec::new(), end: true },
                (None, _) => placeholder("terminal", if facts.environment.is_some() { cadrega_i18n::t("shell.panel.noOpenTerminals") } else { cadrega_i18n::t("common.loading") }),
            };
            card(title, meta, Body::Thumb(body))
        }
        _ => return None,
    })
}

/// The level a Revisione tab shows (reviewTabModel.ts `effectiveLevel`): the one chosen and
/// saved with the tab; before any choice, or for a chat's level without a chat, «Non
/// committate». A turn's level names its turn only when the tab pins one: which turn changed
/// files last is the timeline's to know, so without one the card compares the whole chat.
pub fn review_level(tab: &WorkspaceTab, owner: Option<&Conversation>) -> ReviewScope {
    let Some(review) = tab.review.as_ref() else { return ReviewScope::Uncommitted };
    match review.scope {
        ReviewScope::Turn if owner.is_some() && review.run_id.is_some() => ReviewScope::Turn,
        ReviewScope::Turn | ReviewScope::Chat if owner.is_some() => ReviewScope::Chat,
        ReviewScope::Turn | ReviewScope::Chat => ReviewScope::Uncommitted,
        other => other,
    }
}

/// reviewTabModel.ts `REVIEW_LEVELS`.
pub fn level_label(level: ReviewScope) -> &'static str {
    match level {
        ReviewScope::Turn => cadrega_i18n::t("shell.panel.lastTurn"),
        ReviewScope::Chat => cadrega_i18n::t("shell.panel.entireChat"),
        ReviewScope::Uncommitted => cadrega_i18n::t("shell.panel.uncommitted"),
        ReviewScope::Staged => cadrega_i18n::t("shell.panel.staged"),
        ReviewScope::Unstaged => cadrega_i18n::t("shell.panel.unstaged"),
        ReviewScope::Branch => cadrega_i18n::t("shell.panel.branch"),
    }
}

/// The comparison asked of the core for a Revisione tab (reviewStore.ts `toDiffScope`), or none
/// when it has neither a chat nor a folder to compare in.
pub fn review_scope(tab: &WorkspaceTab, owner: Option<&Conversation>) -> Option<Value> {
    let level = review_level(tab, owner);
    let review = tab.review.as_ref();
    let cwd = owner.map(|c| c.cwd.as_str()).filter(|d| !d.is_empty());
    match level {
        ReviewScope::Turn => Some(json!({ "kind": "turn", "conversationId": owner?.id, "runId": review?.run_id.as_ref()? })),
        ReviewScope::Chat => Some(json!({ "kind": "chat", "conversationId": owner?.id })),
        ReviewScope::Branch => {
            // A leading "-" would be read by Git as an option; the schema refuses it.
            let base = review.and_then(|r| r.base.as_deref()).filter(|b| !b.starts_with('-'));
            Some(match base {
                Some(base) => json!({ "kind": "branch", "cwd": cwd?, "base": base }),
                None => json!({ "kind": "branch", "cwd": cwd? }),
            })
        }
        ReviewScope::Uncommitted => Some(json!({ "kind": "uncommitted", "cwd": cwd? })),
        ReviewScope::Staged => Some(json!({ "kind": "staged", "cwd": cwd? })),
        ReviewScope::Unstaged => Some(json!({ "kind": "unstaged", "cwd": cwd? })),
    }
}

fn is_not_repository(error: &str) -> bool {
    let error = error.to_lowercase();
    error.contains("not a git repository") || error.contains("non è un repository")
}

fn is_live(e: &Value) -> bool {
    matches!(e["status"].as_str(), Some("running" | "waiting"))
}

fn is_process(e: &Value) -> bool {
    serde_json::from_value::<cadrega_transcript::Execution>(e.clone()).is_ok_and(|e| cadrega_transcript::is_background_process(&e))
}

/// Subagenti's card (`AgentsPreview`): its line of counts and its rows, the tab's own agent
/// first when it is on one, then what works, then what ended, the latest first; six at most.
pub fn agents(tab: &WorkspaceTab, owner: Option<&Conversation>, executions: Option<&Value>, now: f64) -> (String, Vec<AgentRow>) {
    let all: Vec<&Value> = match (owner, executions.and_then(Value::as_array)) {
        (Some(owner), Some(list)) => list.iter().filter(|e| e["conversationId"].as_str() == Some(owner.id.as_str())).collect(),
        _ => Vec::new(),
    };
    // A tab on one agent previews that agent, then what it started.
    let focus = tab.agents.as_ref().and_then(|a| all.iter().copied().find(|e| e["id"].as_str() == Some(a.execution_id.as_str())));
    let executions: Vec<&Value> = match focus {
        Some(focus) => all.iter().copied().filter(|e| e["parentId"].as_str().is_some() && e["parentId"] == focus["id"]).collect(),
        None => all.clone(),
    };
    let seq = |e: &Value| e["lastSeq"].as_f64().unwrap_or(0.);
    let mut active: Vec<&Value> = executions.iter().copied().filter(|e| is_live(e)).collect();
    active.sort_by(|a, b| seq(b).total_cmp(&seq(a)));
    let ended = |e: &Value| e["endedAt"].as_f64().unwrap_or_else(|| seq(e));
    let mut finished: Vec<&Value> = executions.iter().copied().filter(|e| !is_live(e)).collect();
    finished.sort_by(|a, b| ended(b).total_cmp(&ended(a)));
    let processes = finished.iter().filter(|e| is_process(e)).count();
    let status = |e: &Value| cadrega_transcript::execution_status_label(e["status"].as_str().unwrap_or_default()).unwrap_or_default().to_string();
    let meta = match focus {
        Some(focus) => join(&[Some(status(focus)), (!executions.is_empty()).then(|| plural(executions.len() as u64, cadrega_i18n::t("shell.panel.subagent"), cadrega_i18n::t("shell.panel.subagentsLower")))]),
        None if executions.is_empty() => cadrega_i18n::t("shell.panel.noSubagents").into(),
        None => join(&[
            (!active.is_empty()).then(|| cadrega_i18n::tf("shell.panel.runningCount", &[("value", &(count(active.len() as u64)).to_string())])),
            (finished.len() > processes).then(|| plural((finished.len() - processes) as u64, cadrega_i18n::t("shell.panel.subagent"), cadrega_i18n::t("shell.panel.subagentsLower"))),
            (processes > 0).then(|| plural(processes as u64, cadrega_i18n::t("shell.panel.process"), cadrega_i18n::t("shell.panel.processes"))),
        ]),
    };
    let rows = focus
        .into_iter()
        .chain(active)
        .chain(finished)
        .take(6)
        .map(|e| {
            let text = |key: &str| e[key].as_str().filter(|t| !t.is_empty());
            let said = if is_live(e) {
                match text("command").filter(|_| is_process(e)) {
                    Some(command) => cadrega_transcript::command_preview(command),
                    None => text("lastProgress").or(text("lastActivity")).unwrap_or(cadrega_i18n::t("shell.panel.processing")).to_string(),
                }
            } else if e["status"].as_str() != Some("completed") {
                status(e)
            } else {
                e["endedAt"].as_f64().map_or(String::new(), |at| cadrega_transcript::relative_time(at, now))
            };
            // What an agent last said may run over lines: its row is one.
            AgentRow { provider: text("provider").unwrap_or_default().to_string(), name: one_line(text("name").unwrap_or_default()).into_owned(), said: one_line(&said).into_owned() }
        })
        .collect();
    (meta, rows)
}

/// The terminal a Terminale tab shows (environment.ts `currentTerminal`, with none chosen
/// here): a running one, else the last.
pub fn current_terminal(environment: &Value) -> Option<&Value> {
    let sessions: Vec<&Value> = environment["resources"].as_array()?.iter().filter(|r| r["kind"].as_str() == Some("terminal")).collect();
    sessions.iter().copied().find(|r| r["status"].as_str() == Some("running")).or(sessions.last().copied())
}

/// environment.ts `resourceStatus`.
pub fn resource_status(resource: &Value) -> String {
    match resource["status"].as_str() {
        Some("running") => cadrega_i18n::t("shell.panel.runningTitle").into(),
        Some("stopping") => cadrega_i18n::t("shell.composer.stoppingTurn").into(),
        _ => match resource["exitCode"].as_i64() {
            Some(code) => cadrega_i18n::tf("shell.panel.exitedCode", &[("code", &(code).to_string())]),
            None => cadrega_i18n::t("shell.panel.exited").into(),
        },
    }
}

/// A terminal's last lines as text: what it wrote with its escape sequences taken out, a
/// carriage return starting its line again; the empty lines at the end dropped, `lines` kept.
/// The app replays the output in a terminal of its size; for a card's dozen lines the text is
/// enough.
pub fn terminal_tail(data: &str, lines: usize) -> Vec<String> {
    let mut out: Vec<String> = vec![String::new()];
    let mut chars = data.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\u{1b}' => match chars.next() {
                // CSI: parameters and intermediates up to a final byte.
                Some('[') => {
                    for c in chars.by_ref() {
                        if ('\u{40}'..='\u{7e}').contains(&c) {
                            break;
                        }
                    }
                }
                // OSC: up to BEL or ST.
                Some(']') => {
                    while let Some(c) = chars.next() {
                        if c == '\u{7}' || (c == '\u{1b}' && chars.next_if_eq(&'\\').is_some()) {
                            break;
                        }
                    }
                }
                // A charset choice takes one more; any other escape is its one character.
                Some('(' | ')') => {
                    chars.next();
                }
                _ => {}
            },
            '\n' => out.push(String::new()),
            '\r' => {
                if chars.peek() != Some(&'\n') {
                    out.last_mut().unwrap().clear();
                }
            }
            '\u{8}' => {
                out.last_mut().unwrap().pop();
            }
            c if c.is_control() && c != '\t' => {}
            c => out.last_mut().unwrap().push(c),
        }
    }
    while out.last().is_some_and(|l| l.trim().is_empty()) {
        out.pop();
    }
    let from = out.len().saturating_sub(lines);
    out.split_off(from).into_iter().map(|l| l.trim_end().to_string()).collect()
}

/// What `files.read` is asked for a file tab's card: the folder and the path inside it, as the
/// tab names them; none for a path the core's schema would refuse anyway (empty, too long).
pub fn file_request(root: &str, path: &str) -> Option<Value> {
    let ok = |s: &str| !s.is_empty() && s.len() <= 4096;
    (ok(root) && ok(path)).then(|| json!({ "cwd": root, "path": path }))
}

/// A file's first lines from what `files.read` answered (`FileContent`): none of a binary
/// file or of an answer without text.
pub fn read_lines(content: &Value) -> Option<Vec<String>> {
    if content["binary"].as_bool() == Some(true) {
        return Some(Vec::new());
    }
    let text = content["text"].as_str()?;
    // The card shows twelve lines: the file's beginning is enough.
    let mut end = text.len().min(16 * 1024);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    Some(first_lines(text[..end].as_bytes()))
}

/// A file's first lines for its card: twelve, none of a file that is not text.
pub fn first_lines(bytes: &[u8]) -> Vec<String> {
    if bytes.contains(&0) {
        return Vec::new();
    }
    String::from_utf8_lossy(bytes).split('\n').take(12).map(|l| l.trim_end_matches('\r').to_string()).collect()
}

/// A tab's picture cut to the thumbnail's shape about `anchor`, at twice its points: the still
/// its card draws. A 2880 × 1800 page becomes 690 × 362 pixels.
pub fn still(bytes: &[u8], anchor: Anchor) -> Option<Arc<RenderImage>> {
    let picture = image::ImageReader::new(std::io::Cursor::new(bytes)).with_guessed_format().ok()?.decode().ok()?;
    let (w, h) = (picture.width().max(1), picture.height().max(1));
    let shape = THUMB.w / THUMB.h;
    let (cw, ch) = if w as f32 / h as f32 > shape { (((h as f32 * shape).round() as u32).clamp(1, w), h) } else { (w, ((w as f32 / shape).round() as u32).clamp(1, h)) };
    let y0 = match anchor {
        Anchor::Top => 0,
        Anchor::Center => (h - ch) / 2,
        Anchor::Bottom => h - ch,
    };
    let cut = picture.crop_imm((w - cw) / 2, y0, cw, ch);
    let k = (THUMB.w * 2. / cw as f32).min(1.);
    let mut small = if k < 1. { cut.thumbnail_exact(((cw as f32 * k).round() as u32).max(1), ((ch as f32 * k).round() as u32).max(1)).into_rgba8() } else { cut.into_rgba8() };
    // GPUI's textures are BGRA.
    for pixel in small.chunks_exact_mut(4) {
        pixel.swap(0, 2);
    }
    Some(Arc::new(RenderImage::new(smallvec::smallvec![image::Frame::new(small)])))
}

// ── The card's window ───────────────────────────────────────────────────────────

/// The card as its window draws it: the card in front and, while the pointer has just gone to
/// another tab, the one before fading out under it (`.tab-preview-layer`).
pub struct CardView {
    locale_gen: u64,
    theme: Theme,
    card: Card,
    /// The card it showed before, and since when the two cross-fade.
    outgoing: Option<(Card, Instant)>,
}

impl CardView {
    fn new(card: Card, theme: Theme) -> Self {
        Self { locale_gen: cadrega_i18n::locale_gen(), theme, card, outgoing: None }
    }

    /// The card to show now: another tab's fades in over the one before; the same tab's (its
    /// still arrived, its rows were read) is drawn in its place. True if anything changed.
    fn show(&mut self, card: Card, theme: &Theme, now: Instant) -> bool {
        let locale_gen = cadrega_i18n::locale_gen();
        let mut changed = self.locale_gen != locale_gen;
        self.locale_gen = locale_gen;
        if self.theme != *theme {
            self.theme = theme.clone();
            changed = true;
        }
        if self.card != card {
            if self.card.key != card.key && !crate::motion::reduced_cached() {
                self.outgoing = Some((std::mem::replace(&mut self.card, card), now));
            } else {
                self.card = card;
            }
            changed = true;
        }
        changed
    }

    /// How far the cross-fade is, 0 to 1; none once it has ended.
    fn crossfade(&self, now: Instant) -> Option<f32> {
        let (_, since) = self.outgoing.as_ref()?;
        let t = now.duration_since(*since).as_secs_f32() / FADE.as_secs_f32();
        (t < 1.).then(|| ease_out(t))
    }
}

impl Render for CardView {
    fn render(&mut self, window: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let now = Instant::now();
        let fade = self.crossfade(now);
        if fade.is_none() {
            self.outgoing = None;
        } else {
            window.request_animation_frame();
        }
        let t = &self.theme;
        surface(&windowed(&t.panel.preview.card), t.corners)
            .size_full()
            .overflow_hidden()
            .when_some(self.outgoing.as_ref().zip(fade), |d, ((card, _), p)| d.child(layer(card, t, 1. - p, window)))
            .child(layer(&self.card, t, fade.unwrap_or(1.), window))
    }
}

/// One card's content over the card's ground (`.tab-preview-layer`).
fn layer(card: &Card, t: &Theme, opacity: f32, window: &Window) -> Div {
    let k = &t.panel.preview;
    let title = kind(15., 20., 500., Tracking::Body);
    let meta = kind(13., 18., 400., Tracking::Body);
    // Each on one line, whatever the tab's title or the core's answer holds.
    let (card_title, card_meta) = (one_line(&card.title), one_line(&card.meta));
    let counts_w = card.counts.map_or(0., |(a, d)| 8. + text_w(window, &format!("+{}", count(a)), meta, t) + 5. + text_w(window, &format!("−{}", count(d)), meta, t));
    div()
        .absolute()
        .inset_0()
        .opacity(opacity)
        .child(
            div()
                .absolute()
                .left(px(THUMB.x))
                .top(px(14.5))
                .w(px(THUMB.w))
                .whitespace_nowrap()
                .typeset(title, t.font)
                .text_color(k.title)
                .child(super::ellipsized(window, &card_title, THUMB.w, title, t.font)),
        )
        .child(
            div()
                .absolute()
                .left(px(THUMB.x))
                .top(px(43.5))
                .w(px(THUMB.w))
                .flex()
                .items_center()
                .whitespace_nowrap()
                .typeset(meta, t.font)
                .text_color(k.meta)
                .child(super::ellipsized(window, &card_meta, THUMB.w - counts_w, meta, t.font))
                .when_some(card.counts, |d, (added, deleted)| {
                    d.child(div().flex_none().ml(px(8.)).text_color(k.added).child(format!("+{}", count(added)))).child(div().flex_none().ml(px(5.)).text_color(k.deleted).child(format!("−{}", count(deleted))))
                }),
        )
        .when_some(body(card, t, window), |d, body| d.child(body))
}

fn text_w(window: &Window, text: &str, kind: Type, t: &Theme) -> f32 {
    crate::sidebar::style::text_width(window, text, kind, t.font)
}

/// What is typed, in its bubble (`.tab-preview-bubble`).
fn bubble(text: &str, t: &Theme) -> Div {
    let k = &t.panel.preview;
    div().absolute().py(px(10.5)).px(px(14.)).rounded(px(12.)).bg(k.bubble).text_color(k.bubble_text).typeset(kind(15., 20., 400., Tracking::Body), t.font).overflow_hidden().child(text.to_string())
}

fn body(card: &Card, t: &Theme, window: &Window) -> Option<AnyElement> {
    let k = &t.panel.preview;
    let thumb = match &card.body {
        Body::None => return None,
        Body::Bubble(text) => return Some(bubble(text, t).left(px(42.)).right(px(13.)).top(px(78.)).max_h(px(172.)).into_any_element()),
        Body::Thumb(thumb) => thumb,
    };
    let frame = div().absolute().left(px(THUMB.x)).top(px(THUMB.y)).w(px(THUMB.w)).h(px(THUMB.h)).rounded(px(4.)).bg(k.thumb).overflow_hidden();
    let row_text = kind(12.5, 17., 400., Tracking::Body);
    let list = || div().absolute().inset_0().flex().flex_col().py(px(6.)).typeset(row_text, t.font).overflow_hidden();
    let row = || div().flex().flex_none().items_center().gap(px(8.)).min_w_0().h(px(23.)).px(px(10.)).text_color(k.row).whitespace_nowrap();
    Some(
        match thumb {
            Thumb::Still(picture) => frame.child(img(ImageSource::Render(picture.0.clone())).size_full().object_fit(ObjectFit::Cover)),
            Thumb::Placeholder { icon: glyph, label } => frame.child(
                div()
                    .absolute()
                    .inset_0()
                    .flex()
                    .flex_col()
                    .items_center()
                    .justify_center()
                    .gap(px(14.))
                    .text_color(k.placeholder)
                    .typeset(kind(15., 21., 400., Tracking::Body), t.font)
                    .child(icon(glyph).size(px(22.)))
                    .child(div().max_w(px(THUMB.w - 24.)).whitespace_nowrap().child(super::ellipsized(window, &one_line(label), THUMB.w - 24., kind(15., 21., 400., Tracking::Body), t.font))),
            ),
            Thumb::Lines { lines, end } => frame.child(
                div()
                    .absolute()
                    .inset_0()
                    .flex()
                    .flex_col()
                    .when(*end, |d| d.justify_end())
                    .py(px(9.))
                    .px(px(10.))
                    .font_family("Menlo")
                    .text_size(px(10.5))
                    .line_height(px(13.5))
                    .text_color(k.code)
                    .overflow_hidden()
                    .children(lines.iter().map(|line| div().flex_none().h(px(13.5)).whitespace_nowrap().overflow_hidden().child(if line.is_empty() { " ".to_string() } else { code_line(line) }))),
            ),
            Thumb::Files { rows, more } => frame.child(
                list()
                    .children(rows.iter().map(|file| {
                        let ink = match file.status {
                            Status::Added => k.added,
                            Status::Deleted => k.deleted,
                            Status::Renamed | Status::Modified => k.modified,
                        };
                        let counts_w = file.counts.map_or(0., |(a, d)| 8. + text_w(window, &format!("+{}", count(a)), row_text, t) + 5. + text_w(window, &format!("−{}", count(d)), row_text, t));
                        // The row's 325 less the letter's column and its gap, and the counts.
                        let room = THUMB.w - 20. - 12. - 8. - counts_w;
                        let name = super::ellipsized(window, &one_line(&file.name), room, row_text, t.font);
                        let left = room - text_w(window, &name, row_text, t) - 6.;
                        row()
                            .child(div().flex_none().w(px(12.)).flex().justify_center().text_size(px(10.5)).font_weight(gpui::FontWeight(600.)).text_color(ink).child(file.status.letter()))
                            .child(
                                div()
                                    .flex()
                                    .flex_1()
                                    .gap(px(6.))
                                    .min_w_0()
                                    .overflow_hidden()
                                    .child(div().flex_none().text_color(k.name).child(name))
                                    .when(!file.dir.is_empty() && left > 12., |d| d.child(div().flex_none().text_color(k.dim).child(super::ellipsized(window, &one_line(&file.dir), left, row_text, t.font)))),
                            )
                            .when_some(file.counts, |d, (added, deleted)| {
                                d.child(div().flex().flex_none().gap(px(5.)).child(div().text_color(k.added).child(format!("+{}", count(added)))).child(div().text_color(k.deleted).child(format!("−{}", count(deleted)))))
                            })
                    }))
                    .when(*more > 0, |d| d.child(div().flex_none().pt(px(2.)).pl(px(30.)).pr(px(10.)).text_size(px(12.)).text_color(k.dim).child(cadrega_i18n::tf("shell.panel.andMore", &[("value", &(count(*more as u64)).to_string())])))),
            ),
            Thumb::Agents(rows) => frame.child(list().children(rows.iter().map(|agent| {
                // The row's 325 less the mark and the two gaps; a name takes 45 % of the row at most.
                let room = THUMB.w - 20. - 15. - 16.;
                let name = super::ellipsized(window, &one_line(&agent.name), (THUMB.w - 20.) * 0.45, row_text, t.font);
                let left = room - text_w(window, &name, row_text, t);
                row()
                    .child(div().flex_none().size(px(15.)).child(crate::sidebar::marks::mark(&agent.provider, k.row, 15.)))
                    .child(div().flex_none().text_color(k.name).child(name))
                    .child(div().flex_1().min_w_0().text_color(k.dim).child(super::ellipsized(window, &one_line(&agent.said), left.max(0.), row_text, t.font)))
            }))),
        }
        .into_any_element(),
    )
}

impl Shell {
    fn preview_tab(&self, key: &str) -> Option<WorkspaceTab> {
        self.model.as_ref()?.workspace.as_ref()?.tabs.iter().find(|t| t.id == key).cloned()
    }

    /// Whether the tab under the pointer has a card: the full view's chat, or a tab of a kind
    /// that has one.
    pub(crate) fn preview_has_card(&self, key: &str) -> bool {
        key == CHAT_TAB || self.preview_tab(key).is_some_and(|t| has_card(&t))
    }

    /// The chat a tab belongs to, if it is one of this Mac's that still is.
    fn preview_owner(&self, tab: &WorkspaceTab) -> Option<Conversation> {
        let owner = tab.owner.as_deref().filter(|o| *o != NEW_CHAT)?;
        self.model.as_ref()?.state.conversation(owner).cloned()
    }

    /// The card of `key` as the window's records and the core's answers have it now.
    pub(crate) fn preview_card(&self, key: &str) -> Option<Card> {
        let model = self.model.as_ref()?;
        if key == CHAT_TAB {
            let chat = self.current.local().and_then(|owner| model.state.conversation(owner));
            let title = chat.map_or(cadrega_i18n::t("shell.sidebar.newChat").to_string(), |c| c.title.clone());
            let subtitle = chat.map_or(String::new(), |c| basename(&c.cwd).to_string());
            return Some(chat_card(&title, &subtitle, ""));
        }
        let tab = self.preview_tab(key)?;
        let owner = self.preview_owner(&tab);
        let side = tab.chat.as_ref().and_then(|c| model.state.conversation(&c.conversation_id));
        let info = self.pages.get(&tab_surface(&tab.id));
        let address = info.map(|i| i.url.clone()).or_else(|| tab.browser.as_ref().and_then(|b| b.url.clone())).unwrap_or_default();
        let named = info.map(|i| i.title.clone()).unwrap_or_default();
        let page = browser_page(&tab).filter(|_| !is_new_tab(&tab)).map(|_| (named.as_str(), address.as_str()));
        let p = &self.panel.preview;
        tab_card(Of { tab: &tab, page, still: p.stills.get(key).map(|(_, picture)| picture), owner: owner.as_ref(), side, facts: &p.facts, now: self.now() })
    }

    /// Each frame: the card as the hover says, where it goes under its tab and how much of it
    /// shows, or none. Deciding only: the card is a window of its own, and a window is made,
    /// moved or closed once the frame that decided it is over (`preview_sync`).
    pub(crate) fn place_preview(&mut self, now: Instant, window: &mut Window, cx: &mut Context<Self>) {
        for image in std::mem::take(&mut self.panel.preview.gone) {
            cx.drop_image(image, Some(window));
        }
        if self.model.is_none() {
            self.preview_want(None, window, cx);
            return;
        }
        // No card while a layer has the window (Settings, ⌘K, a dialog, the Panoramica), while
        // the window is out of sight, or while a tab is dragged: the card is the window's, and
        // would otherwise stand over the layer or over whatever is in front of the window.
        let hovered = self.panel.preview.hovered.clone().filter(|_| self.preview_may_show());
        if hovered != self.panel.preview.heard {
            let before = self.panel.preview.heard.take();
            self.panel.preview.heard = hovered.clone();
            // The pointer reaching the strip: the tool in front is pictured while nothing covers it.
            if before.is_none() && hovered.is_some() {
                self.picture_front_tool();
            }
            let window_size = window.viewport_size();
            let bounds = (f32::from(window_size.width), f32::from(window_size.height));
            match (before, hovered) {
                // The same tab whose box moved (the strip scrolled, a tab before it grew): the
                // card follows it, and nothing is read, pictured or waited for again.
                (Some(before), Some(h)) if before.key == h.key => self.preview_moved(h, bounds, now),
                (_, hovered) => self.preview_hovered(hovered, bounds, now, window, cx),
            }
        }
        let p = &mut self.panel.preview;
        // A fade ended: the card is gone.
        if p.fading.is_some_and(|t| now.duration_since(t) >= FADE) {
            p.shown = None;
            p.fading = None;
        }
        let Some(shown) = p.shown.clone() else {
            self.preview_want(None, window, cx);
            return;
        };
        // Its tab closed under the pointer: nothing to show.
        let Some(card) = self.preview_card(&shown.key) else {
            self.panel.preview.shown = None;
            self.panel.preview.fading = None;
            self.preview_want(None, window, cx);
            return;
        };
        let (x, opacity, moving) = self.panel.preview.placement(now);
        let at = (x, self.panel.preview.y);
        self.preview_want(Some(Want { card, at, opacity }), window, cx);
        if moving {
            window.request_animation_frame();
        }
    }

    /// Whether a card may show now: no layer has the window (Settings, the overlay, the
    /// Panoramica), the window is in sight, no tab is being dragged.
    fn preview_may_show(&self) -> bool {
        !self.pano_is_open() && !self.modal() && self.in_sight() && self.panel.strip_dragging().is_none()
    }

    /// The card closed at once, with its window: a menu or a layer opening, the window losing
    /// the focus, its stage changing (chrome.rs `close_popovers`). It comes again when the
    /// pointer goes to another tab.
    pub(crate) fn close_preview(&mut self, cx: &mut Context<Self>) {
        let p = &mut self.panel.preview;
        p.dismiss();
        if let Some(open) = p.open.take() {
            popover::withdraw(open.handle, cx);
        }
    }

    /// What this frame decided of the card; its window follows once the frame is over.
    fn preview_want(&mut self, want: Option<Want>, window: &mut Window, cx: &mut Context<Self>) {
        let p = &mut self.panel.preview;
        let idle = want.is_none() && p.open.is_none();
        p.want = want;
        if idle || std::mem::replace(&mut p.syncing, true) {
            return;
        }
        cx.defer_in(window, |shell, window, cx| {
            shell.panel.preview.syncing = false;
            shell.preview_sync(window, cx);
        });
    }

    /// The card's window as the last frame decided it: opened under its tab, moved along the
    /// strip, faded, told another card or the window's new look; or off the screen at once.
    fn preview_sync(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(Want { card, at, opacity }) = self.panel.preview.want.clone() else {
            if let Some(open) = self.panel.preview.open.take() {
                // At once: the next card may come in the same moment.
                popover::withdraw(open.handle, cx);
            }
            return;
        };
        let now = Instant::now();
        let place = PopoverPlace { at, size: (W, H), interactive: false, glass: Some(BLUR) };
        let theme = self.theme.clone();
        match &mut self.panel.preview.open {
            Some(open) => {
                let handle = open.handle;
                if open.at != at {
                    open.at = at;
                    popover::place(handle, window, place, cx);
                }
                if open.opacity != opacity {
                    open.opacity = opacity;
                    popover::fade(handle, opacity, cx);
                }
                open.view.update(cx, |view, cx| {
                    if view.show(card, &theme, now) {
                        cx.notify();
                    }
                });
            }
            None => {
                let radius = theme.panel.preview.card.radius;
                let squircle = theme.corners == crate::kit::style::Corners::Squircle;
                let mut made = None;
                let handle = popover::open_shaped(window, place, radius, squircle, cx, |_, cx| {
                    let view = cx.new(|_| CardView::new(card, theme));
                    made = Some(view.clone());
                    view
                });
                // None in a Collaudo in the background: no window is shown there.
                if let Some((handle, view)) = handle.zip(made) {
                    // The window's own: behind another app's window with it, minimised and moved to
                    // another Space with it, never left over the desktop on its own.
                    popover::attach(handle, window, cx);
                    if opacity < 1. {
                        popover::fade(handle, opacity, cx);
                    }
                    self.panel.preview.open = Some(Open { handle, view, at, opacity });
                }
            }
        }
    }

    /// The tab under the pointer is where it was, its box moved: the card's place follows it,
    /// sliding if it shows, at once if it is still waiting; the card shown, its delay and what
    /// was asked for it stay as they are.
    fn preview_moved(&mut self, h: Hovered, bounds: (f32, f32), now: Instant) {
        let p = &mut self.panel.preview;
        let (tx, ty) = inside(target(p.room.unwrap_or(h.rect), h.rect), bounds);
        if p.shown.is_some() {
            p.x.retarget(tx, now);
            if p.shown.as_ref().is_some_and(|s| s.key == h.key) {
                p.shown = Some(h);
            }
        } else {
            p.x.go(tx, false, now);
        }
        p.y = ty;
    }

    /// The pointer onto a tab, onto another, or off the strip (TabPreview's layout effect).
    fn preview_hovered(&mut self, hovered: Option<Hovered>, bounds: (f32, f32), now: Instant, window: &mut Window, cx: &mut Context<Self>) {
        self.panel.preview.waiting = None;
        let Some(h) = hovered else {
            // Leaving the strip: the card fades where it stands.
            if self.panel.preview.shown.is_some() && self.panel.preview.fading.is_none() {
                self.panel.preview.fading = Some(now);
            }
            return;
        };
        let (tx, ty) = inside(target(self.panel.preview.room.unwrap_or(h.rect), h.rect), bounds);
        let has = self.preview_has_card(&h.key);
        if has {
            // A page is pictured as its card is asked for, so the card has it as it comes; what
            // only the core knows of the tab is read now too.
            self.preview_still(&h.key);
            self.preview_read(&h.key, cx);
        }
        let p = &mut self.panel.preview;
        match (p.shown.is_some(), p.fading.is_some()) {
            (true, false) => {
                p.x.retarget(tx, now);
                p.y = ty;
                if has {
                    p.shown = Some(h);
                } else {
                    p.fading = Some(now);
                }
            }
            (true, true) if has => {
                // Back on a tab with a card before the fade ended: it comes back, sliding.
                p.x.retarget(tx, now);
                p.y = ty;
                p.fading = None;
                p.shown = Some(h);
            }
            _ => {
                // Not there yet: the place follows the pointer, the card waits 300 ms.
                p.x.go(tx, false, now);
                p.y = ty;
                if has {
                    let task = cx.spawn_in(window, async move |this, cx| {
                        cx.background_executor().timer(DELAY).await;
                        let _ = this.update(cx, |shell, cx| {
                            let p = &mut shell.panel.preview;
                            // Where the tab is now: its box may have moved while the card waited.
                            if let Some(now) = p.heard.clone().filter(|now| now.key == h.key) {
                                p.fading = None;
                                p.shown = Some(now);
                                cx.notify();
                            }
                        });
                    });
                    self.panel.preview.waiting = Some(task);
                }
            }
        }
    }

    /// What only the core knows of the tab under the pointer, asked as its card is asked for:
    /// a canvas's counts, a chat's executions, its terminal and the terminal's last lines, the
    /// comparison Revisione shows; and a file's first lines, read by the core from the chat's
    /// folder (`files.read`: kept inside the folder, a regular file only, never blocking on a
    /// pipe, bounded), never opened here. Each answer is the card's only while the pointer is
    /// still on that tab.
    fn preview_read(&mut self, key: &str, cx: &mut Context<Self>) {
        let Some(tab) = self.preview_tab(key) else { return };
        let Some(client) = self.model.as_ref().map(|m| m.client.clone()) else { return };
        if self.panel.preview.facts.key != key {
            self.panel.preview.facts = Facts { key: key.to_string(), ..Facts::default() };
        }
        let owner = self.preview_owner(&tab);
        let chat = owner.as_ref().map(|c| c.id.clone());
        let key = key.to_string();
        // A window on another Computer asks nothing of that Computer's files for a card.
        let file = tab.file.as_ref().filter(|_| tab.kind == TabKind::Files && crate::core::window().is_none()).and_then(|f| {
            let root = f.cwd.clone().or(owner.as_ref().map(|c| c.cwd.clone())).filter(|r| !r.is_empty())?;
            file_request(&root, &f.path)
        });
        let scope = (tab.kind == TabKind::Review).then(|| review_scope(&tab, owner.as_ref())).flatten();
        let kind = tab.kind;
        let learned = |this: &gpui::WeakEntity<Shell>, cx: &mut gpui::AsyncApp, key: &str, set: Box<dyn FnOnce(&mut Facts)>| {
            let _ = this.update(cx, |shell, cx| {
                let facts = &mut shell.panel.preview.facts;
                if facts.key == key {
                    set(facts);
                    cx.notify();
                }
            });
        };
        self.panel.preview.reading = Some(cx.spawn(async move |this, cx| match kind {
            TabKind::Canvas => {
                if let Ok(list) = client.call("canvas.list", json!({})).await {
                    learned(&this, cx, &key, Box::new(move |f| f.canvas = Some(list)));
                }
            }
            TabKind::Agents => {
                let Some(chat) = chat else { return };
                if let Ok(list) = client.call("executions.list", json!({ "conversationId": chat })).await {
                    learned(&this, cx, &key, Box::new(move |f| f.executions = Some(list)));
                }
            }
            TabKind::Terminal => {
                let Some(chat) = chat else { return };
                let Ok(environment) = client.call("environment.list", json!({ "conversationId": chat })).await else { return };
                let current = current_terminal(&environment).and_then(|c| c["id"].as_str()).map(str::to_string);
                learned(&this, cx, &key, Box::new(move |f| f.environment = Some(environment)));
                let Some(id) = current else { return };
                let tail = client.call("terminal.read", json!({ "conversationId": chat, "id": id, "tail": 8192 })).await;
                let lines = tail.ok().and_then(|t| t["data"].as_str().map(|data| terminal_tail(data, 12))).unwrap_or_default();
                learned(&this, cx, &key, Box::new(move |f| f.tail = Some(lines)));
            }
            TabKind::Review => {
                let Some(scope) = scope else { return };
                let answer = client.call("review.summary", json!({ "scope": scope })).await.map_err(|e| e.to_string());
                learned(&this, cx, &key, Box::new(move |f| f.review = Some(answer)));
            }
            TabKind::Files => {
                // Through the core's checked reader only: what it refuses (a link out of the
                // folder, a pipe, a folder, a file gone) leaves the card its placeholder.
                let Some(request) = file else { return };
                let Ok(content) = client.call("files.read", request).await else { return };
                if let Some(lines) = read_lines(&content) {
                    learned(&this, cx, &key, Box::new(move |f| f.lines = Some(lines)));
                }
            }
            _ => {}
        }));
    }

    /// A browser tab's card pictures its page as it shows it (the app's `freeze`).
    fn preview_still(&mut self, key: &str) {
        let Some(tab) = self.preview_tab(key) else { return };
        if browser_page(&tab).is_some() && !is_new_tab(&tab) {
            self.picture_tab(&tab.id);
        }
    }

    /// The tool in front, pictured as the pointer reaches the strip (WorkspacePanel's
    /// `captureFront`).
    fn picture_front_tool(&mut self) {
        let Some(front) = self.front_tab() else { return };
        if self.preview_tab(&front).is_some_and(|t| captures_still(&t)) {
            self.picture_tab(&front);
        }
    }

    fn picture_tab(&mut self, tab: &str) {
        let surface = tab_surface(tab);
        if !self.surfaces.has(&surface) || self.panel.preview.stills.get(tab).is_some_and(|(at, _)| at.elapsed() < FRESH) {
            return;
        }
        // One picture of a tab on its way at a time.
        if self.panel.preview.capturing.get(tab).is_some_and(|since| since.elapsed() < CAPTURE_PATIENCE) {
            return;
        }
        // In this run's own content folder (installation.rs `content_folder`), a new name for each
        // picture (the helper writes it exclusively and never through a link); none without one.
        static TAKEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let Some(folder) = crate::installation::content_subfolder("previews") else { return };
        let n = TAKEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let Some(to) = crate::installation::destination(&folder.join(format!("{}-{n}.png", tab.replace(['/', ':'], "_")))) else { return };
        if self.panel.preview.may_capture(tab, Instant::now()) && self.panel.preview.asked.insert(to.path.clone()) {
            self.helper.send(&ToHelper::Capture { id: surface, path: to.path, folder: to.folder });
        }
    }

    /// A picture the helper took: a tab's still, if the card asked for it, cut and made small
    /// off the main thread.
    pub(crate) fn preview_captured(&mut self, id: &str, path: &str, ok: bool, identity: Option<String>, cx: &mut Context<Self>) {
        if !self.panel.preview.asked.remove(path) {
            return;
        }
        let (tab, path) = (id.trim_start_matches("tab:").to_string(), path.to_string());
        // Answered, well or not: the tab may be pictured again.
        self.panel.preview.capturing.remove(&tab);
        let anchor = self.preview_tab(&tab).map_or(Anchor::Top, |t| anchor_of(t.kind));
        cx.spawn(async move |this, cx| {
            let picture = cx
                .background_executor()
                .spawn(async move {
                    let picture = if ok { std::fs::read(&path).ok().and_then(|bytes| still(&bytes, anchor)) } else { None };
                    // Read: it goes, through the held folder it is in, only if it is still the file the
                    // helper published (installation.rs `remove_held_file`).
                    if let Some(identity) = identity.as_deref() {
                        crate::installation::remove_held_file(std::path::Path::new(&path), identity);
                    }
                    picture
                })
                .await;
            let Some(picture) = picture else { return };
            let _ = this.update(cx, |shell, cx| {
                let p = &mut shell.panel.preview;
                if let Some((_, old)) = p.stills.insert(tab, (Instant::now(), Picture(picture))) {
                    p.gone.push(old.0);
                }
                cx.notify();
            });
        })
        .detach();
    }
}

/// CSS's `ease-out`, near enough.
fn ease_out(t: f32) -> f32 {
    let t = t.clamp(0., 1.);
    1. - (1. - t) * (1. - t)
}

#[cfg(test)]
mod tests;
