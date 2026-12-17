//! The panel's chrome, drawn natively with the kit as the web build draws it
//! (docs/shell.md, "The panel's chrome"):
//!
//! - `strip`: the tab strip in the titlebar's row over the panel, its "+" and the view's
//!   controls, a tab's menu, the divider with its swap button;
//! - `browser`: the row over a browser tab's page (back, forward, reload, the address, "⋯");
//! - `bar`: the Panoramica's bar of chats;
//! - `menu`: the browser's menu, with its zoom row, in a popover (popover.rs).
//!
//! Each part is a few methods on the shell (`impl Shell` in its module) reading the core's
//! documents, with its own state here. What the person changes goes to the core as
//! workspace ops through `Shell::apply`, the only writer of the window's state being the core.
pub mod activity;
pub mod bar;
pub mod controls;
pub mod browser;
pub mod menu;
mod new_tab;
pub mod omnibox;
pub mod preview;
mod remote_browser;
pub mod edge;
pub mod strip;
pub mod strip_layout;
pub mod tabs_menu;

use crate::kit::fonts::UiFont;
use crate::kit::text::Type;
use crate::sidebar::style::text_width;
use cadrega_core_client::{TabKind, WorkspaceTab};
use gpui::{AnyWindowHandle, Window};

/// What the panel's chrome keeps between frames.
#[derive(Default)]
pub struct PanelChrome {
    pub strip: strip::StripState,
    pub(crate) prepared: Option<new_tab::Prepared>,
    pub browser: browser::BrowserState,
    /// The browser's menu, while it is open over the window.
    pub menu: Option<AnyWindowHandle>,
    /// How far the Panoramica's bar is scrolled, and the chip in front it was last brought to.
    pub pano_scroll: f32,
    pub pano_front: Option<crate::front::Front>,
    /// A press closed the open menu: the button that opened it does not open it again.
    pub menu_closed_by_press: bool,
    /// The card under a hovered tab.
    pub preview: preview::Preview,
    /// The activity summary's popover over a full view's tab.
    pub summary: activity::Summary,
    /// The tabs box's menu, under the chat's header.
    pub tabs_menu: tabs_menu::TabsMenu,
    /// The panel's edge opening and closing beside the chat in front, and where it is.
    pub edge: edge::Edge,
    /// The chrome's morph as the last frame drew it (pano_morph.rs), for the checks and the log.
    pub morph: crate::pano_morph::Record,
    /// The tabs grounded on this way of the morph (`Scene::ground_riders`): a page on screen came
    /// under where they would ride.
    pub grounded: Vec<String>,
    moving: Option<crate::layout::Moving>,
}

impl PanelChrome {
    /// Only the front panel of this Mac's workspace drives this edge. Studio's Media
    /// uses its own side, full or folded frame, including during a change of chat.
    pub(crate) fn moving_for(&self, front: &crate::front::Front, current: &crate::front::Front) -> Option<crate::layout::Moving> {
        self.moving.filter(|_| front == current && front.local().is_some())
    }

    /// A tab is being dragged along the strip: no card meanwhile.
    pub fn strip_dragging(&self) -> Option<()> {
        self.strip.dragging().then_some(())
    }
}

/// A browser tab that has gone nowhere yet: the "Nuova scheda" page.
pub fn is_new_tab(tab: &WorkspaceTab) -> bool {
    // A Computer's tab (remote_tab/, `tab@…`) is a page of that Computer's, never a new tab here.
    if tab.id.starts_with(crate::remote_tab::PREFIX) {
        return false;
    }
    matches!(tab.kind, TabKind::Launcher) || (tab.kind == TabKind::Browser && tab.browser.as_ref().and_then(|b| b.tab_id.as_ref()).is_none())
}

/// Whether a tab shows «+» for its icon: a virgin tab (made by «+», not used since), or a blank
/// browser tab of an older save. A saved address waiting to be opened again has no page either
/// (`workspaceFromSaved`), but it is a page: it keeps the globe.
pub fn shows_plus(tab: &WorkspaceTab) -> bool {
    crate::workspace::is_virgin(tab) || (is_new_tab(tab) && tab.browser.as_ref().and_then(|b| b.url.as_ref()).is_none())
}

/// A tab's glyph in the strip and the menus (WorkspacePanel.tsx `tabIcon`): a File tab's
/// follows its document's kind, a new tab is Codex's "Nuova scheda" («+», `shows_plus`), a page
/// without a favicon Codex's globe, a tool its own (workspaceState.ts `TOOLS`).
pub fn tab_icon(tab: &WorkspaceTab) -> &'static str {
    if tab.kind == TabKind::Files {
        return file_icon(tab.file.as_ref().map(|f| f.path.as_str()));
    }
    if shows_plus(tab) {
        return "codexPlusLg";
    }
    match tab.kind {
        TabKind::Browser | TabKind::Launcher => "codexGlobeTab",
        TabKind::Review => "codexDiffTab",
        TabKind::Files => "codexFiles",
        TabKind::Chat => "codexSideChat",
        TabKind::Canvas => "codexCanvas",
        TabKind::Page => "codexPage",
        TabKind::Agents => "codexRobot",
        TabKind::Media => "codexPhotos",
        TabKind::Widgets => "codexWidget",
        TabKind::Device => "codexDevice",
        TabKind::Terminal => "codexTerminal",
        TabKind::App => "layers",
        // The sidebar's two cards (sidebar/artifacts), under a `codex` name: drawn at 16 as its neighbours.
        TabKind::Artifacts => "codexArtifacts",
        // Voce & Chiamate 3.5: a call live, or a call's transcript.
        TabKind::Voice => if tab.voice.as_ref().is_some_and(|v| v.transcript()) { "stVoice" } else { "phone" },
    }
}

/// Codex's icons are filled shapes on a 16 grid, drawn at 16 in the strip; the line icons
/// (a file's kind, the chat's bubble) are a smaller glyph on a 24 grid, drawn at 18, so every
/// glyph along the strip measures about 12.5 (design.css `.tool-tab > .icon`).
pub fn tab_icon_size(glyph: &str) -> f32 {
    if glyph.starts_with("codex") { 16. } else { 18. }
}

/// The glyph of a File tab (code/fileKinds.ts `fileTabIcon`).
fn file_icon(path: Option<&str>) -> &'static str {
    let Some(path) = path else { return "cxPage" };
    let name = path.rsplit('/').next().unwrap_or(path).to_lowercase();
    let ext = name.rsplit_once('.').filter(|(stem, _)| !stem.is_empty()).map(|(_, e)| e.to_string()).unwrap_or_default();
    const MARKDOWN: &[&str] = &["md", "markdown", "mdown", "mkd", "mdx"];
    const TEXT: &[&str] = &["txt", "text", "log", "rst", "adoc", "csv", "tsv"];
    const JSON: &[&str] = &["json", "jsonc", "json5", "jsonl", "ndjson", "webmanifest"];
    const DATA: &[&str] = &[
        "png", "jpg", "jpeg", "gif", "webp", "avif", "ico", "bmp", "pdf", "zip", "gz", "tgz", "woff", "woff2", "ttf", "otf", "mp4", "mov", "mp3", "wav", "lock",
        "env", "local",
    ];
    let ext = ext.as_str();
    if MARKDOWN.contains(&ext) || TEXT.contains(&ext) {
        "cxPageLines"
    } else if JSON.contains(&ext) {
        "cxBraces"
    } else if ext.is_empty() || DATA.contains(&ext) {
        "cxPage"
    } else {
        "cxCodeFile"
    }
}

/// A line cut to `room` as Chromium's `text-overflow: ellipsis` cuts it: whole characters,
/// then "…". GPUI's own truncation keeps the width it first measured, taken before the line
/// had a width to keep to.
pub fn ellipsized(window: &Window, text: &str, room: f32, kind: Type, font: UiFont) -> String {
    if text_width(window, text, kind, font) <= room {
        return text.to_string();
    }
    let ends: Vec<usize> = text.char_indices().map(|(i, _)| i).skip(1).chain([text.len()]).collect();
    // The longest start that fits with the ellipsis after it.
    let (mut lo, mut hi) = (0usize, ends.len());
    while lo < hi {
        let mid = (lo + hi).div_ceil(2);
        if text_width(window, &format!("{}…", &text[..ends[mid - 1]]), kind, font) <= room {
            lo = mid;
        } else {
            hi = mid - 1;
        }
    }
    let cut = if lo == 0 { "" } else { &text[..ends[lo - 1]] };
    format!("{cut}…")
}

/// A tab's title: a browser tab that has none is a new tab (`tabTitle`).
pub fn tab_title(tab: &WorkspaceTab) -> String {
    // Workspace documents store the Italian tool defaults, even in another locale.
    // Localize those only for their own kind. Never rewrite a document or a page title.
    let title = match (tab.kind, tab.title.as_str()) {
        (TabKind::Browser | TabKind::Launcher, "") => cadrega_i18n::t("shell.panel.newTab"),
        (TabKind::Browser | TabKind::Launcher, crate::workspace::NEW_TAB_TITLE) if is_new_tab(tab) => cadrega_i18n::t("shell.panel.newTab"),
        (TabKind::Voice, _) if tab.voice.as_ref().is_some_and(|v| v.transcript()) => cadrega_i18n::t("shell.panel.transcript"),
        (TabKind::Voice, "" | "Voce") => cadrega_i18n::t("shell.panel.voice"),
        (TabKind::Terminal, "Terminale") => cadrega_i18n::t("shell.menu.terminal"),
        (TabKind::Files, "Apri file") if tab.file.is_none() => cadrega_i18n::t("shell.panel.openFile"),
        (TabKind::Files, "File") if tab.file.is_none() => cadrega_i18n::t("shell.panel.files"),
        (TabKind::Page, "Pagina") if tab.spazio.is_none() => cadrega_i18n::t("shell.panel.pageTitle"),
        (TabKind::Chat, "Chat laterale") if tab.chat.is_none() => cadrega_i18n::t("shell.header.sideChat"),
        (TabKind::Agents, "Subagenti") if tab.agents.is_none() => cadrega_i18n::t("shell.panel.subagents"),
        (TabKind::Widgets, "Widget") => cadrega_i18n::t("shell.panel.widgetTabs"),
        (TabKind::Device, "Dispositivo") => cadrega_i18n::t("shell.menu.device"),
        (TabKind::Artifacts, "Artefatti") => cadrega_i18n::t("shell.menu.artifacts"),
        (TabKind::Review, "Revisione") => cadrega_i18n::t("shell.menu.review"),
        (_, title) => title,
    };
    title.to_owned()
}

/// The shell's source files that ask the helper for a page by this name of its query
/// (`SurfaceQuery::…`): every line of every file but its comments, its tests too. The query's own
/// file, the copies of the main line kept for the baseline and the files of tests alone are not
/// the shell asking.
#[cfg(test)]
pub(crate) fn asks_for_page(query: &str) -> Vec<String> {
    fn sources(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
        for entry in std::fs::read_dir(dir).unwrap().flatten() {
            let path = entry.path();
            if path.is_dir() {
                sources(&path, out);
            } else if path.extension().is_some_and(|e| e == "rs") {
                out.push(path);
            }
        }
    }
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    sources(&root, &mut files);
    assert!(files.len() > 100, "the shell's sources were not found");
    let mut found = Vec::new();
    for file in files {
        let shown = file.strip_prefix(&root).unwrap().to_string_lossy().to_string();
        if shown == "protocol.rs" || shown.starts_with("baseline") || shown.ends_with("tests.rs") {
            continue;
        }
        let text = std::fs::read_to_string(&file).unwrap();
        if text.lines().filter(|line| !line.trim_start().starts_with("//")).any(|line| line.contains(query)) {
            found.push(shown);
        }
    }
    found.sort();
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    fn tab(json: serde_json::Value) -> WorkspaceTab {
        serde_json::from_value(json).unwrap()
    }
    #[test]
    fn icons_follow_the_web_build() {
        assert_eq!(tab_icon(&tab(serde_json::json!({ "id": "a", "type": "browser", "title": "" }))), "codexPlusLg");
        assert_eq!(tab_icon(&tab(serde_json::json!({ "id": "a", "type": "browser", "title": "x", "browser": { "tabId": "p", "conversationId": "c" } }))), "codexGlobeTab");
        assert_eq!(tab_icon(&tab(serde_json::json!({ "id": "a", "type": "files", "title": "x", "file": { "path": "src/a.rs" } }))), "cxCodeFile");
        assert_eq!(tab_icon(&tab(serde_json::json!({ "id": "a", "type": "files", "title": "x", "file": { "path": "README.md" } }))), "cxPageLines");
        assert_eq!(tab_icon(&tab(serde_json::json!({ "id": "a", "type": "files", "title": "x", "file": { "path": ".env" } }))), "cxPage");
        assert_eq!(tab_icon(&tab(serde_json::json!({ "id": "a", "type": "files", "title": "Apri file" }))), "cxPage");
        assert_eq!(tab_icon(&tab(serde_json::json!({ "id": "a", "type": "terminal", "title": "Terminale" }))), "codexTerminal");
        // The Widget tab's own filled glyph (codexIcons.ts `codexWidget`): a `codex` name, so the strip draws it at 16 like its neighbours.
        assert_eq!(tab_icon(&tab(serde_json::json!({ "id": "a", "type": "widgets", "title": "Widget" }))), "codexWidget");
        // Voce & Chiamate 3.5: a call live is the phone, a transcript the voice; each says which.
        let live = tab(serde_json::json!({ "id": "v", "type": "voice", "title": "Voce", "voice": { "mode": "live", "callId": "k" } }));
        let transcript = tab(serde_json::json!({ "id": "t", "type": "voice", "title": "Voce", "voice": { "mode": "transcript", "callId": "k" } }));
        assert_eq!((tab_icon(&live), tab_title(&live).as_str()), ("phone", "Voce"));
        assert_eq!((tab_icon(&transcript), tab_title(&transcript).as_str()), ("stVoice", "Trascrizione"));
        assert_eq!(tab_icon_size("codexWidget"), 16.);
        assert_eq!(tab_icon(&tab(serde_json::json!({ "id": "a", "type": "device", "title": "Dispositivo" }))), "codexDevice");
        assert_eq!(tab_icon_size("codexDevice"), 16.);
        assert_eq!(tab_icon_size("codexCanvas"), 16.);
        assert_eq!(tab_icon_size("cxCodeFile"), 18.);
        assert_eq!(tab_title(&tab(serde_json::json!({ "id": "a", "type": "browser", "title": "" }))), "Nuova scheda");
    }

    /// The Artefatti tab (Artefatti v3): its kind as the core sends it and as `workspace.json`
    /// keeps it, its glyph (the sidebar's, at the strip's 16) and its title; no hover card.
    #[test]
    fn the_artifacts_tab_has_its_kind_its_glyph_and_its_title() {
        let doc: cadrega_core_client::WorkspaceState = serde_json::from_value(serde_json::json!({ "tabs": [
            { "id": "a", "owner": "new", "type": "artifacts", "title": "Artefatti" },
            { "id": "b", "owner": "c", "type": "launcher", "artifacts": true, "title": "Artefatti" },
        ] }))
        .unwrap();
        for t in &doc.tabs {
            assert_eq!(t.kind, TabKind::Artifacts, "{}", t.id);
            assert_eq!(tab_icon(t), "codexArtifacts");
            assert_eq!(tab_title(t), "Artefatti");
            assert!(!shows_plus(t), "a tool's tab, never a new one");
            assert!(!preview::has_card(t));
        }
        assert_eq!(tab_icon_size("codexArtifacts"), 16.);
        use gpui::AssetSource;
        let glyph = |name: &str| crate::kit::assets::Assets.load(&format!("icons/{name}.svg")).ok().flatten().map(|b| b.into_owned());
        assert!(glyph("codexArtifacts").is_some() && glyph("codexArtifacts") == glyph("sidebar/artifacts"), "the same two cards in the strip and the sidebar");
    }

    /// The «+» in the icon's place says a tab has not served yet: a virgin tab, never a saved
    /// address to reopen (no page yet, but a page), and no longer once it has content.
    #[test]
    fn plus_marks_a_virgin_tab_not_a_saved_address() {
        let virgin = tab(serde_json::json!({ "id": "a", "type": "browser", "title": "Nuova scheda", "virgin": true }));
        assert!(crate::workspace::is_virgin(&virgin) && shows_plus(&virgin));
        assert_eq!(tab_icon(&virgin), "codexPlusLg");
        // A restored page: no browser.tabId, but its address.
        let saved = tab(serde_json::json!({ "id": "a", "type": "browser", "title": "Docs", "browser": { "conversationId": "c", "url": "https://example.com/" } }));
        assert!(is_new_tab(&saved) && !shows_plus(&saved) && !crate::workspace::is_virgin(&saved));
        assert_eq!(tab_icon(&saved), "codexGlobeTab");
        // Marked virgin but given a page, a pin or a name: real, its own icon.
        for used in [
            serde_json::json!({ "id": "a", "type": "browser", "title": "x", "virgin": true, "browser": { "tabId": "p", "conversationId": "c" } }),
            serde_json::json!({ "id": "a", "type": "browser", "title": "Nuova scheda", "virgin": true, "pinned": true }),
            serde_json::json!({ "id": "a", "type": "browser", "title": "Mia scheda", "virgin": true }),
            serde_json::json!({ "id": "a", "type": "terminal", "title": "Nuova scheda", "virgin": true }),
        ] {
            assert!(!crate::workspace::is_virgin(&tab(used.clone())), "{used}");
        }
    }
}
