//! The window's own state as the core keeps it: `workspace.json` (tabs, each chat's panel, the
//! panel's size) and `sidebar.json`, mirrored from `workspaceStateSchema` and
//! `sidebarStateSchema` (packages/contracts/src/index.ts). The shell writes them back, so they
//! round-trip: defaults are zod's, optional fields stay absent when unset, and fields this
//! crate does not know yet are kept in `extra` and written back as they came.
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;

/// Whose panel a tab belongs to when it is the new chat's page rather than a conversation's.
pub const NEW_CHAT: &str = "new";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceState {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub browser_home: Option<String>,
    /// The panel of saves from before each chat had its own; newer saves repeat the new chat's here.
    #[serde(default)]
    pub open: bool,
    #[serde(default)]
    pub view: PanelView,
    /// The tabs on the left and the chat on the right.
    #[serde(default)]
    pub swapped: bool,
    #[serde(default = "panel_width")]
    pub width: f64,
    #[serde(default)]
    pub active: Option<String>,
    /// Each chat's panel, by conversation id or `NEW_CHAT`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layouts: Option<BTreeMap<String, WorkspaceLayout>>,
    /// The chat floating over a tool of the full view.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub floating: Option<Floating>,
    #[serde(default, deserialize_with = "read_tabs")]
    pub tabs: Vec<WorkspaceTab>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl Default for WorkspaceState {
    fn default() -> Self {
        WorkspaceState {
            browser_home: None,
            open: false,
            view: PanelView::Side,
            swapped: false,
            width: panel_width(),
            active: None,
            layouts: None,
            floating: None,
            tabs: Vec::new(),
            extra: Map::new(),
        }
    }
}

fn panel_width() -> f64 {
    474.
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PanelView {
    /// Beside the chat.
    #[default]
    Side,
    /// The whole window, with the chat as its first tab.
    Full,
}

/// One chat's panel: whether it shows, how, and the tab in front.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceLayout {
    #[serde(default)]
    pub open: bool,
    #[serde(default)]
    pub view: PanelView,
    /// A tab id, or "chat" for the chat tab of the full view.
    #[serde(default)]
    pub active: Option<String>,
    /// When the chat was last in front (ms): past the cap, the tabs of the chats unused longest go first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub used: Option<u64>,
    /// Its activity summary pinned open (each chat its own; absent, closed).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activity: Option<bool>,
    /// The last real tab in front, kept only while the tab in front is not one (the chat of the
    /// full view, a virgin tab): what showing or hiding the tabs brings back (`lastReal`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_real: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Floating {
    #[serde(default)]
    pub anchor: FloatingAnchor,
    #[serde(default = "floating_width")]
    pub width: f64,
    #[serde(default = "floating_height")]
    pub height: f64,
    /// Reduced to its round button.
    #[serde(default)]
    pub minimized: bool,
}

fn floating_width() -> f64 {
    791.
}

fn floating_height() -> f64 {
    547.
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FloatingAnchor {
    Center,
    #[default]
    Right,
}

/// A tab of a chat's panel. What it shows is in the field of its kind.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceTab {
    pub id: String,
    /// The chat whose panel shows it (see `NEW_CHAT`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<String>,
    /// "Fissa scheda": shown in every chat's panel, still its owner's tab.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
    /// A virgin tab: made by «+» and not used since (`virgin`); a hide discards it. Only the core
    /// sets it; a tab without it is never discarded.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub virgin: Option<bool>,
    #[serde(rename = "type")]
    pub kind: TabKind,
    #[serde(default = "tab_title")]
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub browser: Option<BrowserTab>,
    /// A side chat: the conversation shown beside the one in front.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat: Option<ChatTab>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agents: Option<AgentsTab>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spazio: Option<SpazioTab>,
    /// The app's page (`appViewTargetSchema`: a server tool, a package or a call).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub canvas: Option<CanvasTab>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<FileTab>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review: Option<ReviewTab>,
    /// Voce & Chiamate 3.5: what a Voce tab shows (`workspaceVoiceSchema`), read leniently.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient_voice")]
    pub voice: Option<VoiceTabMeta>,
    /// In `workspace.json`, the core saves Widgets as a Launcher tab with `tool: "widgets"`
    /// (and accepts any future tool name as a string).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    /// In `workspace.json` only: marks a saved Launcher tab as the Dispositivo tab so older
    /// builds strip the unknown key instead of rejecting `workspace.json`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device: Option<bool>,
    /// In `workspace.json` only: marks a saved Launcher tab as the Artefatti tab, as `device` does
    /// for the Dispositivo tab (`artifacts` in workspace-state.ts). A tab read with it and
    /// `"type": "launcher"` reads as `TabKind::Artifacts` (`read_tabs`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifacts: Option<bool>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

fn tab_title() -> String {
    "Canvas".into()
}

/// What a tab shows. Read leniently (`TabKind::named`): a kind from a later build reads as a new
/// tab instead of failing the whole document, and so every tab with it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TabKind {
    /// What older saves called a browser tab without a page.
    Launcher,
    Canvas,
    Browser,
    Agents,
    Media,
    /// Every chat's widgets (docs/visivi.md, «Il pannello Widget»).
    Widgets,
    Device,
    Terminal,
    Review,
    Files,
    Chat,
    Page,
    App,
    /// The gallery of canvases, pages, widgets and media (Artefatti v3).
    Artifacts,
    /// Voce & Chiamate 3.5: a call live, or a call's transcript (`voice` on the tab).
    Voice,
}

impl TabKind {
    pub const ALL: [TabKind; 15] = [
        TabKind::Launcher,
        TabKind::Canvas,
        TabKind::Browser,
        TabKind::Agents,
        TabKind::Media,
        TabKind::Widgets,
        TabKind::Device,
        TabKind::Terminal,
        TabKind::Review,
        TabKind::Files,
        TabKind::Chat,
        TabKind::Page,
        TabKind::App,
        TabKind::Artifacts,
        TabKind::Voice,
    ];

    /// Its `type`, as the contracts write it.
    pub fn name(self) -> &'static str {
        match self {
            TabKind::Launcher => "launcher",
            TabKind::Canvas => "canvas",
            TabKind::Browser => "browser",
            TabKind::Agents => "agents",
            TabKind::Media => "media",
            TabKind::Widgets => "widgets",
            TabKind::Device => "device",
            TabKind::Terminal => "terminal",
            TabKind::Review => "review",
            TabKind::Files => "files",
            TabKind::Chat => "chat",
            TabKind::Page => "page",
            TabKind::App => "app",
            TabKind::Artifacts => "artifacts",
            TabKind::Voice => "voice",
        }
    }

    /// The kind a `type` names; one this build does not know is a new tab (`Launcher`).
    pub fn named(name: &str) -> TabKind {
        TabKind::ALL.into_iter().find(|k| k.name() == name).unwrap_or(TabKind::Launcher)
    }
}

impl<'de> Deserialize<'de> for TabKind {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        Ok(TabKind::named(&String::deserialize(d)?))
    }
}

/// The tabs of a document. A saved Launcher tab marked `artifacts` (the form `workspace.json`
/// keeps, `savedTab` in workspace-state.ts) reads as the Artefatti tab, as the core reads it.
fn read_tabs<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<WorkspaceTab>, D::Error> {
    let mut tabs = Vec::<WorkspaceTab>::deserialize(d)?;
    for tab in &mut tabs {
        if tab.kind == TabKind::Launcher && tab.artifacts == Some(true) {
            tab.kind = TabKind::Artifacts;
        }
        // The form `workspace.json` keeps a Voce tab in (`savedTab`: a Launcher with `tool: "voice"`).
        if tab.kind == TabKind::Launcher && tab.tool.as_deref() == Some("voice") && tab.voice.is_some() {
            tab.kind = TabKind::Voice;
        }
    }
    Ok(tabs)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserTab {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<String>,
    pub conversation_id: String,
    /// The page's address, so a restart opens the tab where it was.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

/// What a Voce tab shows (`workspaceVoiceSchema`): a call live, or a call's transcript; the
/// call, and the voice chat linked to the tab's chat.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceTabMeta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub call_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_chat_id: Option<String>,
    pub mode: VoiceTabMode,
}

/// A Voce tab's call live, or its transcript.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VoiceTabMode {
    #[default]
    Live,
    Transcript,
}

impl VoiceTabMeta {
    pub fn transcript(&self) -> bool {
        self.mode == VoiceTabMode::Transcript
    }
}

fn lenient_voice<'de, D: Deserializer<'de>>(d: D) -> Result<Option<VoiceTabMeta>, D::Error> {
    let value = Option::<Value>::deserialize(d)?;
    Ok(value.and_then(|v| VoiceTabMeta::deserialize(v).ok()))
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatTab {
    pub conversation_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentsTab {
    pub execution_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpazioTab {
    pub page_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasTab {
    pub artifact_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTab {
    /// The folder `path` is relative to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    pub path: String,
    /// Replaced by the next file opened from the tree.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewTab {
    pub scope: ReviewScope,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReviewScope {
    Turn,
    Chat,
    Uncommitted,
    Staged,
    Unstaged,
    Branch,
}

/// The sidebar's arrangement: presentation only, never part of a chat.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidebarState {
    #[serde(default)]
    pub pinned: Vec<String>,
    #[serde(default)]
    pub project_order: Vec<String>,
    #[serde(default)]
    pub collapsed: Vec<String>,
    /// Chats moved out with "Archivia"; the search still finds them.
    #[serde(default)]
    pub archived: Vec<String>,
    #[serde(default)]
    pub bots: BotsPlace,
    #[serde(default)]
    pub pinned_projects: Vec<String>,
    #[serde(default)]
    pub hidden_projects: Vec<String>,
    #[serde(default)]
    pub view: SidebarView,
    #[serde(default)]
    pub collapsed_groups: Vec<String>,
    /// The sidebar's width in points, kept as it was let go; absent until it is first moved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    /// The sidebar put away (⌘B).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hidden: Option<bool>,
    /// The fork families shown open under their original, by the family's first chat.
    #[serde(default)]
    pub open_families: Vec<String>,
    /// The chats saved «Per dopo», the most recently saved first, one entry a chat, read
    /// leniently (`saved_later`): none when the document has no list (an older core's).
    #[serde(default, deserialize_with = "read_saved_later")]
    pub later: Vec<Later>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// The most chats saved «Per dopo», and the longest note in UTF-16 units (`SIDEBAR_LATER`,
/// `SIDEBAR_LATER_NOTE` in packages/contracts/src/sidebar-state.ts).
pub const SIDEBAR_LATER: usize = 500;
pub const SIDEBAR_LATER_NOTE: usize = 200;
/// The latest moment JavaScript's `Date` holds, the bound of a save's moments.
const LATEST: f64 = 8.64e15;

/// One entry of a document's saves, if it reads as `laterSchema` reads it: an id of 1 to 64
/// UTF-16 units, moments within `Date`'s range, a note of at most `SIDEBAR_LATER_NOTE` units.
fn later_entry(raw: &Value) -> Option<Later> {
    let entry = raw.as_object()?;
    let moment = |v: &Value| v.as_f64().filter(|m| m.is_finite() && (0. ..=LATEST).contains(m));
    let id = entry.get("id")?.as_str().filter(|id| (1..=64).contains(&id.encode_utf16().count()))?;
    let at = moment(entry.get("at")?)?;
    let until = match entry.get("until") {
        None => None,
        Some(v) => Some(moment(v)?),
    };
    let note = match entry.get("note") {
        None => None,
        Some(v) => Some(v.as_str().filter(|n| n.encode_utf16().count() <= SIDEBAR_LATER_NOTE)?.to_string()),
    };
    Some(Later { id: id.to_string(), at, until, note })
}

/// The saves as a document holds them (`savedLater`), read leniently: the rest of the arrangement
/// never pays for them. An entry that does not read is left out; a chat saved twice keeps its
/// first entry, the most recently saved; past `SIDEBAR_LATER` the oldest go; no list is none.
pub fn saved_later(raw: &Value) -> Vec<Later> {
    let mut seen = std::collections::HashSet::new();
    raw.as_array()
        .into_iter()
        .flatten()
        .filter_map(later_entry)
        .filter(|l| seen.insert(l.id.clone()))
        .take(SIDEBAR_LATER)
        .collect()
}

fn read_saved_later<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<Later>, D::Error> {
    Ok(saved_later(&Value::deserialize(d)?))
}

/// A chat saved «Per dopo» (docs/sidebar.md «Per dopo»): when it was saved, when its reminder
/// («Ricordamelo») comes, and the person's one line on why; moments in ms since the epoch.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Later {
    pub id: String,
    pub at: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub until: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// The workspace as the core holds it, with the revision that made it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WorkspaceSnapshot {
    pub workspace: WorkspaceState,
    pub revision: u64,
}

/// The sidebar's arrangement as the core holds it, with the revision that made it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SidebarSnapshot {
    pub sidebar: SidebarState,
    pub revision: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BotsPlace {
    /// Codex's left rail.
    Rail,
    /// A section of the sidebar.
    #[default]
    Sidebar,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidebarView {
    #[serde(default)]
    pub group_by: SidebarGroupBy,
    #[serde(default)]
    pub sort_by: SidebarSortBy,
    #[serde(default)]
    pub direction: SortDirection,
    #[serde(default)]
    pub filter: SidebarFilter,
    #[serde(default = "yes")]
    pub metadata: bool,
    #[serde(default)]
    pub empty_groups: bool,
    /// «Per computer»: one outer group per Computer over the grouping shown (the native shell's
    /// window); absent is off, and stays absent when off.
    #[serde(default, skip_serializing_if = "is_false")]
    pub by_computer: bool,
    /// «Per dopo», the third view, shown whatever `group_by` says: a flag beside the grouping, so
    /// a build that does not know it shows the grouping kept under it; absent is off, and stays
    /// absent when off.
    #[serde(default, skip_serializing_if = "is_false")]
    pub later: bool,
}

impl Default for SidebarView {
    fn default() -> Self {
        SidebarView {
            group_by: SidebarGroupBy::Project,
            sort_by: SidebarSortBy::Updated,
            direction: SortDirection::Desc,
            filter: SidebarFilter::All,
            metadata: true,
            empty_groups: false,
            by_computer: false,
            later: false,
        }
    }
}

fn yes() -> bool {
    true
}

fn is_false(on: &bool) -> bool {
    !*on
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SidebarGroupBy {
    #[default]
    Project,
    Status,
    Date,
    Provider,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SidebarSortBy {
    #[default]
    Updated,
    Created,
    Title,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SortDirection {
    #[default]
    Desc,
    Asc,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SidebarFilter {
    #[default]
    All,
    Attention,
    Running,
    Done,
    Inactive,
    PullRequest,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// The Artefatti tab reads as the core sends it (`"type": "artifacts"`) and as `workspace.json`
    /// keeps it (a Launcher tab marked `artifacts`); the rest of the document reads with it.
    #[test]
    fn a_document_with_an_artifacts_tab_reads() {
        let doc = json!({ "active": "a", "tabs": [
            { "id": "a", "owner": "new", "type": "artifacts", "title": "Artefatti" },
            { "id": "b", "owner": "new", "type": "launcher", "artifacts": true, "title": "Artefatti" },
            { "id": "c", "owner": "new", "type": "terminal", "title": "Terminale" },
        ] });
        let read: WorkspaceState = serde_json::from_value(doc).unwrap();
        assert_eq!(read.tabs.iter().map(|t| t.kind).collect::<Vec<_>>(), [TabKind::Artifacts, TabKind::Artifacts, TabKind::Terminal]);
        assert_eq!(read.tabs[1].artifacts, Some(true));
        assert!(read.tabs.iter().all(|t| t.extra.is_empty()));
        assert_eq!(serde_json::to_value(read.tabs[0].kind).unwrap(), json!("artifacts"));
        assert!(serde_json::to_value(&read.tabs[0]).unwrap().get("artifacts").is_none());
    }

    /// Voce & Chiamate 3.5: the Voce tab reads as the core sends it (`"type": "voice"`) and as
    /// `workspace.json` keeps it (a Launcher with `tool: "voice"`); a `voice` that does not read
    /// costs the meta alone, and a tab without it reads as before.
    #[test]
    fn a_document_with_a_voice_tab_reads() {
        let doc = json!({ "active": "a", "tabs": [
            { "id": "a", "owner": "c", "type": "voice", "title": "Voce", "voice": { "mode": "transcript", "callId": "k1", "linkedChatId": "l" } },
            { "id": "b", "owner": "c", "type": "launcher", "tool": "voice", "title": "Voce", "voice": { "mode": "live" } },
            { "id": "d", "owner": "c", "type": "voice", "title": "Voce", "voice": { "mode": "hologram" } },
            { "id": "e", "owner": "c", "type": "terminal", "title": "Terminale" },
        ] });
        let read: WorkspaceState = serde_json::from_value(doc).unwrap();
        assert_eq!(read.tabs.iter().map(|t| t.kind).collect::<Vec<_>>(), [TabKind::Voice, TabKind::Voice, TabKind::Voice, TabKind::Terminal]);
        let meta = read.tabs[0].voice.as_ref().unwrap();
        assert!(meta.transcript() && meta.call_id.as_deref() == Some("k1") && meta.linked_chat_id.as_deref() == Some("l"));
        assert!(!read.tabs[1].voice.as_ref().unwrap().transcript());
        assert!(read.tabs[2].voice.is_none() && read.tabs[3].voice.is_none());
        assert_eq!(serde_json::to_value(&read.tabs[0]).unwrap()["voice"], json!({ "mode": "transcript", "callId": "k1", "linkedChatId": "l" }));
        assert_eq!(TabKind::named("voice"), TabKind::Voice);
    }

    /// A kind from a later build costs only its tab's kind: it reads as a new tab, and the
    /// document, with every other tab, reads as it is. Every kind this build knows round-trips.
    #[test]
    fn a_later_builds_kind_reads_as_a_new_tab() {
        let doc = json!({ "active": "x", "tabs": [
            { "id": "x", "owner": "new", "type": "hologram", "title": "Futuro" },
            { "id": "y", "owner": "new", "type": "page", "title": "Pagina", "spazio": { "pageId": "p" } },
        ] });
        let read: WorkspaceState = serde_json::from_value(doc).unwrap();
        assert_eq!((read.tabs[0].kind, read.tabs[0].title.as_str()), (TabKind::Launcher, "Futuro"));
        assert_eq!(read.tabs[1].kind, TabKind::Page);
        for kind in TabKind::ALL {
            let value = serde_json::to_value(kind).unwrap();
            assert_eq!(value, json!(kind.name()));
            assert_eq!(serde_json::from_value::<TabKind>(value).unwrap(), kind);
        }
        assert!(serde_json::from_value::<TabKind>(json!(7)).is_err());
    }

    /// «Per dopo» in the sidebar's document: its saves and the third view's flag read here, and
    /// the flag stays absent when off, as the contracts write it.
    #[test]
    fn the_saves_and_the_third_view_read_and_the_flag_is_absent_when_off() {
        let doc = json!({ "pinned": ["a"], "view": { "groupBy": "status", "later": true }, "later": [{ "id": "a", "at": 1764547200000u64, "until": 1764583200000u64, "note": "riprendere" }, { "id": "b", "at": 1 }] });
        let s: SidebarState = serde_json::from_value(doc).unwrap();
        assert!(s.view.later && s.view.group_by == SidebarGroupBy::Status);
        assert_eq!(s.later[0], Later { id: "a".into(), at: 1_764_547_200_000., until: Some(1_764_583_200_000.), note: Some("riprendere".into()) });
        assert_eq!(s.later[1], Later { id: "b".into(), at: 1., until: None, note: None });
        assert!(s.extra.is_empty());
        let before: SidebarState = serde_json::from_value(json!({ "pinned": ["a"], "view": { "groupBy": "date" } })).unwrap();
        assert!(before.later.is_empty() && !before.view.later);
        assert!(serde_json::to_value(&before.view).unwrap().get("later").is_none());
        assert_eq!(serde_json::to_value(&s.later[1]).unwrap(), json!({ "id": "b", "at": 1.0 }));
    }

    /// An older Computer's core sends its document without a save list (dc86d03db's, exactly as it
    /// is pushed): it reads with none and no third view, through the push as through a fetch.
    #[test]
    fn an_older_cores_document_reads_with_no_save() {
        let doc = json!({ "pinned": ["a"], "projectOrder": [], "collapsed": [], "archived": ["x"], "bots": "rail", "pinnedProjects": [], "hiddenProjects": [], "view": { "groupBy": "status", "sortBy": "updated", "direction": "desc", "filter": "all", "metadata": true, "emptyGroups": false }, "collapsedGroups": [], "openFamilies": [] });
        let read: SidebarState = serde_json::from_value(doc.clone()).unwrap();
        assert!(read.later.is_empty() && !read.view.later && read.pinned == ["a"]);
        let push = crate::Push::from_json(&json!({ "type": "sidebar", "sidebar": doc, "revision": 7 }).to_string());
        let crate::Push::Sidebar(change) = push else { panic!("a sidebar push: {push:?}") };
        assert!(change.sidebar.later.is_empty() && change.sidebar.archived == ["x"]);
    }

    /// A save list this build cannot read whole costs only its own entries (`saved_later`, as
    /// `savedLater` reads it): what does not read is left out, a chat saved twice keeps its first
    /// entry, past the limit the oldest go; the rest of the document reads as it is.
    #[test]
    fn a_save_list_reads_leniently_and_costs_nothing_else() {
        let doc = json!({ "pinned": ["p"], "later": [
            { "id": "a", "at": 5, "until": 6, "note": "nuova" }, { "id": "a", "at": 1 }, { "id": "", "at": 1 }, { "id": "b", "at": -1 },
            { "id": "c", "at": 1, "until": null }, { "id": "d", "at": 1, "note": 7 }, "e", { "id": "f", "at": 2, "shape": "a later build's" },
            { "id": "g", "at": 1, "note": "x".repeat(SIDEBAR_LATER_NOTE + 1) }, { "id": "h".repeat(65), "at": 1 },
        ] });
        let read: SidebarState = serde_json::from_value(doc).unwrap();
        assert_eq!(read.pinned, ["p"]);
        assert_eq!(read.later.iter().map(|l| l.id.as_str()).collect::<Vec<_>>(), ["a", "f"]);
        assert_eq!(read.later[0].note.as_deref(), Some("nuova"));
        for later in [json!(null), json!("x"), json!({ "a": 1 }), json!(7)] {
            let read: SidebarState = serde_json::from_value(json!({ "pinned": ["p"], "later": later })).unwrap();
            assert!(read.later.is_empty() && read.pinned == ["p"]);
        }
        let many: Vec<Value> = (0..SIDEBAR_LATER + 1).map(|i| json!({ "id": format!("o{i}"), "at": i })).collect();
        let read: SidebarState = serde_json::from_value(json!({ "later": many })).unwrap();
        assert_eq!((read.later.len(), read.later.last().unwrap().id.as_str()), (SIDEBAR_LATER, "o499"));
    }

    /// The way back (decision 2): the shell of the line before «Per dopo» read the arrangement with
    /// these shapes, `extra` keeping what it did not know, the view without the flag. The new
    /// document reads there with everything it knew; the saves wait in `extra`, the grouping under
    /// the flag is shown.
    #[test]
    fn the_shell_of_before_reads_the_new_document() {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct ViewBefore {
            #[serde(default)]
            group_by: SidebarGroupBy,
            #[serde(default, rename = "byComputer")]
            by_computer: bool,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Before {
            #[serde(default)]
            pinned: Vec<String>,
            #[serde(default)]
            archived: Vec<String>,
            #[serde(default)]
            view: Option<ViewBefore>,
            #[serde(flatten)]
            extra: Map<String, Value>,
        }
        let doc = json!({ "pinned": ["a"], "archived": ["x"], "view": { "groupBy": "status", "byComputer": true, "later": true }, "later": [{ "id": "a", "at": 1, "note": "n" }] });
        let read: Before = serde_json::from_value(doc).unwrap();
        let view = read.view.unwrap();
        assert_eq!((read.pinned, read.archived, view.group_by, view.by_computer), (vec!["a".to_string()], vec!["x".to_string()], SidebarGroupBy::Status, true));
        assert_eq!(read.extra.get("later"), Some(&json!([{ "id": "a", "at": 1, "note": "n" }])));
    }
}
