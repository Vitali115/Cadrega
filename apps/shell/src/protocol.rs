//! The messages between the shell and Electron in helper mode, as
//! packages/contracts/src/shell.ts defines them: JSON lines over a Unix socket.
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposerReply {
    #[serde(default, deserialize_with = "reply_chat")]
    pub chat: Option<String>,
    #[serde(default, deserialize_with = "reply_generation")]
    pub band_generation: Option<u64>,
}

fn reply_chat<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    let chat = String::deserialize(d)?;
    if !cadrega_core_client::is_chat_id(&chat) { return Err(serde::de::Error::custom("invalid composer chat")); }
    Ok(Some(chat))
}

fn reply_generation<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<u64>, D::Error> {
    let number = f64::deserialize(d)?;
    if number.fract() != 0. || !(1.0..=((1_u64 << 53) - 1) as f64).contains(&number) {
        return Err(serde::de::Error::custom("invalid composer band generation"));
    }
    Ok(Some(number as u64))
}

/// The only positive main-field acknowledgement on the wire is the JSON boolean true.
fn field_focus<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Option<bool>, D::Error> {
    Ok(Value::deserialize(input)?.as_bool())
}

/// The shell's placement decision, shared with the page's own helper.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SurfaceSight {
    Shown,
    #[default]
    Near,
    Away,
}

impl SurfaceSight {
    pub fn as_str(self) -> &'static str {
        match self { Self::Shown => "shown", Self::Near => "near", Self::Away => "away" }
    }
}

/// What a renderer surface mounts: the query of its page.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "surface", rename_all = "camelCase")]
pub enum SurfaceQuery {
    Chat { conversation: String },
    Tab { tab: String, conversation: String },
    /// A Bot's panel, beside its chat.
    Bot { conversation: String },
    #[serde(rename = "bot-create")]
    BotCreate { visit: String },
    Settings {
        #[serde(skip_serializing_if = "Option::is_none")]
        section: Option<String>,
    },
    Overlay,
    /// The chat's interactive footer, apart from its timeline: one for the window
    /// (column.rs, under `CADREGA_NATIVE_TIMELINE=1`).
    Composer,
    /// The card under a hovered tab: one for the window (panel/preview.rs).
    Preview,
    /// The activity summary's popover over a full view's tab: one for the window (panel/activity.rs).
    Activity { #[serde(skip_serializing_if = "Option::is_none")] conversation: Option<String> },
    /// The notch, the window's island of notices at the top centre: one for the window (notch.rs).
    Notch,
    /// Voce & Chiamate 3.5: the window's call layer (call.rs), transparent over the whole window
    /// and taking the pointer only where it says (`call.takes`): one for the window.
    Call,
    /// A web island of the native timeline (timeline/islands.rs): `visual`, a page an agent
    /// showed, the record's.
    Island { kind: String, conversation: String, item: String },
    /// The Widget panel viewer's live page (timeline/islands.rs `VIEWER_SURFACE`): a frame in
    /// the overlay's page (`overlay`, as the wire names it), for the overlay layer `layer`.
    Viewer { overlay: String, layer: u64 },
}

/// What a drag carries, as the DevTools protocol's `Input.DragData` (contracts' `dragDataSchema`).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DragData {
    pub items: Vec<DragItem>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<String>,
    /// Copy 1, link 2, move 16, as AppKit's operations; -1 for all of them.
    pub drag_operations_mask: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DragItem {
    pub mime_type: String,
    pub data: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, rename = "baseURL", skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
}

impl DragData {
    /// The item of a MIME type, if the drag carries one.
    pub fn item(&self, mime_type: &str) -> Option<&DragItem> {
        self.items.iter().find(|i| i.mime_type == mime_type)
    }
}

/// The field being written in, as the page says it (contracts' `surfaceFieldSchema`).
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Field {
    pub element: i64,
    pub text: String,
    pub offset: usize,
    pub start: usize,
    pub end: usize,
    pub backward: bool,
    #[serde(default)]
    pub secret: bool,
    pub caret: Option<[f32; 4]>,
}

/// A picture of what a page drags, and where it is in the surface.
#[derive(Clone, Debug, Deserialize)]
pub struct DragImage {
    pub path: String,
    pub rect: [f32; 4],
}

/// The composition a caret is asked with: its length, and where the caret is in it.
#[derive(Clone, Copy, Debug, Serialize)]
pub struct Composition {
    pub length: usize,
    pub caret: usize,
}

/// A chat started under the chat in front, as the deck labels its pages' cards (`pipChatSchema`).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PipChat {
    pub id: String,
    pub title: String,
    pub provider: String,
    /// 0 for a chat the one in front started itself.
    pub depth: usize,
}

/// Where the deck of the agents' pages lives (`pipDockSchema`): over the app's window, or under
/// the pill, which stays Electron's (apps/desktop/pill.ts).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PipDock {
    #[default]
    App,
    Pill,
}

/// A size in the page view's points (a card's picture's part of its page, the pointer's view).
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct PipFrame {
    pub width: f32,
    pub height: f32,
}

/// A card of the deck without its picture (`pipCardMetaSchema`, browser-host.ts `PipCard`): `rev`
/// names the picture, new with each capture and the same when only the marks change.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PipCardMeta {
    pub id: String,
    pub conversation_id: String,
    pub title: String,
    pub url: String,
    pub width: f32,
    pub height: f32,
    pub at: f64,
    pub active: f64,
    pub rev: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub held: Option<PipHeld>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub taken_over: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame: Option<PipFrame>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub video: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notice: Option<String>,
}

/// The person holds the card's page until `until` (ms since the epoch), or while a field of theirs keeps it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct PipHeld {
    pub until: f64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub field: bool,
}

/// What the agent's pointer did on a page (browser-host.ts `CursorEvent`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PipCursorKind {
    #[default]
    Move,
    Appear,
    Hide,
}

/// The agent's pointer on a page, in the page view's points with the view's size (`frame`).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PipCursor {
    pub tab_id: String,
    pub kind: PipCursorKind,
    pub x: f32,
    pub y: f32,
    pub animate: bool,
    /// The agent is about to act there: the deck flies the pointer even when `animate` is off.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub flight: bool,
    pub frame: PipFrame,
    /// When the helper said it (ms since the epoch).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<f64>,
}

/// A rectangle in the shell's window, in points from its top left.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct ShellRect {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type")]
pub enum ToHelper {
    /// Where the core the shell started is, and its desktop link: the first line every
    /// helper gets (helper.rs writes it).
    #[serde(rename = "core.ready")]
    CoreReady { url: String, token: String, link: crate::core::Link },
    #[serde(rename = "browser.observe")]
    BrowserObserve { owner: Option<String>, watch: u64 },
    #[serde(rename = "delegation.observe")]
    DelegationObserve { owner: Option<String>, watch: u64 },
    #[serde(rename = "browser.control")]
    BrowserControl { owner:String, watch:u64, id:String, op:crate::remote_tab::browser::Op, target:crate::remote_tab::browser::Envelope, #[serde(skip_serializing_if="Option::is_none")] url:Option<String> },
    #[serde(rename = "surface.open")]
    Open { id: String, query: SurfaceQuery, width: f32, height: f32 },
    #[serde(rename = "surface.browser", rename_all = "camelCase")]
    Browser {
        id: String,
        tab_id: String,
        conversation_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        url: Option<String>,
        width: f32,
        height: f32,
    },
    /// The page's size; `revision` rises with each size or repaint asked, and its word that it
    /// drew names the one it answers.
    #[serde(rename = "surface.size")]
    Size { id: String, width: f32, height: f32, revision: u64 },
    /// A page that should show has shown no frame of its size for a while (surface_watch.rs):
    /// its size again, its window shown and thawed if it should be, its layers said again, a
    /// frame asked for. Not queued behind the page's other messages.
    #[serde(rename = "surface.repaint")]
    Repaint { id: String, width: f32, height: f32, revision: u64 },
    #[serde(rename = "surface.close")]
    Close { id: String },
    /// A known empty browser home is being replaced under the same logical tab.
    #[serde(rename = "surface.close", rename_all = "camelCase")]
    CloseHome { id: String, replace_home: bool },
    #[serde(rename = "surface.input")]
    Input { id: String, event: Value },
    #[serde(rename = "surface.scroll")]
    Scroll { id: String, phase: i32, momentum: i32, dx: f32, dy: f32, x: f32, y: f32,
        #[serde(skip_serializing_if="Option::is_none")] modifiers: Option<Vec<&'static str>> },
    /// A pinch on the trackpad over an app page (pinch.rs): AppKit's magnify again, given to the
    /// page's view, which makes it the page's `wheel` with `ctrlKey`. Phase as a scroll's (began 1,
    /// changed 2, ended 4, cancelled 8); the point in the page's CSS pixels.
    #[serde(rename = "surface.pinch")]
    Pinch { id: String, phase: i32, magnification: f64, x: f32, y: f32 },
    /// A ⌘ or ⌃ chord, with the editing commands Chromium runs if the page does not take it.
    #[serde(rename = "surface.key", rename_all = "camelCase")]
    Key { id: String, key: String, code: String, key_code: u32, modifiers: u32, commands: Vec<&'static str> },
    #[serde(rename = "surface.focus")]
    Focus { id: String, focused: bool },
    /// With a range to replace, the field it is in and the text it held, as the shell knew them:
    /// the page replaces it only if they still hold (shell-input.ts `field.replace`).
    #[serde(rename = "surface.compose")]
    Compose {
        id: String,
        text: String,
        start: usize,
        end: usize,
        #[serde(skip_serializing_if = "Option::is_none")]
        replace: Option<[usize; 2]>,
        #[serde(skip_serializing_if = "Option::is_none")]
        field: Option<i64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        was: Option<String>,
        seq: u64,
    },
    #[serde(rename = "surface.commit")]
    Commit {
        id: String,
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        replace: Option<[usize; 2]>,
        #[serde(skip_serializing_if = "Option::is_none")]
        field: Option<i64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        was: Option<String>,
        seq: u64,
    },
    /// The page's own edit commands, from the Edit menu (app.rs).
    #[serde(rename = "surface.edit")]
    Edit { id: String, action: &'static str },
    #[serde(rename = "surface.caret")]
    Caret {
        id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        composition: Option<Composition>,
    },
    /// A drag over a surface: `enter` (with its data), `over`, `leave`, `drop`.
    #[serde(rename = "surface.drag")]
    Drag {
        id: String,
        phase: &'static str,
        x: f32,
        y: f32,
        #[serde(skip_serializing_if = "Option::is_none")]
        data: Option<DragData>,
        modifiers: u32,
    },
    /// The drag a surface's page started is over; `dropped` on that same page.
    #[serde(rename = "surface.dragEnd")]
    DragEnd { id: String, dropped: bool },
    /// A dragged image's file, to write where the person dropped it.
    #[serde(rename = "surface.save")]
    Save { id: String, url: String, path: String },
    /// The page's own picture, written to `path`, in the held folder whose identity is `folder`
    /// (`<device>:<inode>`, installation.rs `destination`), which the helper checks at the moment it
    /// publishes it; answered by `Captured`.
    #[serde(rename = "surface.capture")]
    Capture { id: String, path: String, folder: String },
    /// The pixels of the agent's pointer hosted over a tab's page (surfaces.rs `pointer_id`), for a
    /// check's picture; answered by `Captured` with `pointer`.
    #[serde(rename = "surface.capturePointer")]
    CapturePointer { id: String, path: String, folder: String },
    #[serde(rename = "surface.zoom")]
    Zoom { id: String, factor: f32 },
    #[serde(rename = "surface.context")]
    Context { id: String, context: Value },
    /// Whether the person can see the window (sight.rs): out of sight, the pages stop.
    #[serde(rename = "shell.sight")]
    Sight { shown: bool },
    /// A Collaudo started in the background, taken over by the person (collaudo.rs): the helper
    /// leaves its background mode (apps/desktop/background.ts). Once.
    #[serde(rename = "app.foreground")]
    Foreground,
    /// Where this page is in the window; repeated on every surface.ready.
    #[serde(rename = "surface.sight")]
    SurfaceSight { id: String, sight: SurfaceSight },
    /// The shell's window, in screen points from the top left, and its backing scale: the
    /// helper keeps the surfaces' windows on the same display, so pages draw at that scale
    /// and that display's rate. `moving`: a live resize or a full-screen change in course, the
    /// deck aside through it (apps/desktop/pip-follow.ts).
    #[serde(rename = "shell.window")]
    Window { x: f32, y: f32, width: f32, height: f32, scale: f32, active: bool, moving: bool },
    /// Where the person sees a surface once it has come to rest, in screen points: its
    /// window goes there, so Chromium's own popups open in place.
    #[serde(rename = "surface.frame")]
    Frame { id: String, x: f32, y: f32, width: f32, height: f32 },
    /// The chat in front, for the browser's pages the helper syncs into the workspace.
    #[serde(rename = "shell.front", rename_all = "camelCase")]
    Front { conversation_id: String },
    #[serde(rename = "browser.action", rename_all = "camelCase")]
    BrowserAction { tab_id: String, action: Value },
    /// The address field's text as the person types it (docs/browser.md, «Suggerimenti nel campo
    /// indirizzo»): the helper ranks the history and answers `surface.suggestions` with the same
    /// `seq`. `held`: ⌫ or Esc took the completion away, none until more is typed. A new tab's
    /// home has no page yet (`tab_id` none): the history alone.
    #[serde(rename = "browser.suggest", rename_all = "camelCase")]
    BrowserSuggest {
        id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        tab_id: Option<String>,
        text: String,
        held: bool,
        seq: u64,
    },
    /// × on a row of the list, or ⇧⌦: a page, or a past search, forgotten.
    #[serde(rename = "browser.forget", rename_all = "camelCase")]
    BrowserForget {
        #[serde(skip_serializing_if = "Option::is_none")]
        tab_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        url: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        query: Option<String>,
    },
    /// «Cancella cronologia di navigazione» from the row's ⋯.
    #[serde(rename = "browser.clearHistory", rename_all = "camelCase")]
    BrowserClearHistory {
        #[serde(skip_serializing_if = "Option::is_none")]
        tab_id: Option<String>,
    },
    /// The window's light or dark and its style's page, well and raised in that mode: Cadrega's
    /// own page for a failed load is drawn in them (`browser_theme`).
    #[serde(rename = "browser.theme")]
    BrowserTheme { theme: Value },
    /// The deck of the agents' pages over the chat in front: the chat, its column in the
    /// window's points (none while it is not shown at rest), what floats over it, whether
    /// its pages already show in the panel (and which page), and the chats started under it
    /// at any depth, whose pages the deck shows too.
    #[serde(rename = "pip.context", rename_all = "camelCase")]
    PipContext { conversation_id: String, area: Option<ShellRect>, obstacles: Vec<ShellRect>, presented: bool, presented_page: Option<String>, chats: Vec<PipChat> },
    /// The native deck (pip/, `CADREGA_NATIVE_PIP`): on, the helper says the deck's cards, pictures,
    /// pointer, dock and size on this socket too. Said again at every `ready`.
    #[serde(rename = "pip.native")]
    PipNative { on: bool },
    /// What the native deck shows now: its front card and every card in view (pip-budget.ts).
    #[serde(rename = "pip.showing")]
    PipShowing { front: Option<String>, ids: Vec<String> },
    /// «Invia alla pillola» from the native deck, or the deck brought back over `show`'s chat.
    #[serde(rename = "pip.dock")]
    PipDock {
        dock: PipDock,
        #[serde(skip_serializing_if = "Option::is_none")]
        show: Option<String>,
    },
    /// The deck resized on the native deck (100 to 400 points).
    #[serde(rename = "pip.size")]
    PipSize { size: f32 },
    /// The shell's window as AppKit's remote token (base64), and the shell's pid: every
    /// surface's page hangs from that window (accessibility.rs).
    #[serde(rename = "shell.accessibility")]
    Accessibility { pid: i32, window: String },
    /// For the checks (`--a11y`), outside the contract: the helper answers it only with
    /// CADREGA_SHELL_CHECK=1, by `CheckResult`.
    #[serde(rename = "check.describe")]
    CheckDescribe {
        #[serde(rename = "ref")]
        reference: u64,
        id: String,
        depth: u32,
    },
    /// A script run in a surface's page, for the checks (`CADREGA_SHELL_EVAL` with `--shot`),
    /// outside the contract as `CheckDescribe` is.
    #[serde(rename = "check.eval")]
    CheckEval {
        #[serde(rename = "ref")]
        reference: u64,
        id: String,
        script: String,
    },
    /// The shielded scene samples the named page through a fixed DOM observation.
    #[serde(rename = "check.p3")]
    CheckP3 { id: String, label: String },
    #[serde(rename = "check.p4-media")]
    CheckMedia { id: String, label: String },
    #[serde(rename = "check.t1-page")]
    CheckRemotePage { id: String, label: String },
    #[serde(rename = "check.t3-page")]
    CheckBrowserPage { id: String, label: String },
    #[serde(rename = "check.t4-bot-page")]
    CheckBotPage { id: String, label: String },
    #[serde(rename = "check.t4-work-page")]
    CheckWorkPage { id: String, label: String },
    /// The applications the chat's "Apri con" offers.
    #[serde(rename = "openers")]
    Openers,
    /// A chat's folder opened with one of them.
    #[serde(rename = "open.with")]
    OpenWith { id: String, path: String },
    /// The paired Computers this window's sidebar hides, by pin (computers_view.rs, its own
    /// presentation): said when that list changes, to each helper that says it is ready, and
    /// after each `computer.show`. Settings › Computer says a hidden one with «Mostra».
    #[serde(rename = "computers.hidden")]
    ComputersHidden { hidden: Vec<String> },
    /// Whether this window lists paired Computers' chats (the single-window switch on and a
    /// Computer paired: computers_view.rs `WindowComputersTold`). Settings › Moveset names its
    /// walk by it.
    #[serde(rename = "window.computers")]
    WindowComputers { paired: bool },
    #[serde(rename = "quit.question", rename_all = "camelCase")]
    QuitQuestion { attempt_id:u64 },
    #[serde(rename = "quit.commit", rename_all = "camelCase")]
    QuitCommit { attempt_id: u64 },
    #[serde(rename = "quit", rename_all = "camelCase")]
    Quit { attempt_id: u64, mode: crate::quit::Mode, #[serde(skip_serializing_if="Vec::is_empty")] check_paths:Vec<crate::quit::SaveFile>, check_key:String, decision_ms: u64, duration_ms:u64, #[serde(skip_serializing_if = "Option::is_none")] release: Option<bool> },
    /// Idle retirement (helper.rs `Line::retire_if_idle`): go if you are still quiescent, after
    /// everything said before this line. Answered by a `Quiescence` with the same `seq`.
    #[serde(rename = "helper.retire.cancel")]
    RetireCancel { seq: u64 },
    #[serde(rename = "helper.retire")]
    Retire { seq: u64 },
}

/// The helper's word on its own background work (`helper.quiescence`, packages/contracts
/// `helperToShellSchema`): read by the helper's reader (helper.rs `read`) and never passed to the
/// window, as the native drafts' answers are not. Without `seq`, a change (a hint for the grace
/// timer); with `seq`, the answer to `ToHelper::Retire` of that number.
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Quiescence {
    pub quiescent: bool,
    #[serde(default)]
    pub seq: Option<u64>,
    #[serde(default)]
    pub reason: Option<String>,
}

impl Quiescence {
    pub const TYPE: &'static str = "helper.quiescence";
}

/// An application "Apri con" offers: its icon a `data:image/png;base64,` URL.
#[derive(Debug, Clone, Deserialize)]
pub struct Opener {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub icon: Option<String>,
}

/// Where a chat's footer is in the composer surface (contracts' `composerBandSchema`): the
/// column's box in the page, the footer's height at its bottom, how far above it its painting
/// reaches, the band at its top, whether something floats over the column, whether a menu or
/// a dialog is open. CSS pixels of the page.
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Band {
    pub conversation: String,
    #[serde(rename = "box")]
    pub area: [f32; 4],
    pub footer: f32,
    pub bleed: f32,
    pub top: f32,
    /// What else lies over the timeline and takes the pointer there (the activity card).
    #[serde(default)]
    pub over: Vec<[f32; 4]>,
    /// How far the column's content is moved sideways, beside the activity panel.
    #[serde(default)]
    pub shift: f32,
    /// How much narrower the column's content is, to fit beside the activity panel.
    #[serde(default)]
    pub narrow: f32,
    pub afloat: bool,
    pub open: bool,
    /// On the floating card, how much of the footer from its bottom is the card (a new chat's
    /// project bar stands above it).
    #[serde(default)]
    pub card: Option<f32>,
}

/// The message `conversation.select` reads the chat from: its record and its turn.
#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct SelectItem {
    pub id: String,
    #[serde(default)]
    pub run: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(tag = "op")]
pub enum RemoteOpen {
    #[serde(rename = "job", rename_all = "camelCase")]
    Job { delegation_id: String },
    #[serde(rename = "child")]
    Child { child: String },
    #[serde(rename = "agents", rename_all = "camelCase")]
    Agents { execution_id: Option<String> },
    #[serde(rename = "browser", rename_all = "camelCase")]
    Browser { id: String, request_id: String },
}

/// What a surface asks of the window.
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "action")]
pub enum Request {
    /// A paired Bot transcript has painted this loaded outcome on its own numbered page.
    #[serde(rename = "chat.presented", rename_all = "camelCase")]
    ChatPresented { conversation_id: String, outcome: u64 },
    #[serde(rename = "OpenChatReference", rename_all = "camelCase")]
    OpenChatReference { #[serde(rename = "ref")] reference: Value, source: String, exposure: u64, request_id: u64 },
    #[serde(rename = "bot.home.select")]
    BotHomeSelect { visit: u64, computer: Value, draft: Option<Value> },
    #[serde(rename = "bot.home.close")]
    BotHomeClose { visit: u64 },
    #[serde(rename = "bot.created", rename_all = "camelCase")]
    BotCreated { visit: u64, create_id: String, chat_id: String },
    #[serde(rename = "browser.presented")]
    BrowserPresented { exposure: u64, presented: Option<crate::remote_tab::browser::Picture> },
    #[serde(rename = "remote.panel")]
    RemotePanel { owner: String, exposure: u64, source: Option<String>, #[serde(flatten)] op: RemoteOpen },
    #[serde(rename = "conversation.select", rename_all = "camelCase")]
    Select {
        conversation_id: String,
        /// A message to read the chat from (the Widget panel's «Vai alla chat»): the native
        /// timeline scrolls to its block, reaching its turn page by page.
        #[serde(default)]
        item: Option<SelectItem>,
    },
    #[serde(rename = "conversation.created", rename_all = "camelCase")]
    Created {
        conversation_id: String,
        #[serde(default)]
        visit: Option<u64>,
        /// The new chat's page it was written in ("new", "new:<n>"); none from an older page.
        #[serde(default)]
        draft: Option<String>,
    },
    /// The launcher's «Lavora in»: a new chat on this Mac (no `computer`) or on a paired Computer
    /// (`Shell::chat_new`).
    #[serde(rename = "chat.new")]
    ChatNew {
        #[serde(default)]
        computer: Option<String>,
        #[serde(default)]
        draft: Option<String>,
        #[serde(default)]
        visit: Option<u64>,
    },
    #[serde(rename = "launcher.folder")]
    LauncherFolder { draft: String, visit: u64, folder: crate::launcher::Folder },
    #[serde(rename = "settings.open")]
    Settings { section: Option<String> },
    #[serde(rename = "settings.close")]
    SettingsClose,
    #[serde(rename = "overlay.open")]
    OverlayOpen { kind: String, args: Option<Value> },
    #[serde(rename = "artifact.preview")]
    ArtifactPreview { active: bool },
    #[serde(rename = "artifact.prepareViewer")]
    ArtifactPrepareViewer,
    /// The overlay's layer done: the one it names (`layer`, as the shell gave it in the overlay's
    /// context), so a close of a layer replaced since does not take the new one.
    #[serde(rename = "overlay.close")]
    OverlayClose {
        #[serde(default)]
        layer: Option<u64>,
    },
    /// An address for the browser tab in front (a page chosen in the history).
    #[serde(rename = "browser.go")]
    BrowserGo { url: String },
    #[serde(rename = "shortcut")]
    Shortcut { key: String, meta: bool, shift: bool, alt: bool, ctrl: bool },
    /// A click on nothing in the page (surfaces/emptyClick.ts): the Panoramica opens.
    #[serde(rename = "empty.click")]
    EmptyClick,
    /// Something of the page's own (a menu, a dialog) is open over it: the notch makes way.
    #[serde(rename = "occluded")]
    Occluded { occluded: bool },
    /// What scrolls sideways in the page, in its CSS pixels: there two fingers sideways are
    /// the page's, not the moveset's.
    #[serde(rename = "scrollers")]
    Scrollers { rects: Vec<[f32; 4]> },
    /// What floats over the chat (the activity panel), in the page's CSS pixels: the deck keeps clear of it.
    #[serde(rename = "obstacles")]
    Obstacles { rects: Vec<[f32; 4]> },
    /// Where the floating chat's composer begins, from the page's bottom.
    #[serde(rename = "composer")]
    Composer { height: f32 },
    /// The activity summary's popover: its card's height, or closed (panel/activity.rs).
    #[serde(rename = "activity")]
    Activity { height: Option<f32>, opened: Option<u64> },
    /// The notch's outline in its page, or nothing shown (notch.rs).
    #[serde(rename = "notch")]
    Notch { shape: Option<[f32; 4]>, revision: Option<u64> },
    /// Voce & Chiamate 3.5 (call.rs): where the call's page takes the pointer, in its points;
    /// none, clicked through everywhere.
    #[serde(rename = "call.takes")]
    CallTakes { #[serde(default)] rects: Vec<[f32; 4]> },
    /// The call's page says its call: on or not, its phase, its chat and call, whether its pill
    /// is docked, and what failed.
    #[serde(rename = "call.state", rename_all = "camelCase")]
    CallState {
        #[serde(default)]
        active: bool,
        #[serde(default)]
        phase: Option<String>,
        #[serde(default)]
        conversation_id: Option<String>,
        #[serde(default)]
        call_id: Option<String>,
        #[serde(default)]
        docked: Option<bool>,
        #[serde(default)]
        error: Option<String>,
    },
    /// The Voce tab of a chat's panel on a call (`voice.open`).
    #[serde(rename = "call.openPanel", rename_all = "camelCase")]
    CallOpenPanel {
        conversation_id: String,
        #[serde(default)]
        call_id: Option<String>,
        #[serde(default)]
        mode: Option<String>,
    },
    /// A call's chat in front.
    #[serde(rename = "call.openChat", rename_all = "camelCase")]
    CallOpenChat { conversation_id: String },
    /// Wake the dormant window-wide Call surface (`/?surface=call`) from another surface (e.g. Bot panel).
    #[serde(rename = "call.wake")]
    CallWake,
    /// An island's height for a generation of its context (timeline/islands.rs).
    #[serde(rename = "island.size")]
    IslandSize { generation: u64, height: f32 },
    /// An island shows its part, painted: the list stops drawing what stood in for it.
    #[serde(rename = "island.shown")]
    IslandShown,
    /// The diff island's preview, where it shows in the page, or none (timeline/islands.rs).
    #[serde(rename = "island.box")]
    IslandBox { rect: Option<[f32; 4]> },
    /// An island's boxes that scroll up and down, with whether each can go further up and down.
    #[serde(rename = "island.scrollers")]
    IslandScrollers { list: Vec<(f32, f32, f32, f32, bool, bool)> },
    /// The edit island's editor closed: sent or let go.
    #[serde(rename = "island.closed")]
    IslandClosed { sent: bool },
    #[serde(rename = "composer.chosen")]
    FieldChosen {
        seq: u64,
        chat: String,
        #[serde(default, deserialize_with = "field_focus")]
        focused: Option<bool>,
    },
    /// The composer surface's footers as laid out for a generation of its context (column.rs).
    #[serde(rename = "footer")]
    Footer { generation: u64, chats: Vec<Band> },
    /// A Bot's panel open or closed, at a width; `saved` is what the page found kept.
    #[serde(rename = "bot.panel")]
    BotPanel { open: bool, width: f32, saved: bool },
    /// A card of the deck: its chat in front and its page in the panel; with `place` (a page a
    /// chat started under the one in front drives), the page moves to `place`'s panel instead
    /// and that chat stays in front.
    #[serde(rename = "page.show", rename_all = "camelCase")]
    PageShow {
        conversation_id: String,
        page_id: String,
        #[serde(default)]
        place: Option<String>,
    },
    /// A file of a chat's folder, in a File tab of the chat in front.
    #[serde(rename = "file.open")]
    FileOpen { cwd: String, path: String },
    /// Asked from outside the window: it comes in front.
    #[serde(rename = "window.show")]
    WindowShow,
    #[serde(other)]
    Unknown,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "type")]
pub enum FromHelper {
    #[serde(rename = "quit.state", rename_all = "camelCase")]
    QuitState { attempt_id: u64, #[serde(default)] pages: Vec<crate::quit::Entry>, #[serde(default)] stalled:bool, state: crate::quit::State, entries: Vec<crate::quit::Entry>, #[serde(default)] confirmed: bool },
    #[serde(rename = "quit.committed", rename_all = "camelCase")]
    QuitCommitted { attempt_id: u64, accepted: bool, entries: Vec<crate::quit::Entry> },
    #[serde(rename = "quit.sealed", rename_all = "camelCase")]
    QuitSealed { attempt_id:u64, page:crate::quit::Entry, entries:Vec<crate::quit::Entry> },
    #[serde(rename = "quit.request")]
    QuitRequest,
    #[serde(rename = "quit.inventory")]
    QuitInventory { #[serde(default)] pages: Vec<crate::quit::Entry>, entries: Vec<crate::quit::Entry>, evidence: Option<crate::quit::Evidence> },
    #[serde(rename = "ready")]
    Ready { url: String, token: String },
    #[serde(rename = "openers")]
    Openers { openers: Vec<Opener> },
    #[serde(rename = "delegation.rows")]
    DelegationRows { owner: String, watch: u64, revision: u64, rows: Vec<serde_json::Value> },
    #[serde(rename = "browser.tabs")]
    BrowserTabs { owner: String, watch: u64, revision: u64, access:crate::remote_tab::browser::Access, rows: Vec<crate::remote_tab::browser::Row> },
    #[serde(rename = "browser.state")]
    BrowserState { owner:String, watch:u64, revision:u64, id:String, #[serde(flatten)] state:crate::remote_tab::browser::PageState },
    #[serde(rename = "browser.refused")]
    BrowserRefused { owner:String, watch:u64, id:String, op:crate::remote_tab::browser::Op, reason:String },
    #[serde(rename = "surface.layers", rename_all = "camelCase")]
    Layers { id: String, context_id: u32 },
    #[serde(rename = "surface.ready")]
    SurfaceReady { id: String },
    /// The page drew at a size (its units, as `surface.size` said it), two frames after the
    /// size reached it, with its own ground (RGBA, 0 to 1; none for a clear page). `loading`:
    /// a page still loading, which could not be checked.
    #[serde(rename = "surface.drawn")]
    Drawn {
        id: String,
        width: f32,
        height: f32,
        #[serde(default)]
        ground: Option<[f32; 4]>,
        #[serde(default)]
        loading: bool,
        /// The state it drew: the epoch and the revision of the request it answers.
        #[serde(default)]
        epoch: u64,
        #[serde(default)]
        revision: u64,
    },
    /// A message for a surface waited long behind another on the helper's queue for it.
    #[serde(rename = "surface.held")]
    Held { id: String, ms: f32 },
    /// A state of a surface's that should never last, as the helper saw it (the tags of three
    /// Returns reserved, none ended): the traces go to the log.
    #[serde(rename = "surface.anomaly")]
    Anomaly { id: String, what: String },
    /// A press or a command key (Return, Escape, a shortcut, an Edit menu command) for a page was
    /// not delivered: it was made for a state the page is no longer in. Typed text never is.
    #[serde(rename = "surface.dropped")]
    Dropped { id: String, gesture: String, #[serde(flatten)] band: ComposerReply },
    #[serde(rename = "surface.gone")]
    Gone { id: String, reason: String },
    /// A page an agent showed that the shell closed is gone, its window destroyed: `surface` is
    /// its id with the generation it was opened under (timeline/islands.rs `Pages`).
    #[serde(rename = "surface.closed")]
    Closed { surface: String },
    /// A surface the shell closed stays open: its page has edits it could not write and the
    /// person kept them.
    #[serde(rename = "surface.kept")]
    Kept { id: String },
    #[serde(rename = "surface.cursor")]
    Cursor { id: String, cursor: String },
    #[serde(rename = "surface.caret", rename_all = "camelCase")]
    Caret {
        id: String,
        rect: Option<[f32; 4]>,
        #[serde(default)]
        chars: Vec<[f32; 4]>,
        #[serde(flatten)]
        band: ComposerReply,
        browser_target: Option<crate::remote_tab::browser::Envelope>,
    },
    /// The field being written in changed, or none is; `seq`, the shell's last edit it had.
    #[serde(rename = "surface.field", rename_all = "camelCase")]
    Field {
        id: String,
        seq: u64,
        field: Option<Field>,
        #[serde(flatten)]
        band: ComposerReply,
        browser_target: Option<crate::remote_tab::browser::Envelope>,
    },
    #[serde(rename = "surface.dropEffect")]
    DropEffect { id: String, effect: String },
    /// The page started a drag, for the shell to carry.
    #[serde(rename = "surface.dragStart")]
    DragStart { id: String, data: DragData, at: [f32; 2], image: Option<DragImage> },
    #[serde(rename = "surface.saved")]
    Saved { path: String, ok: bool },
    #[serde(rename = "surface.captured")]
    Captured {
        id: String,
        path: String,
        ok: bool,
        /// The pointer's layer over the surface (`CapturePointer`), not its page.
        #[serde(default)]
        pointer: bool,
        /// The picture's identity as the helper published it (`<device>:<inode>`): what removes it
        /// later removes it only if it is still that file (installation.rs `remove_held_file`).
        #[serde(default)]
        identity: Option<String>,
    },
    /// A surface's page as AppKit's remote token (base64), and the pid that owns it.
    #[serde(rename = "surface.accessibility")]
    Accessibility { id: String, token: String, pid: i32 },
    /// What a check asked (`ToHelper::CheckDescribe`).
    #[serde(rename = "check.result")]
    CheckResult {
        #[serde(rename = "ref")]
        reference: u64,
        value: Option<Value>,
        error: Option<String>,
    },
    #[serde(rename = "surface.page", rename_all = "camelCase")]
    Page {
        id: String,
        title: String,
        url: String,
        can_go_back: bool,
        can_go_forward: bool,
        loading: bool,
        #[serde(default)]
        favicon: Option<String>,
        #[serde(default)]
        controlled: bool,
        /// The person holds the page for a moment (docs/browser.md, «Cursore dell'agente e
        /// takeover»): until when it goes back to the agent, or while a field of theirs keeps it.
        #[serde(default)]
        held: Option<Held>,
        /// The person took the page: «⋯ → Restituisci all'agente» gives it back.
        #[serde(default)]
        taken_over: bool,
        /// The person put the page in the picture-in-picture («Mostra nel Picture-in-Picture»).
        #[serde(default)]
        pinned: bool,
        /// A video plays in it: «Video in PiP» floats it in Chromium's own window.
        #[serde(default)]
        video: bool,
        /// A word for the person about their command on the page, for a few seconds («Il video
        /// non c'è più»): the row says it where it says the hold.
        #[serde(default)]
        notice: Option<String>,
        /// The page did not load: Cadrega's own page is in the tab (docs/browser.md, «Pagina di
        /// errore»). The row says its title at the field's right, and the field keeps what was typed.
        #[serde(default)]
        failure: Option<PageFailure>,
    },
    /// The suggestions for the address field's text of the `browser.suggest` with this `seq`.
    #[serde(rename = "surface.suggestions")]
    Suggestions { id: String, seq: u64, completion: String, rows: Vec<crate::panel::omnibox::OmniRow> },
    /// Layers to host over a browser surface's page, inside its clip (0: none): the agent's
    /// pointer, drawn by the helper in a window the size of the tab's (apps/desktop/shell-cursor.ts).
    #[serde(rename = "surface.overlay", rename_all = "camelCase")]
    Overlay { id: String, context_id: u32 },
    /// The browser pages the agent is on now, by page id: their tabs show its mark
    /// (packages/browser/src/presence.ts), whether they have a surface or not.
    #[serde(rename = "browser.agent")]
    Agent { pages: Vec<String> },
    #[serde(rename = "shell.request")]
    Request { from: String, request: Request },
    /// A pairing may have been saved or removed here (Settings › Computer): the pairings are read
    /// again from the files (broker/).
    #[serde(rename = "computers.changed")]
    ComputersChanged,
    /// Settings › Computer's «Dimentica» about to begin: that Computer's helper and client here close
    /// and its window held lets go first (computer_helpers.rs `computer_release`).
    #[serde(rename = "computer.release")]
    ComputerRelease { computer: String },
    /// That «Dimentica» has ended, done or not: that Computer's mark «being forgotten» goes
    /// (computer_helpers.rs `Computers::ended_forgetting`), and that Computer's alone.
    #[serde(rename = "computer.release.end")]
    ComputerReleaseEnd { computer: String },
    /// Settings › Computer's «Mostra» on a Computer hidden from the sidebar: listed and walked
    /// again (computers_view.rs). The shell reads the pin, and a text that is none is nothing.
    #[serde(rename = "computer.show")]
    ComputerShow { computer: String },
    /// The native deck's whole state (`pip.native` on): dock, size, cards in the helper's order
    /// (their pictures follow as `pip.card`), where the agent's pointer shows now.
    #[serde(rename = "pip.state")]
    PipState { dock: PipDock, size: f32, cards: Vec<PipCardMeta>, cursors: Vec<PipCursor> },
    /// A card came or changed; `image` (base64 JPEG) only with a `rev` the shell has not had.
    #[serde(rename = "pip.card")]
    PipCard {
        card: PipCardMeta,
        #[serde(default)]
        image: Option<String>,
    },
    /// A card left: its picture goes too.
    #[serde(rename = "pip.drop")]
    PipDrop { id: String },
    /// The agent's pointer moved, showed or went on a page.
    #[serde(rename = "pip.cursor")]
    PipCursor(PipCursor),
    /// The deck went to the pill or came back.
    #[serde(rename = "pip.dock")]
    PipDock { dock: PipDock },
    /// The deck's size changed.
    #[serde(rename = "pip.size")]
    PipSize { size: f32 },
    #[serde(other)]
    Unknown,
}

/// A load that failed, as the row says it.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct PageFailure {
    /// «Sito non trovato».
    pub title: String,
    /// One line of what to do.
    pub line: String,
    /// "page": the words are on the page, the row says the title; "row": the page shows the mark
    /// alone, and the row says the line too, with «Riprova» and «Cerca».
    pub words: String,
    /// What the person typed, when the address came from the field.
    #[serde(default)]
    pub typed: Option<String>,
    pub url: String,
    /// «Riprova» and «Cerca» make sense.
    #[serde(default)]
    pub retry: bool,
    #[serde(default)]
    pub search: bool,
}

/// A page the person holds: `until` in milliseconds since the epoch, when it goes back to the
/// agent if they do nothing more; `field`, a field of theirs with text keeps it until they leave it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
pub struct Held {
    pub until: f64,
    #[serde(default)]
    pub field: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_composers_replies_share_the_pages_fixture() {
        let f: Value = serde_json::from_str(include_str!("../../../packages/contracts/src/fixtures/computer-jobs/composer-replies.json")).unwrap();
        for case in f["valid"].as_array().unwrap() {
            let message: FromHelper = serde_json::from_value(case.clone()).unwrap();
            let band = match message {
                FromHelper::Field { band, .. } | FromHelper::Caret { band, .. } | FromHelper::Dropped { band, .. } => band,
                _ => panic!("not an input reply"),
            };
            assert_eq!((band.chat.as_deref(), band.band_generation), (case["chat"].as_str(), case["bandGeneration"].as_u64()));
        }
        for case in f["invalid"].as_array().unwrap() { assert!(serde_json::from_value::<FromHelper>(case.clone()).is_err()); }
    }

    #[test]
    fn only_an_explicit_boolean_confirms_the_field() {
        use serde_json::json;
        for answer in [None, Some(Value::Null), Some(json!("true")), Some(json!(1)), Some(json!({})),
                       Some(json!(false)), Some(json!(true))] {
            let mut message = json!({"action":"composer.chosen","seq":1,"chat":"synthetic"});
            if let Some(value) = &answer { message["focused"] = value.clone(); }
            let request: Request = serde_json::from_value(message).unwrap();
            assert_eq!(matches!(request, Request::FieldChosen { focused: Some(true), .. }), answer == Some(json!(true)));
        }
    }
    /// Voce & Chiamate 3.5: the call layer opens as `?surface=call`, and its page's four words
    /// read as the shared protocol writes them.
    #[test]
    fn the_call_surface_and_its_words_match_the_protocol() {
        use serde_json::json;
        let open = serde_json::to_value(ToHelper::Open { id: "call".into(), query: SurfaceQuery::Call, width: 1200., height: 800. }).unwrap();
        assert_eq!(open["query"], json!({ "surface": "call" }));
        let read = |v: Value| serde_json::from_value::<Request>(v).unwrap();
        assert!(matches!(read(json!({ "action": "call.takes", "rects": [[1, 2, 3, 4]] })), Request::CallTakes { rects } if rects == vec![[1., 2., 3., 4.]]));
        assert!(matches!(read(json!({ "action": "call.takes", "rects": [] })), Request::CallTakes { rects } if rects.is_empty()));
        let state = read(json!({ "action": "call.state", "active": false, "phase": "failed", "conversationId": "a", "callId": null, "docked": true, "error": "Microfono negato" }));
        assert!(matches!(state, Request::CallState { active: false, phase: Some(p), conversation_id: Some(c), call_id: None, docked: Some(true), error: Some(_) } if p == "failed" && c == "a"));
        assert!(matches!(read(json!({ "action": "call.state", "active": true })), Request::CallState { active: true, .. }));
        assert!(matches!(read(json!({ "action": "call.openPanel", "conversationId": "a", "callId": "k", "mode": "transcript" })), Request::CallOpenPanel { mode: Some(m), .. } if m == "transcript"));
        assert!(matches!(read(json!({ "action": "call.openPanel", "conversationId": "a" })), Request::CallOpenPanel { call_id: None, mode: None, .. }));
        assert!(matches!(read(json!({ "action": "call.openChat", "conversationId": "a" })), Request::CallOpenChat { .. }));
        assert!(matches!(read(json!({ "action": "call.wake" })), Request::CallWake));
    }

    #[test]
    fn messages_match_the_contract() {
        let open = serde_json::to_value(ToHelper::Open { id: "chat:a".into(), query: SurfaceQuery::Chat { conversation: "a".into() }, width: 800., height: 600. }).unwrap();
        assert_eq!(open, serde_json::json!({ "type": "surface.open", "id": "chat:a", "query": { "surface": "chat", "conversation": "a" }, "width": 800.0, "height": 600.0 }));
        let browser = serde_json::to_value(ToHelper::Browser { id: "tab:t".into(), tab_id: "t".into(), conversation_id: "a".into(), url: None, width: 1., height: 1. }).unwrap();
        assert_eq!(browser["tabId"], "t");
        let layers: FromHelper = serde_json::from_str(r#"{"type":"surface.layers","id":"chat:a","contextId":42}"#).unwrap();
        assert!(matches!(layers, FromHelper::Layers { context_id: 42, .. }));
        let drawn: FromHelper = serde_json::from_str(r#"{"type":"surface.drawn","id":"tab:t","width":640,"height":480,"ground":[1,1,1,1],"epoch":3,"revision":7}"#).unwrap();
        assert!(matches!(drawn, FromHelper::Drawn { width: 640., ground: Some([1., 1., 1., 1.]), loading: false, epoch: 3, revision: 7, .. }));
        let dropped: FromHelper = serde_json::from_str(r#"{"type":"surface.dropped","id":"overlay","gesture":"key"}"#).unwrap();
        assert!(matches!(dropped, FromHelper::Dropped { .. }));
        let loading: FromHelper = serde_json::from_str(r#"{"type":"surface.drawn","id":"tab:t","width":640,"height":480,"loading":true}"#).unwrap();
        assert!(matches!(loading, FromHelper::Drawn { ground: None, loading: true, .. }));
        let held: FromHelper = serde_json::from_str(r#"{"type":"surface.held","id":"composer","ms":2000}"#).unwrap();
        assert!(matches!(held, FromHelper::Held { .. }));
        let repaint = serde_json::to_value(ToHelper::Repaint { id: "overlay".into(), width: 1450., height: 950., revision: 4 }).unwrap();
        assert_eq!(repaint, serde_json::json!({ "type": "surface.repaint", "id": "overlay", "width": 1450.0, "height": 950.0, "revision": 4 }));
        let request: FromHelper = serde_json::from_str(r#"{"type":"shell.request","from":"chat:a","request":{"action":"conversation.select","conversationId":"b"}}"#).unwrap();
        assert!(matches!(request, FromHelper::Request { request: Request::Select { item: None, .. }, .. }));
        // «Vai alla chat» from the Widget panel: the message and its turn come along.
        let at: FromHelper = serde_json::from_str(r#"{"type":"shell.request","from":"overlay","request":{"action":"conversation.select","conversationId":"b","item":{"id":"i1","run":"r1"}}}"#).unwrap();
        let FromHelper::Request { request: Request::Select { conversation_id, item }, .. } = at else { panic!("not a select") };
        assert_eq!((conversation_id.as_str(), item), ("b", Some(SelectItem { id: "i1".into(), run: Some("r1".into()) })));
        let core = serde_json::to_value(ToHelper::CoreReady {
            url: "http://127.0.0.1:1".into(),
            token: "t".into(),
            link: crate::core::Link { path: "/tmp/c.sock".into(), token: "l".into() },
        })
        .unwrap();
        assert_eq!(core, serde_json::json!({ "type": "core.ready", "url": "http://127.0.0.1:1", "token": "t", "link": { "path": "/tmp/c.sock", "token": "l" } }));
        let compose = serde_json::to_value(ToHelper::Compose { id: "chat:a".into(), text: "日本".into(), start: 2, end: 2, replace: Some([3, 5]), field: None, was: None, seq: 7 }).unwrap();
        assert_eq!(compose, serde_json::json!({ "type": "surface.compose", "id": "chat:a", "text": "日本", "start": 2, "end": 2, "replace": [3, 5], "seq": 7 }));
        let drag = serde_json::to_value(ToHelper::Drag {
            id: "chat:a".into(),
            phase: "enter",
            x: 1.,
            y: 2.,
            data: Some(DragData { items: vec![], files: vec!["/tmp/a.txt".into()], drag_operations_mask: 1 }),
            modifiers: 0,
        })
        .unwrap();
        assert_eq!(drag["data"], serde_json::json!({ "items": [], "files": ["/tmp/a.txt"], "dragOperationsMask": 1 }));
        let started: FromHelper = serde_json::from_str(
            r#"{"type":"surface.dragStart","id":"tab:t","data":{"items":[{"mimeType":"text/uri-list","data":"https://example.com/","title":"Example"},{"mimeType":"text/html","data":"<a>","baseURL":"https://example.com/"}],"dragOperationsMask":-1},"at":[3,4]}"#,
        )
        .unwrap();
        let FromHelper::DragStart { data, image: None, .. } = started else { panic!("{started:?}") };
        assert_eq!(data.item("text/uri-list").and_then(|i| i.title.as_deref()), Some("Example"));
        assert_eq!(data.item("text/html").and_then(|i| i.base_url.as_deref()), Some("https://example.com/"));
        let field: FromHelper = serde_json::from_str(
            r#"{"type":"surface.field","id":"chat:a","seq":3,"field":{"element":1,"text":"ab","offset":0,"start":1,"end":2,"backward":false,"caret":null}}"#,
        )
        .unwrap();
        assert!(matches!(field, FromHelper::Field { seq: 3, field: Some(Field { start: 1, end: 2, .. }), .. }));
        let caret: FromHelper = serde_json::from_str(r#"{"type":"surface.caret","id":"chat:a","rect":[1,2,3,4]}"#).unwrap();
        assert!(matches!(caret, FromHelper::Caret { chars, .. } if chars.is_empty()));
        let bot = serde_json::to_value(SurfaceQuery::Bot { conversation: "b".into() }).unwrap();
        assert_eq!(bot, serde_json::json!({ "surface": "bot", "conversation": "b" }));
        let panel: FromHelper = serde_json::from_str(r#"{"type":"shell.request","from":"bot:b","request":{"action":"bot.panel","open":true,"width":360,"saved":true}}"#).unwrap();
        assert!(matches!(panel, FromHelper::Request { request: Request::BotPanel { open: true, saved: true, .. }, .. }));
        let shown: FromHelper = serde_json::from_str(r#"{"type":"shell.request","from":"pip","request":{"action":"page.show","conversationId":"c","pageId":"p"}}"#).unwrap();
        assert!(matches!(shown, FromHelper::Request { request: Request::PageShow { .. }, .. }));
        let placed: FromHelper = serde_json::from_str(r#"{"type":"shell.request","from":"pip","request":{"action":"page.show","conversationId":"kid","pageId":"p","place":"c"}}"#).unwrap();
        assert!(matches!(placed, FromHelper::Request { request: Request::PageShow { place: Some(ref p), .. }, .. } if p == "c"));
        let chats = vec![PipChat { id: "kid".into(), title: "Test".into(), provider: "demo".into(), depth: 0 }];
        let pip = serde_json::to_value(ToHelper::PipContext { conversation_id: "c".into(), area: Some(ShellRect { x: 1., y: 2., width: 3., height: 4. }), obstacles: vec![], presented: true, presented_page: Some("p".into()), chats }).unwrap();
        assert_eq!(
            pip,
            serde_json::json!({ "type": "pip.context", "conversationId": "c", "area": { "x": 1.0, "y": 2.0, "width": 3.0, "height": 4.0 }, "obstacles": [], "presented": true, "presentedPage": "p", "chats": [{ "id": "kid", "title": "Test", "provider": "demo", "depth": 0 }] })
        );
        let accessible: FromHelper = serde_json::from_str(r#"{"type":"surface.accessibility","id":"chat:a","token":"AAAA","pid":42}"#).unwrap();
        assert!(matches!(accessible, FromHelper::Accessibility { pid: 42, .. }));
        let window = serde_json::to_value(ToHelper::Accessibility { pid: 7, window: "AAAA".into() }).unwrap();
        assert_eq!(window, serde_json::json!({ "type": "shell.accessibility", "pid": 7, "window": "AAAA" }));
        let composer = serde_json::to_value(SurfaceQuery::Composer).unwrap();
        assert_eq!(composer, serde_json::json!({ "surface": "composer" }));
        let footer: FromHelper = serde_json::from_str(
            r#"{"type":"shell.request","from":"composer","request":{"action":"footer","generation":4,"chats":[{"conversation":"c","box":[0,900,700,850],"footer":140,"bleed":32,"top":0,"afloat":false,"open":true}]}}"#,
        )
        .unwrap();
        let FromHelper::Request { request: Request::Footer { generation: 4, chats }, .. } = footer else { panic!("{footer:?}") };
        assert_eq!((chats[0].area, chats[0].footer, chats[0].open), ([0., 900., 700., 850.], 140., true));
        let unknown: FromHelper = serde_json::from_str(r#"{"type":"surface.something"}"#).unwrap();
        assert!(matches!(unknown, FromHelper::Unknown));
        // The quiescence line is the reader's own: as a window message it is nothing.
        let quiescence = serde_json::json!({"type":"helper.quiescence","quiescent":true,"seq":3,"reason":"x"});
        assert!(matches!(serde_json::from_value::<FromHelper>(quiescence.clone()).unwrap(), FromHelper::Unknown));
        assert_eq!(serde_json::from_value::<Quiescence>(quiescence).unwrap(), Quiescence { quiescent: true, seq: Some(3), reason: Some("x".into()) });
        assert_eq!(serde_json::from_str::<Quiescence>(r#"{"type":"helper.quiescence","quiescent":false}"#).unwrap(), Quiescence { quiescent: false, seq: None, reason: None });
        assert_eq!(serde_json::to_value(ToHelper::Retire { seq: 7 }).unwrap(), serde_json::json!({"type":"helper.retire","seq":7}));
        let changed: FromHelper = serde_json::from_str(r#"{"type":"computers.changed"}"#).unwrap();
        assert!(matches!(changed, FromHelper::ComputersChanged));
        let release: FromHelper = serde_json::from_str(&format!(r#"{{"type":"computer.release","computer":"{}"}}"#, "A".repeat(43))).unwrap();
        assert!(matches!(&release, FromHelper::ComputerRelease { computer } if crate::front::Pin::new(computer).is_some()));
        let ended: FromHelper = serde_json::from_str(&format!(r#"{{"type":"computer.release.end","computer":"{}"}}"#, "A".repeat(43))).unwrap();
        assert!(matches!(&ended, FromHelper::ComputerReleaseEnd { computer } if crate::front::Pin::new(computer).is_some()));
        let pin = "A".repeat(43);
        let show: FromHelper = serde_json::from_str(&format!(r#"{{"type":"computer.show","computer":"{pin}"}}"#)).unwrap();
        assert!(matches!(&show, FromHelper::ComputerShow { computer } if crate::front::Pin::new(computer).is_some()));
        // Without its Computer it is no message; a text that is no pin is read as nothing to show.
        assert!(serde_json::from_str::<FromHelper>(r#"{"type":"computer.show"}"#).is_err());
        let FromHelper::ComputerShow { computer } = serde_json::from_str(r#"{"type":"computer.show","computer":"Mac-mini"}"#).unwrap() else { panic!() };
        assert!(crate::front::Pin::new(&computer).is_none());
    }

    /// The native deck's wire (packages/contracts shell.ts, `pip.*`): what the shell says, as the
    /// helper's schemas read it; what the helper says, as the shell reads it.
    #[test]
    fn the_native_decks_messages_match_the_contract() {
        use serde_json::json;
        assert_eq!(serde_json::to_value(ToHelper::PipNative { on: true }).unwrap(), json!({ "type": "pip.native", "on": true }));
        let showing = ToHelper::PipShowing { front: Some("p1".into()), ids: vec!["p1".into(), "p2".into()] };
        assert_eq!(serde_json::to_value(showing).unwrap(), json!({ "type": "pip.showing", "front": "p1", "ids": ["p1", "p2"] }));
        assert_eq!(serde_json::to_value(ToHelper::PipShowing { front: None, ids: vec![] }).unwrap(), json!({ "type": "pip.showing", "front": null, "ids": [] }));
        assert_eq!(serde_json::to_value(ToHelper::PipDock { dock: PipDock::Pill, show: None }).unwrap(), json!({ "type": "pip.dock", "dock": "pill" }));
        assert_eq!(serde_json::to_value(ToHelper::PipDock { dock: PipDock::App, show: Some("c".into()) }).unwrap(), json!({ "type": "pip.dock", "dock": "app", "show": "c" }));
        assert_eq!(serde_json::to_value(ToHelper::PipSize { size: 250. }).unwrap(), json!({ "type": "pip.size", "size": 250.0 }));

        let card = json!({ "id": "p1", "conversationId": "c", "title": "T", "url": "https://a.test/", "width": 800.0, "height": 500.0, "at": 1700000000000.0, "active": 1700000000001.0, "rev": 7,
            "held": { "until": 1700000004000.0 }, "takenOver": true, "frame": { "width": 1280.0, "height": 800.0 }, "pinned": true, "video": true, "notice": "Il video non c'è più" });
        let FromHelper::PipCard { card: meta, image } = serde_json::from_value(json!({ "type": "pip.card", "card": card, "image": "AAAA" })).unwrap() else { panic!() };
        assert_eq!((meta.rev, meta.width, meta.at, image.as_deref()), (7, 800., 1700000000000., Some("AAAA")));
        assert_eq!((meta.held, meta.taken_over, meta.pinned, meta.video), (Some(PipHeld { until: 1700000004000., field: false }), true, true, true));
        assert_eq!((meta.frame, meta.notice.as_deref()), (Some(PipFrame { width: 1280., height: 800. }), Some("Il video non c'è più")));
        // Written back, it is the same card: the shell's tests speak the helper's words.
        assert_eq!(serde_json::to_value(&meta).unwrap(), card);
        // The marks alone: no picture, the optional marks absent.
        let bare = json!({ "id": "p1", "conversationId": "c", "title": "T", "url": "u", "width": 1, "height": 1, "at": 0, "active": 0, "rev": 0 });
        let FromHelper::PipCard { card: meta, image: None } = serde_json::from_value(json!({ "type": "pip.card", "card": bare })).unwrap() else { panic!() };
        assert!(meta.held.is_none() && !meta.pinned && meta.frame.is_none());
        // Without its number a card is no card.
        assert!(serde_json::from_value::<FromHelper>(json!({ "type": "pip.card", "card": { "id": "p1", "conversationId": "c", "title": "T", "url": "u", "width": 1, "height": 1, "at": 0, "active": 0 } })).is_err());

        let pointer = json!({ "tabId": "p1", "kind": "hide", "x": 1.5, "y": 2, "animate": false, "flight": true, "frame": { "width": 800, "height": 500 }, "at": 12.0 });
        let mut said = pointer.clone();
        said["type"] = "pip.cursor".into();
        let FromHelper::PipCursor(cursor) = serde_json::from_value(said).unwrap() else { panic!() };
        assert_eq!((cursor.tab_id.as_str(), cursor.kind, cursor.x, cursor.flight, cursor.at), ("p1", PipCursorKind::Hide, 1.5, true, Some(12.)));
        let state = json!({ "type": "pip.state", "dock": "pill", "size": 320, "cards": [bare], "cursors": [pointer] });
        let FromHelper::PipState { dock, size, cards, cursors } = serde_json::from_value(state).unwrap() else { panic!() };
        assert_eq!((dock, size, cards.len(), cursors.len()), (PipDock::Pill, 320., 1, 1));
        assert!(matches!(serde_json::from_value(json!({ "type": "pip.drop", "id": "p1" })).unwrap(), FromHelper::PipDrop { id } if id == "p1"));
        assert!(matches!(serde_json::from_value(json!({ "type": "pip.dock", "dock": "app" })).unwrap(), FromHelper::PipDock { dock: PipDock::App }));
        assert!(matches!(serde_json::from_value(json!({ "type": "pip.size", "size": 100 })).unwrap(), FromHelper::PipSize { size } if size == 100.));
        assert!(serde_json::from_value::<FromHelper>(json!({ "type": "pip.dock", "dock": "window" })).is_err());
        // The deck's context is what it always was (deck.rs `tell_deck`).
        let pip = serde_json::to_value(ToHelper::PipContext { conversation_id: "c".into(), area: None, obstacles: vec![], presented: false, presented_page: None, chats: vec![] }).unwrap();
        assert_eq!(pip, json!({ "type": "pip.context", "conversationId": "c", "area": null, "obstacles": [], "presented": false, "presentedPage": null, "chats": [] }));
    }

    /// The Computers hidden from the sidebar and «Mostra», in the vectors the contract's schemas
    /// read too (packages/contracts/src/fixtures/computers-hidden.json, shell.test.ts).
    #[test]
    fn the_hidden_list_and_its_show_are_the_contracts() {
        let doc: Value = serde_json::from_str(include_str!("../../../packages/contracts/src/fixtures/computers-hidden.json")).unwrap();
        // Made from pins only: a text that is no pin never reaches the list.
        let texts = doc["candidates"].as_array().unwrap().iter().map(|v| v.as_str().unwrap());
        let hidden: Vec<String> = texts.filter_map(crate::front::Pin::new).map(|p| p.as_str().to_string()).collect();
        assert_eq!(serde_json::to_value(ToHelper::ComputersHidden { hidden }).unwrap(), doc["hidden"]);
        let show: FromHelper = serde_json::from_value(doc["show"].clone()).unwrap();
        assert!(matches!(&show, FromHelper::ComputerShow { computer } if crate::front::Pin::new(computer).is_some()));
        for refused in doc["refused"].as_array().unwrap().iter().filter(|m| m["type"] == "computer.show") {
            let read = serde_json::from_value::<FromHelper>(refused.clone());
            assert!(!matches!(&read, Ok(FromHelper::ComputerShow { computer }) if crate::front::Pin::new(computer).is_some()), "{refused}");
        }
    }

    /// The launcher's «Lavora in» (`chat.new`): no Computer is this Mac's new chat (the way back
    /// from another Computer's page), a Computer's key its new chat; what is not a key never names one.
    #[test]
    fn a_new_chat_is_asked_on_this_mac_or_on_a_computer_by_its_key() {
        let ask = |request: &str| -> FromHelper { serde_json::from_str(&format!(r#"{{"type":"shell.request","from":"composer@{}","request":{request}}}"#, "A".repeat(43))).unwrap() };
        assert!(matches!(ask(r#"{"action":"chat.new"}"#), FromHelper::Request { request: Request::ChatNew { computer: None, .. }, .. }));
        let FromHelper::Request { request: Request::ChatNew { computer: Some(computer), .. }, .. } = ask(&format!(r#"{{"action":"chat.new","computer":"{}"}}"#, "B".repeat(43))) else { panic!() };
        assert_eq!(crate::front::Pin::new(&computer).map(|pin| crate::front::Front::new_chat_on(pin).text()), Some(format!("{}/new", "B".repeat(43))));
        let FromHelper::Request { request: Request::ChatNew { computer: Some(computer), .. }, .. } = ask(r#"{"action":"chat.new","computer":"../x"}"#) else { panic!() };
        assert!(crate::front::Pin::new(&computer).is_none());
    }

    #[test]
    fn a_page_says_whether_the_person_holds_or_took_it() {
        let page = |extra: &str| -> FromHelper {
            serde_json::from_str(&format!(r#"{{"type":"surface.page","id":"tab:a","title":"T","url":"https://a.test/","canGoBack":false,"canGoForward":false,"loading":false,"controlled":true{extra}}}"#)).unwrap()
        };
        let FromHelper::Page { held, taken_over, .. } = page("") else { panic!() };
        assert_eq!((held, taken_over), (None, false));
        let FromHelper::Page { held, taken_over, .. } = page(r#","held":{"until":1700000004000}"#) else { panic!() };
        assert_eq!((held, taken_over), (Some(Held { until: 1700000004000., field: false }), false));
        let FromHelper::Page { held, .. } = page(r#","held":{"until":1,"field":true}"#) else { panic!() };
        assert!(held.is_some_and(|h| h.field));
        let FromHelper::Page { held, taken_over, .. } = page(r#","takenOver":true"#) else { panic!() };
        assert_eq!((held, taken_over), (None, true));
        // The person's own page in the picture-in-picture, a video playing in it.
        let FromHelper::Page { pinned, video, .. } = page(r#","pinned":true,"video":true"#) else { panic!() };
        assert!(pinned && video);
        let FromHelper::Page { failure, .. } = page(r#","failure":{"title":"Sito non trovato","line":"Controlla","words":"page","typed":"facebok.com","url":"https://facebok.com/"}"#) else { panic!() };
        assert_eq!(failure.map(|f| (f.title, f.typed)), Some(("Sito non trovato".into(), Some("facebok.com".into()))));
        let FromHelper::Page { notice, .. } = page(r#","notice":"Il video non c'è più""#) else { panic!() };
        assert_eq!(notice.as_deref(), Some("Il video non c'è più"));
        let overlay: FromHelper = serde_json::from_str(r#"{"type":"surface.overlay","id":"tab:t","contextId":7}"#).unwrap();
        assert!(matches!(overlay, FromHelper::Overlay { context_id: 7, .. }));
        let agent: FromHelper = serde_json::from_str(r#"{"type":"browser.agent","pages":["p1"]}"#).unwrap();
        assert!(matches!(agent, FromHelper::Agent { pages } if pages == vec!["p1".to_string()]));
    }
}
