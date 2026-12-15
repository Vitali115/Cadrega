//! The native timeline's elements as AppKit gives them to a screen reader (docs/shell.md,
//! "The timeline: accessibility"). Each node of the document (mod.rs) is an
//! `NSAccessibilityElement` of the class `CadregaTimelineElement`, kept by the node's id, so a
//! reader keeps its place while blocks are laid out again, text streams in, the list scrolls
//! and pages arrive. The root ("Conversation timeline") is listed among the window's own
//! children by accessibility.rs, where the chat's page was, before the composer.
//!
//! As accessibility.rs does for the chrome, what AppKit asks on other threads is answered from
//! a snapshot the main thread publishes once a frame: each element keeps its frame in its
//! block, and the snapshot where each block and the content are, so a scroll or a switch
//! moves every frame at once and costs one small publish. What a reader asks the timeline to
//! do (press, scroll to an element, take the keyboard, select text) goes to the main thread as
//! a `Request`, done on the window's next frame.
use super::{Kind, Lines, Node};
use crate::timeline::layout::Rect;
use cocoa::base::{BOOL, NO, YES, id, nil};
use cocoa::foundation::{NSArray, NSAutoreleasePool, NSPoint, NSRect, NSSize, NSString};
use futures::channel::mpsc::{UnboundedReceiver, UnboundedSender, unbounded};
use objc::declare::ClassDecl;
use objc::rc::StrongPtr;
use objc::runtime::{Class, Object, Sel};
use objc::{class, msg_send, sel, sel_impl};
use std::collections::{HashMap, HashSet};
use std::ffi::{CStr, c_char};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

/// A range of UTF-16 units, as AppKit gives and takes text ranges (`NSRange`).
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AxRange {
    pub location: usize,
    pub length: usize,
}

unsafe impl objc::Encode for AxRange {
    fn encode() -> objc::Encoding {
        // SAFETY: NSRange's own encoding on a 64-bit Mac.
        unsafe { objc::Encoding::from_str("{_NSRange=QQ}") }
    }
}

/// What a reader asks of the timeline, by element.
#[derive(Clone, Debug, PartialEq)]
pub enum Request {
    Press(String),
    /// One of its custom actions (`accessibilityCustomActions`), by its place in the node's list.
    Action(String, usize),
    /// `AXShowMenu`: its menu (VoiceOver's VO-⇧-M).
    Menu(String),
    /// `AXScrollToVisible`: VoiceOver moved to it.
    Scroll(String),
    /// Keyboard focus follows VoiceOver's cursor onto a control.
    Focus(String),
    /// A text's selection, in its UTF-16 units.
    Select(String, AxRange),
    /// A reader walked into the timeline: build it.
    Wanted,
}

impl Request {
    /// The id of the element it names; `Wanted` names none.
    pub fn id(&self) -> Option<&str> {
        match self {
            Request::Press(id) | Request::Action(id, _) | Request::Menu(id) | Request::Scroll(id) | Request::Focus(id) | Request::Select(id, _) => Some(id),
            Request::Wanted => None,
        }
    }
}

/// A request with the chat and the generation of the tree its element was made in (none for
/// `Wanted`, which is no element's): done only while both still hold (`Tree::admits`). A press
/// queued on one chat's tree is never done on the next one's, whatever element ids they share.
#[derive(Clone, Debug, PartialEq)]
pub struct Asked {
    pub from: Option<(Arc<str>, u64)>,
    pub request: Request,
}

/// How long after a reader last listed the timeline's children its elements are still made,
/// as the chrome's are (accessibility.rs).
pub const READ_FOR_MS: u64 = 30_000;

/// The root's block, and the block of what stands outside the blocks (in the content).
const ROOT: u32 = u32::MAX;
const EXTRA: u32 = u32::MAX - 1;
/// The depth that marks an island's page among a block's elements: a point over it is asked
/// of the page.
const REMOTE: u16 = u16::MAX;

/// An object of a snapshot, read on any thread. Retaining and releasing are.
pub struct Retained(pub StrongPtr);
unsafe impl Send for Retained {}
unsafe impl Sync for Retained {}

/// What an element answers from, besides the snapshot.
#[derive(Clone, Default)]
struct Info {
    tree: usize,
    id: String,
    block: u32,
    /// In its block (x from the rows' left), or in the content for `EXTRA`.
    frame: Rect,
    /// Its text, for a text's ranges, and where its characters are.
    text: Option<(Arc<str>, Arc<Lines>)>,
    press: bool,
    /// The chat and the tree's generation it was made in (`Tree::begin`).
    made: Option<(Arc<str>, u64)>,
    focusable: bool,
    /// A disclosure: it has an expanded state (others answer none, not "collapsed").
    expandable: bool,
    /// Its custom actions' words, in order, and whether it has a menu (`AXShowMenu`).
    actions: Vec<String>,
    menu: bool,
}

struct Shared {
    info: Mutex<Info>,
}

/// A block as the snapshot has it: its place, its index in the list, and its elements with
/// their frames and depth (for what a point finds).
#[derive(Clone)]
struct BlockSnap {
    y: f32,
    h: f32,
    index: usize,
    elements: Arc<Vec<(Rect, Retained, u16)>>,
}

/// What the elements answer from, as last published.
struct Snap {
    /// The window's view on screen (AppKit's coordinates) and the window's zoom.
    screen: NSRect,
    zoom: f32,
    /// Where the content's top left is in the window (the rows' left, the timeline's top less
    /// the scroll), and the timeline's rectangle in the window.
    origin: (f32, f32),
    clip: Rect,
    blocks: HashMap<u32, BlockSnap>,
    focused: Option<Retained>,
    /// The chat's selection: (block index, text box, byte) at each end, in order.
    selection: Option<((usize, usize, usize), (usize, usize, usize))>,
    sender: UnboundedSender<Asked>,
    wanted: Arc<AtomicU64>,
}

fn snaps() -> std::sync::MutexGuard<'static, HashMap<usize, Snap>> {
    static SNAPS: OnceLock<Mutex<HashMap<usize, Snap>>> = OnceLock::new();
    SNAPS.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

/// What an element was last told, so AppKit is told only what changed.
#[derive(Default, PartialEq)]
struct Told {
    kind: Option<Kind>,
    label: String,
    help: Option<String>,
    expanded: Option<bool>,
    disabled: bool,
    href: Option<String>,
    children: Vec<usize>,
}

struct Kept {
    element: StrongPtr,
    shared: Arc<Shared>,
    told: Told,
    seen: bool,
}

/// A block's elements as last built: what it was built from, its top elements, every id in it.
struct BlockKept {
    drawn: usize,
    width: i32,
    top: Vec<StrongPtr>,
    ids: Vec<String>,
    elements: Arc<Vec<(Rect, Retained, u16)>>,
}

/// The main thread's side: the elements by id, the blocks they belong to, the root.
pub struct Tree {
    key: usize,
    pub root: StrongPtr,
    root_shared: Arc<Shared>,
    elements: HashMap<String, Kept>,
    blocks: HashMap<String, BlockKept>,
    block_ids: HashMap<String, u32>,
    next_block: u32,
    /// The chat whose elements these are.
    pub chat: String,
    /// The same, shared with each element made for it.
    chat_shared: Arc<str>,
    /// Counts the times every element was let go: an element answers for its generation only.
    pub generation: u64,
    children: Vec<usize>,
    sender: UnboundedSender<Asked>,
    pub receiver: Option<UnboundedReceiver<Asked>>,
    /// When a reader last listed the timeline's children (ms since the epoch, 0 never): it is
    /// built for `READ_FOR_MS` after.
    pub wanted: Arc<AtomicU64>,
    /// What each element does when pressed, and where it is (its block's key, its frame). Read
    /// only through `resolve`: the one rule by which an id becomes an act.
    targets: HashMap<String, Target>,
    /// Posted after the frame's publish.
    posts: Vec<(StrongPtr, &'static str)>,
}

/// An element's block, frame in it, what a press does, and its text's place.
#[derive(Clone, Debug)]
pub struct Target {
    pub block: String,
    pub frame: Rect,
    pub press: Option<super::Press>,
    /// Its custom actions' presses, in the node's order, and its menu's.
    pub actions: Vec<super::Press>,
    pub menu: Option<super::Press>,
    pub lines: Option<Arc<Lines>>,
    pub text: Option<Arc<str>>,
}

impl Tree {
    pub fn new() -> Tree {
        let (sender, receiver) = unbounded();
        let key = {
            static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(1);
            NEXT.fetch_add(1, Ordering::Relaxed)
        };
        let (root, root_shared) = unsafe { create(key, "timeline") };
        root_shared.info.lock().unwrap_or_else(|e| e.into_inner()).block = ROOT;
        unsafe {
            let _: () = msg_send![*root, setAccessibilityRole: ns("AXGroup")];
            let _: () = msg_send![*root, setAccessibilityLabel: ns(super::timeline_label())];
        }
        let wanted = Arc::new(AtomicU64::new(0));
        snaps().insert(key, Snap { screen: NSRect::new(NSPoint::new(0., 0.), NSSize::new(0., 0.)), zoom: 1., origin: (0., 0.), clip: Rect::default(), blocks: HashMap::new(), focused: None, selection: None, sender: sender.clone(), wanted: wanted.clone() });
        Tree { key, root, root_shared, elements: HashMap::new(), blocks: HashMap::new(), block_ids: HashMap::new(), next_block: 0, chat: String::new(), chat_shared: Arc::from(""), generation: 0, children: Vec::new(), sender, receiver: Some(receiver), wanted, targets: HashMap::new(), posts: Vec::new() }
    }

    /// Another chat in front: every element let go, a new generation of them made for `chat`.
    pub fn begin(&mut self, chat: &str) {
        self.clear();
        self.chat = chat.to_string();
        self.chat_shared = Arc::from(chat);
    }

    /// THE rule by which an id of this tree becomes what it does, on every road (access/mod.rs
    /// lists them, and its test fails on a road not listed): AppKit's press, scroll, focus and
    /// selection; Return and Space on the focused control; that control's ring; the element said
    /// focused. An id resolves only when it was given in this tree's chat and generation
    /// (`made`: an element's, as its request says, or the focus's, as it was accepted), with that
    /// chat in front AND shown by the feed (`shown`). A switch whose frame has not come yet
    /// leaves the tree of the chat before installed, with the same keys; a chat brought back
    /// makes its elements again, in another generation: in both an id names something else.
    pub fn resolve(&self, made: (&str, u64), front: &str, shown: &str, id: &str) -> Option<&Target> {
        let (chat, generation) = made;
        if chat != front || self.chat != front || shown != front || generation != self.generation {
            return None;
        }
        self.targets.get(id)
    }

    /// The element of an id as `resolve` holds it: the one said focused.
    pub fn resolved_element(&self, made: (&str, u64), front: &str, shown: &str, id: &str) -> Option<StrongPtr> {
        self.resolve(made, front, shown, id)?;
        self.element(id)
    }

    /// Lets go of every element (another chat came in front).
    pub fn clear(&mut self) {
        self.generation += 1;
        for (_, kept) in self.elements.drain() {
            self.posts.push((kept.element, "AXUIElementDestroyed"));
        }
        self.blocks.clear();
        self.block_ids.clear();
        self.targets.clear();
    }

    fn block_id(&mut self, key: &str) -> u32 {
        if let Some(id) = self.block_ids.get(key) {
            return *id;
        }
        let id = self.next_block;
        self.next_block = self.next_block.wrapping_add(1) % EXTRA;
        self.block_ids.insert(key.to_string(), id);
        id
    }

    /// Whether the block's elements were built from this layout (`drawn`: its address).
    pub fn is_current(&self, key: &str, drawn: usize, width: i32) -> bool {
        self.blocks.get(key).is_some_and(|b| b.drawn == drawn && b.width == width)
    }

    /// The block's elements from its nodes: made or updated, those gone let go.
    pub fn set_block(&mut self, key: &str, drawn: usize, width: i32, nodes: &[Node], island: &dyn Fn(&str) -> Option<StrongPtr>) {
        let block = self.block_id(key);
        let before: HashSet<String> = self.blocks.get(key).map(|b| b.ids.iter().cloned().collect()).unwrap_or_default();
        let mut ids = Vec::new();
        let mut flat = Vec::new();
        let mut top = Vec::new();
        for n in nodes {
            if let Some(e) = self.sync(n, block, key, 0, &mut ids, &mut flat, island) {
                top.push(e);
            }
        }
        let now: HashSet<&String> = ids.iter().collect();
        for gone in before.iter().filter(|i| !now.contains(i)) {
            if let Some(kept) = self.elements.remove(gone) {
                self.posts.push((kept.element, "AXUIElementDestroyed"));
            }
            self.targets.remove(gone);
        }
        self.blocks.insert(key.to_string(), BlockKept { drawn, width, top, ids, elements: Arc::new(flat) });
    }

    /// Lets go of the blocks no longer in the list.
    pub fn retain_blocks(&mut self, keys: &HashSet<&str>) {
        let gone: Vec<String> = self.blocks.keys().filter(|k| !keys.contains(k.as_str())).cloned().collect();
        // An id another kept block claims stays: a card's controls go by their record (`card:<id>`),
        // and a band whose key changed made them again under its new key.
        let claimed: HashSet<String> = self.blocks.iter().filter(|(k, _)| keys.contains(k.as_str())).flat_map(|(_, b)| b.ids.iter().cloned()).collect();
        for key in gone {
            if let Some(b) = self.blocks.remove(&key) {
                for id in b.ids.into_iter().filter(|id| !claimed.contains(id)) {
                    if let Some(kept) = self.elements.remove(&id) {
                        self.posts.push((kept.element, "AXUIElementDestroyed"));
                    }
                    self.targets.remove(&id);
                }
            }
            self.block_ids.remove(&key);
        }
    }

    /// An element of the content outside the blocks (the history's edge, the button back to
    /// the latest), its frame in the content.
    pub fn set_extra(&mut self, node: &Node) -> StrongPtr {
        self.set_extra_island(node, &|_| None).unwrap_or_else(|| self.root.clone())
    }

    /// An element beside the blocks that may be an island's page (the diff card's preview):
    /// none while its page has no element.
    pub fn set_extra_island(&mut self, node: &Node, island: &dyn Fn(&str) -> Option<StrongPtr>) -> Option<StrongPtr> {
        let mut ids = Vec::new();
        let mut flat = Vec::new();
        self.sync(node, EXTRA, "", 0, &mut ids, &mut flat, island)
    }

    pub fn drop_extra(&mut self, id: &str) {
        if let Some(kept) = self.elements.remove(id) {
            self.posts.push((kept.element, "AXUIElementDestroyed"));
        }
        self.targets.remove(id);
    }

    /// The root's children, in order: told to AppKit when they change.
    pub fn set_children(&mut self, order: &[&str], before: &[StrongPtr], after: &[StrongPtr]) {
        let mut list: Vec<StrongPtr> = before.to_vec();
        for key in order {
            if let Some(b) = self.blocks.get(*key) {
                list.extend(b.top.iter().cloned());
            }
        }
        list.extend(after.iter().cloned());
        let ids: Vec<usize> = list.iter().map(|e| **e as usize).collect();
        if ids == self.children {
            return;
        }
        self.children = ids;
        unsafe {
            let raw: Vec<id> = list.iter().map(|e| **e).collect();
            for e in &raw {
                // An island's page is a remote element, whose parent is its owner's to answer
                // (it has no setter: setting one threw, a live island read by a reader quitting
                // the shell).
                let settable: bool = msg_send![*e, respondsToSelector: sel!(setAccessibilityParent:)];
                if settable {
                    let _: () = msg_send![*e, setAccessibilityParent: *self.root];
                }
            }
            let array = NSArray::arrayWithObjects(nil, &raw);
            let _: () = msg_send![*self.root, setAccessibilityChildren: array];
        }
        self.posts.push((self.root.clone(), "AXLayoutChanged"));
    }

    /// One node and what it holds, made or updated; its element, or none for nothing to read.
    #[allow(clippy::too_many_arguments)]
    fn sync(&mut self, n: &Node, block: u32, key: &str, depth: u16, ids: &mut Vec<String>, flat: &mut Vec<(Rect, Retained, u16)>, island: &dyn Fn(&str) -> Option<StrongPtr>) -> Option<StrongPtr> {
        if let Kind::Island(surface) = &n.kind {
            // The island's page, grafted where its block is (its frames are the helper's); a
            // point over it is the page's to find.
            let page = island(surface)?;
            flat.push((n.frame, Retained(page.clone()), REMOTE));
            return Some(page);
        }
        let tree = self.key;
        let kept = self.elements.entry(n.id.clone()).or_insert_with(|| {
            let (element, shared) = unsafe { create(tree, &n.id) };
            Kept { element, shared, told: Told::default(), seen: false }
        });
        kept.seen = true;
        let element = kept.element.clone();
        {
            let mut info = kept.shared.info.lock().unwrap_or_else(|e| e.into_inner());
            info.block = block;
            info.frame = n.frame;
            info.press = n.press.is_some();
            info.made = Some((self.chat_shared.clone(), self.generation));
            info.focusable = n.press.is_some() && !n.disabled;
            info.expandable = n.expanded.is_some();
            info.actions = n.actions.iter().map(|(name, _)| name.clone()).collect();
            info.menu = n.menu.is_some();
            info.text = match (&n.lines, n.kind.is_text()) {
                (Some(lines), true) => Some((Arc::from(n.label.as_str()), lines.clone())),
                _ => None,
            };
        }
        unsafe { tell(&element, &mut kept.told, n) };
        ids.push(n.id.clone());
        flat.push((n.frame, Retained(element.clone()), depth));
        self.targets.insert(n.id.clone(), Target { block: key.to_string(), frame: n.frame, press: n.press.clone(), actions: n.actions.iter().map(|(_, p)| p.clone()).collect(), menu: n.menu.clone(), lines: n.lines.clone(), text: n.kind.is_text().then(|| Arc::from(n.label.as_str())) });
        let mut children = Vec::new();
        for c in &n.children {
            if let Some(e) = self.sync(c, block, key, depth + 1, ids, flat, island) {
                children.push(e);
            }
        }
        let kept = self.elements.get_mut(&n.id)?;
        let list: Vec<usize> = children.iter().map(|e| **e as usize).collect();
        if kept.told.children != list {
            kept.told.children = list;
            unsafe {
                let raw: Vec<id> = children.iter().map(|e| **e).collect();
                for e in &raw {
                    let settable: bool = msg_send![*e, respondsToSelector: sel!(setAccessibilityParent:)];
                    if settable {
                        let _: () = msg_send![*e, setAccessibilityParent: *element];
                    }
                }
                let array = NSArray::arrayWithObjects(nil, &raw);
                let _: () = msg_send![*element, setAccessibilityChildren: array];
                if let Kind::Table { .. } = n.kind {
                    let _: () = msg_send![*element, setAccessibilityRows: array];
                }
            }
        }
        Some(element)
    }

    /// The block's elements as the snapshot keeps them.
    fn block_snap(&self, key: &str, y: f32, h: f32, index: usize) -> Option<(u32, BlockSnap)> {
        let b = self.blocks.get(key)?;
        let id = *self.block_ids.get(key)?;
        Some((id, BlockSnap { y, h, index, elements: b.elements.clone() }))
    }

    /// Publishes where everything is this frame. `view`: the window's NSView; `blocks`: each
    /// block's key, top and height in the content and index; `focused`: the element with the
    /// keyboard (the root when the timeline has it and no control does).
    #[allow(clippy::too_many_arguments)]
    pub fn publish(&mut self, view: id, zoom: f32, origin: (f32, f32), clip: Rect, blocks: &[(&str, f32, f32)], focused: Option<StrongPtr>, selection: Option<((usize, usize, usize), (usize, usize, usize))>) {
        let screen = unsafe { view_on_screen(view) };
        let mut map = HashMap::new();
        for (index, (key, y, h)) in blocks.iter().enumerate() {
            if let Some((id, b)) = self.block_snap(key, *y, *h, index) {
                map.insert(id, b);
            }
        }
        if let Some(snap) = snaps().get_mut(&self.key) {
            if let Some(screen) = screen {
                snap.screen = screen;
            }
            snap.zoom = zoom;
            snap.origin = origin;
            snap.clip = clip;
            snap.blocks = map;
            snap.focused = focused.map(Retained);
            snap.selection = selection;
        }
        for (element, notification) in self.posts.drain(..) {
            unsafe { NSAccessibilityPostNotification(*element, ns(notification)) };
        }
    }

    /// The element of a node, if it has one (outside this file, through `resolved_element`).
    fn element(&self, id: &str) -> Option<StrongPtr> {
        self.elements.get(id).map(|k| k.element.clone())
    }

    pub fn post(&mut self, element: StrongPtr, notification: &'static str) {
        self.posts.push((element, notification));
    }
}

impl Drop for Tree {
    fn drop(&mut self) {
        snaps().remove(&self.key);
    }
}

/// Says something without the reader moving (`NSAccessibilityAnnouncementRequestedNotification`):
/// polite after what is being said, else at once.
pub fn announce(text: &str, polite: bool) {
    if crate::shield::enabled() {
        static REPORTED: std::sync::Once = std::sync::Once::new();
        REPORTED.call_once(|| eprintln!("shield pid {}: neutralized: speak accessibility announcements", std::process::id()));
        return;
    }
    unsafe {
        let app: id = msg_send![class!(NSApplication), sharedApplication];
        let priority: id = msg_send![class!(NSNumber), numberWithInteger: if polite { 10isize } else { 50isize }];
        let keys = [ns("AXAnnouncementKey"), ns("AXPriorityKey")];
        let values = [ns(text), priority];
        let info: id = msg_send![class!(NSDictionary), dictionaryWithObjects: values.as_ptr() forKeys: keys.as_ptr() count: 2usize];
        NSAccessibilityPostNotificationWithUserInfo(app, ns("AXAnnouncementRequested"), info);
    }
}

/// Whether VoiceOver or Switch Control is on.
pub fn assistive() -> bool {
    unsafe {
        let workspace: id = msg_send![class!(NSWorkspace), sharedWorkspace];
        let voiceover: BOOL = msg_send![workspace, isVoiceOverEnabled];
        let switch: BOOL = msg_send![workspace, isSwitchControlEnabled];
        voiceover == YES || switch == YES
    }
}

fn ns(s: &str) -> id {
    unsafe { NSString::alloc(nil).init_str(s).autorelease() }
}

unsafe fn view_on_screen(view: id) -> Option<NSRect> {
    if view.is_null() {
        return None;
    }
    unsafe {
        let window: id = msg_send![view, window];
        if window == nil {
            return None;
        }
        let bounds: NSRect = msg_send![view, bounds];
        let in_window: NSRect = msg_send![view, convertRect: bounds toView: nil];
        Some(msg_send![window, convertRectToScreen: in_window])
    }
}

/// Tells the element what changed about its node, everything the first time.
unsafe fn tell(element: &StrongPtr, told: &mut Told, n: &Node) {
    let e = **element;
    unsafe {
        let first = told.kind.as_ref() != Some(&n.kind);
        if first {
            let (role, subrole) = n.kind.ax_role();
            let _: () = msg_send![e, setAccessibilityRole: ns(role)];
            let _: () = msg_send![e, setAccessibilitySubrole: subrole.map_or(nil, ns)];
            match n.kind {
                Kind::Heading(level) => {
                    let v: id = msg_send![class!(NSNumber), numberWithInt: level as i32];
                    let _: () = msg_send![e, setAccessibilityValue: v];
                }
                Kind::Checkbox(checked) => {
                    let v: id = msg_send![class!(NSNumber), numberWithInt: checked as i32];
                    let _: () = msg_send![e, setAccessibilityValue: v];
                    let _: () = msg_send![e, setAccessibilityEnabled: NO];
                }
                Kind::Table { rows, cols } => {
                    let _: () = msg_send![e, setAccessibilityRowCount: rows as isize];
                    let _: () = msg_send![e, setAccessibilityColumnCount: cols as isize];
                }
                Kind::Disclosure => {
                    let open: id = msg_send![class!(NSNumber), numberWithInt: n.expanded.unwrap_or(false) as i32];
                    let _: () = msg_send![e, setAccessibilityValue: open];
                }
                Kind::Row(r) => {
                    let _: () = msg_send![e, setAccessibilityIndex: r as isize];
                }
                Kind::Cell { row, col, .. } => {
                    let _: () = msg_send![e, setAccessibilityRowIndexRange: AxRange { location: row, length: 1 }];
                    let _: () = msg_send![e, setAccessibilityColumnIndexRange: AxRange { location: col, length: 1 }];
                }
                _ => {}
            }
            told.kind = Some(n.kind.clone());
        }
        if first || told.label != n.label {
            told.label = n.label.clone();
            match n.kind {
                // Text reads its value; a heading and a link their title; the rest their label.
                Kind::Text => {
                    let _: () = msg_send![e, setAccessibilityValue: ns(&n.label)];
                }
                Kind::Heading(_) | Kind::Link => {
                    let _: () = msg_send![e, setAccessibilityTitle: ns(&n.label)];
                }
                _ => {
                    let _: () = msg_send![e, setAccessibilityLabel: if n.label.is_empty() { nil } else { ns(&n.label) }];
                }
            }
        }
        if first || told.help != n.help {
            told.help = n.help.clone();
            let _: () = msg_send![e, setAccessibilityHelp: n.help.as_deref().map_or(nil, ns)];
        }
        if first || told.expanded != n.expanded {
            told.expanded = n.expanded;
            if let Some(open) = n.expanded {
                let _: () = msg_send![e, setAccessibilityExpanded: if open { YES } else { NO }];
                if n.kind == Kind::Disclosure {
                    let v: id = msg_send![class!(NSNumber), numberWithInt: open as i32];
                    let _: () = msg_send![e, setAccessibilityValue: v];
                }
            }
        }
        if (first || told.disabled != n.disabled) && !matches!(n.kind, Kind::Checkbox(_)) {
            told.disabled = n.disabled;
            let _: () = msg_send![e, setAccessibilityEnabled: if n.disabled { NO } else { YES }];
        }
        if first || told.href != n.href {
            told.href = n.href.clone();
            let url: id = match &n.href {
                Some(h) => msg_send![class!(NSURL), URLWithString: ns(h)],
                None => nil,
            };
            let _: () = msg_send![e, setAccessibilityURL: url];
        }
    }
}

// ── The element class ────────────────────────────────────────────────────────────────────

unsafe extern "C" {
    fn NSAccessibilityPostNotification(element: id, notification: id);
    fn NSAccessibilityPostNotificationWithUserInfo(element: id, notification: id, info: id);
}

fn element_class() -> &'static Class {
    if let Some(class) = Class::get("CadregaTimelineElement") {
        return class;
    }
    let mut decl = ClassDecl::new("CadregaTimelineElement", class!(NSAccessibilityElement)).unwrap();
    decl.add_ivar::<usize>("cadregaShared");
    unsafe {
        decl.add_method(sel!(dealloc), dealloc as extern "C" fn(&Object, Sel));
        decl.add_method(sel!(accessibilityFrame), frame as extern "C" fn(&Object, Sel) -> NSRect);
        decl.add_method(sel!(accessibilityPerformPress), perform_press as extern "C" fn(&Object, Sel) -> BOOL);
        decl.add_method(sel!(isAccessibilitySelectorAllowed:), allows as extern "C" fn(&Object, Sel, Sel) -> BOOL);
        decl.add_method(sel!(accessibilityActionNames), action_names as extern "C" fn(&Object, Sel) -> id);
        decl.add_method(sel!(accessibilityPerformAction:), perform_action as extern "C" fn(&Object, Sel, id));
        decl.add_method(sel!(accessibilityCustomActions), custom_actions as extern "C" fn(&Object, Sel) -> id);
        decl.add_method(sel!(cadregaPerformCustomAction:), perform_custom_action as extern "C" fn(&Object, Sel, id) -> BOOL);
        decl.add_method(sel!(accessibilityHitTest:), hit_test as extern "C" fn(&Object, Sel, NSPoint) -> id);
        decl.add_method(sel!(accessibilityChildren), children as extern "C" fn(&Object, Sel) -> id);
        decl.add_method(sel!(accessibilityFocusedUIElement), focused_element as extern "C" fn(&Object, Sel) -> id);
        decl.add_method(sel!(isAccessibilityFocused), is_focused as extern "C" fn(&Object, Sel) -> BOOL);
        decl.add_method(sel!(setAccessibilityFocused:), set_focused as extern "C" fn(&Object, Sel, BOOL));
        decl.add_method(sel!(accessibilityNumberOfCharacters), characters as extern "C" fn(&Object, Sel) -> isize);
        decl.add_method(sel!(accessibilityVisibleCharacterRange), visible_range as extern "C" fn(&Object, Sel) -> AxRange);
        decl.add_method(sel!(accessibilityStringForRange:), string_for_range as extern "C" fn(&Object, Sel, AxRange) -> id);
        decl.add_method(sel!(accessibilityAttributedStringForRange:), attributed_for_range as extern "C" fn(&Object, Sel, AxRange) -> id);
        decl.add_method(sel!(accessibilityFrameForRange:), frame_for_range as extern "C" fn(&Object, Sel, AxRange) -> NSRect);
        decl.add_method(sel!(accessibilityLineForIndex:), line_for_index as extern "C" fn(&Object, Sel, isize) -> isize);
        decl.add_method(sel!(accessibilityRangeForLine:), range_for_line as extern "C" fn(&Object, Sel, isize) -> AxRange);
        decl.add_method(sel!(accessibilityRangeForPosition:), range_for_position as extern "C" fn(&Object, Sel, NSPoint) -> AxRange);
        decl.add_method(sel!(accessibilitySelectedTextRange), selected_range as extern "C" fn(&Object, Sel) -> AxRange);
        decl.add_method(sel!(setAccessibilitySelectedTextRange:), set_selected_range as extern "C" fn(&Object, Sel, AxRange));
        decl.add_method(sel!(accessibilitySelectedText), selected_text as extern "C" fn(&Object, Sel) -> id);
    }
    decl.register()
}

/// A new element for a node, with what it answers from.
unsafe fn create(tree: usize, node_id: &str) -> (StrongPtr, Arc<Shared>) {
    let shared = Arc::new(Shared { info: Mutex::new(Info { tree, id: node_id.to_string(), ..Default::default() }) });
    unsafe {
        let element: id = msg_send![element_class(), new];
        (*element).set_ivar::<usize>("cadregaShared", Arc::into_raw(shared.clone()) as usize);
        let _: () = msg_send![element, setAccessibilityElement: YES];
        let _: () = msg_send![element, setAccessibilityIdentifier: ns(node_id)];
        (StrongPtr::new(element), shared)
    }
}

fn info(this: &Object) -> Info {
    let p = unsafe { *this.get_ivar::<usize>("cadregaShared") };
    if p == 0 {
        return Info::default();
    }
    // SAFETY: the ivar holds one count of the Arc until dealloc.
    let shared = unsafe { &*(p as *const Shared) };
    shared.info.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

extern "C" fn dealloc(this: &Object, _: Sel) {
    unsafe {
        let p = *this.get_ivar::<usize>("cadregaShared");
        if p != 0 {
            drop(Arc::from_raw(p as *const Shared));
        }
        let _: () = msg_send![super(this, class!(NSAccessibilityElement)), dealloc];
    }
}

/// An element's rectangle in the window's points, as the snapshot has the content.
fn window_rect(snap: &Snap, i: &Info) -> Option<Rect> {
    let f = i.frame;
    match i.block {
        ROOT => Some(snap.clip),
        EXTRA => Some(Rect { x: snap.origin.0 + f.x, y: snap.origin.1 + f.y, ..f }),
        b => {
            let block = snap.blocks.get(&b)?;
            Some(Rect { x: snap.origin.0 + f.x, y: snap.origin.1 + block.y + f.y, ..f })
        }
    }
}

/// Window points to AppKit's screen coordinates (from the bottom left).
fn to_screen(snap: &Snap, r: Rect) -> NSRect {
    let z = snap.zoom as f64;
    NSRect::new(NSPoint::new(snap.screen.origin.x + r.x as f64 * z, snap.screen.origin.y + snap.screen.size.height - (r.y + r.h) as f64 * z), NSSize::new(r.w as f64 * z, r.h as f64 * z))
}

/// A screen point to the content's coordinates (from the rows' left and the content's top).
fn to_content(snap: &Snap, p: NSPoint) -> (f32, f32) {
    let z = snap.zoom as f64;
    let (x, y) = ((p.x - snap.screen.origin.x) / z, (snap.screen.origin.y + snap.screen.size.height - p.y) / z);
    (x as f32 - snap.origin.0, y as f32 - snap.origin.1)
}

fn empty_rect() -> NSRect {
    NSRect::new(NSPoint::new(0., 0.), NSSize::new(0., 0.))
}

extern "C" fn frame(this: &Object, _: Sel) -> NSRect {
    let i = info(this);
    snaps().get(&i.tree).and_then(|s| window_rect(s, &i).map(|r| to_screen(s, r))).unwrap_or_else(empty_rect)
}

fn send(i: &Info, request: Request) -> bool {
    snaps().get(&i.tree).is_some_and(|s| s.sender.unbounded_send(Asked { from: i.made.clone(), request }).is_ok())
}

extern "C" fn perform_press(this: &Object, _: Sel) -> BOOL {
    let i = info(this);
    if i.press && send(&i, Request::Press(i.id.clone())) { YES } else { NO }
}

const TEXT_SELECTORS: [&str; 11] = [
    "accessibilityNumberOfCharacters",
    "accessibilityVisibleCharacterRange",
    "accessibilityStringForRange:",
    "accessibilityAttributedStringForRange:",
    "accessibilityFrameForRange:",
    "accessibilityLineForIndex:",
    "accessibilityRangeForLine:",
    "accessibilityRangeForPosition:",
    "accessibilitySelectedTextRange",
    "setAccessibilitySelectedTextRange:",
    "accessibilitySelectedText",
];

extern "C" fn allows(this: &Object, _: Sel, selector: Sel) -> BOOL {
    let i = info(this);
    if selector == sel!(accessibilityPerformPress) {
        return if i.press { YES } else { NO };
    }
    if selector == sel!(setAccessibilityFocused:) {
        return if i.focusable { YES } else { NO };
    }
    if selector == sel!(isAccessibilityExpanded) || selector == sel!(setAccessibilityExpanded:) {
        return if i.expandable { YES } else { NO };
    }
    if selector == sel!(accessibilityCustomActions) {
        return if i.actions.is_empty() { NO } else { YES };
    }
    if TEXT_SELECTORS.contains(&selector.name()) {
        return if i.text.is_some() { YES } else { NO };
    }
    unsafe { msg_send![super(this, class!(NSAccessibilityElement)), isAccessibilitySelectorAllowed: selector] }
}

/// Every element but the root can be scrolled to (`AXScrollToVisible`), which VoiceOver asks
/// of what its cursor moves onto; a control is pressed. `NSAccessibilityElement` answers
/// neither legacy method itself (asking its own throws), so the list is made here whole.
extern "C" fn action_names(this: &Object, _: Sel) -> id {
    let i = info(this);
    unsafe {
        let list: id = msg_send![class!(NSMutableArray), array];
        if i.press {
            let _: () = msg_send![list, addObject: ns("AXPress")];
        }
        if i.menu {
            let _: () = msg_send![list, addObject: ns("AXShowMenu")];
        }
        if i.block != ROOT {
            let _: () = msg_send![list, addObject: ns("AXScrollToVisible")];
        }
        list
    }
}

extern "C" fn perform_action(this: &Object, _: Sel, action: id) {
    let i = info(this);
    let name = unsafe { if action == nil { String::new() } else { CStr::from_ptr(NSString::UTF8String(action) as *const c_char).to_string_lossy().into_owned() } };
    match name.as_str() {
        "AXScrollToVisible" if i.block != ROOT => {
            send(&i, Request::Scroll(i.id.clone()));
        }
        "AXPress" if i.press => {
            send(&i, Request::Press(i.id.clone()));
        }
        "AXShowMenu" if i.menu => {
            send(&i, Request::Menu(i.id.clone()));
        }
        _ => {}
    }
}

/// Its custom actions (a card's menu's acts), each named by its words and done by
/// `cadregaPerformCustomAction:` on this element.
extern "C" fn custom_actions(this: &Object, _: Sel) -> id {
    let i = info(this);
    unsafe {
        let list: id = msg_send![class!(NSMutableArray), array];
        for name in &i.actions {
            let action: id = msg_send![class!(NSAccessibilityCustomAction), alloc];
            let action: id = msg_send![action, initWithName: ns(name) target: this as *const Object as id selector: sel!(cadregaPerformCustomAction:)];
            let _: () = msg_send![list, addObject: action];
            let _: () = msg_send![action, release];
        }
        list
    }
}

/// One of its custom actions done: asked of the timeline by its place in the node's list.
extern "C" fn perform_custom_action(this: &Object, _: Sel, action: id) -> BOOL {
    let i = info(this);
    if action == nil {
        return NO;
    }
    let name = unsafe {
        let name: id = msg_send![action, name];
        if name == nil { String::new() } else { CStr::from_ptr(NSString::UTF8String(name) as *const c_char).to_string_lossy().into_owned() }
    };
    match i.actions.iter().position(|a| *a == name) {
        Some(k) if send(&i, Request::Action(i.id.clone(), k)) => YES,
        _ => NO,
    }
}

/// The root finds the deepest element under a point; any other element is itself.
extern "C" fn hit_test(this: &Object, _: Sel, point: NSPoint) -> id {
    let i = info(this);
    let found = if i.block == ROOT {
        snaps().get(&i.tree).and_then(|s| {
            let (x, y) = to_content(s, point);
            let wy = y + s.origin.1;
            if wy < s.clip.y || wy >= s.clip.y + s.clip.h {
                return None;
            }
            let mut best: Option<(&Retained, u16)> = None;
            for b in s.blocks.values().filter(|b| y >= b.y && y < b.y + b.h) {
                for (r, e, depth) in b.elements.iter() {
                    let ly = y - b.y;
                    if x >= r.x && ly >= r.y && x < r.x + r.w && ly < r.y + r.h && best.is_none_or(|(_, d)| *depth >= d) {
                        best = Some((e, *depth));
                    }
                }
            }
            best.map(|(e, d)| (e.0.clone(), d == REMOTE))
        })
    } else {
        None
    };
    unsafe {
        // Retained while the copy of its pointer is still held here, then given autoreleased
        // as AppKit's own answers are: taken out first, the copy was let go before the retain,
        // and the element with it if the snapshot had let its own go meanwhile.
        let element: id = match found {
            // An island's page finds its own element.
            Some((page, true)) => return msg_send![*page, accessibilityHitTest: point],
            Some((e, false)) => msg_send![*e, retain],
            None => msg_send![this as *const Object as id, retain],
        };
        msg_send![element, autorelease]
    }
}

/// The root's children: asked, the timeline is built for `READ_FOR_MS` from now. Built from
/// the first asking on for good, whatever once listed the window (not a screen reader) had the
/// tree made every frame for the rest of the session. A frame is asked for only when it had
/// stopped being built: the window may be at rest.
extern "C" fn children(this: &Object, _: Sel) -> id {
    let i = info(this);
    if i.block == ROOT
        && let Some(s) = snaps().get(&i.tree)
    {
        let now = crate::timeline::native::epoch_ms() as u64;
        if now.saturating_sub(s.wanted.swap(now, Ordering::Relaxed)) >= READ_FOR_MS {
            let _ = s.sender.unbounded_send(Asked { from: None, request: Request::Wanted });
        }
    }
    unsafe { msg_send![super(this, class!(NSAccessibilityElement)), accessibilityChildren] }
}

extern "C" fn focused_element(this: &Object, _: Sel) -> id {
    let i = info(this);
    let focused = snaps().get(&i.tree).and_then(|s| s.focused.as_ref().map(|f| f.0.clone()));
    unsafe {
        // Retained while its pointer is still held here, as in `hit_test`.
        let element: id = match focused {
            Some(f) => msg_send![*f, retain],
            None => msg_send![this as *const Object as id, retain],
        };
        msg_send![element, autorelease]
    }
}

extern "C" fn is_focused(this: &Object, _: Sel) -> BOOL {
    let i = info(this);
    let me = this as *const Object as usize;
    let focused = snaps().get(&i.tree).is_some_and(|s| s.focused.as_ref().is_some_and(|f| *f.0 as usize == me));
    if focused { YES } else { NO }
}

extern "C" fn set_focused(this: &Object, _: Sel, on: BOOL) {
    let i = info(this);
    if on == YES && i.focusable {
        send(&i, Request::Focus(i.id.clone()));
    }
}

// Text, in UTF-16 units as AppKit counts them.

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// A UTF-16 range of `s` as a range of characters (a pair cut in half rounds outwards).
fn chars_of(s: &str, r: AxRange) -> (usize, usize) {
    let (mut u, mut from, mut to) = (0, None, None);
    let end = r.location + r.length;
    for (k, c) in s.chars().enumerate() {
        if from.is_none() && u + c.len_utf16() > r.location {
            from = Some(k);
        }
        if to.is_none() && u >= end {
            to = Some(k);
        }
        u += c.len_utf16();
    }
    let n = s.chars().count();
    (from.unwrap_or(n), to.unwrap_or(n).max(from.unwrap_or(n)))
}

fn substring(s: &str, r: AxRange) -> String {
    let (a, b) = chars_of(s, r);
    s.chars().skip(a).take(b - a).collect()
}

/// The UTF-16 range of characters `a..b` of `s`.
fn units_of(s: &str, a: usize, b: usize) -> AxRange {
    let location: usize = s.chars().take(a).map(char::len_utf16).sum();
    let length: usize = s.chars().skip(a).take(b.saturating_sub(a)).map(char::len_utf16).sum();
    AxRange { location, length }
}

extern "C" fn characters(this: &Object, _: Sel) -> isize {
    info(this).text.map_or(0, |(t, _)| utf16_len(&t) as isize)
}

extern "C" fn visible_range(this: &Object, _: Sel) -> AxRange {
    info(this).text.map_or(AxRange::default(), |(t, _)| AxRange { location: 0, length: utf16_len(&t) })
}

extern "C" fn string_for_range(this: &Object, _: Sel, range: AxRange) -> id {
    match info(this).text {
        Some((t, _)) => ns(&substring(&t, range)),
        None => nil,
    }
}

extern "C" fn attributed_for_range(this: &Object, _: Sel, range: AxRange) -> id {
    match info(this).text {
        Some((t, _)) => unsafe {
            let s: id = msg_send![class!(NSAttributedString), alloc];
            let s: id = msg_send![s, initWithString: ns(&substring(&t, range))];
            msg_send![s, autorelease]
        },
        None => nil,
    }
}

extern "C" fn frame_for_range(this: &Object, _: Sel, range: AxRange) -> NSRect {
    let i = info(this);
    let Some((t, lines)) = &i.text else { return empty_rect() };
    let (a, b) = chars_of(t, range);
    let b = b.max(a + 1);
    let mut rect: Option<Rect> = None;
    for line in &lines.lines {
        let n = line.xs.len().saturating_sub(1);
        let (from, to) = (a.max(line.from), b.min(line.from + n));
        if from >= to && !(range.length == 0 && a >= line.from && a <= line.from + n) {
            continue;
        }
        let (x0, x1) = (line.xs[(from - line.from).min(n)], line.xs[(to.max(from) - line.from).min(n)]);
        let r = Rect { x: x0.min(x1), y: line.rect.y, w: (x1 - x0).abs(), h: line.rect.h };
        rect = Some(match rect {
            None => r,
            Some(p) => {
                let (x, y) = (p.x.min(r.x), p.y.min(r.y));
                Rect { x, y, w: (p.x + p.w).max(r.x + r.w) - x, h: (p.y + p.h).max(r.y + r.h) - y }
            }
        });
    }
    let Some(rect) = rect else { return empty_rect() };
    let probe = Info { frame: rect, ..i.clone() };
    snaps().get(&i.tree).and_then(|s| window_rect(s, &probe).map(|r| to_screen(s, r))).unwrap_or_else(empty_rect)
}

extern "C" fn line_for_index(this: &Object, _: Sel, index: isize) -> isize {
    let i = info(this);
    let Some((t, lines)) = &i.text else { return 0 };
    let (k, _) = chars_of(t, AxRange { location: index.max(0) as usize, length: 0 });
    lines.lines.iter().rposition(|l| l.from <= k).unwrap_or(0) as isize
}

extern "C" fn range_for_line(this: &Object, _: Sel, line: isize) -> AxRange {
    let i = info(this);
    let Some((t, lines)) = &i.text else { return AxRange::default() };
    let Some(l) = lines.lines.get(line.max(0) as usize) else { return AxRange::default() };
    units_of(t, l.from, l.from + l.xs.len().saturating_sub(1))
}

extern "C" fn range_for_position(this: &Object, _: Sel, point: NSPoint) -> AxRange {
    let i = info(this);
    let Some((t, lines)) = &i.text else { return AxRange::default() };
    let Some((x, y)) = snaps().get(&i.tree).map(|s| {
        let (x, y) = to_content(s, point);
        let top = match i.block {
            EXTRA | ROOT => 0.,
            b => s.blocks.get(&b).map_or(0., |b| b.y),
        };
        (x, y - top)
    }) else {
        return AxRange::default();
    };
    let Some(line) = lines.lines.iter().find(|l| y >= l.rect.y && y < l.rect.y + l.rect.h).or(lines.lines.last()) else { return AxRange::default() };
    let n = line.xs.len().saturating_sub(1);
    let k = (0..n).find(|k| x < (line.xs[*k] + line.xs[*k + 1]) / 2.).unwrap_or(n.saturating_sub(1));
    units_of(t, line.from + k, line.from + k + 1)
}

/// The part of the chat's selection in this text, in its characters.
fn selected_chars(i: &Info) -> Option<(usize, usize)> {
    let (t, lines) = i.text.as_ref()?;
    let snaps = snaps();
    let s = snaps.get(&i.tree)?;
    let ((ab, at, aa), (bb, bt, ba)) = s.selection?;
    let index = s.blocks.get(&i.block)?.index;
    let here = (index, lines.text_box);
    if here < (ab, at) || here > (bb, bt) {
        return None;
    }
    let start = lines.start;
    let end = start + t.len();
    let from = if here == (ab, at) { aa.clamp(start, end) } else { start };
    let to = if here == (bb, bt) { ba.clamp(start, end) } else { end };
    let chars = |byte: usize| t[..(byte - start).min(t.len())].chars().count();
    (from < to).then(|| (chars(from), chars(to)))
}

extern "C" fn selected_range(this: &Object, _: Sel) -> AxRange {
    let i = info(this);
    match (&i.text, selected_chars(&i)) {
        (Some((t, _)), Some((a, b))) => units_of(t, a, b),
        _ => AxRange::default(),
    }
}

extern "C" fn set_selected_range(this: &Object, _: Sel, range: AxRange) {
    let i = info(this);
    if i.text.is_some() {
        send(&i, Request::Select(i.id.clone(), range));
    }
}

extern "C" fn selected_text(this: &Object, _: Sel) -> id {
    let i = info(this);
    match (&i.text, selected_chars(&i)) {
        (Some((t, _)), Some((a, b))) => ns(&t.chars().skip(a).take(b - a).collect::<String>()),
        _ => nil,
    }
}

/// A UTF-16 range of a text as bytes of its text box (for the chat's selection).
pub fn bytes_of(text: &str, start: usize, r: AxRange) -> (usize, usize) {
    let (a, b) = chars_of(text, r);
    let byte = |k: usize| text.char_indices().nth(k).map_or(text.len(), |(i, _)| i);
    (start + byte(a), start + byte(b))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Astra's third reading (review-tests/guscio-third-native.py `ax`): a press queued on A's
    /// tree, B brought in front with an element of the same id, must not be done on B.
    #[test]
    fn a_request_holds_only_for_the_chat_and_generation_its_element_was_made_in() {
        let pressable = || {
            let mut n = super::super::Node::new("user:m7/chat", super::super::Kind::Button, "Apri la chat allegata", Rect { x: 0., y: 0., w: 80., h: 20. });
            n.press = Some(super::super::Press::Jump);
            n
        };
        let mut tree = Tree::new();
        let mut asked = tree.receiver.take().unwrap();
        let press = |tree: &Tree, asked: &mut UnboundedReceiver<Asked>| {
            let element = tree.element("user:m7/chat").unwrap();
            assert!(send(&info(unsafe { &**element }), Request::Press("user:m7/chat".into())));
            asked.try_next().unwrap().unwrap()
        };
        // As access/mod.rs `asked` resolves a request: its element's chat and generation.
        let admits = |tree: &Tree, asked: &Asked, front: &str, shown: &str| {
            let (Some(id), Some((chat, generation))) = (asked.request.id(), asked.from.as_ref()) else { return false };
            tree.resolve((chat, *generation), front, shown, id).is_some()
        };
        tree.begin("A");
        tree.set_block("user:m7", 1, 600, &[pressable()], &|_| None);
        let on_a = press(&tree, &mut asked);
        assert!(admits(&tree, &on_a, "A", "A"), "a press on A's tree, A in front");
        assert!(!admits(&tree, &on_a, "A", "B"), "A in front, the feed still on B: the tree is not what shows");
        let old = tree.element("user:m7/chat").unwrap();
        // B in front, the same block and element ids: A's queued press and A's element are A's.
        tree.begin("B");
        tree.set_block("user:m7", 1, 600, &[pressable()], &|_| None);
        assert!(!admits(&tree, &on_a, "B", "B"), "A's queued press done on B");
        assert!(send(&info(unsafe { &**old }), Request::Press("user:m7/chat".into())));
        let stale = asked.try_next().unwrap().unwrap();
        assert!(!admits(&tree, &stale, "B", "B"), "A's element pressed after B's tree was made");
        assert!(admits(&tree, &press(&tree, &mut asked), "B", "B"));
        // A in front again before its frame came: B's tree still installed.
        assert!(!admits(&tree, &on_a, "A", "B"));
        assert!(!admits(&tree, &on_a, "A", "A"), "the tree is B's");
        // Back on A: a press from A's earlier tree is of a generation gone.
        tree.begin("A");
        assert!(!admits(&tree, &on_a, "A", "A"), "a press from an older tree of A");
        // A scroll, a focus and a selection answer to the same rule; only `Wanted` has no element.
        let other = |request| Asked { from: on_a.from.clone(), request };
        for request in [Request::Scroll("user:m7/chat".into()), Request::Focus("user:m7/chat".into()), Request::Select("user:m7/chat".into(), AxRange::default())] {
            assert!(!admits(&tree, &other(request), "A", "A"));
        }
        assert_eq!(Request::Wanted.id(), None);
        assert!(!admits(&tree, &Asked { from: None, request: Request::Press("user:m7/chat".into()) }, "A", "A"), "a press from no element");
    }

    /// A card's head (access/mod.rs gives it its menu's acts): VoiceOver finds them among the
    /// element's custom actions and «show menu» among its actions; each, done, asks the timeline
    /// for that act by its place, the menu for «show menu».
    #[test]
    fn a_node_s_custom_actions_and_menu_reach_the_timeline() {
        let mut n = super::super::Node::new("card-head:m1", super::super::Kind::Button, "Apri la chat PR-A", Rect { x: 0., y: 0., w: 80., h: 20. });
        n.press = Some(super::super::Press::Hit(0));
        n.actions = vec![("Vai alla chat".into(), super::super::Press::Hit(3)), ("Estendi".into(), super::super::Press::Hit(1)), ("Copia il messaggio".into(), super::super::Press::Hit(4))];
        n.menu = Some(super::super::Press::Hit(2));
        let mut tree = Tree::new();
        let mut asked = tree.receiver.take().unwrap();
        tree.begin("A");
        tree.set_block("log:band", 1, 600, &[n], &|_| None);
        let element = tree.element("card-head:m1").unwrap();
        let string = |s: id| unsafe { CStr::from_ptr(NSString::UTF8String(s) as *const c_char).to_string_lossy().into_owned() };
        unsafe {
            let names: id = msg_send![*element, accessibilityActionNames];
            let count: usize = msg_send![names, count];
            let names: Vec<String> = (0..count).map(|k| string(msg_send![names, objectAtIndex: k])).collect();
            assert_eq!(names, ["AXPress", "AXShowMenu", "AXScrollToVisible"]);
            let actions: id = msg_send![*element, accessibilityCustomActions];
            let count: usize = msg_send![actions, count];
            let words: Vec<String> = (0..count)
                .map(|k| {
                    let action: id = msg_send![actions, objectAtIndex: k];
                    string(msg_send![action, name])
                })
                .collect();
            assert_eq!(words, ["Vai alla chat", "Estendi", "Copia il messaggio"]);
            let copy: id = msg_send![actions, objectAtIndex: 2usize];
            let done: BOOL = msg_send![*element, cadregaPerformCustomAction: copy];
            assert_eq!(done, YES);
            let _: () = msg_send![*element, accessibilityPerformAction: ns("AXShowMenu")];
        }
        assert_eq!(asked.try_recv().unwrap().request, Request::Action("card-head:m1".into(), 2));
        assert_eq!(asked.try_recv().unwrap().request, Request::Menu("card-head:m1".into()));
        let target = tree.resolve(("A", tree.generation), "A", "A", "card-head:m1").unwrap();
        assert_eq!((target.actions.get(2), target.menu.as_ref()), (Some(&super::super::Press::Hit(4)), Some(&super::super::Press::Hit(2))));
    }

    #[test]
    fn ranges_count_utf16_as_appkit_does() {
        let s = "a😀b";
        assert_eq!(utf16_len(s), 4);
        assert_eq!(substring(s, AxRange { location: 1, length: 2 }), "😀");
        assert_eq!(chars_of(s, AxRange { location: 3, length: 1 }), (2, 3));
        assert_eq!(units_of(s, 1, 3), AxRange { location: 1, length: 3 });
        assert_eq!(bytes_of(s, 10, AxRange { location: 1, length: 2 }), (11, 15));
    }
}
