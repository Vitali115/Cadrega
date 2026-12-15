//! The model, held to the main line's.
//!
//! In a window of this Mac's this branch changes one thing: a surface opened again and again
//! is held back (the brake). Everything else such a window does with its tabs is the main
//! line's. Three times a reading found the model moved, and three times more the window's own
//! way with a tab, each time where this build decided something for itself. So nothing is
//! decided here any more, and the oracle is mechanical: `main_line` (model.rs) is the main
//! line's own code, copied from its commit by `write_the_copy`, and for documents made here,
//! with two rows of one id in every way there is, each function of the model this build
//! touches or leans on must answer what that copy answers, and so must every short sequence of
//! gestures. `the_copy_is_the_main_line_s` fails if the copy was edited by hand.
//!
//! What is compared: the panel (model.rs `panel`: the tabs listed, the one in front, open,
//! full, the side chat), the page a tab has (shell.rs `page_of`, `browser_page`), the spaces an
//! earlier run left (`lost_spaces`), the window's own copy of the workspace under the gestures
//! it shows at once (workspace.rs `WorkspaceReducer`: a close, a second close before the push,
//! ⌘W, a tab chosen, moved, a chat come in front, a new tab), and what the window itself does
//! with a tab, frame by frame and gesture by gesture: its surface, its page's close, what the
//! browser's row remembers of it (below, «A tab in the window»): the same in everything, the
//! brake off; what the brake does is held by itself.
//!
//! To write the copy again (from the repository's checkout, with its history):
//!   cargo test -p cadrega-shell baseline -- --ignored write_the_copy
use crate::helper::Helper;
use crate::model::{CHAT_TAB, Panel, main_line};
use crate::surfaces::Surfaces;
use crate::workspace::{WorkspaceOp, WorkspaceReducer};
use cadrega_core_client::replica::Reducer;
use cadrega_core_client::{WorkspaceState, WorkspaceTab};
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

// ---- What stands in for the main line's window: the fields its copied methods read, under
// `Shell`'s own names, so that the methods are copied as they are (`copies`).

/// GPUI's context, of which the copied methods only ask a redraw.
pub(crate) struct Context<T>(std::marker::PhantomData<T>);
impl<T> Context<T> {
    pub(crate) fn notify(&mut self) {}
}
pub(crate) struct MainColumn {
    pub(crate) on: bool,
}
/// What the browser's row remembers of its tabs (`BrowserState`'s two fields the methods read).
#[derive(Default)]
pub(crate) struct MainBrowser {
    pub(crate) opening: HashMap<String, String>,
    pub(crate) closing: HashSet<String>,
}
pub(crate) struct MainPanel {
    pub(crate) browser: MainBrowser,
}
pub(crate) struct MainWindow {
    /// The window's own copy of the workspace (`Shell::model`'s).
    pub(crate) doc: Option<WorkspaceState>,
    pub(crate) surfaces: crate::surfaces::main_line::MainLine,
    pub(crate) helper: Helper,
    pub(crate) panel: MainPanel,
    pub(crate) column: MainColumn,
}
impl MainWindow {
    /// `Shell::panel_of`, without what these documents do not have: a Bot's chat, a side chat
    /// of a conversation the state does not know.
    pub(crate) fn panel_of(&self, conversation: &str) -> Panel {
        self.doc.as_ref().map(|doc| main_line::panel(doc, conversation)).unwrap_or_default()
    }
    /// `Shell::workspace_op`: the window's own copy shows the operation at once, as the main
    /// line's reducer applies it (the core is told after, and answers later).
    pub(crate) fn workspace_op(&mut self, op: WorkspaceOp, _cx: &mut Context<Self>) {
        <main_line::WorkspaceReducer as Reducer>::apply(&mut self.doc, &op);
    }
}

/// The commit the copy is taken from: the main line this branch left.
const COMMIT: &str = "c809cb2b";
const COPY: &str = "src/baseline_c809cb2b.rs";
const COPY_SURFACES: &str = "src/baseline_c809cb2b_surfaces.rs";

fn show(file: &str) -> Option<String> {
    let out = std::process::Command::new("git").current_dir(env!("CARGO_MANIFEST_DIR")).args(["show", &format!("{COMMIT}:apps/shell/src/{file}")]).output().ok()?;
    out.status.success().then(|| String::from_utf8(out.stdout).ok()).flatten()
}

/// One item of a source, whole: from the line that starts it to its closing brace at that
/// line's indent, without the indent.
fn item(source: &str, starts: &str) -> String {
    let at = source.find(starts).unwrap_or_else(|| panic!("the main line has no «{starts}»"));
    let line = source[..at].rfind('\n').map_or(0, |i| i + 1);
    let indent = &source[line..at];
    assert!(indent.chars().all(|c| c == ' '), "«{starts}» does not start its line");
    let close = format!("\n{indent}}}\n");
    let end = at + source[at..].find(&close).unwrap_or_else(|| panic!("«{starts}» has no end")) + close.len();
    source[line..end].lines().map(|l| l.strip_prefix(indent).unwrap_or(l)).collect::<Vec<_>>().join("\n") + "\n"
}

fn swap(text: String, from: &str, to: &str) -> String {
    assert_eq!(text.matches(from).count(), 1, "«{from}» is not there once");
    text.replace(from, to)
}

/// A method, whole (`item`), at its four spaces again: for an `impl` of the copy.
fn method(source: &str, starts: &str) -> String {
    item(source, starts).lines().map(|l| if l.is_empty() { String::new() } else { format!("    {l}") }).collect::<Vec<_>>().join("\n") + "\n"
}

/// The copies, made from the main line's sources: its own code, with only what ties a function
/// to the window taken out, each change said here. Two files: the model and the window's part
/// of a tab (`COPY`), and how a surface is opened and closed (`COPY_SURFACES`, which must live
/// under surfaces.rs to reach its layers).
fn copies() -> Option<[(&'static str, String); 2]> {
    let (model, workspace, shell) = (show("model.rs")?, show("workspace.rs")?, show("shell.rs")?);
    let (side, strip, browser, surfaces) = (show("side.rs")?, show("panel/strip.rs")?, show("panel/browser.rs")?, show("surfaces.rs")?);
    // shell.rs `tab_page`: a method that read the row's address from the window; here it is given.
    let tab_page = item(&shell, "pub(crate) fn tab_page(&self, tab: &cadrega_core_client::WorkspaceTab)");
    let tab_page = swap(tab_page, "(&self, tab: &cadrega_core_client::WorkspaceTab)", "(tab: &cadrega_core_client::WorkspaceTab, opening: Option<&str>)");
    let tab_page = swap(tab_page, "self.panel.browser.opening(&tab.id)", "opening");
    // shell.rs `forget_lost_spaces`: the two lines that say which spaces are lost.
    let lost = item(&shell, "fn forget_lost_spaces(&mut self, cx: &mut Context<Self>)");
    let lines: Vec<&str> = lost.lines().filter(|l| l.trim_start().starts_with("let owners =") || l.trim_start().starts_with("let lost:")).collect();
    assert_eq!(lines.len(), 2, "the main line's lost spaces are not two lines");
    let lost = swap(lines.join("\n"), "self.drafts", "drafts");
    // workspace.rs `close_tab`: the panel it reads is the main line's, here.
    let close_tab = swap(item(&workspace, "fn close_tab(doc: &mut WorkspaceState, owner: &str, tab: &str) -> bool"), "crate::model::panel(", "panel(");
    // What the window itself does with a tab, as methods of `Shell`: copied as they are, into an
    // `impl` of what stands in for the window (`MainWindow`, whose fields have `Shell`'s names).
    // One change: `ensure_tab` was private to its file, and is called from this one.
    let window = [
        method(&side, "pub(crate) fn side_chat_of(&self, tab: &cadrega_core_client::WorkspaceTab) -> Option<String>"),
        method(&shell, "fn open_tab(&mut self, tab: &cadrega_core_client::WorkspaceTab, conversation: &str, size: (f32, f32))"),
        method(&shell, "pub(crate) fn tab_page(&self, tab: &cadrega_core_client::WorkspaceTab)"),
        swap(method(&shell, "fn ensure_tab(&mut self, tab: &cadrega_core_client::WorkspaceTab, conversation: &str, size: (f32, f32))"), "    fn ensure_tab(", "    pub(crate) fn ensure_tab("),
        method(&strip, "pub(crate) fn close_tabs_of(&mut self, owner: &str, ids: Vec<String>, cx: &mut Context<Self>)"),
    ]
    .join("\n");
    // What the browser's row remembers of its tabs (panel/browser.rs `BrowserState`), as they are.
    let row = [
        method(&browser, "pub(crate) fn opening(&self, tab: &str) -> Option<&str>"),
        method(&browser, "pub(crate) fn opened(&mut self, tab: &str)"),
        method(&browser, "pub(crate) fn close(&mut self, page: String)"),
        method(&browser, "pub(crate) fn closing(&self, page: &str) -> bool"),
        method(&browser, "pub(crate) fn closed(&mut self, named: &std::collections::HashSet<String>)"),
    ]
    .join("\n");
    let main = [
        format!("// The model as the main line has it: copied from {COMMIT} by baseline.rs (`write_the_copy`).\n// Not to be edited: `the_copy_is_the_main_line_s` compares it with that commit.\n#![allow(dead_code, unused_imports)]\nuse super::{{CHAT_TAB, Panel}};\nuse crate::baseline::{{Context, MainBrowser, MainWindow}};\nuse crate::protocol::{{SurfaceQuery, ToHelper}};\nuse crate::shell::{{Draft, tab_surface}};\nuse crate::workspace::WorkspaceOp;\nuse cadrega_core_client::replica::Reducer;\nuse cadrega_core_client::{{Floating, FloatingAnchor, PanelView, WorkspaceState, WorkspaceTab}};\n"),
        "// ---- model.rs\n".to_string() + &item(&model, "pub fn panel(doc: &WorkspaceState, owner: &str) -> Panel"),
        "// ---- workspace.rs\npub struct WorkspaceReducer;\n\n".to_string() + &item(&workspace, "impl Reducer for WorkspaceReducer"),
        item(&workspace, "fn move_tab(doc: &mut WorkspaceState, owner: &str, from: &str, to: &str) -> bool"),
        close_tab,
        "// ---- shell.rs\n".to_string() + &item(&shell, "pub(crate) fn browser_page(tab: &cadrega_core_client::WorkspaceTab) -> Option<String>"),
        tab_page,
        format!("pub(crate) fn lost_spaces(doc: &WorkspaceState, drafts: &[Draft]) -> std::collections::BTreeSet<String> {{\n{lost}\n    lost\n}}\n"),
        format!("// ---- side.rs, shell.rs, panel/strip.rs: what the window does with a tab\nimpl MainWindow {{\n{window}}}\n"),
        format!("// ---- panel/browser.rs: what the browser's row remembers of its tabs\nimpl MainBrowser {{\n{row}}}\n"),
    ]
    .join("\n");
    // surfaces.rs: a surface opened, asked about and closed, as they are, under names of their
    // own in an `impl` of this build's `Surfaces` (its layers are this build's), and a wrapper
    // that gives them their names back for the window's copied methods.
    let named = |starts: &str, name: &str| swap(method(&surfaces, starts), &format!("pub fn {name}("), &format!("pub fn main_line_{name}("));
    let layers = [
        named("pub fn has(&self, id: &str) -> bool", "has"),
        named("pub fn open(&mut self, helper: &Helper, id: &str, query: SurfaceQuery, size: (f32, f32))", "open"),
        named("pub fn open_browser(&mut self, helper: &Helper, id: &str, tab_id: &str, conversation_id: &str, url: Option<String>, size: (f32, f32))", "open_browser"),
        named("pub fn browser_of(&self, id: &str) -> Option<Option<&str>>", "browser_of"),
        named("pub fn close(&mut self, helper: &Helper, id: &str)", "close"),
    ]
    .join("\n");
    let wrapper = r#"/// The surfaces as the main line's window has them, for what a tab's surface asks of them.
pub(crate) struct MainLine(pub(crate) Surfaces);

impl MainLine {
    pub(crate) fn has(&self, id: &str) -> bool {
        self.0.main_line_has(id)
    }
    pub(crate) fn open(&mut self, helper: &Helper, id: &str, query: SurfaceQuery, size: (f32, f32)) {
        self.0.main_line_open(helper, id, query, size)
    }
    pub(crate) fn open_browser(&mut self, helper: &Helper, id: &str, tab_id: &str, conversation_id: &str, url: Option<String>, size: (f32, f32)) {
        self.0.main_line_open_browser(helper, id, tab_id, conversation_id, url, size)
    }
    pub(crate) fn browser_of(&self, id: &str) -> Option<Option<&str>> {
        self.0.main_line_browser_of(id)
    }
    pub(crate) fn close(&mut self, helper: &Helper, id: &str) {
        self.0.main_line_close(helper, id)
    }
}
"#;
    let surfaces = format!("// A tab's surface as the main line opens and closes it: copied from {COMMIT} by baseline.rs\n// (`write_the_copy`). Not to be edited: `the_copy_is_the_main_line_s` compares it with that commit.\n#![allow(dead_code)]\nuse super::*;\n\n{wrapper}\nimpl Surfaces {{\n{layers}}}\n");
    Some([(COPY, main), (COPY_SURFACES, surfaces)])
}

#[test]
fn the_copy_is_the_main_line_s() {
    // Where the repository's history is (a checkout): the copies are what the commit has. Where
    // it is not (sources alone), they are taken as they are, and said.
    match copies() {
        Some(made) => {
            for (file, made) in made {
                assert_eq!(std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(file)).unwrap(), made, "{file} is not {COMMIT}'s: write it again (see this file's top)");
            }
        }
        None => eprintln!("baseline: no git history to read {COMMIT} from: the copies are taken as they are"),
    }
}

#[test]
#[ignore = "writes the copies of the main line's code: run it on purpose"]
fn write_the_copy() {
    for (file, made) in copies().unwrap_or_else(|| panic!("no git history to read {COMMIT} from")) {
        std::fs::write(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(file), made).unwrap();
    }
}

// ---- Documents with two rows of one id, in every way there is.

pub(crate) struct Dice(u64);
impl Dice {
    pub(crate) fn new(seed: u64) -> Dice {
        Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }
    pub(crate) fn roll(&mut self, sides: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 11) % sides
    }
    pub(crate) fn pick<T: Copy>(&mut self, of: &[T]) -> T {
        of[self.roll(of.len() as u64) as usize]
    }
}

/// Few ids, so that rows share them; the pages a browser tab may show, its own id among them.
pub(crate) const IDS: [&str; 3] = ["t", "u", "v"];
const PAGES: [&str; 4] = ["t", "u", "p1", "p2"];
const OWNERS: [&str; 4] = ["A", "A", "B", "new:1"];
pub(crate) const CHATS: [&str; 4] = ["A", "B", "C", "new:1"];

/// A workspace as a core may send it: up to seven rows whose ids come from three, in one
/// chat's panel or in two, pinned or not, browser tabs with nothing, a chat alone, an address,
/// a page, both; tools, a file, a side chat; each chat's panel there or not, open or not, beside
/// or full, with no tab chosen, one that is there, one that is gone, or the chat itself.
pub(crate) fn document(seed: u64) -> WorkspaceState {
    let mut dice = Dice::new(seed);
    let mut tabs = Vec::new();
    for _ in 0..dice.roll(8) {
        let kind = dice.pick(&["browser", "browser", "browser", "terminal", "files", "chat"]);
        let mut tab = json!({ "id": dice.pick(&IDS), "owner": dice.pick(&OWNERS), "type": kind, "title": "x" });
        if dice.roll(4) == 0 {
            tab["pinned"] = json!(true);
        }
        if kind == "browser" {
            let page = dice.pick(&PAGES);
            match dice.roll(5) {
                0 => {}
                1 => tab["browser"] = json!({ "conversationId": "home" }),
                2 => tab["browser"] = json!({ "conversationId": "home", "url": "https://one.test/" }),
                3 => tab["browser"] = json!({ "conversationId": "home", "tabId": page }),
                _ => tab["browser"] = json!({ "conversationId": "home", "tabId": page, "url": "https://two.test/" }),
            }
        }
        if kind == "chat" {
            tab["chat"] = json!({ "conversationId": "side" });
        }
        tabs.push(tab);
    }
    let mut layouts = serde_json::Map::new();
    for chat in ["A", "B", "new:1", "new:2"] {
        if dice.roll(4) == 0 {
            continue;
        }
        let active = match dice.roll(6) {
            0 => json!(null),
            1 => json!("gone"),
            2 => json!("chat"),
            _ => json!(dice.pick(&IDS)),
        };
        layouts.insert(chat.to_string(), json!({ "open": dice.roll(3) != 0, "view": dice.pick(&["side", "side", "full"]), "active": active }));
    }
    let mut doc = json!({ "swapped": dice.roll(2) == 0, "width": 400 + dice.roll(300), "tabs": tabs });
    if dice.roll(6) != 0 {
        doc["layouts"] = serde_json::Value::Object(layouts);
    }
    serde_json::from_value(doc).unwrap()
}

/// How many of the documents have two rows of one id in one chat's panel, and in two chats'.
fn shared_ids(doc: &WorkspaceState) -> (bool, bool) {
    let rows = |chat: &str| -> Vec<&WorkspaceTab> { doc.tabs.iter().filter(|t| t.pinned.unwrap_or(false) || t.owner.as_deref() == Some(chat)).collect() };
    let within = CHATS.iter().any(|chat| {
        let rows = rows(chat);
        rows.iter().enumerate().any(|(i, a)| rows[..i].iter().any(|b| b.id == a.id))
    });
    let between = doc.tabs.iter().enumerate().any(|(i, a)| doc.tabs[..i].iter().any(|b| b.id == a.id && b.owner != a.owner && !a.pinned.unwrap_or(false) && !b.pinned.unwrap_or(false)));
    (within, between)
}

const DOCUMENTS: u64 = 4000;

#[test]
fn the_documents_have_two_rows_of_one_id_in_every_way() {
    let (mut within, mut between, mut neither) = (0, 0, 0);
    for seed in 0..DOCUMENTS {
        let (w, b) = shared_ids(&document(seed));
        within += w as u32;
        between += b as u32;
        neither += (!w && !b) as u32;
    }
    assert!(within > 1000 && between > 500 && neither > 500, "{within} within a panel, {between} between two, {neither} with none");
}

#[test]
fn the_panel_is_the_main_line_s_for_every_document() {
    for seed in 0..DOCUMENTS {
        let doc = document(seed);
        for chat in CHATS {
            assert_eq!(format!("{:?}", crate::model::panel(&doc, chat)), format!("{:?}", main_line::panel(&doc, chat)), "seed {seed}, chat {chat}: {doc:?}");
        }
    }
}

#[test]
fn the_page_a_tab_has_is_the_main_line_s_for_every_row() {
    for seed in 0..DOCUMENTS {
        let doc = document(seed);
        for tab in &doc.tabs {
            assert_eq!(crate::shell::browser_page(tab), main_line::browser_page(tab), "seed {seed}: {tab:?}");
            // With no address in its row, and with one (a new tab's first page, opening; left
            // there too for a tab that became a tool before its page was said).
            for opening in [None, Some("https://typed.test/")] {
                assert_eq!(crate::shell::page_of(tab, opening, false), main_line::tab_page(tab, opening), "seed {seed}, opening {opening:?}: {tab:?}");
                // The one difference declared: in a window on another Computer, never a page of this Mac's.
                assert_eq!(crate::shell::page_of(tab, opening, true), None);
            }
        }
    }
}

#[test]
fn the_spaces_an_earlier_run_left_are_the_main_line_s() {
    use crate::shell::Draft;
    for seed in 0..DOCUMENTS {
        let doc = document(seed);
        for drafts in [vec![], vec!["new:1"], vec!["new:1", "new:2"]] {
            let drafts: Vec<Draft> = drafts.into_iter().map(|id| Draft { id: id.to_string(), directory: String::new() }).collect();
            assert_eq!(crate::shell::lost_spaces(&doc, &drafts, false), main_line::lost_spaces(&doc, &drafts), "seed {seed}");
            // The one difference declared: a window on another Computer takes none for lost.
            assert!(crate::shell::lost_spaces(&doc, &drafts, true).is_empty());
        }
    }
}

/// A gesture, as the window turns it into operations on its own copy of the workspace.
#[derive(Clone, Copy, Debug)]
enum Gesture {
    /// × on a tab of the strip.
    Close,
    /// ⌘W: the tab in front, as the panel says which it is.
    CloseInFront,
    Select,
    SelectChat,
    Move,
    /// A chat come in front, a pinned tab in front of the one it left or not.
    Focus,
    /// «+»: a new tab (the core's to make: the copy shows it when its document comes).
    Open,
    /// A new chat's tab given the browser's home.
    Own,
}
const GESTURES: [Gesture; 8] = [Gesture::Close, Gesture::CloseInFront, Gesture::Select, Gesture::SelectChat, Gesture::Move, Gesture::Focus, Gesture::Open, Gesture::Own];

#[test]
fn every_short_sequence_of_gestures_leaves_the_copy_as_the_main_line_s_does() {
    // The window's own copy shows a gesture at once and the core answers later: a second ⌘W
    // before the push acts on what the first left. Astra's reading of 240d9388: rows T, U, T, V
    // with V in front; after the first close the core and the main line have T in front, and
    // this build, reading its panel without the second T, had U, which the second ⌘W closed.
    let mut closes = 0;
    for seed in 0..DOCUMENTS {
        let mut dice = Dice::new(seed ^ 0xC0FFEE);
        let (mut here, mut there) = (Some(document(seed)), Some(document(seed)));
        let mut done = Vec::new();
        for step in 0..4 {
            let chat = dice.pick(&["A", "A", "B", "new:1"]);
            let gesture = if step > 0 && dice.roll(3) == 0 { Gesture::CloseInFront } else { dice.pick(&GESTURES) };
            let tab = dice.pick(&IDS).to_string();
            // The tab in front, each by its own panel: if they differ, the gesture has two targets.
            let front = (crate::model::panel(here.as_ref().unwrap(), chat).active, main_line::panel(there.as_ref().unwrap(), chat).active);
            assert_eq!(front.0, front.1, "seed {seed}: the tab in front of {chat} after {done:?}");
            let op = match gesture {
                Gesture::Close => WorkspaceOp::TabClose { owner: chat.into(), tab },
                Gesture::CloseInFront => match front.0.filter(|active| active != crate::model::CHAT_TAB) {
                    Some(active) => WorkspaceOp::TabClose { owner: chat.into(), tab: active },
                    None => continue,
                },
                Gesture::Select => WorkspaceOp::TabSelect { owner: chat.into(), tab },
                Gesture::SelectChat => WorkspaceOp::TabSelect { owner: chat.into(), tab: crate::model::CHAT_TAB.into() },
                Gesture::Move => WorkspaceOp::TabMove { owner: chat.into(), from: tab, to: dice.pick(&IDS).into() },
                Gesture::Focus => WorkspaceOp::Focus { owner: chat.into(), at: 1_795_000_000_000 + step, pinned: (dice.roll(2) == 0).then(|| (tab, dice.roll(2) == 0)) },
                Gesture::Open => WorkspaceOp::Other(json!({ "type": "tab.new", "owner": chat, "id": "w" })),
                Gesture::Own => WorkspaceOp::BrowserOwn { tab, home: "home".into() },
            };
            closes += matches!(op, WorkspaceOp::TabClose { .. }) as u32;
            done.push(format!("{op:?}"));
            let changed = (<WorkspaceReducer as Reducer>::apply(&mut here, &op), <main_line::WorkspaceReducer as Reducer>::apply(&mut there, &op));
            assert_eq!(changed.0, changed.1, "seed {seed}: whether {done:?} changed the copy");
            assert_eq!(here, there, "seed {seed}: the copy after {done:?}");
            for chat in CHATS {
                assert_eq!(format!("{:?}", crate::model::panel(here.as_ref().unwrap(), chat)), format!("{:?}", main_line::panel(there.as_ref().unwrap(), chat)), "seed {seed}, chat {chat}: the panel after {done:?}");
            }
        }
    }
    assert!(closes > 2000, "{closes} closes tried");
}

#[test]
fn two_cmd_w_before_the_push_close_what_the_main_line_closes() {
    // Astra's case, as she wrote it: T, U, T, V with V in front.
    let row = |id: &str, kind: &str| json!({ "id": id, "owner": "A", "type": kind, "title": id });
    let doc: WorkspaceState = serde_json::from_value(json!({
        "swapped": false, "width": 500,
        "layouts": { "A": { "open": true, "view": "side", "active": "v" } },
        "tabs": [row("t", "browser"), row("u", "browser"), row("t", "browser"), row("v", "terminal")]
    }))
    .unwrap();
    let mut here = Some(doc);
    let mut closed = Vec::new();
    for _ in 0..2 {
        let front = crate::model::panel(here.as_ref().unwrap(), "A").active.unwrap();
        closed.push(front.clone());
        assert!(<WorkspaceReducer as Reducer>::apply(&mut here, &WorkspaceOp::TabClose { owner: "A".into(), tab: front }));
    }
    // V, then T (the row before V): never U.
    assert_eq!(closed, ["v", "t"]);
    assert_eq!(here.unwrap().tabs.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), ["u"]);
}

// ---- A tab in the window: its surface, its page's close, what its row remembers.
//
// Two windows side by side, on the same documents and the same gestures.
// - `There`, the main line's: its own `ensure_tab`, `open_tab`, `tab_page`, `close_tabs_of`,
//   its row's memory and its way to open and close a surface, all copied from the commit
//   (`copies`), with no brake on a surface opened again and again.
// - `Here`, this build's: the functions `Shell` itself calls (shell.rs `ensure_tab_of`,
//   panel/strip.rs `close_tabs_here`) on its real `Surfaces`. Its brake is off
//   (`Surfaces::test_unbraked`): the brake only ever leaves an opening out, and with it on the
//   comparison would end at a surface's sixth opening. What the brake does is held by itself
//   (`the_brake_only_leaves_openings_out`, and shell.rs `tab_tests`).
// After every step, for EVERY document, two rows of one id or not, with no clause:
// - the workspace, the panels, the memory in the browser's row (the addresses being opened,
//   the pages closing) are the same;
// - the helper is told the same, message for message, whole, in every frame: about its pages
//   (what a × or a ⌘W closes) and about each surface, also where the main line opens and
//   closes a surface in turn for ever (it is stopped after the step's frames);
// - each living surface was opened by the same message (its `SurfaceQuery`, its page).
// In a window of this Mac's this build runs the main line's functions (`TabWindow`), so this
// holds by construction; the oracle is here to say so of the whole way, the close included.

/// What a window's helper was told, read as the helper gets it.
struct Ear {
    stream: std::os::unix::net::UnixStream,
    rest: Vec<u8>,
    heard: Vec<serde_json::Value>,
    /// The message each living surface was opened by: its `SurfaceQuery`, or its page.
    living: BTreeMap<String, serde_json::Value>,
}
impl Ear {
    fn new(stream: std::os::unix::net::UnixStream) -> Ear {
        stream.set_nonblocking(true).unwrap();
        Ear { stream, rest: Vec::new(), heard: Vec::new(), living: BTreeMap::new() }
    }
    /// Reads what was written (the socket holds little: read after every asking). Each message
    /// is kept whole. One thing is taken out of it: the generation the line gives a surface's
    /// id (`tab:t#3`, helper.rs `wire`), which counts the openings on that line, the very thing
    /// the two windows may differ in.
    fn listen(&mut self) {
        use std::io::Read;
        let mut buffer = [0u8; 16384];
        loop {
            match self.stream.read(&mut buffer) {
                Ok(0) => break,
                Ok(n) => self.rest.extend_from_slice(&buffer[..n]),
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => break,
                Err(error) => panic!("the helper's end of the socket: {error}"),
            }
        }
        while let Some(at) = self.rest.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = self.rest.drain(..=at).collect();
            let mut value: serde_json::Value = serde_json::from_slice(&line[..line.len() - 1]).unwrap();
            let surface = value["type"].as_str().is_some_and(|kind| kind.starts_with("surface."));
            if let Some(id) = value["id"].as_str().filter(|_| surface).and_then(|id| id.split_once('#')).map(|(id, _)| id.to_string()) {
                value["id"] = json!(id);
            }
            // The original close has no disposition for a browser home. Verify that
            // extension against the live document, then compare every original wire field.
            if let Some(flag) = value.as_object_mut().unwrap().remove("replaceHome") {
                assert_eq!(flag, true);
                assert_eq!(value["type"], "surface.close");
                let id = value["id"].as_str().unwrap();
                assert!(id.starts_with("tab:"));
                assert_eq!(self.living[id]["query"]["surface"], "tab");
            }
            if let Some(id) = value["id"].as_str().filter(|_| surface) {
                match value["type"].as_str() {
                    Some("surface.open" | "surface.browser") => drop(self.living.insert(id.to_string(), value.clone())),
                    Some("surface.close") => drop(self.living.remove(id)),
                    _ => {}
                }
            }
            self.heard.push(value);
        }
    }
    fn take(&mut self) -> Vec<serde_json::Value> {
        self.listen();
        std::mem::take(&mut self.heard)
    }
}

type Remembered = (BTreeMap<String, String>, BTreeSet<String>);

/// A window, as far as a tab goes.
trait Side {
    fn doc(&mut self) -> &mut Option<WorkspaceState>;
    fn panel(&self, chat: &str) -> Panel;
    /// The page a tab has, to this window's own way of asking.
    fn page(&self, tab: &WorkspaceTab) -> Option<(String, Option<String>)>;
    fn remembered(&self) -> Remembered;
    fn open_at(&mut self, tab: String, url: String);
    fn closed(&mut self, named: &HashSet<String>);
    fn new_frame(&mut self);
    /// The person pressed a key or a button.
    fn acted(&mut self);
    fn ensure(&mut self, front: &str, tab: &WorkspaceTab, chat: &str, size: (f32, f32));
    /// `close_tabs_of`: a × on a tab, ⌘W.
    fn close(&mut self, owner: &str, ids: Vec<String>);
    fn apply(&mut self, op: &WorkspaceOp) -> bool;
    fn shows(&self, surface: &str) -> Option<Option<String>>;
    fn surfaces(&self) -> Vec<String>;
    fn drop_surface(&mut self, surface: &str);
    fn take(&mut self) -> Vec<serde_json::Value>;
    fn living(&self) -> &BTreeMap<String, serde_json::Value>;
}

struct Here {
    doc: Option<WorkspaceState>,
    surfaces: Surfaces,
    helper: Helper,
    browser: crate::panel::browser::BrowserState,
    column: bool,
    ear: Ear,
}
impl Side for Here {
    fn doc(&mut self) -> &mut Option<WorkspaceState> {
        &mut self.doc
    }
    fn panel(&self, chat: &str) -> Panel {
        self.doc.as_ref().map(|doc| crate::model::panel(doc, chat)).unwrap_or_default()
    }
    fn page(&self, tab: &WorkspaceTab) -> Option<(String, Option<String>)> {
        crate::shell::page_of(tab, self.browser.opening(&tab.id), false)
    }
    fn remembered(&self) -> Remembered {
        self.browser.remembered()
    }
    fn open_at(&mut self, tab: String, url: String) {
        self.browser.open_at(tab, url);
    }
    fn closed(&mut self, named: &HashSet<String>) {
        self.browser.closed(named);
    }
    fn new_frame(&mut self) {
        self.surfaces.new_frame();
    }
    fn acted(&mut self) {
        self.surfaces.acted();
    }
    fn ensure(&mut self, front: &str, tab: &WorkspaceTab, chat: &str, size: (f32, f32)) {
        crate::shell::ensure_tab_of(&mut self.surfaces, &self.helper, &mut self.browser, self.doc.as_ref(), front, self.column, false, tab, chat, size);
        self.ear.listen();
    }
    fn close(&mut self, owner: &str, ids: Vec<String>) {
        let panel = self.panel(owner);
        crate::panel::strip::close_tabs_here(&mut self.surfaces, &self.helper, &mut self.browser, &panel, &ids, false);
        for id in ids {
            <WorkspaceReducer as Reducer>::apply(&mut self.doc, &WorkspaceOp::TabClose { owner: owner.to_string(), tab: id });
        }
        self.ear.listen();
    }
    fn apply(&mut self, op: &WorkspaceOp) -> bool {
        <WorkspaceReducer as Reducer>::apply(&mut self.doc, op)
    }
    fn shows(&self, surface: &str) -> Option<Option<String>> {
        self.surfaces.browser_of(surface).map(|page| page.map(str::to_string))
    }
    fn surfaces(&self) -> Vec<String> {
        self.surfaces.ids().cloned().collect()
    }
    fn drop_surface(&mut self, surface: &str) {
        self.surfaces.close(&self.helper, surface);
        self.ear.listen();
    }
    fn take(&mut self) -> Vec<serde_json::Value> {
        self.ear.take()
    }
    fn living(&self) -> &BTreeMap<String, serde_json::Value> {
        &self.ear.living
    }
}

struct There {
    window: MainWindow,
    ear: Ear,
}
impl Side for There {
    fn doc(&mut self) -> &mut Option<WorkspaceState> {
        &mut self.window.doc
    }
    fn panel(&self, chat: &str) -> Panel {
        self.window.panel_of(chat)
    }
    fn page(&self, tab: &WorkspaceTab) -> Option<(String, Option<String>)> {
        self.window.tab_page(tab)
    }
    fn remembered(&self) -> Remembered {
        (self.window.panel.browser.opening.clone().into_iter().collect(), self.window.panel.browser.closing.iter().cloned().collect())
    }
    fn open_at(&mut self, tab: String, url: String) {
        // The main line's own line (panel/browser.rs `browser_go_typed`).
        self.window.panel.browser.opening.insert(tab, url);
    }
    fn closed(&mut self, named: &HashSet<String>) {
        self.window.panel.browser.closed(named);
    }
    fn new_frame(&mut self) {}
    fn acted(&mut self) {}
    fn ensure(&mut self, _front: &str, tab: &WorkspaceTab, chat: &str, size: (f32, f32)) {
        self.window.ensure_tab(tab, chat, size);
        self.ear.listen();
    }
    fn close(&mut self, owner: &str, ids: Vec<String>) {
        self.window.close_tabs_of(owner, ids, &mut Context(std::marker::PhantomData));
        self.ear.listen();
    }
    fn apply(&mut self, op: &WorkspaceOp) -> bool {
        <main_line::WorkspaceReducer as Reducer>::apply(&mut self.window.doc, op)
    }
    fn shows(&self, surface: &str) -> Option<Option<String>> {
        self.window.surfaces.browser_of(surface).map(|page| page.map(str::to_string))
    }
    fn surfaces(&self) -> Vec<String> {
        self.window.surfaces.0.ids().cloned().collect()
    }
    fn drop_surface(&mut self, surface: &str) {
        self.window.surfaces.close(&self.window.helper, surface);
        self.ear.listen();
    }
    fn take(&mut self) -> Vec<serde_json::Value> {
        self.ear.take()
    }
    fn living(&self) -> &BTreeMap<String, serde_json::Value> {
        &self.ear.living
    }
}

/// Where a case begins: the workspace, the addresses the browser's row is already opening, the
/// chat in front, the chats a swipe would bring next, whether side chats are drawn natively.
#[derive(Clone, Debug)]
struct Start {
    doc: WorkspaceState,
    opening: Vec<(String, String)>,
    front: String,
    near: Vec<String>,
    column: bool,
}

fn sides(start: &Start) -> (Here, There) {
    sides_braked(start, false)
}

/// `braked`: this build's window with its brake on, as the app has it.
fn sides_braked(start: &Start, braked: bool) -> (Here, There) {
    let (helper, theirs) = Helper::piped();
    let mut here = Here { doc: Some(start.doc.clone()), surfaces: Surfaces::new(), helper, browser: Default::default(), column: start.column, ear: Ear::new(theirs) };
    here.surfaces.test_ack_clean_closes();
    if !braked {
        here.surfaces.test_unbraked();
    }
    let (helper, theirs) = Helper::piped();
    let window = MainWindow {
        doc: Some(start.doc.clone()),
        surfaces: crate::surfaces::main_line::MainLine(Surfaces::new()),
        helper,
        panel: MainPanel { browser: MainBrowser::default() },
        column: MainColumn { on: start.column },
    };
    let mut there = There { window, ear: Ear::new(theirs) };
    for (tab, url) in &start.opening {
        here.open_at(tab.clone(), url.clone());
        there.open_at(tab.clone(), url.clone());
    }
    (here, there)
}

/// What happens to a window: the person's gestures, and what the core sends it meanwhile.
#[derive(Clone, Debug)]
enum Step {
    /// Nothing: frames pass.
    Wait,
    /// × on a tab of a chat's strip (`close_tabs_of`).
    Close { chat: String, tab: String },
    /// ⌘W: the tab in front of the chat in front (`front_tab`, `close_tabs`).
    CloseInFront,
    Select { chat: String, tab: String },
    Move { chat: String, from: String, to: String },
    /// A chat comes in front.
    Front { chat: String, pinned: Option<(String, bool)> },
    /// Which chats a swipe would bring next: their tab in front is made ready.
    Near(Vec<String>),
    /// The person gives an address to the new tab in front, and the core has not said its page
    /// yet: the row opens it under the tab's id and remembers the address (`browser_go_typed`,
    /// `Given::Open`). An address written, not yet confirmed.
    Address { url: String },
    /// The core's document: a tab became a tool (`tool.open` in its place).
    Becomes { chat: String, tab: String, kind: &'static str },
    /// The core's document: a new chat's space becomes a chat's at its first message
    /// (`draft.adopt`): its tabs are that chat's, its panel too, and the window follows.
    Adopted { draft: String, chat: String },
    /// The core's document: the browser no longer names a page (`browser.sync` without it): the
    /// rows that showed it go, and no other (workspace-state.ts `syncBrowser`). The way out of
    /// two rows of one id that no gesture makes.
    Retired { page: String },
    /// Several of the core's documents before the window draws again.
    Together(Vec<Step>),
    /// The core's document: the helper published a page, late (`browser.sync`). It is the page
    /// of the tab that names it; else of a browser tab of its own id with no page; else a new
    /// row of its id, even where a tab of that id is already there (workspace-state.ts
    /// `syncBrowser`).
    Published { page: String, chat: String },
}

/// The core's two documents, the same on both sides (no code of either line decides them).
fn becomes(doc: &mut WorkspaceState, chat: &str, tab: &str, kind: &str) {
    if let Some(row) = doc.tabs.iter_mut().find(|t| t.id == tab && t.owner.as_deref() == Some(chat)) {
        row.kind = serde_json::from_value(json!(kind)).unwrap();
        row.browser = None;
    }
}
fn adopted(doc: &mut WorkspaceState, draft: &str, chat: &str) {
    for row in doc.tabs.iter_mut().filter(|t| t.owner.as_deref() == Some(draft)) {
        row.owner = Some(chat.to_string());
    }
    if let Some(layouts) = doc.layouts.as_mut()
        && let Some(layout) = layouts.remove(draft)
        && (layout.open || !layouts.contains_key(chat))
    {
        layouts.insert(chat.to_string(), layout);
    }
}
fn retired(doc: &mut WorkspaceState, page: &str) {
    doc.tabs.retain(|t| t.browser.as_ref().is_none_or(|b| b.tab_id.as_deref() != Some(page)));
}
fn published(doc: &mut WorkspaceState, page: &str, chat: &str) {
    if doc.tabs.iter().any(|t| t.browser.as_ref().is_some_and(|b| b.tab_id.as_deref() == Some(page))) {
        return;
    }
    let browser: cadrega_core_client::BrowserTab = serde_json::from_value(json!({ "tabId": page, "conversationId": chat, "url": "https://late.test/" })).unwrap();
    match doc.tabs.iter_mut().find(|t| t.id == page && matches!(t.kind, cadrega_core_client::TabKind::Browser) && t.browser.as_ref().is_none_or(|b| b.tab_id.is_none())) {
        Some(row) => row.browser = Some(browser),
        None => doc.tabs.push(serde_json::from_value(json!({ "id": page, "owner": chat, "type": "browser", "title": "", "browser": browser })).unwrap()),
    }
}

/// A frame, as the window makes it: the tab in front of the chat in front (`place_home`); the
/// pages no tab names any more are closed (`keep_tabs`, `closed`); every tab of the chat in
/// front kept ready, each row as the panel lists it; the tab in front of each chat near; and
/// the surfaces of the tabs no row asked for closed. Returns the rows asked for.
fn frame(side: &mut dyn Side, front: &str, near: &[String]) -> Vec<WorkspaceTab> {
    side.new_frame();
    let mut wanted: Vec<String> = Vec::new();
    let mut met: Vec<WorkspaceTab> = Vec::new();
    let panel = side.panel(front);
    if let Some(tab) = panel.active.as_ref().filter(|active| panel.open && *active != CHAT_TAB).and_then(|active| panel.tabs.iter().find(|t| &t.id == active)) {
        side.ensure(front, tab, front, (613., 720.));
        met.push(tab.clone());
    }
    let named: HashSet<String> = side.doc().as_ref().map(|doc| doc.tabs.iter().filter_map(main_line::browser_page).collect()).unwrap_or_default();
    side.closed(&named);
    for tab in panel.tabs.iter().take(8) {
        wanted.push(tab.id.clone());
        side.ensure(front, tab, front, (613., 776.));
        met.push(tab.clone());
    }
    for chat in near.iter().filter(|chat| *chat != front) {
        let panel = side.panel(chat);
        let Some(active) = panel.active.clone().filter(|active| panel.open && active != CHAT_TAB) else { continue };
        let Some(tab) = panel.tabs.iter().find(|t| t.id == active) else { continue };
        side.ensure(front, tab, chat, (613., 720.));
        met.push(tab.clone());
        wanted.push(active);
    }
    // (In the order of their names: the window closes them in its map's order, which is no order.)
    let mut open = side.surfaces();
    open.sort();
    for surface in open {
        if surface.starts_with("tab:") && !wanted.iter().any(|tab| crate::shell::tab_surface(tab) == surface) {
            side.drop_surface(&surface);
        }
    }
    met
}

/// One step on one window. `front` and `near` are the case's, changed by the step.
fn step(side: &mut dyn Side, front: &mut String, near: &mut Vec<String>, step: &Step) {
    match step {
        Step::Wait => {}
        Step::Close { chat, tab } => {
            side.acted();
            side.close(chat, vec![tab.clone()]);
        }
        Step::CloseInFront => {
            side.acted();
            let panel = side.panel(front);
            if let Some(tab) = panel.active.filter(|active| panel.open && active != CHAT_TAB) {
                side.close(front, vec![tab]);
            }
        }
        Step::Select { chat, tab } => {
            side.acted();
            side.apply(&WorkspaceOp::TabSelect { owner: chat.clone(), tab: tab.clone() });
        }
        Step::Move { chat, from, to } => {
            side.acted();
            side.apply(&WorkspaceOp::TabMove { owner: chat.clone(), from: from.clone(), to: to.clone() });
        }
        Step::Front { chat, pinned } => {
            side.acted();
            *front = chat.clone();
            side.apply(&WorkspaceOp::Focus { owner: chat.clone(), at: 1_795_000_000_000, pinned: pinned.clone() });
        }
        Step::Near(chats) => *near = chats.clone(),
        Step::Address { url } => {
            side.acted();
            let panel = side.panel(front);
            let tab = panel.active.as_ref().filter(|_| panel.open).and_then(|active| panel.tabs.iter().find(|t| &t.id == active && matches!(t.kind, cadrega_core_client::TabKind::Browser)));
            // With a page it is a navigation, the commands' matter (panel/browser.rs); with none,
            // the row opens the tab's first page.
            if let Some(tab) = tab.filter(|tab| side.page(tab).is_none()) {
                side.open_at(tab.id.clone(), url.clone());
            }
        }
        Step::Becomes { chat, tab, kind } => {
            if let Some(doc) = side.doc() {
                becomes(doc, chat, tab, kind);
            }
        }
        Step::Published { page, chat } => {
            if let Some(doc) = side.doc() {
                published(doc, page, chat);
            }
        }
        Step::Adopted { draft, chat } => {
            if let Some(doc) = side.doc() {
                adopted(doc, draft, chat);
            }
            if front == draft {
                *front = chat.clone();
            }
        }
        Step::Retired { page } => {
            if let Some(doc) = side.doc() {
                retired(doc, page);
            }
        }
        Step::Together(steps) => {
            for at in steps {
                self::step(side, front, near, at);
            }
        }
    }
}

/// The frames a step is followed by. The main line's window, where it opens and closes a
/// surface in turn, never ends: it is stopped after these, and so is this build's.
const FRAMES: usize = 5;

/// What a case came to, for the counts.
#[derive(Default)]
struct Told {
    /// Surfaces (by step) told as the main line's window tells them: all that were tried.
    same: u32,
    /// Of those, the ones of a tab whose id two rows have.
    shared: u32,
    /// Of all, the ones both windows went on closing and opening to the last frame.
    turning: u32,
    /// Steps that left an address in the row's memory, and pages closed.
    remembering: u32,
    closes: u32,
}

/// The oracle: one case on the two windows, compared after every step.
fn held(name: &str, start: &Start, steps: &[Step], told: &mut Told) {
    let (mut here, mut there) = sides(start);
    let (mut front, mut near) = (start.front.clone(), start.near.clone());
    let surface = |message: &serde_json::Value| message["type"].as_str().is_some_and(|kind| kind.starts_with("surface."));
    let mut done: Vec<&Step> = Vec::new();
    // Before any gesture the windows are drawn: frames pass.
    for at in std::iter::once(&Step::Wait).chain(steps) {
        done.push(at);
        let case = format!("{name}: {start:?}\nafter {done:?}");
        let was = (front.clone(), near.clone());
        for side in [&mut here as &mut dyn Side, &mut there] {
            (front, near) = was.clone();
            step(side, &mut front, &mut near, at);
        }
        // The step and its frames, and the last frame by itself: [here, there].
        let mut said: [Vec<serde_json::Value>; 2] = Default::default();
        let mut last: [Vec<serde_json::Value>; 2] = Default::default();
        for at in 0..FRAMES {
            for (which, side) in [&mut here as &mut dyn Side, &mut there].into_iter().enumerate() {
                frame(side, &front, &near);
                let heard = side.take();
                if at + 1 == FRAMES {
                    last[which] = heard.clone();
                }
                said[which].extend(heard);
            }
        }
        assert_eq!(here.doc, there.window.doc, "the workspace\n{case}");
        for chat in CHATS {
            assert_eq!(format!("{:?}", here.panel(chat)), format!("{:?}", there.panel(chat)), "the panel of {chat}\n{case}");
        }
        assert_eq!(here.remembered(), there.remembered(), "what the browser's row remembers (addresses being opened, pages closing)\n{case}");
        // Every message, whole, in its order: the pages' and the surfaces' together.
        if said[0] != said[1] {
            let at = said[0].iter().zip(&said[1]).position(|(ours, theirs)| ours != theirs).unwrap_or(said[0].len().min(said[1].len()));
            panic!("the helper is told something else than by the main line's window, from message {at}:\nhere  {:?}\nthere {:?}\n{case}", said[0].get(at), said[1].get(at));
        }
        assert_eq!(here.living(), there.living(), "a living surface was not opened as in the main line's window\n{case}");
        for id in here.living().keys() {
            assert_eq!(here.shows(id), there.shows(id), "what {id} shows\n{case}");
        }
        told.remembering += !here.remembered().0.is_empty() as u32;
        told.closes += said[0].iter().filter(|m| m["type"] == "browser.action" && m["action"]["action"] == "close").count() as u32;
        let rows = |id: &str| here.doc.as_ref().map_or(0, |doc| doc.tabs.iter().filter(|t| crate::shell::tab_surface(&t.id) == id).count());
        let named: BTreeSet<String> = said[0].iter().filter(|m| surface(m)).filter_map(|m| m["id"].as_str().map(String::from)).chain(here.living().keys().cloned()).collect();
        for id in named {
            told.same += 1;
            told.shared += (rows(&id) > 1) as u32;
            told.turning += last[0].iter().any(|m| surface(m) && m["id"] == id) as u32;
        }
    }
}

fn workspace(layouts: serde_json::Value, tabs: serde_json::Value) -> WorkspaceState {
    serde_json::from_value(json!({ "swapped": false, "width": 613, "layouts": layouts, "tabs": tabs })).unwrap()
}
fn tool(id: &str, owner: &str, kind: &str) -> serde_json::Value {
    json!({ "id": id, "owner": owner, "type": kind, "title": id })
}
fn page(id: &str, owner: &str, page: &str) -> serde_json::Value {
    json!({ "id": id, "owner": owner, "type": "browser", "title": id, "browser": { "tabId": page, "conversationId": owner, "url": "https://editor.test/" } })
}
fn in_front(tab: &str) -> serde_json::Value {
    json!({ "open": true, "view": "side", "active": tab })
}

/// The cases the readings of this branch found (GPT-6.2 Astra's), as a start and its steps and
/// nothing else, and the two documents with two rows of one id the real core makes in an
/// ordinary window (`packages/client/src/workspace-browser-two-helpers.test.ts`, its KNOWN
/// tests). In a window of this Mac's each is now the main line's window, whatever that does:
/// the readings found them where this build decided for itself, which it no longer does.
/// (The one that is not here is the menu opened on a page while another comes in front: whom
/// a command goes to is held in panel/browser.rs, by a table, because the main line gives its
/// commands from inside GPUI's listeners and there is no function of it to copy.)
fn found() -> Vec<(&'static str, Start, Vec<Step>)> {
    let s = |text: &str| text.to_string();
    let close = |chat: &str, tab: &str| Step::Close { chat: s(chat), tab: s(tab) };
    let start = |doc: WorkspaceState, opening: &[&str], front: &str, near: &[&str]| Start { doc, opening: opening.iter().map(|tab| (s(tab), s("https://editor.test/"))).collect(), front: s(front), near: near.iter().map(|chat| s(chat)).collect(), column: false };
    let both = || json!({ "A": in_front("t"), "B": in_front("t") });
    let new_tab = |owner: &str| json!({ "id": "t", "owner": owner, "type": "browser", "title": "t" });
    let adopt = || Step::Adopted { draft: s("new:1"), chat: s("A") };
    let mut cases = vec![
        // ---- The two documents the real core makes, with two rows of one id.
        // A sync that came while a new tab's own page was opening: the tab has an agent's
        // page, and a second row of its id has the page opened under that id. The main line
        // shows the two pages in turn, twice a frame, for ever (the brake holds it here).
        (KNOWN[0], start(workspace(json!({ "A": in_front("t") }), json!([page("t", "A", "p1"), page("t", "A", "t")])), &[], "A", &[]), vec![Step::Wait]),
        // A new tab that became a tool while its page was opening, and the page then said: a
        // terminal, and a second row of its id with the page. The same turning.
        (KNOWN[1], start(workspace(json!({ "A": in_front("t") }), json!([tool("t", "A", "terminal"), page("t", "A", "t")])), &[], "A", &[]), vec![Step::Wait]),
        // ---- The readings' cases.
        // cd515ccf: a File tab adopted by its chat while its row remembers an address.
        ("a File tab adopted by its chat while its row remembers an address", start(workspace(json!({ "new:1": in_front("t") }), json!([tool("t", "new:1", "files")])), &["t"], "new:1", &[]), vec![adopt(), Step::Wait]),
        (
            "a File tab adopted by its chat over the page its row had opened",
            start(workspace(json!({ "new:1": in_front("t") }), json!([new_tab("new:1")])), &[], "new:1", &[]),
            vec![Step::Address { url: s("https://editor.test/") }, Step::Becomes { chat: s("new:1"), tab: s("t"), kind: "files" }, adopt(), Step::Wait],
        ),
        ("a File tab adopted by its chat", start(workspace(json!({ "new:1": in_front("t") }), json!([tool("t", "new:1", "files")])), &[], "new:1", &[]), vec![adopt(), Step::Wait]),
        // 240d9388: the × of a tab turned terminal while its row was opening its page closes that page.
        ("the × of a terminal whose page is still opening", start(workspace(json!({ "A": in_front("t") }), json!([tool("t", "A", "terminal")])), &["t"], "A", &[]), vec![close("A", "t")]),
        ("an address, the tab becomes a terminal, its ×", start(workspace(json!({ "A": in_front("t") }), json!([new_tab("A")])), &[], "A", &[]), vec![Step::Address { url: s("https://editor.test/") }, Step::Becomes { chat: s("A"), tab: s("t"), kind: "terminal" }, close("A", "t")]),
        // A tool whose row remembers an address and whose page was never opened: the main
        // line closes its surface and opens it again at every asking.
        (LEFT_OVER, start(workspace(json!({ "A": in_front("t") }), json!([tool("t", "A", "files")])), &["t"], "A", &[]), vec![Step::Wait]),
        // b75a3990: T, U, T with no tab chosen shows T, the last row.
        ("the last row is one of two of an id, and no tab is chosen", start(workspace(json!({ "A": { "open": true, "view": "side", "active": null } }), json!([tool("t", "A", "terminal"), tool("u", "A", "files"), tool("t", "A", "terminal")])), &[], "A", &[]), vec![Step::Wait, Step::CloseInFront]),
        // 240d9388: T, U, T, V with V in front; the second ⌘W before the push closes T, never U.
        ("two ⌘W before the core answers", start(workspace(json!({ "A": in_front("v") }), json!([tool("t", "A", "terminal"), page("u", "A", "u"), tool("t", "A", "terminal"), tool("v", "A", "terminal")])), &[], "A", &[]), vec![Step::CloseInFront, Step::CloseInFront]),
        // b75a3990, 240d9388: a terminal in A, a page in B, one id; B near A, or both near a third.
        ("the chat near and the chat in front share an id", start(workspace(both(), json!([tool("t", "A", "terminal"), page("t", "B", "t")])), &[], "A", &["B"]), vec![Step::Wait, Step::Front { chat: s("B"), pinned: None }, Step::Wait]),
        ("two chats near share an id", start(workspace(both(), json!([tool("t", "A", "terminal"), page("t", "B", "t")])), &[], "C", &["A", "B"]), vec![Step::Wait, Step::Near(vec![s("B"), s("A")]), Step::Wait]),
        // 3a0fa889: T hosts a page of the app's in a new chat's space, the browser page of its
        // id is another chat's, and the first message adopts the space: nothing is said to the
        // helper, and the page (a form with text not yet sent) stays.
        ("a page of the app's kept at an adoption, its id shared with another chat's page", start(workspace(json!({ "new:1": in_front("t"), "B": in_front("t") }), json!([tool("t", "new:1", "files"), page("t", "B", "t")])), &[], "new:1", &[]), vec![adopt(), Step::Wait]),
    ];
    // e31931de: a File tab of two rows adopted, and one row left, in two frames or before one.
    let leaving = |out: Vec<Step>| {
        let mut steps = vec![Step::Published { page: s("t"), chat: s("new:1") }];
        steps.extend(out);
        steps.push(Step::Wait);
        ("a File tab of two rows adopted, and one row left", start(workspace(json!({ "new:1": in_front("t") }), json!([tool("t", "new:1", "files")])), &["t"], "new:1", &[]), steps)
    };
    cases.push(leaving(vec![adopt(), Step::Retired { page: s("t") }]));
    cases.push(leaving(vec![Step::Together(vec![adopt(), Step::Retired { page: s("t") }])]));
    // 71982a73: the terminal's × after its page was said, in the same chat or passed to B.
    for owner in ["A", "B"] {
        cases.push(("the terminal's × after its page was said, as a document", start(workspace(both(), json!([tool("t", "A", "terminal"), page("t", owner, "t")])), &["t"], "A", &["B"]), vec![close("A", "t")]));
        cases.push((
            "the terminal's × after its page was said, from the gestures",
            start(workspace(both(), json!([new_tab("A")])), &[], "A", &["B"]),
            vec![Step::Address { url: s("https://editor.test/") }, Step::Becomes { chat: s("A"), tab: s("t"), kind: "terminal" }, Step::Published { page: s("t"), chat: s(owner) }, close("A", "t")],
        ));
    }
    cases
}

/// The two ways the real core makes two rows of one id in an ordinary window, and the tool
/// whose row remembers an address: the three loops of the main line the brake holds.
const KNOWN: [&str; 2] = ["KNOWN: a sync while a tab's own page is opening", "KNOWN: a new tab that became a tool, and its page then said"];
const LEFT_OVER: &str = "an address left over for a tool";

#[test]
fn every_case_the_readings_found_is_the_main_line_s_window() {
    let mut told = Told::default();
    for (name, start, steps) in found() {
        held(name, &start, &steps, &mut told);
    }
    assert!(told.same > 20 && told.shared > 8 && told.turning > 8 && told.closes > 0, "{} surfaces told the same, {} of them of two rows, {} went on turning, {} closes", told.same, told.shared, told.turning, told.closes);
}

#[test]
fn the_brake_only_leaves_openings_out() {
    // The one thing of this branch on the way of a tab in a window of this Mac's: the brake
    // (surface_watch.rs `Opens`, in `Surfaces::open` and `open_browser`). Three loops of the
    // main line's: the two documents with two rows of one id the real core makes (each row
    // asks the surface for itself, twice a frame, for ever), and a tool whose row remembers
    // an address. This build decides the same at every asking, and its brake, on as in the
    // app, leaves openings out: a few are made, then none for a while. It adds nothing and
    // changes nothing: every message this window sends is one of the main line's, whole, in
    // the main line's order; what is missing is openings, and the closings of surfaces that,
    // not opened, were not there to close. The model is as the main line's all the while.
    for wanted in KNOWN.into_iter().chain([LEFT_OVER]) {
        let (name, start, _) = found().into_iter().find(|(name, ..)| *name == wanted).unwrap();
        let (mut here, mut there) = sides_braked(&start, true);
        for _ in 0..200 {
            frame(&mut here, &start.front, &start.near);
            frame(&mut there, &start.front, &start.near);
        }
        let (ours, theirs) = (here.take(), there.take());
        let opening = |m: &&serde_json::Value| m["type"] == "surface.open" || m["type"] == "surface.browser";
        let (opened, closed) = (ours.iter().filter(opening).count(), ours.iter().filter(|m| m["type"] == "surface.close").count());
        // The main line: an opening at every asking of a row that finds another's, 200 frames long.
        assert!(theirs.iter().filter(opening).count() >= 400, "{name}: the main line opened {} times", theirs.iter().filter(opening).count());
        assert!((1..=crate::surface_watch::OPENS).contains(&opened) && closed <= opened, "{name}: {opened} openings and {closed} closings with the brake on");
        assert_eq!(opened + closed, ours.len(), "{name}: nothing but openings and closings is said");
        let mut rest = theirs.iter();
        assert!(ours.iter().all(|message| rest.any(|theirs| theirs == message)), "{name}: a message of this build's is not the main line's, or not in its order: {ours:?}");
        assert_eq!((&here.doc, here.remembered()), (&there.window.doc, there.remembered()), "{name}: the model");
        // Held: the surface is not opened again now, however often it is asked for.
        for _ in 0..200 {
            frame(&mut here, &start.front, &start.near);
        }
        assert_eq!(here.take().iter().filter(opening).count(), 0, "{name}: opened again while held");
    }
}

fn head_source(file: &str) -> String {
    std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join(file)).unwrap()
}

#[test]
fn the_window_s_functions_are_the_main_line_s() {
    // A window of this Mac's keeps a tab's surface with the main line's own functions, not
    // with others shown to be equivalent: `TabWindow`'s `ensure_tab`, `open_tab` and
    // `tab_page` (shell.rs) are c809cb2b's text, letter for letter. This test, the copies
    // (`baseline_c809cb2b*`) and the rest of this file go when a commit changes one of those
    // functions on purpose: that commit removes them and says so (docs/shell.md).
    let Some(commit) = show("shell.rs") else {
        eprintln!("baseline: no git history to read {COMMIT} from: the window's functions are taken as they are");
        return;
    };
    let head = head_source("shell.rs");
    let window = &head[head.find("impl TabWindow<'_> {").expect("shell.rs has no TabWindow")..];
    for starts in [
        "fn open_tab(&mut self, tab: &cadrega_core_client::WorkspaceTab, conversation: &str, size: (f32, f32))",
        "pub(crate) fn tab_page(&self, tab: &cadrega_core_client::WorkspaceTab)",
        "fn ensure_tab(&mut self, tab: &cadrega_core_client::WorkspaceTab, conversation: &str, size: (f32, f32))",
    ] {
        assert_eq!(method(window, starts), method(&commit, starts), "shell.rs `TabWindow`: «{starts}» is not {COMMIT}'s");
    }
}

/// A case made by chance: a document of `document`, addresses already being opened or not, a
/// chat in front (one with tabs, one with none, a new chat's space), chats near or none.
fn start(seed: u64, dice: &mut Dice) -> Start {
    let opening = IDS.iter().filter(|_| dice.roll(3) == 0).map(|tab| (tab.to_string(), "https://typed.test/".to_string())).collect();
    let near = ["A", "B", "new:1"].iter().filter(|_| dice.roll(2) == 0).map(|chat| chat.to_string()).collect();
    Start { doc: document(seed), opening, front: dice.pick(&["A", "A", "B", "C", "new:1"]).to_string(), near, column: dice.roll(4) == 0 }
}

fn steps(dice: &mut Dice) -> Vec<Step> {
    let chat = |dice: &mut Dice| dice.pick(&["A", "A", "B", "new:1"]).to_string();
    let tab = |dice: &mut Dice| dice.pick(&IDS).to_string();
    (0..5)
        .map(|_| match dice.roll(15) {
            0 => Step::Wait,
            1 | 2 => Step::Close { chat: chat(dice), tab: tab(dice) },
            3 => Step::CloseInFront,
            4 => Step::Select { chat: chat(dice), tab: tab(dice) },
            5 => Step::Move { chat: chat(dice), from: tab(dice), to: tab(dice) },
            6 => Step::Front { chat: dice.pick(&["A", "B", "C", "new:1"]).to_string(), pinned: (dice.roll(3) == 0).then(|| (tab(dice), dice.roll(2) == 0)) },
            7 => Step::Near(["A", "B", "new:1"].iter().filter(|_| dice.roll(2) == 0).map(|chat| chat.to_string()).collect()),
            8 | 9 => Step::Address { url: "https://typed.test/".to_string() },
            10 => Step::Becomes { chat: chat(dice), tab: tab(dice), kind: dice.pick(&["terminal", "files"]) },
            11 => Step::Adopted { draft: "new:1".to_string(), chat: dice.pick(&["A", "B", "C"]).to_string() },
            12 => Step::Retired { page: dice.pick(&PAGES).to_string() },
            _ => Step::Published { page: dice.pick(&PAGES).to_string(), chat: chat(dice) },
        })
        .collect()
}

/// Steps that make two rows of an id and then leave them, with a gesture after: a tab given
/// an address becomes a tool, its page is published late (the second row), then one row is
/// left by the browser taking the page away, by a close, or by an adoption with one of them
/// (in two frames or before one); and the person chooses the tab, closes it, or waits (the
/// page left is then whom a click acts for, which `held` looks at after every step).
fn leaving(dice: &mut Dice, front: &str) -> Vec<Step> {
    let tab = dice.pick(&IDS).to_string();
    let adopt = || Step::Adopted { draft: "new:1".to_string(), chat: "A".to_string() };
    let retire = || Step::Retired { page: tab.clone() };
    let mut steps = Vec::new();
    if dice.roll(2) == 0 {
        steps.push(Step::Select { chat: front.to_string(), tab: tab.clone() });
    }
    if dice.roll(3) != 0 {
        steps.push(Step::Address { url: "https://typed.test/".to_string() });
    }
    if dice.roll(4) != 0 {
        steps.push(Step::Becomes { chat: front.to_string(), tab: tab.clone(), kind: dice.pick(&["terminal", "files"]) });
    }
    steps.push(Step::Published { page: tab.clone(), chat: dice.pick(&[front, front, "B"]).to_string() });
    steps.push(match dice.roll(5) {
        0 => retire(),
        1 => Step::Close { chat: front.to_string(), tab: tab.clone() },
        2 => Step::Together(vec![adopt(), retire()]),
        3 => Step::Together(vec![retire(), adopt()]),
        _ => adopt(),
    });
    if dice.roll(3) == 0 {
        steps.push(retire());
    }
    steps.push(match dice.roll(4) {
        0 => Step::Select { chat: "A".to_string(), tab: tab.clone() },
        1 => Step::Close { chat: "A".to_string(), tab: tab.clone() },
        2 => Step::CloseInFront,
        _ => Step::Wait,
    });
    steps
}

/// How many documents, and how many sequences of steps for each.
const CASES: u64 = 1500;
const SEQUENCES: u64 = 4;

#[test]
fn a_tab_in_the_window_is_the_main_line_s() {
    let mut told = Told::default();
    for seed in 0..CASES {
        for sequence in 0..SEQUENCES {
            let mut dice = Dice::new(seed ^ (0x5EED_0000 + sequence * 0x1_0000_0000));
            let start = start(seed, &mut dice);
            let steps = steps(&mut dice);
            held(&format!("seed {seed}, sequence {sequence}"), &start, &steps, &mut told);
        }
    }
    eprintln!("baseline: {} surfaces told as the main line's window tells them, {} of a tab whose id two rows have, {} that went on closing and opening; {} steps with an address remembered, {} pages closed", told.same, told.shared, told.turning, told.remembering, told.closes);
    assert!(told.same > 30000 && told.shared > 10000 && told.turning > 5000 && told.remembering > 1000 && told.closes > 300, "too little was tried");
}

#[test]
fn a_tab_that_leaves_two_rows_of_its_id_is_the_main_line_s() {
    // The ways out of two rows of one id, each followed by a gesture, from a new chat's space
    // in front (so that an adoption moves the tab) and from a chat.
    let mut told = Told::default();
    for seed in 0..CASES {
        let mut dice = Dice::new(seed ^ 0x0E17_0000_0000);
        let mut start = start(seed, &mut dice);
        start.front = dice.pick(&["new:1", "new:1", "A"]).to_string();
        let steps = leaving(&mut dice, &start.front.clone());
        held(&format!("leaving, seed {seed}"), &start, &steps, &mut told);
    }
    eprintln!("baseline, leaving: {} surfaces told as the main line's, {} of a tab whose id two rows have", told.same, told.shared);
    assert!(told.same > 8000 && told.shared > 4000, "too little was tried");
}

#[test]
fn one_gesture_is_one_opening_with_many_surfaces_open() {
    // GPT-6.2 Astra's reading of 543fa9ec, her probe as it was: a window with many tabs just
    // restored (each a surface opened once, counted by the brake), a tab whose id two rows
    // have, and ONE press of a key. With 256 other surfaces the brake was off: on the helper's
    // socket 400 openings for 400 askings (surface_watch.rs `Opens::ask` forgot the surface it
    // had just served for the gesture, and served it again). One opening for the gesture, the
    // six the brake gives, and then none: with 255 others as with 10,000.
    for recent in [255usize, 256, 1_000, 10_000] {
        let (_, start, _) = found().into_iter().find(|(name, ..)| *name == KNOWN[0]).unwrap();
        let (mut here, _) = sides_braked(&start, true);
        for n in 0..recent {
            let fresh = format!("restore-{n}");
            let tab: WorkspaceTab = serde_json::from_value(page(&fresh, "A", &fresh)).unwrap();
            here.ensure("A", &tab, "A", (600., 720.));
        }
        here.take();
        here.acted();
        let mut opened = 0;
        for _ in 0..200 {
            here.new_frame();
            for row in &start.doc.tabs {
                here.ensure("A", row, "A", (600., 720.));
            }
            opened += here.take().iter().filter(|m| m["type"] == "surface.browser" && m["id"] == "tab:t").count();
        }
        assert_eq!(opened, 1 + crate::surface_watch::OPENS, "{recent} other surfaces open");
    }
}
