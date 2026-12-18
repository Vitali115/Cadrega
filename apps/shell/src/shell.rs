//! The window: the chrome drawn here, the web content shown by its layers (docs/shell.md).
use crate::accessibility::Accessibility;
use crate::front::{ChatKey, Front};
use crate::helper::Helper;
use crate::panel::PanelChrome;
use crate::panel::browser::{NAV, PageInfo};
use crate::layout::{Frame, HEADER, View};
use crate::model::{CHAT_TAB, ChatPlace, Model, Panel, panel};
use crate::pano::{Command, FAN, Pano, RISE, SIDE_IN, Tap};
use crate::motion::Rect;
use crate::layout::Regions;
use cadrega_core_client::{Push, StreamEvent};
use futures::StreamExt;
use crate::protocol::{FromHelper, Request, SurfaceQuery, ToHelper};
use crate::refresh::HighRate;
use crate::residency::Residency;
use crate::surfaces::{Place, Surfaces, key_code, send_edit};
use crate::kit::Theme;
use crate::switch::{Bounce, COMMIT, Decision, FLICK, Gesture, HOLD, Owner, Pending, Scroll, Switch, drag_offset};
use cocoa::base::id;
use gpui::{
    App, Bounds, Context, CursorStyle, ElementInputHandler, EntityInputHandler, FocusHandle, Focusable, KeyDownEvent, MouseButton, MouseDownEvent,
    MouseMoveEvent, MouseUpEvent, Pixels, ScrollDelta, ScrollWheelEvent, UTF16Selection, Window, canvas, div, point, prelude::*, px, size,
};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use serde_json::json;
use std::ops::Range;
use std::time::{Duration, Instant};

/// `--bench`: a child of this module, so it drives the window's state without making it public.
#[path = "bench.rs"]
pub mod bench;

/// A new chat the Panoramica's "+" made: its page's id ("new:<n>") and the project it
/// started in (the sidebar's new chat folder then; its page may choose another).
#[derive(Clone, Debug, PartialEq)]
pub struct Draft {
    pub id: String,
    pub directory: String,
}

/// A drag on a handle: what it resizes, where it began, the width then.
#[derive(Clone)]
pub(crate) enum Resize {
    Sidebar { x0: f32, w0: f32 },
    Panel { x0: f32, w0: f32, swapped: bool },
    Remote { owner: ChatKey, x0: f32, w0: f32, width: f32 },
}

struct SurfaceTimer {
    due: Instant,
    policy_due: Option<Instant>,
    closable_tabs: &'static [cadrega_core_client::TabKind],
    _task: gpui::Task<()>,
}

pub struct Shell {
    pub helper: std::sync::Arc<Helper>,
    /// The core's address and token, once the helper has said them.
    pub core: Option<(String, String)>,
    /// What the core says, read and kept up to date over its event stream.
    pub model: Option<Model>,
    pub surfaces: Surfaces,
    /// What a screen reader reads of the window, registered each frame (accessibility.rs).
    pub accessibility: Accessibility<Shell>,
    /// What the checks asked the helper (`--a11y`), by reference.
    pub checks: std::collections::HashMap<u64, serde_json::Value>,
    pub theme: Theme,
    pub frame: Frame,
    /// What is in front: a chat of this Mac or of a paired Computer, or a new chat's page
    /// (front.rs).
    pub current: crate::front::Front,
    pub(crate) launch: crate::launcher::Visit,
    /// The chats the switch walks sideways, in the moveset's order (the sidebar's list as it
    /// shows, `Model::moveset_order`).
    pub order: Vec<crate::front::ChatKey>,
    /// The chats with a reason to stay live beyond being recent (active ones).
    pub active: Vec<crate::front::ChatKey>,
    /// The Panoramica's spaces, which its bar shows and up and down walk (sidebar/merged.rs).
    pub spaces: Vec<crate::front::Front>,
    /// Return points for switching axes. An inactive visit never becomes the vertical
    /// return point, and making a draft never displaces the last real chat.
    pano_indexed: Option<Front>,
    pano_chat: Option<ChatKey>,
    /// The new chats the Panoramica's "+" made, in the order made: each a space until it is
    /// closed or a chat starts in it.
    pub drafts: Vec<Draft>,
    /// When each chat was last in front, this launch (ms since the epoch): which chat of a
    /// project a step of the walk brings in.
    pub(crate) seen: std::collections::HashMap<crate::front::ChatKey, f64>,
    pub(crate) residency: Residency,
    pub(crate) switch: Option<Switch>,
    pub(crate) pending: Option<Pending>,
    /// The window's copy of the core's workspace (workspace.rs), and without a core (a fixture)
    /// the revisions the window makes itself.
    pub(crate) workspace: crate::workspace::WorkspaceReplica,
    pub(crate) workspace_revision: u64,
    pub(crate) closing_tabs: Vec<crate::workspace::ClosingTab>,
    /// When the maps kept by chat and by tab were last pruned (`prune`).
    pruned: Option<Instant>,
    /// The way the last switch went (1 →, -1 ←): the chats ahead of it are read ahead more.
    walk_dir: f32,
    /// The chat a step of the walk is bringing in front (two fingers, the keys), until it is.
    walked: Option<crate::front::ChatKey>,
    pub(crate) reads: crate::front::ReadHistory,
    /// The chats last rested on (all their tabs opened, `keep_tabs`), the latest first: two.
    rested: Vec<crate::front::ChatKey>,
    gesture: Option<Gesture>,
    /// Where the chat in front sits, under the fingers.
    held: f32,
    /// Once released, the spring owns the offset until the chat is home.
    bounce: Option<Bounce>,
    /// What the window showed when its popovers opened (chrome.rs): they close when it changes.
    stage: Option<Stage>,
    /// How far, in points, the Panoramica's windows of the chat in front are from home at its
    /// fullest (`pano_windows`): on the way back they are home once that times its progress is
    /// under half a point.
    pano_reach: f32,
    pub(crate) resizing: Option<Resize>,
    /// The Panoramica, while it is open or moving.
    pano: Option<Pano>,
    pano_probe: Option<pano_measure::Probe>,
    /// Only the shielded cold-retirement scene holds a selected reader before its first frame.
    pub(crate) p3_hold: Option<(Front, Instant)>,
    field_choice: field_choice::Choices,
    /// The current column was present in the last drawing with positive opacity.
    field_visible: bool,
    pub(crate) command: Command,
    /// Two fingers in the Panoramica, or with ⌘: their travel, the axis once decided, whether
    /// this gesture has done its move, and when it last moved (`pano::Wheel`).
    pano_drag: Option<crate::pano::Wheel>,
    /// The way the last step up or down in the Panoramica went: its spaces are read ahead that
    /// way first (`pano_ahead`).
    pano_dir: f32,
    /// Browser pages' titles, addresses and history, by surface.
    pub pages: std::collections::HashMap<String, PageInfo>,
    /// The browser pages the agent is on now, by page id (`browser.agent`): their tabs show its mark.
    pub agent_pages: std::collections::HashSet<String>,
    /// The favicons of pages no longer kept (`prune`), until the next frame gives their tiles
    /// back: GPUI frees a picture's place in the window's atlas only when told.
    favicons_gone: Vec<std::sync::Arc<gpui::RenderImage>>,
    /// The panel's chrome and the Panoramica's bar (panel/).
    pub panel: PanelChrome,
    /// The window's island of notices at the top centre (notch.rs).
    pub notch: crate::notch::Notch,
    /// Voce & Chiamate 3.5: the window's call layer (call.rs).
    pub call: crate::call::CallLayer,
    /// When the chat in front came to rest (nothing moving), for the tabs read ahead.
    rested_at: Option<Instant>,
    /// A single cancellable wake for the nearest surface residency deadline.
    surface_timer: Option<SurfaceTimer>,
    /// Read-ahead from the last real placement, including while the display link is stopped.
    last_tabs_ahead: Option<Vec<String>>,
    /// Whether the person can see the window (sight.rs), once it is watched; what the
    /// helper was last told of it.
    pub(crate) sight: Option<bool>,
    pub(crate) sight_told: Option<bool>,
    /// When the surfaces' net looks again (surface_watch.rs), if it asked to.
    net_due: Option<Instant>,
    /// The sidebar's width while its edge is dragged: local until let go, then one op.
    sidebar_width: Option<f32>,
    /// The panel's width while its divider is dragged: local until let go, then one op.
    pub(crate) panel_width: Option<f32>,
    /// While a handle is held, the composers' pages keep the layout of the press (drag_freeze.rs).
    pub(crate) drag_freeze: crate::drag_freeze::Freeze,
    /// This frame's word on presenting with the window's layers, decided once at its end.
    pub(crate) present_layers: crate::drag_freeze::PresentLayers,
    /// Tabs in the order they were last in front, the most recent first: the panel's
    /// surfaces kept open beyond those in front.
    tabs_seen: Vec<String>,
    /// The surface a pressed pointer belongs to, until it is let go.
    pub(crate) pointer_surface: Option<(String, u64)>,
    /// A popover was open when the pointer was last pressed: that press closed it, and a click
    /// on nothing it ends is not one that opens the Panoramica (`EmptyClick`).
    pub(crate) popover_at_press: bool,
    /// The window was already in front when the pointer was last pressed (a press that brings it
    /// in front is that, not a click on what is under it).
    pub(crate) active_at_press: bool,
    /// A press on the sidebar's room below its rows, while it may still be a click on nothing.
    pub(crate) empty_down: Option<(gpui::Point<Pixels>, Instant)>,
    /// The surface with the keyboard before a press in the diff card's preview took it
    /// (None: no page had it), given back when the preview closes (shell/timeline.rs).
    /// The surface of a message edited in place, while it is open (shell/timeline.rs): its
    /// name only, no page is opened for it (shell/native_islands.rs draws it).
    pub(crate) edit_island: Option<String>,
    /// The editor of a message edited in place and the diff card's preview, drawn natively.
    pub(crate) native_islands: native_islands::NativeIslands,
    /// The window's pages an agent showed, their one owner (timeline/islands.rs `Pages`), and
    /// the timelines this frame shows, with whether their list is drawn (shell/timeline.rs).
    pub(crate) island_pages: crate::timeline::islands::Pages,
    /// The pages an agent showed that were closed and that the helper has not said gone yet
    /// (`surface.closed`), by their id with its generation: their places are not free yet. The
    /// Widget panel viewer's page among them, until the overlay's page removed its frame.
    pub(crate) island_closing: std::collections::HashSet<String>,
    pub(crate) island_hosts: Vec<(gpui::Entity<crate::timeline::native::NativeTimeline>, bool)>,
    /// Whose two fingers over the native timeline are: an island's page (its id), the list
    /// (None in it), or undecided until they first move (the island, what was held back).
    pub(crate) island_wheel: Option<(Option<String>, Vec<crate::switch::Scroll>)>,
    /// The surface under the pointer, for its cursor.
    hovered: Option<String>,
    /// The sidebar, the rail, the titlebar's tools and their cards and menus (sidebar/).
    pub sidebar: crate::sidebar::Sidebar,
    /// The chat's header in the titlebar's row (header.rs).
    pub header: crate::header::Header,
    /// A Bot's panel beside its chat (bot.rs), the chat floating over a tool (floating.rs),
    /// the deck of the agents' pages over the window (deck.rs).
    pub(crate) bot: crate::bot::BotPanel,
    pub(crate) references: crate::references::Visits,
    pub(crate) floating: crate::floating::Floating,
    pub(crate) deck: crate::deck::Deck,
    /// The native deck's state (pip/, CADREGA_NATIVE_PIP): empty while the switch is off.
    pub(crate) pip: crate::pip::Pip,
    /// Settings, open over the window, at a section ("" for where it opens).
    pub settings: Option<String>,
    onboarding_checked: bool,
    pub(crate) cli_versions: std::rc::Rc<Vec<crate::composer::picker::model::CliVersionHint>>,
    /// Recomputed only by the front timeline actually drawn in this frame.
    diff_in_use: bool,
    /// A window-wide layer of the overlay surface: `{kind, args}` as surfaceOverlaySchema.
    pub overlay: Option<serde_json::Value>,
    /// The scene the keyboard was last settled for, and its owner then (keyboard.rs): what tells
    /// a change, not who has the keyboard, which is worked out each time.
    /// Who has the keyboard (keyboard.rs): only the last press is kept, the owner is worked out.
    pub(crate) keyboard: crate::keyboard::Keyboard,
    /// The surfaces' names of the chat in front, made again only when it changes.
    pub(crate) keyboard_names: crate::keyboard::Names,
    /// The window's own focus, set when the keyboard's owner changes.
    pub(crate) keyboard_follow: crate::keyboard::Follow,
    /// The identity given to the overlay's last layer (`show_overlay`): a close names it.
    pub(crate) overlay_layer: u64,
    /// The layer drawn natively while `overlay` names one of its kinds (overlay/mod.rs).
    pub(crate) native_overlay: overlay::Native,
    /// Surface pictures that arrived, by surface, for `--shot`.
    pub captured: std::collections::HashMap<String, (String, bool)>,
    /// What the theme was last built from: the appearance, the style and the window's own
    /// light or dark, so it is built again only when one of them changes.
    styled: Option<(Option<cadrega_core_client::Appearance>, Option<cadrega_core_client::StyleDoc>, gpui::WindowAppearance)>,
    /// Counted up each time the theme is built again: what the timeline keys its look on.
    pub(crate) style_rev: u64,
    /// The style in use (`model.style`) as a page's context says it (`surfaceContextSchema.style`),
    /// serialized when the theme is built again (`restyle`), not each frame: null for none (Flat).
    window_style: serde_json::Value,
    /// The look of Settings › Appearance in use (`model.appearance`: palette, font, glass) as a page's
    /// context says it (`surfaceContextSchema.appearance`), serialized with the style: null for none.
    window_appearance: serde_json::Value,
    /// Settings › Appearance and the style in use as this Mac saved them (`SavedLook`), read before
    /// the window opened (main.rs): the theme's until the core has said its own (`restyle`).
    saved_look: Option<SavedLook>,
    /// The chat in front as last told to the helper.
    told_front: Option<String>,
    /// The window's light or dark and its style's materials, for the browser's own pages
    /// (`browser.theme`), and whether the helper has heard them as they are.
    browser_theme: Option<serde_json::Value>,
    pub(crate) told_theme: bool,
    /// The window's frame and scale as last told to the helper, whether it was in front, and
    /// whether a live resize or a full-screen change was in course (`moving`).
    pub(crate) told: Option<(f32, f32, f32, f32, f32, bool, bool)>,
    /// A live resize or a full-screen change of the window in course, as AppKit says it
    /// (sight.rs `watch_motion`): the deck stays aside through it.
    moving: crate::sight::Moving,
    rate: Option<HighRate>,
    pub(crate) quick_until: Option<Instant>,
    /// Whether the display's high rate is asked for (`rate`, where the window has a view to ask
    /// it of): on while something moves and until `quick_until`.
    pub(crate) quick_on: bool,
    /// The one wake that lets the high rate go at `quick_until`, and the end it was armed for:
    /// past a motion no frame is drawn only to keep the rate (`keep_rate`).
    quick_wake: Option<(Instant, gpui::Task<()>)>,
    /// The app's zoom level, as Chromium keeps it for the app's pages (zoom.rs): the chrome
    /// is drawn at its factor too.
    pub zoom: f32,
    /// The tip shown on a control of the chrome, or waiting to (tips.rs).
    pub(crate) tips: crate::tips::Tips,
    /// The Bots' faces while they move (faces.rs).
    pub(crate) faces: crate::faces::LiveFaces,
    pub focus: FocusHandle,
    /// Held while a page has the keyboard.
    pub(crate) surface_focus: FocusHandle,
    /// Its moves and frames recorded, under `--bench`.
    pub bench: Option<bench::Bench>,
    /// Native drags over the window and from it (dnd.rs).
    pub dnd: crate::dnd::Dnd,
    /// The pinch on the trackpad, with the app page it began over (pinch.rs).
    pub pinch: crate::pinch::Gesture,
    /// The chat's column with a native timeline and its footer apart (column.rs).
    pub(crate) composer: crate::composer::host::Host,
    pub(crate) column: crate::column::Column,
    /// The native timeline, behind CADREGA_NATIVE_TIMELINE=1 (shell/timeline.rs).
    pub(crate) native: Option<gpui::Entity<crate::timeline::native::NativeTimeline>>,
    /// The side chat in a `chat` tab, natively: its own timeline and composer (side.rs).
    pub(crate) side: crate::side::Side,
    /// The search open in each pane's chat (⌘F) and the zoom's readout (find.rs).
    pub(crate) find: crate::find::Finds,
    /// The paired Computers' chats: their rows and their native readers (paired.rs).
    pub(crate) paired: crate::paired::Paired,
    /// The paired Computers' helpers running in this window, and their clients (P1a).
    pub(crate) computers: crate::computer_helpers::Computers,
    /// Each chat's picture of its native timeline, for where its column is scaled
    /// (timeline/pictures.rs).
    pub(crate) pictures: Option<std::rc::Rc<std::cell::RefCell<crate::timeline::pictures::Book<ChatKey>>>>,
    /// Each chat's picture, kept on the GPU (the book says what it shows).
    pub(crate) timeline_kept: std::collections::HashMap<crate::front::ChatKey, gpui::KeptPicture>,
    /// The chats' headers as the Panoramica's windows draw them, kept on the GPU at home size
    /// (header/pictures.rs).
    pub(crate) header_pictures: std::cell::RefCell<crate::header::pictures::HeaderPictures>,
    /// The chrome between the Bots' places and the sidebar put away or shown (chrome_motion.rs),
    /// and this frame of it while it moves.
    pub(crate) chrome_motion: crate::chrome_motion::ChromeMotion,
    pub(crate) chrome_now: Option<crate::chrome_motion::Now>,
    /// When the chrome's motion began, this frame and the one it ends in (the frame-by-frame dump).
    pub(crate) chrome_since: Option<Instant>,
    /// This installation's Connect broker and what it says of the paired Computers (broker/), in the
    /// main window in native-timeline mode only.
    pub(crate) broker: Option<crate::broker::Broker>,
    /// What a fixture's broker said of the paired Computers (fixture.rs `broker`): the list's
    /// paired Computers when no broker runs (`computer_entries`).
    pub(crate) staged_computers: crate::broker::model::Computers,
}

mod field_choice;
mod tab_life;
pub(crate) mod pano_measure;
pub(crate) mod reading;
/// The native timeline's place in the window (CADREGA_NATIVE_TIMELINE=1).
pub(crate) mod timeline;
/// A crossing's chats drawn one over the other, each whole: ground, timeline, composer.
pub(crate) mod layers;
/// The native timeline's own islands: a message edited in place, the diff card's preview.
pub(crate) mod native_islands;
/// The window-wide layers drawn natively: ⌘K, the image viewer, the common dialogs.
#[path = "overlay/mod.rs"]
pub(crate) mod overlay;

pub(crate) fn chat_surface(conversation: &str) -> String {
    format!("chat:{conversation}")
}

pub(crate) fn tab_surface(tab: &str) -> String {
    format!("tab:{tab}")
}

/// A browser tab's page in the browser host, if it has one: its live page, or, for a tab
/// saved with an address (the core forgets pages across restarts and keeps where they
/// were), a page opened again under the tab's own id. A new tab has none yet.
pub(crate) fn browser_page(tab: &cadrega_core_client::WorkspaceTab) -> Option<String> {
    if !matches!(tab.kind, cadrega_core_client::TabKind::Browser) {
        return None;
    }
    let browser = tab.browser.as_ref()?;
    browser.tab_id.clone().or_else(|| browser.url.as_ref().map(|_| tab.id.clone()))
}

/// The new chats' spaces ("new:<n>") the workspace names and this window does not have: what an
/// earlier run of this window left, to be taken away with their tabs (`forget_lost_spaces`).
///
/// `away`: this window is on another Computer, and then none is lost. The workspace is that
/// Computer's, and the spaces this window does not have are the ones its own window has open
/// now: until 2026-11-21 the window took them away, tabs and all, at every bootstrap, so each
/// time its session came back (found in the reading of that night's crash, first in GPT-6.2
/// Astra's list). A window on another Computer never decides by itself what is lost there
/// (docs/connect.md, «Cosa una finestra su un altro Computer scrive nel suo workspace»).
pub(crate) fn lost_spaces(doc: &cadrega_core_client::WorkspaceState, drafts: &[Draft], away: bool) -> std::collections::BTreeSet<String> {
    if away {
        return Default::default();
    }
    let owners = doc.tabs.iter().filter_map(|t| t.owner.as_deref()).chain(doc.layouts.iter().flat_map(|l| l.keys().map(String::as_str)));
    owners.filter(|o| o.starts_with("new:") && !drafts.iter().any(|d| d.id == *o)).map(String::from).collect()
}

/// What a tab's surface is in a window on another Computer, from the tab as that Computer's
/// workspace has it (`away_wants`).
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum TabSurface {
    /// None: a side chat, drawn natively (side.rs).
    Native,
    /// None: a browser page of the Computer this window is on. In such a window no browser tab
    /// is ever a page of this Mac's browser (docs/connect.md, «Le schede del browser di un
    /// Computer»): its helper opens none, and the window says where the page is
    /// (panel/browser.rs `away_notice`).
    Away,
    /// A page of the app's: a tool, a file, a new browser tab's home.
    App { owner: String },
}

/// What a tab's surface is in a window on another Computer (`TabSurface`). `side`: a side chat
/// drawn natively. A browser tab is never a page of this Mac's browser there: one that has a
/// page, or remembers an address, is that Computer's (`Away`), and one that has neither is the
/// app's own page for a new tab. Nothing is opened in this Mac's browser from there, whatever
/// the row holds: the one rule that stands for a page of this Mac's given to a tab of the
/// Computer's, taken from it, closed or moved, none of which can happen.
///
/// Only such a window asks this (`ensure_tab_of`): a window of this Mac's runs the main line's
/// own functions (`TabWindow`).
pub(crate) fn away_wants(tab: &cadrega_core_client::WorkspaceTab, conversation: &str, side: bool) -> TabSurface {
    if side {
        return TabSurface::Native;
    }
    if matches!(tab.kind, cadrega_core_client::TabKind::Browser) && browser_page(tab).is_some() {
        return TabSurface::Away;
    }
    TabSurface::App { owner: tab.owner.clone().unwrap_or_else(|| conversation.to_string()) }
}

/// In a window on another Computer: one id, one decision a frame. Which row decides the
/// surface of a tab, or none.
///
/// A tab's surface is named by the tab's id, and the workspace can hold two rows of one id: in
/// one chat's panel (two helpers once published to one core; one publisher is enough), or in
/// two chats' panels (a terminal in one chat and a browser page in another). A frame meets
/// each of those rows (the tab in front, the tabs kept ready, the chats near made ready for a
/// swipe), and each asked the surface for itself: closed and opened in turn, twice a frame,
/// 7,359 times in half a minute in the window the MacBook had open on the Mac mini
/// (2026-11-21). So there, whoever asks, in one frame the surface of an id is decided from
/// ONE row:
/// - within a chat's panel, the first row of the id as the panel orders its tabs (the pinned,
///   then its own): the row the model finds when it looks for a tab by its id;
/// - between chats' panels, the row of the chat IN FRONT, if it has one of the id;
/// - among the chats not in front, when the one in front has none (two chats near, both made
///   ready, share the id), the first row that asks in the frame (`Surfaces::claim`).
/// A row that is not that one leaves the surface as it is (`None`): not opened, not closed. It
/// has it when its chat comes in front. A pinned tab is one row in every panel.
///
/// Not asked in a window of this Mac's (`ensure_tab_of`): there the main line's function is
/// asked for every row, and the brake holds what that comes to. The model (model.rs `panel`:
/// the tabs listed, the one in front, the one before a tab that closes) reads every row in
/// both.
pub(crate) fn surface_row(surfaces: &mut Surfaces, doc: &cadrega_core_client::WorkspaceState, front: &str, conversation: &str, tab: &cadrega_core_client::WorkspaceTab) -> Option<cadrega_core_client::WorkspaceTab> {
    let rows = || doc.tabs.iter().filter(|t| t.id == tab.id);
    let pinned = rows().find(|t| t.pinned.unwrap_or(false));
    // The first row of the id in a chat's panel, as the panel orders its tabs.
    let first = |chat: &str| pinned.or_else(|| rows().find(|t| t.owner.as_deref() == Some(chat)));
    // A tab the document does not have (not yet, or no more) decides for itself, as given.
    let mine = first(conversation).unwrap_or(tab);
    if conversation != front && (first(front).is_some_and(|theirs| theirs != mine) || !surfaces.claim(&tab_surface(&mine.id), mine)) {
        return None;
    }
    Some(mine.clone())
}

/// The browser host's page a tab has in this Mac's browser, and the address it opens at if the
/// host does not have it: the page the workspace names, or the one its row is opening (under
/// the tab's own id). The MODEL's answer, as it always was, whatever the tab has become since
/// (a row's address left for a tab that became a tool is still that tab's page to close with
/// it); what the tab's SURFACE is, is another question (`ensure_tab_of`). None in a window on
/// another Computer (`away`): no page of this Mac's is ever a tab's there.
pub(crate) fn page_of(tab: &cadrega_core_client::WorkspaceTab, opening: Option<&str>, away: bool) -> Option<(String, Option<String>)> {
    if away {
        return None;
    }
    if let Some(page) = browser_page(tab) {
        return Some((page, tab.browser.as_ref().and_then(|b| b.url.clone())));
    }
    opening.map(|url| (tab.id.clone(), Some(url.to_string())))
}

/// A window of this Mac's, as far as a tab's surface goes: the parts of `Shell` the main line's
/// functions read and change, under `Shell`'s own names, so that those functions are here
/// LETTER FOR LETTER as c809cb2b has them. `ensure_tab`, `open_tab` and `tab_page` below are
/// not written again and shown to be equivalent: they are the main line's text, and
/// baseline.rs compares them with the commit's (`the_window_s_functions_are_the_main_line_s`).
/// Whoever means to change them changes the main line's behaviour on purpose: that commit
/// takes the comparison and the `baseline_c809cb2b*` copies away, and says so (docs/shell.md).
pub(crate) struct TabWindow<'a> {
    pub(crate) surfaces: &'a mut Surfaces,
    pub(crate) helper: &'a Helper,
    pub(crate) panel: TabPanel<'a>,
    /// Whether side chats are drawn natively (`Shell::column`'s `on`).
    pub(crate) column: bool,
}
pub(crate) struct TabPanel<'a> {
    pub(crate) browser: &'a mut crate::panel::browser::BrowserState,
}

impl TabWindow<'_> {
    pub(crate) fn side_chat_of(&self, tab: &cadrega_core_client::WorkspaceTab) -> Option<String> {
        crate::side::side_chat(self.column, tab)
    }

    /// A tab's surface: a browser tab is the browser host's page; any other is the app's.
    fn open_tab(&mut self, tab: &cadrega_core_client::WorkspaceTab, conversation: &str, size: (f32, f32)) {
        let id = tab_surface(&tab.id);
        if crate::switches::shell_debug().is_some() {
            eprintln!("open tab {id}: {:?} {:?}", tab.kind, tab.browser);
        }
        match (&tab.kind, self.tab_page(tab)) {
            // Its page is closing: the tab goes with it (`close_tabs`), it is not opened again.
            (cadrega_core_client::TabKind::Browser, Some((browser, _))) if self.panel.browser.closing(&browser) => {}
            (cadrega_core_client::TabKind::Browser, Some((browser, url))) => {
                let owner = tab.browser.as_ref().map_or(conversation.to_string(), |b| b.conversation_id.clone());
                self.surfaces.open_browser(&self.helper, &id, &browser, &owner, url, size);
            }
            _ => {
                let owner = tab.owner.clone().unwrap_or_else(|| conversation.to_string());
                self.surfaces.open(&self.helper, &id, SurfaceQuery::Tab { tab: tab.id.clone(), conversation: owner }, size);
            }
        }
    }

    /// The browser host's page a browser tab shows, and the address it opens at if the host
    /// does not have it: the tab's own page, or one its native row is opening for a new tab
    /// (under the tab's own id, which the core then gives it, `syncBrowser`).
    pub(crate) fn tab_page(&self, tab: &cadrega_core_client::WorkspaceTab) -> Option<(String, Option<String>)> {
        if let Some(page) = browser_page(tab) {
            return Some((page, tab.browser.as_ref().and_then(|b| b.url.clone())));
        }
        self.panel.browser.opening(&tab.id).map(|url| (tab.id.clone(), Some(url.to_string())))
    }

    /// A tab's surface open, showing what the tab is now: a new browser tab's home gives way
    /// to the page opened in it (from its home, by an agent, by its row), and a page to the
    /// one that took its place, as the web build's view of the tab follows its page.
    fn ensure_tab(&mut self, tab: &cadrega_core_client::WorkspaceTab, conversation: &str, size: (f32, f32)) {
        let id = tab_surface(&tab.id);
        // A side chat drawn natively has no page (side.rs); one opened before goes.
        if self.side_chat_of(tab).is_some() {
            if self.surfaces.has(&id) {
                self.surfaces.close(&self.helper, &id);
            }
            return;
        }
        if browser_page(tab).is_some() {
            self.panel.browser.opened(&tab.id);
        }
        let want = self.tab_page(tab).map(|(page, _)| page);
        if let Some(was) = self.surfaces.browser_of(&id)
            && was != want.as_deref()
        {
            if crate::switches::shell_debug().is_some() {
                eprintln!("tab {id}: from {was:?} to {want:?}");
            }
            self.surfaces.close(&self.helper, &id);
        }
        if !self.surfaces.has(&id) {
            self.open_tab(tab, conversation, size);
        }
    }
}

/// `Shell::ensure_tab`, on the parts of the window it reads and changes. THE one place where it
/// is chosen which of two ways a tab's surface is kept:
///
/// - a window of this Mac's: the main line's own `ensure_tab`, as it is (`TabWindow`), for
///   every tab, whatever its id. Nothing of this branch is on that way but the brake on a
///   surface opened again and again (`Surfaces::open`, `open_browser`), which only ever leaves
///   an opening out. Where the main line opens and closes a surface in turn (two rows of one
///   id, each asking for itself; a tool whose row remembers an address) so does this window,
///   and the brake holds it: the tab is without its page at times, the window lives. Which of
///   two rows should decide is not this branch's (docs/shell.md, «Left as the main line has
///   it»);
/// - a window on another Computer (`away`): no page of this Mac's browser is ever a tab's
///   there (`away_wants`), and of two rows of one id, one decides (`surface_row`).
#[allow(clippy::too_many_arguments)]
pub(crate) fn ensure_tab_of(
    surfaces: &mut Surfaces,
    helper: &Helper,
    browser: &mut crate::panel::browser::BrowserState,
    doc: Option<&cadrega_core_client::WorkspaceState>,
    front: &str,
    column: bool,
    away: bool,
    tab: &cadrega_core_client::WorkspaceTab,
    conversation: &str,
    size: (f32, f32),
) {
    if away {
        return ensure_away_tab(surfaces, helper, browser, doc, front, column, tab, conversation, size);
    }
    let home_tab = matches!(tab.kind, cadrega_core_client::TabKind::Launcher | cadrega_core_client::TabKind::Browser);
    let mut home_to_mark = None;
    if home_tab {
        let id = tab_surface(&tab.id);
        let site = browser_page(tab).or_else(|| browser.opening(&tab.id).map(|_| tab.id.clone()));
        if tab.kind == cadrega_core_client::TabKind::Browser && let Some(page) = site {
            if !browser.closing(&page) { surfaces.replace_tab_home(helper, &id); }
        } else if surfaces.generation(&id).is_none() {
            home_to_mark = Some(id);
        }
    }
    TabWindow { surfaces, helper, panel: TabPanel { browser }, column }.ensure_tab(tab, conversation, size);
    if let Some(id) = home_to_mark { surfaces.mark_tab_home(&id); }
}

/// A tab's surface in a window on another Computer: what its row says of its page first, as in
/// a window of this Mac's; then, from the one row that decides (`surface_row`), the app's page
/// or nothing (`away_wants`, `keep_away_tab`).
#[allow(clippy::too_many_arguments)]
fn ensure_away_tab(
    surfaces: &mut Surfaces,
    helper: &Helper,
    browser: &mut crate::panel::browser::BrowserState,
    doc: Option<&cadrega_core_client::WorkspaceState>,
    front: &str,
    column: bool,
    tab: &cadrega_core_client::WorkspaceTab,
    conversation: &str,
    size: (f32, f32),
) {
    if crate::side::side_chat(column, tab).is_none() && browser_page(tab).is_some() {
        browser.opened(&tab.id);
    }
    let decided = match doc {
        Some(doc) => surface_row(surfaces, doc, front, conversation, tab),
        None => Some(tab.clone()),
    };
    let Some(tab) = decided.as_ref() else { return };
    let wants = away_wants(tab, conversation, crate::side::side_chat(column, tab).is_some());
    if crate::switches::shell_debug().is_some() && !surfaces.has(&tab_surface(&tab.id)) {
        // A tab with nothing to open (a side chat drawn natively, a page of the other
        // Computer's) says so: the line is one a frame's pass, and read as «open» it looked
        // like a surface opened again and again (the scene's run of 2026-11-21 08:08).
        let opens = matches!(wants, TabSurface::App { .. });
        eprintln!("{} {}: {:?} {wants:?}", if opens { "open tab" } else { "no surface for tab" }, tab_surface(&tab.id), tab.kind);
    }
    // Once a tab, in the window's log: what the window shows of it is not its page.
    if wants == TabSurface::Away && browser.say_away(&tab.id) {
        eprintln!("Shell: {} is a page of the other Computer's browser: its place says so, and nothing of it is opened here", tab_surface(&tab.id));
    }
    keep_away_tab(surfaces, helper, &tab.id, &wants, size);
}

/// A tab's surface in a window on another Computer, kept as what the tab is now (`wants`):
/// nothing for a side chat or a page of that Computer's (one opened before goes, once), the
/// app's page for the rest (a page of this Mac's browser left there from before goes first).
/// Asked once a tab and frame, or many times: the same tab gives the same answer.
pub(crate) fn keep_away_tab(surfaces: &mut Surfaces, helper: &Helper, tab: &str, wants: &TabSurface, size: (f32, f32)) {
    let id = tab_surface(tab);
    let shows = surfaces.browser_of(&id).map(|page| page.map(str::to_string));
    match wants {
        TabSurface::Native | TabSurface::Away => {
            if shows.is_some() {
                surfaces.close(helper, &id);
            }
        }
        TabSurface::App { owner } => {
            if shows.as_ref().is_some_and(|was| was.is_some()) {
                surfaces.close(helper, &id);
            }
            surfaces.open(helper, &id, SurfaceQuery::Tab { tab: tab.to_string(), conversation: owner.clone() }, size);
        }
    }
}

const SETTINGS: &str = crate::keyboard::SETTINGS;
pub(crate) const OVERLAY: &str = crate::keyboard::OVERLAY;
/// How many times a bootstrap the core could not be reached for is asked: 500 ms after the
/// first, then twice as long each time up to 5 s.
const BOOTSTRAPS: u32 = 10;
/// How far into the Panoramica's way a chat's floating card is out of the room: its window
/// comes in after that, and goes before it on the way back (`pano_windows`).
const CARD_WAY: f32 = 0.3;
/// How far down the chat's column goes, in its heights, as the full view takes the workspace.
const DROP: f32 = 0.35;

impl Shell {
    pub fn new(helper: Helper, cx: &mut Context<Self>) -> Self {
        let mut surfaces = Surfaces::new();
        let mut decoded = surfaces.decoded_stills();
        cx.spawn(async move |this, cx| {
            while let Some(still) = decoded.next().await {
                if this.update(cx, |shell, cx| {
                    if shell.surfaces.decoded_still(still) { cx.notify(); }
                }).is_err() { break; }
            }
        }).detach();
        Self {
            helper:std::sync::Arc::new(helper),
            core: None,
            model: None,
            surfaces,
            accessibility: Accessibility::new(),
            checks: Default::default(),
            theme: Theme::new(&crate::kit::Appearance::default(), crate::kit::style::StyleDoc::fume(), crate::kit::Mode::Dark),
            frame: Frame { width: 0., height: 0., sidebar: 300., sidebar_open: true, rail: false, panel: 600., panel_open: false, view: View::Side, swapped: false, aside: 0., moving: None, chrome: None },
            current: Front::new_chat(),
            launch: Default::default(),
            order: Vec::new(),
            active: Vec::new(),
            spaces: Vec::new(),
            drafts: Vec::new(),
            seen: Default::default(),
            residency: Residency::default(),
            switch: None,
            pending: None,
            workspace: crate::workspace::WorkspaceReplica::new(),
            workspace_revision: 0,
            closing_tabs: Vec::new(),
            pruned: None,
            walk_dir: 1.,
            walked: None,
            reads: Default::default(),
            rested: Vec::new(),
            gesture: None,
            held: 0.,
            bounce: None,
            stage: None,
            pano_reach: 0.,
            resizing: None,
            pano: None,
            pano_probe: pano_measure::Probe::installed(),
            p3_hold: None,
            field_choice: Default::default(),
            field_visible: false,
            command: Command::default(),
            pano_drag: None,
            pano_dir: 1.,
            pano_indexed: None,
            pano_chat: None,
            pages: Default::default(),
            agent_pages: Default::default(),
            favicons_gone: Vec::new(),
            panel: PanelChrome::default(),
            notch: crate::notch::Notch::default(),
            call: crate::call::CallLayer::default(),
            rested_at: None,
            surface_timer: None,
            last_tabs_ahead: None,
            sight: None,
            sight_told: None,
            net_due: None,
            sidebar_width: None,
            panel_width: None,
            drag_freeze: Default::default(),
            present_layers: Default::default(),
            tabs_seen: Vec::new(),
            pointer_surface: None,
            popover_at_press: false,
            active_at_press: false,
            empty_down: None,
            edit_island: None,
            native_islands: Default::default(),
            island_pages: Default::default(),
            island_closing: Default::default(),
            island_hosts: Vec::new(),
            island_wheel: None,
            hovered: None,
            sidebar: crate::sidebar::Sidebar::new(),
            header: crate::header::Header::default(),
            bot: Default::default(),
            references: Default::default(),
            floating: Default::default(),
            deck: Default::default(),
            pip: Default::default(),
            settings: None,
            onboarding_checked: false,
            cli_versions: Default::default(),
            diff_in_use: false,
            overlay: None,
            keyboard: Default::default(),
            keyboard_names: Default::default(),
            keyboard_follow: Default::default(),
            overlay_layer: 0,
            native_overlay: Default::default(),
            captured: Default::default(),
            styled: None,
            style_rev: 0,
            window_style: serde_json::Value::Null,
            window_appearance: serde_json::Value::Null,
            saved_look: None,
            told_front: None,
            browser_theme: None,
            told_theme: false,
            told: None,
            moving: Default::default(),
            rate: None,
            quick_until: None,
            quick_on: false,
            quick_wake: None,
            zoom: 0.,
            tips: Default::default(),
            faces: Default::default(),
            focus: cx.focus_handle(),
            surface_focus: cx.focus_handle(),
            bench: None,
            dnd: Default::default(),
            pinch: Default::default(),
            composer: Default::default(),
            column: crate::column::Column::new(),
            native: None,
            side: Default::default(),
            find: Default::default(),
            paired: Default::default(),
            computers: Default::default(),
            pictures: None,
            timeline_kept: Default::default(),
            header_pictures: Default::default(),
            chrome_motion: Default::default(),
            chrome_now: None,
            chrome_since: None,
            broker: None,
            staged_computers: Default::default(),
        }
    }

    pub(crate) fn native_core_ready(&mut self, url: String, token: String, window: &mut Window, cx: &mut Context<Self>) {
        if self.core.as_ref().is_none_or(|(known, key)| *known != url || *key != token) {
            self.connect(&url, &token, window, cx);
            self.side_forget();
        }
        self.core = Some((url, token));
        crate::splash::signal(crate::splash::Signal::Helper);
        cx.notify();
    }

    pub fn receive(&mut self, message: FromHelper, window: &mut Window, cx: &mut Context<Self>) {
        if !crate::remote_tab::browser::accepts_field_report(&message, |id| self.browser_input_aim(id).map(|aim| aim.target)) {
            return;
        }
        if !self.accepts_composer_reply(&message) { return; }
        if crate::switches::shell_debug().is_some() {
            // The core's token never printed, whoever reads this output.
            match &message {
                FromHelper::Ready { url, .. } => eprintln!("helper: Ready {{ url: {url:?}, token: (not printed) }}"),
                // A card's picture is tens of KB of base64: its marks alone.
                FromHelper::PipCard { card, image } => eprintln!("helper: pip.card {card:?} image {} bytes", image.as_ref().map_or(0, String::len)),
                FromHelper::Field { id, seq, .. } if crate::remote_tab::is_browser(id) =>
                    eprintln!("helper: browser field {id} seq {seq}"),
                FromHelper::Request { from, request: Request::BotHomeSelect { visit, .. } } =>
                    eprintln!("helper: Bot home selection from {from}, visit {visit}"),
                _ => eprintln!("helper: {message:?}"),
            }
        }
        match message {
            FromHelper::Ready { url, token } => {
                // Where the core is, for a repository's check that drives it (fidelity.mjs starts a
                // Bot's turn in the shell's own core): CADREGA_SHELL_CORE_FILE (installation.rs).
                crate::installation::repository_core_file(&url, &token);
                // A Collaudo's own window says where its core is, for its scripts; a window on
                // another Computer never (its core is that Computer's).
                if crate::core::window().is_none() {
                    crate::collaudo::core_file(&url, &token);
                    // A Collaudo the person has: its helper out of the background, said at every
                    // ready, since a word sent before it (a take-over during its start) is lost.
                    if crate::installation::layout().collaudo.is_some() && !crate::collaudo::background() {
                        self.helper.send(&ToHelper::Foreground);
                    }
                }
                // Each helper's (re)connection: the pairings read again (broker/).
                self.broker_reconcile();
                // A helper started again after one crashed says it too: the core is the same,
                // and the surfaces open again as the next frame asks for them.
                self.native_core_ready(url, token, window, cx);
                self.told = None;
                self.sight_told = None;
                // The helper hangs every page from this window.
                if let Some(token) = crate::accessibility::window_token(Self::view(window)) {
                    self.helper.send(&ToHelper::Accessibility { pid: std::process::id() as i32, window: token });
                }
                // Settings › Computer learns from this helper which Computers the sidebar hides,
                // Settings › Moveset whether the window lists any.
                self.tell_hidden(true);
                self.tell_paired(true);
                // The native deck (CADREGA_NATIVE_PIP): this helper is asked for it on the socket.
                self.pip_ready();
                cx.notify();
            }
            // The native deck's state (pip/): with the switch on, the deck is laid again (`pip_frame`).
            message @ (FromHelper::PipState { .. } | FromHelper::PipCard { .. } | FromHelper::PipDrop { .. } | FromHelper::PipCursor(_) | FromHelper::PipDock { .. } | FromHelper::PipSize { .. }) => {
                if self.pip_hear(message) {
                    cx.notify();
                }
            }
            FromHelper::Openers { .. } => {},
            FromHelper::Layers { id, context_id } => {
                self.surfaces.layers(&id, context_id);
                self.offer_field();
            }
            FromHelper::Overlay { id, context_id } => {
                if std::env::var_os("CADREGA_DECK_LOG").is_some() {
                    eprintln!("cursor overlay {id} {context_id}");
                }
                self.surfaces.overlay(&id, context_id);
                cx.notify();
            }
            FromHelper::Agent { pages } => {
                if std::env::var_os("CADREGA_DECK_LOG").is_some() {
                    eprintln!("agent pages {}", serde_json::to_string(&pages).unwrap_or_default());
                }
                self.agent_pages = pages.into_iter().collect();
                cx.notify();
            }
            FromHelper::SurfaceReady { id } => {
                self.surfaces.ready(&self.helper, &id);
                self.offer_field();
                cx.notify();
            }
            FromHelper::Drawn { id, width, height, ground, loading, epoch, revision } => {
                self.surfaces.drawn(&id, (!loading).then_some((width, height)), ground, epoch, revision);
                cx.notify();
            }
            FromHelper::Held { id, ms } => self.surfaces.held(&id, ms as u32),
            FromHelper::Anomaly { id, what } => self.surfaces.anomaly(&id, &what),
            FromHelper::Dropped { id, gesture, .. } if gesture == "browser-yank" && crate::remote_tab::is_browser(&id) =>
                self.browser_notice(cadrega_i18n::t("shell.launcher.yUsesTextDeletedOn"), cx),
            FromHelper::Dropped { id, gesture, .. } if gesture == "browser-input" && crate::remote_tab::is_browser(&id) =>
                self.browser_notice(cadrega_i18n::t("shell.launcher.theGestureDidntReachThe"), cx),
            FromHelper::Dropped { id, gesture, .. } => self.gesture_dropped(&id, &gesture, window, cx),
            FromHelper::Gone { id, reason } => {
                eprintln!("surface {id} gone: {reason}");
                if let Some(generation) = self.surfaces.pending_close(&id) {
                    self.tab_close_answer(&id, generation, false, cx);
                }
                self.surfaces.gone(&id);
                // The notch's page gone: its shape with it, at once (notch.rs `follow` would too, next frame).
                if id == crate::notch::NOTCH {
                    self.notch.reset();
                }
                // The call's page gone: what it took and said with it; what was asked stays, told again.
                if id == crate::call::CALL {
                    self.call.page_gone();
                }
                // A page an agent showed that the helper would not open (it holds as many as it
                // may): its place is free, and nothing more is asked of the window for it.
                if reason == "limit" {
                    return;
                }
                self.forget_composer_page(&id);
                cx.notify();
            }
            FromHelper::Cursor { id, cursor } => {
                self.surfaces.set_cursor(&id, cursor);
                cx.notify();
            }
            FromHelper::Caret { id, rect, chars, .. } => {
                self.surfaces.set_caret(&id, rect);
                if self.surfaces.focused.as_deref() == Some(id.as_str()) {
                    self.surfaces.text.set_chars(chars);
                }
            }
            FromHelper::Field { id, seq, field, .. } => self.heard_field(&id, seq, field, cx),
            FromHelper::DropEffect { id, effect } => self.drop_effect(&id, &effect),
            FromHelper::DragStart { id, data, at, image } => self.page_drag(id, data, at, image, cx),
            FromHelper::Saved { path, ok, .. } => self.drag_saved(&path, ok),
            FromHelper::Captured { id, path, ok, pointer, identity } => {
                let id = if pointer { crate::surfaces::pointer_id(&id) } else { id };
                if ok { self.surfaces.captured_still(&id, &path); }
                self.preview_captured(&id, &path, ok, identity, cx);
                self.captured.insert(id, (path, ok));
            }
            FromHelper::Accessibility { id, token, pid } => {
                self.surfaces.set_accessible(&id, crate::accessibility::remote(&token, pid));
                cx.notify();
            }
            FromHelper::CheckResult { reference, value, error } => {
                self.checks.insert(reference, value.unwrap_or_else(|| serde_json::json!({ "error": error })));
            }
            FromHelper::Kept { id } => {
                if let Some(generation) = self.surfaces.closing_generation(&id)
                    && self.surfaces.kept_at(&id, cx.background_executor().now()) {
                    self.tab_close_answer(&id, generation, false, cx);
                    let retry = self.close_unused_pages(cx.background_executor().now());
                    self.update_close_deadline(retry, cx);
                    eprintln!("surface {id} kept: it has edits it could not write");
                    if self.in_sight() { cx.notify(); }
                }
            }
            // A place among the pages an agent showed is free: a timeline waiting for one has it
            // at the next frame (timeline/islands.rs `Pages`).
            FromHelper::Closed { surface } => {
                let Some((id, _)) = surface.rsplit_once('#') else { return };
                // This arm handles the local socket. computer_event consumes qualified ACKs
                // on their owning live connection before forwarding ordinary page messages here.
                if self.helper.other_for(id).is_some() || crate::remote_tab::routed(id) || id.starts_with("composer@") { return; }
                let closed = self.surfaces.closed(&surface);
                if closed && let Some((id, Some(generation))) = surface.rsplit_once('#').map(|(id, g)| (id, g.parse().ok())) {
                    self.tab_close_answer(id, generation, true, cx);
                }
                self.helper.forget_closed(&surface);
                if closed { self.rearm_close_guard(cx); }
                if (self.island_closing.remove(&surface) || closed) && self.in_sight() {
                    cx.notify();
                }
            }
            FromHelper::Page { id, title, url, can_go_back, can_go_forward, loading, favicon, controlled, held, taken_over, pinned, video, notice, failure } => {
                // Decoded once per favicon: the same one comes with every change of the page.
                // The one it replaces (a navigation clears it first) gives its tile back.
                let had = self.pages.get_mut(&id).and_then(|p| p.favicon.take());
                let favicon = match (favicon, had) {
                    (Some(url), Some(same)) if same.url == url => Some(same),
                    (favicon, had) => {
                        if let Some(crate::panel::browser::Favicon { source: gpui::ImageSource::Render(old), .. }) = had {
                            cx.drop_image(old, Some(&mut *window));
                        }
                        favicon.and_then(|url| PageInfo::favicon_image(&url).map(|source| crate::panel::browser::Favicon { url, source }))
                    }
                };
                self.pages.insert(id, PageInfo { title, url, back: can_go_back, forward: can_go_forward, loading, favicon, controlled, held, taken_over, pinned, video, notice, failure });
                cx.notify();
            }
            FromHelper::Suggestions { id, seq, completion, rows } => self.omni_answer(&id, seq, completion, rows, window, cx),
            FromHelper::Request { from, request } => self.request(&from, request, window, cx),
            FromHelper::ComputersChanged => {
                // This Mac's name may have changed with them (Settings › Computer): read again.
                self.sidebar.this_mac = None;
                self.broker_reconcile();
            }
            // «Dimentica» about to begin there: what this window holds of that Computer goes first.
            FromHelper::ComputerRelease { computer } => {
                if let Some(pin) = crate::front::Pin::new(&computer) {
                    self.computer_release(&pin);
                    cx.notify();
                }
            }
            // That «Dimentica» ended, done or not: that Computer may start again (if still paired).
            FromHelper::ComputerReleaseEnd { computer } => {
                if let Some(pin) = crate::front::Pin::new(&computer) {
                    self.computers.ended_forgetting(&pin);
                    cx.notify();
                }
            }
            FromHelper::ComputerShow { computer } => {
                if let Some(pin) = crate::front::Pin::new(&computer) {
                    self.present(crate::computers_view::Present::Show(pin), cx);
                }
                // Asked, the helper hears the list as it is now, changed or not.
                self.tell_hidden(true);
            }
            FromHelper::DelegationRows { owner, watch, revision, rows } => {
                if let Some(key) = crate::front::ChatKey::here(&owner) { self.delegation_rows(key, watch, revision, &rows, cx); }
            }
            FromHelper::BrowserTabs { .. } | FromHelper::BrowserState { .. } | FromHelper::BrowserRefused { .. }
            | FromHelper::QuitRequest | FromHelper::QuitSealed { .. } | FromHelper::QuitCommitted { .. } | FromHelper::QuitState { .. } | FromHelper::QuitInventory { .. } | FromHelper::Unknown => {}
        }
    }

    /// The helper ended without being asked, with every surface. The window goes on: its
    /// chrome, the core's documents, the switch; where pages were it says it is reconnecting.
    /// The chrome's theme, from Settings › Appearance and the style in use as the core holds
    /// them, and the window's light or dark when the appearance follows the system.
    fn restyle(&mut self, window: &Window) {
        let Some(model) = self.model.as_ref() else { return };
        let system = window.appearance();
        // Compared in place each frame; serialized only when one of them changed.
        if self.styled.as_ref().is_some_and(|(a, s, w)| *w == system && *a == model.appearance && *s == model.style) {
            return;
        }
        self.styled = Some((model.appearance.clone(), model.style.clone(), system));
        self.style_rev += 1;
        let appearance = model.appearance.as_ref().and_then(|a| serde_json::to_value(a).ok());
        let style = model.style.as_ref().and_then(|s| serde_json::to_value(s).ok());
        self.window_style = style.clone().unwrap_or(serde_json::Value::Null);
        self.window_appearance = appearance.as_ref().map(window_look).unwrap_or(serde_json::Value::Null);
        // What the core has not said yet (its appearance comes with the first bootstrap, its style
        // after it): what this Mac saved, which is what it will say. Between the core's Ready and
        // those answers the window, and the splash over it, went back to Cadrega's own grey.
        let saved = self.saved_look.as_ref();
        let appearance = match appearance {
            Some(told) => serde_json::from_value(told).ok(),
            None => saved.and_then(|s| s.appearance.clone()),
        };
        let style = match style {
            Some(told) => serde_json::from_value(told).ok(),
            None => saved.and_then(|s| s.style.clone()),
        };
        let (theme, style, mode) = chrome_look(appearance, style, system);
        self.theme = theme;
        self.browser_theme = Some(crate::panel::browser::browser_theme(&style, mode));
        self.told_theme = false;
        self.sidebar.marks = self.theme.marks;
        if crate::switches::shell_debug().is_some() {
            eprintln!("theme: {mode:?}, glass {:?}", self.theme.glass);
        }
    }

    /// The look this Mac saved (`SavedLook`), given before the window's first frame (main.rs): the
    /// theme from now until the core is up, so the window and the cold start's splash over it
    /// (splash.rs `ground`, each frame) stand on the person's own ground from the first frame; and
    /// then what `restyle` takes for whatever the core has not said yet.
    pub fn adopt_saved_look(&mut self, saved: SavedLook, system: gpui::WindowAppearance) {
        if self.model.is_none() {
            self.theme = saved.theme(system);
            self.sidebar.marks = self.theme.marks;
            self.style_rev += 1;
        }
        self.saved_look = Some(saved);
    }

    /// The window's light or dark as its pages' context says it (`surfaceContextSchema.theme`).
    pub(crate) fn window_theme(&self) -> &'static str {
        if self.theme.mode == crate::kit::css::Mode::Light { "light" } else { "dark" }
    }

    /// The style this window shows (Settings › Stili), as its pages' context says it
    /// (`surfaceContextSchema.style`): the core's style document, null for none (Flat).
    #[cfg(test)]
    pub(crate) fn window_style(&self) -> &serde_json::Value {
        &self.window_style
    }

    /// The look of Settings › Appearance in use as a page's context says it
    /// (`surfaceContextSchema.appearance`): null for none saved, Cadrega's own.
    #[cfg(test)]
    pub(crate) fn window_appearance(&self) -> &serde_json::Value {
        &self.window_appearance
    }

    /// Contract T1: what a page of another Computer shown in this window takes of this window's look,
    /// its light or dark, its palette, font and glass, and its style, into its context (renderer
    /// surfaces/windowLook.ts): the composer page, the Riepilogo's popover, the tabs, the Bot's pages.
    /// Never that Computer's appearance or style. Each frame: `Surfaces::context` sends only what
    /// changed, so a new palette in Settings › Appearance or a new style in Settings › Stili reaches
    /// every such page once, at the next frame, with nothing reopened.
    pub(crate) fn tell_window_look(&self, context: &mut serde_json::Value) {
        context["theme"] = json!(self.window_theme());
        context["appearance"] = self.window_appearance.clone();
        context["style"] = self.window_style.clone();
    }

    /// The window's sight from now on: AppKit says when it changes, while GPUI draws nothing.
    fn watch_sight(&mut self, view: id, cx: &mut Context<Self>) {
        let window = crate::sight::window_of(view);
        if window.is_null() {
            return;
        }
        let mut visibility = crate::sight::Visibility::new(window);
        self.sight = Some(visibility.shown());
        // A live resize or a full-screen change, as it begins and ends: the helper hears it with
        // the frame (`moving`), its deck aside through it.
        let mut motions = crate::sight::watch_motion(window);
        cx.spawn(async move |this, cx| {
            use futures::StreamExt;
            while let Some((motion, on)) = motions.next().await {
                if this
                    .update(cx, |shell, cx| {
                        // DidEndLiveResize also schedules the final summary_card_sync:
                        // AppKit may have moved the child after the last size sample.
                        shell.moving.set(motion, on);
                        cx.notify();
                    })
                    .is_err()
                {
                    break;
                }
            }
        })
        .detach();
        let mut changes = crate::sight::watch(window);
        cx.spawn(async move |this, cx| {
            use futures::StreamExt;
            while let Some(change) = changes.next().await {
                let shown = visibility.update(change);
                let alive = this.update(cx, |shell, cx| shell.window_sight_changed(shown, cx));
                if alive.is_err() {
                    break;
                }
            }
        })
        .detach();
    }
    pub(crate) fn window_sight_changed(&mut self, shown: bool, cx: &mut Context<Self>) {
        if self.sight == Some(shown) { return; }
        self.sight = Some(shown);
        self.tell_sight();
        if shown {
            cx.notify();
        } else {
            // Occlusion can arrive after a timer notified the visible window, before its
            // display link delivered that frame. The outstanding absolute deadline survives.
            self.expire_covered_surfaces(cx);
            self.finish_hidden_paired_switch(cx);
            // Out of sight no frame runs to clear the Riepilogo's polling loop: stop it now
            // while keeping what was already read; returning in sight notifies and restarts it.
            self.panel.summary.stop_reading();
            // Out of sight no frame comes to say the motion is over: the display's
            // high rate, asked for within its last 600 ms, is let go here, its wake with it.
            self.quick_until = None;
            self.quick_wake = None;
            self.ask_rate(false);
        }
    }

    /// The display's high rate asked for or let go, on the window's view where it has one.
    fn ask_rate(&mut self, on: bool) {
        self.quick_on = on;
        if let Some(rate) = self.rate.as_mut() {
            rate.set(on);
        }
    }

    /// The display's high rate as this frame leaves it: on while something moves and until
    /// `quick_until` after (a scroll, a gesture, a resize), off past it. A moving frame asks for
    /// the next one anyway; at rest no frame is drawn only to keep the rate (it was 72 a motion
    /// at 120 Hz): one wake at `quick_until` lets it go, armed again only if the end moved.
    fn keep_rate(&mut self, now: Instant, moving: bool, view: id, cx: &mut Context<Self>) {
        let quick = self.quick_until.is_some_and(|t| now < t);
        if !view.is_null() {
            self.rate.get_or_insert_with(|| HighRate::new(view));
        }
        self.ask_rate(quick);
        if !quick {
            self.quick_until = None;
        }
        match self.quick_until {
            Some(until) if !moving => {
                if self.quick_wake.as_ref().is_none_or(|(armed, _)| *armed != until) {
                    self.arm_quick_wake(until, until.saturating_duration_since(now), cx);
                }
            }
            _ => self.quick_wake = None,
        }
    }

    fn arm_quick_wake(&mut self, until: Instant, wait: Duration, cx: &mut Context<Self>) {
        let wake = cx.spawn(async move |this, cx| {
            cx.background_executor().timer(wait).await;
            let _ = this.update(cx, |shell, cx| shell.quick_wake_came(until, cx));
        });
        self.quick_wake = Some((until, wake));
    }

    /// The wake armed for `at`: the rate let go, with no frame drawn for it; or, the end moved
    /// on since without a frame (a wheel over a page), armed again for the rest of the way.
    /// Only the time between the two ends is read, never the clock: the same on GPUI's.
    fn quick_wake_came(&mut self, at: Instant, cx: &mut Context<Self>) {
        if self.quick_wake.as_ref().is_none_or(|(armed, _)| *armed != at) {
            return;
        }
        // Its own task: let run to its end, not cancelled from inside itself.
        if let Some((_, wake)) = self.quick_wake.take() {
            wake.detach();
        }
        match self.quick_until {
            Some(until) if until > at => self.arm_quick_wake(until, until - at, cx),
            _ => {
                self.quick_until = None;
                self.ask_rate(false);
            }
        }
    }

    /// The net under the surfaces (surface_watch.rs): a look this frame, and one asked for when
    /// its next wait ends (no frame may come meanwhile: the window idle). A page asked again a
    /// second time has the window's sight told again too, which wakes a page left frozen.
    fn watch_surfaces(&mut self, cx: &mut Context<Self>) {
        let mut looked = self.surfaces.watch(&self.helper);
        self.watch_composer(Instant::now(), &mut looked);
        if looked.insisted {
            self.sight_told = None;
        }
        if let Some(wait) = looked.next {
            let now = Instant::now();
            let due = now + wait;
            if self.net_due.is_none_or(|d| d <= now || d > due) {
                self.net_due = Some(due);
                cx.spawn(async move |this, cx| {
                    cx.background_executor().timer(wait + Duration::from_millis(5)).await;
                    let _ = this.update(cx, |shell, cx| {
                        shell.net_due = None;
                        cx.notify();
                    });
                })
                .detach();
            }
        }
    }

    fn tell_sight(&mut self) {
        let Some(shown) = self.sight else { return };
        // CADREGA_SHELL_SEEN=1, for a check on a locked screen or out of sight: its pages are
        // never frozen, so they lay out and answer as in sight.
        let shown = shown || std::env::var("CADREGA_SHELL_SEEN").is_ok_and(|v| v == "1");
        if self.sight_told != Some(shown) && self.core.is_some() {
            self.sight_told = Some(shown);
            self.helper.send(&ToHelper::Sight { shown });
        }
    }

    pub fn helper_lost(&mut self, cx: &mut Context<Self>) {
        if self.sidebar.menu.is_open("openers") { self.sidebar.menu.close(cx); }
        self.lost_local_delegations();
        self.surfaces.reset_local(&self.helper);
        self.lost_tab_closes(cx);
        // What its pages said (the notch's outline, their menus) went with their layers.
        self.notch.reset();
        self.call.page_gone();
        // Its pages went with it: no close of theirs is waited for.
        self.island_closing.clear();
        // The files it was writing for the Finder will not come: their promises say so.
        self.dnd.saving.clear();
        // A new helper hears again where the window is and which chat is in front, and the
        // composer's page what to lay out (its own page is a new one: `column.told` would keep
        // it on the new chat it starts with).
        self.told = None;
        self.told_front = None;
        self.told_theme = false;
        self.column.forget_told();
        self.side.forget_told();
        self.sight_told = None;
        self.pointer_surface = None;
        self.hovered = None;
        // The pictures it was taking will not come: their tabs are asked again.
        self.panel.preview.forget_asked();
        cx.notify();
    }

    fn request(&mut self, from: &str, request: Request, window: &mut Window, cx: &mut Context<Self>) {
        match request {
            Request::Select { conversation_id, item } => {
                // «Vai alla chat» from the Widget panel: the native timeline reads the chat from
                // the widget's block (a web timeline is told by the page's own mailbox).
                if let (Some(item), Some(native)) = (item, self.native.clone()) {
                    let chat = conversation_id.clone();
                    native.update(cx, |timeline, _| timeline.go_to_item(&chat, &item.id, item.run.as_deref()));
                }
                // A page of this Mac names a chat of this Mac. A page asks it on a press (the
                // search, a link, the notch's «Apri»): the person's road (sidebar/later.rs `Taking`).
                if self.is_browser_home(&conversation_id) {
                    // The pages browsed with no chat (the browser's home, a new chat's tabs): no chat
                    // to go to (a deck brought back from the pill over one of them, pip-home.ts). What
                    // is in front stays.
                } else if let Some(front) = Front::here(&conversation_id) {
                    self.later_brought(&front);
                    self.go_to(front, 1., 0., cx)
                } else if from == crate::notch::NOTCH {
                    // P1b: the island's notice of a paired Computer's chat waiting for the person:
                    // only a chat it was told (`notch_elsewhere`), by its qualified key. Said, for a
                    // check to tell the press from what follows (passo1 `p1b-island`).
                    // And still waiting now (`still_elsewhere`): the list told may be a frame old.
                    self.notch_open_elsewhere(&conversation_id, cx);
                }
            }
            Request::FieldChosen { seq, chat, focused: Some(true) } => self.field_chosen(from, seq, &chat, window, cx),
            Request::FieldChosen { seq, chat, .. } => self.field_declined(from, seq, &chat),
            Request::Created { conversation_id, draft, visit } => {
                if visit.is_none() || crate::launcher::local_asker(from) && ChatKey::here(&conversation_id).is_some() && self.launch_created(&crate::front::Computer::Here, visit) {
                    self.created(conversation_id,draft,cx);
                }
            }
            // «Lavora in» on this Mac's composer page alone (`launcher::local_asker`): Settings or
            // any other page never moves the window to a launcher.
            Request::ChatNew { computer, draft, visit } if crate::launcher::local_asker(from) => self.chat_new(None,computer,draft.as_deref(),visit,cx),
            Request::LauncherFolder {draft,visit,folder} => {
                if crate::launcher::local_asker(from) && self.launch_visit(None,Some(&draft),Some(visit)) {
                    self.choose_launch(crate::front::Computer::Here,crate::launcher::Intent::Folder(folder),cx);
                }
            }
            Request::ChatNew { .. } => eprintln!("launcher: a new chat asked by {from}, not the composer page: nothing comes in front"),
            Request::Settings { section } => self.open_settings(section, cx),
            Request::SettingsClose => { self.dismiss_settings(cx); }
            // Who has the keyboard follows in the frame (settle_keyboard): the layer while it shows.
            Request::OverlayOpen { kind, args } => {
                if matches!(kind.as_str(), "confirm" | "error") { return; }
                if kind == "onboarding" {
                    if !Self::local_window() { return; }
                    self.dismiss_settings(cx);
                }
                self.show_overlay(serde_json::json!({ "kind": kind, "args": args }));
                cx.notify();
            }
            // Only the layer it names: one replaced since (Usage over the viewer, its close on its
            // way) keeps the new one.
            Request::OverlayClose { layer } => {
                if self.bot.form.is_some() {
                    if from == OVERLAY && let Some(visit) = layer { self.bot_form_request(from, Request::BotHomeClose { visit }, cx); }
                } else if overlay_closes(self.overlay.as_ref(), layer) {
                    self.overlay = None;
                    self.settle_keyboard();
                    cx.notify();
                }
            }
            Request::BrowserGo { url } => self.browser_go(url, cx),
            Request::Shortcut { key, meta, shift, alt, ctrl } => self.shortcut(&key, meta, shift, alt, ctrl, cx),
            Request::Scrollers { rects } => self.surfaces.set_scrollers(from, rects),
            Request::Footer { generation, chats } if from == crate::side::SIDE_COMPOSER => self.side_footer(generation, chats, cx),
            Request::Footer { generation, chats } => self.column_footer(from, generation, chats, cx),
            Request::IslandSize { generation, height } => self.native_island_size(&from, generation, height, cx), // Native timeline's islands (shell/timeline.rs)
            Request::IslandShown => self.native_island_shown(&from, cx),
            Request::IslandBox { rect } => self.native_island_box(&from, rect, cx),
            Request::IslandClosed { sent } => self.native_edit_closed(sent, cx),
            Request::IslandScrollers { list } => self.surfaces.set_vscrollers(from, list.into_iter().map(|(x, y, w, h, up, down)| ([x, y, w, h], up, down)).collect()),
            Request::Activity { height, opened } => self.summary_request(from, opened, height, cx),
            Request::BrowserPresented { exposure, presented } => self.browser_presented(from, exposure, presented, window, cx),
            Request::OpenChatReference { reference, source, exposure, request_id } => self.page_reference(from, &source, exposure, request_id, &reference, cx),
            Request::RemotePanel { owner, exposure, source, op } => self.remote_panel_request(from, &owner, exposure, source.as_deref(), op, cx),
            request @ (Request::BotHomeSelect { .. } | Request::BotHomeClose { .. } | Request::BotCreated { .. }) => self.bot_form_request(from, request, cx),
            Request::Notch { shape, revision } => self.notch_request(from, shape, revision, cx),
            request @ (Request::CallTakes { .. } | Request::CallState { .. } | Request::CallOpenPanel { .. } | Request::CallOpenChat { .. } | Request::CallWake) => self.call_request(from, request, cx),
            request @ (Request::Obstacles { .. } | Request::Composer { .. } | Request::BotPanel { .. } | Request::PageShow { .. } | Request::FileOpen { .. } | Request::WindowShow) => {
                self.windows_request(from, request, window, cx)
            }
            Request::EmptyClick => {
                if !self.is_canvas_surface(from) {
                    self.empty_click(cx);
                }
            }
            Request::ArtifactPreview { active } => {
                if self.surfaces.say(from, |said| said.artifact_preview = active.then(Instant::now)) {
                    cx.notify();
                }
            }
            Request::ArtifactPrepareViewer => {
                // Only the current detail may warm the overlay, without
                // showing a layer, moving focus or taking another live place.
                if self.core.is_some() && !self.surfaces.has(OVERLAY)
                    && self.helper.generation(from).is_some_and(|generation|
                        self.island_pages.detail_host.as_ref().is_some_and(|id| id == &format!("{from}#{generation}")))
                {
                    self.surfaces.open(&self.helper, OVERLAY, SurfaceQuery::Overlay, (self.frame.width, self.frame.height));
                    cx.notify();
                }
            }
            // Kept on the page's layer (surfaces.rs `Said`): it goes when the page goes.
            Request::Occluded { occluded } => {
                if self.surfaces.say(from, |said| said.occluded = occluded) {
                    cx.notify();
                }
            }
            Request::ChatPresented { .. } => eprintln!("helper: chat.presented is only served on the paired Bot transcript channel"),
            Request::Unknown => {}
        }
    }

    /// Whether `id` is a Canvas tab surface (where clicks and ⌘+scroll belong to the canvas,
    /// not to opening the Panoramica).
    pub(crate) fn is_canvas_surface(&self, id: &str) -> bool {
        let Some(tab_id) = id.strip_prefix("tab:") else { return false };
        self.panel_of(&self.current).tabs.iter().any(|t| t.id == tab_id && t.kind == cadrega_core_client::TabKind::Canvas)
    }

    /// A click on nothing (the native timeline's `EmptyClick`, a page's `empty.click`): the
    /// Panoramica opens, as a click on the desktop shows what is under the windows. Not when the
    /// press was closing something (a menu, a popover, a card), nor in a window that press
    /// brought in front, nor over a window-wide layer or a message being edited.
    pub(crate) fn empty_click(&mut self, cx: &mut Context<Self>) {
        if self.active_at_press && !self.popover_at_press && !self.pano_is_open() && !self.modal() && self.edit_island.is_none() {
            self.pano_open(cx);
        }
    }

    pub(crate) fn dismiss_settings(&mut self, cx: &mut Context<Self>) -> bool {
        if self.settings.take().is_none() { return false; }
        self.surfaces.context(&self.helper, SETTINGS, json!({ "visible": false }));
        // Record the actual dismissal, including while an input field is still relinquishing focus.
        let now = cx.background_executor().now();
        self.surfaces.close_unused(&self.helper, SETTINGS, false, now, crate::surface_policy::policy().settings_away, None);
        cx.notify();
        true
    }

    fn local_window() -> bool {
        crate::core::window().is_none() && crate::core::computer_name().is_none()
    }

    pub fn open_onboarding(&mut self, provider: Option<String>, manual: bool, cx: &mut Context<Self>) {
        if !Self::local_window() { return; }
        self.cancel_field();
        self.dismiss_settings(cx);
        let mut args = json!({ "manual": manual });
        if let Some(provider) = provider {
            args["provider"] = provider.into();
        }
        self.show_overlay(json!({ "kind": "onboarding", "args": args }));
        cx.notify();
    }

    fn receive_onboarding(&mut self, status: &serde_json::Value, cx: &mut Context<Self>) {
        if status["shouldShow"] == true && !self.modal() && !self.pano_showing()
            && self.bench.is_none() && !crate::collaudo::background()
        {
            self.open_onboarding(None, false, cx);
        }
    }

    pub fn open_settings(&mut self, section: Option<String>, cx: &mut Context<Self>) {
        self.cancel_field();
        self.settings = Some(section.unwrap_or_default());
        self.surfaces.close_unused(&self.helper, SETTINGS, true, cx.background_executor().now(), crate::surface_policy::policy().settings_away, None);
        cx.notify();
    }

    /// A key a page passed on because it did not take it, or the chrome's own: the window's
    /// bindings run it (app.rs), as if it were pressed in the window.
    /// The usage's menu, the web build's own (UsageMenu.tsx, in the overlay surface), under the
    /// usage button in sight: the sidebar's own, or the titlebar's with the sidebar away; again,
    /// it closes.
    pub(crate) fn toggle_usage(&mut self, cx: &mut Context<Self>) {
        if self.overlay.as_ref().is_some_and(|o| o["kind"] == "usage") {
            self.overlay = None;
            return cx.notify();
        }
        // The button in sight: the sidebar's own in its layout, else the titlebar's. Where the
        // other was drawn last is not where anything is now.
        let placed = self.sidebar.placed.borrow();
        let Some(b) = placed.get(if self.frame.chrome.is_none() && self.frame.sidebar_open && !self.frame.rail { "sb-usage" } else { "tb-usage" }).copied() else { return };
        drop(placed);
        let at = [f32::from(b.origin.x), f32::from(b.origin.y), f32::from(b.size.width), f32::from(b.size.height)];
        self.show_overlay(json!({ "kind": "usage", "args": { "at": at } }));
        cx.notify();
    }

    pub fn shortcut(&mut self, key: &str, meta: bool, shift: bool, alt: bool, ctrl: bool, cx: &mut Context<Self>) {
        // The web overlay's «Apri Artefatti» asks to bring Artefatti in front idempotently
        // without triggering ⌥⌘A's toggle-off when Artefatti is already open.
        if (key, meta, shift, alt, ctrl) == ("artifacts.open", false, false, false, false) {
            self.sidebar_event(crate::sidebar::Event::Artifacts, cx);
            return;
        }
        if self.bots_key(key, meta, shift, alt, ctrl, cx) || crate::app::forwarded(key, meta, shift, alt, ctrl, cx) {
            return;
        }
        match (key, meta, shift, alt, ctrl) {
            ("escape", false, false, false, false) if self.settings.is_some() => {
                self.dismiss_settings(cx);
            }
            _ => {}
        }
    }

    // The core.

    /// Reads the core: the global event stream (chats, approvals, the window's documents),
    /// a bootstrap whenever the stream (re)opens, and the documents the window is laid out by.
    fn connect(&mut self, url: &str, token: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(mut model) = Model::new(url, token) else {
            eprintln!("core: an address the client does not take: {url}");
            return;
        };
        let (stream, mut events) = model.client.events("");
        model.events = Some(stream);
        // Artefatti v3: the tiles' pictures are this Mac's core's to give; a window on another
        // Computer asks none (its core refuses `artifacts.thumb` from here).
        crate::artifact_thumbs::set_client(cx, crate::core::window().is_none().then(|| model.client.clone()));
        self.model = Some(model);
        // Native timeline (CADREGA_NATIVE_TIMELINE=1): a connection of its own.
        self.native_connect(url, token, window, cx);
        cx.spawn_in(window, async move |this, cx| {
            let mut snapshot = None;
            let mut styling = None;
            let mut update_read = None;
            let mut versions_read = None;
            while let Some(event) = events.next().await {
                let reread = this
                    .update_in(cx, |this, window, cx| {
                        // The island reads what only the stream tells (notch/mod.rs).
                        this.notch_heard(&event);
                        // A call's state, a Bot ringing: the call's page at once (call.rs).
                        if this.call_heard(&event) {
                            cx.notify();
                        }
                        let model = this.model.as_mut()?;
                        let changes = model.state.apply(&event);
                        let blocked = !model.state.accepts_bootstrap(model.state.since());
                        if changes.storage_error && crate::collaudo::background() {
                            // A Collaudo in the background shows no question (collaudo.rs): its log says it.
                            eprintln!("collaudo: its archive cannot be opened ({}); no question is shown in the background", model.state.storage_error().unwrap_or("no reason given"));
                        } else if changes.storage_error {
                            crate::splash::abort("the archive cannot be opened");
                            let read = if crate::core::window().is_none() {
                                window.prompt(gpui::PromptLevel::Critical, cadrega_i18n::t("shell.launcher.cadregaStorage"), model.state.storage_error(), &["OK"], cx)
                            } else {
                                let name = crate::core::computer_name().unwrap_or(cadrega_i18n::t("shell.launcher.theConnectedComputer"));
                                window.prompt(gpui::PromptLevel::Info, &cadrega_i18n::tf("shell.launcher.cantOpenItsStorage", &[("name", &(name).to_string())]), None, &["OK"], cx)
                            };
                            cx.spawn(async move |_, _| { let _ = read.await; }).detach();
                        }
                        let arrangement = match &event {
                            StreamEvent::Push(Push::Sidebar(change)) => Some(change.clone()),
                            _ => None,
                        };
                        let workspace = match &event {
                            StreamEvent::Push(Push::Workspace(change)) => Some(change.clone()),
                            _ => None,
                        };
                        // A canvas board's preview made: its tiles waiting for it ask again. A canvas
                        // edited or deleted: its tiles' answers and pictures are let go.
                        let canvas_push = match &event {
                            StreamEvent::Push(Push::Other { kind, value }) if kind == "canvas" => value["artifactId"].as_str().map(|id| (id.to_string(), value["kind"].as_str().unwrap_or_default().to_string(), value["revision"].as_u64())),
                            _ => None,
                        };
                        if let StreamEvent::Push(push) = &event {
                            match push {
                                Push::Workspace(_) | Push::Sidebar(_) => {}
                                Push::Appearance(appearance) => {
                                    cadrega_i18n::apply_language_preference(appearance.language.as_deref());
                                    model.appearance = Some(appearance.clone());
                                }
                                Push::PullRequests(changed) => model.pull_requests_changed(changed),
                                Push::Other { kind, value } if kind == "provider.versions" && Self::local_window() => {
                                    versions_read.take();
                                    this.receive_cli_versions(value, None, cx);
                                }
                                Push::Other { kind, value } if kind == "app.update" && crate::core::computer_name().is_none() => {
                                    // A push supersedes the cached status requested at connection.
                                    update_read.take();
                                    this.receive_app_update(&value["update"], cx);
                                }
                                _ => {}
                            }
                        }
                        if let Some(change) = arrangement {
                            crate::sidebar::receive(this, change.sidebar, change.revision, change.client_id.as_deref());
                        }
                        if let Some(change) = workspace {
                            this.workspace_receive(change.workspace, change.revision, change.client_id.as_deref());
                        }
                        // A chat gone (deleted, a new chat's space closed) lets go of what was
                        // kept for it: looked at every few seconds, not at every event.
                        if this.pruned.is_none_or(|at| at.elapsed() > Duration::from_secs(3)) {
                            this.prune();
                        }
                        let restyle = matches!(&event, StreamEvent::Push(Push::Style(_)));
                        this.refresh_order();
                        match canvas_push.as_ref().map(|(id, kind, revision)| (id.as_str(), kind.as_str(), *revision)) {
                            Some((canvas, "preview", _)) => crate::artifact_thumbs::canvas_previewed(cx, canvas),
                            Some((canvas, "created", Some(revision))) => crate::artifact_thumbs::canvas_seen(cx, canvas, revision),
                            // A pin announces the canvas at the revision it had: no change of pictures.
                            Some((canvas, "updated", revision)) => crate::artifact_thumbs::canvas_changed(cx, canvas, revision),
                            Some((canvas, "deleted", _)) => crate::artifact_thumbs::canvas_changed(cx, canvas, None),
                            _ => {}
                        }
                        cx.notify();
                        Some((changes.bootstrap, restyle, blocked))
                    })
                    .ok()
                    .flatten();
                let Some((bootstrap, restyle, blocked)) = reread else { break };
                if blocked {
                    snapshot.take();
                    styling.take();
                    update_read.take();
                    versions_read.take();
                    continue;
                }
                if bootstrap {
                    update_read = this.update(cx, |shell, cx| shell.read_app_update(cx)).ok().flatten();
                    versions_read = this.update(cx, |shell, cx| shell.bootstrap_providers(cx)).ok().flatten();
                    snapshot = this.update(cx, |shell, cx| {
                        // The core's stream (re)opened: the tiles that had no answer ask again.
                        crate::artifact_thumbs::reconnected(cx);
                        shell.refresh_snapshot(cx)
                    }).ok();
                }
                if bootstrap || restyle {
                    styling = this.update(cx, |shell, cx| shell.refresh_core_style(cx)).ok();
                }
            }
        }).detach();
    }

    /// Only the first local bootstrap may open Welcome. On reconnect, catch up with
    /// CLI changes made while the stream was away without forcing another check.
    fn bootstrap_providers(&mut self, cx: &mut Context<Self>) -> Option<gpui::Task<()>> {
        if !Self::local_window() { return None; }
        let client = &self.model.as_ref()?.client;
        let first = !self.onboarding_checked;
        if first {
            self.onboarding_checked = true;
            let status = client.call("onboarding.status", json!({}));
            cx.spawn(async move |this, cx| {
                if let Ok(status) = status.await {
                    let _ = this.update(cx, |shell, cx| shell.receive_onboarding(&status, cx));
                }
            }).detach();
        }
        let versions = client.call("provider.versions", json!({ "check": first }));
        Some(cx.spawn(async move |this, cx| {
            if let Ok(value) = versions.await {
                let _ = this.update(cx, |shell, cx| shell.receive_cli_versions(&value, None, cx));
            }
        }))
    }

    fn read_app_update(&self, cx: &mut Context<Self>) -> Option<gpui::Task<()>> {
        if crate::core::computer_name().is_some() { return None }
        let call = self.model.as_ref()?.client.call("app.update.status", json!({ "check": false }));
        Some(cx.spawn(async move |this, cx| {
            if let Ok(status) = call.await {
                let _ = this.update(cx, |shell, cx| {
                    shell.receive_app_update(&status, cx);
                    cx.notify();
                });
            }
        }))
    }

    fn receive_app_update(&mut self, status: &serde_json::Value, cx: &mut Context<Self>) {
        use crate::sidebar::{AppUpdateBanner, UpdatePhase};
        let Some(mut banner) = AppUpdateBanner::read(status) else {
            self.sidebar.app_update = None;
            return;
        };
        if !banner.can_self_update {
            // Developer and owner launchers can only open the release page.
            banner.phase = UpdatePhase::Available;
        } else if let UpdatePhase::Ready { staged_path } = &banner.phase {
            let version = banner.version.clone();
            let current = status["currentVersion"].as_str().unwrap_or_default().to_owned();
            let digest = status["stagedSha256"].as_str().unwrap_or_default().to_owned();
            let path = staged_path.clone();
            let key = (path.clone(), digest.clone());
            if status["stagedVersion"] != version || digest.len() != 64 {
                banner.phase = UpdatePhase::Error("Invalid staged update metadata".into());
            } else {
                if self.sidebar.app_update.as_ref().is_some_and(|u| u.version == version && u.verification.as_ref() == Some(&key)) {
                    return;
                }
                banner.verification = Some(key.clone());
                banner.phase = UpdatePhase::Verifying;
                cx.spawn(async move |this, cx| {
                    let result = cx.background_spawn(async move {
                        crate::update::prepare(crate::installation::layout(), path.as_ref(), &digest, &version, &current)
                    }).await;
                    let _ = this.update(cx, |shell, cx| {
                        let Some(update) = &mut shell.sidebar.app_update else { return };
                        if update.verification.as_ref() != Some(&key) { return; }
                        match result {
                            Ok(verified) => {
                                update.verified = Some(verified);
                                update.phase = UpdatePhase::ReadyToRestart;
                            }
                            Err(error) => update.phase = UpdatePhase::Error(error),
                        }
                        cx.notify();
                    });
                }).detach();
            }
        }
        if let Some(previous) = &self.sidebar.app_update {
            banner.continue_fill(previous, Instant::now());
        }
        self.sidebar.app_update = Some(banner);
    }

    pub(crate) fn transfer_update(&mut self, cancel: bool, cx: &mut Context<Self>) {
        use crate::sidebar::UpdatePhase;
        if crate::core::computer_name().is_some() { return; }
        let Some(update) = &mut self.sidebar.app_update else { return };
        let method = if cancel {
            if !matches!(update.phase, UpdatePhase::Downloading { .. }) { return; }
            "app.update.cancel"
        } else {
            if !matches!(update.phase, UpdatePhase::Available | UpdatePhase::Error(_)) { return; }
            if !update.downloadable() { return crate::panel::activity::open_outside(&update.url, cx); }
            update.verification = None;
            update.phase = UpdatePhase::Downloading { progress: None, downloaded: 0, total: None };
            "app.update.download"
        };
        let Some(model) = &self.model else {
            update.phase = UpdatePhase::Error(cadrega_i18n::t("common.update.checkFailed").into());
            return cx.notify();
        };
        let version = update.version.clone();
        let call = model.client.call(method, json!({}));
        cx.notify();
        cx.spawn(async move |this, cx| {
            let result = call.await;
            let _ = this.update(cx, |shell, cx| {
                let Some(update) = &mut shell.sidebar.app_update else { return };
                if update.version != version || update.verification.is_some() { return; }
                match result {
                    Ok(status) => shell.receive_app_update(&status, cx),
                    Err(error) => update.phase = UpdatePhase::Error(error.to_string()),
                }
                cx.notify();
            });
        }).detach();
    }

    fn update_notice(&mut self, message: String, cx: &mut Context<Self>) {
        self.browser_notice(&message, cx);
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(Duration::from_secs(4)).await;
            let _ = this.update(cx, |shell, cx| {
                if shell.sidebar.notice.as_ref().is_some_and(|(key, text)| key.is_none() && *text == message) {
                    shell.sidebar.notice = None;
                    cx.notify();
                }
            });
        }).detach();
    }

    pub fn check_for_updates(&mut self, cx: &mut Context<Self>) {
        use cadrega_i18n::{t, tf};
        let Some(model) = self.model.as_ref().filter(|_| crate::core::computer_name().is_none()) else {
            return self.update_notice(t("common.update.checkFailed").into(), cx);
        };
        let call = model.client.call("app.update.status", json!({ "check": true, "force": true }));
        self.update_notice(t("common.update.checking").into(), cx);
        cx.spawn(async move |this, cx| {
            let result = call.await;
            let _ = this.update(cx, |shell, cx| {
                let status = match result {
                    Ok(status) => status,
                    Err(error) => return shell.update_notice(format!("{} · {error}", t("common.update.checkFailed")), cx),
                };
                if let Some(error) = status["error"].as_str() {
                    return shell.update_notice(format!("{} · {error}", t("common.update.checkFailed")), cx);
                }
                shell.receive_app_update(&status, cx);
                if shell.sidebar.app_update.is_none() {
                    shell.sidebar.app_update = crate::sidebar::AppUpdateBanner::dismissed_release(&status);
                }
                if let Some(update) = &shell.sidebar.app_update {
                    let shown = format!("v{}", update.version);
                    if !shell.frame.sidebar_open {
                        crate::sidebar::arrange(shell, cadrega_sidebar::SidebarOp::SetHidden { hidden: false }, cx);
                        shell.update_notice(tf("common.update.button", &[("version", &shown)]), cx);
                    } else if shell.sidebar.notice.as_ref().is_some_and(|(_, text)| text == t("common.update.checking")) {
                        shell.sidebar.notice = None;
                    }
                    cx.notify();
                } else if status["available"] == true || status["checkedAt"].is_null() {
                    shell.update_notice(t("common.update.checkFailed").into(), cx);
                } else {
                    let shown = format!("v{}", status["currentVersion"].as_str().unwrap_or(env!("CARGO_PKG_VERSION")));
                    shell.update_notice(tf("common.update.upToDate", &[("version", &shown)]), cx);
                }
            });
        }).detach();
    }

    // The stream keeps reading fatal resets while a request or its retry timer is outstanding.
    fn refresh_snapshot(&self, cx: &mut Context<Self>) -> gpui::Task<()> {
        let generation = self.model.as_ref().unwrap().state.since();
        cx.spawn(async move |this, cx| {
            // A bootstrap the core could not be reached for is asked again, a little later
            // each time, for about half a minute: the stream asks for one only as it opens,
            // and with none the sidebar stays empty for as long as it holds.
            let mut attempt = 1;
            loop {
                let Ok(Some((since, call, workspace, sidebar, appearance))) = this.update(cx, |this, _| {
                    let model = this.model.as_ref().unwrap();
                    if !model.state.accepts_bootstrap(generation) { return None }
                    Some((model.state.since(), model.client.bootstrap(), model.client.workspace_get(), model.client.sidebar_get(), model.client.appearance_get()))
                }) else {
                    return;
                };
                let (boot, workspace, sidebar, appearance) = (call.await, workspace.await, sidebar.await, appearance.await);
                let again = matches!(boot, Err(cadrega_core_client::Error::Connection(_) | cadrega_core_client::Error::Closed)) && attempt < BOOTSTRAPS;
                let _ = this.update(cx, |this, cx| {
                    let Some(model) = this.model.as_mut() else { return };
                    if !model.state.accepts_bootstrap(since) { return }
                    let mut booted = false;
                    let mut usage = None;
                    match boot {
                        Ok(boot) => {
                            usage = boot.usage.clone();
                            let badges = boot.pull_requests.as_ref().map(cadrega_sidebar::read_pull_requests).unwrap_or_default();
                            model.state.merge_pull_requests(since, &mut model.pull_requests, badges);
                            model.state.bootstrap(since, boot);
                            booted = true;
                        }
                        Err(error) => eprintln!("core: bootstrap: {error}{}", if again { "; asked again" } else { "" }),
                    }
                    // One that could not be read leaves the window as it is styled.
                    if model.state.accepts_appearance(since) {
                        if let Ok(appearance) = appearance {
                            cadrega_i18n::apply_language_preference(appearance.as_ref().and_then(|a| a.language.as_deref()));
                            model.appearance = appearance;
                        }
                    }
                    if let Ok(snapshot) = workspace {
                        this.workspace_receive(snapshot.workspace, snapshot.revision, None);
                        this.move_activity_file(cx);
                    }
                    this.forget_lost_spaces(cx);
                    // The island's limits read the usage from the start (notch/mod.rs).
                    this.notch_bootstrapped(usage);
                    if this.model.is_none() { return }
                    if let Ok(snapshot) = sidebar {
                        crate::sidebar::receive(this, snapshot.sidebar, snapshot.revision, None);
                    }
                    // The core's workspace is not an explicit project choice.
                    if this.sidebar.directory.is_empty() {
                        this.sidebar.directory = cadrega_sidebar::NO_PROJECT.into();
                    }
                    // The fork menu's first choice for a chat that started chats.
                    this.read_orchestra_settings(cx);
                    this.refresh_order();
                    // The cold start's splash waits for the first one read, with its workspace,
                    // sidebar and appearance (splash.rs).
                    if booted {
                        crate::splash::signal(crate::splash::Signal::Bootstrap);
                    }
                    cx.notify();
                });
                if !again {
                    break;
                }
                cx.background_executor().timer(Duration::from_millis((250 << attempt).min(5000))).await;
                attempt += 1;
            }
        })
    }

    fn refresh_core_style(&self, cx: &mut Context<Self>) -> gpui::Task<()> {
        cx.spawn(async move |this, cx| {
            async {
                let Ok(list) = this.update(cx, |this, _| this.model.as_ref().unwrap().client.style_list()) else { return };
                let Ok(list) = list.await else { return };
                let Ok(doc) = this.update(cx, |this, _| this.model.as_ref().unwrap().client.style_get(&list.active)) else { return };
                let doc = doc.await.ok().flatten();
                let _ = this.update(cx, |this, cx| {
                    if let Some(model) = this.model.as_mut() {
                        model.style = doc;
                    }
                    cx.notify();
                });
            }
            .await;
            // The cold start's splash waits for the active style, read or not to be read (splash.rs).
            crate::splash::signal(crate::splash::Signal::Style);
        })
    }

    /// Asks every surface in sight for its own picture, for `--shot`; returns where each
    /// will be written, where the page's whole picture goes in window points, and how much
    /// of its top is cut off there.
    pub fn capture_surfaces(&mut self, dir: &std::path::Path) -> Vec<(String, String, [f32; 4], f32, Option<[f32; 5]>, Option<[f32; 4]>)> {
        self.captured.clear();
        let mut out = Vec::new();
        // Laid as the window stacks them: the workspace's, by their order, then the window-wide.
        let mut ids: Vec<String> = self.surfaces.ids().cloned().collect();
        let order = |id: &String| self.surfaces.placed(id).map_or((false, 0.), |p| (p.top, p.z));
        ids.sort_by(|a, b| order(a).partial_cmp(&order(b)).unwrap_or(std::cmp::Ordering::Equal));
        for id in ids {
            let Some(place) = self.surfaces.placed(&id) else { continue };
            if place.opacity <= 0.01 {
                continue;
            }
            // A second host of a page (column.rs's echo) shows the page's own picture.
            let page = id.strip_suffix("~echo").unwrap_or(&id).to_string();
            let path = dir.join(format!("{}.png", page.replace([':', '#', '/'], "_"))).to_string_lossy().to_string();
            // Only to a destination the rule allows (installation.rs `destination`).
            if page == id
                && let Some(to) = crate::installation::destination(std::path::Path::new(&path))
            {
                self.helper.send(&ToHelper::Capture { id: id.clone(), path: to.path, folder: to.folder });
            }
            let (x, y) = place.origin();
            let shown = place.window.map(|_| {
                let (sx, sy, sw, sh) = place.shown();
                [sx, sy, sw, sh]
            });
            out.push((page, path, [x, y, place.size.0 * place.scale, place.size.1 * place.scale], place.cut * place.scale, place.hole, shown));
        }
        out
    }

    /// The pages as the window shows them now, for `picture` (script.rs): a page whose still
    /// stands in its place is that still, drawn as its layer draws it (filling what shows of the
    /// page, its middle kept: `resizeAspectFill`); any other is its own picture, asked of the
    /// helper (`captured` says when it is written). The ids asked, and the layers to lay.
    pub fn picture_layers(&mut self, dir: &std::path::Path) -> (Vec<String>, Vec<crate::shot::Layer>) {
        self.captured.clear();
        let mut ids: Vec<String> = self.surfaces.ids().filter(|id| self.surfaces.placed(id).is_some_and(|p| p.opacity > 0.01)).cloned().collect();
        let order = |id: &String| self.surfaces.placed(id).map_or((false, 0.), |p| (p.top, p.z));
        ids.sort_by(|a, b| order(a).partial_cmp(&order(b)).unwrap_or(std::cmp::Ordering::Equal));
        let mut asked = Vec::new();
        let mut layers = Vec::new();
        for id in ids {
            let Some(place) = self.surfaces.placed(&id) else { continue };
            let file = dir.join(id.replace([':', '#', '/', '~'], "_")).to_string_lossy().to_string();
            let Some(still) = self.surfaces.still_shown(&id) else {
                // A second host of a page (column.rs's echo) shows the page's own picture; the agent's
                // pointer over a tab, its own page's (shell-cursor.ts).
                let page = id.strip_suffix("~echo").unwrap_or(&id).to_string();
                let path = dir.join(format!("{}.png", page.replace([':', '#', '/', '~'], "_"))).to_string_lossy().to_string();
                // Only to a destination the rule allows (installation.rs `destination`).
                let allowed = crate::installation::destination(std::path::Path::new(&path));
                if let (Some(tab), Some(to)) = (id.strip_prefix("pointer~"), allowed.clone()) {
                    self.helper.send(&ToHelper::CapturePointer { id: tab.to_string(), path: to.path, folder: to.folder });
                    asked.push(id.clone());
                } else if let (true, false, Some(to)) = (page == id, id.starts_with("pointer~"), allowed) {
                    self.helper.send(&ToHelper::Capture { id: id.clone(), path: to.path, folder: to.folder });
                    asked.push(id.clone());
                }
                let (x, y) = place.origin();
                let shown = place.window.map(|_| {
                    let (sx, sy, sw, sh) = place.shown();
                    [sx, sy, sw, sh]
                });
                layers.push(crate::shot::Layer { path, rect: [x, y, place.size.0 * place.scale, place.size.1 * place.scale], cut: place.cut * place.scale, hole: place.hole, shown });
                continue;
            };
            let hole = place.hole;
            let path = format!("{file}-still.png");
            crate::shot::save(still, &path);
            let (iw, ih) = crate::shot::image_size(still);
            let (sx, sy, sw, sh) = place.shown();
            let k = (sw / iw.max(1) as f32).max(sh / ih.max(1) as f32);
            let (w, h) = (iw as f32 * k, ih as f32 * k);
            layers.push(crate::shot::Layer { path, rect: [sx + (sw - w) / 2., sy + (sh - h) / 2., w, h], cut: 0., hole, shown: Some([sx, sy, sw, sh]) });
        }
        (asked, layers)
    }

    /// The chats the switch walks, the Panoramica's spaces and those kept live, after the chats,
    /// the sidebar's arrangement or the chat in front changed. The walk is made from the list the
    /// sidebar draws (sidebar/mod.rs `walk_sources`): this Mac's chats and every paired Computer's it
    /// lists and can read, merged or a part per Computer as it shows them; this Mac's own rules
    /// (its held chat among Completate, a started chat beside its starter) read this Mac's chats
    /// only, and the chat in front stands outside the row when it is not in it.
    pub(crate) fn refresh_order(&mut self) {
        if self.paired.batch_order { return }
        self.sync_project_links();
        let Some(model) = self.model.as_ref() else { return };
        let here = self.current.chat().and_then(ChatKey::here_id).map(str::to_string);
        let selected = here.as_deref().unwrap_or("");
        // The held chats stepped with the chats as the core says them (the drawing steps them
        // the same way: one truth); their wake is the drawing's to arm.
        let entries = self.broker.as_ref().map_or(self.staged_computers.entries(), |b| b.computers().entries());
        self.sidebar.step_held(&model.state.conversations, selected, entries, self.current.chat());
        let held = &self.sidebar.held;
        let now = self.now();
        // Last in front: this launch's, else the workspace's (chats with tabs, this Mac's), else
        // when it was read.
        let (seen, layouts) = (&self.seen, model.workspace.as_ref().and_then(|w| w.layouts.as_ref()));
        let last = |computer: &crate::front::Computer, c: &cadrega_core_client::Conversation| {
            let used = if computer.is_here() { layouts.and_then(|l| l.get(&c.id)).and_then(|l| l.used).unwrap_or(0) as f64 } else { 0. };
            let shown = ChatKey::new(computer.clone(), &c.id).and_then(|key| seen.get(&key).copied()).unwrap_or(0.);
            shown.max(used).max(c.read_at.unwrap_or(0.))
        };
        let frame = crate::sidebar::Frame {
            conversations: &model.state.conversations, approvals: &model.state.approvals, held, held_there: &self.sidebar.held_there,
            pull_requests: &model.pull_requests, selected, front: self.current.chat(),
            entries: self.broker.as_ref().map_or(self.staged_computers.entries(), |b| b.computers().entries()), now,
            directory: &self.sidebar.directory, view: &self.sidebar.computers, families: &self.sidebar.families,
            this_mac: "", this_kind: None, kept: &[],
        };
        let empty = cadrega_core_client::SidebarState::default();
        let state = model.sidebar.as_ref().unwrap_or(&empty);
        let sources = frame.sources(state);
        let mixed = crate::sidebar::merged::active_keys(&sources, &state.view);
        // Local residency and the explicit local-only walk still cover this Mac even when
        // the sidebar is filtered to another Computer.
        let active = if sources.iter().any(|s| s.computer.is_here()) {
            mixed.iter().filter(|k| k.computer().is_here()).cloned().collect()
        } else {
            model.active_here(held, selected)
        };
        let row = if model.walks_sidebar() {
            crate::sidebar::walk_sources(model, &frame, state, &sources, &last)
        } else {
            active.clone()
        };
        let current_in_walk = self.current.chat().filter(|key| crate::paired::in_walk(key, key.computer().pin().and_then(|pin| self.paired_entry(pin))));
        let order = match current_in_walk {
            Some(key) => {
                let starter = here.as_deref().and_then(|id| model.starters(id).find_map(|s| row.iter().position(|k| k.here_id() == Some(s.id.as_str()))));
                // In the overview a filtered-out chat returns like a draft. The
                // ordinary switch keeps its outside position between last and first.
                if self.pano_is_open() && starter.is_none() { row }
                else { crate::model::place_in_walk(row, key.clone(), starter) }
            }
            // A draft stands outside the sidebar row. In Panoramica it has a return point.
            None => row,
        };
        let mut spaces = crate::sidebar::merged::spaces(&mixed, (current_in_walk.is_some() || self.current.is_draft()).then_some(&self.current), self.drafts.iter().filter_map(|d| Front::here(&d.id)));
        if let Some(pano) = self.pano.as_ref() {
            // The launcher's local draft has no entry in drafts (unlike the bar's +).
            // Once visited it keeps its slot for this opening, until it is sent.
            let primary = Front::new_chat();
            if self.spaces.contains(&primary) && !spaces.contains(&primary)
                && self.launch_entry(&crate::front::Computer::Here).is_none_or(|entry| entry.open) {
                spaces.push(primary);
            }
            if let Some(drawn) = &pano.drawn_spaces {
                crate::pano::keep_order(drawn, &mut spaces);
            }
        }
        // The walk can include the front just because it is selected. Only actual
        // Activity members and drafts qualify as return points for a vertical swipe.
        let indexed = self.current.is_draft() || current_in_walk.is_some_and(|key| {
            mixed.contains(key) && sources.iter().find(|s| &s.computer == key.computer()).is_some_and(|s| {
                self.conversation_row(&self.current).is_some_and(|c|
                    cadrega_sidebar::sidebar_status(c, &s.attention, s.held) != cadrega_sidebar::SidebarStatus::Inactive)
            })
        });
        if let Some(probe) = &self.pano_probe { probe.catalog(&frame, &sources, &mixed, &order, &spaces); }
        if let Some(chat) = current_in_walk.filter(|key| order.contains(key)) { self.pano_chat = Some(chat.clone()); }
        if indexed {
            self.pano_indexed = Some(self.current.clone());
        } else if self.pano_indexed.as_ref().is_some_and(|f| f == &self.current || !spaces.contains(f)) {
            self.pano_indexed = None;
        }
        (self.order, self.spaces, self.active) = (order, spaces, active);
    }

    /// The chat in front changed: when, for the walk's "last in front".
    fn mark_seen(&mut self) {
        let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0., |d| d.as_secs_f64() * 1000.);
        if let Some(key) = self.current.chat() {
            self.seen.insert(key.clone(), at);
        }
    }

    // The switch.

    fn swipe_offset(&self) -> f32 {
        self.bounce.as_ref().map_or(self.held, Bounce::offset)
    }

    fn swipe_active(&self) -> bool {
        self.held != 0. || self.bounce.is_some()
    }

    /// Consume the inertial tail as well, so it cannot drag the next page.
    fn reset_swipe(&mut self) {
        self.held = 0.;
        self.bounce = None;
        if let Some(g) = self.gesture.as_mut().filter(|g| matches!(g.owner, Owner::Moveset)) {
            g.switched = true;
        }
    }

    fn release_swipe(&mut self, cx: &mut Context<Self>) {
        if self.held == 0. { return }
        let offset = self.held;
        self.reset_swipe();
        self.bounce = (!crate::motion::reduced_cached()).then(|| Bounce::new(offset, Instant::now()));
        cx.notify();
    }

    fn step_bounce(&mut self, now: Instant) {
        if self.bounce.as_mut().is_some_and(|bounce| bounce.step(now)) {
            self.bounce = None;
        }
    }

    /// Drag resistance and navigation use the same starting point, including
    /// a pending switch and a draft outside the row (→ first, ← last).
    fn swipe_neighbor(&self, dir: f32) -> Option<Front> {
        let pending = self.pending.as_ref().and_then(|p| p.to.chat());
        crate::model::step(&self.order, self.current.chat(), pending, dir)
            .map(Front::Chat).filter(|to| self.may_come_in(to))
    }

    /// The chat beside the one in front, in the moveset's order.
    pub fn go(&mut self, dir: f32, v: f32, cx: &mut Context<Self>) {
        // From the list as it shows now, whatever brought the chat in front.
        self.refresh_order();
        let next = self.swipe_neighbor(dir);
        if crate::switches::shell_debug().is_some() {
            let pending = self.pending_chat();
            eprintln!("moveset: {} (coming {pending:?}) {} → {next:?}", self.current, if dir > 0. { "→" } else { "←" });
        }
        match next {
            Some(to) => {
                // A step of the walk: the chat it brings in front is not read for that
                // (docs/shell.md, "A swipe does not mark a chat read").
                self.walked = to.chat().cloned();
                // The person's walk: a reminder is taken only where it rests (sidebar/later.rs `Taking`).
                self.later_brought(&to);
                self.switch_to(to, dir, v, cx);
            }
            None => self.release_swipe(cx),
        }
    }

    /// Brings a chat in front. If its surface has not drawn yet, the one in front stays until
    /// it has, with a bounded wait for cold pages. A paired Computer's chat comes only
    /// while it may be read here (`may_come_in`).
    pub fn go_to(&mut self, id: Front, dir: f32, v: f32, cx: &mut Context<Self>) {
        self.launch.restore=false;
        if self.may_come_in(&id) { self.launch_arrival(&id); }
        self.walked = None;
        self.switch_to(id, dir, v, cx);
    }

    fn switch_to(&mut self, id: Front, dir: f32, v: f32, cx: &mut Context<Self>) {
        if id == self.current && self.pending.is_none() {
            // New chat, Images and Artifacts share a single front.
            if self.swipe_active() {
                self.reset_swipe();
                cx.notify();
            }
            return;
        }
        if !self.may_come_in(&id) {
            self.release_swipe(cx);
            return;
        }
        // A new switch picks up the outgoing page where it was drawn.
        if let Some(bounce) = self.bounce.take() {
            self.held = bounce.offset();
        }
        if dir != 0. {
            self.walk_dir = dir.signum();
        }
        self.cancel_field();
        if crate::composer::host::enabled() {
            let front = match self.panel_of(&id).place_for(&id) {
                ChatPlace::Side { conversation, .. } => Front::here(conversation).unwrap_or_else(|| id.clone()),
                _ => id.clone(),
            };
            self.route_native_navigation(self.native_footer(&front).then_some(&front), cx);
        }
        self.pending = Some(Pending { to: id, dir, v, at: Instant::now() });
        if self.sight == Some(false) && self.finish_hidden_paired_switch(cx) {
            return;
        }
        self.paired_reconcile_readers(cx);
        // The composer's page hears now that the keyboard types into the chat coming.
        self.tell_front_now();
        cx.notify();
    }

    /// A paired selection out of sight can finish without waiting for an invisible animation.
    fn finish_hidden_paired_switch(&mut self, cx: &mut Context<Self>) -> bool {
        let Some(pending) = self.pending.as_ref().filter(|p| p.to.paired().is_some() && self.may_come_in(&p.to)) else { return false };
        let to = pending.to.clone();
        self.pending = None;
        self.switch = None;
        self.set_current(to, cx);
        cx.notify();
        true
    }

    pub(crate) fn cancel_pending_switch(&mut self) {
        self.cancel_field();
        self.pending = None;
        self.walked = None;
        self.reset_swipe();
    }

    fn start_pending(&mut self, now: Instant, cx: &mut Context<Self>) {
        let Some(pending) = self.pending.as_ref() else { return };
        // A reverse swipe can return to the still-visible chat before the first
        // read finishes. Release the fingers' offset even without a crossing.
        if pending.to == self.current || !self.may_come_in(&pending.to) {
            self.cancel_pending_switch();
            return;
        }
        if self.p3_hold.as_ref().is_some_and(|(front, end)| front == &pending.to && now < *end) { return }
        // A chat drawn, or one whose last picture is kept: that stands in its place while
        // its page opens, so the motion need not wait (the web's chats mount from its cache).
        // A native column waits for the composer's band and for something to show in its
        // timeline: a chat read cold took 0.2–1 s on the person's database, and came in black.
        let native = self.column_native(&pending.to);
        // A paired Computer's chat whose reader is not granted yet has nothing to draw: the switch
        // waits for it as for any chat (at most `HOLD`).
        let drawable = |shell: &Self, cx: &Context<Self>| match pending.to.chat() {
            Some(key) => match shell.timeline_of(key) {
                Some((t, id)) => t.read(cx).can_draw(id),
                None => key.computer().is_here(),
            },
            None => true,
        };
        let bot = self.is_bot(&pending.to);
        let native_transcript = self.native_transcript(&pending.to);
        let transcript_ready = if native_transcript {
            drawable(self, cx)
        } else {
            let page = crate::bot::chat_page(&pending.to);
            self.surfaces.is_ready(&page) || !bot && self.surfaces.has_still(&page)
        };
        let panel_ready = !bot || !self.bot_open() || self.surfaces.is_ready(&crate::bot::panel_page(&pending.to));
        let ready = transcript_ready && panel_ready && (!native || self.column_ready(&pending.to));
        let hold = if bot && (!native_transcript || !panel_ready) { crate::bot::COLD_HOLD } else { HOLD };
        if !ready && now.duration_since(pending.at) < hold && self.core.is_some() {
            return;
        }
        let pending = self.pending.take().unwrap();
        let to = pending.to.clone();
        let offset = self.swipe_offset();
        let from = self.set_current(pending.to, cx);
        // A switch still under way is taken from where it is (switch.rs `Switch::then`).
        self.switch = Some(match self.switch.as_ref() {
            Some(prev) => Switch::then(prev, from, &to, pending.dir, offset, pending.v, now),
            None => Switch::new(from, pending.dir, offset, pending.v, now),
        });
    }

    /// What the window keeps by chat and by tab, for those that still are: a chat deleted, a
    /// new chat's space closed, a tab closed let go of what was kept for them (a composer's
    /// band, a strip's scroll, a browser page's state with its favicon, a tab's picture as a
    /// data URL...), which until now only grew. After each change of the chats or the tabs.
    /// A paired Computer's chats are kept while its catalog lists them (`paired_fronts`).
    pub(crate) fn prune(&mut self) {
        self.pruned = Some(Instant::now());
        let Some(model) = self.model.as_ref() else { return };
        let mut fronts: std::collections::HashSet<Front> = model.state.conversations.iter().filter_map(|c| Front::here(&c.id)).collect();
        fronts.extend(self.drafts.iter().filter_map(|d| Front::here(&d.id)));
        fronts.insert(Front::new_chat());
        fronts.insert(self.current.clone());
        fronts.extend(self.paired_fronts());
        let tabs: Option<std::collections::HashSet<String>> = model.workspace.as_ref().map(|w| w.tabs.iter().map(|t| t.id.clone()).collect());
        // Maps of this Mac's pages and its workspace's owners are keyed by their local ids.
        let locals: std::collections::HashSet<String> = fronts.iter().filter_map(|f| f.local().map(str::to_string)).collect();
        let chat = |id: &str| locals.contains(id) || locals.contains(id.trim_start_matches("chat:"));
        let front = |f: &Front| fronts.contains(f);
        self.composer.retain_fronts(&fronts);
        self.column.retain_fronts(&front);
        self.residency.retain(front);
        self.seen.retain(|key, _| fronts.contains(&Front::Chat(key.clone())));
        self.floating.foot.retain(|id, _| chat(id));
        self.floating.tray.retain(|id, _| chat(id));
        // A strip's scroll and springs by its chat: a paired chat's by its key (panel/strip.rs `strip`).
        let paired: std::collections::HashSet<String> = fronts.iter().filter(|f| f.paired().is_some()).map(Front::text).collect();
        let strip = |id: &str| chat(id) || paired.contains(id);
        self.panel.strip.scroll.retain(|id, _| strip(id));
        self.panel.strip.seen.retain(|id, _| strip(id));
        self.panel.strip.motion.retain(|id, _| strip(id));
        self.deck_retain(&chat);
        // A surface's last picture, by its chat or (below) its tab; the window's own stay.
        self.captured.retain(|id, _| !id.starts_with("chat:") || chat(id));
        // By tab, once the workspace is read.
        if let Some(tabs) = tabs {
            let tab = |id: &str| tabs.contains(id.trim_start_matches("tab:"));
            // A page let go of gives its favicon's tile back, at the next frame (`favicons_gone`).
            let gone = &mut self.favicons_gone;
            self.pages.retain(|id, page| {
                let still = tab(id);
                if !still && let Some(crate::panel::browser::Favicon { source: gpui::ImageSource::Render(image), .. }) = page.favicon.take() {
                    gone.push(image);
                }
                still
            });
            self.panel.preview.retain_stills(&tab);
            // The drag springs of tabs gone (the strips' layouts keep themselves, `StripMotion::lay`).
            // A paired chat's tabs are this window's, by name (remote_tab.rs), not its workspace's.
            self.panel.strip.retain_tabs(&|id: &str| tab(id) || crate::remote_tab::parse(id).is_some());
            // A paired chat's too: which of its Subagenti tabs was last in front (`page_tab`).
            self.tabs_seen.retain(|id| tab(id) || crate::remote_tab::parse(id).is_some());
            self.captured.retain(|id, _| !id.starts_with("tab:") || tab(id));
        }
    }

    /// The chat in front becomes `to`, whatever brought it (a switch crossing, a step in the
    /// Panoramica, a menu): the one place that changes it, so every way does what a change asks.
    /// The native column's switch is done with, the chat is used now (`focused`), kept
    /// resident, seen, and the walk's order is made again. The modules that follow the chat in
    /// front notice it at their next frame. Returns the chat that was in front.
    ///
    /// A paired front writes nothing to this Mac's core and takes none of its pinned tabs.
    pub(crate) fn set_current(&mut self, to: Front, cx: &mut Context<Self>) -> Front {
        self.reset_swipe();
        if to != self.current {
            self.references.navigation += 1;
            self.close_bot_form();
        }
        if to != self.current && matches!(self.resizing, Some(Resize::Remote { .. })) { self.finish_resize(cx); }
        if to != self.current && (to.paired().is_some() || self.current.paired().is_some()) {
            self.leave_remote_target();
        } else if to != self.current {
            self.computers.panel_exposure = self.computers.panel_exposure.wrapping_add(1);
        }
        if self.field_choice.other_than(&to) { self.cancel_field(); }
        self.field_visible = false;
        self.launch_arrival(&to);
        let from = std::mem::replace(&mut self.current, to);
        if from != self.current { self.left_bot(&from); }
        crate::motion::frame_log(|| format!("model front {} at {:.0}", self.current, crate::timeline::native::epoch_ms()));
        // Brought in front another way than a switch: the composer's page hears it now too.
        self.tell_front_now();
        let current = self.current.clone();
        self.column_crossed(&current);
        // Immagini and Artefatti are the new chat's page only: another in front (a swipe, the
        // Panoramica, a shortcut) lets them go, as the sidebar's own ways there do.
        if current != Front::new_chat() {
            self.sidebar.imagine = false;
            self.sidebar.artifacts = false;
        }
        if current.paired().is_some() {
            // A paired front has no local workspace write to request its redraw.
            cx.notify();
        }
        let writes = self.coming_in(&from);
        self.write_here(writes, cx);
        self.residency.shown(&current);
        self.mark_seen();
        self.refresh_order();
        // Brought by a step of the walk, it is left unread as it is; any other way it is read
        // once in front (`see_front`), after the order above has held it among Completate.
        let walked = self.walked.take().is_some_and(|to| current.is(&to));
        self.reads.arrived(&current, walked);
        self.hold_walk_page(true, cx);
        self.paired_reconcile_readers(cx);
        self.offer_field();
        from
    }

    /// What the chat now in front asks of this Mac's core, after `from` (front.rs `coming_in`):
    /// it was used now, a pinned tab in front of `from` stays in front, its project is shown
    /// again. Nothing for a paired Computer's chat.
    fn coming_in(&self, from: &Front) -> Vec<crate::front::LocalWrite> {
        let left = self.panel_of(from);
        let model = self.model.as_ref();
        let chat = self.current.here_chat().and_then(|id| model?.state.conversation(id));
        let hidden = model.and_then(|m| m.sidebar.as_ref()).map_or(&[][..], |s| s.hidden_projects.as_slice());
        crate::front::coming_in(&self.current, &crate::front::Here { left: &left, bot: self.is_bot(&self.current), chat, hidden_projects: hidden })
    }

    /// This Mac's core asked what a front asks (front.rs `LocalWrite`): at once here, then in
    /// the core.
    fn write_here(&mut self, writes: Vec<crate::front::LocalWrite>, cx: &mut Context<Self>) {
        use crate::front::LocalWrite;
        for write in writes {
            match write {
                LocalWrite::Focus { owner, pinned } => {
                    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
                    self.workspace_op(crate::workspace::WorkspaceOp::Focus { owner, at, pinned }, cx);
                }
                LocalWrite::ShowProject { cwd } => crate::sidebar::arrange(self, cadrega_sidebar::SidebarOp::HideProject { cwd, hidden: false }, cx),
            }
        }
    }

    fn read_row(&self, key: &ChatKey) -> Option<&cadrega_core_client::Conversation> {
        match key.computer().pin() {
            Some(pin) => {
                let entry = self.paired_entry(pin)?;
                crate::paired::readable(entry)?;
                entry.rows.iter().find(|row| row.id == key.id())
            }
            None => self.model.as_ref()?.state.conversation(key.id()),
        }
    }

    fn transcript_covered(&self) -> bool {
        let overlay = self.overlay.as_ref().map(|o| (o["kind"].as_str().unwrap_or_default(), o["args"]["panel"].as_str()));
        crate::front::covers_transcript(self.settings.is_some(), overlay)
    }

    /// The same exposure governs the page's visible context, its paint report and a read.
    pub(crate) fn bot_transcript_shown(&self, page: &str) -> bool {
        self.in_sight() && !self.pano_showing() && !self.transcript_covered()
            && self.paired_bot_transcript(&self.current) && page == crate::bot::chat_page(&self.current)
            && self.surfaces.is_ready(page) && self.surfaces.placed(page).is_some_and(|p| {
                let (x, y, w, h) = p.shown();
                p.opacity > 0. && w > 0. && h > 0. && x + w > 0. && y + h > 0.
                    && x < self.frame.width && y < self.frame.height
            })
    }

    fn bot_presented_outcome(&self, key: &ChatKey) -> Option<u64> {
        let page = crate::bot::chat_page(&self.current);
        if !self.current.is(key) || !self.bot_transcript_shown(&page) { return None; }
        Some(self.surfaces.said(&page).presented_outcome?.min(self.read_row(key)?.outcome))
    }

    /// A loaded transcript holds the outcome it knew at landing. Otherwise its
    /// first committed page establishes the hold even while the window is covered.
    pub(crate) fn hold_walk_page(&mut self, at_arrival: bool, cx: &App) {
        let Some(key) = self.reads.landing.as_ref() else { return };
        let outcome = if self.native_transcript(&self.current) {
            self.timeline_of(key).and_then(|(entity, chat)| {
                let native = entity.read(cx);
                if native.subscribed_chat() != Some(chat) { return None; }
                let timeline = &native.feed.as_ref()?.timeline;
                if at_arrival { timeline.displayed_outcome() } else { timeline.page_outcome() }
            })
        } else if self.paired_bot_transcript(&self.current) {
            self.bot_presented_outcome(key)
        } else {
            self.read_row(key).map(|row| row.outcome)
        };
        if let Some(n) = outcome { self.reads.remember(key.clone(), n); }
    }

    fn presented_read(&self, place: ChatPlace<'_>, window_active: bool, cx: &App) -> crate::front::Reading {
        use crate::front::Reading;
        let front = match place {
            ChatPlace::Side { conversation, .. } => Front::here(conversation),
            _ => Some(self.current.clone()),
        };
        let Some(front) = front else { return Reading::Nothing };
        let Some(key) = front.chat() else { return Reading::Nothing };
        let row = self.read_row(key);
        let active = window_active || crate::script::SHIELD.load(std::sync::atomic::Ordering::Relaxed);
        // A side candidate is committed on the following frame. A chrome overlay can
        // close between the two frames; the callback checks all modal layers there.
        let covered = if matches!(place, ChatPlace::Side { .. }) { self.settings.is_some() }
            else { self.transcript_covered() };
        let visible = crate::front::presented(active, covered, self.pano_is_open(), self.remote_tab_covers(&self.current),
            place != ChatPlace::Card || self.floating_expanded());
        let through = if !visible || self.core.is_none() { None }
            else if matches!(place, ChatPlace::Side { .. }) {
                self.side.timeline().and_then(|t| t.read(cx).presented_outcome(key.id()))
            } else if self.native_transcript(&front) {
                self.timeline_of(key).and_then(|(t, id)| t.read(cx).presented_outcome(id))
            } else if self.paired_bot_transcript(&front) {
                if window_active { self.bot_presented_outcome(key) } else { None }
            } else {
                // Local chat pages use the local catalog once visible.
                let page = crate::bot::chat_page(&front);
                row.filter(|_| self.surfaces.is_ready(&page) && self.surfaces.placed(&page).is_some_and(|p| {
                    let (_, _, width, height) = p.shown();
                    p.opacity > 0. && width > 0. && height > 0.
                })).map(|c| c.outcome)
            };
        self.reads.reading(&front, row, through)
    }

    fn see_front(&mut self, place: ChatPlace<'_>, window: &Window, cx: &mut Context<Self>) {
        use crate::front::Reading;
        // A saved chat the person brought in front and stayed on, after its reminder, is taken
        // (sidebar/later.rs `Taking`).
        self.take_later_in_front(window, cx);
        match self.presented_read(place, window.is_window_active(), cx) {
            Reading::Nothing => {}
            Reading::Read(key, through) if matches!(place, ChatPlace::Side { .. }) => {
                // A side tab can still be displaying its picture during this frame.
                let entity = self.side.timeline();
                let shell = cx.weak_entity();
                window.on_next_frame(move |window, cx| {
                    let _ = shell.update(cx, |shell, cx| {
                        let panel = shell.panel_of(&shell.current);
                        let place = panel.place_for(&shell.current);
                        if matches!(place, ChatPlace::Side { .. }) && !shell.modal() && entity == shell.side.timeline()
                            && shell.presented_read(place, window.is_window_active(), cx) == Reading::Read(key.clone(), through) {
                            shell.read_front(key, through, cx);
                        }
                    });
                });
            }
            Reading::Read(key, through) => self.read_front(key, through, cx),
        }
    }

    fn read_front(&mut self, key: ChatKey, through: u64, cx: &mut Context<Self>) {
        if let Some(pin) = key.computer().pin() {
            let Some((attachment, owner)) = self.paired_entry(pin).and_then(|e| Some((e.attachment(), crate::paired::readable(e)?))) else { return };
            let op = crate::broker::protocol::Operation::Read(crate::broker::protocol::ReadTo::Through { through });
            if !self.broker.as_mut().is_some_and(|b| b.write(attachment, owner, key.id(), op, false)) { return; }
        } else if !self.mark_read(&key, Some(through), cx) { return; }
        self.reads.remember(key, through);
    }

    /// A removed project comes back with a chat opened or started in it (App.tsx): the folder
    /// of a chat of this Mac that is neither a Bot's nor without a project is shown again.
    fn show_project_of(&mut self, key: &ChatKey, cx: &mut Context<Self>) {
        let Some(model) = self.model.as_ref() else { return };
        let Some(c) = key.here_id().and_then(|id| model.state.conversation(id)).filter(|c| c.bot.is_none() && !c.projectless) else { return };
        if model.sidebar.as_ref().is_some_and(|s| s.hidden_projects.contains(&c.cwd)) {
            let cwd = c.cwd.clone();
            crate::sidebar::arrange(self, cadrega_sidebar::SidebarOp::HideProject { cwd, hidden: false }, cx);
        }
    }

    /// The chats whose surfaces should be open, and those to close. A page is opened only for a
    /// chat of this Mac or a draft (`Front::local`): a paired Computer's chat has none.
    fn keep(&mut self, size: (f32, f32)) {
        let at = self.current.chat().and_then(|key| self.order.iter().position(|k| k == key));
        let mut ahead: Vec<Front> = Vec::new();
        if let Some(i) = at {
            ahead.extend(self.order.get(i + 1).cloned().map(Front::Chat));
            ahead.extend(i.checked_sub(1).and_then(|j| self.order.get(j)).cloned().map(Front::Chat));
        }
        // In the Panoramica, the spaces above and below too.
        if self.pano_is_open() {
            ahead.extend([1., -1.].into_iter().filter_map(|d| crate::model::beside(&self.spaces, Some(&self.current), d)).filter(|id| !id.is_draft()));
        }
        ahead.extend(self.pending.as_ref().map(|p| p.to.clone()));
        let mut wanted = self.residency.wanted(&self.current, &ahead, &self.active);
        wanted.extend(self.switch.as_ref().map(|s| s.from.clone()));
        // Native column (column.rs, CADREGA_NATIVE_TIMELINE=1): a chat made so has no page of its own, the composer serves it.
        wanted.retain(|id| !self.column_native(id));
        let wanted: Vec<String> = wanted.iter().filter_map(|f| f.local().map(str::to_string)).collect();
        self.keep_column();
        for id in &wanted {
            let query = SurfaceQuery::Chat { conversation: id.clone() };
            let page = chat_surface(id);
            if let Some(front) = self.pending.as_ref().map(|p| &p.to).filter(|f| f.local() == Some(id.as_str()) && self.is_bot(f)) {
                let size = self.bot_page_size(front, size);
                self.surfaces.open(&self.helper, &page, query, size);
                self.surfaces.prepare_switch(&self.helper, &page, size);
            } else {
                self.surfaces.open(&self.helper, &page, query, size);
            }
        }
        // Awake out of sight, so a swipe or the Panoramica finds them drawing: those about to
        // come in (`awake_ahead`, as the tabs read ahead, and the neighbours above), the active
        // chats (the Panoramica's spaces), the one a switch leaves. The other kept chats rest `REST_AFTER` after leaving the screen, their
        // picture kept (surfaces.rs, `rest`); the chat in front is on screen.
        for (chat, until) in self.awake_ahead() {
            if let Some(id) = chat.here_id().filter(|id| wanted.iter().any(|w| w == id)) {
                self.surfaces.read_ahead(&chat_surface(id), until);
            }
        }
        let mut awake = ahead;
        awake.extend(self.active.iter().cloned().map(Front::Chat));
        awake.extend(self.switch.as_ref().map(|s| s.from.clone()));
        for id in awake.iter().filter_map(Front::local).filter(|id| wanted.iter().any(|w| w == id)) {
            self.surfaces.keep_awake(&chat_surface(id));
        }
        let open: Vec<String> = self.surfaces.ids().filter(|id| id.starts_with("chat:")).cloned().collect();
        for id in open {
            if id == "chat:new" && self.parking_artifacts() { continue; }
            if !wanted.iter().any(|w| chat_surface(w) == id) {
                self.surfaces.close_keeping_still(&self.helper, &id);
            }
        }
        self.keep_bots(size);
    }

    /// The chat a switch waits to bring in front, if one does.
    pub(crate) fn pending_chat(&self) -> Option<Front> {
        self.pending.as_ref().map(|p| p.to.clone())
    }

    /// The chats on screen besides the one in front: the one a switch is leaving, the one
    /// it waits to bring in.
    pub(crate) fn crossing_chats(&self) -> Vec<Front> {
        self.switch.iter().map(|s| s.from.clone()).chain(self.pending.iter().map(|p| p.to.clone())).collect()
    }

    // The Panoramica.

    pub fn pano_open(&mut self, cx: &mut Context<Self>) {
        if self.pano.is_none() { self.refresh_order(); }
        if self.current.paired().is_some() || self.native_panel_owner(&self.current).is_some() { self.leave_remote_target(); }
        self.end_page_press(None);
        self.cancel_field();
        if let Some(pano) = &mut self.pano { pano.chosen_space = None; }
        if self.pano_probe.is_some() && !self.pano_is_open() {
            self.measure_motion(pano_measure::Motion::Open, &self.current, cx);
        }
        let now = Instant::now();
        self.finish_resize(cx);
        self.tips.hide(cx);
        self.switch = None;
        self.reset_swipe();
        match self.pano.as_mut() {
            Some(pano) => pano.retarget(1., now),
            None => {
                self.floating_leave();
                let mut pano = Pano::opening(now);
                // Native timeline (timeline/pictures.rs): with no picture of what the chat's
                // timeline draws, it is pictured first, where it is.
                // The side chat in sight too (side_pictures.rs).
                let current = self.current.clone();
                if (self.timeline_waits(&current) || self.side_waits()) && !crate::motion::reduced_cached() {
                    pano.hold = Some(now + crate::timeline::pictures::WAIT);
                }
                self.pano = Some(pano);
            }
        }
        // The Panoramica's keys are the shell's: no page has them while it shows (keyboard.rs).
        self.settle_keyboard();
        cx.notify();
    }

    /// Closes it; with a window chosen, that tab (or the chat) comes in front and flies home.
    pub fn pano_close(&mut self, tab: Option<String>, cx: &mut Context<Self>) {
        self.close_pano_to(tab, true, cx);
    }

    /// A File command leaves the Panoramica without choosing the chat under it.
    pub(crate) fn pano_dismiss(&mut self, cx: &mut Context<Self>) {
        self.cancel_field();
        if self.pano_is_open() { self.close_pano_to(None, false, cx); }
    }

    fn close_pano_to(&mut self, tab: Option<String>, offer_field: bool, cx: &mut Context<Self>) {
        self.measure_close(tab.as_deref(), cx);
        let choose = self.pano_is_open() && match tab.as_deref() {
            Some(tab) => tab == CHAT_TAB,
            None => self.pano.as_ref().and_then(|p| p.chosen_space.as_ref()) == Some(&self.current),
        };
        self.pano_closed(true, cx);
        // The person chose the chat under it: its reminder is taken once it stays (sidebar/later.rs).
        if choose {
            self.later_brought(&self.current.clone());
        }
        if let Some(tab) = tab {
            self.select_tab(&tab, cx);
        }
        if let Some(pano) = self.pano.as_mut() {
            pano.retarget(0., Instant::now());
            pano.chosen_space = None;
        }
        if choose && offer_field { self.choose_field(self.current.clone()); }
        cx.notify();
    }

    pub(crate) fn pano_cross_from(&self) -> Option<&Front> {
        Some(&self.pano.as_ref()?.cross.as_ref()?.from)
    }

    /// A reader or its chat was retired during a crossing. Both sides stop using its images.
    pub(crate) fn pano_forget(&mut self, gone: impl Fn(&Front) -> bool) {
        if let Some(pano) = self.pano.as_mut()
            && (gone(&self.current) || pano.cross.as_ref().is_some_and(|cross| gone(&cross.from)))
        {
            pano.cross = None;
            pano.hold = None;
        }
    }

    /// The ✕ of a tab's window, centred on its top right corner (pano.rs `X_SIZE`): pressed,
    /// the tab closes, its window shrinking away and the others gliding into its room.
    fn pano_x(&self, tab: String, r: Rect, front: Front, visible: bool, cx: &mut Context<Self>) -> gpui::AnyElement {
        use crate::pano::{X_IN, X_SIZE};
        let ink = &self.theme.bar;
        let over = self.pano.as_ref().is_some_and(|p| p.over_x.as_deref() == Some(tab.as_str()));
        let (over_tab, close_tab) = (tab.clone(), tab.clone());
        let expected = self.tab_target(&front,&tab);
        div()
            .id(gpui::SharedString::from(format!("pano-x-{tab}")))
            .absolute()
            .left(px(r.w - X_IN - X_SIZE / 2.))
            .top(px(X_IN - X_SIZE / 2.))
            .size(px(X_SIZE))
            .rounded_full()
            .bg(if over { ink.chip_hover_ring } else { ink.ground })
            .border_1()
            .border_color(if over { ink.chip_hover_ring } else { ink.window_edge })
            .flex()
            .items_center()
            .justify_center()
            .text_color(if over { ink.current } else { ink.idle })
            .child(crate::kit::assets::icon("close").size(px(11.)).strokes(2.))
            .on_hover(cx.listener(move |this, hovered: &bool, _, cx| {
                if let Some(pano) = this.pano.as_mut() {
                    if *hovered {
                        pano.over_x = Some(over_tab.clone());
                    } else if pano.over_x.as_deref() == Some(over_tab.as_str()) {
                        pano.over_x = None;
                    }
                    cx.notify();
                }
            }))
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_click(cx.listener(move |this, _, _, cx| {
                if visible && this.current == front && this.tab_target(&front,&close_tab) == expected { this.pano_close_tab(close_tab.clone(), cx) }
            }))
            .into_any_element()
    }

    /// Closes a tab from the Panoramica: its window shrinks and fades where it is while the
    /// others glide to their new places; its page closes once it has gone (`pano_closed`).
    pub(crate) fn pano_close_tab(&mut self, tab: String, cx: &mut Context<Self>) {
        if crate::remote_tab::is_browser(&tab) {
            if let Some(aim) = self.browser_aim(&self.current, &tab) {
                self.remote_browser_command(&aim,crate::remote_tab::browser::Op::Close,None,cx);
            } else {self.browser_notice(cadrega_i18n::t("shell.remote.thisPageCantBeClosed"),cx);}
            return;
        }
        // One still on its way goes at once: two quick ✕ close two tabs.
        self.pano_closed(true, cx);
        let now = Instant::now();
        let owner = self.current.text();
        let Some(pano) = self.pano.as_mut() else { return };
        let Some(rect) = pano.rects.get(&tab).copied() else { return };
        pano.glide = Some(crate::pano::Glide { from: pano.rects.clone(), at: now });
        pano.closing = Some(crate::pano::Closing { tab, owner, rect, at: now });
        pano.hover = None;
        pano.over_x = None;
        cx.notify();
    }

    /// A new tab of the chat in front from the Panoramica's bar: a window more, growing in its
    /// place while the others glide to make room for it; the Panoramica stays.
    pub(crate) fn pano_new_tab(&mut self, cx: &mut Context<Self>) {
        if self.current.local().is_none() { return }
        self.pano_closed(true, cx);
        let id = self.new_tab(cx);
        // A Bot's chat has no tabs (bot.rs): no window of one will ever show there.
        let bot = self.is_bot(&self.current);
        if let Some(pano) = self.pano.as_mut().filter(|_| !bot) {
            pano.arriving = Some((id, Instant::now(), None));
        }
        cx.notify();
    }

    /// A window more in the Panoramica, growing in its place while the others make room (a
    /// paired chat's tab opened from its bar, remote_tab/panel.rs `remote_choose`).
    pub(crate) fn pano_arriving(&mut self, tab: String) {
        if let Some(pano) = self.pano.as_mut() {
            pano.arriving = Some((tab, Instant::now(), None));
        }
    }

    /// The tab on its way out, once its window has gone (or `now`, at once): its page closes
    /// and the core hears it (strip.rs `close_tabs_of`), freeing what the page held.
    fn pano_closed(&mut self, now: bool, cx: &mut Context<Self>) {
        let done = self.pano.as_ref().and_then(|p| p.closing.as_ref()).is_some_and(|c| now || c.step(Instant::now()).2);
        if let Some(closing) = done.then(|| self.pano.as_mut().and_then(|p| p.closing.take())).flatten() {
            if let Some(front) = Front::parse(&closing.owner).filter(|f| f.paired().is_some() || crate::remote_tab::RemoteTab::for_owner(f, &closing.tab).is_some()) {
                self.apply_panel_op(&front, crate::remote_tab::Change::CloseId(closing.tab), cx);
            } else {
                self.close_tabs_of(&closing.owner, vec![closing.tab], cx);
            }
        }
    }

    /// One transform for a chat and its Riepilogo, including a gesture held
    /// short of a switch. Never attach a skipped owner's content to a new one.
    pub(crate) fn chat_travel(&self, owner: &Front) -> (f32, f32) {
        if owner == &self.current {
            let (x, opacity) = self.switch.as_ref().map_or((0., 1.), |sw| sw.placement(false));
            let offset = self.swipe_offset();
            return (x + offset, opacity * (1. - (offset.abs() / 1000.).min(0.12)));
        }
        self.switch.as_ref().filter(|sw| owner == &sw.from).map_or((0., 0.), |sw| sw.placement(true))
    }

    pub(crate) fn pano_is_open(&self) -> bool {
        self.pano.as_ref().is_some_and(|p| p.is_open())
    }

    /// The Panoramica on screen: open, opening or on its way back.
    pub(crate) fn pano_showing(&self) -> bool {
        self.pano.is_some()
    }

    /// How far open the last frame drew the Panoramica, while it shows (pano_morph.rs).
    pub(crate) fn pano_drawn(&self) -> Option<f32> {
        self.pano.as_ref().map(|p| p.drawn)
    }

    /// The Panoramica itself, for the checks that drive its spring frame by frame.
    #[cfg(test)]
    pub(crate) fn pano_for_test(&mut self) -> &mut Option<Pano> {
        &mut self.pano
    }

    /// The person can see the window (sight.rs): not hidden, minimised or covered.
    pub(crate) fn in_sight(&self) -> bool {
        self.sight != Some(false)
    }

    /// The Panoramica waits where it is for a picture.
    pub(crate) fn pano_holding(&self, now: Instant) -> bool {
        self.pano.as_ref().is_some_and(|p| p.holding(now))
    }

    /// The Panoramica's scale is changing (`Pano::scaling`): opening, closing, a chat crossing in
    /// it, a tab arriving or shrinking away, the windows gliding. What every text drawn in it
    /// reads to be quantized while it changes (`moving_text`), the side chats' titles too.
    pub(crate) fn pano_moving(&self) -> bool {
        self.pano.as_ref().is_some_and(|p| p.scaling(Instant::now()))
    }

    /// The Panoramica held for a picture goes on once neither the chat in front nor the side
    /// chat in sight waits for one (timeline/pictures.rs, side_pictures.rs); a chat crossing
    /// in it, once it has any picture (`crossing_waits`): never on its measure (`column_ready`).
    pub(crate) fn pano_release(&mut self, now: Instant) {
        if !self.pano_holding(now) {
            return;
        }
        let current = self.current.clone();
        let opening = !self.timeline_waits(&current) && !self.side_waits();
        let crossing = !self.crossing_waits(&current);
        if let Some(pano) = self.pano.as_mut() {
            pano.release_held(opening, crossing, now);
        }
    }

    /// A chat crossing into the Panoramica is held out of sight, waiting for its first picture.
    pub(crate) fn pano_crossing_held(&self) -> bool {
        self.pano.as_ref().is_some_and(|pano| pano.cross.as_ref().is_some_and(|c| c.hold.is_some()))
    }

    /// The chat in front's picture came back: what waited for it goes on, whatever size it was
    /// taken at (it shows centred and cut until one of the new size comes); the opening still
    /// waits for the side chat in sight's own.
    pub(crate) fn pano_picture_arrived(&mut self, now: Instant) {
        let opening = !self.side_waits();
        if let Some(pano) = self.pano.as_mut() {
            pano.release_held(opening, true, now);
        }
    }

    fn chat_moving(&self) -> bool {
        self.switch.is_some() || self.pending.is_some() || self.swipe_active()
    }

    /// Nothing of the moveset moves or waits: no switch, no drag or return, no resize.
    pub(crate) fn moveset_rests(&self) -> bool {
        !self.chat_moving() && self.resizing.is_none()
    }

    /// Before the first bar frame or immediately after creating a space, use the order
    /// about to be drawn. A second fast step must start at the actual new chip.
    pub(crate) fn drawn_spaces(&self) -> &[Front] {
        self.pano.as_ref().and_then(|p| p.drawn_spaces.as_deref())
            .filter(|drawn| drawn.contains(&self.current) || !self.spaces.contains(&self.current))
            .unwrap_or(&self.spaces)
    }

    pub(crate) fn record_drawn_spaces(&mut self, chips: Vec<Front>) {
        if let Some(pano) = &mut self.pano { pano.drawn_spaces = Some(chips); }
    }

    fn pano_vertical(&self, dir: f32) -> Option<&Front> {
        let drawn = self.drawn_spaces();
        let ready = |f: &Front| self.spaces.contains(f) && self.may_come_in(f);
        if self.model.is_some() && self.pano_indexed.as_ref() != Some(&self.current) {
            // From outside Activity either direction returns to the last indexed chat.
            self.pano_indexed.as_ref().filter(|f| drawn.contains(f) && ready(f))
                .or_else(|| drawn.iter().find(|f| **f != self.current && ready(f)))
        } else {
            crate::pano::space_beside(drawn, &self.current, dir, ready)
        }
    }

    /// Only the two possible moves, in the direction of the last swipe first.
    pub(crate) fn pano_neighbours(&self) -> impl Iterator<Item = &Front> {
        let first = self.pano_vertical(self.pano_dir);
        first.into_iter().chain(self.pano_vertical(-self.pano_dir).filter(move |f| Some(*f) != first))
    }

    /// Two fingers or the keys in the Panoramica: sideways the moveset's order (the sidebar's,
    /// as outside it), up and down its spaces (the active chats and the new chats made).
    pub(crate) fn pano_go(&mut self, dir: f32, vertical: bool, cx: &mut Context<Self>) {
        let before = self.pano_probe.as_ref().map(|_| if vertical {
            self.drawn_spaces().iter().map(Front::text).collect::<Vec<_>>()
        } else { self.order.iter().map(ChatKey::text).collect() });
        let next = if vertical {
            self.pano_vertical(dir).cloned()
        } else {
            self.refresh_order();
            if self.current.chat().is_none_or(|key| !self.order.contains(key)) {
                // From outside the horizontal walk do not wrap to its cold tail.
                self.pano_chat.as_ref().filter(|key| self.order.contains(key))
                    .or_else(|| self.spaces.iter().filter_map(Front::chat).find(|key| self.order.contains(key)))
                    .or_else(|| self.order.first()).cloned().map(Front::Chat)
            } else {
                crate::model::beside(&self.order, self.current.chat(), dir).map(Front::Chat)
            }
        };
        if let Some(before) = before {
            let row: Vec<_> = if vertical { self.drawn_spaces().iter().map(Front::text).collect() }
                else { self.order.iter().map(ChatKey::text).collect() };
            pano_measure::wheel("step", json!({"front":self.current.text(),"vertical":vertical,"dir":dir,"before":before,
                "order":row,"next":next.as_ref().map(Front::text)}));
        }
        if let Some(next) = next {
            // A step of the walk, as outside the Panoramica (`go`).
            self.walked = next.chat().cloned();
            self.pano_preview(next, dir, vertical, cx);
        }
    }

    /// The Panoramica's "+": a new chat, a space of its own after the others, comes in from the
    /// right; the one before stays where it was, to be gone back to.
    pub(crate) fn new_space(&mut self, cx: &mut Context<Self>) {
        let mut n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis());
        while self.drafts.iter().any(|d| d.id == format!("new:{n}")) {
            n += 1;
        }
        let id = format!("new:{n}");
        if crate::switches::shell_debug().is_some() {
            eprintln!("moveset: a new chat's space, {id}, after {} spaces", self.spaces.len());
        }
        let front = Front::Draft(crate::front::Computer::Here, id.clone());
        if !self.may_come_in(&front) { return }
        // The + is a real control until its last painted frame, including the closing fade.
        self.pending = None;
        self.pano_go_to(front.clone(), 1., false, cx);
        if self.current != front { return }
        if self.pano_is_open() && let Some(pano) = &mut self.pano { pano.chosen_space = Some(front); }
        self.drafts.push(Draft { id, directory: self.sidebar.directory.clone() });
        self.sidebar.imagine = false;
        self.sidebar.artifacts = false;
        self.refresh_order();
    }

    /// A new chat's × in the Panoramica's bar: its space goes, with its tabs; in front, the
    /// space before it comes in (after it, for the first).
    pub(crate) fn close_space(&mut self, id: &str, cx: &mut Context<Self>) {
        let Some(at) = self.drafts.iter().position(|d| d.id == id) else { return };
        let space = Front::Draft(crate::front::Computer::Here, id.to_string());
        if self.current == space {
            let drawn = self.drawn_spaces();
            let (back, dir) = [-1., 1.].into_iter().find_map(|dir| {
                crate::pano::space_beside(drawn, &space, dir, |f| self.spaces.contains(f) && self.may_come_in(f))
                    .map(|f| (f.clone(), dir))
            }).unwrap_or_else(|| (Front::new_chat(), 1.));
            // Retiring the visible draft is conditional on actually moving away from it.
            if !self.may_come_in(&back) { return }
            self.pending = None;
            self.pano_go_to(back, dir, false, cx);
            if self.current == space { return }
        }
        self.drafts.remove(at);
        let ops = self.space_gone(id);
        self.apply(ops, cx);
        self.refresh_order();
        cx.notify();
    }

    /// The ops that take a new chat's space away with its tabs, whose pages close first:
    /// `forget` keeps a tab whose page is open, for the browser to close, and the browser
    /// keeps the pages of its own home, which a new chat's tabs browse under.
    fn space_gone(&self, id: &str) -> Vec<serde_json::Value> {
        let Some(doc) = self.model.as_ref().and_then(|m| m.workspace.as_ref()) else { return Vec::new() };
        let mut ops: Vec<serde_json::Value> = doc
            .tabs
            .iter()
            .filter(|t| t.owner.as_deref() == Some(id))
            .map(|t| {
                self.send_named_page_close(t);
                serde_json::json!({ "type": "tab.close", "owner": id, "tabId": t.id })
            })
            .collect();
        ops.push(serde_json::json!({ "type": "forget", "owners": [id] }));
        ops
    }

    /// The Panoramica's new chats last for the run: the spaces of an earlier one are gone, and
    /// their tabs go as a space's × takes them. Never in a window on another Computer
    /// (`lost_spaces`).
    fn forget_lost_spaces(&mut self, cx: &mut Context<Self>) {
        let Some(doc) = self.model.as_ref().and_then(|m| m.workspace.as_ref()) else { return };
        let lost = lost_spaces(doc, &self.drafts, crate::core::window().is_some());
        let ops: Vec<serde_json::Value> = lost.iter().flat_map(|id| self.space_gone(id)).collect();
        if !ops.is_empty() {
            self.apply(ops, cx);
        }
    }

    /// A chat started in a new chat's page: that page is no longer a space, and the chat comes
    /// in front if the page still was (a late answer does not take the person away).
    pub(crate) fn created(&mut self, conversation: String, draft: Option<String>, cx: &mut Context<Self>) {
        let draft = draft.unwrap_or_else(|| cadrega_core_client::NEW_CHAT.to_string());
        // A page of this Mac names a chat of this Mac.
        let Some(key) = ChatKey::here(&conversation) else { return };
        self.drafts.retain(|d| d.id != draft);
        let conversation = Front::Chat(key.clone());
        let draft = Front::Draft(crate::front::Computer::Here, draft);
        // Same slot, new identity. A catalogue update can beat the creation reply.
        if let Some(pano) = &mut self.pano {
            if self.pano_indexed.as_ref() == Some(&draft) { self.pano_indexed = Some(conversation.clone()); }
            for row in std::iter::once(&mut self.spaces).chain(pano.drawn_spaces.iter_mut()) {
                if row.contains(&draft) {
                    row.retain(|f| f != &conversation);
                    if let Some(slot) = row.iter_mut().find(|f| **f == draft) {
                        *slot = conversation.clone();
                    }
                }
            }
        }
        // Started in a project the sidebar no longer showed, it brings it back, in front or not.
        self.show_project_of(&key, cx);
        let here = self.current == draft || self.pending_chat().is_some_and(|p| p == draft);
        if here {
            if self.pano_is_open() {
                self.pano_go_to(conversation, 1., false, cx);
            } else {
                self.go_to(conversation, 1., 0., cx);
            }
        }
        self.refresh_order();
    }

    /// The launcher's «Lavora in» (`chat.new` from a page's chip): a new chat on this Mac, or on a
    /// paired Computer, its composer page in its new chat's mode in this window (its projects and
    /// models that Computer's). Asked by `page` (None: this Mac's composer page; Some: that
    /// Computer's), served only while that page shows the launcher with the chip on
    /// (`launcher::may_ask`), and only for a Computer «Lavora in» offers (`launcher::may_offer`).
    /// Anything else is said and left.
    pub(crate) fn chat_new(&mut self, page: Option<&crate::front::Pin>, computer: Option<String>, draft: Option<&str>, visit: Option<u64>, cx: &mut Context<Self>) {
        if !self.launch_visit(page,draft,visit) {
            let who = page.map_or_else(|| "this Mac's composer page".to_string(), |pin| format!("«{}»'s page", self.paired_entry(pin).map_or("?", |e| e.name.as_str())));
            return eprintln!("launcher: a new chat asked by {who}, which does not show the launcher now: nothing comes in front");
        }
        let on = match computer.as_deref() {
            None => crate::front::Computer::Here,
            Some(text) => match crate::front::Pin::new(text).filter(|p|self.launcher_offers(p) && self.launch_selectable(p)) {
                Some(pin) => crate::front::Computer::Paired(pin),
                None => return self.refuse_launch(cadrega_i18n::t("shell.launcher.computerUnavailable"),cx),
            },
        };
        self.choose_launch(on,crate::launcher::Intent::Switch,cx);
    }

    pub(crate) fn pano_preview(&mut self, next: Front, dir: f32, vertical: bool, cx: &mut Context<Self>) {
        if !self.pano_is_open() || !self.may_come_in(&next) { return }
        self.pending = None;
        self.pano_go_to(next.clone(), dir, vertical, cx);
        if self.current == next && let Some(pano) = &mut self.pano { pano.chosen_space = Some(next); }
    }

    pub fn pano_go_to(&mut self, next: Front, dir: f32, vertical: bool, cx: &mut Context<Self>) {
        if next == self.current || !self.may_come_in(&next) {
            return;
        }
        // A tab of the chat left still shrinking away closes at once, and its neighbours'
        // glide ends with it: neither belongs to the chat coming (as `pano_close_tab`).
        self.pano_closed(true, cx);
        if let Some(pano) = self.pano.as_mut() {
            pano.glide = None;
        }
        if self.pano_probe.is_some() && self.pano_is_open() {
            self.measure_motion(pano_measure::Motion::Cross, &next, cx);
        }
        if crate::switches::shell_debug().is_some() {
            eprintln!("moveset: in the Panoramica, {} → {next}{}", self.current, if vertical { " (up or down)" } else { "" });
        }
        let from = self.set_current(next, cx);
        let now = Instant::now();
        // Native timeline (timeline/pictures.rs): a chat coming with any picture crosses at once,
        // on its last one (the new one replaces it as it comes); one with none waits out of
        // sight, laid out and measured, until its first comes, `CROSS_WAIT` at most.
        let to = self.current.clone();
        let waits = self.crossing_waits(&to) && !crate::motion::reduced_cached();
        if vertical && dir != 0. {
            self.pano_dir = dir.signum();
        }
        if let Some(pano) = self.pano.as_mut() {
            pano.chosen_space = None;
            pano.cross_to(from, &to, dir, vertical, now);
            // A tab asked for from the bar was the chat left's: its window will not show here.
            pano.arriving = None;
            if waits && let Some(cross) = pano.cross.as_mut() {
                cross.hold_until(now + crate::timeline::pictures::CROSS_WAIT);
            }
        }
        cx.notify();
    }

    fn modifiers(&mut self, m: &gpui::Modifiers, cx: &mut Context<Self>) {
        let double = self.model.as_ref().and_then(|m| m.appearance.as_ref()).map_or(true, |a| a.double_command);
        match self.command.modifiers(m, Instant::now()) {
            // Moveset off (Impostazioni › Moveset): ⌘ alone neither opens nor closes it.
            Tap::Once if double && self.pano_is_open() => {
                self.command.spend();
                self.pano_close(None, cx)
            }
            Tap::Twice if double && !self.pano_is_open() => self.pano_open(cx),
            _ => {}
        }
    }

    /// An overflowing bar scrolls horizontally. Use the same gesture and locked
    /// axis as the canvas, including Started/Ended and the inertial tail. Leave
    /// undecided and vertical deltas for `wheel` to consume exactly once.
    pub(crate) fn pano_bar_delta(&mut self, event: &ScrollWheelEvent) -> Option<f32> {
        let p = match event.delta {
            ScrollDelta::Pixels(p) => p,
            ScrollDelta::Lines(l) => return (l.x != 0.).then_some(l.x * 40.),
        };
        let mut drag = self.pano_drag.unwrap_or_default();
        let dx = f32::from(p.x);
        drag.delta(event.touch_phase, dx, f32::from(p.y), Instant::now());
        if drag.axis != Some(true) { return None }
        drag.done = true;
        self.pano_drag = Some(drag);
        Some(dx)
    }

    /// Two fingers while the Panoramica is open, or with ⌘: up with ⌘ opens it, down with ⌘
    /// closes it; in it, sideways or up and down change chat.
    fn pano_wheel(&mut self, phase: gpui::TouchPhase, dx: f32, dy: f32, command: bool, cx: &mut Context<Self>) -> bool {
        let open = self.pano_is_open();
        if !open && !command {
            self.pano_drag = None;
            return false;
        }
        let before = self.pano_drag.map(|w| (w.sum, w.axis, w.done));
        // A new gesture: a touch begun, or (no fingers down) a pause since the last delta.
        self.pano_drag.get_or_insert_default().delta(phase, dx, dy, Instant::now());
        let Some(crate::pano::Wheel { sum: (sx, sy), axis, done, .. }) = self.pano_drag.as_mut() else { return false };
        let (sideways, up) = (axis.unwrap_or(false), *sy);
        if open && self.pano_probe.is_some() {
            let travel = if sideways { *sx } else { up };
            pano_measure::wheel("gesture", json!({"phase":format!("{phase:?}"),"dx":dx,"dy":dy,"command":command,
                "before":before,"axis":axis,"done":done,"travel":travel,
                "go":!*done && axis.is_some() && !command && travel.abs() >= 60.}));
        }
        if *done || axis.is_none() {
            return open || axis.is_none();
        }
        if !sideways && command && up > 40. && !open {
            *done = true;
            self.pano_open(cx);
        } else if !sideways && command && up < -40. && open {
            *done = true;
            self.pano_close(None, cx);
        } else if open && !command {
            let travel = if sideways { *sx } else { up };
            if travel.abs() >= 60. {
                *done = true;
                self.pano_go(travel.signum(), !sideways, cx);
            }
        } else if !open {
            // ⌘ and sideways, outside the Panoramica: the switch's, not this.
            self.pano_drag = None;
            return false;
        }
        true
    }

    /// A chat's frame in the Panoramica (its panel open while it has a tab), its panel, and its
    /// home there (`pano_windows`; `pano_timeline_size` pictures its timeline at that size).
    pub(crate) fn pano_home(&self, conversation: &Front) -> (Frame, Panel, Rect) {
        let (mut frame, panel) = self.frame_for(conversation);
        // Its windows are laid out from where each rests at home: the panel's edge on its way
        // there (the last tab closed closes the panel) moved the chat's home under them, and the
        // chat's window jumped back to its old size half way through its glide.
        frame.moving = None;
        // A tab of the chat in front on its way out (pano.rs `Closing`) counts as gone from its
        // first frame: the windows glide at once to where they rest once it has (the last tab
        // closing gives the chat its whole column back), rather than to where they stood with
        // it and then, as it closed, a jump to their new size.
        let closing_id = self.pano.as_ref().filter(|_| *conversation == self.current).and_then(|p| p.closing.as_ref()).map(|c| c.tab.clone());
        let remaining = panel.tabs.iter().filter(|t| closing_id.as_deref() != Some(t.id.as_str())).count();
        // The chat's home is where it is (its whole column with its tabs hidden: it lands there,
        // not where it would be beside them); the tabs' home is the panel's body, as if open.
        frame.panel_open = remaining > 0;
        let chat_home = crate::pano::chat_home(frame, panel.open);
        (frame, panel, chat_home)
    }

    /// A chat's windows in the Panoramica, `p` of the way from home, moved by `shift` (by
    /// row) and faded by `opacity`: placed as surfaces, and returned as hit rectangles with
    /// what choosing each brings in front.
    fn pano_windows(&mut self, view: id, conversation: &Front, (frame, panel, chat_home): (Frame, Panel, Rect), p: f32, shift: &dyn Fn(f32) -> (f32, f32), opacity: f32, window:&mut Window,cx:&mut Context<Self>) -> Vec<crate::pano::Laid> {
        // Its tabs' owner in this Mac's workspace (a paired Computer's chat has none: no tab).
        let owner = conversation.local().unwrap_or_default().to_string();
        let regions = frame.regions();
        let workspace = regions.workspace;
        let body = regions.body.unwrap_or(workspace);
        let page_frame = frame.page_frame();
        let page_body = page_frame.regions().body.unwrap_or(body);
        let anchor = if panel.swapped && !panel.full { 0. } else { 1. };
        // The tab on its way out keeps the size its page has beside the chat.
        let leaving_body = Frame { panel_open: true, ..page_frame }.regions().body.unwrap_or(body);
        // The chat's window is its pane, header included, as Moveset.tsx lays it out.
        let head = if chat_home.y >= crate::layout::HEADER { crate::layout::HEADER } else { 0. };
        let chat_window = Rect { y: chat_home.y - head, h: chat_home.h + head, ..chat_home };
        // The chat in front's tab on its way out leaves the grid at once, the others gliding to
        // their new places from where they were (pano.rs `Closing`, `Glide`).
        let now = Instant::now();
        let front_chat = *conversation == self.current;
        // A local tab is in the projection on the first frame after the click.
        // The others start gliding to make room in that same frame.
        let mut fresh = false;
        let arriving = self.pano.as_mut().filter(|_| front_chat).and_then(|pano| {
            let (id, asked, at) = pano.arriving.as_mut()?;
            if !panel.tabs.iter().any(|t| t.id == *id) {
                // One that never comes (its op refused or lost) is waited for a second, no
                // longer: the Panoramica draws every frame while it waits.
                if now.duration_since(*asked) > crate::pano::ARRIVE_WAIT {
                    pano.arriving = None;
                }
                return None;
            }
            fresh = at.is_none();
            let at = *at.get_or_insert(now);
            let id = id.clone();
            if now.duration_since(at) >= crate::pano::ARRIVE {
                pano.arriving = None;
            }
            Some((id, crate::pano::arrival(at, now)))
        });
        let (closing, glide, shown_x) = match self.pano.as_mut().filter(|_| front_chat) {
            Some(pano) => {
                let glide = if fresh { Some(crate::pano::Glide { from: pano.rects.clone(), at: now }) } else { pano.glide.take() };
                (pano.closing.as_ref().map(|c| (c.tab.clone(), c.step(now))), glide, pano.over_x.clone().or(pano.hover.clone()))
            }
            None => (None, None, None),
        };
        let glide_to = |id: &str, r: Rect| glide.as_ref().map_or(r, |g| g.rect(id, r, now));
        let tabs: Vec<&cadrega_core_client::WorkspaceTab> = panel.tabs.iter().filter(|t| closing.as_ref().is_none_or(|(id, _)| *id != t.id)).collect();
        let grid = self.pano.as_mut().unwrap().grids.layout(frame, panel.open, tabs.len());
        // Corners of 14 to 40 in the windows' own pixels, about 11 on screen once laid out.
        let s = grid.first().map_or(1., |(g, _)| g.w / chat_window.w.max(1.));
        let radius = (14f32.max((11. / s.max(0.01)).min(40.)) * s) * p.clamp(0., 1.);
        let mut hits = Vec::new();
        let (g, row) = grid[0];
        let (sx, sy) = shift(row);
        // How far a window at its fullest is from home: the chat's, and the tab in front's.
        let reach = |a: Rect, b: Rect| (a.x - b.x).abs().max((a.y - b.y).abs()).max((a.w - b.w).abs()).max((a.h - b.h).abs());
        // A chat floating over its tab is no column at home: its card goes down out of the
        // room as the Panoramica opens, and its window comes in where it stands, as the tabs out
        // of sight do; closing, the window goes first and the card comes up into its place.
        let place = panel.place_for(conversation);
        let card = self.column_native(conversation) && front_chat && place == ChatPlace::Card;
        let hidden_column = card || matches!(place, ChatPlace::Side { .. });
        let (r, chat_fade) = if hidden_column {
            let delay = if card { CARD_WAY } else { 0. };
            let q = crate::motion::smooth((p - delay) / 0.5);
            let grow = 0.9 + 0.1 * q;
            (Rect { x: g.x + g.w * (1. - grow) / 2., y: g.y + g.h * (1. - grow) / 2., w: g.w * grow, h: g.h * grow }.offset(sx, sy), q)
        } else {
            (glide_to(CHAT_TAB, chat_window.lerp(g, p).offset(sx, sy)), 1.)
        };
        let mut far = if hidden_column { 0. } else { reach(g, chat_window) };
        crate::motion::frame_log(|| format!("  window {} at {:.1} {:.1} w {:.1} h {:.1}", short(&conversation.text()), r.x, r.y, r.w, r.h));
        // Its content at the scale its window's height gives, from the window's left and cut to
        // it: the windows keep their height while the chat's home changes shape under one (a tab
        // opened, or the last one closed, makes it narrow or wide), and the text keeps its size
        // and its place as the window narrows or widens round it. Scaled by the width, it shrank
        // to a third under a frame of the same height and grew back as the frame widened.
        let k = r.h / chat_window.h.max(1.);
        // Interpolating two grids preserves heights and widths independently.
        // Derive the visible width from the interpolated box at its actual scale.
        let shown_w = if frame.chrome.is_some() && glide.is_none() { r.w / k.max(1e-4) } else { chat_window.w };
        let content_w = shown_w * k;
        let chat_id = crate::bot::chat_page(conversation);
        // Under its header, which is drawn natively (`header::picture`).
        let at = (r.x, r.y + head * k);
        if card && p < CARD_WAY {
            // Its page is the card's until the card has gone (below).
        } else if self.column_native(conversation) {
            // Native column (column.rs, CADREGA_NATIVE_TIMELINE=1): a window is a chat's column,
            // laid out as one even for a chat that floats at home, which keeps its context there
            // (no activity panel) but not its card.
            let opacity = opacity * chat_fade;
            let floating = place == ChatPlace::Card;
            let within = (content_w > r.w + 0.5).then_some(r);
            let column = crate::column::ColumnPlace { at, size: (shown_w, chat_home.h), scale: k, opacity, radius, floating, within, ..crate::column::ColumnPlace::home(chat_home, 0., opacity) };
            self.place_column(view, conversation, column);
        } else {
            // Wider than its window: the part of it the window shows.
            let window = (content_w > r.w + 0.5).then(|| [0., 0., r.w / k.max(1e-4), chat_home.h]);
            let visible = Place { size: (shown_w, chat_home.h), at, scale: k, opacity: opacity * chat_fade, radius, top: false, z: 0., cut: 0., hole: None, window };
            let page = visible.reveal(crate::pano::chat_home(page_frame, panel.open).w, 0.5);
            self.surfaces.place(view, &self.helper, &chat_id, page);
        }
        hits.push(crate::pano::Laid { rect: r, id: CHAT_TAB.to_string(), radius, opacity: opacity * chat_fade, scale: k, header: (head > 0.).then(|| conversation.clone()), row: None, closing: false, closable: false,
            home: chat_window, grid: g.offset(sx, sy), travels: !hidden_column, grid_row: row.round() as usize });
        let front = panel.active.clone().filter(|_| panel.open);
        let mut order = 0.;
        // The tabs not in front come in one after the other, each a little later than the one
        // before: 0.12 of the way apart while they are few, closer when they are many, so that
        // the last one is whole when the Panoramica is open. At 0.12 whatever their number, the
        // fifth stayed half faded and the eighth never showed (seen 2026-11-13 with ten side
        // chats: each takes 0.55 of the way to come in, and the way ends at 1).
        let others = tabs.iter().filter(|tab| front.as_deref() != Some(tab.id.as_str())).count();
        let apart = crate::pano::stagger(others);
        for (t, tab) in tabs.iter().enumerate() {
            let (g, row) = grid[t + 1];
            let (sx, sy) = shift(row);
            // Flown from home: the tab in front, unless it is the one arriving (pano_morph.rs).
            let travels = arriving.as_ref().is_none_or(|(id, _)| *id != tab.id) && front.as_deref() == Some(tab.id.as_str());
            let (r, fade) = if let Some((grow, fade)) = arriving.as_ref().filter(|(id, _)| *id == tab.id).map(|(_, a)| *a) {
                (Rect { x: g.x + g.w * (1. - grow) / 2., y: g.y + g.h * (1. - grow) / 2., w: g.w * grow, h: g.h * grow }, fade)
            } else if front.as_deref() == Some(tab.id.as_str()) {
                far = far.max(reach(g, body));
                (body.lerp(g, p), 1.)
            } else {
                let q = crate::motion::smooth((p - crate::pano::STAGGER_FROM - apart * order) / crate::pano::STAGGER_IN);
                order += 1.;
                let grow = 0.9 + 0.1 * q;
                (Rect { x: g.x + g.w * (1. - grow) / 2., y: g.y + g.h * (1. - grow) / 2., w: g.w * grow, h: g.h * grow }, q)
            };
            let r = glide_to(&tab.id, r.offset(sx, sy));
            let Some(id) = Self::tab_page_name(conversation, &tab.id) else { continue };
            let k = if frame.chrome.is_some() { r.h / body.h.max(1.) } else { r.w / body.w.max(1.) };
            // A browser tab's window is its row and its page under it, as at home: the page keeps
            // the size it has there (laid out again at every opening and closing otherwise) and
            // the row is drawn over the window's top (`browser_picture`).
            let browser = matches!(tab.kind, cadrega_core_client::TabKind::Browser);
            let (page, top) = if browser { ((body.w, body.h - NAV), NAV * k) } else { ((body.w, body.h), 0.) };
            if conversation.paired().is_none() || (!browser && fade * opacity > 0. && front_chat) {
                self.ensure_panel_page(conversation, tab, (page_body.w, page.1));
            }
            // Its ✕ under the pointer, a round hole in the page where it stands (over the page's
            // corner it is drawn by the window, under every page: surfaces.rs `Place::hole`).
            // Another chat's pinned tab is that chat's to close.
            let tab_owner = conversation.chat().map_or(owner.as_str(), |k| k.id());
            let closable = front_chat && p >= 0.98 && opacity * fade >= crate::pano::POINTER_OPACITY
                && (!tab.pinned.unwrap_or(false) || tab.owner.as_deref().is_none_or(|o| o == tab_owner));
            let x_shown = closable && shown_x.as_deref() == Some(tab.id.as_str());
            let (cx_, cy_) = (r.x + r.w - crate::pano::X_IN, r.y + crate::pano::X_IN);
            let hole = x_shown.then(|| [cx_ - crate::pano::X_SIZE / 2., cy_ - crate::pano::X_SIZE / 2., crate::pano::X_SIZE, crate::pano::X_SIZE, crate::pano::X_SIZE / 2.]);
            if conversation.paired().is_some() && matches!(tab.kind,cadrega_core_client::TabKind::Chat) {
                self.place_child_picture(view, conversation, tab, body, r, opacity * fade, radius);
            } else if let Some(chat) = self.side_chat_of(tab).filter(|chat| *chat != owner) {
                // A side chat has no page: live where its window is at home size (the Panoramica
                // waiting to open, its last frames closing), else its picture (side_pictures.rs).
                // A pinned side chat whose own chat is in front shows nothing, as at home.
                let in_front = front.as_deref() == Some(tab.id.as_str());
                if in_front && front_chat && (k - 1.).abs() < 1e-3 {
                    self.place_side(&owner, chat, Rect { x: r.x, y: r.y, w: body.w, h: body.h }, 0., opacity * fade);
                } else {
                    if in_front && front_chat && !crate::composer::host::enabled() {
                        self.place_side_composer_scaled(view, &chat, r, k, opacity * fade * (1. - crate::motion::smooth(p / 0.3)));
                    }
                    self.side.pictures.windows.push(crate::side_pictures::SideWindow { owner: conversation.clone(), chat, body, rect: r, scale: k, opacity: opacity * fade });
                }
            } else if self.side_chat_of(tab).is_none() && (conversation.paired().is_none() || self.page_tab(conversation, &panel, &id).as_deref() == Some(tab.id.as_str())) {
                // A paired chat's Subagenti tabs are one page: in the window of one of them (`page_tab`).
                let width = if frame.chrome.is_some() { r.w / k.max(1e-4) } else { page.0 };
                let visible = Place { size: (width, page.1), at: (r.x, r.y + top), scale: k, opacity: opacity * fade, radius, top: false, z: 0., cut: 0., hole, window: None };
                self.surfaces.place(view, &self.helper, &id, visible.reveal(page_body.w, anchor));
            }
            hits.push(crate::pano::Laid { rect: r, id: tab.id.clone(), radius, opacity: opacity * fade, scale: k, header: None, row: browser.then(|| (tab.id.clone(), panel.full)), closing: false, closable,
                home: body, grid: g.offset(sx, sy), travels, grid_row: row.round() as usize });
        }
        // The window on its way out, shrinking and fading where it was, its page still in it.
        if let Some((closed, (r, fade, _))) = closing.as_ref() {
            if let Some(tab) = panel.tabs.iter().find(|t| t.id == *closed) {
                let id = tab_surface(&tab.id);
                let body = leaving_body;
                let k = r.w / body.w.max(1.);
                let browser = matches!(tab.kind, cadrega_core_client::TabKind::Browser);
                let (page, top) = if browser { ((body.w, body.h - NAV), NAV * k) } else { ((body.w, body.h), 0.) };
                match self.side_chat_of(tab) {
                    _ if conversation.paired().is_some() && matches!(tab.kind, cadrega_core_client::TabKind::Chat) =>
                        self.place_child_picture(view, conversation, tab, body, *r, opacity * fade, radius),
                    Some(chat) => self.side.pictures.windows.push(crate::side_pictures::SideWindow { owner: conversation.clone(), chat, body, rect: *r, scale: k, opacity: opacity * fade }),
                    None => self.surfaces.place(view, &self.helper, &id, Place { size: page, at: (r.x, r.y + top), scale: k, opacity: opacity * fade, radius, top: false, z: 0., cut: 0., hole: None, window: None }),
                }
                hits.push(crate::pano::Laid { rect: *r, id: tab.id.clone(), radius, opacity: opacity * fade, scale: k, header: None, row: browser.then(|| (tab.id.clone(), panel.full)), closing: true, closable: false,
                    home: body, grid: *r, travels: false, grid_row: 0 });
            }
        }
        if let Some(pano) = self.pano.as_mut().filter(|_| front_chat) {
            pano.rects = hits.iter().filter(|l| !l.closing).map(|l| (l.id.clone(), l.rect)).collect();
            pano.glide = glide.filter(|g| !g.done(now));
        }
        // The card on its way, over the tab in front as it starts to fly (its hole is cut there).
        if card && p < CARD_WAY {
            let (home, panel) = self.frame_for(conversation);
            self.place_floating(view, conversation, &home.regions(), &panel, sx, opacity, crate::motion::smooth(p / CARD_WAY),window,cx);
        } else if front_chat {
            self.floating_gone();
        }
        if *conversation == self.current {
            self.pano_reach = far;
        }
        hits
    }

    /// The windows of a chat's Panoramica as `pano_windows` lays them out from home, before any
    /// tab closes, arrives or glides: what each brings home, its home, its place in the grid and
    /// the grid's row. What the chrome's morph glues a label to in the checks (pano_morph.rs).
    #[cfg(test)]
    pub(crate) fn pano_layout(&self, conversation: &Front) -> Vec<(String, Rect, Rect, usize)> {
        let (mut frame, panel) = self.frame_for(conversation);
        frame.moving = None;
        frame.panel_open = !panel.tabs.is_empty();
        let regions = frame.regions();
        let chat_home = crate::pano::chat_home(frame, panel.open);
        let body = regions.body.unwrap_or(regions.workspace);
        let chat_window = Rect { y: 0., h: chat_home.y + chat_home.h, ..chat_home };
        let grid = crate::pano::Grids::default().layout(frame, panel.open, panel.tabs.len());
        std::iter::once((CHAT_TAB.to_string(), chat_window, grid[0].0, grid[0].1.round() as usize))
            .chain(panel.tabs.iter().zip(grid.iter().skip(1)).map(|(t, (g, row))| (t.id.clone(), body, *g, row.round() as usize)))
            .collect()
    }

    // Surfaces' input.

    /// The surface under a point of the window: a window-wide layer first, then the chat.
    pub(crate) fn surface_at(&self, x: f32, y: f32) -> Option<String> {
        if self.surfaces.takes(crate::notch::NOTCH, x, y) { return Some(crate::notch::NOTCH.to_string()); }
        // The call's pill, under the notch and over every other page, over what it takes alone.
        if self.call_takes(x, y) { return Some(crate::call::CALL.to_string()); }
        // A layer the shell draws itself has the window: no page under it takes the pointer.
        if self.native_overlay().is_some() { return None; }
        if self.bot_overlay_page() != OVERLAY {
            let page = self.bot_overlay_page();
            return self.surfaces.takes(page, x, y).then(|| page.to_string());
        }
        let mut candidates = Vec::new();
        // The notch, over every page, over its shape alone (notch.rs).

        // The activity summary's popover, over the panel's pages.
        if self.panel.summary.page_contains(x, y) {
            candidates.push(self.summary_page());
        }
        if self.overlay.is_some() {
            candidates.push(OVERLAY.to_string());
        }
        if self.settings.is_some() {
            candidates.push(SETTINGS.to_string());
        }
        candidates.push(crate::bot::panel_page(&self.current));
        candidates.push(self.column_surface(&self.current)); // Native column (column.rs, CADREGA_NATIVE_TIMELINE=1)
        if self.paired_bot_transcript(&self.current) { candidates.push(crate::bot::chat_page(&self.current)); }
        if let Some(job) = self.exposed_job() { candidates.push(job.target_surface()); }
        candidates.extend(self.native_islands()); // Native timeline's islands (shell/timeline.rs), under the composer
        candidates.push(crate::side::SIDE_COMPOSER.to_string()); // A side chat's composer (side.rs), where it is placed
        candidates.extend(self.front_tab().and_then(|t| Self::tab_page_name(&self.current, &t)));
        candidates.into_iter().find(|id| self.surfaces.takes(id, x, y))
    }

    /// Who has the keyboard now (keyboard.rs), the focus messages sent if that changed: asked
    /// every frame and at every key and text edit. The owner is then `self.surfaces.focused`.
    pub(crate) fn settle_keyboard(&mut self) {
        self.settle_job_focus();
        if self.bot_overlay_page() != OVERLAY {
            let page = self.bot_overlay_page().to_string();
            let usable = self.surfaces.page(&page).is_some_and(|p| p.ready && p.placed);
            self.surfaces.focus(&self.helper, usable.then_some(page.as_str()));
            return;
        }
        let front = self.typing_front();
        self.settle_remote_keyboard(&front);
        let native = self.column_native(&front);
        let pano = self.pano_is_open();
        let (layer, settings) = (self.overlay.is_some(), self.settings.is_some());
        let panel = self.panel_of(&front);
        let place = panel.place_for(&front);
        let composer_meant = match place {
            ChatPlace::Side { conversation, .. } => {
                if native && !layer && !settings && !pano {
                    self.prepare_side_input(&front, conversation);
                }
                true
            }
            _ => {
                // A paired Computer's chat has a composer while its Computer's page takes its keys (P1).
                let meant = (self.native_footer(&front) || front.local().is_some() || self.keyboard_page_key(&front).is_some())
                    && self.parent_composer_meant(place) && !self.remote_tab_covers(&front);
                if self.side.return_focus && native && !layer && !settings && !pano {
                    self.prepare_parent_input(&front, !meant);
                }
                meant
            }
        };
        // A paired Computer's chat with its Computer's page here or coming: that page is its composer,
        // as this Mac's composer page is for this Mac's chats, ready or not (P1, the eleventh
        // reading: `keyboard_page_key`); with none, its reader is all there is.
        let page = self.keyboard_surface(&front);
        let read_only = !self.native_footer(&front) && front.paired().is_some() && self.keyboard_page_key(&front).is_none();
        let (scope, composer, bot) = self.keyboard_names.of_page(&front, native, place, &page, read_only);
        let bot = bot.filter(|id| self.surfaces.has(id));
        let scene = crate::keyboard::Scene { layer, settings, pano, read_only, front: scope, composer, bot, composer_meant };
        let preview = (self.pano.is_some() && native && !read_only).then_some(page.as_str());
        self.surfaces.composer_preview(&self.helper, preview);
        self.keyboard.settle(&scene, &mut self.surfaces, &self.helper);
        if self.side.return_focus && !matches!(place, ChatPlace::Side { .. }) && !pano && !layer && !settings {
            self.side.return_focus = false;
            if self.surfaces.focused.as_deref() == Some(crate::column::COMPOSER) {
                self.surfaces.context(&self.helper, crate::column::COMPOSER, json!({ "focusComposer": front.local() }));
            }
        }
    }

    /// The window's own focus where the keyboard's owner is, set when that changes (keyboard.rs
    /// `Follow`): the surfaces' input while a page has the keys or a layer is there, so GPUI
    /// registers the page's text input and its keys reach `surface_key`; the native timeline when
    /// no page has them after a press on it; else left as it is.
    fn follow_keyboard_under(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.follow_native_composer(window, cx);
        self.carry_computer_caret();
        if let Some((aim, field)) = &self.computers.browser.address {
            if self.browser_aim(&self.current, &aim.surface).as_ref() == Some(aim)
                && self.remote_shown().is_some_and(|shown| shown.page == aim.surface)
                && field.read(cx).focus_handle(cx).is_focused(window) { return; }
            self.computers.browser.address = None;
            self.keyboard_follow.again();
        }
        let pano = self.pano_is_open();
        let front = self.keyboard_names.press_scope();
        let native_pressed = self.keyboard.native_pressed(front);
        let owner = self.surfaces.focused.as_deref().and_then(|id| self.surfaces.generation(id)).unwrap_or(0);
        let scene = crate::keyboard::Scene { read_only: self.keyboard_names.read_only(), layer: self.overlay.is_some(), settings: self.settings.is_some(), pano, front, composer: "", bot: None, composer_meant: true };
        if self.keyboard.at_root(front) && !scene.layer_present() && !pano {
            if self.keyboard_follow.root() { window.focus(&self.focus); }
            return;
        }
        // A field of the shell's own holds the keys (the search's: find.rs): the window's focus
        // is the field's, left there; asked afresh once it lets go.
        if self.keyboard.at_field(front) && !scene.layer_present() && !pano {
            self.keyboard_follow.held();
            return;
        }
        // The window's focus on a paired Computer's reader no longer in front (its chat left):
        // kept there with nothing of it shown, unless the timeline in front takes it (`Follow`).
        let hidden = self.paired.readers.iter().any(|(pin, reader)| reader.entity.as_ref().is_some_and(|e| e.read(cx).focus.is_focused(window)) && self.typing_front().paired() != Some(pin));
        match self.keyboard_follow.next_seen(&scene, owner, native_pressed, hidden) {
            Some(crate::keyboard::WindowKeys::NativeComposer(target)) => self.focus_editor(&target, window, cx),
            Some(crate::keyboard::WindowKeys::Surfaces) => window.focus(&self.surface_focus),
            Some(crate::keyboard::WindowKeys::Timeline) => {
                // The timeline of the chat the keyboard serves (the one a switch brings), as the
                // keyboard's owner is chosen: a paired Computer's reader comes once it is there.
                let timeline = if self.keyboard_names.side() { self.side.timeline() } else { self.typing_timeline() };
                match timeline {
                    // A message edited in place there: its editor, where the person pressed.
                    Some(_) if self.native_edit_focus(cx).is_some() && !self.keyboard_names.side() => {
                        if let Some(focus) = self.native_edit_focus(cx) {
                            window.focus(&focus);
                        }
                    }
                    Some(native) => {
                        let focus = native.read(cx).focus.clone();
                        window.focus(&focus);
                    }
                    None if scene.read_only => self.keyboard_follow.again(),
                    // This Mac's chat with no native timeline (web columns): its pages, rather
                    // than a reader no longer shown.
                    None if hidden => window.focus(&self.surface_focus),
                    None => {}
                }
            }
            _ => {}
        }
    }

    /// Enter the surface as a press in its document would. An accepted field already has
    /// the DOM cursor. Only a physical press sends coordinates and owns a release.
    fn press_surface(&mut self, id: Option<&str>, down: Option<&MouseDownEvent>, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(page) = id.filter(|p| crate::remote_tab::is_browser(p)) && down.is_some()
            && self.browser_input_aim(page).is_none() {
            self.pointer_surface = None;
            self.keyboard.choose_root(self.current.text());
            self.settle_keyboard();
            window.focus(&self.focus);
            let held = self.browser_aim(&self.current,page).is_some_and(|a| self.browser_watch(&a.owner).and_then(|w|w.state(&a.id)).is_some_and(|s|s.ours()));
            self.browser_notice(if held {cadrega_i18n::t("shell.remote.videoInterruptedResumeWhenThe")} else {cadrega_i18n::t("shell.launcher.takeControlToUseThe")}, cx);
            return;
        }
        if let Some((page,e)) = id.zip(down) && !self.band_down_allowed(page,e.position) { return; }
        if id.is_some_and(crate::remote_tab::is_bot_transcript) {
            // The transcript handles a click or drag; typing still goes through the paired draft arbiter.
            let front = self.typing_front();
            if self.keyboard_page_key(&front).is_some() {
                let composer = self.keyboard_surface(&front);
                self.press_keyboard(Some(&composer));
                window.focus(&self.surface_focus);
            }
        } else if !crate::keyboard::no_keys(id) {
            if id.is_some() || !self.native_footer(&self.typing_front()) {
                window.focus(&self.surface_focus);
            }
            if self.edit_island.is_some() && self.edit_island.as_deref() != id {
                self.native_edit_closed(false, cx);
            }
            if let Some(page) = id.filter(|page| self.surfaces.focused.as_deref() == Some(*page)) {
                self.surfaces.finish_composition(&self.helper, page);
            }
            self.press_keyboard(id);
            if let Some((page,e)) = id.zip(down) { self.hold_drawn_band(page,e.position); }
        }
        if let Some(e) = down { self.pointer("mouseDown", e.position, e.click_count, false); }
        cx.notify();
    }

    /// The person pressed a page (or what the shell draws itself: `None`): the fact the keyboard's
    /// owner is checked against from now on, with the chat in front.
    pub(crate) fn press_keyboard(&mut self, id: Option<&str>) {
        self.column.pending_job = None;
        if self.column.selected_band.is_some() && self.exposed_job().is_some_and(|j| id != Some(j.target_surface().as_str())) {
            self.clear_band_choice();
            self.sync_composer_band();
        }
        self.computers.browser.open = None;
        self.computers.browser.focus = None;
        self.computers.browser.take = None;
        self.computers.browser.address = None;
        let front = self.typing_front();
        let panel = self.panel_of(&front);
        let page = self.keyboard_surface(&front);
        let read_only = !self.native_footer(&front) && front.paired().is_some() && self.keyboard_page_key(&front).is_none();
        let (scope, _, _) = self.keyboard_names.of_page(&front, self.column_native(&front), panel.place_for(&front), &page, read_only);
        self.keyboard.press(id, scope, &self.surfaces);
        self.settle_keyboard();
    }

    /// A key or text nobody may take now (keyboard.rs `owner`: a layer whose page is not ready
    /// yet, or no page there at all): dropped, never kept for a later owner, and said with the
    /// notice at the page it was for, never lost in silence.
    fn key_dropped(&mut self, gesture: &str, window: &mut Window, cx: &mut Context<Self>) {
        let id = if self.overlay.is_some() {
            self.bot_overlay_page().to_string()
        } else if self.settings.is_some() {
            SETTINGS.to_string()
        } else {
            self.keyboard_names.composer().to_owned()
        };
        self.gesture_dropped(&id, gesture, window, cx);
    }

    /// A layer over the window, with an identity of its own its page closes it by
    /// (`overlay.close` with `layer`).
    pub(crate) fn show_overlay(&mut self, mut layer: serde_json::Value) {
        if layer["kind"] == "bot.create" {
            self.start_bot_form(crate::front::Computer::Here, None);
            return;
        }
        self.close_bot_form();
        self.cancel_field();
        self.overlay_layer += 1;
        layer["layer"] = serde_json::Value::from(self.overlay_layer);
        self.overlay = Some(layer);
    }

    /// Whether a window-wide layer has the window: then it takes all input.
    /// A page over the whole window takes every press and scroll (Settings, or the overlay:
    /// ⌘K, a dialog, the Usage panel, the image viewer). What it decides is input, not drawing.
    pub(crate) fn modal(&self) -> bool {
        self.overlay.is_some() || self.settings.is_some()
    }

    /// The window covered whole by an opaque page: nothing drawn under it would show. No page is
    /// one today. Settings is a sheet over the window, clear round it (settings.css `.st-backdrop`),
    /// whatever it is opened on: the Wallet too («connect», «connect/…»: a card, a service) is a view
    /// inside that sheet (Settings.tsx). So is the overlay round what it draws: the sidebar, the
    /// timelines, the floating cards and the side chats stay drawn under them, dimmed by their veil.
    pub(crate) fn covered(&self) -> bool {
        false
    }

    fn pointer(&mut self, kind: &str, position: gpui::Point<Pixels>, clicks: usize, held: bool) {
        self.pointer_to(None, kind, position, clicks, held);
    }

    /// The pointer to a surface: `to`, else the one a press holds, else the one under it.
    pub(crate) fn pointer_to(&mut self, to: Option<&str>, kind: &str, position: gpui::Point<Pixels>, clicks: usize, held: bool) {
        let (x, y) = (f32::from(position.x), f32::from(position.y));
        let id = match (&self.pointer_surface, to) {
            (Some((id, generation)), _) if self.surfaces.generation(id) == Some(*generation) => id.clone(),
            (Some(_), _) => return,
            (None, _) if held => return,
            (None, Some(id)) => id.to_owned(),
            (None, None) => match self.surface_at(x, y) { Some(id) => id, None => return },
        };
        if !self.band_press_matches(&id,x,y) {return;}
        let Some((x, y)) = self.surfaces.point_in(&id, x, y) else { return };
        if crate::switches::shell_debug().is_some() && self.surfaces.is_resting(&id) {
            eprintln!("pointer {kind} to {id} while it rests");
        }
        let mut event = json!({ "type": kind, "x": x, "y": y });
        if kind != "mouseMove" {
            event["button"] = "left".into();
            event["clickCount"] = clicks.into();
        } else if held {
            event["modifiers"] = json!(["leftButtonDown"]);
        }
        if crate::remote_tab::is_browser(&id) {
            let mouse = &self.computers.browser;
            let button = match mouse.mouse_button {
                MouseButton::Left => "left", MouseButton::Right => "right", MouseButton::Middle => "middle", _ => return,
            };
            event["button"] = (if kind == "mouseMove" && !held {"none"} else {button}).into();
            let held_button = (kind == "mouseMove" && held).then_some(mouse.mouse_button);
            event["modifiers"] = json!(crate::remote_tab::browser::mouse_modifiers(&mouse.modifiers, held_button));
            event["clickCount"] = clicks.min(3).into();
        }
        self.helper.send(&ToHelper::Input { id, event });
    }

    /// End only the press this page actually received. On a mode change release outside
    /// the document before its geometry changes, so a button below the miniature cannot click.
    pub(crate) fn leave_remote_target(&mut self) {
        let had_job_keys = self.leave_job_field();
        self.disarm_browser_input();
        self.computers.browser.focus = None;
        self.computers.browser.take = None;
        self.computers.browser.address = None;
        self.computers.browser.open = None;
        self.keyboard.forget_remote_tab();
        if had_job_keys { self.keyboard.choose_job_root(self.current.text()); }
        self.clear_band_choice();
        self.computers.panel_exposure = self.computers.panel_exposure.wrapping_add(1);
        if self.pointer_surface.as_ref().is_some_and(|(id,_)| crate::remote_tab::routed(id) || id.starts_with("composer@")
            || self.surfaces.host_band(id).is_some()) {
            self.end_page_press(None);
        }
    }

    pub(crate) fn summary_exposure_changed(&mut self) {
        if self.current.paired().is_some() || self.native_panel_owner(&self.current).is_some() { self.leave_remote_target(); }
        else { self.computers.panel_exposure = self.computers.panel_exposure.wrapping_add(1); }
    }

    fn end_page_press(&mut self, release: Option<(gpui::Point<Pixels>, usize)>) {
        let Some((id, generation)) = self.pointer_surface.take() else { return };
        let release = release.filter(|(p,_)| self.band_press_matches(&id,p.x.into(),p.y.into()));
        if !self.release_band(&id) { return; }
        if self.surfaces.generation(&id) != Some(generation) { return }
        if let Some((position, clicks)) = release.filter(|(point, _)| {
            !id.starts_with(crate::remote_tab::PREFIX) || crate::remote_tab::is_bot_page(&id) || matches!(self.remote_at(point.x.into(), point.y.into()),
                Some(crate::remote_tab::Contact::Remote(target)) if target.is_page(&id, generation))
        }) {
            self.pointer_to(Some(&id), "mouseUp", position, clicks, false);
        } else {
            self.helper.send(&ToHelper::Input { id, event: json!({
                "type": "mouseUp", "x": -10000, "y": -10000, "button": "left", "clickCount": 1
            }) });
        }
    }

    /// The keys the input handler does not take, in the order keys.rs sets: ⌘ and ⌃ chords
    /// go to the page with macOS's editing commands (or to the shell's bindings when no page
    /// has the keyboard), other keys that are not text as they are; text goes through the
    /// input handler below, so input methods compose it.
    fn surface_key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let k = &event.keystroke;
        let m = &k.modifiers;
        // Who takes it: asked now, for this key (keyboard.rs).
        self.settle_keyboard();
        let owner = self.surfaces.focused.clone();
        let layer_present = self.overlay.is_some() || self.settings.is_some();
        // Escape closes the diff card's preview and does only that (shell/timeline.rs), never
        // while a layer is there: the layer has the key.
        if k.key == "escape" && crate::keyboard::preview_takes_escape(layer_present, self.surfaces.text.composing()) && self.native_preview_escape(cx) {
            cx.stop_propagation();
            return;
        }
        // A layer there but its page not ready yet: its keys are dropped, never passed below, and
        // the notice says so.
        if layer_present && owner.is_none() {
            cx.stop_propagation();
            if k.key == "escape" && self.bot.form.is_some() && !self.surfaces.text.composing() {
                self.close_bot_form();
                self.settle_keyboard();
                cx.notify();
                return;
            }
            if !self.surfaces.text.composing() {
                self.key_dropped("key", window, cx);
            }
            return;
        }
        // With no page holding the keyboard, the window's own bindings have it (window_key). Text,
        // which none of them takes (and no input handler is there for: the frame registers one only
        // for an owner), is dropped and said, never lost in silence.
        let Some(id) = owner else {
            if self.follow_native_composer(window, cx).is_some() { return; }
            let printable = |t: &&str| !t.is_empty() && !t.chars().any(char::is_control);
            // Only a key that had a target: with no composer meant to show (a card the person
            // minimised) there is none, and plain letters do nothing and say nothing, as in any
            // app with no field.
            let target = self.keyboard_names.side() || self.composer_meant(&self.typing_front());
            let text = k.key_char.as_deref().filter(printable).filter(|_| !m.control && !m.platform && !m.alt && !self.surfaces.text.composing() && !self.pano_is_open());
            if let (Some(text), false) = (text, target) {
                if crate::switches::check_typed().is_some() {
                    eprintln!("typed: shell {text:?} for no target (no composer meant to show)");
                }
            }
            if let Some(text) = text.filter(|_| target) {
                if crate::switches::check_typed().is_some() {
                    eprintln!("typed: shell {text:?} for nobody, dropped with the notice");
                }
                self.key_dropped("edit", window, cx);
            }
            return;
        };
        // A key the shell gives a page an agent showed: the person's, so that page is kept.
        self.native_island_key(&id, cx);
        let composing = self.surfaces.text.composing();
        if !composing {
            if let Some(chord) = crate::keys::chord(&k.key, m.shift, m.alt, m.control, m.platform) {
                cx.stop_propagation();
                let crate::keys::Chord { key, code, key_code, modifiers, commands } = chord;
                self.helper.send(&ToHelper::Key { id, key, code, key_code, modifiers, commands });
                return;
            }
        }
        if m.platform {
            return;
        }
        let text = k.key_char.is_some() && !m.control && !composing;
        if text && !matches!(k.key.as_str(), "enter" | "tab" | "backspace" | "delete" | "escape") {
            return;
        }
        if composing {
            return;
        }
        cx.stop_propagation();
        let mut modifiers = Vec::new();
        if m.shift {
            modifiers.push("shift");
        }
        if m.control {
            modifiers.push("control");
        }
        if m.alt {
            modifiers.push("alt");
        }
        let code = key_code(&k.key);
        self.helper.send(&ToHelper::Input { id: id.clone(), event: json!({ "type": "rawKeyDown", "keyCode": code, "modifiers": modifiers }) });
        if k.key == "enter" {
            self.helper.send(&ToHelper::Input { id: id.clone(), event: json!({ "type": "char", "keyCode": "\r", "modifiers": modifiers }) });
        }
        self.helper.send(&ToHelper::Input { id, event: json!({ "type": "keyUp", "keyCode": code, "modifiers": modifiers }) });
    }

    /// Until the web layer is ready and placed, the shell owns its backdrop and Escape.
    fn dismiss_unplaced_overlay(&mut self, cx: &mut Context<Self>) -> bool {
        if self.web_overlay().is_none() || self.surfaces.page(OVERLAY).is_some_and(|page| page.ready && page.placed) {
            return false;
        }
        self.close_bot_form();
        self.overlay = None;
        self.settle_keyboard();
        cx.notify();
        true
    }

    /// A ⌘ or ⌃ chord no page and no field took: the shell's own bindings (⌘N, ⌘K, ⌘,, ⌘B).
    fn window_key(&mut self, event: &KeyDownEvent, cx: &mut Context<Self>) {
        let m = &event.keystroke.modifiers;
        if m.platform || m.control {
            self.shortcut(&event.keystroke.key, m.platform, m.shift, m.alt, m.control, cx);
        } else if m.alt && self.surfaces.focused.is_none() {
            self.bots_key(&event.keystroke.key, false, m.shift, true, false, cx);
        } else if event.keystroke.key == "escape" && !self.modal() && self.panel.summary.transient() {
            // The strip's switch's: Escape in the window closes it. A pinned one is closed by
            // Escape once its card was pressed, or its switch (panel/activity.rs).
            self.close_summary(cx);
        } else if event.keystroke.key == "escape" && !self.modal() && self.panel.summary.engaged() {
            self.dismiss_summary(cx);
        }
    }

    /// ⌥← and ⌥→ alone: the Bots to the rail and to the sidebar (chromeMotion.ts), from the
    /// window or from a page that left them (no field with text has them there).
    fn bots_key(&mut self, key: &str, meta: bool, shift: bool, alt: bool, ctrl: bool, cx: &mut Context<Self>) -> bool {
        use cadrega_core_client::BotsPlace;
        if !alt || meta || shift || ctrl || self.sidebar.menu.open_key().is_some() {
            return false;
        }
        let bots = match key {
            "left" | "ArrowLeft" => BotsPlace::Rail,
            "right" | "ArrowRight" => BotsPlace::Sidebar,
            _ => return false,
        };
        crate::sidebar::arrange(self, cadrega_sidebar::SidebarOp::SetBots { bots }, cx);
        true
    }

    /// Two fingers over a surface: the page's, unless they go sideways where the page does
    /// not scroll sideways (or ⌘ is held), when they are the moveset's.
    pub(crate) fn wheel(&mut self, event: &ScrollWheelEvent, cx: &mut Context<Self>) {
        self.wheel_at(event, Instant::now(), cx);
    }

    fn wheel_at(&mut self, event: &ScrollWheelEvent, now: Instant, cx: &mut Context<Self>) {
        let (x, y) = (f32::from(event.position.x), f32::from(event.position.y));
        self.quick_until = Some(now + Duration::from_millis(600));
        if self.pano_probe.is_some() && self.pano_is_open() {
            let (unit, dx, dy) = match event.delta {
                ScrollDelta::Pixels(p) => ("pixels", f32::from(p.x), f32::from(p.y)),
                ScrollDelta::Lines(p) => ("lines", p.x, p.y),
            };
            pano_measure::wheel("shell", json!({"x":x,"y":y,"phase":format!("{:?}",event.touch_phase),
                "unit":unit,"dx":dx,"dy":dy,"command":event.modifiers.platform,"shift":event.modifiers.shift}));
        }
        // Settings or the overlay over the window: its page takes every scroll, as it takes the
        // pointer; nothing under it moves (the timeline, the switch, the Panoramica).
        if self.modal() {
            cx.stop_propagation();
            // The fingers that held the chat aside are the layer's now: it goes home.
            if self.swipe_active() && self.pending.is_none() {
                self.reset_swipe();
                cx.notify();
            }
            return self.modal_wheel(event, x, y);
        }
        let ScrollDelta::Pixels(d) = event.delta else {
            // A mouse's wheel in the Panoramica scrolls nothing under its windows.
            if self.pano_showing() { cx.stop_propagation(); return; }
            // Native timeline: a mouse's wheel over it is its own.
            if self.remote_at(x, y).is_none() { cx.stop_propagation(); return; }
            if let ScrollDelta::Lines(l) = event.delta
                && self.native_wheel(x, y, event.touch_phase, l.y * 40., true, cx)
            {
                cx.stop_propagation();
                return;
            }
            let Some(id) = self.surface_at(x, y) else { return };
            let Some((sx, sy)) = self.surfaces.point_in(&id, x, y) else { return };
            let ScrollDelta::Lines(l) = event.delta else { return };
            cx.stop_propagation();
            let mut wheel = json!({ "type": "mouseWheel", "x": sx, "y": sy, "deltaX": l.x * 40., "deltaY": l.y * 40., "canScroll": true });
            if crate::remote_tab::is_browser(&id) {
                wheel["modifiers"] = json!(crate::remote_tab::browser::modifiers(&event.modifiers));
            }
            self.helper.send(&ToHelper::Input {id, event:wheel});
            return;
        };
        let scroll = Scroll { at: now, phase: event.touch_phase, dx: f32::from(d.x), dy: f32::from(d.y), x, y };
        if crate::timeline::native::list_log() {
            eprintln!("wheel {:.1} {:?} {:.1} at {x:.0},{y:.0}", crate::timeline::native::epoch_ms(), scroll.phase, scroll.dy);
        }
        let command = event.modifiers.platform;
        if command {
            self.command.spoil();
        }
        let started = matches!(scroll.phase, gpui::TouchPhase::Started) || self.gesture.is_none();
        if started {
            // A cancelled gesture may never have sent Ended. A committed
            // switch keeps its offset until the outgoing page can cross.
            if self.bounce.is_some() || self.held != 0. && self.pending.is_none() {
                self.reset_swipe();
                cx.notify();
            }
            self.computers.remote_gesture = self.remote_at(x, y);
            self.gesture = Some(Gesture::new(scroll));
        }
        // Once sideways, keep the release too (even a zero delta with ⌘).
        let sideways = !self.pano_is_open() && self.gesture.as_ref().is_some_and(|g| matches!(g.owner, Owner::Moveset));
        let canvas_zoom = !self.pano_is_open() && command && self.surface_at(x, y).as_deref().is_some_and(|id| self.is_canvas_surface(id));
        cx.stop_propagation();
        if !sideways && !canvas_zoom && self.pano_wheel(event.touch_phase, scroll.dx, scroll.dy, command, cx) {
            return;
        }
        if started { return }
        let sideways_ok = !self.surface_at(x, y).is_some_and(|id| self.surfaces.over_scroller(&id, x, y));
        let decision = self.gesture.as_mut().unwrap().feed(scroll, command, sideways_ok);
        match decision {
            Decision::Wait => {}
            Decision::Page(events) => {
                for e in events {
                    let Some(target) = self.remote_at(e.x, e.y) else { continue };
                    if self.computers.remote_gesture.as_ref() != Some(&target) { continue; }
                    // An island that scrolls under them may take the gesture (shell/timeline.rs).
                    if self.island_wheel(&e, cx) {
                        continue;
                    }
                    // Native timeline: two fingers over it, with their phases and momentum.
                    if self.native_wheel(e.x, e.y, e.phase, e.dy, false, cx) {
                        continue;
                    }
                    let Some(id) = self.surface_at(e.x, e.y) else { continue };
                    let Some((sx, sy)) = self.surfaces.point_in(&id, e.x, e.y) else { continue };
                    self.surfaces.scroll_with_modifiers(&self.helper, &id, e.phase, e.dx, e.dy, sx, sy, &event.modifiers);
                }
            }
            Decision::Moveset => {
                // Refresh on taking the gesture, not on every trackpad sample.
                if !sideways { self.refresh_order(); }
                let gesture = self.gesture.as_ref().unwrap();
                if gesture.switched {
                    return;
                }
                let (raw, v) = (gesture.raw, gesture.speed());
                let ended = matches!(scroll.phase, gpui::TouchPhase::Ended);
                let neighbor = self.swipe_neighbor(raw.signum()).is_some();
                let flick = ended && raw.abs() > 40. && v.signum() == raw.signum() && v.abs() > FLICK;
                let commit = neighbor && (raw.abs() >= COMMIT || flick);
                if commit || ended {
                    self.gesture.as_mut().unwrap().switched = true;
                    if commit { self.go(raw.signum(), v, cx); }
                    else { self.release_swipe(cx); }
                } else {
                    let offset = drag_offset(raw, neighbor);
                    if offset != self.held {
                        self.held = offset;
                        cx.notify();
                    }
                }
            }
        }
    }

    /// A scroll for the window-wide page under the pointer: a mouse's wheel as lines, two
    /// fingers with their phases.
    fn modal_wheel(&mut self, event: &ScrollWheelEvent, x: f32, y: f32) {
        if self.remote_at(x, y).is_none() { return; }
        let Some(id) = self.surface_at(x, y) else { return };
        let Some((sx, sy)) = self.surfaces.point_in(&id, x, y) else { return };
        match event.delta {
            ScrollDelta::Lines(l) => self.helper.send(&ToHelper::Input {
                id,
                event: json!({ "type": "mouseWheel", "x": sx, "y": sy, "deltaX": l.x * 40., "deltaY": l.y * 40., "canScroll": true }),
            }),
            ScrollDelta::Pixels(d) => self.surfaces.scroll_with_modifiers(&self.helper, &id, event.touch_phase, f32::from(d.x), f32::from(d.y), sx, sy, &event.modifiers),
        }
    }

    pub(crate) fn view(window: &Window) -> id {
        match HasWindowHandle::window_handle(window).map(|h| h.as_raw()) {
            Ok(RawWindowHandle::AppKit(h)) => h.ns_view.as_ptr() as id,
            _ => std::ptr::null_mut(),
        }
    }
}

/// macOS's text input, for the surface that has the keyboard: what it commits goes to the
/// page as inserted text, what it composes as the page's composition, so dead keys and
/// input methods work as in Chrome; what it asks of the field is answered from the field
/// the page said, with the shell's edits laid on it (ime.rs).
impl EntityInputHandler for Shell {
    fn text_for_range(&mut self, range: Range<usize>, adjusted: &mut Option<Range<usize>>, _: &mut Window, _: &mut Context<Self>) -> Option<String> {
        let (text, range) = self.surfaces.text.text_for(range)?;
        *adjusted = Some(range);
        Some(text)
    }

    fn selected_text_range(&mut self, _: bool, _: &mut Window, _: &mut Context<Self>) -> Option<UTF16Selection> {
        let (range, reversed) = self.surfaces.text.selection()?;
        Some(UTF16Selection { range, reversed })
    }

    fn marked_text_range(&self, _: &mut Window, _: &mut Context<Self>) -> Option<Range<usize>> {
        self.surfaces.text.marked_range()
    }

    fn unmark_text(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        // Asked now, for this edit (keyboard.rs).
        self.settle_keyboard();
        let Some(id) = self.surfaces.focused.clone() else {
            if let Some(editor) = self.native_input_editor(window,cx) {
                editor.update(cx, |e,cx| e.unmark_text(window,cx));
            }
            return;
        };
        if let Some(edit) = self.surfaces.text.unmark() {
            send_edit(&self.helper, &id, edit);
        }
    }

    fn replace_text_in_range(&mut self, replacement: Option<Range<usize>>, text: &str, window: &mut Window, cx: &mut Context<Self>) {
        // Asked now, for this edit (keyboard.rs).
        self.settle_keyboard();
        let Some(id) = self.surfaces.focused.clone() else {
            if let Some(editor) = self.native_input_editor(window, cx) {
                editor.update(cx, |e, cx| e.replace_text_in_range(replacement, text, window, cx));
                return;
            }
            self.key_dropped("edit", window, cx);
            return;
        };
        if crate::switches::check_typed().is_some() {
            let range = if replacement.is_some() && !self.surfaces.text.composing() { "range " } else { "" };
            eprintln!("typed: shell {range}{text:?} to {id}");
        }
        let Ok(confirmed) = self.browser_replacement(&id, replacement.as_ref(), false, cx) else { return };
        let edit = self.surfaces.text.commit(replacement, text).with_confirmation(confirmed);
        send_edit(&self.helper, &id, edit);
    }

    fn replace_and_mark_text_in_range(
        &mut self,
        replacement: Option<Range<usize>>,
        text: &str,
        selected: Option<Range<usize>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        // Asked now, for this edit (keyboard.rs).
        self.settle_keyboard();
        let Some(id) = self.surfaces.focused.clone() else {
            if let Some(editor) = self.native_input_editor(window, cx) {
                editor.update(cx, |e, cx| e.replace_and_mark_text_in_range(replacement, text, selected, window, cx));
                return;
            }
            self.key_dropped("edit", window, cx);
            return;
        };
        let Ok(confirmed) = self.browser_replacement(&id, replacement.as_ref(), !text.is_empty(), cx) else { return };
        let edit = self.surfaces.text.compose(replacement, text, selected).with_confirmation(confirmed);
        let composition = match &edit {
            crate::ime::Edit::Compose { text, start, .. } if !text.is_empty() => Some(crate::protocol::Composition { length: text.encode_utf16().count(), caret: *start }),
            _ => None,
        };
        send_edit(&self.helper, &id, edit);
        self.helper.send(&ToHelper::Caret { id, composition });
    }

    fn bounds_for_range(&mut self, range: Range<usize>, _: Bounds<Pixels>, _: &mut Window, _: &mut Context<Self>) -> Option<Bounds<Pixels>> {
        let text = &self.surfaces.text;
        let (x, y, w, h) = text.rect_for(range).and_then(|r| self.surfaces.in_window(r)).or_else(|| self.surfaces.caret())?;
        Some(Bounds { origin: point(px(x), px(y)), size: size(px(w.max(1.)), px(h.max(1.))) })
    }

    fn character_index_for_point(&mut self, _: gpui::Point<Pixels>, _: &mut Window, _: &mut Context<Self>) -> Option<usize> {
        None
    }
}

impl Shell {
    /// The page said its field: the window answers macOS's text input from it, and an
    /// input method whose field went away lets go of its marked text.
    fn heard_field(&mut self, id: &str, seq: u64, field: Option<crate::protocol::Field>, cx: &mut Context<Self>) {
        if self.surfaces.focused.as_deref() != Some(id) {
            return;
        }
        let browser = crate::remote_tab::is_browser(id);
        let caret = field.as_ref().and_then(|f| f.caret);
        // The paired panel's wire generation and keyboard owner have already been checked,
        // as have a browser target or a Job's band. Its first field can still be at sequence
        // zero after the shell edited a different document.
        let paired_bot_panel = crate::remote_tab::parse(id).is_some_and(|(tab, _)| tab.kind == crate::remote_tab::Kind::Bot);
        let seq = if browser || paired_bot_panel || self.surfaces.host_band(id).is_some() {
            let Some(seq) = self.surfaces.text.focused_report_seq(seq) else { return };
            seq
        } else { seq };
        if browser || caret.is_some() { self.surfaces.set_caret(id, caret); }
        if self.surfaces.text.heard(seq, field) == crate::ime::Heard::Lost {
            self.surfaces.discard = true;
            cx.notify();
        }
    }
}

/// The chrome's theme from Settings › Appearance and a style (none: Cadrega Dark Pro and
/// Fumé), in the window's light or dark when the appearance follows the system; with the style and
/// the mode it was built in.
fn chrome_look(appearance: Option<crate::kit::Appearance>, style: Option<crate::kit::style::StyleDoc>, system: gpui::WindowAppearance) -> (Theme, crate::kit::style::StyleDoc, crate::kit::Mode) {
    let appearance = appearance.unwrap_or_default();
    let style = style.unwrap_or_else(|| crate::kit::style::StyleDoc::fume().clone());
    let mode = match appearance.theme.as_str() {
        "light" => crate::kit::Mode::Light,
        "dark" => crate::kit::Mode::Dark,
        _ if matches!(system, gpui::WindowAppearance::Light | gpui::WindowAppearance::VibrantLight) => crate::kit::Mode::Light,
        _ => crate::kit::Mode::Dark,
    };
    (Theme::new(&appearance, &style, mode), style, mode)
}

/// Settings › Appearance and the style in use as this Mac's core last saved them in its data
/// folder, read before the window opens (main.rs): its first frame, and the cold start's splash
/// over it (splash.rs `ground`), are the person's own colours, never Cadrega's default grey until
/// the core is up and says them itself (`restyle`). Each is read as the core will say it:
/// `appearance.json` as `appearance.get` answers it (server.ts `appearanceFile`; the schema's
/// defaults filled in by `cadrega_core_client::Appearance`), and the style `styles/active.json`
/// names as `StyleStore` finds it (styles.ts): a custom one from its own file, a certified one as
/// the app ships it, Flat when none is named or the one named is not there. A file missing,
/// unreadable or not understood is none: Cadrega's own, as before. A few kilobytes, read once.
#[derive(Clone, Debug, Default)]
pub struct SavedLook {
    pub appearance: Option<crate::kit::Appearance>,
    /// None when none was ever chosen, or the one named is not there: Flat.
    pub style: Option<crate::kit::style::StyleDoc>,
}

impl SavedLook {
    pub fn read(data: &std::path::Path) -> Self {
        let appearance = std::fs::read(data.join("appearance.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<cadrega_core_client::Appearance>(&bytes).ok())
            // Through JSON as `restyle` reads the core's: the same theme from the same document.
            .and_then(|told| serde_json::to_value(told).ok())
            .and_then(|told| serde_json::from_value(told).ok());
        Self { appearance, style: saved_style(&data.join("styles")) }
    }

    /// The theme it gives, in the window's light or dark when the appearance follows the system.
    pub fn theme(&self, system: gpui::WindowAppearance) -> Theme {
        chrome_look(self.appearance.clone(), self.style.clone(), system).0
    }
}

/// The style in use as `StyleStore` reads it from its folder (styles.ts `read`): the id
/// `active.json` names; a custom one from the file of its own name, only if it says it is that
/// custom style; a certified one as the app ships it (contracts `CERTIFIED_STYLES`). None (Flat)
/// for no choice, or one not found.
fn saved_style(folder: &std::path::Path) -> Option<crate::kit::style::StyleDoc> {
    let active: serde_json::Value = serde_json::from_slice(&std::fs::read(folder.join("active.json")).ok()?).ok()?;
    let id = active.get("id")?.as_str()?;
    if !id.starts_with("custom-") {
        return crate::kit::style::StyleDoc::certified_one(id);
    }
    // A name of letters, digits and dashes, as the store makes them (styles.ts `create`), never a
    // path out of the folder.
    if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return None;
    }
    let doc: cadrega_core_client::StyleDoc = serde_json::from_slice(&std::fs::read(folder.join(format!("{id}.json"))).ok()?).ok()?;
    if doc.id != id || doc.kind != cadrega_core_client::StyleKind::Custom {
        return None;
    }
    serde_json::to_value(doc).ok().and_then(|told| serde_json::from_value(told).ok())
}

/// The look of an appearance as a page of another Computer paints itself with it (contracts look.ts
/// `windowAppearanceSchema`): its palette, font, glass and the timeline's icons, as the core's document
/// names them. The rest of it (the views, the providers, the moveset) is no look and is not told.
pub(crate) fn window_look(appearance: &serde_json::Value) -> serde_json::Value {
    const LOOK: [&str; 8] = ["language", "sidebar", "center", "panels", "menus", "font", "themes", "timelineIcons"];
    let Some(all) = appearance.as_object() else { return serde_json::Value::Null };
    serde_json::Value::Object(LOOK.iter().filter_map(|key| all.get(*key).map(|value| (key.to_string(), value.clone()))).collect())
}

fn cursor_style(cursor: Option<&str>) -> CursorStyle {
    match cursor {
        Some("pointer" | "hand") => CursorStyle::PointingHand,
        Some("text") => CursorStyle::IBeam,
        Some("vertical-text") => CursorStyle::IBeamCursorForVerticalLayout,
        Some("crosshair") => CursorStyle::Crosshair,
        Some("col-resize" | "ew-resize" | "e-resize" | "w-resize") => CursorStyle::ResizeLeftRight,
        Some("row-resize" | "ns-resize" | "n-resize" | "s-resize") => CursorStyle::ResizeUpDown,
        Some("grab" | "move") => CursorStyle::OpenHand,
        Some("grabbing") => CursorStyle::ClosedHand,
        Some("not-allowed" | "no-drop") => CursorStyle::OperationNotAllowed,
        _ => CursorStyle::Arrow,
    }
}

impl Shell {
    /// Whether the view the window opens on shows what it is (the cold start's splash waits for
    /// it, splash.rs): the chat in front laid out and drawn on its native timeline, with its
    /// composer's page ready and laid out for it (as its picture waits, timeline.rs); the new
    /// chat's page ready and laid out; with the pages' timeline, the chat's page ready. Another
    /// Computer's chat or new chat: its own lines are there with its catalogue.
    fn opening_view_ready(&self, cx: &App) -> bool {
        match &self.current {
            Front::Chat(key) if key.computer().is_here() => {
                if self.column_native(&self.current) {
                    self.native.as_ref().is_some_and(|t| t.read(cx).settled(key.id())) && self.column_ready(&self.current)
                } else {
                    self.surfaces.is_ready(&format!("chat:{}", self.current.text()))
                }
            }
            Front::Draft(computer, _) if computer.is_here() => {
                if self.column.on {
                    self.column_ready(&self.current)
                } else {
                    self.surfaces.is_ready(&format!("chat:{}", self.current.text()))
                }
            }
            _ => true,
        }
    }
}

impl Render for Shell {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.refresh_reference_names();
        self.observe_browsers();
        let delegations_paused = self.delegations_paused();
        self.observe_delegations();
        self.note_agent_names(cx);
        let uncovered = self.current.chat().is_some() && !self.modal() && !self.pano_showing() && self.pending.is_none();
        self.computers.panel_visibility.observe(&mut self.computers.panel_exposure, uncovered, self.switch.is_some());
        let now = Instant::now();
        // With the atlases' tiles made so far, in a build with `atlas-count` (vendor/CADREGA.md):
        // a motion that grows them shows.
        crate::motion::frame_log(|| format!("frame {:.1}{}", crate::motion::frame_ms(), crate::motion::atlas_tiles().map(|n| format!(" tiles {n}")).unwrap_or_default()));
        crate::sidebar::timing::frame();
        self.accessibility.begin();
        // Each part of this frame asks for its layers presented with it; decided at its end.
        self.present_layers = Default::default();
        self.restyle(window);
        // The cold start's splash stands on the app's own ground, followed as the style is read
        // (splash.rs; nothing once it has gone).
        crate::splash::ground(self.theme.main);
        // The favicons of pages let go of (`prune`, which has no window to give them back from).
        for image in std::mem::take(&mut self.favicons_gone) {
            cx.drop_image(image, Some(&mut *window));
        }
        // The window at the app's zoom: from the next frame, as a zoom lays the window out again.
        let zoom = crate::zoom::factor(self.zoom);
        if (window.zoom() - zoom).abs() > 1e-4 {
            window.on_next_frame(move |window, _| window.set_zoom(zoom));
            window.request_animation_frame();
        }
        self.surfaces.set_zoom(window.zoom());
        bench::frame(self, window, now);
        self.tips_asked(window, cx);
        // The input method lets go of a composition the page no longer has, once nothing in
        // the window is borrowed: AppKit may answer with `unmarkText`.
        if std::mem::take(&mut self.surfaces.discard) {
            cx.defer(|_| crate::ime::discard_marked_text());
        }
        let viewport = window.viewport_size();
        self.frame.width = f32::from(viewport.width);
        self.frame.height = f32::from(viewport.height);
        self.surfaces.set_window(self.frame.width, self.frame.height);
        // The sidebar as the core keeps it, or as its edge is being dragged.
        let sidebar = self.model.as_ref().and_then(|m| m.sidebar.as_ref());
        self.frame.sidebar = self.sidebar_width.or(sidebar.and_then(|s| s.width).map(|w| w as f32)).unwrap_or(crate::layout::SIDEBAR_DEFAULT);
        self.frame.sidebar_open = !sidebar.and_then(|s| s.hidden).unwrap_or(false);
        self.frame.rail = sidebar.map(|s| s.bots).unwrap_or_default() == cadrega_core_client::BotsPlace::Rail;
        // A frame more: a strip not drawn in the last one starts where it rests (panel/strip.rs).
        self.panel.strip.frame += 1;
        self.step_chrome(window, cx);
        self.step_panel_edge(window);
        if self.modal() && self.pending.is_none() {
            self.reset_swipe();
        }
        self.step_bounce(now);
        self.popovers_stage(window, cx);
        let regions = self.frame.regions();
        let view = Self::view(window);
        self.dress_window(view, window);
        // The cold start's splash waits for the view the window opens on (splash.rs): looked at
        // only while it waits, with the core ready.
        if crate::splash::wants_view() && self.opening_view_ready(cx) {
            crate::splash::view_ready(window);
        }
        let theme = self.theme.clone();

        // The chat in front, shown by its layers.
        let bounds = window.bounds();
        // Where the helper's windows go: on the desktop, not on the window's own screen.
        let desktop = crate::sight::desktop_origin(view).unwrap_or((f32::from(bounds.origin.x), f32::from(bounds.origin.y)));
        let frame = (
            desktop.0,
            desktop.1,
            f32::from(bounds.size.width),
            f32::from(bounds.size.height),
            // The display's, without the zoom.
            window.scale_factor() / window.zoom(),
            window.is_window_active(),
            self.moving.any(),
        );
        // The helper hears the chat in front by its local id: none for a paired Computer's (S1).
        let front = self.current.local().unwrap_or_default();
        if self.told_front.as_deref() != Some(front) && self.core.is_some() {
            self.told_front = Some(front.to_string());
            self.helper.send(&ToHelper::Front { conversation_id: front.to_string() });
        }
        if !self.told_theme && self.core.is_some() {
            if let Some(theme) = self.browser_theme.clone() {
                self.told_theme = true;
                self.helper.send(&ToHelper::BrowserTheme { theme });
            }
        }
        if self.told != Some(frame) && self.core.is_some() {
            self.told = Some(frame);
            self.helper.send(&ToHelper::Window { x: frame.0, y: frame.1, width: frame.2, height: frame.3, scale: frame.4, active: frame.5, moving: frame.6 });
        }
        // Other Computers' helpers that said `ready`: the window's accessibility token.
        self.computers_frame(view);
        self.step_bot(now);
        self.start_pending(now, cx);
        let chat_id = crate::bot::chat_page(&self.current);
        if !view.is_null() {
            self.surfaces.begin_frame();
            // From the window's top: a Bot's panel has its row in the titlebar's.
            let main = self.main_clip();
            self.surfaces.area(view, (main.x, main.y, main.w, main.h));
        }
        let mut moving = self.frame.chrome.is_some() || self.pending.is_some() || self.bounce.is_some() || self.windows_moving(now);
        let mut homes: Vec<(Front, Regions, Panel, f32, f32)> = Vec::new();
        self.side.top_fade = None;
        let mut pano_leaving = Vec::new();
        // The chat going in a crossing in the Panoramica: drawn whole under the one coming.
        let mut pano_from: Option<Front> = None;
        let mut pano_hits: Vec<crate::pano::Laid> = Vec::new();
        let mut bar: Option<(f32, f32)> = None;
        // The chrome's morph this frame (pano_morph.rs): how far open, and the crossing chat's opacity.
        let mut morph_at: Option<(f32, f32)> = None;
        let mut measured_paint = None;
        let mut tabs_ahead = None;
        if self.core.is_some() && !view.is_null() {
            let size = self.frame_for(&self.current.clone()).0.page_frame().regions().chat.map_or((800., 800.), |c| (c.w, c.h));
            self.keep(size);
            let step = self.pano.as_mut().map(|p| p.step(now));
            if let Some(step) = &step {
                crate::motion::frame_log(|| format!("  pano at {:.3} to {} {}", step.p, step.target, if step.rest { "resting" } else { "moving" }));
            }
            // Back from the Panoramica: once its windows are within half a point of home (its
            // spring's tail is longer), the chat is home in this very frame, laid out as at home
            // (the strip, the divider and the header with it, as the web build's `mv-expose`
            // ends): no frame with the windows home and the chrome not, or the chrome elsewhere.
            let landed = step.as_ref().is_some_and(|s| {
                s.target == 0. && s.cross.is_none() && self.pano.as_ref().is_some_and(|p| p.cross.is_none()) && (s.rest || s.p * self.pano_reach < 0.5)
            });
            if let Some(probe) = self.pano_probe.as_ref().filter(|p| p.painting()) {
                measured_paint = Some((probe.clone(), pano_measure::Paint::of(step.as_ref(), landed, self.pano.as_ref().is_some_and(|p| p.cross.is_some()))));
            }
            if landed {
                // A tab still shrinking away as it lands closes now: its page would stay open.
                self.pano_closed(true, cx);
                self.pano = None;
            }
            if let Some(step) = step.filter(|_| !landed) {
                moving |= !step.rest || step.cross.is_some() || self.pano.as_ref().is_some_and(|p| p.closing.is_some() || p.glide.is_some() || p.arriving.is_some());
                self.pano_closed(false, cx);
                // Its chips fade in where they stand, 15 → 70 % of the way (pano_morph.rs).
                bar = Some((crate::pano_morph::chips(step.p), 0.));
                let current = self.current.clone();
                let home = self.pano_home(&current);
                morph_at = Some((step.p, 1.));
                match step.cross {
                    Some(c) => {
                        // Each where the crossing has it, in units of its travel: sideways
                        // `SIDE_IN`, up and down `RISE` fanned out by row (pano.rs `Cross`).
                        let along = |(x, y): (f32, f32)| move |row: f32| {
                            (x * SIDE_IN, y * RISE * (1. + FAN * row))
                        };
                        let previous = self.pano_home(&c.from);
                        let grid = |panel: &Panel| panel.tabs.iter().any(|t| t.kind == cadrega_core_client::TabKind::Chat);
                        let (coming, leaving) = if self.column.on && (grid(&previous.1) || grid(&home.1)) {
                            c.grid_opacities()
                        } else {
                            (c.coming, c.leaving)
                        };
                        morph_at = Some((step.p, coming));
                        pano_leaving = self.pano_windows(view, &c.from, previous, step.p, &along(c.gone), leaving,window,cx);
                        pano_from = Some(c.from);
                        pano_hits = self.pano_windows(view, &current, home, step.p, &along(c.offset), coming,window,cx);
                    }
                    None => pano_hits = self.pano_windows(view, &current, home, step.p, &|_| (0., 0.), 1.,window,cx),
                }
            } else {
                if let Some(switch) = self.switch.as_mut() {
                    moving = true;
                    let crossing = switch.step(now);
                    let from = switch.from.clone();
                    if crossing.done {
                        self.switch = None;
                    }
                    let (regions, panel) = self.place_home(view, &from, crossing.gone, crossing.gone_opacity, window, cx);
                    homes.push((from, regions, panel, crossing.gone, crossing.gone_opacity));
                }
                // A second drag can already be following the incoming chat.
                let current = self.current.clone();
                let (held, opacity) = self.chat_travel(&current);
                let (regions, panel) = self.place_home(view, &current, held, opacity,window,cx);
                homes.push((current, regions, panel, held, opacity));
            }
            self.keep_remote_tabs();
            // In the Panoramica every tab of the chat is a window: none is closed meanwhile.
            if self.pano.is_none() {
                tabs_ahead = Some(self.keep_tabs());
            }
        }
        let home_chat = homes.iter().find(|(chat, ..)| *chat == self.current).map(|(chat, _, panel, ..)| panel.place_for(chat));
        let side_input = match home_chat {
            Some(ChatPlace::Side { conversation, tab }) if !self.modal() && !self.pano_is_open() => Some((conversation, tab)),
            _ => None,
        };
        // Settings and the overlay, over the whole window: Settings' page is clear round its sheet.
        let full =(0., 0., self.frame.width, self.frame.height);
        // ⌘K, the image viewer and the common dialogs are the shell's own (overlay/mod.rs): their
        // window is opened, kept at the window's size and let go here, with or without a core.
        self.native_overlay_frame(window, cx);
        if self.core.is_some() {
            // Only a web layer needs this page. The gallery can prepare it on
            // hover before the click. Both paths use the same idle lifetime.
            let mut web_layer = self.web_overlay().cloned();
            if web_layer.is_some() && !self.surfaces.try_open(&self.helper, OVERLAY, SurfaceQuery::Overlay, (self.frame.width, self.frame.height)) {
                self.close_bot_form();
                self.overlay = None;
                web_layer = None;
                self.settle_keyboard();
                cx.notify();
            }
            // At the window's size while it is there: a layer opened after the window was
            // resized resizes nothing, and its page draws at once (it stayed clear, its
            // Usage panel drawn but not shown, until the window was resized again).
            self.surfaces.resize(&self.helper, OVERLAY, (self.frame.width, self.frame.height));
            if let Some(section) = self.settings.clone() {
                let query = SurfaceQuery::Settings { section: (!section.is_empty()).then(|| section.clone()) };
                self.surfaces.open(&self.helper, SETTINGS, query, (full.2, full.3));
                if !view.is_null() {
                    let place = Place { top: true, ..Place::at_home(full.0, full.1, full.2, full.3) };
                    self.surfaces.place(view, &self.helper, SETTINGS, place);
                }
                self.surfaces.context(&self.helper, SETTINGS, serde_json::json!({ "visible": true, "section": section }));
            }
            if web_layer.is_some() && !view.is_null() {
                let place = Place { top: true, ..Place::at_home(0., 0., self.frame.width, self.frame.height) };
                self.surfaces.place(view, &self.helper, OVERLAY, place);
            }
            let shown = web_layer.is_some();
            let layer = web_layer.as_ref().and_then(|o| o["layer"].as_u64());
            // The Widget panel viewer's place is no word of this context: its page is one of the
            // window's live pages (islands.rs `VIEWER_SURFACE`), and the helper gives it. A page
            // kept a while after its layer is told it shows none, a native layer's included.
            self.surfaces.context(&self.helper, OVERLAY, serde_json::json!({ "visible": shown, "overlay": web_layer.unwrap_or(serde_json::Value::Null), "layer": layer }));
            self.bot_form_frame(view, cx);
            // The chat in front is visible; the others are parked.
            let chats: Vec<String> = self.surfaces.ids().filter(|id| id.starts_with("chat:")).cloned().collect();
            for id in chats {
                // This document has no composer. Keep it out of the way, without
                // switching it to a second editor when the native one returns.
                if id == "chat:new" && self.parking_artifacts() {
                    self.surfaces.context(&self.helper, &id, serde_json::json!({ "visible": false }));
                    continue;
                }
                let in_front = id == chat_id || self.switch.as_ref().is_some_and(|s| chat_surface(&s.from.text()) == id);
                let covered_by_side = homes.iter().any(|(chat, _, panel, ..)| {
                    chat.local().is_some_and(|owner| id.strip_prefix("chat:") == Some(owner)) && matches!(panel.place_for(chat), ChatPlace::Side { .. })
                });
                let visible = in_front && !covered_by_side;
                let mut context = serde_json::json!({ "visible": visible });
                // The new chat's folder, Immagini and Artefatti, every frame as the rest: a page
                // opened again after `tell_new_chat` would not have them (`context` sends what changed).
                if id == "chat:new" {
                    context["directory"] = serde_json::json!(self.sidebar.directory);
                    context["imagine"] = serde_json::json!(self.sidebar.imagine);
                    context["artifacts"] = serde_json::json!(self.sidebar.artifacts);
                }
                self.surfaces.context(&self.helper, &id, context);
            }
        }
        // A crossing or Panoramica can land during layout. Resume the watch
        // before the first live card, even if the chat won't draw another frame.
        if delegations_paused && !self.delegations_paused() {
            self.observe_delegations();
        }
        self.summary_grid(&pano_hits);
        // The Riepilogo's state for this frame, then its place (panel/activity.rs).
        self.summary_reconcile(cx);
        // A handle held: the composers' pages keep the layout of the press (drag_freeze.rs).
        self.freeze_frame();
        if !crate::composer::host::enabled() || !self.column.computers.is_empty() { self.tell_column(window.zoom()); }
        let mut native_footers = self.native_column_footers_by_chat(window,cx); // Native column (column.rs, CADREGA_NATIVE_TIMELINE=1)
        // Cap the pinned card with the native composer's height from this very frame.
        if !view.is_null() {
            self.place_preview(now, window, cx);
            self.place_summary(view, window, cx);
            // An idle transcript supplies no frames for the card or its dock.
            moving |= self.panel.summary.animating();
            // The island: drawn by the shell, with no page and no helper (notch/mod.rs); its page
            // only as the whole island with its switch. A call is the call layer's (call.rs).
            self.place_notch(view, window, cx);
            // Voce & Chiamate 3.5: the call's page, when a call is asked, on or ringing.
            self.place_call(view, window, cx);
        }
        // Native timeline (shell/timeline.rs): in each column's timeline area, before the
        // columns' ground takes their areas; its islands placed in this frame's transaction.
        self.diff_in_use = false;
        let mut timelines = self.native_frame_by_chat(view, window, cx);
        // A side chat in the panel (side.rs): its ground under the pages, its header and
        // timeline with the native timelines.
        let (side_ground, side_over) = self.side_frame(view, &mut timelines, window, cx);
        // The searches open in the chats (find.rs): each goes with its chat, before the keys settle.
        self.find_follow(window, cx);
        // The run indicators' dots painted in sight in the last frame move on, whatever showed
        // them: served here once a render, for every view (sidebar/mod.rs `dots_upkeep`).
        let running: Vec<&str> = self.model.iter().flat_map(|m| &m.state.conversations)
            .chain(self.paired_entries().iter().flat_map(|e| &e.rows)).filter_map(cadrega_sidebar::run_id).collect();
        crate::sidebar::dots_upkeep(&running, window, cx);
        if self.surfaces.has(crate::side::SIDE_COMPOSER) {
            let job = self.exposed_job();
            let focus = job.as_ref().and_then(|j| self.job_keyboard(j).filter(|k| *k == &j.target)?.here_id())
                .filter(|_| self.surfaces.focused.as_deref() == Some(crate::side::SIDE_COMPOSER))
                .or_else(|| side_input.map(|(chat, _)| chat));
            self.surfaces.context(&self.helper, crate::side::SIDE_COMPOSER, json!({ "focusComposer": focus }));
        }
        self.end_composer_frame(window, cx);
        let composer_captures = std::mem::take(&mut self.composer.captures);
        // The diff card's preview, drawn natively over the composer (shell/native_islands.rs).
        let diff = self.native_diff_element(cx);
        // The pages an agent showed, of every timeline shown: closed and opened by their one
        // owner, then placed (shell/timeline.rs).
        let island_had_keys = self.surfaces.focused.as_ref().filter(|id| id.starts_with("island:")).cloned();
        let pin_due = self.place_pages(view, window, cx);
        // One word a frame on presenting with the layers: an island's, or a held divider's, whose
        // composers move with it (vendor/CADREGA.md; neither turns off the other's). During chrome
        // flight, only synchronize layer presentation when a web surface is actually visible in the
        // workspace (pure native chats stay zero-stall Metal).
        let carried = self.frame.chrome.is_some() && self.surfaces.shows_in_workspace();
        window.set_present_with_layers(std::mem::take(&mut self.present_layers).decide(self.resizing_columns() || carried));
        self.surfaces.hide_unplaced();
        if let Some(place) = home_chat.filter(|_| homes.iter().any(|(chat, _, _, _, opacity)| *chat == self.current && *opacity > 0.)) {
            self.audit_placed_chat(place, cx);
            self.see_front(place, window, cx);
        }
        let front_visible = homes.last().is_some_and(|(front, _, _, _, opacity)| front == &self.current && *opacity > 0.)
            || pano_hits.iter().any(|hit| hit.id == CHAT_TAB && hit.opacity > 0.);
        let field_visible = front_visible && self.surfaces.placed(&self.keyboard_surface(&self.current)).is_some_and(|p| p.opacity > 0.);
        if std::mem::replace(&mut self.field_visible, field_visible) != field_visible && field_visible {
            self.offer_field();
        }
        // Who has the keyboard (keyboard.rs), and the window's own focus with it.
        self.settle_keyboard();
        self.follow_keyboard(window, cx);
        // Pins were placed with the previous keyboard owner. If that protection was just
        // lifted after expiry, give the pool exactly one opportunity to release it.
        if island_had_keys.is_some() && island_had_keys != self.surfaces.focused { cx.notify(); }
        // Pages that should show and show no frame of their size (surface_watch.rs): asked again,
        // a few times; a look is asked for when the next is due.
        self.watch_surfaces(cx);
        // Each tab's page told whether it shows: one out of sight parks (no polling, no stream
        // followed, nothing animated: TabSurface's `parked`), as the web build's tabs not in
        // front did. Only the app's pages: a browser tab's page is a site's, resting by itself.
        let tabs: Vec<String> = self.surfaces.ids().filter(|id| (id.starts_with("bot:") || id.starts_with("tab:") || id.starts_with(crate::remote_tab::PREFIX)) && self.surfaces.is_page(id)).cloned().collect();
        for id in tabs {
            let shown = self.surfaces.placed(&id).is_some();
            if id.starts_with("bot:") {
                self.surfaces.context(&self.helper, &id, self.bot_context(&id, shown && self.bot_open()));
                continue;
            }
            let focus = side_input.filter(|(_, tab)| id.strip_prefix("tab:") == Some(*tab)).map(|(chat, _)| chat);
            let mut context = serde_json::json!({ "visible": shown, "focusComposer": focus });
            // Another Computer's tab page takes this window's light or dark and style, as its composer
            // does (windowLook.ts `useWindowLook`); this Mac's pages read their core's appearance.
            if crate::remote_tab::is_page(&id) {
                if let Some((tab, _)) = crate::remote_tab::parse(&id).filter(|(tab, _)| tab.kind.bot_page()) {
                    context = self.paired_bot_context(&tab, shown);
                } else {
                    context["remotePanel"] = self.remote_panel_context(&id);
                    self.tell_window_look(&mut context);
                }
            }
            if shown && id.starts_with("tab:") {
                let panel = self.remote_panel_context(&id);
                if !panel.is_null() { context["remotePanel"] = panel; }
            }
            if crate::remote_tab::is_browser(&id) {
                context["remoteBrowser"] = self.browser_context(&id);
                self.bind_browser_input(&id);
            }
            self.surfaces.context(&self.helper, &id, context);
        }
        if self.surfaces.has(crate::column::COMPOSER) {
            let panel = self.remote_panel_context(crate::column::COMPOSER);
            self.surfaces.context(&self.helper, crate::column::COMPOSER, serde_json::json!({"remotePanel":panel}));
        }
        self.surfaces.end_frame();
        self.finish_surface_lifetimes(pin_due, tabs_ahead, &crate::surface_policy::policy().closable_tab_kinds, cx);
        if self.accessibility.wanted() {
            self.accessible(&pano_hits, regions.workspace);
        }
        // Fingers held still need no animation frames, but this is not home yet.
        let at_rest = !moving && !self.chat_moving();
        if !at_rest {
            self.rested_at = None;
        } else if self.rested_at.is_none() {
            self.rested_at = Some(now);
            // Once more a second from now, to read the tabs ahead.
            cx.spawn(async move |this, cx| {
                cx.background_executor().timer(Duration::from_millis(1100)).await;
                let _ = this.update(cx, |_, cx| cx.notify());
            })
            .detach();
        }
        if at_rest {
            let origin = desktop;
            let mut ids = vec![self.column_surface(&self.current), SETTINGS.to_string(), OVERLAY.to_string()];
            ids.extend(self.front_tab().and_then(|t| Self::tab_page_name(&self.current, &t)));
            for id in ids {
                self.surfaces.frame_at_rest(&self.helper, &id, origin);
            }
        }
        if moving {
            self.quick_until = Some(now + Duration::from_millis(600));
            window.request_animation_frame();
        }

        // The display at its highest rate while something moves, and a while after with no
        // frame drawn for it (`keep_rate`).
        if self.resizing.is_some() {
            self.quick_until = Some(now + Duration::from_millis(600));
        }
        self.keep_rate(now, moving, view, cx);
        if !view.is_null() && self.sight.is_none() {
            self.watch_sight(view, cx);
        }
        // Drawn, the window is in sight: a helper that came while it was not hears it now.
        self.tell_references();
        self.tell_sight();

        let modal = self.modal();
        self.resize_interrupted(window, cx);
        self.holds_interrupted();
        // The swap button over the divider is a window of its own: it goes with the chrome that
        // has it, in the Panoramica and under a window-wide layer.
        if bar.is_some() || modal {
            self.drop_swap(window, cx);
        }
        let mut chrome: Vec<gpui::AnyElement> = Vec::new();
        self.computers.remote_frame = self.drawn_remote_tabs(&homes);
        for (chat, regions, panel, dx, opacity) in &homes {
            chrome.extend(self.bot_placeholders(chat, regions, *dx, *opacity));
            chrome.extend(self.panel_chrome(chat, regions, panel, *dx, *opacity, window, cx));
        }
        let bar = bar.map(|(opacity, dy)| (opacity, self.pano_bar(opacity, dy, regions.workspace, window, cx)));
        // The chat in front's chrome on its way between home and the Panoramica, over its windows
        // and under its chips, its labels glued to their windows: never a frame with the strip or
        // the header gone, never two headers (pano_morph.rs). Only on the way: at rest it is not
        // laid out, and the chat's window draws its landed header itself (`chat_tab_landed`).
        let morph = match morph_at {
            Some((p, presence)) if self.morph_runs(p) => self.pano_morph(p, presence, &pano_hits, &pano_leaving, window, cx),
            _ => {
                self.panel.morph = crate::pano_morph::Record::default();
                self.panel.grounded.clear();
                Vec::new()
            }
        };
        let (window_w, window_h) = (self.frame.width, self.frame.height);
        // The main column as its pages are cut to it (`Surfaces::area`): what the workspace draws
        // natively is cut there too, so what moves past its edge goes under the sidebar.
        let main = self.main_clip();
        let ready = if self.column_native(&self.current) { self.column_ready(&self.current) } else { self.surfaces.is_ready(&chat_id) };
        // Native column (column.rs, CADREGA_NATIVE_TIMELINE=1): under the pages, over the Panoramica's ground there.
        let grounds = self.column_grounds(cx);
        // The chats of a crossing, back to front, each drawn whole over the one before: its
        // ground, its timeline, its composer (shell/layers.rs).
        let crossing = layers::crossing(match (&bar, &pano_from) {
            (Some(_), Some(from)) => vec![from.clone(), self.current.clone()],
            (Some(_), None) => Vec::new(),
            (None, _) => homes.iter().map(|(chat, ..)| chat.clone()).collect(),
        });
        // Where a page lies over the native timeline (the composer's menus, its activity card,
        // the strip's summary): the pages' input there, over the timeline.
        let pages_over = self.pages_over(cx);
        // The floating card's ground, over the Panoramica's while it goes or comes there.
        let floating = self.floating_ground();
        let (floating, pano_floating) = if bar.is_some() { (Vec::new(), floating) } else { (floating, Vec::new()) };
        let sidebar = regions.sidebar;
        let workspace = regions.workspace;
        let (native, mut native_top) = self.chrome(&regions, &homes, window, cx);
        if homes.iter().any(|(chat, _, _, dx, _)| chat == &self.current && *dx != 0.) {
            self.clip_sliding_header(main, &mut native_top);
        }
        // Normal-Full and Split: the veil the content passes under at the window's top, over the
        // timelines and under the header (veil.rs); Split's hairline under the chat's header.
        let veil = if bar.is_some() { Vec::new() } else { self.veil_elements(&homes) };
        let hairlines = if bar.is_some() { Vec::new() } else { self.header_hairlines(&homes) };
        self.tell_faces(window, cx);
        let windows = self.windows(&regions, &homes, moving, window, cx);
        // The Panoramica's windows, each's ground, hairline, shadow and header under its page; in
        // a crossing each chat's windows with its column, timeline and composer, the chat going
        // under the one coming (shell/layers.rs); then the columns of no chat of it. Built before
        // `header_pictures_round` so the header pictures requested by `pano_frame` are taken at
        // the root (header/pictures.rs), which also pre-takes the chat in front's at home.
        // At home the native column: under the pages' input, and over it under the panel's chrome.
        let summary_captures = self.summary_layers(&pano_hits, pano_from.as_ref().map(|from| (from, pano_leaving.as_slice())), &mut native_footers, window, cx);
        let parts = layers::Parts { ground: grounds, timeline: timelines, footer: native_footers, side_ground, side_over, diff };
        let (column, timelines, pano_stack) = if bar.is_some() {
            let frames = |laid: &[crate::pano::Laid]| laid.iter().filter(|laid| laid.opacity > 0.).map(|laid| self.pano_frame(laid, window)).collect::<Vec<_>>();
            let frames = if crossing.is_empty() {
                vec![frames(&pano_leaving).into_iter().chain(frames(&pano_hits)).collect()]
            } else {
                vec![frames(&pano_leaving), frames(&pano_hits)]
            };
            (Vec::new(), Vec::new(), layers::in_pano(&crossing, frames, parts, pano_floating))
        } else {
            let (under, over) = layers::at_home(&crossing, parts);
            (under, over, Vec::new())
        };
        let header_captures = self.header_pictures_round(window, cx);
        // The search's pills and the zoom's readout (find.rs), over the timelines and the header.
        let pills = self.find_elements(window, cx);

        div()
            .size_full()
            .relative()
            // A translucent window paints each region's own ground instead (chrome.rs).
            .when(!theme.glass.translucent, |d| d.bg(theme.bg))
            .text_color(theme.text)
            .text_size(px(14.))
            .track_focus(&self.focus)
            .key_context(if self.pano_is_open() { "Shell Pano" } else { "Shell" })
            .on_action(cx.listener(|this, _: &crate::Next, _, cx| if this.pano_is_open() { this.pano_go(1., false, cx) } else { this.go(1., 0., cx) }))
            .on_action(cx.listener(|this, _: &crate::Prev, _, cx| if this.pano_is_open() { this.pano_go(-1., false, cx) } else { this.go(-1., 0., cx) }))
            .on_action(cx.listener(|this, _: &crate::Open, _, cx| this.pano_open(cx)))
            .on_action(cx.listener(|this, _: &crate::Close, _, cx| this.pano_close(None, cx)))
            .map(|root| crate::app::on(self, root, window, cx))
            .on_modifiers_changed(cx.listener(|this, e: &gpui::ModifiersChangedEvent, _, cx| this.modifiers(&e.modifiers, cx)))
            .capture_key_down(cx.listener(|this, e: &KeyDownEvent, window, cx| {
                if e.keystroke.key == "escape" && this.dismiss_unplaced_overlay(cx) {
                    cx.stop_propagation();
                    return;
                }
                if this.native_picker_key(&e.keystroke,window,cx) {cx.stop_propagation();return}
                this.command.spoil();
                this.surfaces.acted();
                if this.panel_menu_key(&e.keystroke.key, cx) || (e.keystroke.key == "escape" && this.popovers_escape(cx)) {
                    cx.stop_propagation();
                }
            }))
            .on_key_down(cx.listener(|this, e: &KeyDownEvent, _, cx| this.window_key(e, cx)))
            // The native deck's window takes the pointer over its cards (pip/window.rs).
            .on_mouse_move(cx.listener(|this, e: &MouseMoveEvent, _, cx| this.pip_hit(e.position, cx)))
            .capture_any_mouse_down(cx.listener(|this, e: &MouseDownEvent, window, cx| {
                this.command.spoil();
                this.surfaces.acted();
                this.cancel_field();
                this.active_at_press = window.is_window_active();
                this.empty_down = None;
                // A press beside the strip switch's Riepilogo closes it (its switch toggles it); a
                // pinned one stays, the content under it the person's (panel/activity.rs).
                let (x, y) = (f32::from(e.position.x), f32::from(e.position.y));
                if !this.surfaces.takes(crate::notch::NOTCH, x, y)
                    && !this.modal()
                    && !this.pano_showing()
                    && this.notch.column_press(x, y)
                {
                    cx.notify();
                }
                // A press beside the island (a window of its own): its open card goes back to its pill.
                this.notch_outside_press(cx);
                this.composer_outside_press(x,y,window,cx);
                // A press in the window: Escape is no longer the Riepilogo's card's.
                this.panel.summary.disengage();
                // Its switch is the strip's, or the chat header's where a narrow column floats it:
                // that press toggles it (closes it), it must not close it first to reopen it.
                let on_switch = ["tools-env", "hd-activity"].iter().any(|id| this.sidebar.placed.borrow().get(*id).is_some_and(|b| b.contains(&e.position)));
                if this.panel.summary.transient() && !this.panel.summary.contains(x, y) && !on_switch {
                    this.close_summary(cx);
                }
                // A press in the chrome sets its own again (a row, a tab), after this.
                this.dnd.press = None;
                // A folder's drag let go off its header left no click to end: this press's
                // click is its own (sidebar/project_drag.rs).
                this.sidebar.drag_ended = false;
                this.popover_at_press = this.sidebar.menu.open_key().is_some() || this.panel.tabs_menu.is_open() || this.panel.menu.is_some() || this.panel.summary.is_open() || this.sidebar.cards.anchor().is_some();
                // A press anywhere in the window closes the panel's open menu (its own presses are
                // its window's).
                this.panel.menu_closed_by_press = this.panel.menu.is_some();
                this.close_panel_menu(cx);
            }))
            // The titlebar: the window is dragged by it.
            .child(div().absolute().left_0().top_0().w_full().h(px(HEADER)).window_control_area(gpui::WindowControlArea::Drag))
            // The sidebar, the rail, the titlebar's tools and the chat's header, natively.
            .children(native)
            .when_some(self.sidebar.notice.as_ref().filter(|(key, _)| key.is_none() && !self.frame.sidebar_open), |d, (_, message)| {
                d.child(div().absolute().top(px(4.)).right(px(12.)).rounded_md().px(px(8.)).py(px(3.)).bg(theme.bg).text_color(theme.text).child(message.clone()))
            })
            .child(in_main(main, (window_w, window_h), column))
            // The workspace takes the person's input for the pages shown over it; the panel's
            // strip and divider are drawn over it, natively.
            .child(self.drawn_surface_input("workspace", (workspace.x, workspace.y, workspace.w, workspace.h), true, cx).when(!ready && !self.paired_bot_transcript(&self.current), |d| {
                let state = match (self.core.is_some(), self.helper.is_up()) {
                    // Two starts of the helper in a row showed the sign that their `ready` would
                    // not come, and no other is started (helper.rs `Stall`).
                    _ if self.helper.failed() => cadrega_i18n::t("shell.launcher.theWindowCouldNotOpen"),
                    _ if self.sidebar.artifacts && self.current == Front::new_chat() => cadrega_i18n::t("shell.launcher.openingArtifacts"),
                    (true, true) => "…",
                    (true, false) => "Reconnecting…",
                    (false, _) => "Cadrega",
                };
                // Over the input's canvas, which fills the area in its flow.
                d.child(div().absolute().top_0().left_0().size_full().flex().items_center().justify_center().text_color(theme.faint).child(state))
            }))
            // The floating card's ground (floating.rs), under its timeline; the native timeline,
            // over the pages' input, under the panel's chrome.
            .child(in_main(main, (window_w, window_h), floating.into_iter().chain(timelines).chain(veil).chain(pages_over).chain(chrome).collect()))
            // The titlebar's tools, the chat's header and its hairline: over the rows that go on
            // under the header and over their fade, crisp (chrome.rs, veil.rs).
            .children(native_top)
            .child(in_main(main, (window_w, window_h), hairlines))
            .child(in_main(main, (window_w, window_h), pills))
            // The sidebar's edge, over the timeline and the pages it borders (half of it lies on
            // them): its press is its own (`press_handle`).
            .when(self.frame.sidebar_open, |d| d.child(
                div()
                    .id("sidebar-edge")
                    .occlude()
                    .absolute()
                    .left(px(sidebar.x + sidebar.w - 3.))
                    .top(px(sidebar.y))
                    .w(px(6.))
                    .h(px(sidebar.h))
                    .cursor_col_resize()
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(|this, e: &MouseDownEvent, window, cx| {
                            press_handle(window, cx);
                            this.resizing = Some(Resize::Sidebar { x0: f32::from(e.position.x), w0: this.frame.sidebar });
                            cx.notify();
                        }),
                    ),
            ))
            .children(windows)
            // The Panoramica: its bar, and each window a place to click that brings it home.
            .when_some(bar, |d, (_, bar)| {
                let workspace = regions.workspace;
                d.child(div().absolute().left(px(workspace.x)).top(px(workspace.y)).w(px(workspace.w)).h(px(workspace.h)).bg(self.theme.bar.ground).on_scroll_wheel(cx.listener(|this, e: &ScrollWheelEvent, _, cx| this.wheel(e, cx))))
                    // Each window's ground, hairline and shadow under its page, and the chat's header.
                    .child(in_main(main, (window_w, window_h), pano_stack))
                    .child(in_main(main, (window_w, window_h), morph))
                    .child(bar)
                    .child(in_main(main, (window_w, window_h), pano_hits.into_iter().filter(|laid| !laid.closing).map(|laid| {
                        let visible = laid.pointer_visible(self.pano.as_ref().is_some_and(|p| p.cross.is_some()));
                        let front = self.current.clone();
                        let x_front = front.clone();
                        let (r, tab) = (laid.rect, laid.id);
                        let media = self.tab_target(&front,&tab);
                        let (hover_tab, x_tab) = (tab.clone(), tab.clone());
                        let shown = laid.closable && self.pano.as_ref().is_some_and(|p| p.over_x.as_deref() == Some(tab.as_str()) || p.hover.as_deref() == Some(tab.as_str()));
                        div()
                            .id(gpui::SharedString::from(format!("pano-window-{tab}")))
                            .block_mouse_except_scroll()
                            .absolute()
                            .left(px(r.x))
                            .top(px(r.y))
                            .w(px(r.w))
                            .h(px(r.h))
                            .on_hover(cx.listener(move |this, hovered: &bool, _, cx| {
                                if let Some(pano) = this.pano.as_mut() {
                                    if *hovered {
                                        pano.hover = Some(hover_tab.clone());
                                    } else if pano.hover.as_deref() == Some(hover_tab.as_str()) {
                                        pano.hover = None;
                                    }
                                    cx.notify();
                                }
                            }))
                            .when(crate::shield::enabled(), |d| d.child(crate::sidebar::placed(&self.sidebar.placed, &format!("pano.window:{front}:{tab}"))))
                            .on_mouse_down(MouseButton::Left, cx.listener(move |this, _: &MouseDownEvent, _, cx| {
                                cx.stop_propagation();
                                if media.is_some() && this.tab_target(&front,&tab) != media { return; }
                                if visible && this.current == front { this.pano_close(Some(tab.clone()), cx) }
                            }))
                            .when(shown, |d| d.child(self.pano_x(x_tab, r, x_front, visible, cx)))
                            .into_any_element()
                    }).collect()))
            })
            // A window-wide layer takes all input, over the native chrome too, and nothing under
            // it hears it (the strip's tabs under the image viewer's buttons).
            .when(modal, |d| d.child(self.surface_input("modal", (0., 0., window_w, window_h), cx).occlude()))
            // A layer the shell draws itself (overlay/mod.rs): its sheet is a window of its own
            // over this one; here, its field and its keys.
            .children(self.native_overlay_sink(cx))
            // No drag strip over Settings: every press there is the page's, on its veil (which
            // closes it) as on its ×, and the Wallet is a view inside the sheet.
            // The notch: over everything, its shape alone takes the pointer (notch.rs); beside
            // it the titlebar still drags and the pages and the chrome still take their own.
            // The call's pill (call.rs): under the notch, over the rest, where it takes alone.
            .children(self.call_inputs(cx))
            .when_some(self.notch.page_rect(), |d, r| d.child(self.surface_input("notch", (r.x, r.y, r.w, r.h), cx).occlude()))
            // A handle held: the pointer is its own until let go.
            .when(self.resizing.is_some(), |d| d.child(self.resize_tracking(cx)))
            // Off-screen composer captures hoisted outside `in_main` so sidebar clipping never
            // truncates miniature textures (`shown = false` moves paint ops out of the main scene).
            .children(composer_captures)
            // The same for the chats' headers as the Panoramica's windows draw them.
            .children(header_captures)
            .children(summary_captures)
            // A press in the chrome (a chat's row, a Bot's) followed wherever the pointer goes, to
            // become its drag the moment it has moved far enough (dnd.rs `follow`).
            .child(crate::dnd::follow(cx.entity().downgrade(), Shell::press_moved, Shell::press_released))
            // Last: what a screen reader reads, once every view has rendered.
            .child(crate::accessibility::publisher(cx.entity(), |this: &mut Shell, view| this.accessibility.commit(view, &this.surfaces)))
            // Reconcile native Bot players after layout establishes which faces are visible.
            .child(crate::faces::faces_publisher(cx.entity()))
            // Once everything is laid out: a popover whose control has gone or moved closes
            // (chrome.rs), after this frame, as GPUI cannot close a window while drawing one.
            .child({
                let shell = cx.entity().downgrade();
                gpui::canvas(|_, _, _| (), move |_, _, _, cx| {
                    let shell = shell.clone();
                    cx.defer(move |cx| {
                        let _ = shell.update(cx, |shell, cx| shell.popovers_follow(cx));
                    });
                })
                .absolute()
                .size_0()
            })
            // CADREGA_SIDEBAR_TIMES: the frame's paint ends here (sidebar/timing.rs).
            .when(crate::sidebar::timing::on(), |d| d.child(gpui::canvas(|_, _, _| (), |_, _, _, _| crate::sidebar::timing::painted()).absolute().size_0()))
            .when_some(measured_paint, |d, (probe, frame)| d.child(gpui::canvas(|_, _, _| (), move |_, _, _, _| probe.painted(frame)).absolute().size_0()))
    }
}

/// Elements drawn in window points, cut to the main column (`main`): a box there, hiding what
/// goes past it, and inside it a window-sized one back at the window's corner.
fn in_main(main: Rect, window: (f32, f32), children: Vec<gpui::AnyElement>) -> gpui::AnyElement {
    div()
        .absolute()
        .left(px(main.x))
        .top(px(main.y))
        .w(px(main.w))
        .h(px(main.h))
        .overflow_hidden()
        .child(div().absolute().left(px(-main.x)).top(px(-main.y)).w(px(window.0)).h(px(window.1)).children(children))
        .into_any_element()
}

/// A chat's id as the frame log says it: its first eight bytes, cut back to a character's edge
/// so an id that is not ASCII never panics the frame.
pub(crate) fn short(id: &str) -> &str {
    &id[..id.floor_char_boundary(8)]
}

/// What the window shows, as the chrome's popovers are concerned (chrome.rs): the chat in
/// front, whether it is moving (a switch, held under the fingers, about to cross), the
/// Panoramica, the window's size, the sidebar's place, the chrome moving, the chat's panel
/// (open, over the workspace, swapped), Settings or the overlay over it all. A popover opened
/// in one closes when it becomes another: what it hung from has moved or gone.
#[derive(Clone, PartialEq)]
pub(crate) struct Stage {
    chat: Front,
    moving: bool,
    pano: bool,
    size: (i32, i32),
    sidebar: (bool, bool),
    chrome: bool,
    panel: (bool, bool, bool),
    tab: Option<String>,
    over: bool,
}

impl Shell {
    /// Both AppKit's live resize and an in-window divider change column
    /// geometry every frame. Present the editor with this frame's clip.
    pub(crate) fn resizing_columns(&self) -> bool {
        self.resizing.is_some() || self.moving.resize
    }

    /// The main column's clip rect in window points (`in_main`), outside the sidebar.
    pub(crate) fn main_clip(&self) -> Rect {
        let regions = self.frame.regions();
        Rect {
            x: regions.workspace.x,
            y: 0.,
            w: regions.workspace.w,
            h: regions.workspace.y + regions.workspace.h,
        }
    }

    /// chrome.rs puts the optional fixed titlebar tools first. Keep those
    /// over the sidebar, clipping the sliding header like its page.
    fn clip_sliding_header(&self, main: Rect, top: &mut Vec<gpui::AnyElement>) {
        let tools = usize::from(crate::titlebar::row(self.frame).is_some());
        let header = top.split_off(tools);
        top.push(in_main(main, (self.frame.width, self.frame.height), header));
    }

    /// The window's stage this frame; a change closes the popovers, before anything is drawn.
    fn popovers_stage(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let panel = self.panel_of(&self.current.clone());
        let stage = Stage {
            chat: self.current.clone(),
            moving: self.chat_moving(),
            pano: self.pano.is_some(),
            size: (self.frame.width.round() as i32, self.frame.height.round() as i32),
            sidebar: (self.frame.sidebar_open, self.frame.rail),
            chrome: self.chrome_motion.moving(),
            panel: (panel.open, panel.full, panel.swapped),
            tab: panel.active,
            over: self.settings.is_some() || self.overlay.is_some(),
        };
        if let Some(was) = self.stage.as_ref().filter(|was| **was != stage) {
            // The address editor is shared. Let an edit survive a resize of its own tab,
            // but never send keys to an invisible field or reuse the edit in another tab.
            if (stage.chat != was.chat || stage.tab != was.tab || !stage.panel.0 || stage.pano || stage.moving || stage.over)
                && self.panel.browser.address_focused(window, cx)
            {
                window.focus(&self.focus);
            }
            self.close_popovers_for_stage(cx);
        }
        self.stage = Some(stage);
    }

    /// A chat's panel, from the core's workspace.
    /// A chat's panel, from the core's workspace: none for a paired Computer's chat, which has no
    /// tabs here (S1), whatever a chat of this Mac with the same id holds.
    pub(crate) fn panel_of(&self, conversation: &Front) -> Panel {
        let workspace = || crate::model::panel_for(self.model.as_ref().and_then(|m| m.workspace.as_ref()), conversation, self.is_bot(conversation))
            .with_known_chats(|id| self.model.as_ref().is_some_and(|model| model.state.conversation(id).is_some()));
        if let Some(key) = self.remote_owner(conversation).or_else(|| conversation.chat().filter(|k|
            k.computer().is_here() && !self.is_bot(conversation) && self.sidebar.computers.panel(k).is_some_and(|p| !p.tabs.is_empty()))) {
            let mut panel = Panel::remote_view(key, &self.window_panel(key));
            let browser_tabs = panel.tabs.iter_mut().filter(|t| matches!(t.kind, cadrega_core_client::TabKind::Browser));
            for (tab, row) in browser_tabs.zip(self.browser_rows(key)) {
                tab.title = row.label().into();
                tab.owner = row.tab_owner.clone();
                tab.pinned = Some(row.pinned);
                tab.browser = Some(cadrega_core_client::BrowserTab {
                    tab_id: row.page_id.clone(), conversation_id: row.page_chat.clone().unwrap_or_default(), url: row.url.clone(),
                });
            }
            if let Some(entry) = conversation.paired().and_then(|p| self.paired_entry(p)) {
                for tab in &mut panel.tabs {
                    if let Some(ref child) = tab.chat && let Some(row) = entry.rows.iter().find(|r| r.id == child.conversation_id) {
                        tab.title = row.title.clone();
                    }
                }
            }
            // A subagent's tab is titled with its subagent's name (remote_tab/panel.rs `note_agent_names`).
            for tab in panel.tabs.iter_mut().filter(|tab| tab.agents.is_some()) {
                if let Some(name) = self.computers.agent_names.get(&tab.id) { tab.title = name.clone(); }
            }
            for tab in panel.tabs.iter_mut().filter(|tab| tab.kind == cadrega_core_client::TabKind::Chat && tab.chat.is_none()) {
                if let Some(job) = crate::remote_tab::RemoteTab::for_owner(conversation, &tab.id) {
                    tab.title = self.remote_tab_title(&job);
                }
            }
            return if key.computer().is_here() { workspace().with_jobs(panel) } else { panel };
        }
        workspace()
    }

    /// The panel of an owner of this Mac's workspace, by its local id (a chat or a draft).
    pub(crate) fn panel_of_owner(&self, owner: &str) -> Panel {
        Front::here(owner).map(|f| self.panel_of(&f)).unwrap_or_default()
    }

    /// The window as one chat has it: its panel open or not, beside or over the chat,
    /// swapped, at its width (or the width being dragged).
    pub(crate) fn frame_for(&self, conversation: &Front) -> (Frame, Panel) {
        let panel = self.panel_of(conversation);
        let mut frame = self.frame;
        frame.panel_open = panel.open;
        frame.view = if panel.full { View::Full } else { View::Side };
        frame.swapped = panel.swapped;
        if conversation.paired().is_some() && panel.width > 0. {
            // A local divider can still be held while this window shows Studio.
            frame.panel = match &self.resizing {
                Some(Resize::Remote { owner, width, .. }) if conversation.is(owner) => *width,
                _ => panel.width,
            };
        } else {
            frame.panel = self.panel_width.unwrap_or(if panel.width > 0. { panel.width } else { 600. });
        }
        frame.aside = self.bot_aside(conversation);
        frame.moving = self.panel.moving_for(conversation, &self.current);
        (frame, panel)
    }

    /// The tab in front of the chat in front, if its panel shows one.
    pub(crate) fn front_tab(&self) -> Option<String> {
        let panel = self.panel_of(&self.current);
        panel.active.filter(|a| panel.open && a != CHAT_TAB)
    }

    /// Only an ordinary paired chat actually in its Computer's catalog owns a Media view.
    pub(crate) fn remote_owner<'a>(&self, front: &'a Front) -> Option<&'a crate::front::ChatKey> {
        front.chat().filter(|key| self.remote_listed(key))
    }

    /// The page that draws a tab. A local tab has its own; so has a paired chat's, but for its
    /// Subagenti tabs, which one page draws (remote_tab.rs `Kind::surface_name`).
    fn tab_page_name(front: &Front, tab: &str) -> Option<String> {
        if crate::remote_tab::RemoteTab::for_owner(front, tab).is_some_and(|t| matches!(t.kind, crate::remote_tab::Kind::Job(_))) { return None; }
        if front.local().is_some() { return Some(tab_surface(tab)); }
        crate::remote_tab::RemoteTab::for_owner(front, tab).and_then(|tab| tab.surface_name())
    }

    /// Of the tabs of a paired chat that one page draws, the one whose window shows it in the
    /// Panoramica: a page is in one place. The tab in front, else the one last in front, else the
    /// first; the others' windows say what they are (`pano_frame`). A page of one tab is that tab's.
    fn page_tab(&self, conversation: &Front, panel: &Panel, page: &str) -> Option<String> {
        let drawn: Vec<&str> = panel.tabs.iter().filter(|t| Self::tab_page_name(conversation, &t.id).as_deref() == Some(page)).map(|t| t.id.as_str()).collect();
        let front = panel.active.as_deref().filter(|active| panel.open && drawn.contains(active));
        front.or_else(|| self.tabs_seen.iter().map(String::as_str).find(|seen| drawn.contains(seen))).or(drawn.first().copied()).map(str::to_string)
    }

    fn ensure_panel_page(&mut self, front: &Front, tab: &cadrega_core_client::WorkspaceTab, size: (f32,f32)) {
        if crate::remote_tab::RemoteTab::for_owner(front, &tab.id).is_some_and(|t| t.kind.beside()) { return; }
        if let Some(owner) = front.local() {
            self.ensure_tab(tab, owner, size);
        } else if let Some(tab) = crate::remote_tab::RemoteTab::for_owner(front, &tab.id) {
            self.ensure_remote_tab(&tab, size);
        }
    }

    /// Puts a chat where it is at home, `dx` off its place and at `opacity`: its column, and
    /// its panel's tab in front (or, over the whole workspace, the chat as a tab).
    pub(crate) fn place_home(&mut self, view: id, conversation: &Front, dx: f32, opacity: f32, window:&mut Window,cx:&mut Context<Self>) -> (Regions, Panel) {
        let (frame, panel) = self.frame_for(conversation);
        // Only a local chat has a tabs owner in this Mac's workspace.
        let owner = conversation.local().unwrap_or_default().to_string();
        let regions = frame.regions();
        let pages = frame.chrome.map(|_| Frame { moving: None, ..frame.page_frame() }.regions());
        let place = |r: Rect| Place { opacity, ..Place::at_home(r.x + dx, r.y, r.w, r.h) };
        let chat_id = crate::bot::chat_page(conversation);
        // Native column (column.rs, CADREGA_NATIVE_TIMELINE=1): the column is the timeline and the composer's footer.
        let native = self.column_native(conversation);
        if let Some(chat) = regions.chat {
            crate::motion::frame_log(|| format!("  column {} at {:.1} w {:.1} opacity {:.2}", short(&conversation.text()), chat.x + dx, chat.w, opacity));
            if native {
                let to_card = panel.full_chat(&owner) == ChatPlace::Card;
                match regions.chat_laid.filter(|_| to_card) {
                    // To and from the full view, with a tool in front: the column keeps the width it
                    // has beside the panel (laid out again at none of the widths in between), cut to
                    // what the panel leaves of it; it goes down and fades as the full view takes the
                    // workspace, the card coming up meanwhile, and comes up as it gives it back.
                    Some(laid) => {
                        let p = crate::motion::smooth((1. - chat.w / laid.max(1.)).clamp(0., 1.));
                        let x = if panel.swapped { chat.x + chat.w - laid } else { chat.x };
                        let column = crate::column::ColumnPlace {
                            at: (x + dx, chat.y + p * chat.h * DROP),
                            home: (x + dx, chat.y),
                            size: (laid, chat.h),
                            opacity: opacity * (1. - p),
                            within: Some(Rect { x: chat.x + dx, ..chat }),
                            // Going, the composer is the card's from the start; coming back, the column's.
                            footer: !panel.full,
                            ..crate::column::ColumnPlace::home(chat, dx, opacity)
                        };
                        self.place_column(view, conversation, column);
                    }
                    None => {
                        // A new chat's page (its composer, nothing above it) with the panel opening or
                        // closing beside it: laid out once at the width it lands at, kept centred in
                        // what the moving edge leaves the chat and cut to it. Told every width between,
                        // the page laid out each a frame late and the composer jumped and flickered; a
                        // chat's timeline is drawn here, and follows the edge frame by frame.
                        let landing = (conversation.is_draft() && !self.native_footer(conversation))
                            .then_some(frame.moving)
                            .flatten()
                            .filter(|m| !m.full)
                            .and_then(|_| Frame { moving: None, ..frame }.regions().chat);
                        let mut place = match landing {
                            Some(to) => crate::column::ColumnPlace {
                                within: Some(Rect { x: chat.x + dx, ..chat }),
                                ..crate::column::ColumnPlace::home(Rect { x: chat.x + (chat.w - to.w) / 2., w: to.w, ..chat }, dx, opacity)
                            },
                            None => crate::column::ColumnPlace::home(chat, dx, opacity),
                        };
                        if let Some(clip) = self.waiting_bot_clip(conversation, &regions, dx) { place.within = Some(clip); }
                        // Normal-Full and Split: what scrolls up goes on under the header, through
                        // its fade (poses.rs); a Bot's chat keeps its own way (bot.rs).
                        if crate::poses::Pose::of(&panel).veiled() && !self.is_bot(conversation) {
                            place.underlap = crate::poses::underlap(frame.phase().p);
                        }
                        self.place_column(view, conversation, place);
                    }
                }
            } else {
                // A Bot's chat goes on under its header, as the web build's floats over the
                // transcript (panel.css `.bot-pill-header`): no band over it, what scrolls up
                // passes under the pill, which shows through a hole of its shape. Input there is
                // still the header's (the workspace's input begins under it).
                let under = if self.is_bot(conversation) { chat.y.min(crate::layout::HEADER) } else { 0. };
                let chat = Rect { y: chat.y - under, h: chat.h + under, ..chat };
                let hole = (under > 0.).then(|| self.bot_pill_hole(conversation, dx)).flatten();
                // On the way to the full view the page keeps its width, its far side shown.
                let part = regions.chat_laid.map(|laid| (laid, [if panel.swapped { 0. } else { laid - chat.w }, 0., chat.w, chat.h]));
                let size = part.map_or((chat.w, chat.h), |(laid, _)| (laid, chat.h));
                // The panel opening or closing beside it: the page is laid out once at the width
                // it lands at and kept centred in what the moving edge leaves the chat, cut to
                // it. Resized at every width between, Chromium drew each a frame late, the old
                // picture stretched or shifted in the new box (the composer of a new chat jumped
                // and flickered).
                let landing = self.bot_landing(conversation, chat.w).map(|w| Rect { w, ..chat })
                    .or_else(|| frame.moving.filter(|m| !m.full && part.is_none()).and_then(|_| Frame { moving: None, ..frame }.regions().chat))
                    .filter(|to| (to.w - chat.w).abs() > 1.);
                let (size, at, window) = match landing {
                    Some(to) => {
                        let left = chat.x + dx + (chat.w - to.w) / 2.;
                        let shown_from = (chat.x + dx - left).max(0.);
                        let shown = to.w.min(chat.w);
                        ((to.w, chat.h), (left + shown_from, chat.y), Some([shown_from, 0., shown, chat.h]))
                    }
                    None => (size, (chat.x + dx, chat.y), part.map(|p| p.1)),
                };
                // Its content under the column's top fade, as the native timeline's (veil.rs).
                let fade = self.top_fade_of(conversation, &regions, &panel, dx);
                self.surfaces.set_fade(&chat_id, fade);
                let visible = Place { size, at, window, hole, ..place(chat) };
                let page = pages.and_then(|r| r.chat).map_or(visible, |r| visible.reveal(r.w, 0.5));
                self.surfaces.place(view, &self.helper, &chat_id, page);
            }
        }
        if let (Some(body), Some(active)) = (regions.body.filter(|_| panel.open), panel.active.clone()) {
            let selected = panel.tabs.iter().find(|tab| tab.id == active);
            // The first return to Orchestra must not enlarge the split view's
            // last backing store. Only pre-size the parked list of this chat.
            if *conversation == self.current && !self.pano_showing() && frame.moving.is_none() && frame.chrome.is_none()
                && self.switch.is_none() && selected.is_none_or(|t| t.kind != cadrega_core_client::TabKind::Agents)
                && let Some(list) = panel.tabs.iter().find(|t| t.kind == cadrega_core_client::TabKind::Agents && t.agents.is_none())
                && let Some(page) = Self::tab_page_name(conversation, &list.id)
            {
                self.surfaces.prepare_agents(&self.helper, &page, (body.w, body.h), false, Instant::now());
            }
            let beside = selected.and_then(|tab| crate::remote_tab::RemoteTab::for_owner(conversation, &tab.id))
                .filter(|tab| tab.kind.beside());
            // A local chat tab must have its side_chat. A Job has its destination on its
            // binding, which can point to a chat with the very same id on another Computer.
            let tab = selected.filter(|tab| tab.kind != cadrega_core_client::TabKind::Chat
                || matches!(panel.full_chat(&owner), ChatPlace::Side { .. }));
            if active == CHAT_TAB && regions.chat_laid.is_some() {
                // The chat is still its column's until the full view is reached.
            } else if active == CHAT_TAB && native {
                self.place_column(view, conversation, crate::column::ColumnPlace::home(regions.workspace, dx, opacity));
            } else if active == CHAT_TAB {
                self.surfaces.set_fade(&chat_id, self.top_fade_of(conversation, &regions, &panel, dx));
                let visible = place(regions.workspace);
                self.surfaces.place(view, &self.helper, &chat_id, pages.map_or(visible, |r| visible.reveal(r.workspace.w, 0.5)));
            } else if let Some(beside) = beside {
                if *conversation == self.current && self.switch.is_none() && self.pending_chat().is_none() && !self.pano_showing()
                    && let Some(binding) = self.side_binding(conversation).filter(|b| b.relation == beside.kind) {
                    if binding.target.computer().is_here() {
                        self.place_local_job(&binding, body, dx, opacity);
                    } else {
                        self.side.top_fade = crate::poses::TopFade::below_strip(Rect { x: body.x + dx, ..body }).map(|fade| (fade, opacity));
                        self.place_column(view,&Front::Chat(binding.target),crate::column::ColumnPlace::home(body,dx,opacity));
                    }
                }
            } else if let Some(chat) = tab.and_then(|t| self.side_chat_of(t)) {
                // A side chat, natively: its header, timeline and composer (side.rs).
                self.place_side(&owner, chat, body, dx, opacity);
            } else if let Some(tab) = tab
                // A tab with no page here (a paired chat's tab this Mac does not know) places
                // nothing; the Bot's pill and the card below are still placed.
                && let Some(id) = Self::tab_page_name(conversation, &tab.id)
            {
                // A browser tab sits under its native row: its page, or a new tab's home.
                let body = if matches!(tab.kind, cadrega_core_client::TabKind::Browser) { Rect { y: body.y + NAV, h: body.h - NAV, ..body } } else { body };
                // On the edge's way the page keeps its final width, the part by the far side shown.
                let laid = regions.laid.or_else(|| pages.and_then(|r| r.body).map(|b| b.w)).unwrap_or(body.w);
                let anchor = if panel.swapped && !panel.full { 0. } else { 1. };
                let page = place(body).reveal(laid, anchor);
                if conversation.paired().is_none() || (opacity > 0. && conversation == &self.current) {
                    self.ensure_panel_page(conversation, tab, page.size);
                }
                if tab.kind == cadrega_core_client::TabKind::Agents && *conversation == self.current
                    && !self.surfaces.prepare_agents(&self.helper, &id, page.size, true, Instant::now())
                {
                    window.request_animation_frame();
                } else {
                    self.surfaces.place(view, &self.helper, &id, page);
                }
                crate::motion::frame_log(|| format!("  page {} at {:.1} {:.1} w {:.1} opacity {:.2}", short(&conversation.text()), body.x + dx, body.y, body.w, opacity));
                if *conversation == self.current && self.tabs_seen.first() != Some(&tab.id) {
                    self.tabs_seen.retain(|t| *t != tab.id);
                    self.tabs_seen.insert(0, tab.id.clone());
                    // The latest are what is read of it (six ahead, the Subagenti tab last in front):
                    // a paired chat's tabs, never told gone by this Mac's workspace, do not pile up.
                    self.tabs_seen.truncate(256);
                }
            }
        }
        self.place_bot(view, conversation, &regions, dx, opacity);
        // On the way to the full view the card comes up from below as the column goes down.
        let rising = regions.chat.zip(regions.chat_laid).filter(|_| panel.full).map_or(0., |(chat, laid)| 1. - crate::motion::smooth((1. - chat.w / laid.max(1.)).clamp(0., 1.)));
        self.place_floating(view, conversation, &regions, &panel, dx, opacity, rising,window,cx);
        (regions, panel)
    }

    /// Whether a browser tab is the other Computer's: every browser tab of a window on another
    /// Computer, with a page or without (`away_wants`). Nothing of this Mac's browser shows it,
    /// goes to it or closes it, and no command of the browser's panel is given for it
    /// (panel/browser.rs `Command::away`).
    pub(crate) fn tab_away(&self, tab: &cadrega_core_client::WorkspaceTab) -> bool {
        crate::core::window().is_some() && matches!(tab.kind, cadrega_core_client::TabKind::Browser)
    }

    /// Whether the window says, in the tab's place, that its page is the other Computer's
    /// (`TabSurface::Away`): a tab of such a window that has a page there, or remembers one.
    pub(crate) fn tab_page_away(&self, tab: &cadrega_core_client::WorkspaceTab) -> bool {
        self.tab_away(tab) && browser_page(tab).is_some()
    }

    /// The browser host's page a browser tab shows, and the address it opens at if the host
    /// does not have it: the tab's own page, or one its native row is opening for a new tab
    /// (under the tab's own id, which the core then gives it, `syncBrowser`). None for a page
    /// that lives in another Computer's browser (`tab_away`): this Mac's host has none for it.
    pub(crate) fn tab_page(&self, tab: &cadrega_core_client::WorkspaceTab) -> Option<(String, Option<String>)> {
        page_of(tab, self.panel.browser.opening(&tab.id), crate::core::window().is_some())
    }

    /// A tab's surface open, showing what the tab is now: a new browser tab's home gives way
    /// to the page opened in it (from its home, by an agent, by its row), and a page to the
    /// one that took its place, as the web build's view of the tab follows its page. How, is
    /// chosen in one place (`ensure_tab_of`): in a window of this Mac's, the main line's own
    /// function (`TabWindow`).
    fn ensure_tab(&mut self, tab: &cadrega_core_client::WorkspaceTab, conversation: &str, size: (f32, f32)) {
        let doc = self.model.as_ref().and_then(|m| m.workspace.as_ref());
        // The chat in front by its local id: a window on another Computer shows its own chats only;
        // a Computer's chat in this Mac's single window has no panel, so no tab (model.rs `panel_for`).
        let front = self.current.local().unwrap_or_default();
        ensure_tab_of(&mut self.surfaces, &self.helper, &mut self.panel.browser, doc, front, self.column.on, crate::core::window().is_some(), tab, conversation, size);
    }

    /// Prewarm the current panel and the front tabs along the swipe. Return the latter so
    /// the residency pass, after placement, can never close one during a crossing.
    fn keep_tabs(&mut self) -> Vec<String> {
        let mut ahead = Vec::new();
        let ready = self.rested_at.is_some_and(|t| t.elapsed() > Duration::from_secs(1));
        let Some(doc) = self.model.as_ref().and_then(|m| m.workspace.as_ref()) else { return ahead };
        let named: std::collections::HashSet<String> = doc.tabs.iter().filter_map(browser_page).collect();
        self.panel.browser.closed(&named);
        // The original bound applies to every tool kind, at the same point in the frame.
        // Capture the two rested chats before promoting the current one, as on the base.
        let mut wanted: Vec<String> = self.tabs_seen.iter().filter(|id| doc.tabs.iter().any(|t| t.id == **id)).take(6).cloned().collect();
        for chat in self.rested.iter().filter_map(ChatKey::here_id) {
            wanted.extend(panel(doc, chat).tabs.iter().take(8).map(|tab| tab.id.clone()));
        }
        if let Some(next) = &self.panel.prepared { wanted.push(next.id.clone()); }
        // On the very first spring frame an opening edge can still be zero
        // wide. The claimed page has not been placed or added to tabs_seen yet.
        if self.panel.moving_for(&self.current, &self.current).is_some()
            && let Some(owner) = self.current.local()
            && let Some(layout) = doc.layouts.as_ref().and_then(|l| l.get(owner)).filter(|l| l.open)
            && let Some(id) = layout.active.as_ref()
            && doc.tabs.iter().any(|t| t.id == *id && crate::workspace::is_virgin(t))
        {
            wanted.push(id.clone());
        }
        // A paired Computer's chat has no tabs here: nothing of it rests among them.
        if let (true, Some(owner)) = (ready, self.current.local().map(str::to_string)) {
            if let Some(key) = self.current.chat().cloned().filter(|k| self.rested.first() != Some(k)) {
                self.rested.retain(|c| *c != key);
                self.rested.insert(0, key);
                self.rested.truncate(2);
            }
            let Some(doc) = self.model.as_ref().and_then(|m| m.workspace.as_ref()) else { return ahead };
            let panel = panel(doc, &owner);
            // During chrome flight, open tabs at the widest endpoint width so no intermediate size is sent.
            let body = self.frame_for(&self.current.clone()).0.page_frame().regions().body;
            for tab in panel.tabs.iter().take(8) {
                wanted.push(tab.id.clone());
                if let Some(body) = body {
                    // Browser chrome belongs to GPUI. Give Chromium its final size on the first frame.
                    let h = if tab.kind == cadrega_core_client::TabKind::Browser { body.h - NAV } else { body.h };
                    self.ensure_tab(&tab.clone(), &owner, (body.w, h));
                }
            }
        }
        // The chats a swipe brings in next, their tab in front opened before they come: three
        // the way the walk goes, one the other. Opened as its chat crosses, a tab's page (a
        // renderer starting, or a browser page resuming) is what weighed on the fourth and
        // fifth swipe in a row (the person, 2026-11-07), past what the chats kept had open.
        let awake = self.awake_ahead();
        for key in self.swipe_ahead() {
            let chat = Front::Chat(key.clone());
            let (frame, panel) = self.frame_for(&chat);
            let Some(active) = panel.active.clone().filter(|a| panel.open && a != CHAT_TAB) else { continue };
            let Some(tab) = panel.tabs.iter().find(|t| t.id == active).cloned() else { continue };
            let regions = frame.page_frame().regions();
            let Some(body) = regions.body else { continue };
            let h = if matches!(tab.kind, cadrega_core_client::TabKind::Browser) { body.h - NAV } else { body.h };
            let Some(owner) = chat.local().map(str::to_string) else { continue };
            self.ensure_tab(&tab, &owner, (regions.laid.unwrap_or(body.w), h));
            // Awake for it when it is near (`awake_ahead`): a page out of sight rests after
            // `REST_AFTER`, and one farther along the walk wakes in the calm between swipes.
            if let Some((_, until)) = awake.iter().find(|(chat, _)| *chat == key) {
                self.surfaces.read_ahead(&tab_surface(&active), *until);
            }
            ahead.push(active);
        }
        wanted.extend(ahead.iter().cloned());
        if let Some(doc) = self.model.as_ref().and_then(|m| m.workspace.as_ref()) {
            for chat in self.surfaces.ids().filter_map(|id| id.strip_prefix("chat:")) {
                if let Some(active) = panel(doc, chat).active.filter(|tab| tab != CHAT_TAB) {
                    wanted.push(active);
                }
            }
        }
        let outside: Vec<_> = self.surfaces.ids().filter(|id| id.strip_prefix("tab:")
            .is_some_and(|tab| !wanted.iter().any(|id| id == tab))).cloned().collect();
        for id in outside { self.surfaces.close(&self.helper, &id); }
        ahead
    }

    /// The chats a swipe may bring in next, the likeliest first: the one a switch waits for,
    /// then `ahead` the way the walk last went from it, then `behind` the other way. A paired
    /// Computer warms the chats whose timelines this window draws, including a Bot in full view.
    pub(crate) fn walk_ahead(&self, ahead: isize, behind: isize) -> Vec<ChatKey> {
        let from = self.pending.as_ref().map_or(&self.current, |p| &p.to);
        let mut out: Vec<&ChatKey> = self.pending.as_ref().and_then(|p| p.to.chat()).into_iter().collect();
        if let Some(at) = from.chat().and_then(|from| self.order.iter().position(|c| c == from)) {
            let step = |k: isize| usize::try_from(at as isize + k).ok().and_then(|i| self.order.get(i));
            let d = if self.walk_dir < 0. { -1 } else { 1 };
            out.extend((1..=ahead).map(|k| k * d).chain((1..=behind).map(|k| -k * d)).filter_map(step));
        }
        let mut seen = std::collections::HashSet::new();
        out.into_iter().filter(|key| !self.current.is(key) && seen.insert(*key)).filter(|key| {
            let front = Front::Chat((*key).clone());
            if front.paired().is_some() { self.native_transcript(&front) } else { !self.is_bot(&front) }
        }).cloned().collect()
    }

    /// A quick return from a chat reuses the already opened gallery document.
    /// No preloading on startup, and no widget grant for a parked document.
    pub(crate) fn parking_artifacts(&self) -> bool {
        self.surfaces.artifacts_open() && self.column_native(&Front::new_chat())
    }

    fn close_unused_pages(&mut self, now: Instant) -> Option<Instant> {
        let policy = crate::surface_policy::policy();
        let gallery_due = if self.surfaces.artifacts_open() {
            self.surfaces.close_unused(&self.helper, "chat:new", !self.column_native(&Front::new_chat()), now, policy.rest_after, None)
        } else { None };
        let diff_due = self.surfaces.close_unused(&self.helper, crate::timeline::islands::DIFF_SURFACE, self.diff_in_use, now, policy.diff_away, None);
        let settings_input = if self.settings.is_none() && self.surfaces.has(SETTINGS) { self.helper.settings_input() } else { None };
        let settings_due = self.surfaces.close_unused(&self.helper, SETTINGS, self.settings.is_some(), now, policy.settings_away, settings_input);
        // The overlay's page, opened for a layer only it draws: let go once none shows, after
        // the time Settings is kept (a second Usage panel, a second popover draws at once).
        let overlay_due = self.surfaces.close_unused(&self.helper, OVERLAY, self.web_overlay().is_some(), now, policy.settings_away, None);
        [diff_due, settings_due, overlay_due, gallery_due].into_iter().flatten().min()
    }

    /// A frame is fully placed. All five lifetimes share this one absolute wake.
    fn finish_surface_lifetimes(&mut self, pin_due: Option<Instant>, tabs_ahead: Option<Vec<String>>,
        closable_tabs: &'static [cadrega_core_client::TabKind], cx: &mut Context<Self>) {
        let now_sight = cx.background_executor().now();
        // The overview keeps resting windows on their stills to spare the window server.
        // Placement has already removed the overview or swipe on its landing frame.
        self.surfaces.calm = self.moveset_rests()
            && !self.windows_moving(now_sight) && self.pano.is_none();
        self.last_tabs_ahead = tabs_ahead;
        self.apply_surface_lifetimes(pin_due, true, now_sight, closable_tabs, cx);
    }

    fn apply_surface_lifetimes(&mut self, pin_due: Option<Instant>, placed_frame: bool, now: Instant,
        closable_tabs: &'static [cadrega_core_client::TabKind], cx: &mut Context<Self>) {
        #[cfg(feature = "frame-probe")]
        let clock = crate::sidebar::timing::surfaces::start();
        let after = if crate::shield::enabled() {
            crate::switches::rest_ms().and_then(|v| v.parse::<u64>().ok())
                .map_or(crate::surface_policy::policy().rest_after, |ms| if ms == 0 { Duration::MAX } else { Duration::from_millis(ms) })
        } else { crate::surface_policy::policy().rest_after };
        let prepared_due = self.expire_new_tab(now);
        let unused_due = self.close_unused_pages(now);
        let ahead = self.last_tabs_ahead.take();
        let tab_due = self.retire_tab_pages(ahead.as_deref(), now, closable_tabs);
        self.last_tabs_ahead = ahead;
        let due = if placed_frame { self.surfaces.sight(&self.helper, now, after) }
            else { self.surfaces.sight_between_frames(&self.helper, now, after) };
        for (id, generation) in std::mem::take(&mut self.surfaces.expired_closes) {
            self.tab_close_answer(&id, generation, false, cx);
        }
        self.arm_surface_timer([due, pin_due, unused_due, tab_due, prepared_due].into_iter().flatten().min(), closable_tabs, cx);
        #[cfg(feature = "frame-probe")]
        crate::sidebar::timing::surfaces::upkeep(clock);
    }

    fn expire_covered_surfaces(&mut self, cx: &mut Context<Self>) {
        let now = cx.background_executor().now();
        let Some(timer) = self.surface_timer.as_ref().filter(|t| t.due <= now) else { return };
        let closable_tabs = timer.closable_tabs;
        self.surface_timer.take();
        let pin_due = self.expire_unplaced_pins(now);
        self.apply_surface_lifetimes(pin_due, false, now, closable_tabs, cx);
    }

    pub(crate) fn rearm_close_guard(&mut self, cx: &mut Context<Self>) {
        self.update_close_deadline(None, cx);
    }

    fn update_close_deadline(&mut self, extra: Option<Instant>, cx: &mut Context<Self>) {
        let (policy_due, kinds) = self.surface_timer.as_ref().map(|t| (t.policy_due, t.closable_tabs))
            .unwrap_or((None, &crate::surface_policy::policy().closable_tab_kinds));
        self.arm_surface_timer(policy_due.into_iter().chain(extra).min(), kinds, cx);
    }

    fn arm_surface_timer(&mut self, policy_due: Option<Instant>, closable_tabs: &'static [cadrega_core_client::TabKind], cx: &mut Context<Self>) {
        let due = policy_due.into_iter().chain(self.surfaces.next_close_guard()).min();
        if self.surface_timer.as_ref().map(|t| t.due) == due {
            if let Some(timer) = &mut self.surface_timer { timer.policy_due = policy_due; }
            return;
        }
        self.surface_timer = due.map(|at| {
            // Dropping the previous task cancels a superseded deadline. Start the timer now,
            // including on the test executor's virtual clock, instead of when the task is polled.
            let timer = cx.background_executor().timer(at.saturating_duration_since(cx.background_executor().now()));
            let task = cx.spawn(async move |this, cx| {
                timer.await;
                let _ = this.update(cx, |shell, cx| {
                    if shell.surface_timer.as_ref().is_some_and(|timer| timer.due == at) {
                        if shell.in_sight() { cx.notify(); }
                        else { shell.expire_covered_surfaces(cx); }
                    }
                });
            });
            SurfaceTimer { due: at, policy_due, closable_tabs, _task: task }
        });
    }

    /// The tabs read ahead of a swipe: three chats the way it goes, one behind.
    fn swipe_ahead(&self) -> Vec<ChatKey> {
        self.walk_ahead(3, 1)
    }

    /// The chats read ahead whose pages stay awake out of sight, drawing, so a swipe brings
    /// them in live: the walk's whole reach (`swipe_ahead`) while the person walks and until
    /// `REST_AFTER` after the last move; then the nearest each way, which a first swipe
    /// brings in. The others stay open with their picture, ready to show at once, and wake in
    /// the calm between two swipes (`Surfaces::keep_awake`): a page that wakes only shows
    /// itself again, where one that opened would start a renderer. Measured 2026-11-08 on the
    /// bench's fixture: four canvases read ahead drew every frame for nobody.
    fn awake_ahead(&self) -> Vec<(ChatKey, Option<Instant>)> {
        let until = self.rested_at.map(|t| t + crate::surface_policy::policy().rest_after);
        let nearest = self.walk_ahead(1, 1);
        if until.is_some_and(|due| due <= Instant::now()) {
            return nearest.into_iter().map(|chat| (chat, None)).collect();
        }
        self.swipe_ahead().into_iter().map(|chat| {
            let due = until.filter(|_| !nearest.contains(&chat));
            (chat, due)
        }).collect()
    }

    /// Brings a tab of the chat in front to the front: at once here, then in the core.
    pub fn select_tab(&mut self, tab: &str, cx: &mut Context<Self>) {
        self.cancel_field();
        self.apply_panel_op(&self.current.clone(),crate::remote_tab::Change::SelectId(tab.into()),cx);
    }

    fn set_width(&mut self, width: f32, cx: &mut Context<Self>) {
        self.workspace_op(crate::workspace::WorkspaceOp::WidthSet { width }, cx);
        cx.notify();
    }
}

/// A press on a resize handle (the sidebar's edge, the panel's divider) is the handle's alone,
/// as a resizer over a page is in a browser: no element under it hears it (the handle
/// occludes them), and nothing after it does: not the window's own focus (its root tracks
/// one, which a press would take from the timeline, the page or the field that has the
/// keyboard), not the timeline's selection, not a page's.
pub(crate) fn press_handle(window: &mut Window, cx: &mut App) {
    window.prevent_default();
    cx.stop_propagation();
}

/// Whether a move of the pointer says that what the left button held (a tab, a folder, a
/// card, an edge) was let go without the window hearing it: over a window of its own, or
/// while what listened for the release was not drawn. The pointer is in the window with no
/// button down; a move that only says it has gone (`Window::POINTER_AWAY`) says nothing of
/// the button. Never under a check's script (`script::SHIELD`), whose plain moves between a
/// `down` and an `up` are a drag's.
pub(crate) fn let_go_unheard(e: &MouseMoveEvent) -> bool {
    e.pressed_button.is_none() && e.position != Window::POINTER_AWAY && !crate::script::SHIELD.load(std::sync::atomic::Ordering::Relaxed)
}

impl Shell {
    /// A held handle let go: the width it reached is kept (the core's for the sidebar's).
    pub(crate) fn finish_resize(&mut self, cx: &mut Context<Self>) {
        match self.resizing.take() {
            Some(Resize::Panel { .. }) => {
                if let Some(width) = self.panel_width.take() {
                    self.set_width(width, cx);
                }
            }
            Some(Resize::Remote { owner, width, .. }) => {
                if self.remote_listed(&owner) {
                    let mut layout = self.sidebar.computers.panel(&owner).unwrap_or_default();
                    layout.width = width;
                    self.present(crate::computers_view::Present::Panel(owner, layout), cx);
                }
            }
            Some(Resize::Sidebar { .. }) => {
                if let Some(width) = self.sidebar_width.take() {
                    crate::sidebar::arrange(self, cadrega_sidebar::SidebarOp::SetWidth { width: width as f64 }, cx);
                }
            }
            None => return,
        }
        cx.notify();
    }

    /// What takes the window from a held handle ends the hold: the Panoramica, Settings or the
    /// overlay over it, another app in front.
    fn resize_interrupted(&mut self, window: &Window, cx: &mut Context<Self>) {
        // A check's window need not be in front (`script::SHIELD`): its script holds the handle.
        let away = !window.is_window_active() && !crate::script::SHIELD.load(std::sync::atomic::Ordering::Relaxed);
        let retired = matches!(&self.resizing, Some(Resize::Remote { owner, .. }) if !self.remote_listed(owner));
        if self.resizing.is_some() && self.bench.is_none() && (retired || self.pano.is_some() || self.modal() || away) {
            self.finish_resize(cx);
        }
    }

    /// The same for a Bot's panel edge and the floating card held: under the Panoramica their
    /// chrome is not drawn (`windows`), and under a window-wide layer (Settings' sheet, the Wallet
    /// over the window, the overlay) every press and release is the layer's (`modal`): their
    /// release would never be heard, and the window would draw every frame for a hold long over.
    fn holds_interrupted(&mut self) {
        if self.modal() || self.pano_is_open() {
            self.bot_let_be();
            self.floating_let_be();
        }
    }

    /// While a handle is held, the pointer is the handle's wherever it goes, as a Bot's edge
    /// has it (bot.rs): its moves and its release are taken before anything under them hears
    /// them (the timeline, which would otherwise keep them from the window, a page, the
    /// chrome), and the cursor stays the handle's.
    ///
    /// It ends as it was let go, whatever said so: the release, a move with the button no
    /// longer down (a release the window never heard, let go over a window of its own), the
    /// swap button pressed (`set_swapped`), and what takes the window from it
    /// (`resize_interrupted`).
    fn resize_tracking(&self, cx: &mut Context<Self>) -> gpui::AnyElement {
        let moved = cx.entity().downgrade();
        let released = moved.clone();
        canvas(
            |_, _, _| (),
            move |_, _, window: &mut Window, _: &mut App| {
                window.set_window_cursor_style(CursorStyle::ResizeLeftRight);
                window.on_mouse_event(move |e: &MouseMoveEvent, phase, _, cx| {
                    if phase != gpui::DispatchPhase::Capture || crate::script::from_person() {
                        return;
                    }
                    cx.stop_propagation();
                    let _ = moved.update(cx, |this, cx| {
                        if e.pressed_button != Some(MouseButton::Left) && this.bench.is_none() {
                            return this.finish_resize(cx);
                        }
                        let x = f32::from(e.position.x);
                        match this.resizing {
                            Some(Resize::Sidebar { x0, w0 }) => this.sidebar_width = Some((w0 + (x - x0)).clamp(crate::layout::SIDEBAR_MIN, crate::layout::SIDEBAR_MAX)),
                            // Within what the layout can show: past it the divider would stand
                            // still while the width went on, and come back only as far.
                            Some(Resize::Panel { x0, w0, swapped }) => {
                                let (min, max) = this.frame_for(&this.current.clone()).0.panel_range();
                                this.panel_width = Some((if swapped { w0 + (x - x0) } else { w0 - (x - x0) }).clamp(min, max));
                            }
                            Some(Resize::Remote { w0, x0, .. }) => {
                                let (min, max) = this.frame.panel_range();
                                if let Some(Resize::Remote { width, .. }) = &mut this.resizing {
                                    *width = (w0 - (x - x0)).clamp(min, max);
                                }
                            }
                            None => return,
                        }
                        cx.notify();
                    });
                });
                window.on_mouse_event(move |e: &MouseUpEvent, phase, _, cx| {
                    if phase != gpui::DispatchPhase::Capture || e.button != MouseButton::Left || crate::script::from_person() {
                        return;
                    }
                    cx.stop_propagation();
                    let _ = released.update(cx, |this, cx| this.finish_resize(cx));
                });
            },
        )
        .absolute()
        .size_full()
        .into_any_element()
    }

    /// The pages' input where a page lies over the native timeline (`Column::over_timeline`, the
    /// strip's summary): there the page under the pointer takes it, not the timeline under it.
    fn pages_over(&mut self, cx: &mut Context<Self>) -> Vec<gpui::AnyElement> {
        const NAMES: [&str; 6] = ["over-0", "over-1", "over-2", "over-3", "over-4", "over-5"];
        let mut rects = std::mem::take(&mut self.column.over_timeline);
        if let Some(r) = self.panel.summary.page_rect() {
            rects.push(r);
        }
        if self.modal() {
            return Vec::new();
        }
        rects.into_iter().zip(NAMES).map(|(r, name)| self.surface_input(name, (r.x, r.y, r.w, r.h), cx).occlude().into_any_element()).collect()
    }

    /// A place in the window whose input goes to the surface shown over it: pointer, two
    /// fingers, keys, and text through the input handler while a surface has the keyboard.
    pub(crate) fn surface_input(&self, name: &'static str, bounds: (f32, f32, f32, f32), cx: &mut Context<Self>) -> gpui::Stateful<gpui::Div> {
        self.drawn_surface_input(name, bounds, false, cx)
    }

    fn drawn_surface_input(&self, name: &'static str, (x, y, w, h): (f32, f32, f32, f32), workspace: bool, cx: &mut Context<Self>) -> gpui::Stateful<gpui::Div> {
        let entity = cx.entity();
        let focus = self.surface_focus.clone();
        let focused = self.surfaces.focused.is_some();
        let cursor = cursor_style(self.pointer_surface.as_ref().map(|(id, _)| id.as_str()).or(self.hovered.as_deref()).and_then(|id| self.surfaces.cursor(id)));
        div()
            .id(name)
            .absolute()
            .left(px(x))
            .top(px(y))
            .w(px(w))
            .h(px(h))
            .cursor(cursor)
            .track_focus(&self.surface_focus)
            .on_any_mouse_down(
                cx.listener(move |this, e: &MouseDownEvent, window, cx| {
                    if name == "modal" && e.button == MouseButton::Left && this.dismiss_unplaced_overlay(cx) {
                        window.prevent_default();
                        cx.stop_propagation();
                        return;
                    }
                    // A press that moves the window (a drag area over the page, nothing pressable
                    // over it) is the window's: the page would hold the pointer for a release the
                    // window server keeps.
                    if crate::script::from_person() || window.drags_window_at_mouse() {
                        return;
                    }
                    // The root capture handler already handed this press to the editor.
                    if this.composer_press_target(e.position.x.into(), e.position.y.into(), cx).is_some() {
                        return;
                    }
                    let id = this.surface_at(f32::from(e.position.x), f32::from(e.position.y));
                    let browser = id.as_deref().is_some_and(crate::remote_tab::is_browser);
                    if e.button != MouseButton::Left && (!browser || !matches!(e.button,MouseButton::Right|MouseButton::Middle)) {return;}
                    if !this.remote_press_matches(workspace, e.position, id.as_deref()) { return; }
                    if browser {
                        if this.pointer_surface.is_some() {return;}
                        this.computers.browser.mouse_button = e.button;
                        this.computers.browser.modifiers = e.modifiers;
                    }
                    this.pointer_surface = id.as_ref().and_then(|id| this.surfaces.generation(id).map(|g| (id.clone(), g)));
                    this.press_surface(id.as_deref(), Some(e), window, cx);
                }),
            )
            .map(|mut area| {
                area.interactivity().on_any_mouse_up(cx.listener(|this,e:&MouseUpEvent,_,_| {
                    if crate::script::from_person() {return;}
                    if this.pointer_surface.as_ref().is_some_and(|(p,_)| crate::remote_tab::is_browser(p)) {
                        if this.computers.browser.mouse_button != e.button {return;}
                        this.computers.browser.modifiers = e.modifiers;
                    } else if e.button != MouseButton::Left {return;}
                    this.end_page_press(Some((e.position,e.click_count)));
                }));
                area
            })
            .on_mouse_move(cx.listener(|this, e: &MouseMoveEvent, _, cx| {
                if this.resizing.is_none() && !crate::script::from_person() {
                    let hovered = this.surface_at(f32::from(e.position.x), f32::from(e.position.y));
                    // Off the diff card's preview: its page sees the pointer go (its pointerleave).
                    let preview = Some(crate::timeline::islands::DIFF_SURFACE.to_string());
                    if this.hovered == preview && hovered != preview && this.pointer_surface.is_none() {
                        this.pointer_to(preview.as_deref(), "mouseMove", e.position, 0, false);
                    }
                    if hovered != this.hovered {
                        this.hovered = hovered;
                        cx.notify();
                    }
                    this.computers.browser.modifiers = e.modifiers;
                    let browser = this.pointer_surface.as_ref().is_some_and(|(p,_)| crate::remote_tab::is_browser(p));
                    let held = if browser {e.pressed_button == Some(this.computers.browser.mouse_button)} else {e.pressed_button == Some(MouseButton::Left)};
                    this.pointer("mouseMove", e.position, 0, held);
                }
            }))
            // The pointer gone from the pages (onto the chrome, a menu over them, the native
            // list, out of the window): the page it was over sees it go (its `pointerleave`,
            // `:hover` ended), unless a press holds it there.
            .on_hover(cx.listener(|this, hovered: &bool, _, cx| {
                if *hovered || this.pointer_surface.is_some() || crate::script::from_person() {
                    return;
                }
                if let Some(id) = this.hovered.take() {
                    this.pointer_to(Some(&id), "mouseMove", Window::POINTER_AWAY, 0, false);
                    cx.notify();
                }
            }))
            .on_scroll_wheel(cx.listener(|this, e: &ScrollWheelEvent, _, cx| this.wheel(e, cx)))
            .on_key_down(cx.listener(|this, e: &KeyDownEvent, window, cx| this.surface_key(e, window, cx)))
            .child(
                canvas(
                    |_, _, _| (),
                    move |bounds, _, window: &mut Window, cx: &mut App| {
                        if focused {
                            window.handle_input(&focus, ElementInputHandler::new(bounds, entity.clone()), cx);
                        }
                    },
                )
                .size_full(),
            )
    }
}

/// Whether an `overlay.close` names the layer that shows: a close of one replaced since, or one
/// naming none, leaves the new one.
pub(crate) fn overlay_closes(shown: Option<&serde_json::Value>, layer: Option<u64>) -> bool {
    layer.is_some() && shown.and_then(|o| o["layer"].as_u64()) == layer
}

#[cfg(test)]
mod short_tests {
    use super::short;

    #[test]
    fn an_ascii_id_keeps_its_first_eight_bytes() {
        assert_eq!(short("0123456789abcdef"), "01234567");
        assert_eq!(short("abc"), "abc");
        assert_eq!(short(""), "");
    }

    #[test]
    fn a_character_across_the_eighth_byte_is_left_out_whole() {
        // «é» is two bytes (7..9), the emoji four (6..10): neither may be cut in half.
        assert_eq!(short("abcdefgé-rest"), "abcdefg");
        assert_eq!(short("abcdef😀-rest"), "abcdef");
        // A character ending exactly on the eighth byte stays.
        assert_eq!(short("abcdeféx"), "abcdefé");
        assert_eq!(short("àèìòù"), "àèìò");
    }
}

#[cfg(test)]
mod idle_test;

#[cfg(test)]
mod swipe_tests {
    use super::*;
    use gpui::TouchPhase::{self, Ended, Moved, Started};

    fn with_shell(order: &[&str], test: impl FnOnce(&mut Shell, &mut Context<Shell>)) {
        let mut app = gpui::TestAppContext::single();
        let shell = app.new(|cx| Shell::new(Helper::none().0, cx));
        app.update(|cx| shell.update(cx, |s, cx| {
            crate::motion::reduced_for_test(false);
            s.order = order.iter().map(|id| ChatKey::here(id).unwrap()).collect();
            if let Some(first) = s.order.first() { s.current = Front::Chat(first.clone()); }
            test(s, cx);
        }));
        app.quit();
    }

    // Sample at deterministic intervals so flicks do not depend on test runner speed.
    fn swipe(s: &mut Shell, cx: &mut Context<Shell>, samples: &[(TouchPhase, f32)]) {
        let start = Instant::now();
        for (i, &(touch_phase, dx)) in samples.iter().enumerate() {
            let event = ScrollWheelEvent {
                touch_phase,
                position: point(px(450.), px(300.)),
                delta: ScrollDelta::Pixels(point(px(dx), px(0.))),
                ..Default::default()
            };
            s.wheel_at(&event, start + Duration::from_millis(i as u64 * 10), cx);
        }
    }

    fn returns_home(s: &mut Shell, offset: f32) {
        assert_eq!(s.held, 0.);
        assert_eq!(s.chat_travel(&s.current).0, offset);
        assert!(s.bounce.is_some() && !s.moveset_rests());
        let now = Instant::now();
        s.step_bounce(now + Duration::from_millis(80));
        let halfway = s.chat_travel(&s.current).0 / offset;
        assert!(halfway > 0. && halfway < 1.);
        s.step_bounce(now + Duration::from_millis(400));
        assert_eq!(s.chat_travel(&s.current), (0., 1.));
        assert!(s.bounce.is_none() && s.moveset_rests());
    }

    #[test]
    fn empty_and_single_chat_edges_never_commit_or_strand_the_page() {
        for order in [&[][..], &["a"][..]] {
            with_shell(order, |s, cx| {
                let original = s.current.clone();
                for dir in [-1., 1.] {
                    swipe(s, cx, &[(Started, 0.), (Moved, dir * 110.), (Moved, dir * 50.), (Moved, dir * 340.)]);
                    let offset = s.held;
                    assert_eq!(offset, drag_offset(-dir * 500., false));
                    assert!(offset * dir > 0. && offset.abs() < 52.);
                    assert!(!s.gesture.as_ref().unwrap().switched && s.pending.is_none());
                    swipe(s, cx, &[(Ended, 0.), (Moved, dir * 200.)]); // momentum
                    returns_home(s, offset);

                    swipe(s, cx, &[(Started, 0.), (Moved, dir * 20.), (Moved, dir * 10.), (Moved, dir * 40.), (Ended, 0.)]);
                    assert!(s.gesture.as_ref().unwrap().speed().abs() > FLICK);
                    returns_home(s, drag_offset(-dir * 70., false));

                    s.held = dir * 105.;
                    s.go(-dir, 0., cx);
                    returns_home(s, dir * 105.);
                    s.go(-dir, 0., cx);
                    assert!(s.moveset_rests());
                    assert_eq!(s.current, original);
                }
            });
        }
    }

    #[test]
    fn a_drag_can_reverse_at_the_edge_and_commit_once_towards_a_neighbor() {
        with_shell(&["a", "b"], |s, cx| {
            swipe(s, cx, &[(Started, 0.), (Moved, 150.)]);
            assert!(!s.gesture.as_ref().unwrap().switched && s.held < 52.);
            swipe(s, cx, &[(Moved, -145.)]);
            assert_eq!(s.held, 0.);
            swipe(s, cx, &[(Moved, -85.)]);
            assert_eq!(s.held, -65.);
            swipe(s, cx, &[(Moved, -50.), (Ended, 0.)]);
            assert_eq!(s.pending_chat(), Front::here("b"));
            assert!(s.swipe_neighbor(1.).is_none(), "walk from pending b");
            let now = Instant::now();
            s.start_pending(now, cx);
            assert_eq!(s.current, Front::here("b").unwrap());
            assert_eq!(s.switch.as_ref().unwrap().placement(true).0, -65.);
            assert!(!s.swipe_active());
        });
    }

    #[test]
    fn a_partial_drag_returns_but_a_flick_changes_chats() {
        with_shell(&["a", "b"], |s, cx| {
            swipe(s, cx, &[(Started, 0.), (Moved, -70.), (Ended, 0.)]);
            returns_home(s, -55.);
            swipe(s, cx, &[(Started, 0.), (Moved, -20.), (Moved, -10.), (Moved, -40.), (Ended, 0.)]);
            assert_eq!(s.pending_chat(), Front::here("b"));
            assert!(s.bounce.is_none());
        });
    }

    #[test]
    fn reduced_motion_and_navigation_leave_no_spring_or_stale_drag() {
        with_shell(&[], |s, cx| {
            let drag = [(Started, 0.), (Moved, -160.), (Ended, 0.)];
            crate::motion::reduced_for_test(true);
            swipe(s, cx, &drag);
            assert!(s.moveset_rests());
            assert_eq!(s.chat_travel(&s.current), (0., 1.));
            crate::motion::reduced_for_test(false);
            swipe(s, cx, &drag);
            assert!(s.bounce.is_some());
            swipe(s, cx, &[(Started, 0.)]);
            assert!(s.moveset_rests());
            swipe(s, cx, &drag);
            s.sidebar_event(crate::sidebar::Event::Imagine, cx);
            assert!(s.sidebar.imagine && s.moveset_rests());
            swipe(s, cx, &drag[..2]);
            s.sidebar_event(crate::sidebar::Event::Artifacts, cx);
            swipe(s, cx, &[(Moved, -40.), (Ended, 0.)]);
            assert!(s.sidebar.artifacts && s.moveset_rests());
        });
    }

    #[test]
    fn sliding_header_is_masked_at_the_sidebar_but_titlebar_tools_are_not() {
        struct Probe(gpui::Entity<Shell>, std::rc::Rc<std::cell::RefCell<Vec<Pixels>>>);
        impl Render for Probe {
            fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
                self.0.update(cx, |s, cx| {
                    s.frame.width = w.viewport_size().width.into();
                    s.frame.height = w.viewport_size().height.into();
                    let regions = s.frame.regions();
                    let homes = [(s.current.clone(), regions, Panel::default(), -105., 1.)];
                    let (_, top) = s.chrome(&regions, &homes, w, cx);
                    self.1.borrow_mut().clear();
                    let mut top = top.into_iter().map(|part| {
                        let masks = self.1.clone();
                        let record = canvas(|_, _, _| (), move |_, _, w, _| {
                            masks.borrow_mut().push(w.content_mask().bounds.left());
                        });
                        div().absolute().size_full().child(part).child(record.absolute().size_full()).into_any_element()
                    }).collect();
                    s.clip_sliding_header(s.main_clip(), &mut top);
                    div().relative().size_full().children(top)
                })
            }
        }
        let mut app = gpui::TestAppContext::single();
        app.update(crate::app::init_test);
        for rail in [false, true] {
            let shell = app.new(|cx| {
                let mut s = Shell::new(Helper::none().0, cx);
                if rail {
                    s.load_fixture(serde_json::from_value(json!({
                        "bootstrap": { "conversations": [
                            {"id":"bot","title":"Bot","cwd":"/","provider":"demo","state":"completed","updatedAt":1,"bot":{"name":"Bot"}}
                        ], "approvals":[], "providers":[], "defaultCwd":"/" }
                    })).unwrap());
                }
                s.frame.rail = rail;
                s
            });
            let masks = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
            let (_, cx) = app.add_window_view(|_, _| Probe(shell.clone(), masks.clone()));
            let edge = cx.read(|app| px(shell.read(app).main_clip().x));
            let expected = if rail { vec![px(0.), edge] } else { vec![edge] };
            assert_eq!(*masks.borrow(), expected);
        }
        app.quit();
    }
}

#[cfg(test)]
mod remote_look_test;

#[cfg(test)]
mod paired_bot_test;

#[cfg(test)]
mod pano_cross_test;

#[cfg(test)]
mod tab_tests {
    //! A tab's surface, kept by what the tab is (`ensure_tab_of`, in its two ways), on
    //! the REAL `Surfaces` and a real helper on a socket pair whose messages are read as the
    //! helper gets them. What stands in for the shell is the frame's two passes over a chat's
    //! tabs, as `place_home` and `keep_tabs` make them: the tab in front (found by its id), then
    //! every tab kept ready. How all this compares with the main line's window, gesture by
    //! gesture, is baseline.rs's.
    use super::*;
    use crate::model::panel;
    use cadrega_core_client::WorkspaceState;
    use std::io::{BufRead, BufReader};

    const TAB: &str = "00000000-0000-4000-8000-000000000004";
    const PAGE: &str = "00000000-0000-4000-8000-000000000002";

    /// The workspace as the core held it once two helpers had published their pages to it
    /// (packages/client/src/workspace-browser-two-helpers.test.ts makes this very document with
    /// the core's reducer): two tabs of one id, each with another page.
    fn two_tabs_of_one_id() -> WorkspaceState {
        serde_json::from_value(json!({
            "swapped": false, "width": 613,
            "layouts": { "chat": { "open": true, "view": "side", "active": TAB } },
            "tabs": [
                { "id": TAB, "owner": "chat", "type": "browser", "title": "Google", "browser": { "tabId": PAGE, "conversationId": "chat", "url": "https://www.google.com/" } },
                { "id": TAB, "owner": "chat", "type": "browser", "title": "Typed", "browser": { "tabId": TAB, "conversationId": "chat", "url": "https://typed.test/" } }
            ]
        }))
        .unwrap()
    }

    /// A frame's two passes over the chat's tabs, as the window makes them.
    fn frame(surfaces: &mut Surfaces, helper: &Helper, doc: &WorkspaceState, away: bool) {
        let panel = panel(doc, "chat");
        surfaces.new_frame();
        // `Shell::ensure_tab`'s own function, with a row's memory that holds nothing.
        let mut browser = crate::panel::browser::BrowserState::default();
        let mut ensure = |tab: &cadrega_core_client::WorkspaceTab, size: (f32, f32)| ensure_tab_of(surfaces, helper, &mut browser, Some(doc), "chat", false, away, tab, "chat", size);
        // `place_home`: the tab in front, then its place.
        let front = panel.active.as_ref().and_then(|active| panel.tabs.iter().find(|t| &t.id == active));
        if let Some(tab) = front {
            ensure(tab, (613., 720.));
        }
        // `keep_tabs`, the window at rest: every tab of the chat in front, each row as it is listed.
        for tab in panel.tabs.iter().take(8) {
            ensure(tab, (613., 776.));
        }
        if let Some(tab) = front {
            surfaces.test_place(&tab_surface(&tab.id), true);
        }
    }

    /// A helper whose end of the socket is read as the shell writes it (a burst nobody read
    /// would fill it and hold the shell's next message), and what it was sent, by type, once the
    /// shell's end is closed.
    struct Heard(std::thread::JoinHandle<Vec<(String, String)>>);
    fn heard() -> (Helper, Heard) {
        let (helper, theirs) = Helper::piped();
        let reading = std::thread::spawn(move || {
            BufReader::new(theirs)
                .lines()
                .map_while(Result::ok)
                .map(|l| serde_json::from_str::<serde_json::Value>(&l).unwrap())
                .map(|v| (v["type"].as_str().unwrap_or_default().to_string(), v["tabId"].as_str().unwrap_or_default().to_string()))
                .filter(|(kind, _)| kind.starts_with("surface."))
                .collect()
        });
        (helper, Heard(reading))
    }
    fn said(helper: Helper, heard: Heard) -> Vec<(String, String)> {
        drop(helper);
        heard.0.join().unwrap()
    }
    fn said_len(helper: Helper, heard: Heard) -> usize {
        said(helper, heard).len()
    }

    #[test]
    fn a_window_on_another_computer_takes_none_of_its_spaces_for_lost() {
        // The Mac mini's workspace: a new chat's space its own window has open, with a browser
        // tab on a page of the mini's browser, and one more with a panel and no tab.
        let doc: WorkspaceState = serde_json::from_value(json!({
            "swapped": false, "width": 613,
            "layouts": { "new:1795230000000": { "open": true, "view": "side", "active": TAB }, "new:1795230000001": { "open": false, "view": "side", "active": null }, "chat": { "open": false, "view": "side", "active": null } },
            "tabs": [{ "id": TAB, "owner": "new:1795230000000", "type": "browser", "title": "Google", "browser": { "tabId": PAGE, "conversationId": "home", "url": "https://www.google.com/" } }]
        }))
        .unwrap();
        let spaces = |ids: &[&str]| ids.iter().map(|id| id.to_string()).collect::<std::collections::BTreeSet<_>>();
        // The window of that Mac, started again: both are what its earlier run left.
        assert_eq!(lost_spaces(&doc, &[], false), spaces(&["new:1795230000000", "new:1795230000001"]));
        // One it still has is not lost.
        let mine = [Draft { id: "new:1795230000001".into(), directory: String::new() }];
        assert_eq!(lost_spaces(&doc, &mine, false), spaces(&["new:1795230000000"]));
        // The window the MacBook has open on the mini has neither, at every bootstrap: none is
        // its to take away. It took both, with the tab (`tab.close`, `forget`).
        assert_eq!(lost_spaces(&doc, &[], true), spaces(&[]));
        assert_eq!(lost_spaces(&doc, &mine, true), spaces(&[]));
        // And the page of that tab is not one this Mac's browser is told to close (`tab_page`,
        // which `send_page_close` asks): the window has none for it.
        assert_eq!(away_wants(&doc.tabs[0], "", false), TabSurface::Away);
        assert_eq!(page_of(&doc.tabs[0], None, true), None);
        assert_eq!(page_of(&doc.tabs[0], None, false).map(|(page, _)| page).as_deref(), Some(PAGE));
    }

    #[test]
    fn two_tabs_of_one_id_in_a_window_of_this_mac_s_are_held_by_the_brake() {
        // 2026-11-21: «Closed, Opened, Still on, Shown 613x720, Closed, Opened» in every frame,
        // 7,359 openings in half a minute: the tab in front wanted the first tab's page, the
        // tabs kept ready the second's. A window of this Mac's still asks for each row, as the
        // main line does (which of the two should decide is not this branch's); what holds it
        // is the brake: a few openings, then the surface is left alone, and the frames go on.
        let (helper, theirs) = heard();
        let mut surfaces = Surfaces::new();
        let doc = two_tabs_of_one_id();
        for _ in 0..400 {
            frame(&mut surfaces, &helper, &doc, false);
        }
        assert!(surfaces.watch(&helper).next.is_some(), "a look is asked for when it may be opened again");
        let said = said(helper, theirs);
        let count = |kind: &str| said.iter().filter(|(k, _)| k == kind).count();
        let (opened, closed) = (count("surface.browser"), count("surface.close"));
        assert!((1..=crate::surface_watch::OPENS).contains(&opened) && closed <= opened, "400 frames, 1,200 askings: {opened} openings and {closed} closings");
        assert_eq!(opened + closed, said.len(), "nothing else is said");
    }

    #[test]
    fn two_rows_of_one_id_asked_for_ten_minutes_are_a_few_openings_a_minute() {
        // The same on the brake's own clock (surface_watch.rs `Opens`), which a test can turn:
        // two rows of one id asking in turn 120 times a second for ten minutes, 72,000 askings
        // each of which the main line answers with an opening. Six are given at once, then
        // none for 2 s, six more, 4 s, 8, 16, and from then on six every 30 s.
        let mut opens = crate::surface_watch::Opens::default();
        let start = std::time::Instant::now();
        let mut given = 0;
        for at in 0..72_000u64 {
            let now = start + Duration::from_micros(at * 8_333);
            given += matches!(opens.ask("tab:t", now), crate::surface_watch::Ask::Open) as u32;
        }
        assert!((100..=160).contains(&given), "{given} openings in ten minutes");
        // And once the cause is gone (the surface stays open, nothing asks), a gesture of the
        // person's is served at once.
        opens.acted(start + Duration::from_secs(601));
        assert_eq!(opens.ask("tab:t", start + Duration::from_secs(601)), crate::surface_watch::Ask::Open);
    }

    #[test]
    fn a_surface_asked_for_two_pages_in_turn_is_not_opened_in_a_burst() {
        // Whatever makes two readers of one tab disagree, the helper is not asked at every
        // frame (surface_watch.rs `Opens`): a few openings, then the surface is left alone.
        let (helper, theirs) = heard();
        let mut surfaces = Surfaces::new();
        // Two askers of one surface, each for its page, as the main line's `ensure_tab` asks.
        let id = tab_surface(TAB);
        let mut ask = |page: &str| {
            if surfaces.browser_of(&id).is_some_and(|was| was != Some(page)) {
                surfaces.close(&helper, &id);
            }
            surfaces.open_browser(&helper, &id, page, "chat", None, (613., 720.));
        };
        for _ in 0..500 {
            ask(PAGE);
            ask(TAB);
        }
        let looked = surfaces.watch(&helper);
        assert!(looked.next.is_some(), "a look is asked for when it may be opened again");
        let said = said(helper, theirs);
        let opened = said.iter().filter(|(kind, _)| kind == "surface.browser").count();
        let closed = said.iter().filter(|(kind, _)| kind == "surface.close").count();
        assert!(opened <= crate::surface_watch::OPENS && closed <= opened, "{opened} openings and {closed} closings for 1,000 askings");
    }

    #[test]
    fn a_page_of_another_computer_s_browser_is_not_opened_here() {
        // A window on another Computer: the pages its workspace names live in that Computer's
        // browser. Nothing is asked of this Mac's helper for them, at any frame; one opened
        // before the rule (or before the tab had its page) is closed, once.
        let (helper, theirs) = heard();
        let mut surfaces = Surfaces::new();
        let doc = two_tabs_of_one_id();
        let tab = &doc.tabs[0];
        assert_eq!(away_wants(tab, "chat", false), TabSurface::Away);
        // The new tab's home was open in its place.
        surfaces.open(&helper, &tab_surface(TAB), SurfaceQuery::Tab { tab: TAB.into(), conversation: "chat".into() }, (613., 720.));
        for _ in 0..200 {
            frame(&mut surfaces, &helper, &doc, true);
        }
        assert!(!surfaces.has(&tab_surface(TAB)));
        let said: Vec<String> = said(helper, theirs).into_iter().map(|(kind, _)| kind).collect();
        assert_eq!(said, ["surface.open", "surface.close"]);
        // A saved tab that remembers its address and not its page is that Computer's to open too.
        let saved: cadrega_core_client::WorkspaceTab =
            serde_json::from_value(json!({ "id": TAB, "owner": "chat", "type": "browser", "title": "x", "browser": { "conversationId": "chat", "url": "https://one.test/" } })).unwrap();
        assert_eq!(away_wants(&saved, "chat", false), TabSurface::Away);
        // A new tab's home is the app's page, here as there.
        let home: cadrega_core_client::WorkspaceTab = serde_json::from_value(json!({ "id": TAB, "owner": "chat", "type": "browser", "title": "Nuova scheda" })).unwrap();
        assert_eq!(away_wants(&home, "chat", false), TabSurface::App { owner: "chat".into() });
        // The words where the page would be name the Computer as the person named it.
        let (words, address) = crate::panel::browser::away_words(Some("Mac-mini"), Some("https://www.google.com/"), true);
        assert!(words.contains("«Mac-mini»") && words.contains("è aperta") && address.as_deref() == Some("https://www.google.com/"));
        assert_eq!(crate::panel::browser::away_words(None, Some(""), true).1, None);
        // Of a tab that only remembers its address they do not say its page is open.
        let (words, _) = crate::panel::browser::away_words(Some("Mac-mini"), Some("https://one.test/"), false);
        assert_eq!(words, "Puoi aprire questa pagina nel browser di «Mac-mini».");
        assert_eq!(crate::panel::browser::away_words(None, None, false).0, "Puoi aprire questa pagina nel browser dell'altro Computer.");
        // Where the address field would be: the address as that Computer has it, or, for a tab
        // with none, that its browser is not driven from here. Nothing to write in.
        use crate::panel::browser::still_address;
        assert_eq!(still_address(Some("Mac-mini"), Some("https://www.google.com/")), "https://www.google.com/");
        assert_eq!(still_address(Some("Mac-mini"), None), "Il browser di «Mac-mini» non si guida da questa finestra");
        assert_eq!(still_address(None, Some("")), "Il browser dell'altro Computer non si guida da questa finestra");
    }

    /// A frame with `front` in front and `near` made ready beside it, as the window makes it:
    /// the tab in front placed, the tabs of the chat in front kept ready, then the tab in front
    /// of the chat a swipe brings next (`keep_tabs`, `swipe_ahead`), each through `ensure_tab`'s
    /// rule on whose the surface is.
    fn frame_with_a_chat_near(surfaces: &mut Surfaces, helper: &Helper, doc: &WorkspaceState, front: &str, near: &str, away: bool) {
        surfaces.new_frame();
        for chat in [front, front, near] {
            let panel = panel(doc, chat);
            let Some(tab) = panel.active.as_ref().and_then(|active| panel.tabs.iter().find(|t| &t.id == active)) else { continue };
            ensure_tab_of(surfaces, helper, &mut Default::default(), Some(doc), front, false, away, tab, chat, (613., 720.));
        }
    }

    #[test]
    fn in_a_window_on_another_computer_two_tabs_of_one_id_in_two_chats_panels_have_the_surface_of_the_one_in_front() {
        // Astra's reading of b75a3990. One publisher is enough for this document: a new tab in A
        // becomes a terminal, and the page opened under its id is said for chat B. A terminal in
        // A, a browser page in B, one id, neither pinned. With A in front, making B ready for a
        // swipe closed A's terminal, at every frame.
        let doc: WorkspaceState = serde_json::from_value(json!({
            "swapped": false, "width": 613,
            "layouts": { "A": { "open": true, "view": "side", "active": TAB }, "B": { "open": true, "view": "side", "active": TAB } },
            "tabs": [
                { "id": TAB, "owner": "A", "type": "terminal", "title": "Terminale" },
                { "id": TAB, "owner": "B", "type": "browser", "title": "Pagina", "browser": { "tabId": TAB, "conversationId": "B", "url": "https://example.invalid/" } }
            ]
        }))
        .unwrap();
        let decides = |front: &str, asks: &[(&str, usize)]| {
            let mut surfaces = Surfaces::new();
            asks.iter().map(|(chat, row)| surface_row(&mut surfaces, &doc, front, chat, &doc.tabs[*row]).is_some()).collect::<Vec<_>>()
        };
        // A in front: its row decides, B's leaves the surface alone, whichever asks first.
        assert_eq!(decides("A", &[("A", 0), ("B", 1)]), [true, false]);
        assert_eq!(decides("A", &[("B", 1), ("A", 0)]), [false, true]);
        assert_eq!(decides("B", &[("B", 1), ("A", 0)]), [true, false]);
        // C in front, which has no row of the id, and A and B both near: the first that asks in
        // the frame has it, and has it again; the other leaves it alone.
        assert_eq!(decides("C", &[("A", 0), ("B", 1), ("A", 0), ("B", 1)]), [true, false, true, false]);
        assert_eq!(decides("C", &[("B", 1), ("A", 0)]), [true, false]);
        // A pinned tab is one row in every panel.
        let pinned: WorkspaceState = serde_json::from_value(json!({ "swapped": false, "width": 613, "tabs": [{ "id": TAB, "owner": "A", "pinned": true, "type": "terminal", "title": "Terminale" }] })).unwrap();
        let mut surfaces = Surfaces::new();
        assert_eq!(surface_row(&mut surfaces, &pinned, "A", "B", &pinned.tabs[0]).as_ref(), Some(&pinned.tabs[0]));
        assert_eq!(surface_row(&mut surfaces, &pinned, "A", "C", &pinned.tabs[0]).as_ref(), Some(&pinned.tabs[0]));
        // Within one panel: the first row of the id as the panel orders them decides for both.
        let within = two_tabs_of_one_id();
        assert_eq!(surface_row(&mut surfaces, &within, "chat", "chat", &within.tabs[1]).as_ref(), Some(&within.tabs[0]));
        // C in front, A and B made ready at every frame: 2,000 frames, the surface opened once.
        // (All of this in a window on another Computer: one of this Mac's asks for every row.)
        for away in [true] {
            let (helper, theirs) = heard();
            let mut surfaces = Surfaces::new();
            for _ in 0..2000 {
                surfaces.new_frame();
                for (chat, row) in [("A", 0), ("B", 1)] {
                    ensure_tab_of(&mut surfaces, &helper, &mut Default::default(), Some(&doc), "C", false, away, &doc.tabs[row], chat, (613., 720.));
                }
            }
            assert_eq!(said(helper, theirs), [("surface.open".to_string(), String::new())], "away {away}: C in front, 2,000 frames of A and B made ready");
        }
        // 2,000 frames with A in front and B near. The terminal is opened once, and nothing
        // more is said to the helper.
        for away in [true] {
            let (helper, theirs) = heard();
            let mut surfaces = Surfaces::new();
            for _ in 0..2000 {
                frame_with_a_chat_near(&mut surfaces, &helper, &doc, "A", "B", away);
            }
            assert_eq!(surfaces.browser_of(&tab_surface(TAB)), Some(None), "the terminal of the chat in front");
            assert_eq!(said(helper, theirs), [("surface.open".to_string(), String::new())], "away {away}: 2,000 frames");
        }
        // B comes in front (a gesture): the terminal's surface goes, once, and nothing takes its
        // place (B's tab is a page of the other Computer's), with A near for 2,000 frames more.
        for away in [true] {
            let (helper, theirs) = heard();
            let mut surfaces = Surfaces::new();
            frame_with_a_chat_near(&mut surfaces, &helper, &doc, "A", "B", away);
            for _ in 0..2000 {
                frame_with_a_chat_near(&mut surfaces, &helper, &doc, "B", "A", away);
            }
            let said: Vec<String> = said(helper, theirs).into_iter().map(|(kind, _)| kind).collect();
            assert_eq!(said, ["surface.open", "surface.close"], "away {away}");
        }
    }

    #[test]
    fn a_tab_of_the_other_computer_s_kept_at_every_frame_asks_nothing_of_the_helper_and_is_no_opening() {
        // The debug line of `ensure_tab` for such a tab comes twice a frame (the tab in front,
        // then the tabs kept ready): it names a pass, not an opening. Nothing is said to the
        // helper, so there is nothing for the brake on openings to count (`Surfaces::open`,
        // `open_browser` are never reached), however many frames there are.
        let (helper, theirs) = heard();
        let mut surfaces = Surfaces::new();
        let doc: WorkspaceState = serde_json::from_value(json!({
            "swapped": false, "width": 613,
            "layouts": { "chat": { "open": true, "view": "side", "active": TAB } },
            "tabs": [{ "id": TAB, "owner": "chat", "type": "browser", "title": "Google", "browser": { "tabId": PAGE, "conversationId": "chat", "url": "https://www.google.com/" } }]
        }))
        .unwrap();
        for _ in 0..2000 {
            frame(&mut surfaces, &helper, &doc, true);
        }
        assert!(!surfaces.has(&tab_surface(TAB)));
        assert_eq!(said(helper, theirs), [], "4,000 passes over the tab: nothing asked");
    }

    #[test]
    fn in_a_window_on_another_computer_no_browser_tab_is_ever_a_page_of_this_mac_s_browser() {
        // The one rule (docs/connect.md, «Le schede del browser di un Computer»): whatever the
        // tab is in that Computer's workspace, and whatever the row holds, nothing is asked of
        // this Mac's browser. A page of this Mac's in a tab of the Computer's was what could be
        // taken over, closed or moved; there is none.
        let tab = |browser: Option<serde_json::Value>, kind: &str| -> cadrega_core_client::WorkspaceTab {
            let mut tab = json!({ "id": TAB, "owner": "chat", "type": kind, "title": "x" });
            if let Some(browser) = browser {
                tab["browser"] = browser;
            }
            serde_json::from_value(tab).unwrap()
        };
        let shapes = [
            tab(None, "browser"),
            tab(Some(json!({ "conversationId": "chat" })), "browser"),
            tab(Some(json!({ "conversationId": "chat", "url": "https://one.test/" })), "browser"),
            tab(Some(json!({ "tabId": PAGE, "conversationId": "chat", "url": "https://www.google.com/" })), "browser"),
            tab(Some(json!({ "tabId": TAB, "conversationId": "chat" })), "browser"),
            tab(None, "launcher"),
            tab(None, "terminal"),
        ];
        let (helper, theirs) = heard();
        let mut surfaces = Surfaces::new();
        let mut browser = crate::panel::browser::BrowserState::default();
        surfaces.test_ack_clean_closes();
        for (at, shape) in shapes.iter().enumerate() {
            let doc: WorkspaceState = serde_json::from_value(json!({ "swapped": false, "width": 613, "tabs": [shape] })).unwrap();
            for opening in [false, true] {
                // The row remembers an address or not: in such a window it is never read.
                if opening {
                    browser.open_at(TAB.into(), "https://typed.test/".into());
                }
                let wants = away_wants(shape, "chat", false);
                // In a window of this Mac's the same tab has a page of its browser, where the
                // workspace names one or its row opens one.
                assert_eq!(page_of(shape, opening.then_some("https://typed.test/"), true), None, "shape {at}");
                assert_eq!(page_of(shape, opening.then_some("https://typed.test/"), false).is_some(), browser_page(shape).is_some() || opening, "shape {at}");
                // And on the real surfaces nothing of the browser's is asked of the helper.
                for _ in 0..20 {
                    ensure_tab_of(&mut surfaces, &helper, &mut browser, Some(&doc), "chat", false, true, shape, "chat", (613., 720.));
                }
                assert_eq!(surfaces.has(&tab_surface(TAB)), matches!(wants, TabSurface::App { .. }), "shape {at}");
            }
        }
        let asked: Vec<String> = said(helper, theirs).into_iter().map(|(kind, _)| kind).collect();
        assert!(!asked.iter().any(|kind| kind == "surface.browser"), "{asked:?}");
        // With a page or an address the tab's place says whose it is; with neither it is the
        // app's own page for a new tab, where the person chooses a tool.
        assert_eq!(away_wants(&shapes[0], "chat", false), TabSurface::App { owner: "chat".into() });
        assert_eq!(away_wants(&shapes[2], "chat", false), TabSurface::Away);
        assert_eq!(away_wants(&shapes[3], "chat", false), TabSurface::Away);
        // A side chat drawn natively has no page: one opened before goes, once.
        assert_eq!(away_wants(&shapes[6], "chat", true), TabSurface::Native);
    }

    #[test]
    fn what_a_person_does_fast_is_never_held_back() {
        // The brake holds what nobody asked for (surface_watch.rs `Opens`), never what the
        // person did: each key or press is told to the surfaces (`Surfaces::acted`, from the
        // window's root), and the opening that follows is given at once, and not counted.
        // Thirty times in a few milliseconds: a tab closed and opened again by hand, and, six
        // times over, the six tabs of a strip chosen one after the other.
        let (helper, theirs) = heard();
        let mut surfaces = Surfaces::new();
        let mut browser = crate::panel::browser::BrowserState::default();
        let tab = |id: &str| -> cadrega_core_client::WorkspaceTab { serde_json::from_value(json!({ "id": id, "owner": "chat", "type": "terminal", "title": "Terminale" })).unwrap() };
        surfaces.test_ack_clean_closes();
        let again = tab(TAB);
        for _ in 0..30 {
            surfaces.acted();
            ensure_tab_of(&mut surfaces, &helper, &mut browser, None, "chat", false, false, &again, "chat", (613., 720.));
            assert!(surfaces.has(&tab_surface(TAB)), "a tab the person opened is there");
            surfaces.acted();
            surfaces.close(&helper, &tab_surface(TAB));
        }
        let strip: Vec<_> = (0..6).map(|at| tab(&format!("tab-{at}"))).collect();
        for _ in 0..6 {
            for chosen in &strip {
                surfaces.acted();
                // The tab chosen comes in front; the one that was there goes.
                for other in &strip {
                    surfaces.close(&helper, &tab_surface(&other.id));
                }
                ensure_tab_of(&mut surfaces, &helper, &mut browser, None, "chat", false, false, chosen, "chat", (613., 720.));
                assert!(surfaces.has(&tab_surface(&chosen.id)), "a tab the person chose is there");
            }
        }
        let said = said(helper, theirs);
        let count = |kind: &str| said.iter().filter(|(k, _)| k == kind).count();
        assert_eq!((count("surface.open"), count("surface.close")), (30 + 36, 30 + 35), "every opening the person asked for, and no other");
        // And eight tabs kept ready in one frame, with no gesture at all, are eight openings:
        // the brake counts one surface's openings, not a frame's.
        let (helper, theirs) = heard();
        let mut surfaces = Surfaces::new();
        for at in 0..8 {
            ensure_tab_of(&mut surfaces, &helper, &mut browser, None, "chat", false, false, &tab(&format!("ready-{at}")), "chat", (613., 776.));
        }
        assert_eq!(said_len(helper, theirs), 8);
    }
}

#[cfg(test)]
pub(crate) mod composer_focus_tests;

#[cfg(test)]
mod saved_look_tests {
    //! The look this Mac saved, read before the window opens (`SavedLook`): the window's first
    //! theme and the cold start's splash's ground (splash.rs tests draw it), then what `restyle`
    //! takes until the core has said its own.
    use super::*;
    use gpui::WindowAppearance;

    /// Settings › Aspetto as the core writes it (server.ts `appearanceFile`): the dark palette set by
    /// hand, with a ground of `surface`.
    fn appearance(theme: &str, surface: &str) -> String {
        json!({
            "theme": theme,
            "themes": {
                "dark": { "preset": "custom", "accent": "#339cff", "surface": surface, "ink": "#dedede", "contrast": 50 },
                "light": { "preset": "cadrega", "accent": "#339cff", "surface": "#f9f9f9", "ink": "#212121", "contrast": 50 }
            },
            "doubleCommand": true
        })
        .to_string()
    }

    /// A data folder with these files in it (paths from the folder).
    fn data(files: &[(&str, &str)]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for (path, text) in files {
            let path = dir.path().join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        dir
    }

    fn main_bytes(theme: &Theme) -> [u8; 3] {
        let c = gpui::Rgba::from(theme.main);
        [c.r, c.g, c.b].map(|v| (v * 255.).round() as u8)
    }

    /// Fumé made a custom style of the person's (styles.ts `create`), its own file under its id.
    fn custom_style(id: &str, kind: &str) -> String {
        let mut doc: Vec<serde_json::Value> = serde_json::from_str(include_str!("kit/data/certified-styles.json")).unwrap();
        let mut doc = doc.remove(1);
        doc["id"] = json!(id);
        doc["name"] = json!("Notte");
        doc["kind"] = json!(kind);
        doc["basedOn"] = json!("fume");
        doc.to_string()
    }

    #[test]
    fn a_saved_dark_ground_is_the_first_frames() {
        for style in [r#"{"id":"fume","botLight":false}"#, r#"{"id":"flat"}"#] {
            let dir = data(&[("appearance.json", &appearance("dark", "#050505")), ("styles/active.json", style)]);
            let saved = SavedLook::read(dir.path());
            assert!(saved.appearance.is_some(), "{style}");
            assert_eq!(main_bytes(&saved.theme(WindowAppearance::Dark)), [5, 5, 5], "{style}");
        }
        // Fumé is read as the app ships it; Flat is none, as the core's «never chosen».
        let fume = data(&[("styles/active.json", r#"{"id":"fume"}"#)]);
        assert_eq!(SavedLook::read(fume.path()).style.map(|s| s.id), Some("fume".into()));
        let flat = data(&[("styles/active.json", r#"{"id":"flat"}"#)]);
        assert_eq!(SavedLook::read(flat.path()).style.map(|s| s.id), Some("flat".into()));
    }

    #[test]
    fn the_saved_theme_is_the_one_the_core_will_give() {
        // The same document read from the file and as the core answers it: the same theme.
        let text = appearance("dark", "#050505");
        let dir = data(&[("appearance.json", &text), ("styles/active.json", r#"{"id":"fume"}"#)]);
        let saved = SavedLook::read(dir.path());
        let told: cadrega_core_client::Appearance = serde_json::from_str(&text).unwrap();
        let told = serde_json::from_value(serde_json::to_value(told).unwrap()).ok();
        let fume = crate::kit::style::StyleDoc::certified_one("fume");
        assert_eq!(saved.theme(WindowAppearance::Dark), chrome_look(told, fume, WindowAppearance::Dark).0);
    }

    #[test]
    fn light_and_the_systems_choice_are_followed() {
        let light = data(&[("appearance.json", &appearance("light", "#050505"))]);
        let theme = SavedLook::read(light.path()).theme(WindowAppearance::Dark);
        assert_eq!(theme.mode, crate::kit::Mode::Light);
        assert_eq!(main_bytes(&theme), [0xf9, 0xf9, 0xf9]);
        let system = data(&[("appearance.json", &appearance("system", "#050505"))]);
        let saved = SavedLook::read(system.path());
        assert_eq!(main_bytes(&saved.theme(WindowAppearance::Dark)), [5, 5, 5]);
        assert_eq!(saved.theme(WindowAppearance::VibrantLight).mode, crate::kit::Mode::Light);
    }

    #[test]
    fn nothing_saved_or_nothing_readable_uses_dark_pro_and_fume() {
        let default = [0x0a; 3];
        let (_, style, _) = chrome_look(None, None, WindowAppearance::Dark);
        assert_eq!(style.id, "fume");
        // No folder at all, an empty one.
        let missing = SavedLook::read(std::path::Path::new("/nonexistent/cadrega/data"));
        assert!(missing.appearance.is_none() && missing.style.is_none());
        assert_eq!(main_bytes(&missing.theme(WindowAppearance::Dark)), default);
        let empty = data(&[]);
        assert_eq!(main_bytes(&SavedLook::read(empty.path()).theme(WindowAppearance::Dark)), default);
        // Broken files: none of them, never a panic.
        for (appearance, active) in [
            ("{\"theme\": \"dark\", \"themes\": ", "{\"id\": "),
            ("\u{0}\u{1}not json", "[1, 2, 3]"),
            ("[]", "{\"id\": 7}"),
            ("{\"theme\": 42}", "{}"),
        ] {
            let dir = data(&[("appearance.json", appearance), ("styles/active.json", active)]);
            let saved = SavedLook::read(dir.path());
            assert!(saved.appearance.is_none() && saved.style.is_none(), "{appearance} / {active}");
            assert_eq!(main_bytes(&saved.theme(WindowAppearance::Dark)), default);
        }
        // A folder where a file should be.
        let odd = data(&[("appearance.json/inside", "x"), ("styles/active.json/inside", "x")]);
        assert!(SavedLook::read(odd.path()).appearance.is_none());
        // A style named that is not there, or not a style: Flat (none), as the store has it.
        for active in [r#"{"id":"stile-di-domani"}"#, r#"{"id":"custom-gone"}"#, r#"{"id":"custom-../../appearance"}"#, r#"{"id":"custom-a/b"}"#] {
            let dir = data(&[("styles/active.json", active), ("appearance.json", "{}")]);
            assert!(SavedLook::read(dir.path()).style.is_none(), "{active}");
        }
    }

    #[test]
    fn a_custom_style_is_read_from_its_own_file_only() {
        let doc = custom_style("custom-notte", "custom");
        let dir = data(&[("styles/active.json", r#"{"id":"custom-notte"}"#), ("styles/custom-notte.json", &doc)]);
        assert_eq!(SavedLook::read(dir.path()).style.map(|s| s.id), Some("custom-notte".into()));
        // A file under another name, or one that says it is certified: not the style (styles.ts `read`).
        let renamed = data(&[("styles/active.json", r#"{"id":"custom-notte"}"#), ("styles/custom-notte.json", &custom_style("custom-altro", "custom"))]);
        assert!(SavedLook::read(renamed.path()).style.is_none());
        let certified = data(&[("styles/active.json", r#"{"id":"custom-notte"}"#), ("styles/custom-notte.json", &custom_style("custom-notte", "certified"))]);
        assert!(SavedLook::read(certified.path()).style.is_none());
        let broken = data(&[("styles/active.json", r#"{"id":"custom-notte"}"#), ("styles/custom-notte.json", "{\"id\":\"custom-notte\"")]);
        assert!(SavedLook::read(broken.path()).style.is_none());
    }

    #[test]
    fn the_window_never_goes_grey_while_the_core_has_not_answered() {
        let mut cx = gpui::TestAppContext::single();
        cx.update(crate::app::init_test);
        let (local, _wire) = Helper::piped();
        let dir = data(&[("appearance.json", &appearance("dark", "#050505")), ("styles/active.json", r#"{"id":"fume"}"#)]);
        let saved = SavedLook::read(dir.path());
        let handle = cx.add_window(|_, cx| {
            let mut shell = Shell::new(local, cx);
            // Before the window's first frame (main.rs): the theme is the saved one at once.
            shell.adopt_saved_look(saved.clone(), WindowAppearance::Dark);
            assert_eq!(main_bytes(&shell.theme), [5, 5, 5]);
            shell
        });
        handle
            .update(&mut cx, |shell, window, _| {
                // The core is up: a model, its appearance and its style not answered yet.
                let scene = serde_json::from_value(json!({
                    "bootstrap": { "conversations": [], "approvals": [], "providers": [], "defaultCwd": "/test" },
                }))
                .unwrap();
                shell.load_fixture(scene);
                shell.restyle(window);
                assert_eq!(main_bytes(&shell.theme), [5, 5, 5], "not Cadrega's grey on the way");
                // Nothing of it is said to the pages: they hear the core's own.
                assert_eq!(shell.window_style(), &serde_json::Value::Null);
                assert_eq!(shell.window_appearance(), &serde_json::Value::Null);
                // The bootstrap's appearance, then the style: the same.
                let model = shell.model.as_mut().unwrap();
                model.appearance = serde_json::from_str(&appearance("dark", "#050505")).ok();
                shell.restyle(window);
                assert_eq!(main_bytes(&shell.theme), [5, 5, 5]);
                let fume: Vec<serde_json::Value> = serde_json::from_str(include_str!("kit/data/certified-styles.json")).unwrap();
                shell.model.as_mut().unwrap().style = serde_json::from_value(fume[1].clone()).ok();
                shell.restyle(window);
                assert_eq!(main_bytes(&shell.theme), [5, 5, 5]);
                // What the person changes after is the core's to say: followed.
                shell.model.as_mut().unwrap().appearance = serde_json::from_str(&appearance("dark", "#2e3440")).ok();
                shell.restyle(window);
                assert_eq!(main_bytes(&shell.theme), [0x2e, 0x34, 0x40]);
            })
            .unwrap();
        cx.quit();
    }
}

#[cfg(test)]
mod settings_sheet_tests {
    //! Settings is a sheet over the window, whatever it is opened on: the shell goes on drawing
    //! the app under it. The Wallet («connect», Settings.tsx) is a view inside the sheet, never a
    //! page over the whole window. The sheet takes the input.
    use super::*;

    #[test]
    fn onboarding_status_respects_the_core_and_modal_layers() {
        let mut app = gpui::TestAppContext::single();
        let shell = app.new(|cx| Shell::new(Helper::none().0, cx));
        shell.update(&mut app, |shell, cx| {
            shell.receive_onboarding(&json!({"shouldShow":false}), cx);
            shell.receive_onboarding(&json!({}), cx);
            assert!(shell.overlay.is_none());
            let first = json!({"shouldShow":true});
            shell.open_settings(Some("providers".into()), cx);
            shell.receive_onboarding(&first, cx);
            assert!(shell.overlay.is_none());
            shell.dismiss_settings(cx);
            shell.show_overlay(json!({"kind":"usage"}));
            shell.receive_onboarding(&first, cx);
            assert_eq!(shell.overlay.take().unwrap()["kind"], "usage");
            shell.receive_onboarding(&first, cx);
            let welcome = shell.overlay.take().unwrap();
            assert_eq!(welcome["kind"], "onboarding");
            assert_eq!(welcome["args"], json!({"manual":false}));
        });
        app.quit();
    }

    #[test]
    fn manual_onboarding_dismisses_settings_and_preserves_provider_and_layer_identity() {
        let mut app = gpui::TestAppContext::single();
        app.update(crate::app::init_test);
        let handle = app.add_window(|_, cx| Shell::new(Helper::none().0, cx));
        handle.update(&mut app, |shell, window, cx| {
            shell.open_settings(None, cx);
            shell.open_onboarding(Some("codex".into()), true, cx);
            assert!(shell.settings.is_none());
            let welcome = shell.overlay.take().unwrap();
            assert_eq!(welcome["args"], json!({"manual":true,"provider":"codex"}));
            shell.open_settings(None, cx);
            shell.request(SETTINGS, Request::OverlayOpen {
                kind: "onboarding".into(), args: Some(json!({"manual":true})),
            }, window, cx);
            assert!(shell.settings.is_none());
            let again = shell.overlay.as_ref().unwrap();
            assert_eq!(again["kind"], "onboarding");
            assert_eq!(again["args"], json!({"manual":true}));
            assert_ne!(again["layer"], welcome["layer"]);
        }).unwrap();
        app.quit();
    }

    #[test]
    fn the_sheet_leaves_the_window_drawn_on_every_address_the_wallet_too() {
        let mut cx = gpui::TestAppContext::single();
        let (helper, _peer) = Helper::piped();
        let shell = cx.new(|cx| Shell::new(helper, cx));
        shell.update(&mut cx, |shell, cx| {
            assert!(!shell.modal() && !shell.covered());
            // ⌘, (no section), an old page's name, a place of the modal, an account, a page of App,
            // and the Wallet (on its cards, on one of them, on a service of its catalog, by the
            // modal's own name): every one is the sheet.
            for section in [
                None, Some("voice"), Some("styles"), Some("appearance/stile"), Some("providers/claude:work"), Some("apps/updates"),
                Some("connect-settings"), Some("connect-apps"), Some("connect-apps/app/updates"),
                Some("connect"), Some("connect/card/vercel-1"), Some("connect/catalog/gmail"), Some("connect-apps/wallet"),
            ] {
                shell.open_settings(section.map(str::to_string), cx);
                assert!(shell.modal(), "{section:?}: the sheet has the window's input");
                assert!(!shell.covered(), "{section:?}: the app stays drawn under the sheet");
            }
            // From the Wallet back to «Connect e App», and closed.
            shell.open_settings(Some("connect-apps/connect".to_string()), cx);
            assert!(shell.modal() && !shell.covered());
            assert!(shell.dismiss_settings(cx));
            assert!(!shell.modal() && !shell.covered());
        });
        cx.quit();
    }
}

#[test]
fn live_resize_keeps_the_native_composer_controls_inside_the_paint_mask() {
    if !crate::composer::host::enabled() {
        let run = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "shell::live_resize_keeps_the_native_composer_controls_inside_the_paint_mask"])
            .env("CADREGA_NATIVE_COMPOSER", "1").output().unwrap();
        let output = String::from_utf8_lossy(&run.stdout);
        assert!(run.status.success() && output.contains("1 passed"), "{output} {}", String::from_utf8_lossy(&run.stderr));
        return;
    }
    let mut app = gpui::TestAppContext::single();
    app.update(crate::app::init_test);
    struct Probe(gpui::Entity<Shell>);
    impl Render for Probe {
        fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            self.0.update(cx, |s, cx| {
                let viewport = w.viewport_size();
                s.frame.width = viewport.width.into();
                s.frame.height = viewport.height.into();
                s.column.areas.clear();
                s.place_home(std::ptr::null_mut(), &s.current.clone(), 0., 1., w, cx);
                s.freeze_frame();
                let footers = s.native_column_footers(w, cx);
                div().relative().size_full().child(in_main(s.main_clip(), (s.frame.width, s.frame.height), footers))
            })
        }
    }
    let shell = app.new(|cx| {
        let mut s = Shell::new(crate::helper::Helper::none().0, cx);
        s.current = Front::here("a").unwrap();
        s.frame.sidebar = 240.;
        s.moving.resize = true;
        s
    });
    let handle = app.add_window(|_, _| Probe(shell.clone()));
    for divider in [false, true] {
        let mut previous: Option<(f32, f32)> = None;
        for width in [560., 510., 501., 500., 499., 450., 422., 380., 500., 501., 520.] {
            let sidebar = if divider { 800. - width } else { 240. };
            shell.update(&mut app, |s, cx| {
                s.moving.resize = !divider;
                s.resizing = divider.then_some(Resize::Sidebar { x0: 240., w0: 240. });
                s.frame.sidebar = sidebar;
                cx.notify();
            });
            app.simulate_window_resize(handle.into(), gpui::size(px(sidebar + width), px(770.)));
            handle.update(&mut app, |_, w, _| w.refresh()).unwrap();
            app.simulate_display_frame(handle.into());
            app.run_until_parked();
            shell.update(&mut app, |s, cx| {
                assert!(!s.drag_freeze.armed());
                let main = s.main_clip();
                let dest = crate::composer::host::target(&s.current);
                let v = s.composer.view(&dest).unwrap().read(cx);
                let layout = v.layout().unwrap();
                let (bounds, mask) = v.painted_bounds.get();
                let hit = s.composer.hits[0].0;
                assert_eq!((main.x, main.w), (sidebar, width));
                assert_eq!(hit.w, layout.width);
                assert!((f32::from(bounds.left()) - hit.x).abs() <= 1.);
                assert!((f32::from(bounds.right()) - hit.x - hit.w).abs() <= 1.);
                assert!(mask.left() <= bounds.left() && mask.right() >= bounds.right());
                for (control, rect) in &layout.controls {
                    assert!(rect.x >= 0. && rect.x + rect.w <= hit.w + 0.5, "{control:?} {rect:?} in {hit:?}");
                }
                if let Some((column, footer)) = previous {
                    assert!((hit.w - footer).abs() <= (width - column).abs(), "{column} → {width}");
                }
                previous = Some((width, hit.w));
            });
        }
    }
    app.quit();
}
