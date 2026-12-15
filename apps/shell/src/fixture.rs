//! `--fixture <scene.json>`: the window fed from a file instead of a core, to look at the
//! native chrome against the web build without running either (scripts/shell/web-scene.mjs
//! writes such a file from a real core, and pictures the web build on the same data). The
//! file holds what the core would answer: `bootstrap`, `sidebar`, `workspace`, `appearance` and
//! `style`, and `now`, the clock the rows' ages and date groups read, so a picture taken later says
//! the same; and what a broker would say of paired Computers (`broker`), whose chats the list then
//! shows (scripts/shell/sidebar-scene.mjs).
use crate::model::Model;
use crate::shell::Shell;
use cadrega_core_client::{Bootstrap, SidebarState, WorkspaceState};
use serde::Deserialize;

#[derive(Deserialize)]
pub struct Scene {
    pub now: Option<f64>,
    pub bootstrap: Bootstrap,
    #[serde(default)]
    pub sidebar: Option<SidebarState>,
    #[serde(default)]
    pub workspace: Option<WorkspaceState>,
    /// The chat in front ("new", or none, for the new chat's page; a paired Computer's as
    /// `<pin>/chat/<id>`).
    #[serde(default)]
    pub selected: Option<String>,
    /// What the core would answer to a few calls, by method and chat: `orchestra.chats:<id>`
    /// (the Orchestra menu's chats and tree), `orchestra.settings.get`.
    #[serde(default)]
    pub staged: std::collections::HashMap<String, serde_json::Value>,
    /// Settings › Appearance and the style in use, as the core would hold them (Flat in the dark
    /// with the sidebar's glass, the defaults, without them).
    #[serde(default)]
    pub appearance: Option<cadrega_core_client::Appearance>,
    #[serde(default)]
    pub style: Option<cadrega_core_client::StyleDoc>,
    /// What a broker would have said of the paired Computers, frame by frame (`computers`, then
    /// each one's `catalog`): their chats in the list as a live broker's are, and nothing asked
    /// of any broker or Computer.
    #[serde(default)]
    pub broker: Vec<serde_json::Value>,
    /// Every group shown whole, as «Visualizza tutto» leaves the view (`Sidebar::show_all`).
    #[serde(default, rename = "showAll")]
    pub show_all: bool,
    /// The clock runs from `now` as the window is drawn (Activity's live phrases), rather than
    /// standing at it.
    #[serde(default, rename = "clockRuns")]
    pub clock_runs: bool,
}

impl Scene {
    pub fn read(path: &str) -> Result<Scene, String> {
        let text = std::fs::read_to_string(path).map_err(|e| format!("{path}: {e}"))?;
        serde_json::from_str(&text).map_err(|e| format!("{path}: {e}"))
    }
}

impl Shell {
    /// The model as a core would have made it: no client reaches anything, and changes stay
    /// in the window.
    pub fn load_fixture(&mut self, scene: Scene) {
        let Some(mut model) = Model::new("http://127.0.0.1:9", "fixture") else { return };
        model.pull_requests = scene.bootstrap.pull_requests.as_ref().map(cadrega_sidebar::read_pull_requests).unwrap_or_default();
        self.sidebar.directory = scene.bootstrap.default_cwd.clone();
        let since = model.state.since();
        model.state.bootstrap(since, scene.bootstrap);
        model.orchestra_settings = scene.staged.get("orchestra.settings.get").and_then(|s| serde_json::from_value(s.clone()).ok());
        model.staged = scene.staged;
        model.appearance = scene.appearance;
        model.style = scene.style;
        for frame in &scene.broker {
            match crate::broker::protocol::FromBroker::parse(&frame.to_string()) {
                Some(frame) => _ = self.staged_computers.apply(1, frame),
                None => eprintln!("--fixture: a broker frame the protocol refuses: {frame}"),
            }
        }
        self.model = Some(model);
        if let Some(doc) = scene.workspace {
            self.workspace_receive(doc, 0, None);
        }
        let sidebar = scene.sidebar.unwrap_or_default();
        if scene.show_all {
            self.sidebar.show_all((sidebar.view.group_by, sidebar.view.filter));
        }
        crate::sidebar::receive(self, sidebar, 0, None);
        self.sidebar.clock = scene.now;
        self.sidebar.clock_runs = scene.clock_runs.then(std::time::Instant::now);
        // A chat of this Mac by its bare id, a paired Computer's as `<pin>/chat/<id>` (`--chat`'s forms).
        if let Some(selected) = scene.selected.filter(|s| !s.is_empty()).and_then(|s| crate::front::Front::parse(&s)) {
            self.current = selected;
        }
    }
}
