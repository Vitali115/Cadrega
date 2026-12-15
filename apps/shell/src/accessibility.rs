//! What a screen reader reads of the window (docs/shell.md, "Accessibility").
//!
//! GPUI 0.2.2 tells AppKit nothing: to accessibility its view is a plain NSView, and the
//! window reads as empty. The shell answers for that view. GPUI's view class defines none of
//! the accessibility methods, so three are added to it here: `accessibilityChildren`,
//! `accessibilityHitTest:` and `accessibilityFocusedUIElement`. Not a sibling view that only
//! answers accessibility: the focused element is asked of the window's first responder, and
//! GPUI's view is that. Should a later GPUI define them, adding fails, is said, and GPUI's
//! answers stand. The view stays an ignored element, so what it lists reads as the window's
//! own children, after the titlebar's buttons. AppKit asks them on whichever thread serves
//! the request (on macOS 27 not always the main one), so they answer from a snapshot the
//! main thread publishes after each frame, with frames already on screen, and touch no view.
//!
//! What it lists, in the order the person reads the window (titlebar, sidebar, workspace):
//! - the native chrome's elements (`Node`): a role, a label, a frame and, for a control, what
//!   pressing it does. The chrome registers them every frame, from `begin` until the tree is
//!   published, after every view has rendered (`publisher`). Each is the same AppKit object
//!   from frame to frame, by its key, so a reader keeps its place across redraws. Its frame is
//!   given, or read from layout under its key (`bounds`, or a map the chrome keeps of where it
//!   drew things, `frames_from`); what was not drawn this frame is not read.
//! - each surface's page (`surface`), as the remote element made from the token the helper
//!   sent (`surface.accessibility`): AppKit sends a reader walking into it to the helper,
//!   where Chromium answers with the page's tree. The helper hangs each page from this
//!   window (`window_token`, `shell.accessibility`), so walking up from a page leads here.
//!   Its frames are the helper's: right once a surface is at rest, where its window sits.
//!
//! The chrome's users: sidebar/reading.rs (the sidebar), shell/reading.rs (the titlebar's
//! tools, the rail, the chat's header, the tab strip, the pages, the Panoramica).
//!
//! ```ignore
//! // In render, between `begin` (done by the shell) and the publisher:
//! let ax = &self.accessibility;
//! ax.frames_from(&self.placed);
//! ax.node(Node::new("sidebar", Role::Group, "Sidebar").region(Region::Sidebar).frame(rect));
//! ax.node(Node::new(format!("chat:{id}"), Role::Button, title).region(Region::Sidebar).parent("sidebar")
//!     .selected(front).value("Working").on_press(move |shell, _, cx| shell.sidebar_event(Event::Select(id.clone()), cx)));
//! // `chat:{id}` is where the row's element recorded its bounds (`placed`); for an element
//! // that records nothing, a child of it that does: div().relative().child(ax.bounds(key))
//! ```
use crate::motion::Rect;
use crate::surfaces::Surfaces;
use base64::Engine;
use cocoa::base::{BOOL, NO, YES, id, nil};
use cocoa::foundation::{NSArray, NSAutoreleasePool, NSPoint, NSRect, NSSize, NSString};
use futures::channel::mpsc::{UnboundedReceiver, UnboundedSender, unbounded};
use gpui::{App, Context, Entity, IntoElement, Styled, Window, canvas};
use objc::declare::ClassDecl;
use objc::rc::StrongPtr;
use objc::runtime::{Class, Imp, Object, Sel, class_addMethod, class_getInstanceMethod};
use objc::{class, msg_send, sel, sel_impl};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::ffi::{CStr, c_char, c_void};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// When AppKit last asked the window's view for its tree (ms since the epoch, 0 never).
static ASKED: AtomicU64 = AtomicU64::new(0);
/// The tree built whatever asks it (a check that reads the window, `--a11y`).
static FORCED: AtomicBool = AtomicBool::new(false);
/// How long after a reader's last question the chrome keeps building its tree.
const READ_FOR_MS: u64 = 30_000;

fn epoch_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn wake_sender() -> &'static Mutex<Option<UnboundedSender<()>>> {
    static SENDER: OnceLock<Mutex<Option<UnboundedSender<()>>>> = OnceLock::new();
    SENDER.get_or_init(Default::default)
}

/// A frame asked of the window when a reader starts asking for a tree the chrome had stopped
/// building (the window may be at rest, drawing nothing): the shell renders on each.
pub fn wakes() -> UnboundedReceiver<()> {
    let (sender, receiver) = unbounded();
    *wake_sender().lock().unwrap_or_else(|e| e.into_inner()) = Some(sender);
    receiver
}

/// The tree built every frame, whoever asks (the checks that read the window).
pub fn force() {
    FORCED.store(true, Ordering::Relaxed);
}

/// AppKit asked the view for its tree, on whatever thread: built from the next frame on.
fn asked() {
    let now = epoch_ms();
    let before = ASKED.swap(now, Ordering::Relaxed);
    if now.saturating_sub(before) > READ_FOR_MS
        && let Some(sender) = wake_sender().lock().unwrap_or_else(|e| e.into_inner()).as_ref()
    {
        let _ = sender.unbounded_send(());
    }
}

/// What an element is, as AppKit names it for a reader.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    /// Elements that belong together: the sidebar, one of its sections.
    Group,
    /// Rows read with their count: the chats of a section.
    List,
    /// Something pressed: a row that opens its chat, a button of the chrome.
    Button,
    /// Tabs and what they show: the panel's strip.
    TabGroup,
    /// One tab of a `TabGroup`, selected or not, pressed to select it.
    Tab,
    TextArea,
    /// Text that is only read.
    Text,
}

impl Role {
    fn names(self) -> (&'static str, Option<&'static str>) {
        match self {
            Role::Group => ("AXGroup", None),
            Role::List => ("AXList", None),
            Role::Button => ("AXButton", None),
            Role::TabGroup => ("AXTabGroup", None),
            // As NSTabView's tabs read: radio buttons, one of them on.
            Role::Tab => ("AXRadioButton", Some("AXTabButton")),
            Role::TextArea => ("AXTextArea", None),
            Role::Text => ("AXStaticText", None),
        }
    }
}

/// Where an element is read. The window is read titlebar first, then the sidebar (with the
/// Bots' rail), then the workspace; within a region, in the order the elements were
/// registered.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum Region {
    Titlebar,
    Sidebar,
    #[default]
    Workspace,
}

/// What pressing a control does, run on the window's next turn.
pub type Press<T> = Rc<dyn Fn(&mut T, &mut Window, &mut Context<T>)>;

/// Where the chrome drew its things, by key, as it records them in a frame's prepaint.
pub type Bounded = Rc<RefCell<HashMap<String, gpui::Bounds<gpui::Pixels>>>>;

/// An element of the native chrome.
pub struct Node<T> {
    key: String,
    role: Role,
    label: String,
    value: Option<String>,
    selected: bool,
    frame: Option<Rect>,
    parent: Option<String>,
    region: Region,
    press: Option<Press<T>>,
}

impl<T> Node<T> {
    /// What it says, for the tests of what registers it: its key, its label, its value, its
    /// parent, whether it is selected and whether it can be pressed.
    #[cfg(test)]
    pub(crate) fn said(&self) -> (&str, &str, Option<&str>, Option<&str>, bool, bool) {
        (&self.key, &self.label, self.value.as_deref(), self.parent.as_deref(), self.selected, self.press.is_some())
    }

    /// What pressing it runs, for the tests that press it as a reader does.
    #[cfg(test)]
    pub(crate) fn pressed(&self) -> Option<Press<T>> {
        self.press.clone()
    }

    /// `key` names it from frame to frame, and is its AXIdentifier.
    pub fn new(key: impl Into<String>, role: Role, label: impl Into<String>) -> Self {
        Self { key: key.into(), role, label: label.into(), value: None, selected: false, frame: None, parent: None, region: Region::default(), press: None }
    }

    /// Where it is, in points from the window's top left, when the chrome knows it before
    /// layout. Else it is read from layout: `Accessibility::bounds`, or a map of the chrome's
    /// own (`frames_from`), under the node's key; a group with neither spans its children.
    pub fn frame(mut self, frame: Rect) -> Self {
        self.frame = Some(frame);
        self
    }

    /// Inside the element registered earlier this frame under `key`.
    pub fn parent(mut self, key: impl Into<String>) -> Self {
        self.parent = Some(key.into());
        self
    }

    pub fn region(mut self, region: Region) -> Self {
        self.region = region;
        self
    }

    /// What it says beside its label: a chat's state, a count.
    pub fn value(mut self, value: impl Into<String>) -> Self {
        self.value = Some(value.into());
        self
    }

    /// The tab in front, the chat in front.
    pub fn selected(mut self, selected: bool) -> Self {
        self.selected = selected;
        self
    }

    pub fn on_press(mut self, press: impl Fn(&mut T, &mut Window, &mut Context<T>) + 'static) -> Self {
        self.press = Some(Rc::new(press));
        self
    }
}

enum Item<T> {
    Node(Node<T>),
    Surface(String),
    /// Where a native subtree goes, filled later in the frame (`slot`, `fill`).
    Slot(String),
}

/// An element kept from frame to frame, with what it was last told (AppKit is told again only
/// what changed).
struct Kept {
    element: StrongPtr,
    role: Role,
    /// Told everything once.
    told: bool,
    label: String,
    value: Option<String>,
    selected: bool,
    children: Vec<usize>,
}

struct Shared<T> {
    /// VoiceOver or Switch Control on, as last asked, and when.
    assistive: Option<(Instant, bool)>,
    /// What was registered this frame, in order.
    items: Vec<(Region, Item<T>)>,
    elements: HashMap<String, Kept>,
    /// Frames read from layout (`bounds`), in points from the window's top left, by key; they
    /// stay until their key goes.
    frames: HashMap<String, Rect>,
    /// The chrome's own maps of where it drew things, for this frame (`frames_from`).
    sources: Vec<Bounded>,
    presses: HashMap<String, Press<T>>,
    pressed: UnboundedSender<String>,
    receiver: Option<UnboundedReceiver<String>>,
    /// A window-wide layer that has the window this frame: only its page is read.
    modal: Option<String>,
    /// Native subtrees for this frame's slots: their root, where they are, and the element
    /// with the keyboard in them (the native timeline, timeline/access/).
    slots: HashMap<String, (StrongPtr, Rect, Option<StrongPtr>)>,
    /// The window's children last published, to say when they change.
    top: Vec<usize>,
    /// The surfaces read, in order, as last published.
    read: Vec<String>,
    /// Where each surface read was, in screen points from the top left of the main display,
    /// as an assistive technology counts them (for checks).
    read_at: Vec<(String, Rect)>,
}

/// The tree the chrome registers each frame, and what the window's view answers with.
pub struct Accessibility<T: 'static> {
    shared: Rc<RefCell<Shared<T>>>,
}

impl<T: 'static> Accessibility<T> {
    pub fn new() -> Self {
        let (pressed, receiver) = unbounded();
        let shared = Shared {
            assistive: None,
            items: Vec::new(),
            elements: HashMap::new(),
            frames: HashMap::new(),
            sources: Vec::new(),
            presses: HashMap::new(),
            pressed,
            receiver: Some(receiver),
            modal: None,
            slots: HashMap::new(),
            top: Vec::new(),
            read: Vec::new(),
            read_at: Vec::new(),
        };
        Self { shared: Rc::new(RefCell::new(shared)) }
    }

    /// The keys of the controls pressed by a reader, once: the window runs `press` for each.
    pub fn presses(&self) -> Option<UnboundedReceiver<String>> {
        self.shared.borrow_mut().receiver.take()
    }

    /// Whether the chrome builds its tree this frame. Registering every row and control with
    /// its label, then making and placing an AppKit element for each, cost every frame with
    /// nobody reading. Built while a reader asked the window within `READ_FOR_MS`, while
    /// VoiceOver or Switch Control is on (asked every two seconds), or forced (a check, or
    /// `CADREGA_SHELL_ACCESSIBILITY=1`; `0` never, as for the timeline's).
    pub fn wanted(&self) -> bool {
        if FORCED.load(Ordering::Relaxed) {
            return true;
        }
        match crate::switches::accessibility() {
            Some("1") => return true,
            Some("0") => return false,
            _ => {}
        }
        if epoch_ms().saturating_sub(ASKED.load(Ordering::Relaxed)) < READ_FOR_MS {
            return true;
        }
        let mut shared = self.shared.borrow_mut();
        let now = Instant::now();
        if shared.assistive.is_none_or(|(at, _)| now.duration_since(at) > Duration::from_secs(2)) {
            shared.assistive = Some((now, crate::timeline::access::ax::assistive()));
        }
        shared.assistive.is_some_and(|(_, on)| on)
    }

    /// What pressing `key` does, as registered this frame.
    pub fn press(&self, key: &str) -> Option<Press<T>> {
        self.shared.borrow().presses.get(key).cloned()
    }

    /// A new frame's tree: what is registered from now until it is published is what a reader
    /// reads. The window's render calls it first.
    pub fn begin(&self) {
        let mut shared = self.shared.borrow_mut();
        shared.items.clear();
        shared.sources.clear();
        shared.modal = None;
        shared.slots.clear();
    }

    /// Where the chrome drew things this frame, by key, as it records them for itself (the
    /// sidebar's `placed`): a node registered under one of those keys is found there.
    pub fn frames_from(&self, map: &Bounded) {
        self.shared.borrow_mut().sources.push(map.clone());
    }

    /// An element of the native chrome.
    pub fn node(&self, node: Node<T>) {
        self.shared.borrow_mut().items.push((node.region, Item::Node(node)));
    }

    /// A surface's page, here in the workspace's order; read only if this frame placed it
    /// and the helper has said its element.
    pub fn surface(&self, id: &str) {
        self.shared.borrow_mut().items.push((Region::Workspace, Item::Surface(id.to_string())));
    }

    /// Where a native subtree is read, in this order (the native timeline, before the composer
    /// under it); read only if `fill`ed this frame.
    pub fn slot(&self, name: &str) {
        self.shared.borrow_mut().items.push((Region::Workspace, Item::Slot(name.to_string())));
    }

    /// A slot's subtree this frame: its root (which finds its own elements under a point and
    /// answers its own focus), its rectangle in window points, and its element with the
    /// keyboard when the window's keyboard is in it.
    pub fn fill(&self, name: &str, root: StrongPtr, frame: Rect, focused: Option<StrongPtr>) {
        self.shared.borrow_mut().slots.insert(name.to_string(), (root, frame, focused));
    }

    /// A window-wide layer (Settings, a dialog) has the window: its page alone is read, as a
    /// dialog confines a reader. The chrome's elements are kept meanwhile, unread.
    pub fn modal(&self, id: &str) {
        let mut shared = self.shared.borrow_mut();
        shared.items.push((Region::Workspace, Item::Surface(id.to_string())));
        shared.modal = Some(id.to_string());
    }

    /// The surfaces read, in order, as last published.
    pub fn read(&self) -> Vec<String> {
        self.shared.borrow().read.clone()
    }

    /// Where each surface read was on screen, from the top left of the main display, as an
    /// assistive technology counts points: for checks that ask what a point finds.
    pub fn read_at(&self) -> Vec<(String, Rect)> {
        self.shared.borrow().read_at.clone()
    }

    /// An element to put inside the one that draws `key` (made `relative`): once laid out,
    /// its bounds are `key`'s frame. For what flex places, as a tab of the strip.
    pub fn bounds(&self, key: impl Into<String>) -> impl IntoElement {
        let (shared, key) = (self.shared.clone(), key.into());
        canvas(
            move |bounds, _, _| {
                let frame = Rect { x: f32::from(bounds.origin.x), y: f32::from(bounds.origin.y), w: f32::from(bounds.size.width), h: f32::from(bounds.size.height) };
                shared.borrow_mut().frames.insert(key, frame);
            },
            |_, _, _, _| {},
        )
        .absolute()
        .top_0()
        .left_0()
        .size_full()
    }

    /// Publishes the frame's tree on the window's view: its elements made or updated, those
    /// gone dropped, and a reader told what changed. On the main thread, after layout.
    pub fn commit(&self, view: id, surfaces: &Surfaces) {
        if view.is_null() || !self.wanted() {
            return;
        }
        install();
        // Where the view is on screen (AppKit's coordinates, from the bottom left): every frame
        // of the snapshot is computed from it here, and a move of the window renders a frame.
        let screen = unsafe {
            let window: id = msg_send![view, window];
            if window == nil {
                return;
            }
            let bounds: NSRect = msg_send![view, bounds];
            let in_window: NSRect = msg_send![view, convertRect: bounds toView: nil];
            let screen: NSRect = msg_send![window, convertRectToScreen: in_window];
            screen
        };
        // The chrome is laid out in logical pixels, the window's points at its zoom.
        let z = surfaces.zoom() as f64;
        let on_screen = |r: Rect| {
            NSRect::new(
                NSPoint::new(screen.origin.x + r.x as f64 * z, screen.origin.y + screen.size.height - (r.y + r.h) as f64 * z),
                NSSize::new(r.w as f64 * z, r.h as f64 * z),
            )
        };
        let mut posts: Vec<(StrongPtr, &'static str)> = Vec::new();
        let snapshot = {
            let mut shared = self.shared.borrow_mut();
            let shared = &mut *shared;
            let mut items = std::mem::take(&mut shared.items);
            // By region, then as registered.
            items.sort_by_key(|(region, _)| *region);
            let window = unsafe { StrongPtr::retain(NSAccessibilityUnignoredAncestor(view)) };
            let mut seen = HashSet::new();
            let mut nodes = Vec::new();
            let mut order = Vec::new();
            let mut read = Vec::new();
            let mut slot_focus: Option<StrongPtr> = None;
            shared.presses.clear();
            for (_, item) in items {
                match item {
                    Item::Slot(name) => {
                        if let Some((root, rect, focused)) = shared.slots.get(&name) {
                            unsafe { msg_send![**root, setAccessibilityParent: *window] }
                            order.push(Child::Subtree(root.clone(), *rect));
                            slot_focus = slot_focus.or_else(|| focused.clone());
                        }
                    }
                    Item::Surface(surface) => {
                        if read.contains(&surface) {
                            continue;
                        }
                        let (Some(element), Some(place)) = (surfaces.accessible(&surface), surfaces.placed(&surface)) else { continue };
                        let rect = Rect { x: place.at.0, y: place.at.1, w: place.size.0 * place.scale, h: place.size.1 * place.scale };
                        order.push(Child::Surface(element.clone(), rect));
                        read.push(surface);
                    }
                    Item::Node(node) => {
                        // Registered twice in a frame: the first stands.
                        if !seen.insert(node.key.clone()) {
                            continue;
                        }
                        let kept = shared.elements.entry(node.key.clone()).or_insert_with(|| unsafe { create(view, &node.key, node.role) });
                        if unsafe { update(kept, &node) } {
                            posts.push((kept.element.clone(), "AXValueChanged"));
                        }
                        if let Some(press) = node.press.clone() {
                            shared.presses.insert(node.key.clone(), press);
                        }
                        order.push(Child::Node(node.key.clone()));
                        nodes.push(node);
                    }
                }
            }
            // Each node's frame: given, read from layout, or its children's together.
            let mut found: HashMap<String, Rect> = HashMap::new();
            for node in &nodes {
                let frame = node.frame.or_else(|| shared.frames.get(&node.key).copied()).or_else(|| {
                    shared.sources.iter().find_map(|map| map.borrow().get(&node.key).map(|b| Rect { x: f32::from(b.origin.x), y: f32::from(b.origin.y), w: f32::from(b.size.width), h: f32::from(b.size.height) }))
                });
                if let Some(frame) = frame {
                    found.insert(node.key.clone(), frame);
                }
            }
            for node in nodes.iter().rev() {
                if found.contains_key(&node.key) {
                    continue;
                }
                let span = nodes.iter().filter(|n| n.parent.as_deref() == Some(node.key.as_str())).filter_map(|n| found.get(&n.key)).fold(None, |acc: Option<Rect>, r| {
                    Some(acc.map_or(*r, |a| {
                        let (x, y) = (a.x.min(r.x), a.y.min(r.y));
                        Rect { x, y, w: (a.x + a.w).max(r.x + r.w) - x, h: (a.y + a.h).max(r.y + r.h) - y }
                    }))
                });
                if let Some(span) = span {
                    found.insert(node.key.clone(), span);
                }
            }
            // What was not drawn this frame (a Bot past the rail's room) is not read.
            nodes.retain(|n| found.contains_key(&n.key));
            order.retain(|child| match child {
                Child::Node(key) => found.contains_key(key),
                Child::Surface(..) | Child::Subtree(..) => true,
            });
            let drawn: HashSet<String> = found.keys().cloned().collect();
            // Who is inside whom: a parent registered this frame, wherever in it.
            let mut children: HashMap<String, Vec<id>> = HashMap::new();
            let mut nested = HashSet::new();
            for node in &nodes {
                let parent = node.parent.as_deref().filter(|p| drawn.contains(*p) && *p != node.key);
                let element = *shared.elements[&node.key].element;
                let parent_element = parent.map_or(*window, |p| *shared.elements[p].element);
                unsafe { msg_send![element, setAccessibilityParent: parent_element] }
                if let Some(parent) = parent {
                    children.entry(parent.to_string()).or_default().push(element);
                    nested.insert(node.key.clone());
                }
            }
            for node in &nodes {
                let list = children.remove(&node.key).unwrap_or_default();
                let kept = shared.elements.get_mut(&node.key).unwrap();
                let ids: Vec<usize> = list.iter().map(|e| *e as usize).collect();
                if kept.children != ids {
                    kept.children = ids;
                    unsafe {
                        let array = NSArray::arrayWithObjects(nil, &list);
                        let _: () = msg_send![*kept.element, setAccessibilityChildren: array];
                        if kept.role == Role::TabGroup {
                            let _: () = msg_send![*kept.element, setAccessibilityTabs: array];
                        }
                    }
                }
            }
            // Those not registered this frame are gone.
            let gone: Vec<String> = shared.elements.keys().filter(|k| !seen.contains(*k)).cloned().collect();
            for key in gone {
                shared.frames.remove(&key);
                if let Some(kept) = shared.elements.remove(&key) {
                    posts.push((kept.element, "AXUIElementDestroyed"));
                }
            }
            if let Some(modal) = shared.modal.take() {
                let surface = surfaces.accessible(&modal).map(|e| **e);
                order.retain(|child| matches!(child, Child::Surface(element, _) if Some(**element) == surface));
                nodes.clear();
                read.retain(|r| *r == modal);
            }
            let list: Vec<StrongPtr> = order
                .iter()
                .filter_map(|child| match child {
                    Child::Surface(element, _) | Child::Subtree(element, _) => Some(element.clone()),
                    Child::Node(key) => (!nested.contains(key)).then(|| shared.elements[key].element.clone()),
                })
                .collect();
            let mut frames = HashMap::new();
            let mut pressable = HashSet::new();
            let mut hits = Vec::new();
            // A point finds the chrome's controls before what holds them (registered later,
            // drawn over), then the pages.
            for node in nodes.iter().rev() {
                let element = &shared.elements[&node.key].element;
                let frame = found.get(&node.key).copied().unwrap_or_default();
                frames.insert(**element as usize, on_screen(frame));
                if node.press.is_some() {
                    pressable.insert(**element as usize);
                }
                hits.push(Hit { rect: frame, element: Retained(element.clone()), remote: false });
            }
            for child in order.iter().rev() {
                if let Child::Surface(element, rect) | Child::Subtree(element, rect) = child {
                    hits.push(Hit { rect: *rect, element: Retained(element.clone()), remote: true });
                }
            }
            let ids: Vec<usize> = list.iter().map(|e| **e as usize).collect();
            if ids != shared.top {
                shared.top = ids;
                posts.push((window.clone(), "AXLayoutChanged"));
            }
            // The page with the keyboard, or else the native subtree that has it.
            let focused = surfaces.focused.as_ref().filter(|f| read.contains(f)).and_then(|f| surfaces.accessible(f).cloned()).or(slot_focus).map(Retained);
            let top: f64 = unsafe {
                let screens: id = msg_send![class!(NSScreen), screens];
                let main: id = msg_send![screens, firstObject];
                let frame: NSRect = if main == nil { NSRect::new(NSPoint::new(0., 0.), NSSize::new(0., 0.)) } else { msg_send![main, frame] };
                frame.size.height
            };
            shared.read_at = order
                .iter()
                .filter_map(|child| match child {
                    Child::Surface(element, rect) => Some((element, rect)),
                    Child::Node(_) | Child::Subtree(..) => None,
                })
                .zip(read.iter())
                .map(|((_, r), id)| {
                    let at = on_screen(*r);
                    (id.clone(), Rect { x: at.origin.x as f32, y: (top - at.origin.y - at.size.height) as f32, w: at.size.width as f32, h: at.size.height as f32 })
                })
                .collect();
            shared.read = read;
            Published { children: list.into_iter().map(Retained).collect(), hits, frames, pressable, focused, pressed: shared.pressed.clone(), screen, zoom: z as f32 }
        };
        published().insert(view as usize, snapshot);
        for (element, notification) in posts {
            unsafe { NSAccessibilityPostNotification(*element, NSString::alloc(nil).init_str(notification).autorelease()) };
        }
    }
}

/// The element that publishes the frame's tree once everything in it has rendered, child
/// views included: the window's root element's last child. `commit` is the window's.
pub fn publisher<T: 'static>(entity: Entity<T>, commit: impl Fn(&mut T, id) + 'static) -> impl IntoElement {
    canvas(
        move |_, window: &mut Window, cx: &mut App| {
            use raw_window_handle::{HasWindowHandle, RawWindowHandle};
            if let Ok(RawWindowHandle::AppKit(handle)) = HasWindowHandle::window_handle(window).map(|h| h.as_raw()) {
                let view = handle.ns_view.as_ptr() as id;
                entity.update(cx, |this, _| commit(this, view));
            }
        },
        |_, _, _, _| {},
    )
    .absolute()
    .size_0()
}

enum Child {
    Node(String),
    Surface(StrongPtr, Rect),
    /// A native subtree's root (a slot filled): listed, and asked what a point finds.
    Subtree(StrongPtr, Rect),
}

/// An object of the snapshot. Retaining and releasing are safe on any thread.
struct Retained(StrongPtr);
unsafe impl Send for Retained {}

/// What a point finds: a rectangle in points from the window's top left.
struct Hit {
    rect: Rect,
    element: Retained,
    /// A surface's page, which finds its own elements.
    remote: bool,
}

/// What a window's view answers, as last published.
struct Published {
    children: Vec<Retained>,
    /// The first that contains a point is what it finds.
    hits: Vec<Hit>,
    /// The chrome's elements on screen, by element (AppKit's coordinates).
    frames: HashMap<usize, NSRect>,
    /// The chrome's elements that do something when pressed.
    pressable: HashSet<usize>,
    /// The page of the surface that has the keyboard.
    focused: Option<Retained>,
    pressed: UnboundedSender<String>,
    /// The view on screen, and the window's zoom.
    screen: NSRect,
    zoom: f32,
}

/// The snapshots, by window's view.
fn published() -> std::sync::MutexGuard<'static, HashMap<usize, Published>> {
    static PUBLISHED: std::sync::OnceLock<std::sync::Mutex<HashMap<usize, Published>>> = std::sync::OnceLock::new();
    PUBLISHED.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

thread_local! {
    static REGISTERED: RefCell<HashSet<i32>> = RefCell::new(HashSet::new());
}

/// The window as a remote token, for the helper: its pages answer it as their parent,
/// window and top level (`shell.accessibility`).
pub fn window_token(view: id) -> Option<String> {
    let remote = Class::get("NSAccessibilityRemoteUIElement")?;
    unsafe {
        if view.is_null() {
            return None;
        }
        let window: id = msg_send![view, window];
        if window == nil {
            return None;
        }
        let data: id = msg_send![remote, remoteTokenForLocalUIElement: window];
        bytes(data).map(|b| base64::engine::general_purpose::STANDARD.encode(b))
    }
}

/// The element a surface's page is, from the token its owner sent: AppKit hands a reader
/// walking into it to that process, once its pid is registered here.
pub fn remote(token: &str, pid: i32) -> Option<StrongPtr> {
    let Some(remote) = Class::get("NSAccessibilityRemoteUIElement") else {
        eprintln!("accessibility: AppKit has no NSAccessibilityRemoteUIElement; surfaces are not read");
        return None;
    };
    let token = base64::engine::general_purpose::STANDARD.decode(token).ok().filter(|t| !t.is_empty())?;
    unsafe {
        if REGISTERED.with(|r| r.borrow_mut().insert(pid)) {
            let _: () = msg_send![remote, registerRemoteUIProcessIdentifier: pid];
        }
        let data: id = msg_send![class!(NSData), dataWithBytes: token.as_ptr() as *const c_void length: token.len()];
        let element: id = msg_send![remote, alloc];
        let element: id = msg_send![element, initWithRemoteToken: data];
        (!element.is_null()).then(|| StrongPtr::new(element))
    }
}

unsafe fn bytes(data: id) -> Option<Vec<u8>> {
    if data == nil {
        return None;
    }
    let length: usize = unsafe { msg_send![data, length] };
    let pointer: *const u8 = unsafe { msg_send![data, bytes] };
    (length > 0 && !pointer.is_null()).then(|| unsafe { std::slice::from_raw_parts(pointer, length) }.to_vec())
}

// The chrome's elements.

fn element_class() -> &'static Class {
    if let Some(class) = Class::get("CadregaAccessibilityElement") {
        return class;
    }
    let mut decl = ClassDecl::new("CadregaAccessibilityElement", class!(NSAccessibilityElement)).unwrap();
    // The view it is in, as the key of its snapshot (never followed).
    decl.add_ivar::<usize>("cadregaView");
    unsafe {
        decl.add_method(sel!(accessibilityFrame), element_frame as extern "C" fn(&Object, Sel) -> NSRect);
        decl.add_method(sel!(accessibilityPerformPress), element_press as extern "C" fn(&Object, Sel) -> BOOL);
        decl.add_method(sel!(isAccessibilitySelectorAllowed:), element_allows as extern "C" fn(&Object, Sel, Sel) -> BOOL);
    }
    decl.register()
}

unsafe fn create(view: id, key: &str, role: Role) -> Kept {
    unsafe {
        let element: id = msg_send![element_class(), new];
        (*element).set_ivar::<usize>("cadregaView", view as usize);
        let _: () = msg_send![element, setAccessibilityElement: YES];
        let _: () = msg_send![element, setAccessibilityIdentifier: NSString::alloc(nil).init_str(key).autorelease()];
        Kept { element: StrongPtr::new(element), role, told: false, label: String::new(), value: None, selected: false, children: Vec::new() }
    }
}

/// Tells the element what changed since the last frame, everything the first time; true when
/// a tab was selected or let go.
unsafe fn update<T>(kept: &mut Kept, node: &Node<T>) -> bool {
    let element = *kept.element;
    let string = |s: &str| unsafe { NSString::alloc(nil).init_str(s).autorelease() };
    let first = !kept.told || kept.role != node.role;
    let selected = kept.selected != node.selected;
    kept.told = true;
    unsafe {
        if first {
            let (role, subrole) = node.role.names();
            kept.role = node.role;
            let _: () = msg_send![element, setAccessibilityRole: string(role)];
            let _: () = msg_send![element, setAccessibilitySubrole: subrole.map_or(nil, |s| string(s))];
        }
        if first || kept.label != node.label {
            kept.label = node.label.clone();
            let _: () = msg_send![element, setAccessibilityLabel: string(&node.label)];
        }
        if node.role == Role::Tab {
            // A tab's value is whether it is the one selected.
            if first || selected {
                let on: id = msg_send![class!(NSNumber), numberWithInt: node.selected as i32];
                let _: () = msg_send![element, setAccessibilityValue: on];
            }
        } else {
            // Text reads its value.
            let value = if node.role == Role::Text { Some(node.value.clone().unwrap_or_else(|| node.label.clone())) } else { node.value.clone() };
            if first || kept.value != value {
                let _: () = msg_send![element, setAccessibilityValue: value.as_deref().map_or(nil, |v| string(v))];
                kept.value = value;
            }
        }
        if first || selected {
            kept.selected = node.selected;
            let _: () = msg_send![element, setAccessibilitySelected: node.selected as BOOL];
        }
        !first && selected && node.role == Role::Tab
    }
}

fn view_of(element: &Object) -> usize {
    unsafe { *element.get_ivar::<usize>("cadregaView") }
}

/// Where it is on screen, as the last frame published it.
extern "C" fn element_frame(this: &Object, _: Sel) -> NSRect {
    let element = this as *const Object as usize;
    published().get(&view_of(this)).and_then(|p| p.frames.get(&element).copied()).unwrap_or_else(|| NSRect::new(NSPoint::new(0., 0.), NSSize::new(0., 0.)))
}

/// A reader pressed it: what that does runs on the window's next turn, with the window.
extern "C" fn element_press(this: &Object, _: Sel) -> BOOL {
    unsafe {
        let key: id = msg_send![this, accessibilityIdentifier];
        if key == nil {
            return NO;
        }
        let key = CStr::from_ptr(NSString::UTF8String(key) as *const c_char).to_string_lossy().into_owned();
        let sent = published().get(&view_of(this)).is_some_and(|p| p.pressed.unbounded_send(key).is_ok());
        if sent { YES } else { NO }
    }
}

/// AXPress only for what does something when pressed.
extern "C" fn element_allows(this: &Object, _: Sel, selector: Sel) -> BOOL {
    if selector == sel!(accessibilityPerformPress) {
        let element = this as *const Object as usize;
        let pressable = published().get(&view_of(this)).is_some_and(|p| p.pressable.contains(&element));
        return if pressable { YES } else { NO };
    }
    unsafe { msg_send![super(this, class!(NSAccessibilityElement)), isAccessibilitySelectorAllowed: selector] }
}

// GPUI's view.

unsafe extern "C" {
    fn method_getTypeEncoding(method: *const objc::runtime::Method) -> *const c_char;
    fn NSAccessibilityUnignoredAncestor(element: id) -> id;
    fn NSAccessibilityPostNotification(element: id, notification: id);
}

/// Adds the accessibility methods to GPUI's view class, once.
pub fn install() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| unsafe {
        let Some(class) = Class::get("GPUIView") else {
            eprintln!("accessibility: GPUI's view class is not GPUIView; the window reads as empty");
            return;
        };
        let methods: [(Sel, Imp); 3] = [
            (sel!(accessibilityChildren), std::mem::transmute::<extern "C" fn(&Object, Sel) -> id, Imp>(view_children)),
            (sel!(accessibilityHitTest:), std::mem::transmute::<extern "C" fn(&Object, Sel, NSPoint) -> id, Imp>(view_hit_test)),
            (sel!(accessibilityFocusedUIElement), std::mem::transmute::<extern "C" fn(&Object, Sel) -> id, Imp>(view_focused)),
        ];
        for (selector, imp) in methods {
            let types = method_getTypeEncoding(class_getInstanceMethod(class!(NSView), selector));
            if class_addMethod(class as *const Class as *mut Class, selector, imp, types) == NO {
                eprintln!("accessibility: GPUI's view answers {} itself; the shell leaves it", selector.name());
            }
        }
    });
}

/// Reads the view's snapshot; what is taken from it is retained, so it outlives the lock.
fn snapshot<R>(view: &Object, f: impl FnOnce(&Published) -> R) -> Option<R> {
    published().get(&(view as *const Object as usize)).map(f)
}

extern "C" fn view_children(this: &Object, _: Sel) -> id {
    asked();
    match snapshot(this, |p| p.children.iter().map(|e| e.0.clone()).collect::<Vec<StrongPtr>>()) {
        Some(list) => unsafe { NSArray::arrayWithObjects(nil, &list.iter().map(|e| **e).collect::<Vec<id>>()) },
        None => unsafe { msg_send![super(this, class!(NSView)), accessibilityChildren] },
    }
}

/// The element under a point of the screen: a control of the chrome, or a surface's page,
/// whose own elements the helper finds.
extern "C" fn view_hit_test(this: &Object, _: Sel, point: NSPoint) -> id {
    asked();
    let found = snapshot(this, |p| {
        let (x, y) = ((point.x - p.screen.origin.x) as f32 / p.zoom, (p.screen.origin.y + p.screen.size.height - point.y) as f32 / p.zoom);
        p.hits
            .iter()
            .find(|h| x >= h.rect.x && y >= h.rect.y && x < h.rect.x + h.rect.w && y < h.rect.y + h.rect.h)
            .map(|h| (h.element.0.clone(), h.remote))
    })
    .flatten();
    unsafe {
        match found {
            Some((element, true)) => msg_send![*element, accessibilityHitTest: point],
            Some((element, false)) => {
                // Returned autoreleased, as AppKit's own answers are.
                let element: id = msg_send![*element, retain];
                msg_send![element, autorelease]
            }
            None => msg_send![super(this, class!(NSView)), accessibilityHitTest: point],
        }
    }
}

/// The focus is in the page of the surface that has the keyboard: the helper says where.
extern "C" fn view_focused(this: &Object, _: Sel) -> id {
    asked();
    match snapshot(this, |p| p.focused.as_ref().map(|e| e.0.clone())).flatten() {
        Some(element) => unsafe { msg_send![*element, accessibilityFocusedUIElement] },
        None => unsafe { msg_send![super(this, class!(NSView)), accessibilityFocusedUIElement] },
    }
}

// For checks: the window as an assistive technology reads it, through the AX API on this
// process. A process may read its own tree without being trusted, from a thread other than
// its main one (which answers). Elements another process owns (the surfaces' pages) show
// their pid only: reading into them takes the trust a screen reader has.

type AXUIElementRef = *mut c_void;

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXUIElementCreateApplication(pid: i32) -> AXUIElementRef;
    fn AXUIElementCopyAttributeValue(element: AXUIElementRef, attribute: id, value: *mut id) -> i32;
    fn AXUIElementCopyActionNames(element: AXUIElementRef, names: *mut id) -> i32;
    fn AXUIElementCopyElementAtPosition(application: AXUIElementRef, x: f32, y: f32, element: *mut AXUIElementRef) -> i32;
    fn AXUIElementGetPid(element: AXUIElementRef, pid: *mut i32) -> i32;
    fn AXUIElementSetMessagingTimeout(element: AXUIElementRef, seconds: f32) -> i32;
    fn AXValueGetValue(value: id, kind: u32, out: *mut c_void) -> bool;
    fn CFRelease(object: *const c_void);
}

/// The window's tree, one line per element, then what a point at the middle of each of the
/// window's own children finds, and of each page (`pages`, as `read_at` gives them). Call it
/// from a thread other than the main one.
pub fn describe(pages: &[(String, Rect)]) -> Vec<String> {
    let mut lines = Vec::new();
    unsafe {
        let pool = NSAutoreleasePool::new(nil);
        let app = AXUIElementCreateApplication(std::process::id() as i32);
        AXUIElementSetMessagingTimeout(app, 3.);
        if let Some(windows) = ax_copy(app, "AXWindows") {
            let count: usize = msg_send![*windows, count];
            for i in 0..count {
                let window: id = msg_send![*windows, objectAtIndex: i];
                ax_walk(window as AXUIElementRef, 0, &mut lines);
                let Some(children) = ax_copy(window as AXUIElementRef, "AXChildren") else { continue };
                let count: usize = msg_send![*children, count];
                for k in 0..count {
                    let child: id = msg_send![*children, objectAtIndex: k];
                    let (Some(position), Some(extent)) = (ax_copy(child as AXUIElementRef, "AXPosition"), ax_copy(child as AXUIElementRef, "AXSize")) else { continue };
                    let (mut at, mut size) = (NSPoint::new(0., 0.), NSSize::new(0., 0.));
                    AXValueGetValue(*position, 1, &mut at as *mut NSPoint as *mut c_void);
                    AXValueGetValue(*extent, 2, &mut size as *mut NSSize as *mut c_void);
                    let (x, y) = ((at.x + size.width / 2.) as f32, (at.y + size.height / 2.) as f32);
                    let mut hit: AXUIElementRef = std::ptr::null_mut();
                    let error = AXUIElementCopyElementAtPosition(app, x, y, &mut hit);
                    let found = if hit.is_null() {
                        format!("nothing (AXError {error})")
                    } else {
                        let mut pid = 0;
                        AXUIElementGetPid(hit, &mut pid);
                        let what = ax_text(hit, "AXRole").map_or_else(|| "an element read only by a trusted reader".into(), |role| format!("{role} \"{}\"", ax_text(hit, "AXDescription").unwrap_or_default()));
                        CFRelease(hit as *const c_void);
                        format!("{what} (pid {pid})")
                    };
                    lines.push(format!("hit at {x:.0},{y:.0}: {found}"));
                }
            }
        }
        for (page, r) in pages {
            let (x, y) = (r.x + r.w / 2., r.y + r.h / 2.);
            let mut hit: AXUIElementRef = std::ptr::null_mut();
            let error = AXUIElementCopyElementAtPosition(app, x, y, &mut hit);
            let found = if hit.is_null() {
                format!("nothing (AXError {error})")
            } else {
                let mut pid = 0;
                AXUIElementGetPid(hit, &mut pid);
                let what = ax_text(hit, "AXRole").unwrap_or_else(|| "an element read only by a trusted reader".into());
                CFRelease(hit as *const c_void);
                format!("{what} (pid {pid})")
            };
            lines.push(format!("hit at {x:.0},{y:.0} ({page}): {found}"));
        }
        let mut focused: id = nil;
        match AXUIElementCopyAttributeValue(app, NSString::alloc(nil).init_str("AXFocusedUIElement").autorelease(), &mut focused) {
            0 if focused != nil => {
                let focused = StrongPtr::new(focused);
                let mut pid = 0;
                AXUIElementGetPid(*focused as AXUIElementRef, &mut pid);
                lines.push(format!("focused: {} (pid {pid})", ax_text(*focused as AXUIElementRef, "AXRole").unwrap_or_else(|| "an element read only by a trusted reader".into())));
            }
            error => lines.push(format!("focused: unread (AXError {error})")),
        }
        CFRelease(app as *const c_void);
        pool.drain();
    }
    lines
}

unsafe fn ax_copy(element: AXUIElementRef, attribute: &str) -> Option<StrongPtr> {
    let mut value: id = nil;
    let name = unsafe { NSString::alloc(nil).init_str(attribute).autorelease() };
    (unsafe { AXUIElementCopyAttributeValue(element, name, &mut value) } == 0 && value != nil).then(|| unsafe { StrongPtr::new(value) })
}

unsafe fn ax_text(element: AXUIElementRef, attribute: &str) -> Option<String> {
    let value = unsafe { ax_copy(element, attribute) }?;
    unsafe {
        let text: id = msg_send![*value, description];
        let text = CStr::from_ptr(NSString::UTF8String(text) as *const c_char).to_string_lossy().replace('\n', " ");
        Some(if text.chars().count() > 200 { text.chars().take(197).collect::<String>() + "…" } else { text })
    }
}

unsafe fn ax_walk(element: AXUIElementRef, depth: usize, lines: &mut Vec<String>) {
    unsafe {
        let mut pid = 0;
        AXUIElementGetPid(element, &mut pid);
        let indent = "  ".repeat(depth);
        let Some(role) = ax_text(element, "AXRole") else {
            let mut value: id = nil;
            let error = AXUIElementCopyAttributeValue(element, NSString::alloc(nil).init_str("AXRole").autorelease(), &mut value);
            // -25211: the AX API is not enabled for this process, as it is for a screen reader.
            lines.push(format!("{indent}element of pid {pid}, unreadable from here (AXError {error})"));
            return;
        };
        let subrole = ax_text(element, "AXSubrole").map_or(String::new(), |s| format!("/{s}"));
        let label = ax_text(element, "AXTitle").filter(|s| !s.is_empty()).or_else(|| ax_text(element, "AXDescription")).unwrap_or_default();
        let value = ax_text(element, "AXValue").map_or(String::new(), |v| format!(" = {v}"));
        let (mut at, mut size) = (NSPoint::new(0., 0.), NSSize::new(0., 0.));
        if let Some(position) = ax_copy(element, "AXPosition") {
            AXValueGetValue(*position, 1, &mut at as *mut NSPoint as *mut c_void);
        }
        if let Some(extent) = ax_copy(element, "AXSize") {
            AXValueGetValue(*extent, 2, &mut size as *mut NSSize as *mut c_void);
        }
        let mut actions: id = nil;
        let pressable = AXUIElementCopyActionNames(element, &mut actions) == 0 && actions != nil && {
            let actions = StrongPtr::new(actions);
            let press = NSString::alloc(nil).init_str("AXPress").autorelease();
            let has: BOOL = msg_send![*actions, containsObject: press];
            has == YES
        };
        let parent = ax_copy(element, "AXParent").map_or(String::new(), |p| {
            let mut parent_pid = 0;
            AXUIElementGetPid(*p as AXUIElementRef, &mut parent_pid);
            format!(" parent {}", ax_text(*p as AXUIElementRef, "AXRole").unwrap_or_else(|| format!("of pid {parent_pid}")))
        });
        lines.push(format!(
            "{indent}{role}{subrole} \"{label}\"{value} [{:.0} {:.0} {:.0} {:.0}]{}{parent} pid {pid}",
            at.x,
            at.y,
            size.width,
            size.height,
            if pressable { " press" } else { "" }
        ));
        if depth >= 6 {
            return;
        }
        if let Some(children) = ax_copy(element, "AXChildren") {
            let count: usize = msg_send![*children, count];
            for i in 0..count {
                let child: id = msg_send![*children, objectAtIndex: i];
                ax_walk(child as AXUIElementRef, depth + 1, lines);
            }
        }
    }
}
