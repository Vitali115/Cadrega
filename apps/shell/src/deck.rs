//! The deck of the agents' pages (apps/desktop/pip.ts, pip/PipApp.tsx): the helper's window
//! over the shell's, showing pictures of the pages agents drive for the chat in front while
//! the person is not already looking at them. The web build's window tells it about its chat
//! (App.tsx's `pip.context`); here the shell does, from its own layout: the chat, its column
//! at rest in the window's points, what floats over it (the activity panel, which its page
//! reports as `obstacles`), and whether its pages already show in the panel. Besides the chat
//! in front it names the chats started under it at any depth (docs/orchestra.md): their pages
//! show in the same deck, so the person sees them without going into those chats.
use crate::protocol::{PipChat, ShellRect, ToHelper};
use crate::shell::Shell;
use cadrega_core_client::Conversation;
use std::collections::{HashMap, HashSet};

/// The chats started under `front` at any depth, depth first as the sidebar's tree lists them:
/// what the deck shows besides the chat in front's own pages. A detached chat has no link any
/// more and is not of the tree.
pub fn deck_chats(all: &[Conversation], front: &str) -> Vec<PipChat> {
    // Most windows hold no started chat at all: no tree is built for them, frame after frame.
    if front.is_empty() || !all.iter().any(|c| c.orchestra.is_some()) {
        return Vec::new();
    }
    let provider = |c: &Conversation| serde_json::to_value(c.provider).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
    cadrega_sidebar::Orchestras::new(all)
        .tree(front, &HashSet::new())
        .into_iter()
        .map(|n| PipChat { id: n.chat.id.clone(), title: n.chat.title.chars().take(200).collect(), provider: provider(n.chat), depth: n.depth })
        .collect()
}

/// The single tree currently published to the deck. Scoped to its Model so a new core
/// cannot inherit a tree from a previous catalogue with the same numeric revision.
#[derive(Default)]
pub(crate) struct DeckTree {
    front: String,
    revision: Option<u64>,
    chats: Vec<PipChat>,
}

impl DeckTree {
    fn chats(&mut self, revision: u64, all: &[Conversation], front: &str) -> &[PipChat] {
        if self.revision != Some(revision) || self.front != front {
            self.chats = deck_chats(all, front);
            self.front = front.to_owned();
            self.revision = Some(revision);
        }
        &self.chats
    }

    /// The tree as kept, only if it is this catalogue's and this front's.
    fn current(&self, revision: u64, front: &str) -> Option<&[PipChat]> {
        (self.revision == Some(revision) && self.front == front).then_some(self.chats.as_slice())
    }
}

/// What the deck hangs on this frame, as the shell lays it (`Shell::deck_context`): the chat in
/// front of this Mac's ("" for none), its column at rest and what floats over it, in the layout's
/// points (`tell_deck` puts them in the deck window's points for the helper), whether its pages
/// already show and which page, and the chats started under it. The native deck (pip/) reads it.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct DeckContext {
    pub conversation_id: String,
    pub area: Option<ShellRect>,
    pub obstacles: Vec<ShellRect>,
    pub presented: bool,
    pub presented_page: Option<String>,
    pub chats: Vec<PipChat>,
}

#[derive(Default)]
pub struct Deck {
    /// What floats over each chat's page, in its CSS pixels, as the page said.
    obstacles: HashMap<String, Vec<[f32; 4]>>,
    /// What the helper was told last, and which helper it was: a new one hears it again.
    told: Option<(Option<u32>, String)>,
}

impl Shell {
    pub(crate) fn deck_obstacles(&mut self, from: &str, rects: Vec<[f32; 4]>) {
        self.deck.obstacles.insert(from.to_string(), rects);
    }

    /// Only the pages of chats that still are keep what floats over them (`Shell::prune`); the
    /// window's own pages (the composer's, the overlay's) always do.
    pub(crate) fn deck_retain(&mut self, still: &dyn Fn(&str) -> bool) {
        self.deck.obstacles.retain(|id, _| !id.starts_with("chat:") || still(id));
    }

    /// A layer the deck steps aside for: Settings, or an overlay over the chat (⌘K, a dialog,
    /// the image viewer). A menu hung from the chrome (the Usage panel) covers a corner, not the
    /// chat: the agents' pages stay up, clear of it.
    fn hides_deck(&self) -> bool {
        self.settings.is_some() || self.overlay.as_ref().is_some_and(|o| o["kind"] != "usage")
    }

    /// Tells the deck about the chat in front, when that changed. Its column counts only at
    /// rest: while the chat moves, floats, or is covered (the Panoramica, a window-wide
    /// layer), the deck steps aside, as the web build's does in the Panoramica.
    ///
    /// In the deck window's points: the window's are the layout's times the app's zoom (a
    /// page's CSS pixel is one of the layout's, the deck's page is drawn at 100 %). Told in the
    /// layout's, at 110 % the deck hung 10 % short of every edge, its bottom corners well up
    /// in the chat and its gap under the activity panel 8 points instead of 18.
    ///
    /// A snapshot, never a cause: it wakes no helper and opens no page. A chat whose footer the
    /// window draws has no composer page at all, and its column is still the deck's.
    pub(crate) fn tell_deck(&mut self, moving: bool) {
        if self.core.is_none() || !self.helper.is_up() {
            return;
        }
        // The tree kept for this catalogue and this front, made again only when either changed.
        if let (Some(m), Some(id)) = (self.model.as_mut(), self.current.here_chat()) {
            m.deck_tree.chats(m.state.revision(), &m.state.conversations, id);
        }
        let DeckContext { conversation_id, area, obstacles, presented, presented_page, chats } = self.deck_context_at(moving, self.surfaces.zoom());
        let message = ToHelper::PipContext { conversation_id, area, obstacles, presented, presented_page, chats };
        let key = (self.helper.pid(), serde_json::to_string(&message).unwrap_or_default());
        if self.deck.told.as_ref() != Some(&key) {
            // CADREGA_DECK_LOG=1: what the deck is told, each time it changes (its chat, its
            // area, what it must keep clear of): where a deck that sits wrong got it from.
            if std::env::var_os("CADREGA_DECK_LOG").is_some() {
                eprintln!("deck {}", key.1);
            }
            self.deck.told = Some(key);
            self.helper.send(&message);
        }
    }

    /// The deck's context this frame in the layout's points (the native deck's, pip/): the same
    /// rules as `tell_deck`'s, the app's zoom left out.
    #[cfg_attr(not(test), allow(dead_code))] // The native deck's window (PR 2) reads it each frame.
    pub(crate) fn deck_context(&self, moving: bool) -> DeckContext {
        self.deck_context_at(moving, 1.)
    }

    /// The deck's context with its rectangles times `z`: 1 for the layout's points, the app's zoom
    /// for the deck window's (`tell_deck`). Each rectangle is scaled once, before it is checked and
    /// compared, so the helper's wire is what it always was.
    fn deck_context_at(&self, moving: bool, z: f32) -> DeckContext {
        // The deck is this Mac's pages': a chat of this Mac's only (S1).
        let here = self.current.here_chat().map(str::to_string);
        // A new chat of this Mac's ("new", ⌘N, or "new:<n>", the Panoramica's +) is in front too:
        // no chat yet ("" on the wire), so no agent's pages, but the person's own pages show over
        // it as over any chat. Not Imagine (the new chat's pictures, a view of its own), not a
        // paired Computer's new chat.
        let draft = self.local_draft();
        let pose = Pose {
            here: here.is_some() || draft,
            moving,
            rests: self.moveset_rests(),
            pano: self.pano_showing(),
            floating: self.floating_now(),
            covered: self.hides_deck(),
            panel: self.panel.moving_for(&self.current, &self.current).is_some(),
        };
        let (area, obstacles) = if pose.still() {
            let (drawn, surface) = self.deck_drawn();
            let area = deck_area(drawn, self.column_area(&self.current), z);
            let obstacles = if area.is_some() {
                let usage = self.overlay.as_ref().is_some_and(|o| o["kind"] == "usage");
                let usage = usage.then(|| self.deck.obstacles.get(crate::shell::OVERLAY)).flatten().map_or(&[][..], Vec::as_slice);
                let page = match drawn {
                    Drawn::Native => None,
                    Drawn::Composer(place) | Drawn::Page(place) => place.zip(surface.as_ref().and_then(|s| self.deck.obstacles.get(s))).map(|(p, r)| (p, r.as_slice())),
                };
                deck_obstacles(z, [self.panel.summary.shown_rect(), self.notch.shown_rect()], usage, page)
            } else {
                Vec::new()
            };
            (area, obstacles)
        } else {
            (None, Vec::new())
        };
        // The tree as `tell_deck` keeps it; made here, unkept, for a frame that has not.
        let chats = match (self.model.as_ref(), here.as_deref()) {
            (Some(m), Some(id)) => m.deck_tree.current(m.state.revision(), id).map_or_else(|| deck_chats(&m.state.conversations, id), <[PipChat]>::to_vec),
            _ => Vec::new(),
        };
        let panel = self.panel_of(&self.current);
        // A new chat has no agent's pages for a page in its panel to send away: whatever browser it
        // shows in front (one of its own, browsed under the browser's home, or a page the person put
        // in the deck from any chat) is that page's card's only, which leaves while it shows there.
        let (presented, presented_page) = if draft {
            presented(&panel, |_| true)
        } else {
            presented(&panel, |id: &str| here.as_deref() == Some(id) || chats.iter().any(|c| c.id == id))
        };
        let conversation_id = here.clone().unwrap_or_default();
        DeckContext { conversation_id, area, obstacles, presented, presented_page, chats }
    }

    /// The browser's own home (`browserHome`): the profile of pages browsed with no chat, a new
    /// chat's tabs among them. It names no chat: nothing is to be gone to for it.
    pub(crate) fn is_browser_home(&self, id: &str) -> bool {
        !id.is_empty() && self.model.as_ref().and_then(|m| m.workspace.as_ref()).and_then(|doc| doc.browser_home.as_deref()) == Some(id)
    }

    /// The new chat in front is this Mac's, and a chat's column: "new" or "new:<n>", not a paired
    /// Computer's new chat, not Imagine or Artefatti on the new chat (a view, not a chat).
    fn local_draft(&self) -> bool {
        self.current.is_draft() && self.current.local().is_some() && !(self.sidebar.elsewhere() && self.current == crate::front::Front::new_chat())
    }

    /// Who draws the chat in front's column this frame, and the page whose reports of what
    /// floats over it count. The window's own footer (the native composer): no page at all,
    /// whatever the composer's page reported once. Otherwise the page, only as placed at rest.
    fn deck_drawn(&self) -> (Drawn, Option<String>) {
        if self.native_footer(&self.current) {
            return (Drawn::Native, None);
        }
        let surface = self.column_surface(&self.current);
        let place = self.surfaces.placed(&surface).filter(at_rest);
        let drawn = if self.column_native(&self.current) { Drawn::Composer(place) } else { Drawn::Page(place) };
        (drawn, Some(surface))
    }
}

/// What the deck's place hangs on: the chat in front, of this Mac's, and nothing of the
/// window's moving or over it. The panel's spring asks its frames itself: it is not `moving`.
#[derive(Clone, Copy, Debug, Default)]
struct Pose {
    here: bool,
    moving: bool,
    /// `moveset_rests`: no switch, no chat asked for, no hold, no resize.
    rests: bool,
    /// The Panoramica on screen, on its way back included.
    pano: bool,
    floating: bool,
    /// Settings, or an overlay other than the Usage menu.
    covered: bool,
    /// The panel opening, closing or going to its full view beside the chat.
    panel: bool,
}

impl Pose {
    fn still(&self) -> bool {
        self.here && !self.moving && self.rests && !self.pano && !self.floating && !self.covered && !self.panel
    }
}

/// Who draws the chat in front's column (`Shell::deck_drawn`).
#[derive(Clone, Copy, Debug, PartialEq)]
enum Drawn {
    /// The window, its footer too: the column as laid this frame.
    Native,
    /// The window, with a page for its composer: that page at rest, the column's size (never
    /// the composer's band).
    Composer(Option<crate::surfaces::Place>),
    /// A page (a Bot in bubbles, the native timeline off): what shows of it at rest.
    Page(Option<crate::surfaces::Place>),
}

/// A page placed whole, unscaled and opaque: the only place the deck trusts.
fn at_rest(p: &crate::surfaces::Place) -> bool {
    p.scale == 1. && p.opacity >= 1. && p.cut == 0.
}

/// The layout's rectangle in the deck window's points: the zoom, once, on all four.
fn points(z: f32, x: f32, y: f32, width: f32, height: f32) -> ShellRect {
    ShellRect { x: x * z, y: y * z, width: width * z, height: height * z }
}

/// Only a rectangle with an extent, every number of it one.
fn positive(r: ShellRect) -> Option<ShellRect> {
    ([r.x, r.y, r.width, r.height].iter().all(|v| v.is_finite()) && r.width > 0. && r.height > 0.).then_some(r)
}

/// The chat's area in the deck's points, or none: no column laid, no page at rest, nothing
/// borrowed from the footer, another chat or an earlier frame.
fn deck_area(drawn: Drawn, column: Option<crate::motion::Rect>, z: f32) -> Option<ShellRect> {
    let (x, y, w, h) = match drawn {
        Drawn::Native => column.map(|r| (r.x, r.y, r.w, r.h))?,
        Drawn::Composer(place) => place.and(column).map(|r| (r.x, r.y, r.w, r.h))?,
        Drawn::Page(place) => place?.shown(),
    };
    positive(points(z, x, y, w, h))
}

/// What the deck's wire takes of obstacles, all of them (packages/contracts shell.ts).
const WIRE: usize = 16;

/// What the deck keeps clear of, in its points: the window's own (the Riepilogo, the notch),
/// then the Usage menu (its page the window's size at its top left), then what the page that
/// draws the chat reported, in its CSS pixels from its own top left. Each distinct, each with
/// an extent, at most `WIRE`; the deck pads them itself.
fn deck_obstacles(z: f32, own: [Option<crate::motion::Rect>; 2], usage: &[[f32; 4]], page: Option<(crate::surfaces::Place, &[[f32; 4]])>) -> Vec<ShellRect> {
    let own = own.into_iter().flatten().map(|r| points(z, r.x, r.y, r.w, r.h));
    let usage = usage.iter().map(|&[x, y, w, h]| points(z, x, y, w, h));
    let page = page.into_iter().flat_map(|(p, rects)| {
        let (ox, oy) = p.origin();
        rects.iter().map(move |&[x, y, w, h]| points(z, ox + x * p.scale, oy + y * p.scale, w * p.scale, h * p.scale))
    });
    let mut out: Vec<ShellRect> = Vec::new();
    for r in own.chain(usage).chain(page).filter_map(positive) {
        if out.len() == WIRE {
            break;
        }
        if !out.contains(&r) {
            out.push(r);
        }
    }
    out
}

/// Whether the chat's pages already show: the panel open, its tab in front a browser of this
/// chat's or of its tree's (one a card gave this panel), and which page (the browser's own id,
/// not the workspace tab's). Only that page's card leaves the deck.
fn presented(panel: &crate::model::Panel, ours: impl Fn(&str) -> bool) -> (bool, Option<String>) {
    let front = panel.open.then(|| panel.active.as_ref().and_then(|a| panel.tabs.iter().find(|t| t.id == *a)).and_then(|t| t.browser.as_ref())).flatten();
    let shown = front.filter(|b| ours(&b.conversation_id));
    (shown.is_some(), shown.and_then(|b| b.tab_id.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chat(id: &str, json: serde_json::Value) -> Conversation {
        let mut value = serde_json::json!({ "id": id, "title": id, "cwd": "/", "provider": "codex", "model": "", "state": "idle", "updatedAt": 1.0 });
        value.as_object_mut().unwrap().extend(json.as_object().unwrap().clone());
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn a_deck_tree_is_reused_until_the_front_or_catalogue_changes() {
        let mut tree = DeckTree::default();
        let child = serde_json::json!({"orchestra":{"parent":"a"}});
        let before = [chat("a", serde_json::json!({})), chat("one", child.clone())];
        let after = [chat("a", serde_json::json!({})), chat("two", child)];
        let first = tree.chats(1, &before, "a").as_ptr();
        assert_eq!(tree.chats(1, &before, "a").as_ptr(), first);
        assert_eq!(tree.chats(2, &after, "a")[0].id, "two");
        assert!(tree.chats(2, &after, "two").is_empty());
    }

    #[test]
    fn the_deck_covers_the_chats_started_under_the_front_at_any_depth() {
        let all = vec![
            chat("p", serde_json::json!({})),
            chat("kid", serde_json::json!({ "provider": "claude", "createdAt": 2.0, "orchestra": { "parent": "p" } })),
            chat("grandkid", serde_json::json!({ "provider": "grok", "createdAt": 3.0, "orchestra": { "parent": "kid" } })),
            chat("sibling", serde_json::json!({ "provider": "demo", "createdAt": 4.0, "orchestra": { "parent": "p" } })),
            // Started elsewhere, and one detached from its starter: neither is of p's tree.
            chat("other", serde_json::json!({ "orchestra": { "parent": "q" } })),
            chat("detached", serde_json::json!({})),
        ];
        let tree = deck_chats(&all, "p");
        let listed: Vec<(&str, &str, usize)> = tree.iter().map(|c| (c.id.as_str(), c.provider.as_str(), c.depth)).collect();
        assert_eq!(listed, [("kid", "claude", 0), ("grandkid", "grok", 1), ("sibling", "demo", 0)]);
        // From a started chat, only what is under it.
        assert_eq!(deck_chats(&all, "kid").iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["grandkid"]);
        // A chat that started none, the new chat's page, a window without started chats.
        assert!(deck_chats(&all, "detached").is_empty());
        assert!(deck_chats(&all, "").is_empty());
        assert!(deck_chats(&all[..1], "p").is_empty());
    }

    // --- The deck's context, frame by frame (spec: Worker B, Browser PiP deck). ---

    use crate::column::COMPOSER;
    use crate::front::Front;
    use crate::helper::Helper;
    use crate::motion::Rect;
    use crate::protocol::SurfaceQuery;
    use crate::surfaces::Place;
    use gpui::AppContext;
    use serde_json::{Value, json};
    use std::os::unix::net::UnixStream;

    struct Blank;
    impl gpui::Render for Blank {
        fn render(&mut self, _: &mut gpui::Window, _: &mut gpui::Context<Self>) -> impl gpui::IntoElement {
            gpui::div()
        }
    }

    /// Runs the calling test again in a process with the window's own composer (the switches are
    /// read once per process). True: it ran there and passed, the caller has nothing more to do.
    fn in_native_process() -> bool {
        if crate::composer::host::enabled() {
            return false;
        }
        let test = std::thread::current().name().expect("named test").to_string();
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", &test, "--nocapture", "--test-threads=1"])
            .env("CADREGA_NATIVE_COMPOSER", "1")
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(output.status.success() && stdout.contains("1 passed"), "{stdout} {}", String::from_utf8_lossy(&output.stderr));
        true
    }

    /// The `pip.context` lines the helper got since the last read.
    fn contexts(wire: &mut UnixStream) -> Vec<Value> {
        use std::io::Read;
        wire.set_nonblocking(true).unwrap();
        let mut data = String::new();
        if let Err(err) = wire.read_to_string(&mut data) {
            assert_eq!(err.kind(), std::io::ErrorKind::WouldBlock);
        }
        data.lines().map(|l| serde_json::from_str::<Value>(l).unwrap()).filter(|m| m["type"] == "pip.context").collect()
    }

    /// The one context a frame told.
    fn told(s: &mut Shell, wire: &mut UnixStream, moving: bool) -> Value {
        s.tell_deck(moving);
        let mut got = contexts(wire);
        assert_eq!(got.len(), 1, "one context for the frame: {got:?}");
        got.remove(0)
    }

    fn close(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-3
    }

    fn rect_is(v: &Value, [x, y, w, h]: [f64; 4]) {
        let got = [v["x"].as_f64().unwrap(), v["y"].as_f64().unwrap(), v["width"].as_f64().unwrap(), v["height"].as_f64().unwrap()];
        assert!(close(got[0], x) && close(got[1], y) && close(got[2], w) && close(got[3], h), "{got:?} is not {:?}", [x, y, w, h]);
    }

    fn scene() -> crate::fixture::Scene {
        serde_json::from_value(json!({
            "bootstrap": { "conversations": [
                { "id": "a", "title": "A", "cwd": "/t", "provider": "demo", "state": "idle", "updatedAt": 10 },
                { "id": "kid", "title": "Kid", "cwd": "/t", "provider": "demo", "state": "idle", "updatedAt": 9, "createdAt": 2, "orchestra": { "parent": "a" } },
                { "id": "bot", "title": "Bot", "cwd": "/t", "provider": "demo", "state": "idle", "updatedAt": 8, "bot": { "name": "B", "display": "bubbles" } },
                { "id": "full", "title": "Full", "cwd": "/t", "provider": "demo", "state": "idle", "updatedAt": 7, "bot": { "name": "F", "display": "full" } },
                { "id": "else", "title": "Else", "cwd": "/t", "provider": "demo", "state": "idle", "updatedAt": 6 }
            ], "approvals": [], "providers": [], "defaultCwd": "/t" },
            "selected": "a"
        }))
        .unwrap()
    }

    /// A window with a core and a helper whose line is up, the chat `a` of this Mac in front, its
    /// column native, nothing placed: no composer page anywhere.
    fn with_shell(f: impl FnOnce(&mut Shell, &mut UnixStream)) {
        with_shell_window(|s, wire, _, _| f(s, wire));
    }

    /// `with_shell`, with the window and the shell's context, for what a frame runs.
    fn with_shell_window(f: impl FnOnce(&mut Shell, &mut UnixStream, &mut gpui::Window, &mut gpui::Context<Shell>)) {
        let mut cx = gpui::TestAppContext::single();
        cx.update(crate::app::init_test);
        let window = cx.add_window(|_, _| Blank);
        let (helper, mut wire) = Helper::piped();
        let shell = cx.new(|cx| Shell::new(helper, cx));
        window
            .update(&mut cx, |_, window, cx| {
                shell.update(cx, |s, cx| {
                    s.load_fixture(scene());
                    s.core = Some(("http://127.0.0.1:9".into(), "test".into()));
                    s.column.on = true;
                    s.current = Front::here("a").unwrap();
                    contexts(&mut wire);
                    f(s, &mut wire, window, cx)
                })
            })
            .expect("the test window");
    }

    fn rest(s: &mut Shell, chat: &str, r: Rect) {
        s.column.rested = vec![(Front::here(chat).unwrap(), r)];
    }

    const COLUMN: Rect = Rect { x: 120., y: 44., w: 800., h: 900. };

    /// Group 1: The chat's own column with no composer page at all (its footer the window's): the
    /// deck hangs on it at its origin, once; a frame alike tells nothing; no column, or one with
    /// no height, is no area, never the footer's band nor what the composer page said once.
    #[test]
    fn a_native_column_without_a_composer_page_is_the_decks_area() {
        if in_native_process() {
            return;
        }
        with_shell(|s, wire| {
            assert!(s.native_footer(&s.current) && s.surfaces.placed(COMPOSER).is_none());
            // What the composer's page said, long ago: not this chat's any more.
            s.deck_obstacles(COMPOSER, vec![[0., 0., 50., 50.]]);
            rest(s, "a", COLUMN);
            let first = told(s, wire, false);
            assert_eq!(first["conversationId"], "a");
            rect_is(&first["area"], [120., 44., 800., 900.]);
            assert_eq!(first["obstacles"], json!([]), "nothing of a page that does not draw the chat");
            s.tell_deck(false);
            assert!(contexts(wire).is_empty(), "a frame alike is not told again");
            s.column.rested.clear();
            assert!(told(s, wire, false)["area"].is_null(), "no column, no area");
            rest(s, "a", COLUMN);
            assert!(!told(s, wire, false)["area"].is_null());
            rest(s, "a", Rect { h: 0., ..COLUMN });
            assert!(told(s, wire, false)["area"].is_null(), "a column with no height");
            // Another chat's column is not this one's.
            rest(s, "a", COLUMN);
            assert!(!told(s, wire, false)["area"].is_null());
            rest(s, "else", COLUMN);
            assert!(told(s, wire, false)["area"].is_null(), "another chat's column");
            // A Bot of this Mac's in full is a chat like any other.
            s.current = Front::here("full").unwrap();
            rest(s, "full", COLUMN);
            let full = told(s, wire, false);
            assert_eq!(full["conversationId"], "full");
            rect_is(&full["area"], [120., 44., 800., 900.]);
        });
    }

    /// Group 2: Whatever moves, waits or covers the chat: no area, nothing to keep clear of; the new
    /// chat imagined, a paired Computer's chat with the same id: no chat either. A new chat of this
    /// Mac's at rest in its own column is the deck's (no chat named, `""`), never with another
    /// chat's column. The Usage menu is the one layer the deck stays up beside.
    #[test]
    fn the_deck_steps_aside_for_every_pose_but_rest_and_usage() {
        if in_native_process() {
            return;
        }
        with_shell(|s, wire| {
            rest(s, "a", COLUMN);
            let at_rest = |s: &mut Shell, wire: &mut UnixStream| {
                s.current = Front::here("a").unwrap();
                rest(s, "a", COLUMN);
                let v = told(s, wire, false);
                rect_is(&v["area"], [120., 44., 800., 900.]);
            };
            let aside = |v: Value, what: &str, chat: &str| {
                assert!(v["area"].is_null(), "{what}: {v}");
                assert_eq!(v["obstacles"], json!([]), "{what}");
                assert_eq!(v["conversationId"], chat, "{what}");
                if chat.is_empty() {
                    assert_eq!(v["chats"], json!([]), "{what}");
                }
            };
            at_rest(s, wire);
            aside(told(s, wire, true), "moving", "a");
            at_rest(s, wire);
            s.pending = Some(crate::switch::Pending { to: Front::here("else").unwrap(), dir: 1., v: 0., at: std::time::Instant::now() });
            aside(told(s, wire, false), "a chat asked for", "a");
            s.pending = None;
            at_rest(s, wire);
            s.resizing = Some(crate::shell::Resize::Panel { x0: 900., w0: 500., swapped: false });
            aside(told(s, wire, false), "a divider held", "a");
            s.resizing = None;
            at_rest(s, wire);
            let now = std::time::Instant::now();
            *s.pano_for_test() = Some(crate::pano::Pano::opening(now));
            aside(told(s, wire, false), "the Panoramica", "a");
            s.pano_for_test().as_mut().unwrap().retarget(0., now);
            assert!(!s.pano_is_open() && s.pano_showing());
            *s.pano_for_test() = None;
            at_rest(s, wire);
            let mut closing = crate::pano::Pano::opening(now);
            closing.retarget(0., now);
            *s.pano_for_test() = Some(closing);
            aside(told(s, wire, false), "the Panoramica on its way back", "a");
            *s.pano_for_test() = None;
            at_rest(s, wire);
            s.settings = Some("general".into());
            aside(told(s, wire, false), "Settings", "a");
            s.settings = None;
            at_rest(s, wire);
            s.overlay = Some(json!({ "kind": "palette" }));
            aside(told(s, wire, false), "an overlay over the chat", "a");
            s.overlay = None;
            at_rest(s, wire);
            s.current = Front::new_chat();
            rest(s, "a", COLUMN);
            aside(told(s, wire, false), "the new chat with another chat's column", "");
            // Its own column at rest: the deck's, for the person's own pages (no chat yet).
            rest(s, "new", COLUMN);
            let draft = told(s, wire, false);
            rect_is(&draft["area"], [120., 44., 800., 900.]);
            assert_eq!((draft["conversationId"].clone(), draft["chats"].clone()), (json!(""), json!([])));
            aside(told(s, wire, true), "the new chat moving", "");
            at_rest(s, wire);
            s.sidebar.imagine = true;
            s.current = Front::new_chat();
            rest(s, "new", COLUMN);
            aside(told(s, wire, false), "Imagine on the new chat", "");
            s.sidebar.imagine = false;
            at_rest(s, wire);
            let pin = "K".repeat(43);
            s.current = Front::parse(&format!("{pin}/chat/a")).expect("a paired chat");
            assert!(s.current.here_chat().is_none());
            s.column.rested = vec![(s.current.clone(), COLUMN)];
            aside(told(s, wire, false), "a paired Computer's chat named as this Mac's", "");
            // A paired Computer's new chat (its launcher), at rest in its column: not this Mac's.
            at_rest(s, wire);
            s.current = Front::new_chat_on(crate::front::Pin::new(&pin).expect("a pin"));
            s.column.rested = vec![(s.current.clone(), COLUMN)];
            aside(told(s, wire, false), "a paired Computer's new chat", "");
            // The Usage menu: the chat stays, the menu is kept clear of.
            at_rest(s, wire);
            s.overlay = Some(json!({ "kind": "usage" }));
            s.deck_obstacles(crate::shell::OVERLAY, vec![[900., 40., 300., 400.]]);
            let usage = told(s, wire, false);
            rect_is(&usage["area"], [120., 44., 800., 900.]);
            rect_is(&usage["obstacles"][0], [900., 40., 300., 400.]);
            assert_eq!(usage["obstacles"].as_array().unwrap().len(), 1);
        });
    }

    /// 2 (what a check cannot set from here): the floating card, a hold, the panel's spring.
    #[test]
    fn every_pose_flag_alone_keeps_the_deck_aside() {
        let rest = Pose { here: true, rests: true, ..Pose::default() };
        assert!(rest.still());
        for (what, pose) in [
            ("no chat of this Mac's", Pose { here: false, ..rest }),
            ("moving", Pose { moving: true, ..rest }),
            ("a switch, a chat asked for, a hold, a resize", Pose { rests: false, ..rest }),
            ("the Panoramica", Pose { pano: true, ..rest }),
            ("the floating card", Pose { floating: true, ..rest }),
            ("Settings or an overlay", Pose { covered: true, ..rest }),
            ("the panel's spring", Pose { panel: true, ..rest }),
        ] {
            assert!(!pose.still(), "{what}");
        }
    }

    /// Group 3: A Bot in bubbles: its page as placed at rest, what shows of it (its window under the
    /// pill), and its reports from the page's own top left. Placed otherwise, or not: none.
    #[test]
    fn a_bots_page_at_rest_is_the_area_and_its_reports_move_with_it() {
        with_shell(|s, wire| {
            s.current = Front::here("bot").unwrap();
            assert!(!s.column_native(&s.current));
            let surface = crate::shell::chat_surface("bot");
            s.surfaces.test_open(&s.helper, &surface, SurfaceQuery::Chat { conversation: "bot".into() });
            let page = Place { window: Some([0., 30., 400., 600.]), ..Place::at_home(300., 80., 400., 800.) };
            assert_ne!(page.origin(), page.at);
            s.surfaces.test_place_at(&surface, Some(page));
            s.deck_obstacles(&surface, vec![[10., 40., 100., 20.]]);
            let v = told(s, wire, false);
            rect_is(&v["area"], [300., 80., 400., 600.]);
            rect_is(&v["obstacles"][0], [310., 90., 100., 20.]);
            for (what, place) in [
                ("not placed", None),
                ("scaled", Some(Place { scale: 0.8, ..page })),
                ("fading", Some(Place { opacity: 0.9, ..page })),
                ("cut", Some(Place { cut: 12., ..page })),
            ] {
                s.surfaces.test_place_at(&surface, Some(page));
                s.tell_deck(false);
                assert!(!s.deck.told.as_ref().unwrap().1.contains("\"area\":null"));
                contexts(wire);
                s.surfaces.test_place_at(&surface, place);
                let v = told(s, wire, false);
                assert!(v["area"].is_null(), "{what}");
                assert_eq!(v["obstacles"], json!([]), "{what}");
            }
        });
    }

    /// Group 3: A native column with its composer a page (the compatibility switch): the page must be
    /// at rest, the area is the column's, never the composer's band of 110 points.
    #[test]
    fn a_native_column_with_a_web_composer_takes_the_columns_height() {
        if crate::composer::host::ran_with_web_composer() {
            return;
        }
        with_shell(|s, wire| {
            assert!(!s.native_footer(&s.current) && s.column_native(&s.current));
            assert_eq!(s.column_surface(&s.current), COMPOSER);
            s.surfaces.test_open(&s.helper, COMPOSER, SurfaceQuery::Composer);
            s.surfaces.test_place_at(COMPOSER, Some(Place::at_home(120., 834., 800., 110.)));
            s.deck_obstacles(COMPOSER, vec![[0., 0., 50., 50.]]);
            rest(s, "a", COLUMN);
            let v = told(s, wire, false);
            rect_is(&v["area"], [120., 44., 800., 900.]);
            rect_is(&v["obstacles"][0], [120., 834., 50., 50.]);
            s.surfaces.test_place_at(COMPOSER, None);
            assert!(told(s, wire, false)["area"].is_null(), "a composer page not placed");
        });
    }

    /// Group 4: At 110 %, the window's own obstacles, the Usage menu's and a page's, each converted
    /// once; the first places to the window's, then the page's in its order, at most 16.
    #[test]
    fn obstacles_are_zoomed_once_kept_in_order_and_capped_at_the_wire() {
        let z = 1.1;
        let summary = Rect { x: 400., y: 60., w: 100., h: 40. };
        let notch = Rect { x: 500., y: 0., w: 200., h: 32. };
        let usage = [[900., 40., 300., 400.]];
        let all = deck_obstacles(z, [Some(summary), Some(notch)], &usage, None);
        let rect = |x: f32, y: f32, w: f32, h: f32| ShellRect { x, y, width: w, height: h };
        let near = |a: &ShellRect, b: ShellRect| (a.x - b.x).abs() < 1e-3 && (a.y - b.y).abs() < 1e-3 && (a.width - b.width).abs() < 1e-3 && (a.height - b.height).abs() < 1e-3;
        assert_eq!(all.len(), 3);
        assert!(near(&all[0], rect(440., 66., 110., 44.)), "{:?}", all[0]);
        assert!(near(&all[1], rect(550., 0., 220., 35.2)));
        assert!(near(&all[2], rect(990., 44., 330., 440.)));
        // The menu closed: the window's own remain.
        assert_eq!(deck_obstacles(z, [Some(summary), Some(notch)], &[], None), all[..2]);
        // A page's reports past the wire's room: the window's first, then the page's in order.
        let page = Place::at_home(100., 50., 800., 900.);
        let mut reports: Vec<[f32; 4]> = (0..20).map(|i| [i as f32 * 10., 0., 5., 5.]).collect();
        reports.insert(1, [0., 0., 5., 5.]); // the same rectangle again
        reports.insert(2, [0., 0., 0., 5.]); // nothing
        let capped = deck_obstacles(z, [Some(summary), Some(notch)], &usage, Some((page, &reports)));
        assert_eq!(capped.len(), WIRE);
        assert_eq!(capped[..3], all[..]);
        for (i, r) in capped[3..].iter().enumerate() {
            assert!(near(r, rect((100. + i as f32 * 10.) * z, 50. * z, 5. * z, 5. * z)), "{i}: {r:?}");
        }
        // The area at 110 %: every number once.
        let area = deck_area(Drawn::Native, Some(Rect { x: 200., y: 50., w: 800., h: 600. }), z).unwrap();
        assert!(near(&area, rect(220., 55., 880., 660.)), "{area:?}");
        // A page's cut: its reports from its own top left, scaled with it.
        let cut = Place { cut: 20., scale: 0.5, ..Place::at_home(10., 10., 100., 100.) };
        let moved = deck_obstacles(1., [None, None], &[], Some((cut, &[[0., 20., 10., 10.]])));
        assert!(near(&moved[0], rect(10., 10., 5., 5.)), "{moved:?}");
    }

    /// Group 4: Through the frame at 110 %, the window's column with stale reports of the composer's
    /// page and the Usage menu: the column and the menu, once each, nothing of the page.
    #[test]
    fn a_zoomed_native_column_keeps_clear_of_usage_without_ghosts() {
        if in_native_process() {
            return;
        }
        with_shell(|s, wire| {
            s.surfaces.set_zoom(1.1);
            s.deck_obstacles(COMPOSER, vec![[0., 0., 800., 120.], [10., 10., 10., 10.]]);
            s.overlay = Some(json!({ "kind": "usage" }));
            s.deck_obstacles(crate::shell::OVERLAY, vec![[400., 60., 100., 40.]]);
            rest(s, "a", Rect { x: 200., y: 50., w: 800., h: 600. });
            let v = told(s, wire, false);
            rect_is(&v["area"], [220., 55., 880., 660.]);
            assert_eq!(v["obstacles"].as_array().unwrap().len(), 1, "{v}");
            rect_is(&v["obstacles"][0], [440., 66., 110., 44.]);
            s.overlay = None;
            let closed = told(s, wire, false);
            assert_eq!(closed["obstacles"], json!([]), "the menu closed: its last report ignored");
        });
    }

    fn doc(layout: Value, tabs: Value) -> cadrega_core_client::WorkspaceState {
        serde_json::from_value(json!({ "width": 600, "swapped": false, "layouts": { "a": layout }, "tabs": tabs })).unwrap()
    }

    fn browser(id: &str, owner: &str, chat: &str, page: Option<&str>) -> Value {
        let mut b = json!({ "conversationId": chat, "url": "https://example.com/" });
        if let Some(page) = page {
            b["tabId"] = page.into();
        }
        json!({ "id": id, "type": "browser", "title": id, "owner": owner, "browser": b })
    }

    /// Group 5: What the panel presents: the tab in front, a browser of this chat's or of its tree's,
    /// named by its page; not a tab behind, a stranger's page, a closed panel or a file.
    #[test]
    fn the_panel_presents_only_its_front_browser_of_the_tree() {
        let ours = |id: &str| id == "a" || id == "kid";
        let of = |layout: Value, tabs: Value| presented(&crate::model::panel(&doc(layout, tabs), "a"), ours);
        let side = |active: &str| json!({ "open": true, "view": "side", "active": active });
        let two = json!([browser("t1", "a", "a", Some("p1")), browser("t2", "a", "kid", Some("p2"))]);
        assert_eq!(of(side("t1"), two.clone()), (true, Some("p1".into())), "its own page");
        assert_eq!(of(side("t2"), two.clone()), (true, Some("p2".into())), "a page of its tree's, by the page's id");
        assert_eq!(of(json!({ "open": false, "view": "side", "active": "t1" }), two.clone()), (false, None), "closed");
        assert_eq!(of(side("t1"), json!([browser("t1", "a", "else", Some("p9"))])), (false, None), "a stranger's page");
        assert_eq!(of(side("t1"), json!([browser("t1", "a", "a", None)])), (true, None), "a page not yet named");
        assert_eq!(of(side("f"), json!([{ "id": "f", "type": "files", "title": "f", "owner": "a" }])), (false, None), "not a browser");
        // A workspace tab pinned (not the deck's pin): the active one presents only if it is ours.
        let pinned = json!([{ "id": "pin", "type": "browser", "title": "pin", "pinned": true, "browser": { "tabId": "pp", "conversationId": "else" } }, browser("t1", "a", "a", Some("p1"))]);
        assert_eq!(of(side("pin"), pinned.clone()), (false, None), "a pinned stranger in front");
        assert_eq!(of(side("t1"), pinned), (true, Some("p1".into())));
        // Full: the browser in front presents; the chat's own tab does not.
        let full = |active: &str| json!({ "open": true, "view": "full", "active": active });
        assert_eq!(of(full("t2"), two.clone()), (true, Some("p2".into())));
        assert_eq!(of(full(crate::model::CHAT_TAB), two), (false, None));
    }

    /// Group 5: Through the frame: split with the child's page in front, the chat's area and that page;
    /// full with the browser in front (no column laid), no area and the same page; back on the
    /// chat in full, the workspace's column and nothing presented.
    #[test]
    fn the_frame_tells_the_area_and_the_presented_page_apart() {
        if in_native_process() {
            return;
        }
        with_shell(|s, wire| {
            let tabs = json!([browser("t1", "a", "a", Some("p1")), browser("t2", "a", "kid", Some("p2"))]);
            s.workspace_receive(doc(json!({ "open": true, "view": "side", "active": "t2" }), tabs.clone()), 1, None);
            rest(s, "a", Rect { w: 500., ..COLUMN });
            let split = told(s, wire, false);
            rect_is(&split["area"], [120., 44., 500., 900.]);
            assert_eq!((split["presented"].clone(), split["presentedPage"].clone()), (json!(true), json!("p2")));
            assert_eq!(split["chats"][0]["id"], "kid");
            s.workspace_receive(doc(json!({ "open": true, "view": "full", "active": "t2" }), tabs.clone()), 2, None);
            s.column.rested.clear();
            let front = told(s, wire, false);
            assert!(front["area"].is_null());
            assert_eq!((front["presented"].clone(), front["presentedPage"].clone()), (json!(true), json!("p2")));
            s.workspace_receive(doc(json!({ "open": true, "view": "full", "active": crate::model::CHAT_TAB }), tabs), 3, None);
            rest(s, "a", Rect { x: 0., y: 0., w: 1300., h: 900. });
            let chat = told(s, wire, false);
            rect_is(&chat["area"], [0., 0., 1300., 900.]);
            assert_eq!((chat["presented"].clone(), chat["presentedPage"].clone()), (json!(false), Value::Null));
        });
    }

    /// Group 5, as a frame runs it (`place_home` → `column_elements` → `tell_deck`), the panel
    /// settled: split with the child's page in front, the column beside the panel; full with the
    /// child's browser in front, no column laid (no area, never the page's rect) and that page
    /// presented; back on the chat in full, from the first frame, the workspace's whole column
    /// and nothing presented: the deck is not left aside at rest.
    #[test]
    fn the_frame_path_tells_split_full_and_back_on_the_chat() {
        if in_native_process() {
            return;
        }
        with_shell_window(|s, wire, window, cx| {
            (s.frame.width, s.frame.height, s.frame.rail, s.frame.sidebar_open) = (1440., 900., false, true);
            // The pages' layers, as a window's, on a layer of the test's own.
            let _layers = s.surfaces.test_layer_tree();
            let a = Front::here("a").unwrap();
            let frame = |s: &mut Shell, wire: &mut UnixStream, window: &mut gpui::Window, cx: &mut gpui::Context<Shell>| {
                s.column.areas.clear();
                let _ = s.place_home(std::ptr::null_mut(), &a, 0., 1., window, cx);
                let _ = s.column_elements(cx);
                told(s, wire, false)
            };
            let chat = |s: &Shell| s.frame_for(&a).0.regions().chat.expect("the chat's column");
            let tabs = json!([browser("t1", "a", "a", Some("p1")), browser("t2", "a", "kid", Some("p2"))]);
            s.workspace_receive(doc(json!({ "open": true, "view": "side", "active": "t2" }), tabs.clone()), 1, None);
            let split = frame(s, wire, window, cx);
            let c = chat(s);
            rect_is(&split["area"], [c.x as f64, c.y as f64, c.w as f64, c.h as f64]);
            assert!(c.w < 1440. - 400., "beside the panel: {c:?}");
            assert_eq!((split["presented"].clone(), split["presentedPage"].clone()), (json!(true), json!("p2")));
            // Full, the child's browser in front: its page is shown, the chat's column is not laid.
            s.workspace_receive(doc(json!({ "open": true, "view": "full", "active": "t2" }), tabs.clone()), 2, None);
            let full = frame(s, wire, window, cx);
            assert!(full["area"].is_null(), "no column of the chat's: {full}");
            assert!(s.column.rested.iter().all(|(f, _)| *f != a), "nothing of the chat at rest");
            assert_eq!((full["presented"].clone(), full["presentedPage"].clone()), (json!(true), json!("p2")));
            // Back on the chat in full: its whole column, from the first frame.
            s.workspace_receive(doc(json!({ "open": true, "view": "full", "active": crate::model::CHAT_TAB }), tabs), 3, None);
            let back = frame(s, wire, window, cx);
            let c = s.column.rested.iter().find(|(f, _)| *f == a).map(|(_, r)| *r).expect("the chat's column laid at rest");
            assert!(c.w > split["area"]["width"].as_f64().unwrap() as f32, "the whole column: {c:?}");
            rect_is(&back["area"], [c.x as f64, c.y as f64, c.w as f64, c.h as f64]);
            assert_eq!((back["presented"].clone(), back["presentedPage"].clone()), (json!(false), Value::Null));
            // A frame alike tells nothing more: the deck stays where it is.
            let _ = s.place_home(std::ptr::null_mut(), &a, 0., 1., window, cx);
            let _ = s.column_elements(cx);
            s.tell_deck(false);
            assert!(contexts(wire).is_empty());
        });
    }

    /// The native deck's context (pip/): the same chat, area, obstacles and tree as the helper's, in
    /// the layout's points whatever the zoom; asked of the shell it tells nothing to the helper, and
    /// `tell_deck` still says the deck window's points.
    #[test]
    fn the_native_decks_context_is_the_helpers_in_the_layouts_points() {
        if in_native_process() {
            return;
        }
        with_shell(|s, wire| {
            s.surfaces.set_zoom(1.1);
            s.overlay = Some(json!({ "kind": "usage" }));
            s.deck_obstacles(crate::shell::OVERLAY, vec![[400., 60., 100., 40.]]);
            rest(s, "a", Rect { x: 200., y: 50., w: 800., h: 600. });
            let context = s.deck_context(false);
            assert!(contexts(wire).is_empty(), "asking tells the helper nothing");
            assert_eq!(context.conversation_id, "a");
            assert_eq!(context.area, Some(ShellRect { x: 200., y: 50., width: 800., height: 600. }));
            assert_eq!(context.obstacles, [ShellRect { x: 400., y: 60., width: 100., height: 40. }]);
            assert_eq!(context.chats.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["kid"], "the tree, though `tell_deck` has not kept it yet");
            assert!(!context.presented && context.presented_page.is_none());
            let v = told(s, wire, false);
            rect_is(&v["area"], [220., 55., 880., 660.]);
            rect_is(&v["obstacles"][0], [440., 66., 110., 44.]);
            assert_eq!(s.deck_context(false).chats, context.chats, "and from the tree kept since");
            // Moving: no area, nothing to keep clear of, the same chat.
            let moving = s.deck_context(true);
            assert_eq!((moving.area, moving.obstacles.len(), moving.conversation_id.as_str()), (None, 0, "a"));
        });
    }

    /// Group 6: No helper up, no core: nothing told, nothing woken. Once both are there the next frame
    /// tells the context though nothing switched; a new helper hears it again. Only the
    /// context goes on the wire: no page opened for it.
    #[test]
    fn the_context_waits_for_the_helper_and_wakes_nothing() {
        let mut cx = gpui::TestAppContext::single();
        let window = cx.add_window(|_, _| Blank);
        let shell = cx.new(|cx| Shell::new(Helper::none().0, cx));
        window
            .update(&mut cx, |_, _, cx| {
                shell.update(cx, |s, _| {
                    s.core = Some(("http://127.0.0.1:9".into(), "test".into()));
                    s.current = Front::here("a").unwrap();
                    rest(s, "a", COLUMN);
                    assert!(!s.helper.is_up());
                    s.tell_deck(false);
                    assert!(s.deck.told.is_none(), "a helper down is told nothing");
                })
            })
            .expect("the test window");
        with_shell(|s, wire| {
            use std::io::Read;
            rest(s, "a", COLUMN);
            s.core = None;
            s.tell_deck(false);
            assert!(s.deck.told.is_none(), "no core, nothing told");
            // Ready: the next frame tells it, nothing switched.
            s.core = Some(("http://127.0.0.1:9".into(), "test".into()));
            s.tell_deck(false);
            wire.set_nonblocking(true).unwrap();
            let mut data = String::new();
            let _ = wire.read_to_string(&mut data);
            let lines: Vec<Value> = data.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
            assert_eq!(lines.iter().map(|m| m["type"].as_str().unwrap()).collect::<Vec<_>>(), ["pip.context"], "only the context: {lines:?}");
            assert!(s.surfaces.placed(COMPOSER).is_none());
            s.tell_deck(false);
            assert!(contexts(wire).is_empty());
            // Told to another helper's process: this one hears it again.
            let (_, json) = s.deck.told.clone().unwrap();
            s.deck.told = Some((Some(4242), json));
            assert_eq!(told(s, wire, false)["conversationId"], "a");
        });
    }

    /// The new chats: "new" (⌘N) and "new:<n>" (the Panoramica's +), as a frame lays them
    /// (`place_home` → `column_elements` → `tell_deck`, the native deck's `deck_context` too), with
    /// the window's own composer and with the composer's page: their own column at rest is the
    /// deck's area, no chat named; the Panoramica open over one keeps the deck aside, and closed
    /// onto "new:1" it is back.
    #[test]
    fn a_new_chat_and_the_panoramas_new_chat_are_the_decks_area_through_the_frame() {
        // This process's composer (the page's, unless the switch says otherwise), then the window's
        // own in a process of its own.
        if !crate::composer::host::enabled() {
            assert!(in_native_process());
        }
        let native = crate::composer::host::enabled();
        with_shell_window(|s, wire, window, cx| {
            (s.frame.width, s.frame.height, s.frame.rail, s.frame.sidebar_open) = (1440., 900., false, true);
            let _layers = s.surfaces.test_layer_tree();
            for draft in [Front::new_chat(), Front::here("new:1").expect("the Panoramica's new chat")] {
                s.current = draft.clone();
                // Both new chats say the same context ("" and the same column): each heard on its own.
                s.deck.told = None;
                assert_eq!(s.native_footer(&draft), native, "{draft}");
                if !native {
                    // The composer's page draws the whole of a new chat's column, placed at rest.
                    assert_eq!(s.column_surface(&draft), COMPOSER);
                    let chat = s.frame_for(&draft).0.regions().chat.expect("the new chat's column");
                    s.surfaces.test_open(&s.helper, COMPOSER, SurfaceQuery::Composer);
                    s.surfaces.test_place_at(COMPOSER, Some(Place::at_home(chat.x, chat.y, chat.w, chat.h)));
                }
                s.column.areas.clear();
                let _ = s.place_home(std::ptr::null_mut(), &draft, 0., 1., window, cx);
                let _ = s.column_elements(cx);
                let c = s.column.rested.iter().find(|(f, _)| *f == draft).map(|(_, r)| *r).unwrap_or_else(|| panic!("{draft}: its column laid at rest"));
                assert!(c.w > 0. && c.h > 0., "{draft}: {c:?}");
                let v = told(s, wire, false);
                rect_is(&v["area"], [c.x as f64, c.y as f64, c.w as f64, c.h as f64]);
                assert_eq!((v["conversationId"].clone(), v["chats"].clone()), (json!(""), json!([])), "{draft}: no chat yet");
                let context = s.deck_context(false);
                assert_eq!(context.area, Some(ShellRect { x: c.x, y: c.y, width: c.w, height: c.h }), "{draft}: the native deck's too");
                assert!(context.conversation_id.is_empty());
            }
            // The Panoramica over "new:1": aside; closed onto it, back.
            let now = std::time::Instant::now();
            *s.pano_for_test() = Some(crate::pano::Pano::opening(now));
            let open = told(s, wire, false);
            assert!(open["area"].is_null(), "in the Panoramica: {open}");
            *s.pano_for_test() = None;
            s.column.areas.clear();
            let draft = s.current.clone();
            let _ = s.place_home(std::ptr::null_mut(), &draft, 0., 1., window, cx);
            let _ = s.column_elements(cx);
            assert!(!told(s, wire, false)["area"].is_null(), "closed onto the Panoramica's new chat");
        });
    }

    /// The workspace of a new chat: the browser's home `HOME`, its tabs owned by `owner`.
    fn draft_doc(owner: &str, layout: Value, tabs: Value) -> cadrega_core_client::WorkspaceState {
        serde_json::from_value(json!({ "width": 600, "swapped": false, "browserHome": HOME, "layouts": { owner: layout }, "tabs": tabs })).unwrap()
    }

    const HOME: &str = "7d3c1f2e-4b5a-4c6d-8e7f-9a0b1c2d3e4f";

    fn pinned(id: &str, chat: &str) -> crate::protocol::PipCardMeta {
        crate::protocol::PipCardMeta { pinned: true, rev: 1, ..crate::pip::cards::tests::card(id, chat) }
    }

    /// Over a new chat ("new", "new:<n>") the person's own pages show (no agent's: it has no chat
    /// yet). A page of its panel's browser in front (browsed in the new chat, under the browser's
    /// home, or put in the deck from another chat) leaves the deck while it shows there, and is back
    /// as soon as another tab, the panel closed, or another chat is in front. A paired Computer's
    /// chat and new chat stay without a deck.
    #[test]
    fn a_new_chats_deck_shows_the_persons_pages_and_steps_aside_for_the_one_in_its_panel() {
        if in_native_process() {
            return;
        }
        with_shell(|s, _| {
            let mut pip = crate::pip::Pip::default();
            for card in [pinned("p-home", HOME), pinned("p-alpha", "a"), crate::protocol::PipCardMeta { rev: 1, ..crate::pip::cards::tests::card("agent", "a") }] {
                pip.hear(crate::protocol::FromHelper::PipCard { card, image: None });
            }
            let mut shown = |s: &Shell| {
                let view = pip.view(&s.deck_context(false));
                (view.visible, view.cards)
            };
            let side = |active: &str| json!({ "open": true, "view": "side", "active": active });
            let tabs = json!([
                browser("t-home", "new:2", HOME, Some("p-home")),
                browser("t-alpha", "new:2", "a", Some("p-alpha")),
                { "id": "f", "type": "files", "title": "f", "owner": "new:2" }
            ]);
            for draft in ["new", "new:2"] {
                s.current = Front::here(draft).unwrap();
                rest(s, draft, COLUMN);
                s.workspace_receive(draft_doc(draft, json!({ "open": false, "view": "side" }), json!([])), 1, None);
                assert_eq!(shown(s), (true, vec!["p-home".to_string(), "p-alpha".into()]), "{draft}: the person's own pages, no agent's");
            }
            // "new:2" with its own page in front of its panel: that card leaves, the other stays.
            s.workspace_receive(draft_doc("new:2", side("t-home"), tabs.clone()), 2, None);
            let context = s.deck_context(false);
            assert_eq!((context.presented, context.presented_page.as_deref()), (true, Some("p-home")));
            assert_eq!(shown(s), (true, vec!["p-alpha".to_string()]));
            // A page put in the deck from chat "a", shown in the new chat's panel: the same.
            s.workspace_receive(draft_doc("new:2", side("t-alpha"), tabs.clone()), 3, None);
            assert_eq!(shown(s), (true, vec!["p-home".to_string()]));
            // Another tab in front, the panel closed: both back.
            s.workspace_receive(draft_doc("new:2", side("f"), tabs.clone()), 4, None);
            assert_eq!(shown(s), (true, vec!["p-home".to_string(), "p-alpha".into()]));
            s.workspace_receive(draft_doc("new:2", json!({ "open": false, "view": "side", "active": "t-home" }), tabs.clone()), 5, None);
            assert_eq!(shown(s), (true, vec!["p-home".to_string(), "p-alpha".into()]));
            // Back on chat "a": its agent's page and the person's; a stranger's tab in its panel sends
            // no agent's card away (the chat's semantics as they were).
            s.workspace_receive(draft_doc("new:2", side("t-home"), tabs), 6, None);
            s.current = Front::here("a").unwrap();
            rest(s, "a", COLUMN);
            assert_eq!(shown(s), (true, vec!["p-home".to_string(), "p-alpha".into(), "agent".into()]));
            // A paired Computer's chat and new chat: no deck.
            let pin = crate::front::Pin::new(&"K".repeat(43)).expect("a pin");
            for paired in [Front::new_chat_on(pin.clone()), Front::parse(&format!("{}/chat/a", "K".repeat(43))).unwrap()] {
                s.current = paired.clone();
                s.column.rested = vec![(paired.clone(), COLUMN)];
                assert!(!shown(s).0, "{paired}");
            }
        });
    }

    /// A card pressed over a new chat: its page opens in the new chat's own panel, whatever chat or
    /// profile it is of, and nothing else comes in front; a page of the browser's home asked with no
    /// place (the pill, the web deck over a new chat) opens in the panel of what is in front, and is
    /// never gone to as a chat. Over a chat, as before.
    #[test]
    fn a_card_pressed_over_a_new_chat_opens_in_its_panel_never_in_a_chat_named_by_its_profile() {
        if in_native_process() {
            return;
        }
        with_shell(|s, _| {
            s.workspace_receive(draft_doc("new", json!({ "open": false, "view": "side" }), json!([])), 1, None);
            assert!(s.is_browser_home(HOME) && !s.is_browser_home("a") && !s.is_browser_home(""));
            let open = |s: &Shell, card: crate::protocol::PipCardMeta, owner: &str| match s.pip_open_request(card, owner.into()) {
                crate::protocol::Request::PageShow { conversation_id, page_id, place } => (conversation_id, page_id, place),
                other => panic!("{other:?}"),
            };
            for draft in ["new", "new:1"] {
                s.current = Front::here(draft).unwrap();
                // The native deck over a new chat names no owner (`""`).
                for chat in [HOME, "a"] {
                    let (conversation_id, page_id, place) = open(s, pinned("p", chat), "");
                    assert_eq!((conversation_id.as_str(), page_id.as_str(), place.as_deref()), (chat, "p", Some(draft)));
                    let (owner, take, to) = s.page_show_target(conversation_id, place);
                    assert_eq!((owner.as_str(), take, to), (draft, true, Some(s.current.clone())), "{draft} {chat}");
                }
                // The pill (no place), the web deck over a new chat (`place: ""`): the same panel.
                for place in [None, Some(String::new())] {
                    let (owner, take, to) = s.page_show_target(HOME.into(), place);
                    assert_eq!((owner.as_str(), take, to), (draft, true, Some(s.current.clone())));
                }
            }
            // Over chat "a": a page of its own opens there; one of another chat or of the browser's
            // home is given to its panel; asked from the pill, a chat's page brings that chat.
            s.current = Front::here("a").unwrap();
            let (c, _, place) = open(s, pinned("p", "a"), "a");
            assert_eq!(s.page_show_target(c, place), ("a".into(), false, Front::here("a")));
            let (c, _, place) = open(s, pinned("p", HOME), "a");
            assert_eq!(s.page_show_target(c, place), ("a".into(), true, Front::here("a")));
            assert_eq!(s.page_show_target("kid".into(), Some("a".into())), ("a".into(), true, Front::here("a")));
            assert_eq!(s.page_show_target("else".into(), None), ("else".into(), false, Front::here("else")));
            assert_eq!(s.page_show_target(HOME.into(), None), ("a".into(), true, Front::here("a")));
            // A paired Computer's chat in front: a page of the browser's home is gone to nowhere.
            s.current = Front::parse(&format!("{}/chat/a", "K".repeat(43))).unwrap();
            assert_eq!(s.page_show_target(HOME.into(), None), (HOME.into(), false, None));
        });
    }
}
