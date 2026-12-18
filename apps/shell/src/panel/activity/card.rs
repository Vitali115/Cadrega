//! Our Riepilogo's card, drawn natively (ActivityPanel.tsx `ActivityCard`, activity-panel.css) as
//! the «Raffinata» of the review of 8 December (w8-riepilogo-spec.md §5, §5.4): 361 wide, laid
//! out as the app's menus with rows of 33 and 15 px text, on one grid (`grid`): every glyph in a
//! 20 px column 14 from the card's edge, every label at 42, whatever stands at a row's right
//! ending 14 from the other edge, and giving way under the pointer, in the same place, to the
//! row's action. Four bodies, numbers in tabular figures, glyphs quieter than words until the
//! pointer is on their row, and at rest only bare facts: what the glyph says is not written
//! again, and what is needed less is behind a press or in a tooltip. Fumé whole: the card's
//! rim and its light, the branch menu pressed into it (`well`), a port standing on it (`raised`),
//! rules cut into it with their light. It is the content of a window of its own over the shell's
//! (popover.rs), which the shell places for the pose, sizes to what the card lays out and moves
//! as the card comes and goes (`activity.rs`): the card says its height as it is laid out, and
//! what is pressed in it (`Act`), and keeps only what is the eye's: which sections are folded.
use super::branch_menu::{self, BranchMenu, Branches, Entry, Key};
use super::data::{self, Card, Dot, Mark, PROCESSES_SHOWN, Section};
use super::prefs::{self, SectionPrefs};
use crate::kit::elements::{surface, tip};
use crate::kit::fonts::Tracking;
use crate::kit::panel_theme::SummaryInk;
use crate::kit::text::{Type, Typeset};
use crate::kit::{Theme, icon};
use crate::shell::Shell;
use crate::sidebar::marks;
use crate::sidebar::rows::{pr_glyph, pr_look};
use crate::sidebar::style::{Marks, kind};
use cadrega_sidebar::pull_request_visual;
use gpui::{
    AnyElement, AnyView, AnyWindowHandle, App, Bounds, ClickEvent, Context, Div, ElementId, Hsla, ImageSource, InteractiveElement, IntoElement, MouseButton, MouseDownEvent, MouseMoveEvent, ObjectFit,
    ParentElement, Pixels, Render, RenderImage, SharedString, Stateful, StatefulInteractiveElement, Styled, StyledImage as _, Transformation, WeakEntity, Window, canvas, div, img,
    prelude::FluentBuilder, px, svg,
};
use serde_json::Value;
use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// What a press in the card asks of the shell (`Shell::summary_act`).
#[derive(Clone, Debug, PartialEq)]
pub enum Act {
    /// The project's «⋯»: its menu under the button, whose box in the card this is.
    Menu { at: [f32; 4] },
    /// A process's row: its terminal.
    Terminal { id: String },
    Stop { resource: String },
    /// A pull request's row: its page, in a tab of the chat.
    PullRequest { url: String },
    PullRequestMenu { url: String, at: [f32; 4] },
    /// The plan's arrow: back to the chat.
    PlanToChat,
    /// A started chat: beside this one, or with ⌘ in front.
    Chat { id: String, title: String, front: bool },
    /// A started chat's stop, as its row was drawn: `orchestra.stop` with the `subject` the row
    /// was drawn with (that chat and what is under it; its starter and the others go on).
    StopChat { id: String, subject: Value },
    Routine { id: String, enable: bool },
    Server { resource: String, port: u64 },
    Agents,
    Assignment { owner: String, id: String },
    /// «Artefatti»'s gallery, the strip's «+N»: the chat's Media or Widget tab.
    Tool { tool: &'static str },
    /// A picture of the strip, by its place: the image viewer on it.
    Picture { index: usize },
    /// A widget of the strip, by its place: the widget viewer on it.
    Widget { index: usize },
    Link { url: String },
    /// Any press on the card: Escape is its until a press elsewhere.
    Pressed,
    /// «Personalizza sezioni»: the menu of the sections shown, under the pointer (a right press)
    /// or the project's «⋯» (its menu's row).
    Sections { at: [f32; 4] },
}

/// The card's grid: every edge in one place. Distances from the card's outer edge unless said.
pub mod grid {
    /// The sheet's padding inside its rim of 1: the content starts at 5.5.
    pub const PAD: f32 = 4.5;
    /// A row's own padding, left and right.
    pub const INSET: f32 = 8.5;
    /// The glyph column on the left, and R on the right (1 + PAD + INSET).
    pub const EDGE: f32 = 14.;
    pub const GLYPH_BOX: f32 = 20.;
    /// A row's glyph.
    pub const GLYPH: f32 = 18.;
    /// The marks of the plan and the milestones, the providers', the pull requests'.
    pub const MARK: f32 = 16.;
    /// The branch menu's glyphs, the grip.
    pub const SMALL: f32 = 14.;
    /// The card's one chevron.
    pub const CHEVRON: f32 = 12.;
    pub const GAP: f32 = 8.;
    /// Every label: EDGE + GLYPH_BOX + GAP.
    pub const LABEL: f32 = 42.;
    /// The project's title row.
    pub const HEAD: f32 = 36.;
    pub const ROW: f32 = 33.;
    /// The branch menu's lines, the apps' rows.
    pub const SUB: f32 = 28.;
    /// Above and under a rule (two pixels: its groove and its light): a block of 12.
    pub const RULE_AIR: f32 = 5.;
    /// A small button: «⋯», a stop, a title's own. A circle, one size for both axes: its
    /// corners are half of it.
    pub const BUTTON: f32 = 24.;
    /// A tile that stands free in the card (a picture, a widget): the sheet's inner tile, 12 − 4.
    /// A row is not one: it meets the card's corner, and takes its corner from it (`Look::row`).
    pub const TILE: f32 = 8.;
}

/// Transparent shadow margin `[left, top, right, bottom]` around the native Riepilogo card so
/// GPUI draws the style's true CSS rim and drop shadow without AppKit's WindowServer rim:
/// 8 px at the top stays below the 50 px header, 8 px on the right stays inside the window edge,
/// and 24 px left / 36 px bottom hold the full `0 10px 28px` / Fumé drop shadow.
pub(crate) const SHADOW_PAD: [f32; 4] = [24., 8., 8., 36.];

/// Where a section's title starts in its block: under its rule.
pub const TITLE_TOP: f32 = 2. * grid::RULE_AIR + 2.;

/// The four bodies: the project; rows and titles (the menus'); what stands at a row's right,
/// what opens inside «Obiettivo», the branch menu; the goal itself.
const TITLE: Type = kind(16., 20., 500., Tracking::Body);
const TEXT: Type = kind(15., 20., 400., Tracking::Body);
const META: Type = kind(13., 18., 400., Tracking::Body);
const GOAL: Type = kind(13., 19., 500., Tracking::Body);

/// The corners of a section's band (the dragged block's ground and its ring): round only where
/// the band meets the card's own edge, concentric with the card's corner (`radius`); square
/// where it stands between other blocks. Top and bottom radii.
pub fn band_corners(top: bool, bottom: bool, radius: f32) -> (f32, f32) {
    (if top { radius } else { 0. }, if bottom { radius } else { 0. })
}

/// Where a dragged section would drop: a line in the card's own ink (white on the dark card,
/// near black on the light one; the owner's word of 8 December), never the accent.
pub fn drop_ink(k: &SummaryInk) -> Hsla {
    k.ink
}

/// The card's corner inside its rim and padding (`windowed` card, `pad` its rim and padding):
/// a band that meets the card's edge rounds with it.
pub fn inner_radius(card: &crate::kit::theme::Surface, pad: f32) -> f32 {
    (card.radius - pad).max(0.)
}

/// `font-variant-numeric: tabular-nums` (sidebar/end.rs `tabular`): diff counts, ports, uses,
/// counts that change never move what is beside them.
trait Figures: Styled + Sized {
    fn tabular(mut self) -> Self {
        self.text_style().get_or_insert_with(Default::default).font_features = Some(crate::sidebar::end::tabular());
        self
    }
}
impl<T: Styled> Figures for T {}

/// Period of a working mark's breathing cycle (1 → 0.45 → 1).
const BEAT_CYCLE: Duration = Duration::from_millis(1600);
/// Cadence of the Riepilogo's breathing marks: 80 ms (~12.5 Hz, matching the timeline's
/// `MARK_MS`), instead of GPUI's `Animation::repeat()` which wakes the card window at 60/120 Hz.
const BEAT_STEP: Duration = Duration::from_millis(80);
const BEAT_WAKE: &str = "summary-beat";

/// The beat of a working mark: 1 → 0.45 → 1 over 1.6 s, eased in and out (the widget's `beat`).
fn beat(t: f32) -> f32 {
    1. - 0.55 * (0.5 - 0.5 * (t * std::f32::consts::TAU).cos())
}

/// Opacity along the `BEAT_CYCLE` curve after `elapsed`.
fn beat_opacity(elapsed: Duration) -> f32 {
    let period = BEAT_CYCLE.as_secs_f32();
    beat((elapsed.as_secs_f32() % period) / period)
}

/// In-memory cache of `riepilogo-layout.json` keyed by path so opening the card or switching
/// chats does not re-read disk every time; updated or invalidated in `keep_prefs`.
static PREFS_CACHE: Mutex<Option<(PathBuf, SectionPrefs)>> = Mutex::new(None);

fn load_cached_prefs(path: &Path) -> SectionPrefs {
    let mut guard = PREFS_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((cached_path, prefs)) = guard.as_ref()
        && cached_path == path
    {
        return prefs.clone();
    }
    let prefs = SectionPrefs::load(path);
    *guard = Some((path.to_path_buf(), prefs.clone()));
    prefs
}

fn store_cached_prefs(path: &Path, prefs: Option<&SectionPrefs>) {
    let mut guard = PREFS_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    match prefs {
        Some(prefs) => *guard = Some((path.to_path_buf(), prefs.clone())),
        None => {
            if guard.as_ref().is_some_and(|(p, _)| p == path) {
                *guard = None;
            }
        }
    }
}

pub struct CardView {
    locale_gen: u64,
    theme: Theme,
    marks: Marks,
    card: Card,
    /// The opening it is drawn for: its height is said with it.
    opened: u64,
    /// How wide the card is, and how far right of its place in its window it stands while it
    /// comes or goes.
    width: f32,
    dx: f32,
    /// Off-screen capture measures only its own image. It cannot resize a live card.
    picture: Option<Rc<Cell<f32>>>,
    /// The sections folded, and whether every process shows.
    folded: HashSet<Section>,
    all_processes: bool,
    assignments_open: bool,
    /// The chat's pictures by attachment, as the shell read them.
    tiles: HashMap<String, Arc<RenderImage>>,
    /// What the eye opened inside «Obiettivo» while this card shows: the whole goal with the
    /// decisions (its «i»), the notes of milestones by their place.
    goal_open: bool,
    notes_open: HashSet<usize>,
    /// The person's order of the sections and those hidden (prefs.rs), and where it is kept.
    prefs: SectionPrefs,
    prefs_path: Option<PathBuf>,
    /// Clock origin for the paced 80 ms breathing marks (`orchestra`, `agents`).
    beat_epoch: Instant,
    /// A press on a section's title, where it was, and once past the threshold the drag: the
    /// section and the slot it would drop at.
    press: Option<(Section, f32)>,
    drag: Option<(Section, usize)>,
    /// The sections drawn at the last frame, in order, with their top and bottom in the window.
    blocks: Rc<RefCell<Vec<(Section, f32, f32)>>>,
    /// The branch row's menu while it is open (branch_menu.rs), and its hold on the keys.
    branch_menu: Option<BranchMenu>,
    keys: Option<gpui::Subscription>,
    /// The height last said to the shell, and the card's origin in its popover window.
    said: Rc<Cell<f32>>,
    origin: Rc<Cell<(f32, f32)>>,
    shell: WeakEntity<Shell>,
    main: AnyWindowHandle,
}

impl CardView {
    pub fn new(card: Card, opened: u64, width: f32, theme: Theme, marks: Marks, shell: WeakEntity<Shell>, main: AnyWindowHandle) -> Self {
        let view = super::View::default();
        let prefs_path = SectionPrefs::path();
        let prefs = prefs_path.as_deref().map(load_cached_prefs).unwrap_or_default();
        Self {
            locale_gen: cadrega_i18n::locale_gen(),
            theme,
            marks,
            card,
            opened,
            width,
            dx: 0.,
            picture: None,
            folded: view.folded,
            all_processes: view.all_processes,
            assignments_open: false,
            tiles: HashMap::new(),
            goal_open: false,
            notes_open: HashSet::new(),
            prefs,
            prefs_path,
            beat_epoch: Instant::now(),
            press: None,
            drag: None,
            blocks: Rc::new(RefCell::new(Vec::new())),
            branch_menu: None,
            keys: None,
            said: Rc::new(Cell::new(0.)),
            origin: Rc::new(Cell::new((0., 0.))),
            shell,
            main,
        }
    }

    pub(super) fn for_picture(mut self, height: Rc<Cell<f32>>, live: Option<&Self>) -> Self {
        self.picture = Some(height);
        if let Some(other) = live.filter(|v| v.card.chat == self.card.chat) {
            self.goal_open = other.goal_open;
            self.notes_open = other.notes_open.clone();
            self.assignments_open = other.assignments_open;
            self.prefs = other.prefs.clone();
        }
        self
    }

    /// As the eye left this chat's card before (activity.rs `Summary::view_of`): its folds, and
    /// whether every process shows.
    pub fn with_view(mut self, view: super::View) -> Self {
        self.folded = view.folded;
        self.all_processes = view.all_processes;
        self
    }

    /// What the eye chose in it, for the next card of its chat.
    pub fn view(&self) -> super::View {
        super::View { folded: self.folded.clone(), all_processes: self.all_processes }
    }

    /// The person folded or unfolded a section: drawn again, and remembered for the chat. The
    /// release that ends a drag of its title is no press on it.
    pub fn fold_by_person(&mut self, section: Section, cx: &mut Context<Self>) {
        if self.drag.is_some() {
            return;
        }
        self.fold(section);
        self.remember(cx);
        cx.notify();
    }

    /// The person asked for every process, or fewer: drawn again, and remembered for the chat.
    pub fn toggle_processes_by_person(&mut self, cx: &mut Context<Self>) {
        self.toggle_processes();
        self.remember(cx);
        cx.notify();
    }

    /// The layout of the sections, as the person keeps it.
    pub fn prefs(&self) -> &SectionPrefs {
        &self.prefs
    }

    /// A section shown or hidden from «Personalizza sezioni»: drawn again and kept.
    pub fn toggle_section_by_person(&mut self, section: Section, cx: &mut Context<Self>) {
        self.prefs.toggle(section);
        self.keep_prefs();
        cx.notify();
    }

    /// «Ripristina predefiniti»: the card's own order, every section shown.
    pub fn reset_sections_by_person(&mut self, cx: &mut Context<Self>) {
        self.prefs = SectionPrefs::default();
        self.keep_prefs();
        cx.notify();
    }

    fn keep_prefs(&self) {
        if let Some(path) = &self.prefs_path {
            match self.prefs.save(path) {
                Ok(()) => store_cached_prefs(path, Some(&self.prefs)),
                Err(error) => {
                    store_cached_prefs(path, None);
                    eprintln!("riepilogo: the sections' layout not kept in {}: {error}", path.display());
                }
            }
        }
    }

    /// Whether any visible, non-folded mark in the card breathes right now (always false under
    /// Reduce Motion).
    fn has_breathing_marks(&self, card: &Card, reduced_motion: bool) -> bool {
        if reduced_motion {
            return false;
        }
        let orchestra = !self.prefs.is_hidden(Section::Orchestra)
            && !self.is_folded(Section::Orchestra)
            && card.orchestra.as_ref().is_some_and(|o| o.chats.iter().any(|c| c.working));
        let agents = !self.prefs.is_hidden(Section::Agents)
            && card.agents.as_ref().is_some_and(|a| !a.rests && a.running > 0);
        orchestra || agents
    }

    /// A press in the card at `y`: on a section's title, a drag may start from it.
    pub fn press_at(&mut self, y: f32) {
        self.drag = None;
        self.press = self.blocks.borrow().iter().find(|(_, top, _)| prefs::in_title(y, *top)).map(|(section, _, _)| (*section, y));
    }

    /// The pointer moved with the button down: past the threshold the pressed section is dragged
    /// and the slot it would drop at follows. True if what is drawn changed.
    pub fn drag_to(&mut self, y: f32, held: bool) -> bool {
        let Some((section, from)) = self.press else { return false };
        if !held {
            self.press = None;
            return self.drag.take().is_some();
        }
        if self.drag.is_none() && (y - from).abs() < prefs::DRAG_THRESHOLD {
            return false;
        }
        let blocks: Vec<(f32, f32)> = self.blocks.borrow().iter().map(|(_, top, bottom)| (*top, *bottom)).collect();
        let next = Some((section, prefs::slot_at(y, &blocks)));
        let changed = self.drag != next;
        self.drag = next;
        changed
    }

    /// The button let go: a drag drops its section where it shows, and the order is kept.
    pub fn release(&mut self) -> bool {
        self.press = None;
        let Some((section, slot)) = self.drag.take() else { return false };
        let shown: Vec<Section> = self.blocks.borrow().iter().map(|(s, _, _)| *s).collect();
        if self.prefs.drop_at(section, &shown, slot) {
            self.keep_prefs();
        }
        true
    }

    /// The core's client, for the branch menu's calls.
    fn client(&self, cx: &App) -> Option<cadrega_core_client::Client> {
        self.shell.upgrade().and_then(|shell| shell.read(cx).model.as_ref().map(|m| m.client.clone()))
    }

    /// The branch row pressed: its menu opens, its branches read; pressed again, it closes.
    /// Its branch menu is open: Escape is the menu's first.
    pub fn branch_menu_open(&self) -> bool {
        self.branch_menu.is_some()
    }

    pub fn toggle_branch_menu(&mut self, cx: &mut Context<Self>) {
        if self.branch_menu.is_some() {
            self.close_branch_menu(cx);
            return;
        }
        let Some(client) = self.client(cx) else { return };
        self.branch_menu = Some(BranchMenu::default());
        let read = client.call("git.branches", serde_json::json!({ "cwd": self.card.cwd }));
        cx.spawn(async move |this, cx| {
            let answer = read.await;
            let _ = this.update(cx, |view, cx| {
                let Some(menu) = view.branch_menu.as_mut() else { return };
                match answer {
                    Ok(value) => menu.branches = Some(Branches::from_answer(&value)),
                    Err(error) => {
                        menu.branches = Some(Branches::default());
                        menu.error = Some(branch_menu::refusal(&error.to_string()));
                    }
                }
                cx.notify();
            });
        })
        .detach();
        // Its keys, read before the shell's window has them, while the card is the one pressed
        // last; a press elsewhere in the window closes the menu and leaves them be.
        let (view, main, shell) = (cx.entity().downgrade(), self.main, self.shell.clone());
        self.keys = Some(cx.intercept_keystrokes(move |event, window, cx| {
            if window.window_handle() != main {
                return;
            }
            let Some(view) = view.upgrade() else { return };
            let engaged = shell.upgrade().is_some_and(|shell| shell.read(cx).panel.summary.engaged());
            if !engaged {
                view.update(cx, |v, cx| v.close_branch_menu(cx));
                return;
            }
            let k = &event.keystroke;
            let command = k.modifiers.platform || k.modifiers.control;
            if view.update(cx, |v, cx| v.branch_key(&k.key, k.key_char.as_deref(), command, cx)) {
                cx.stop_propagation();
            }
        }));
        cx.notify();
    }

    /// The menu closed: its keys given back once this key or press is over.
    pub fn close_branch_menu(&mut self, cx: &mut Context<Self>) {
        if self.branch_menu.take().is_none() {
            return;
        }
        let keys = self.keys.take();
        cx.defer(move |_| drop(keys));
        cx.notify();
    }

    /// A key while the menu is open: true if the menu took it.
    pub fn branch_key(&mut self, key: &str, typed: Option<&str>, command: bool, cx: &mut Context<Self>) -> bool {
        let Some(menu) = self.branch_menu.as_mut() else { return false };
        match menu.key(key, typed, command) {
            Key::Taken => {
                cx.notify();
                true
            }
            Key::Pass => false,
            Key::Close => {
                self.close_branch_menu(cx);
                true
            }
            Key::Choose(entry) => {
                self.choose_branch(entry, cx);
                true
            }
        }
    }

    /// A line chosen: the folder switched to that branch, or a new one made from what is typed.
    /// Done, the menu closes and the branch row is read again at once; refused, the menu says why.
    fn choose_branch(&mut self, entry: Entry, cx: &mut Context<Self>) {
        let (branch, create) = match entry {
            Entry::Branch { current: true, .. } => {
                self.close_branch_menu(cx);
                return;
            }
            Entry::Branch { name, .. } => (name, false),
            Entry::Create(name) => (name, true),
        };
        let Some(client) = self.client(cx) else { return };
        let Some(menu) = self.branch_menu.as_mut() else { return };
        menu.busy = true;
        menu.error = None;
        let checkout = client.call("git.checkout", serde_json::json!({ "cwd": self.card.cwd, "branch": branch, "create": create }));
        cx.spawn(async move |this, cx| {
            let result = checkout.await;
            let _ = this.update(cx, |view, cx| match result {
                Ok(_) => {
                    view.close_branch_menu(cx);
                    view.read_branch_again(cx);
                }
                Err(error) => {
                    if let Some(menu) = view.branch_menu.as_mut() {
                        menu.busy = false;
                        menu.error = Some(branch_menu::refusal(&error.to_string()));
                        cx.notify();
                    }
                }
            });
        })
        .detach();
        cx.notify();
    }

    /// After a switch the branch row is read at once (`git.summary`) and landed as the reading
    /// loop lands it, not at that loop's next round (up to 2.5 s later); a read that fails leaves
    /// it to that round.
    fn read_branch_again(&self, cx: &mut Context<Self>) {
        let Some(client) = self.client(cx) else { return };
        let (chat, shell) = (self.card.chat.clone(), self.shell.clone());
        let read = client.call("git.summary", serde_json::json!({ "cwd": self.card.cwd }));
        cx.spawn(async move |_, cx| {
            let answer = read.await.ok().filter(serde_json::Value::is_object);
            let _ = shell.update(cx, |shell, cx| match answer {
                Some(git) => {
                    shell.summary_land(&chat, super::Landed { git: Some(Some(git)), ..Default::default() }, cx);
                }
                None => shell.panel.summary.git_due = true,
            });
        })
        .detach();
    }

    fn remember(&self, cx: &mut App) {
        let (chat, view) = (self.card.chat.clone(), self.view());
        let _ = self.shell.update(cx, |shell, _| shell.panel.summary.remember_view(&chat, view));
    }

    /// What the shell has now: true if the card must be drawn again.
    pub fn show(&mut self, card: &Card, theme: &Theme, marks: Marks, tiles: &HashMap<String, Arc<RenderImage>>, width: f32, dx: f32) -> bool {
        let mut changed = false;
        if self.card != *card {
            if card.chat != self.card.chat || card.jobs.independent.len() <= 1 { self.assignments_open = false; }
            self.card = card.clone();
            changed = true;
        }
        if self.theme != *theme || self.locale_gen != cadrega_i18n::locale_gen() {
            self.locale_gen = cadrega_i18n::locale_gen();
            self.theme = theme.clone();
            self.marks = marks;
            changed = true;
        }
        if self.tiles.len() != tiles.len() || tiles.iter().any(|(id, image)| self.tiles.get(id).is_none_or(|own| !Arc::ptr_eq(own, image))) {
            self.tiles = tiles.clone();
            changed = true;
        }
        if self.width != width || self.dx != dx {
            (self.width, self.dx) = (width, dx);
            changed = true;
        }
        changed
    }

    /// As it opens: its pictures, and where it stands in its window.
    pub fn show_at(&mut self, tiles: &HashMap<String, Arc<RenderImage>>, dx: f32) {
        self.tiles = tiles.clone();
        self.dx = dx;
    }

    /// Whether a section is folded. «Obiettivo» rests folded once every milestone is done: for
    /// it the remembered fold is the person's choice the other way from that rest.
    pub fn is_folded(&self, section: Section) -> bool {
        let rests = section == Section::Work && self.card.work.as_ref().is_some_and(data::Work::finished);
        self.folded.contains(&section) != rests
    }

    /// «Obiettivo»'s «i»: the whole goal and the decisions, shown or tucked away again; a
    /// milestone's note (and its chat), likewise.
    pub fn toggle_goal(&mut self) {
        self.goal_open = !self.goal_open;
    }
    pub fn toggle_note(&mut self, milestone: usize) {
        if !self.notes_open.remove(&milestone) {
            self.notes_open.insert(milestone);
        }
    }

    /// A section's title pressed: folded, or open again.
    pub fn fold(&mut self, section: Section) {
        if !self.folded.remove(&section) {
            self.folded.insert(section);
        }
    }

    pub fn toggle_processes(&mut self) {
        self.all_processes = !self.all_processes;
    }

    fn act(&self, act: Act, cx: &mut App) {
        send(&self.shell, self.main, act, cx);
    }
}

/// What a place of «Artefatti» opens: the fourth with more after it, the tab (`tool`); any
/// other, its picture in the image viewer or its widget in the widget viewer.
pub fn artifact_act(item: &data::Artifact, more: bool, tool: &'static str) -> Act {
    match item {
        _ if more => Act::Tool { tool },
        data::Artifact::Picture { index, .. } => Act::Picture { index: *index },
        data::Artifact::Widget { index, .. } => Act::Widget { index: *index },
    }
}

/// A branch's commits to push and to pull, «↑2 ↓1»; none while both are none.
pub fn branch_sync(branch: &data::Branch) -> Option<String> {
    let words: Vec<String> = [(branch.ahead, '↑'), (branch.behind, '↓')].into_iter().filter(|(n, _)| *n > 0).map(|(n, arrow)| format!("{arrow}{n}")).collect();
    (!words.is_empty()).then(|| words.join(" "))
}

/// An act to the shell, once this press is over, in the shell's own window (its menus open
/// over it, its tabs are its).
fn send(shell: &WeakEntity<Shell>, main: AnyWindowHandle, act: Act, cx: &mut App) {
    let shell = shell.clone();
    cx.defer(move |cx| {
        let _ = main.update(cx, |_, window, cx| {
            let _ = shell.update(cx, |shell, cx| shell.summary_act(act, window, cx));
        });
    });
}

/// Where an element was drawn relative to the card's origin, kept for the menu it opens.
fn tracked(at: &Rc<Cell<[f32; 4]>>, origin: &Rc<Cell<(f32, f32)>>) -> impl IntoElement {
    let (at, origin) = (at.clone(), origin.clone());
    canvas(
        move |bounds: Bounds<Pixels>, _, _| {
            let (ox, oy) = origin.get();
            at.set([f32::from(bounds.origin.x) - ox, f32::from(bounds.origin.y) - oy, f32::from(bounds.size.width), f32::from(bounds.size.height)]);
        },
        |_, _, _, _| {},
    )
    .absolute()
    .inset_0()
}

/// The group a section's block hovers as (its grip shows), and the one its title hovers as (its
/// chevron, its own button, its grip in `head`).
fn block_group(section: Section) -> SharedString {
    format!("block-{}", section.key()).into()
}
fn title_group(section: Section) -> SharedString {
    format!("title-{}", section.key()).into()
}

/// Use the same execution seed, palette and raster cache as the chat's work log.
/// A Mistral cat is wider than tall (`avatar::width`): its image is its own width, as the web
/// build's box is.
fn agent_image(face: &data::AgentFace, live: bool, time: f64, light: bool, scale: f32) -> Option<Arc<RenderImage>> {
    let svg = crate::timeline::worklog::avatar::svg(&face.id, &face.provider, grid::MARK, live, time, light, face.tones.as_deref());
    crate::timeline::worklog::paint::rasterize(&svg, crate::timeline::worklog::avatar::width(&face.provider, grid::MARK), grid::MARK, scale)
}

/// What the card's parts are drawn with.
struct Look<'a> {
    t: &'a Theme,
    k: &'a SummaryInk,
    /// The theme for the tooltips, shared by every one of this frame.
    tips: Rc<Theme>,
    light: bool,
    scale: f32,
    /// The sheet's padding with its rim: the content starts there.
    pad: f32,
    /// A row's corner, by the law R = r + pad: the card's corner less that padding
    /// (`inner_radius`: 12 − 5.5), so a row lit in the card's corner is concentric with it, and
    /// its ground is the dragged band's own shape.
    row: f32,
}

impl Look<'_> {
    /// A rule cut into the card: its groove and, under it, its light, from the glyph column to R.
    fn rule(&self) -> Div {
        div()
            .flex_none()
            .mx(px(grid::EDGE - self.pad))
            .my(px(grid::RULE_AIR))
            .child(div().h(px(1.)).bg(self.k.rule))
            .child(div().h(px(1.)).when_some(self.k.rule_light, |d, light| d.bg(light)))
    }

    /// A tooltip: what is needed less than the row's own words, under the pointer.
    fn tip(&self, text: impl Into<SharedString>) -> impl Fn(&mut Window, &mut App) -> AnyView + 'static {
        let (text, theme) = (text.into(), self.tips.clone());
        move |window, cx| tip(text.clone(), &theme, window, cx)
    }

    /// A section's title: its label in `head`, « · count» quieter in tabular figures, the card's
    /// one chevron right after it (under the pointer while open, always and turned while folded),
    /// and a slot on R for its own button. Its grip is its block's (`block`).
    fn section(&self, id: impl Into<ElementId>, group: SharedString, label: &str, count: Option<String>, folded: Option<bool>, right: Option<AnyElement>) -> Stateful<Div> {
        let k = self.k;
        let chevron = folded.map(|folded| {
            let turn = if folded { 0.75 } else { 0. };
            div()
                .flex_none()
                .ml(px(6.))
                .flex()
                .items_center()
                .when(!folded, |d| d.invisible().group_hover(group.clone(), |s| s.visible()))
                .when(folded, |d| d.opacity(0.6).group_hover(group.clone(), |s| s.opacity(1.)))
                .child(svg().path("icons/inline/act/chevron.svg").size(px(grid::CHEVRON)).flex_none().text_color(k.chevron).with_transformation(Transformation::rotate(gpui::percentage(turn))))
        });
        div()
            .id(id)
            .group(group)
            .relative()
            .flex()
            .items_center()
            .w_full()
            .h(px(grid::ROW))
            .flex_none()
            .px(px(grid::INSET))
            .rounded(px(self.row))
            .text_color(k.head)
            .cursor_grab()
            .child(div().min_w_0().truncate().child(label.to_string()))
            .when_some(count, |d, count| d.child(div().flex_none().ml(px(5.)).text_color(k.quiet).tabular().child(format!("· {count}"))))
            .children(chevron)
            .child(div().flex_1())
            .children(right)
    }

    /// A title's own button (the goal's «i», the plan's «←», the gallery's «↗»): a circle of 24 on R,
    /// shown while the pointer is on its title, or lit while what it opens is open.
    fn title_button(&self, id: &'static str, group: SharedString, glyph: &'static str, size: f32, on: bool) -> Stateful<Div> {
        let (hover, ink) = (self.k.hover, self.k.ink);
        div()
            .id(id)
            .flex()
            .flex_none()
            .items_center()
            .justify_center()
            .size(px(grid::BUTTON))
            .mr(px(-5.))
            .rounded(px(grid::BUTTON / 2.))
            .text_color(if on { ink } else { self.k.dots })
            .when(on, |d| d.bg(hover))
            .when(!on, |d| d.invisible().group_hover(group, |s| s.visible()))
            .cursor_pointer()
            .hover(move |s| s.bg(hover).text_color(ink))
            .child(icon(glyph).size(px(size)))
    }

    /// A row: its glyph in the column, its label at 42, what it says on R; lit under the pointer
    /// when it does something.
    fn row(&self, id: impl Into<ElementId>, group: SharedString, action: bool) -> Stateful<Div> {
        let hover = self.k.hover;
        div()
            .id(id)
            .group(group)
            .relative()
            .flex()
            .items_center()
            .w_full()
            .h(px(grid::ROW))
            .flex_none()
            .px(px(grid::INSET))
            .gap(px(grid::GAP))
            .rounded(px(self.row))
            .text_color(self.k.ink)
            .when(action, |d| d.cursor_pointer().hover(move |s| s.bg(hover)))
    }

    /// A row's glyph, quiet at rest (`head`) and lit under the pointer on its row.
    fn glyph(&self, name: &str, group: &SharedString) -> Div {
        let ink = self.k.ink;
        self.slot(icon(name).size(px(grid::GLYPH))).text_color(self.k.head).group_hover(group.clone(), move |s| s.text_color(ink))
    }

    /// The glyph column's box, for whatever stands in it.
    fn slot(&self, child: impl IntoElement) -> Div {
        div().flex_none().size(px(grid::GLYPH_BOX)).flex().items_center().justify_center().child(child)
    }

    fn label(&self, text: &str) -> Div {
        div().min_w_0().flex_1().truncate().child(text.to_string())
    }

    /// What stands on R: the smaller body, figures in columns.
    fn meta(&self) -> Div {
        div().flex().flex_none().items_center().gap(px(grid::GAP)).typeset(META, self.t.font).tabular()
    }

    /// The cell on R that gives what it says (`rest`) to the row's action under the pointer, in
    /// the same place: nothing moves, nothing is reserved at rest. `nudge` brings the action's
    /// ink onto R (its box is wider than its glyph).
    fn swap(&self, group: SharedString, rest: Option<AnyElement>, action: AnyElement, nudge: f32) -> Div {
        self.meta()
            .relative()
            .h_full()
            .justify_end()
            .child(div().flex().items_center().gap(px(grid::GAP)).group_hover(group.clone(), |s| s.invisible()).children(rest))
            .child(div().absolute().top_0().bottom_0().right(px(-nudge)).flex().items_center().invisible().group_hover(group, |s| s.visible()).child(action))
    }

    /// «⋯»: a circle of 24, its 16 px dots, lit under the pointer.
    fn more(&self, id: impl Into<ElementId>) -> Stateful<Div> {
        let (hover, ink) = (self.k.hover, self.k.ink);
        div()
            .id(id)
            .relative()
            .flex()
            .flex_none()
            .items_center()
            .justify_center()
            .size(px(grid::BUTTON))
            .rounded(px(grid::BUTTON / 2.))
            .text_color(self.k.dots)
            .cursor_pointer()
            .hover(move |s| s.bg(hover).text_color(ink))
            .child(icon("inline/act/more").size(px(grid::MARK)))
    }

    /// A stop: a circle of 24, a square of 10 rounded 2.5, `stop` brightening to `ink`.
    fn stop(&self, id: impl Into<ElementId>) -> Stateful<Div> {
        let ink = self.k.ink;
        div()
            .id(id)
            .flex()
            .flex_none()
            .items_center()
            .justify_center()
            .size(px(grid::BUTTON))
            .rounded(px(grid::BUTTON / 2.))
            .text_color(self.k.stop)
            .cursor_pointer()
            .hover(move |s| s.text_color(ink))
            .child(canvas(|_, _, _| (), |bounds, _, window, _| window.paint_quad(gpui::fill(bounds, window.text_style().color).corner_radii(px(2.5)))).size(px(10.)))
    }

    /// A line of a list (the plan's steps, the milestones): its mark in the column in the line's
    /// colour, its text on one line. Doing: `ink`; to do: `head`; done: `quiet`; stuck: `failed`.
    fn line(&self, id: impl Into<ElementId>, group: SharedString, mark: Mark, text: &str, action: bool) -> Stateful<Div> {
        let k = self.k;
        let color = match mark {
            Mark::Running => k.ink,
            Mark::Completed => k.quiet,
            Mark::Failed => k.failed,
            Mark::Pending => k.head,
        };
        self.row(id, group, action).text_color(color).child(self.slot(icon(mark.icon()).size(px(grid::MARK)))).child(self.label(text))
    }

    /// The colour of an account's mark: the preset the person chose for it, else its provider's
    /// own (providers.ts), else the pages' tint of the provider.
    fn account(&self, provider: &str, instance: Option<&str>, colors: &BTreeMap<String, String>) -> Hsla {
        marks::account_preset(provider, instance, colors).and_then(|preset| marks::preset_tint(preset, self.light)).unwrap_or_else(|| marks::tint(provider, self.k.ink, self.light))
    }
}

impl Render for CardView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = self.theme.clone();
        let k = t.panel.summary.clone();
        let ground = k.card.clone();
        let pad = grid::PAD + ground.inset();
        let look = Look { t: &t, k: &k, tips: Rc::new(t.clone()), light: t.mode == crate::kit::css::Mode::Light, scale: window.scale_factor(), pad, row: inner_radius(&ground, pad) };
        let card = self.card.clone();
        if self.picture.is_none() {
            crate::motion::frame_log(|| format!("  summary painted {} {:.2} at {:.1}", self.opened, self.dx, crate::motion::frame_ms()));
        }
        if self.picture.is_none() && self.has_breathing_marks(&card, crate::motion::reduced_cached()) {
            crate::refresh::ambient_in(window, cx, BEAT_WAKE, Instant::now() + BEAT_STEP, |_, cx| {
                cx.notify();
            });
        }

        // Its height to the shell as it is laid out, for the opening it is drawn for.
        let (said, shell, opened) = (self.said.clone(), self.shell.clone(), self.opened);
        let picture = self.picture.clone();
        let measure = canvas(
            move |bounds: Bounds<Pixels>, _, cx| {
                let height = (f32::from(bounds.size.height) + 2. * pad).ceil();
                if let Some(measured) = &picture {
                    measured.set(height);
                    return;
                }
                if (said.get() - height).abs() > 0.5 {
                    said.set(height);
                    cx.defer(move |cx| {
                        let _ = shell.update(cx, |shell, cx| shell.summary_card_height(opened, height, cx));
                    });
                }
            },
            |_, _, _, _| {},
        )
        .absolute()
        .inset_0();

        let mut column = div().relative().flex().flex_col().w_full().child(measure);
        let project = self.project(&look, &card, cx);
        let above = !project.is_empty();
        column = column.children(project);
        // The sections in the person's order, each a block that its title drags (prefs.rs). A
        // block's band rounds only where it meets the card's edge.
        self.blocks.borrow_mut().clear();
        let blocks: Vec<(Section, Vec<AnyElement>)> = self.prefs.visible().into_iter().map(|section| (section, self.parts(section, &look, &card, cx))).filter(|(_, parts)| !parts.is_empty()).collect();
        let count = blocks.len();
        let radius = inner_radius(&ground, pad);
        for (i, (section, parts)) in blocks.into_iter().enumerate() {
            let corners = band_corners(i == 0 && !above, i + 1 == count, radius);
            column = column.child(self.block(&look, section, i, count, parts, corners));
        }
        if self.prefs.all_hidden() {
            column = column.child(self.customize(&look, cx));
        }

        if self.picture.is_some() {
            return div().size_full().overflow_hidden().child(
                surface(&ground, t.corners).w_full().flex_none().text_color(k.ink).typeset(TEXT, t.font).p(px(pad)).child(column)
            );
        }
        let origin = self.origin.clone();
        let track_origin = canvas(
            move |bounds: Bounds<Pixels>, _, _| {
                origin.set((f32::from(bounds.origin.x), f32::from(bounds.origin.y)));
            },
            |_, _, _, _| {},
        )
        .absolute()
        .inset_0();
        let click_origin = self.origin.clone();
        div().size_full().when(self.dx.abs() > 0.5, |d| d.overflow_hidden()).child(
            div()
                .absolute()
                .top_0()
                .bottom_0()
                .left(px(self.dx))
                .w(px(self.width))
                .child(track_origin)
                .when(self.drag.is_some(), |d| d.cursor_grabbing())
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(|view, e: &MouseDownEvent, _, cx| {
                        view.press_at(f32::from(e.position.y));
                        view.act(Act::Pressed, cx)
                    }),
                )
                // A right press anywhere: which sections show.
                .on_mouse_down(
                    MouseButton::Right,
                    cx.listener(move |view, e: &MouseDownEvent, _, cx| {
                        let (ox, oy) = click_origin.get();
                        view.act(Act::Pressed, cx);
                        view.act(Act::Sections { at: [f32::from(e.position.x) - ox, f32::from(e.position.y) - oy, 1., 1.] }, cx);
                    }),
                )
                .on_mouse_move(cx.listener(|view, e: &MouseMoveEvent, _, cx| {
                    if view.drag_to(f32::from(e.position.y), e.pressed_button == Some(MouseButton::Left)) {
                        cx.notify();
                    }
                }))
                .on_mouse_up(
                    MouseButton::Left,
                    cx.listener(|view, _, _, cx| {
                        if view.release() {
                            cx.notify();
                        }
                    }),
                )
                .on_mouse_up_out(
                    MouseButton::Left,
                    cx.listener(|view, _, _, cx| {
                        if view.release() {
                            cx.notify();
                        }
                    }),
                )
                .child(surface(&ground, t.corners).size_full().text_color(k.ink).typeset(TEXT, t.font).child(div().id("riepilogo").size_full().overflow_y_scroll().p(px(pad)).child(column))),
        )
    }
}

impl CardView {
    /// A section's parts, none when it has nothing to show.
    fn parts(&self, section: Section, look: &Look, card: &Card, cx: &mut Context<Self>) -> Vec<AnyElement> {
        match section {
            Section::Work => self.work(look, card, cx),
            Section::Plan => self.plan(look, card, cx),
            Section::PullRequests => self.pull_requests(look, card, cx),
            Section::Routines => self.routines(look, card, cx),
            Section::Servers => self.servers(look, card, cx),
            Section::Processes => self.processes(look, card, cx),
            Section::Orchestra => {
                let mut out = self.orchestra(look, card, cx);
                self.assignments(look, card, &mut out, cx);
                out
            }
            Section::Agents => self.agents(look, card, cx),
            Section::Artifacts => self.artifacts(look, card, cx),
            Section::Apps => self.apps(look, card, cx),
        }
    }

    /// The fold of a section, pressed on its title.
    fn fold_on_click(section: Section, cx: &mut Context<Self>) -> impl Fn(&ClickEvent, &mut Window, &mut App) + 'static {
        cx.listener(move |view, _: &ClickEvent, _, cx| view.fold_by_person(section, cx))
    }

    /// A section as a block: where it is drawn kept for the drag; its grip just before its title,
    /// out of the layout (the title never moves), shown with the pointer on the block; while it
    /// is dragged, lifted on a band with a ring; and where it would drop, a crisp line in the
    /// card's ink with its glow and a dot at its start. The band rounds only at the card's edge
    /// (`band_corners`): square between other blocks.
    fn block(&self, look: &Look, section: Section, index: usize, count: usize, parts: Vec<AnyElement>, (top, bottom): (f32, f32)) -> AnyElement {
        let k = look.k;
        let group = block_group(section);
        let blocks = self.blocks.clone();
        let track = canvas(
            move |bounds: Bounds<Pixels>, _, _| {
                let y = f32::from(bounds.origin.y);
                blocks.borrow_mut().push((section, y, y + f32::from(bounds.size.height)));
            },
            |_, _, _, _| {},
        )
        .absolute()
        .inset_0();
        let dragged = self.drag.is_some_and(|(s, _)| s == section);
        let ink = drop_ink(k);
        let line = |at_top: bool| {
            div()
                .absolute()
                .left(px(grid::INSET))
                .right(px(grid::INSET))
                .h(px(2.))
                .rounded(px(1.))
                .bg(ink)
                .shadow(vec![gpui::BoxShadow { color: ink.opacity(0.25), offset: gpui::point(px(0.), px(0.)), blur_radius: px(0.), spread_radius: px(2.) }])
                .when(at_top, |d| d.top(px(4.5)))
                .when(!at_top, |d| d.bottom(px(-1.)))
                .child(div().absolute().left(px(-2.)).top(px(-2.)).size(px(6.)).rounded(px(3.)).bg(ink))
        };
        let ring = || {
            let mut ring = div().absolute().inset_0().border_color(ink.opacity(0.5)).rounded_tl(px(top)).rounded_tr(px(top)).rounded_bl(px(bottom)).rounded_br(px(bottom));
            let width = Some(px(1.5).into());
            ring.style().border_widths = gpui::EdgesRefinement { top: width, right: width, bottom: width, left: width };
            ring
        };
        let grip = div()
            .absolute()
            .left(px(-4.8))
            .top(px(TITLE_TOP + (grid::ROW - grid::SMALL) / 2.))
            .invisible()
            .when(dragged, |d| d.visible())
            .when(self.drag.is_none(), |d| d.group_hover(group.clone(), |s| s.visible()))
            .child({
                let head = k.head;
                div().text_color(k.quiet).group_hover(title_group(section), move |s| s.text_color(head)).child(icon("grip").size(px(grid::SMALL)))
            });
        let slot = self.drag.map(|(_, slot)| slot);
        div()
            .id(SharedString::from(format!("section-{}", section.key())))
            .group(group)
            .relative()
            .flex()
            .flex_col()
            .when(dragged, |d| d.bg(k.raised.fill.solid()).rounded_tl(px(top)).rounded_tr(px(top)).rounded_bl(px(bottom)).rounded_br(px(bottom)))
            .child(track)
            .children(parts)
            .when(dragged, |d| d.child(ring()))
            .child(grip)
            .when(slot == Some(index) && !dragged, |d| d.child(line(true)))
            .when(slot == Some(count) && index + 1 == count && !dragged, |d| d.child(line(false)))
            .into_any_element()
    }

    /// Every section hidden: one quiet row that brings the menu back, so the card is never empty.
    fn customize(&self, look: &Look, cx: &mut Context<Self>) -> AnyElement {
        let at = Rc::new(Cell::new([0.; 4]));
        let menu_at = at.clone();
        div()
            .flex()
            .flex_col()
            .child(look.rule())
            .child(
                look.row("customize", "customize".into(), true)
                    .text_color(look.k.quiet)
                    .child(tracked(&at, &self.origin))
                    .child(look.slot(icon("customize").size(px(grid::GLYPH))))
                    .child(look.label(cadrega_i18n::t("shell.panel.customizeSummary")))
                    .on_click(cx.listener(move |view, _: &ClickEvent, _, cx| view.act(Act::Sections { at: menu_at.get() }, cx))),
            )
            .into_any_element()
    }

    /// A pull request's row (Codex's): its glyph (whose colours say merged, checks passed), its
    /// title, at rest nothing on R but an alarm («conflitti», «check falliti»), which gives way to
    /// its «⋯» under the pointer; its number and state in the tooltip.
    fn pull_request(&self, look: &Look, pr: &data::Pr, index: usize, prefix: &'static str, cx: &mut Context<Self>) -> AnyElement {
        let group = SharedString::from(format!("{prefix}-{index}"));
        let (shape, color, dot) = pr_look(pull_request_visual(&pr.item.pull_request), &self.marks);
        let at = Rc::new(Cell::new([0.; 4]));
        let (url, menu_url, menu_at) = (pr.url.clone(), pr.url.clone(), at.clone());
        let alarm = pr.state.filter(|_| pr.alarm).map(|word| div().text_color(look.k.failed).child(word).into_any_element());
        let more = look.more("more").child(tracked(&at, &self.origin)).on_click(cx.listener(move |view, _: &ClickEvent, _, cx| {
            cx.stop_propagation();
            view.act(Act::PullRequestMenu { url: menu_url.clone(), at: menu_at.get() }, cx)
        }));
        let tip = match pr.state {
            Some(state) => format!("{}\n{state}", pr.tip),
            None => pr.tip.clone(),
        };
        look.row(group.clone(), group.clone(), true)
            .child(look.slot(pr_glyph(shape, color, dot, grid::MARK)))
            .child(look.label(&pr.title))
            .child(look.swap(group, alarm, more.into_any_element(), 6.))
            .tooltip(look.tip(tip))
            .on_click(cx.listener(move |view, _: &ClickEvent, _, cx| view.act(Act::PullRequest { url: url.clone() }, cx)))
            .into_any_element()
    }

    /// The project: its folder and «⋯», its branch with the uncommitted lines, the branch's
    /// pull requests under it, the chat it was forked from.
    fn project(&self, look: &Look, card: &Card, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let k = look.k;
        let at = Rc::new(Cell::new([0.; 4]));
        let menu_at = at.clone();
        let mut out = vec![
            div()
                .id("project")
                .flex()
                .items_center()
                .w_full()
                .h(px(grid::HEAD))
                .flex_none()
                .pl(px(grid::INSET))
                .pr(px(2.5))
                .rounded(px(look.row))
                .typeset(TITLE, look.t.font)
                .text_color(k.ink)
                .child(div().min_w_0().truncate().child(card.project.clone()))
                .child(div().flex_1())
                .child(look.more("project-more").child(tracked(&at, &self.origin)).on_click(cx.listener(move |view, _: &ClickEvent, _, cx| view.act(Act::Menu { at: menu_at.get() }, cx))))
                .into_any_element(),
        ];
        if let Some(branch) = &card.branch {
            // Nothing uncommitted: «pulito»; else the lines whole, in columns.
            let counts = if branch.clean() {
                div().text_color(k.quiet).child(cadrega_i18n::t("shell.panel.clean"))
            } else {
                let (added, deleted) = data::diff_words(branch.additions, branch.deletions);
                div().flex().gap(px(5.)).child(div().text_color(k.added).child(added)).child(div().text_color(k.deleted).child(deleted))
            };
            let sync = branch_sync(branch).map(|words| div().text_color(k.quiet).child(words));
            // Pressed, its menu of branches opens under it (branch_menu.rs), and the row stays lit.
            let open = self.branch_menu.is_some();
            let group = SharedString::from("branch");
            out.push(
                look.row("branch", group.clone(), true)
                    .when(open, |d| d.bg(k.hover))
                    .child(look.glyph("inline/act/diff", &group).when(open, |d| d.text_color(k.ink)))
                    .child(look.label(&branch.name))
                    .child(look.meta().children(sync).child(counts))
                    .on_click(cx.listener(|view, _: &ClickEvent, _, cx| view.toggle_branch_menu(cx)))
                    .into_any_element(),
            );
            if let Some(menu) = &self.branch_menu {
                out.push(self.branch_menu_view(look, menu, cx));
            }
        } else if card.git == data::Git::NoRepository {
            // A folder the core reads that is no repository: said, quieter, with no action.
            out.push(
                look.row("not-git", "not-git".into(), false)
                    .text_color(k.quiet)
                    .child(look.slot(icon("folder").size(px(grid::GLYPH))))
                    .child(look.label(cadrega_i18n::t("shell.panel.folderWithoutGit")))
                    .into_any_element(),
            );
        }
        out.extend(card.branch_prs.iter().enumerate().map(|(i, pr)| self.pull_request(look, pr, i, "branch-pr", cx)));
        out.extend(self.fork(look, card, cx));
        out
    }

    /// The branch menu under the branch row, pressed into the card (`well`): what is typed with
    /// its caret, a groove, the lines (the one under the keyboard lit) with their glyphs in the
    /// card's glyph column and their names at 42, what Git refused. No words on the right: the
    /// check and `origin/` say what «attuale» and «remoto» said.
    fn branch_menu_view(&self, look: &Look, menu: &BranchMenu, cx: &mut Context<Self>) -> AnyElement {
        let k = look.k;
        let entries = menu.entries();
        let caret = || div().flex_none().w(px(1.5)).h(px(15.)).bg(k.ink);
        let field = div()
            .flex()
            .items_center()
            .gap(px(grid::GAP))
            .h(px(32.))
            .px(px(5.))
            .child(look.slot(icon("search").size(px(grid::SMALL))).text_color(k.quiet))
            .child(
                div()
                    .flex()
                    .items_center()
                    .flex_1()
                    .min_w_0()
                    .when(menu.query.is_empty(), |d| d.child(caret()).child(div().truncate().text_color(k.quiet).child(cadrega_i18n::t("shell.panel.findOrCreateABranch"))))
                    .when(!menu.query.is_empty(), |d| d.child(div().truncate().text_color(k.ink).child(menu.query.clone())).child(caret())),
            );
        let groove = div().flex_none().mx(px(8.)).mt(px(3.)).mb(px(4.)).child(div().h(px(1.)).bg(k.rule)).child(div().h(px(1.)).when_some(k.rule_light, |d, light| d.bg(light)));
        // A line of words where the lines would be, at their labels' place.
        let said = |text: String, color: Hsla| div().flex().items_center().gap(px(grid::GAP)).min_h(px(grid::SUB)).mx(px(3.)).px(px(2.)).text_color(color).child(div().flex_none().w(px(grid::GLYPH_BOX))).child(div().min_w_0().flex_1().line_clamp(3).child(text));
        let mut body = div().flex().flex_col().child(field).child(groove);
        if menu.branches.is_none() {
            body = body.child(said(cadrega_i18n::t("shell.panel.readingBranches").into(), k.quiet));
        }
        let (hover, ink, head) = (k.hover, k.ink, k.head);
        body = body.children(entries.into_iter().take(branch_menu::SHOWN).enumerate().map(|(i, entry)| {
            let glyph = match &entry {
                Entry::Branch { current: true, .. } => "check",
                Entry::Branch { .. } => "branch",
                Entry::Create(_) => "plus",
            };
            let label = entry.label();
            let current = matches!(entry, Entry::Branch { current: true, .. });
            div()
                .id(("branch-entry", i))
                .flex()
                .items_center()
                .gap(px(grid::GAP))
                .h(px(grid::SUB))
                .mx(px(3.))
                .px(px(2.))
                .rounded(px(7.))
                .cursor_pointer()
                .text_color(if current { ink } else { head })
                .when(i == menu.highlight, |d| d.bg(hover))
                .hover(move |s| s.bg(hover))
                .child(look.slot(icon(glyph).size(px(grid::SMALL))))
                .child(div().min_w_0().flex_1().truncate().child(label))
                .on_click(cx.listener(move |view, _: &ClickEvent, _, cx| {
                    if !view.branch_menu.as_ref().is_some_and(|m| m.busy) {
                        view.choose_branch(entry.clone(), cx);
                    }
                }))
        }));
        if menu.branches.as_ref().is_some_and(|b| !b.all.is_empty()) && menu.entries().is_empty() {
            body = body.child(said(cadrega_i18n::t("shell.panel.noBranches").into(), k.quiet));
        }
        if menu.busy {
            body = body.child(said(cadrega_i18n::t("shell.panel.switchingBranches").into(), k.quiet));
        }
        if let Some(error) = &menu.error {
            body = body.child(said(error.clone(), k.failed));
        }
        surface(&k.well, look.t.corners).id("branch-menu").flex_none().mx(px(3.5)).mt(px(2.)).mb(px(6.)).py(px(4.)).typeset(META, look.t.font).child(body).into_any_element()
    }

    /// The chat as a fork: the title of the chat it was made from, which opens it (beside this
    /// one, with ⌘ in front); «Fork di «…»» and how many forks were made from this one in the
    /// tooltip.
    fn fork(&self, look: &Look, card: &Card, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let Some(fork) = &card.fork else { return Vec::new() };
        let group = SharedString::from("fork");
        let forks = match fork.forks {
            0 => None,
            1 => Some(cadrega_i18n::t("shell.panel.1Fork").to_string()),
            n => Some(cadrega_i18n::tf("shell.panel.forks", &[("n", &(n).to_string())])),
        };
        let row = match &fork.parent {
            Some((id, title)) => {
                let (id, title) = (id.clone(), title.clone());
                let tip = [Some(cadrega_i18n::tf("shell.panel.forkOf", &[("title", &(title).to_string())])), forks].into_iter().flatten().collect::<Vec<_>>().join("\n");
                look.row("fork", group.clone(), true)
                    .child(look.glyph("forkChat", &group))
                    .child(look.label(&title))
                    .tooltip(look.tip(tip))
                    .on_click(cx.listener(move |view, e: &ClickEvent, _, cx| view.act(Act::Chat { id: id.clone(), title: title.clone(), front: e.modifiers().platform }, cx)))
            }
            None => look
                .row("fork", group.clone(), false)
                .child(look.glyph("forkChat", &group))
                .child(look.label(if fork.of { "Fork" } else { cadrega_i18n::t("shell.panel.originalChat") }))
                .when_some(forks, |d, forks| d.tooltip(look.tip(forks))),
        };
        vec![row.into_any_element()]
    }

    /// «Piano»: the steps the agent keeps in this chat's run, while the plan is docked here, one
    /// line each; its «←» on the title takes it back to the chat.
    fn plan(&self, look: &Look, card: &Card, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let Some(plan) = &card.plan else { return Vec::new() };
        let folded = self.is_folded(Section::Plan);
        let group = title_group(Section::Plan);
        let dock = (!folded).then(|| {
            look.title_button("plan-dock", group.clone(), "moveLeft", grid::MARK, false)
                .tooltip(look.tip(cadrega_i18n::t("shell.panel.returnToChat")))
                .on_click(cx.listener(|view, _: &ClickEvent, _, cx| {
                    cx.stop_propagation();
                    view.act(Act::PlanToChat, cx)
                }))
                .into_any_element()
        });
        let mut out = vec![look.rule().into_any_element(), look.section("plan", group, cadrega_i18n::t("shell.panel.plan"), Some(plan.head.clone()), Some(folded), dock).on_click(Self::fold_on_click(Section::Plan, cx)).into_any_element()];
        if !folded {
            out.extend(plan.steps.iter().enumerate().map(|(i, step)| look.line(("step", i), format!("step-{i}").into(), step.mark, &step.text, false).tooltip(look.tip(step.text.clone())).into_any_element()));
        }
        out
    }

    /// «Obiettivo», as the plan: at rest only its milestones, a line each. Its «i» on the title
    /// opens the whole goal above them and the decisions under them; a milestone with a note (or a
    /// chat it stands for) opens them under its line, its chevron on R. Folded at rest once every
    /// milestone is done.
    fn work(&self, look: &Look, card: &Card, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let Some(work) = &card.work else { return Vec::new() };
        let k = look.k;
        let folded = self.is_folded(Section::Work);
        let group = title_group(Section::Work);
        let info = (!folded).then(|| {
            look.title_button("work-info", group.clone(), "info", grid::MARK, self.goal_open)
                .tooltip(look.tip(if self.goal_open { cadrega_i18n::t("shell.panel.hide") } else { cadrega_i18n::t("shell.panel.goalAndDecisions") }))
                .on_click(cx.listener(|view, _: &ClickEvent, _, cx| {
                    cx.stop_propagation();
                    view.toggle_goal();
                    cx.notify();
                }))
                .into_any_element()
        });
        let mut out = vec![look.rule().into_any_element(), look.section("work", group, cadrega_i18n::t("shell.panel.goal"), Some(work.head.clone()), Some(folded), info).on_click(Self::fold_on_click(Section::Work, cx)).into_any_element()];
        if folded {
            return out;
        }
        let under = grid::LABEL - look.pad;
        if self.goal_open {
            out.push(div().flex_none().px(px(grid::INSET)).pb(px(4.)).typeset(GOAL, look.t.font).text_color(k.ink).child(work.goal.clone()).into_any_element());
        }
        for (i, m) in work.milestones.iter().enumerate() {
            let group = SharedString::from(format!("milestone-{i}"));
            let chat = m.badge.as_ref().and_then(|b| b.chat.clone().map(|chat| (chat, b.title.clone().unwrap_or_else(|| m.title.clone()))));
            let opens = m.note.is_some() || chat.is_some();
            let open = opens && self.notes_open.contains(&i);
            let chevron = opens.then(|| {
                div()
                    .flex()
                    .flex_none()
                    .items_center()
                    .when(!open, |d| d.invisible().group_hover(group.clone(), |s| s.visible()))
                    .child(svg().path("icons/inline/act/chevron.svg").size(px(grid::CHEVRON)).flex_none().text_color(k.chevron).with_transformation(Transformation::rotate(gpui::percentage(if open { 0. } else { 0.75 }))))
            });
            let tip = match data::milestone_word(m) {
                Some((word, _)) => format!("{}\n{word}", m.title),
                None => m.title.clone(),
            };
            out.push(
                look.line(("milestone", i), group, m.mark, &m.title, opens)
                    .children(chevron)
                    .tooltip(look.tip(tip))
                    .when(opens, |d| {
                        d.on_click(cx.listener(move |view, _: &ClickEvent, _, cx| {
                            view.toggle_note(i);
                            cx.notify();
                        }))
                    })
                    .into_any_element(),
            );
            if open {
                let ink = k.ink;
                out.push(
                    div()
                        .flex()
                        .flex_col()
                        .flex_none()
                        .pl(px(under))
                        .pr(px(grid::INSET))
                        .pb(px(6.))
                        .typeset(META, look.t.font)
                        .text_color(k.quiet)
                        .children(m.note.clone().map(|note| div().child(note)))
                        .when_some(chat, |d, (chat, title)| {
                            d.child(div().flex().child(div().id(("open-chat", i)).cursor_pointer().hover(move |s| s.text_color(ink)).child(cadrega_i18n::t("shell.panel.openChat")).on_click(cx.listener(move |view, e: &ClickEvent, _, cx| {
                                view.act(Act::Chat { id: chat.clone(), title: title.clone(), front: e.modifiers().platform }, cx)
                            }))))
                        })
                        .into_any_element(),
                );
            }
        }
        if self.goal_open && !work.decisions.is_empty() {
            out.push(
                div()
                    .flex()
                    .flex_col()
                    .flex_none()
                    .gap(px(4.))
                    .pl(px(under))
                    .pr(px(grid::INSET))
                    .pb(px(8.))
                    .typeset(META, look.t.font)
                    .text_color(k.quiet)
                    .child(div().mb(px(2.)).text_color(k.head).child(cadrega_i18n::t("shell.panel.decisions")))
                    .children(work.decisions.iter().map(|d| div().line_clamp(3).child(d.clone())))
                    .into_any_element(),
            );
        }
        out
    }

    /// «Pull request»: those of other branches and other worktrees.
    fn pull_requests(&self, look: &Look, card: &Card, cx: &mut Context<Self>) -> Vec<AnyElement> {
        if card.other_prs.is_empty() {
            return Vec::new();
        }
        let folded = self.is_folded(Section::PullRequests);
        let mut out = vec![
            look.rule().into_any_element(),
            look.section("prs", title_group(Section::PullRequests), cadrega_i18n::t("shell.panel.pullRequests"), None, Some(folded), None).on_click(Self::fold_on_click(Section::PullRequests, cx)).into_any_element(),
        ];
        if !folded {
            out.extend(card.other_prs.iter().enumerate().map(|(i, pr)| self.pull_request(look, pr, i, "pr", cx)));
        }
        out
    }

    /// «Routine»: one row each, its name, when it starts next (short) and its switch; the whole
    /// sentence and how its last run went in the tooltip; a name in red after a failed run.
    fn routines(&self, look: &Look, card: &Card, cx: &mut Context<Self>) -> Vec<AnyElement> {
        if card.routines.is_empty() {
            return Vec::new();
        }
        let k = look.k;
        let mut out = vec![look.rule().into_any_element(), look.section("routines", title_group(Section::Routines), cadrega_i18n::t("shell.panel.routines"), None, None, None).into_any_element()];
        out.extend(card.routines.iter().enumerate().map(|(i, r)| {
            let group = SharedString::from(format!("routine-{i}"));
            let (id, enabled) = (r.id.clone(), r.enabled);
            let tip = match (r.enabled, r.outcome) {
                (true, Some(outcome)) => cadrega_i18n::tf("shell.panel.last", &[("value", &(r.words).to_string()), ("outcome", &(outcome).to_string())]),
                _ => r.words.clone(),
            };
            let name = if r.dot == Dot::Bad {
                k.failed
            } else if enabled {
                k.ink
            } else {
                k.head
            };
            let switch = div()
                .id("switch")
                .relative()
                .flex_none()
                .w(px(28.))
                .h(px(16.))
                .rounded(px(999.))
                .bg(if enabled { look.t.accent } else { k.ink.opacity(0.14) })
                .cursor_pointer()
                .child(div().absolute().top(px(2.)).left(px(if enabled { 14. } else { 2. })).size(px(12.)).rounded(px(6.)).bg(gpui::white()))
                .on_click(cx.listener(move |view, _: &ClickEvent, _, cx| view.act(Act::Routine { id: id.clone(), enable: !enabled }, cx)));
            let clock = if enabled { look.glyph("clock", &group) } else { look.slot(icon("clock").size(px(grid::GLYPH))).text_color(k.quiet).opacity(0.55) };
            look.row(("routine", i), group, false)
                .child(clock)
                .child(look.label(&r.name).text_color(name))
                .child(look.meta().gap(px(10.)).text_color(k.quiet).children(data::short_when(r)).child(switch))
                .tooltip(look.tip(tip))
                .into_any_element()
        }));
        out
    }

    /// «Server»: a row per port, its globe, its title and the port standing on the card
    /// (`raised`), which gives way to its stop under the pointer; the row opens the address in the
    /// chat's browser. Who started it and since when, and what it was told, in the tooltip.
    fn servers(&self, look: &Look, card: &Card, cx: &mut Context<Self>) -> Vec<AnyElement> {
        if card.servers.is_empty() {
            return Vec::new();
        }
        let k = look.k;
        let chip_surface = crate::kit::theme::Surface { radius: 7., ..k.raised.clone() };
        let mut out = vec![look.rule().into_any_element(), look.section("servers", title_group(Section::Servers), cadrega_i18n::t("shell.panel.servers"), None, None, None).into_any_element()];
        for (i, server) in card.servers.iter().enumerate() {
            for &port in &server.ports {
                let group = SharedString::from(format!("server-{i}-{port}"));
                let ink = k.ink;
                let chip = surface(&chip_surface, look.t.corners)
                    .flex()
                    .flex_none()
                    .items_center()
                    .h(px(22.))
                    .px(px(7.))
                    .text_color(k.head)
                    .group_hover(group.clone(), move |s| s.text_color(ink))
                    .child(format!(":{port}"))
                    .into_any_element();
                let resource = server.id.clone();
                let right = if server.stopping {
                    look.meta().child(chip)
                } else {
                    let stop = look.stop("stop").tooltip(look.tip(cadrega_i18n::t("shell.orchestra.stop"))).on_click(cx.listener(move |view, _: &ClickEvent, _, cx| {
                        cx.stop_propagation();
                        view.act(Act::Stop { resource: resource.clone() }, cx)
                    }));
                    look.swap(group.clone(), Some(chip), stop.into_any_element(), 7.)
                };
                let title = if server.stopping {
                    k.head
                } else if server.said.is_some() {
                    k.said
                } else {
                    k.ink
                };
                let tip = [Some(format!("localhost:{port}")), Some(server.words.clone()), server.said.clone()].into_iter().flatten().collect::<Vec<_>>().join("\n");
                let resource = server.id.clone();
                out.push(
                    look.row(SharedString::from(format!("server-{i}-{port}")), group.clone(), true)
                        .child(look.glyph("globe", &group))
                        .child(look.label(&server.title).text_color(title))
                        .child(right)
                        .tooltip(look.tip(tip))
                        .on_click(cx.listener(move |view, _: &ClickEvent, _, cx| view.act(Act::Server { resource: resource.clone(), port }, cx)))
                        .into_any_element(),
                );
            }
        }
        out
    }

    /// «Processi in background»: a command's row opens its terminal; what it costs on R (amber
    /// past its bounds, no dot), which gives way to its stop under the pointer.
    fn processes(&self, look: &Look, card: &Card, cx: &mut Context<Self>) -> Vec<AnyElement> {
        if card.processes.is_empty() {
            return Vec::new();
        }
        let k = look.k;
        let folded = self.is_folded(Section::Processes);
        let mut out = vec![
            look.rule().into_any_element(),
            look.section("processes", title_group(Section::Processes), cadrega_i18n::t("shell.panel.backgroundProcesses"), None, Some(folded), None).on_click(Self::fold_on_click(Section::Processes, cx)).into_any_element(),
        ];
        if folded {
            return out;
        }
        let shown = if self.all_processes { card.processes.len() } else { PROCESSES_SHOWN };
        out.extend(card.processes.iter().take(shown).enumerate().map(|(i, process)| {
            let group = SharedString::from(format!("process-{i}"));
            let (terminal, resource) = (process.terminal.clone(), process.id.clone());
            let usage = process.usage.clone().map(|usage| div().text_color(if process.heavy { k.heavy } else { k.usage }).child(usage).into_any_element());
            let right = if process.stopping {
                usage.map(|usage| look.meta().child(usage))
            } else {
                let stop = look.stop("stop").tooltip(look.tip(cadrega_i18n::t("shell.orchestra.stop"))).on_click(cx.listener(move |view, _: &ClickEvent, _, cx| {
                    cx.stop_propagation();
                    view.act(Act::Stop { resource: resource.clone() }, cx)
                }));
                Some(look.swap(group.clone(), usage, stop.into_any_element(), 7.))
            };
            look.row(group.clone(), group.clone(), terminal.is_some())
                .child(look.glyph("inline/act/terminal", &group))
                .child(look.label(&process.title).when(process.stopping, |d| d.text_color(k.head)))
                .children(right)
                .tooltip(look.tip(process.tip.clone()))
                .when_some(terminal, |d, id| d.on_click(cx.listener(move |view, _: &ClickEvent, _, cx| view.act(Act::Terminal { id: id.clone() }, cx))))
                .into_any_element()
        }));
        if card.processes.len() > PROCESSES_SHOWN {
            let label = if self.all_processes { cadrega_i18n::t("shell.composer.showLess").to_string() } else { cadrega_i18n::tf("shell.panel.showMore", &[("value", &(card.processes.len() - PROCESSES_SHOWN).to_string())]) };
            out.push(
                look.row("processes-more", "processes-more".into(), true)
                    .text_color(k.head)
                    .child(look.slot(div()))
                    .child(look.label(&label))
                    .on_click(cx.listener(|view, _: &ClickEvent, _, cx| view.toggle_processes_by_person(cx)))
                    .into_any_element(),
            );
        }
        out
    }

    /// «Orchestra»: the chats its agent started, a row each in the tree's order, each mark in its
    /// account's colour. No word says where one stands: its mark breathes while it works, dims
    /// once it is done, its title is red when it ended badly (amber when it asks); its words are
    /// its tooltip. Under the pointer one at work offers its stop on R. A row opens its chat
    /// beside this one (with ⌘ in front).
    fn assignments(&self, look: &Look, card: &Card, out: &mut Vec<AnyElement>, cx: &mut Context<Self>) {
        if card.jobs.planned > 0 && (out.is_empty() || !self.is_folded(Section::Orchestra)) {
            let alone = out.is_empty();
            if alone { out.push(look.rule().into_any_element()); }
            out.push(look.row("orchestra-away", "orchestra-away".into(), true)
                .child(look.glyph("codexRobot", &"orchestra-away".into()))
                .child(look.label(if alone { "Orchestra" } else { cadrega_i18n::t("shell.panel.onOtherComputers") }))
                .child(look.meta().child(card.jobs.planned.to_string()))
                .tooltip(look.tip(cadrega_i18n::t("shell.panel.openOrchestraAndJobsOn")))
                .on_click(cx.listener(|view, _: &ClickEvent, _, cx| view.act(Act::Agents, cx)))
                .into_any_element());
        }
        let jobs = &card.jobs.independent;
        let n = jobs.len();
        if n == 0 { return; }
        out.push(look.rule().into_any_element());
        let single = (n == 1).then(|| jobs[0].id.clone());
        let owner = card.chat.clone();
        let tip = if n == 1 { jobs[0].label.clone() } else { cadrega_i18n::t("shell.panel.chooseAJobToOpen").into() };
        out.push(look.section("assignments", "assignments".into(), if n == 1 { cadrega_i18n::t("shell.panel.delegatedJob") } else { cadrega_i18n::t("shell.panel.delegatedJobs") },
            Some(n.to_string()), (n > 1).then_some(!self.assignments_open), None)
            .cursor_pointer().tooltip(look.tip(tip))
            .on_click(cx.listener(move |view, _: &ClickEvent, _, cx| {
                if let Some(id) = &single { view.act(Act::Assignment { owner: owner.clone(), id: id.clone() }, cx); }
                else { view.assignments_open = !view.assignments_open; cx.notify(); }
            })).into_any_element());
        if n <= 1 || !self.assignments_open { return; }
        for job in jobs {
            let id = SharedString::from(format!("assignment-{}", job.id));
            let (owner, key) = (card.chat.clone(), job.id.clone());
            out.push(look.row(id.clone(), id.clone(), true)
                .child(look.glyph("codexSideChat", &id))
                .child(look.label(&job.label))
                .child(look.meta().text_color(look.k.quiet).child(job.state))
                .tooltip(look.tip(job.label.clone()))
                .on_click(cx.listener(move |view, _: &ClickEvent, _, cx| view.act(Act::Assignment { owner: owner.clone(), id: key.clone() }, cx)))
                .into_any_element());
        }
    }

    fn orchestra(&self, look: &Look, card: &Card, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let Some(orchestra) = card.orchestra.as_ref().filter(|o| !o.chats.is_empty()) else { return Vec::new() };
        let k = look.k;
        let folded = self.is_folded(Section::Orchestra);
        let still = crate::motion::reduced_cached();
        let mut out = vec![
            look.rule().into_any_element(),
            look.section("orchestra", title_group(Section::Orchestra), "Orchestra", None, Some(folded), None)
                .when(!orchestra.counts.is_empty(), |d| d.tooltip(look.tip(orchestra.counts.clone())))
                .on_click(Self::fold_on_click(Section::Orchestra, cx))
                .into_any_element(),
        ];
        if folded {
            return out;
        }
        let alpha = (!still).then(|| beat_opacity(self.beat_epoch.elapsed()));
        out.extend(orchestra.chats.iter().enumerate().map(|(i, chat)| {
            let group = SharedString::from(format!("started-{i}"));
            let color = look.account(chat.provider, chat.instance.as_deref(), &card.colors);
            let mark = look.slot(marks::mark(chat.provider, color, grid::MARK)).when(chat.done, |d| d.opacity(0.45));
            let mark = match alpha.filter(|_| chat.working) {
                Some(opacity) => mark.opacity(opacity),
                None => mark,
            }
            .into_any_element();
            let title = if chat.red {
                k.failed
            } else if chat.done {
                k.quiet
            } else if chat.amber {
                k.said
            } else {
                k.ink
            };
            let stop = chat.stop.clone().map(|subject| {
                let id = chat.id.clone();
                let stop = look.stop("stop").tooltip(look.tip(cadrega_i18n::t("shell.orchestra.stop"))).on_click(cx.listener(move |view, _: &ClickEvent, _, cx| {
                    cx.stop_propagation();
                    view.act(Act::StopChat { id: id.clone(), subject: subject.clone() }, cx)
                }));
                look.swap(group.clone(), None, stop.into_any_element(), 7.)
            });
            let (id, name) = (chat.id.clone(), chat.title.clone());
            look.row(("started", i), group.clone(), true)
                .pl(px(grid::INSET + 16. * chat.depth.min(4) as f32))
                .child(mark)
                .child(look.label(&chat.title).text_color(title))
                .children(stop)
                .when(!chat.word.is_empty(), |d| d.tooltip(look.tip(chat.word.clone())))
                .on_click(cx.listener(move |view, e: &ClickEvent, _, cx| view.act(Act::Chat { id: id.clone(), title: name.clone(), front: e.modifiers().platform }, cx)))
                .into_any_element()
        }));
        out
    }

    /// «Subagenti»: their marks in a row from the glyph column, each in its account's colour,
    /// those at work breathing (still while the chat rests), those that ended dimmed; «N in
    /// esecuzione» while some work. How many ended is the tooltip's.
    fn agents(&self, look: &Look, card: &Card, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let Some(agents) = &card.agents else { return Vec::new() };
        let live = agents.running > 0;
        let time = if live && !agents.rests && !crate::motion::reduced_cached() { self.beat_epoch.elapsed().as_secs_f64() * 1000. } else { 0. };
        let faces = div().flex().flex_none().items_center().gap(px(4.)).children(agents.faces.iter().filter_map(|face| {
            let image = agent_image(face, live, time, look.light, look.scale)?;
            Some(img(ImageSource::Render(image)).w(px(crate::timeline::worklog::avatar::width(&face.provider, grid::MARK))).h(px(grid::MARK)).flex_none().when(!live, |d| d.opacity(0.45)))
        }));
        let running = live.then(|| cadrega_i18n::tf("shell.panel.running", &[("value", &(agents.running).to_string())]));
        let tip = [running.clone(), (agents.finished > 0).then(|| data::done_words(agents.finished))].into_iter().flatten().collect::<Vec<_>>().join(" · ");
        vec![
            look.rule().into_any_element(),
            look.section("agents", title_group(Section::Agents), cadrega_i18n::t("shell.panel.subagents"), None, None, None).into_any_element(),
            look.row("agents-row", "agents-row".into(), true)
                .child(faces)
                .children(running.map(|words| look.label(&words)))
                .when(!tip.is_empty(), |d| d.tooltip(look.tip(tip)))
                .on_click(cx.listener(|view, _: &ClickEvent, _, cx| view.act(Act::Agents, cx)))
                .into_any_element(),
        ]
    }

    /// «Artefatti»: the chat's pictures and widgets in four places from the glyph column to R, the
    /// latest first, the fourth counting the rest; a picture opens the image viewer, a widget (a
    /// small poster, its title in the tooltip) the widget viewer; the title's «↗» the gallery.
    fn artifacts(&self, look: &Look, card: &Card, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let Some(artifacts) = &card.artifacts else { return Vec::new() };
        let k = look.k;
        let folded = self.is_folded(Section::Artifacts);
        let tool = artifacts.tool;
        let group = title_group(Section::Artifacts);
        let gallery = (!folded).then(|| {
            look.title_button("artifacts-all", group.clone(), "cxArrowUpRight", grid::SMALL, false)
                .tooltip(look.tip(cadrega_i18n::t("shell.panel.gallery")))
                .on_click(cx.listener(move |view, _: &ClickEvent, _, cx| {
                    cx.stop_propagation();
                    view.act(Act::Tool { tool }, cx)
                }))
                .into_any_element()
        });
        let mut out = vec![look.rule().into_any_element(), look.section("artifacts", group, cadrega_i18n::t("shell.menu.artifacts"), None, Some(folded), gallery).on_click(Self::fold_on_click(Section::Artifacts, cx)).into_any_element()];
        if folded {
            return out;
        }
        let rest = artifacts.count.saturating_sub(4);
        // Four columns from the glyph column to R, 6 apart.
        let side = ((self.width - 2. * look.pad - 2. * grid::INSET - 3. * 6.) / 4.).floor();
        let shown = artifacts.items.len();
        let (ink, accent) = (k.ink, look.t.accent);
        let strip = div()
            .flex()
            .flex_none()
            .gap(px(6.))
            .pt(px(1.))
            .px(px(grid::INSET))
            .pb(px(6.))
            .children(artifacts.items.iter().enumerate().map(|(i, item)| {
                let more = i == 3 && rest > 0;
                let act = artifact_act(item, more, tool);
                let (inner, title) = match item {
                    data::Artifact::Picture { id, .. } => match self.tiles.get(id) {
                        Some(image) => (img(ImageSource::Render(image.clone())).size_full().object_fit(ObjectFit::Cover).into_any_element(), None),
                        None => (div().into_any_element(), None),
                    },
                    // A widget: a small poster on the card's raised ground, no caption.
                    data::Artifact::Widget { title, .. } => {
                        let bar = |height: f32| div().w(px(4.)).h(px(height)).rounded(px(1.)).bg(accent.opacity(0.6));
                        let poster = div()
                            .absolute()
                            .inset_0()
                            .bg(k.raised.fill.solid())
                            .child(div().absolute().left(px(8.)).right(px(8.)).top(px(8.)).h(px(3.)).rounded(px(2.)).bg(ink.opacity(0.2)))
                            .child(div().absolute().left(px(8.)).w(gpui::relative(0.52)).top(px(15.)).h(px(2.)).rounded(px(1.)).bg(ink.opacity(0.1)))
                            .child(div().absolute().left(px(8.)).w(gpui::relative(0.36)).top(px(20.)).h(px(2.)).rounded(px(1.)).bg(ink.opacity(0.1)))
                            .child(div().absolute().right(px(8.)).top(px(15.)).h(px(14.)).flex().items_end().gap(px(2.)).child(bar(6.)).child(bar(11.)).child(bar(8.)).child(bar(14.)));
                        (poster.into_any_element(), Some(title.clone()))
                    }
                };
                div()
                    .id(("tile", i))
                    .relative()
                    .flex_none()
                    .w(px(side))
                    .h(px((side * 0.75).round()))
                    .rounded(px(grid::TILE))
                    .overflow_hidden()
                    .bg(k.tile)
                    .cursor_pointer()
                    .child(inner)
                    .when(more, |d| {
                        d.child(
                            div().absolute().inset_0().flex().items_center().justify_center().bg(gpui::black().opacity(0.55)).text_color(gpui::rgb(0xfcfcfc)).font_weight(gpui::FontWeight(500.)).tabular().child(format!("+{}", rest + 1)),
                        )
                    })
                    // Its hairline inside, a shade brighter under the pointer.
                    .child(div().absolute().inset_0().rounded(px(grid::TILE)).border_1().border_color(ink.opacity(0.07)).hover(move |s| s.border_color(ink.opacity(0.14))))
                    .when_some(title, |d, title| d.tooltip(look.tip(title)))
                    .on_click(cx.listener(move |view, _: &ClickEvent, _, cx| view.act(act.clone(), cx)))
            }))
            // The places still empty keep the strip's width.
            .children((shown..4).map(|_| div().flex_none().w(px(side))));
        out.push(strip.into_any_element());
        out
    }

    /// An installed app's section (activity/sections.tsx `AppsBlock`) shows its name as the title and its rows with their
    /// labels at 42 and their details on R, underlined under the pointer when they open a link.
    fn apps(&self, look: &Look, card: &Card, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let k = look.k;
        let mut out = Vec::new();
        for (a, app) in card.apps.iter().enumerate() {
            // The block's first title is its grip's; the others are titles only.
            let group: SharedString = if a == 0 { title_group(Section::Apps) } else { format!("title-apps-{a}").into() };
            out.push(look.rule().into_any_element());
            out.push(look.section(("app", a), group, &app.title, None, None, None).into_any_element());
            let sub = |id: ElementId, group: SharedString, link: bool| look.row(id, group, link).h(px(grid::SUB)).typeset(META, look.t.font).child(look.slot(div()));
            if let Some(note) = &app.note {
                out.push(sub(("app-note", a).into(), format!("app-note-{a}").into(), false).text_color(k.quiet).child(look.label(note)).into_any_element());
            }
            out.extend(app.rows.iter().enumerate().map(|(i, row)| {
                let group = SharedString::from(format!("app-row-{a}-{i}"));
                let link = row.url.is_some();
                let detail = row.detail.clone().map(|detail| look.meta().max_w(gpui::relative(0.45)).text_color(if row.warn { k.heavy } else { k.quiet }).child(div().truncate().child(detail)));
                let label = look.label(&row.label).when(link, |d| d.group_hover(group.clone(), |s| s.underline()));
                let base = sub(("app-row", a * 1000 + i).into(), group, link).child(label).children(detail);
                match row.url.clone() {
                    Some(url) => base.on_click(cx.listener(move |view, _: &ClickEvent, _, cx| view.act(Act::Link { url: url.clone() }, cx))).into_any_element(),
                    None => base.into_any_element(),
                }
            }));
        }
        out
    }
}

#[cfg(test)]
impl CardView {
    /// What it draws, for the checks.
    pub fn card(&self) -> &Card {
        &self.card
    }

    /// The sections as a frame would have laid them, for the checks of the drag.
    pub fn lay_blocks(&self, blocks: &[(Section, f32, f32)]) {
        *self.blocks.borrow_mut() = blocks.to_vec();
    }

    pub fn dragging(&self) -> Option<(Section, usize)> {
        self.drag
    }

    pub fn branch_menu(&self) -> Option<&BranchMenu> {
        self.branch_menu.as_ref()
    }

    /// The menu as if its branches had been read, for the checks of its keys.
    pub fn open_branch_menu_with(&mut self, branches: Branches) {
        self.branch_menu = Some(BranchMenu { branches: Some(branches), ..BranchMenu::default() });
    }

    /// Whether «Obiettivo»'s goal and decisions are open, for the checks of its «i».
    pub fn goal_open(&self) -> bool {
        self.goal_open
    }

    /// The sections as the last frame laid them.
    pub fn laid(&self) -> Vec<(Section, f32, f32)> {
        self.blocks.borrow().clone()
    }
}

#[cfg(test)]
mod c3_tests {
    use super::*;
    use gpui::{AppContext, TestAppContext};

    #[test]
    fn section_prefs_cache_avoids_rereading_disk_and_updates_on_save_or_invalidation() {
        let dir = std::env::temp_dir().join(format!("cadrega-riepilogo-prefs-cache-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("riepilogo-layout.json");
        store_cached_prefs(&path, None);

        let mut initial = SectionPrefs::default();
        initial.toggle(Section::Apps);
        initial.save(&path).unwrap();

        // First load reads disk and populates the in-memory cache.
        assert_eq!(load_cached_prefs(&path), initial);

        // Overwrite disk behind the cache's back: a second load returns the cached value
        // without re-reading disk.
        let mut on_disk = SectionPrefs::default();
        on_disk.toggle(Section::Plan);
        on_disk.save(&path).unwrap();
        assert_eq!(load_cached_prefs(&path), initial);

        // Saving through the cache updates the cached entry immediately.
        let mut saved = initial.clone();
        saved.toggle(Section::Agents);
        store_cached_prefs(&path, Some(&saved));
        assert_eq!(load_cached_prefs(&path), saved);

        // Invalidating the cache forces the next load to read the current file from disk.
        store_cached_prefs(&path, None);
        assert_eq!(load_cached_prefs(&path), on_disk);

        store_cached_prefs(&path, None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn subagents_on_one_provider_have_their_own_worklog_images() {
        for provider in ["claude", "codex", "opencode", "mistral"] {
            let avatar = |id: &str| data::AgentFace { id: id.into(), provider: provider.into(), tones: None };
            let first = agent_image(&avatar("e1"), true, 0., false, 2.).unwrap();
            let second = agent_image(&avatar("e2"), true, 0., false, 2.).unwrap();
            assert!(!Arc::ptr_eq(&first, &second), "{provider}");
            assert!(agent_image(&avatar("e1"), false, 0., true, 1.).is_some());
        }
    }

    #[test]
    fn breathing_marks_use_80ms_cadence_and_respect_reduce_motion_fold_and_prefs() {
        assert_eq!(BEAT_STEP, Duration::from_millis(80));
        assert!((beat_opacity(Duration::ZERO) - 1.0).abs() < 1e-5);
        assert!((beat_opacity(BEAT_CYCLE / 2) - 0.45).abs() < 1e-5);
        assert!((beat_opacity(BEAT_CYCLE) - 1.0).abs() < 1e-5);

        let mut cx = TestAppContext::single();
        cx.update(crate::app::init_test);
        let shell = cx.new(|cx| Shell::new(crate::helper::Helper::ready_for_test(), cx)).downgrade();
        let main: AnyWindowHandle = cx.add_window(|_, _| gpui::EmptyView).into();
        let theme = crate::kit::Theme::flat_dark();
        let card = Card {
            chat: "c".into(),
            cwd: "/w".into(),
            project: "w".into(),
            git: data::Git::Known,
            branch: None,
            work: None,
            plan: None,
            fork: None,
            branch_prs: Vec::new(),
            other_prs: Vec::new(),
            servers: Vec::new(),
            processes: Vec::new(),
            orchestra: None,
            jobs: Default::default(),
            agents: None,
            artifacts: None,
            routines: Vec::new(),
            media: None,
            apps: Vec::new(),
            colors: BTreeMap::new(),
        };
        let mut view = CardView::new(card.clone(), 1, 361., theme, Marks::dark(), shell, main);

        // Idle card: nothing breathes.
        assert!(!view.has_breathing_marks(&card, false));

        // Working Orchestra chat breathes unless Reduce Motion is on, folded, or hidden.
        let mut with_orchestra = card.clone();
        with_orchestra.orchestra = Some(data::Orchestra {
            counts: String::new(),
            chats: vec![data::Started {
                id: "s".into(),
                title: "S".into(),
                provider: "claude",
                instance: None,
                depth: 0,
                working: true,
                done: false,
                red: false,
                amber: false,
                word: String::new(),
                stop: None,
            }],
        });
        assert!(view.has_breathing_marks(&with_orchestra, false));
        assert!(!view.has_breathing_marks(&with_orchestra, true));
        view.fold(Section::Orchestra);
        assert!(!view.has_breathing_marks(&with_orchestra, false));
        view.fold(Section::Orchestra);
        view.prefs.toggle(Section::Orchestra);
        assert!(!view.has_breathing_marks(&with_orchestra, false));
        view.prefs.toggle(Section::Orchestra);

        // Live non-resting subagent breathes unless resting, Reduce Motion is on, or hidden.
        let mut with_agents = card.clone();
        with_agents.agents = Some(data::Agents {
            running: 1,
            finished: 0,
            faces: vec![data::AgentFace { id: "agent-1".into(), provider: "claude".into(), tones: None }],
            rests: false,
        });
        assert!(view.has_breathing_marks(&with_agents, false));
        assert!(!view.has_breathing_marks(&with_agents, true));
        with_agents.agents.as_mut().unwrap().rests = true;
        assert!(!view.has_breathing_marks(&with_agents, false));
        with_agents.agents.as_mut().unwrap().rests = false;
        view.prefs.toggle(Section::Agents);
        assert!(!view.has_breathing_marks(&with_agents, false));

        cx.quit();
    }
}
