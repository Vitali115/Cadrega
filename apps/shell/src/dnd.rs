//! Drag and drop (docs/shell.md, "Drag and drop"). The shell owns every native drag over
//! its window and every drag that starts in it; the pages only ever see the DevTools
//! protocol's drag events, as a page under a pointer in Chrome sees them.
//!
//! - **Into the window.** A view of our own lies over GPUI's, registered for files, URLs,
//!   text, HTML and the shell's own drags. It answers nil to `hitTest:`, so every click and
//!   move goes to GPUI as before, and AppKit still finds it for drags (it looks for
//!   destinations by the types views registered, not by `hitTest:`). GPUI's own file drops
//!   never fire: they would arrive as a press and moves with the button down, which the
//!   shell would hand to the page under them.
//! - **Under the pointer.** The surface there hears `enter`, `over`, `leave` and `drop`
//!   (`surface.drag`), and says what its handlers decided (`surface.dropEffect`), which
//!   AppKit shows and which decides whether a drop is accepted at all. AppKit asks for the
//!   operation synchronously; it gets the last one the page said, as Chromium's own drag
//!   destination answers from the renderer's last reply.
//! - **Out of a page.** A page's drags are not left to Chromium, which would start them
//!   from a window nobody sees, in another app than the one the person is pressing in.
//!   The helper hears them (`surface.dragStart`) and the shell starts the native drag,
//!   with a picture taken from the page, so it can land on another page, in the Finder or
//!   in any app; the page hears the end (`surface.dragEnd`). An image also promises its
//!   file, written where it lands.
//! - **Out of the chrome.** A chat's row carries the chat (`application/x-cadrega-chat`,
//!   as the web build's chatDrag.ts), which a composer attaches; a browser tab pulled out
//!   of the strip (which moves tabs along itself) carries its page's address.
//!
//! A drag that started here comes back with the shell's own type on its pasteboard, so a
//! page's items reach another page as they were, whatever their MIME types.
use crate::protocol::{DragData, DragImage, DragItem, ToHelper};
use crate::shell::Shell;
use cocoa::base::{BOOL, NO, YES, id, nil};
use cocoa::foundation::{NSPoint, NSRect, NSSize};
use futures::channel::mpsc::{UnboundedReceiver, UnboundedSender, unbounded};
use futures::StreamExt;
use gpui::{Context, MouseMoveEvent, Pixels, Point, Window};
use objc::declare::ClassDecl;
use objc::runtime::{Class, Object, Sel};
use objc::{class, msg_send, sel, sel_impl};
use serde::{Deserialize, Serialize};
use std::cell::Cell;
use std::collections::HashMap;
use std::ffi::{CStr, c_void};
use std::rc::Rc;

/// AppKit's drag operations, whose bits Chromium and the protocol share.
pub const NONE: u64 = 0;
pub const COPY: u64 = 1;
pub const LINK: u64 = 2;
pub const GENERIC: u64 = 4;
pub const MOVE: u64 = 16;

const FILE_URL: &str = "public.file-url";
const FILENAMES: &str = "NSFilenamesPboardType";
const URL: &str = "public.url";
const URL_NAME: &str = "public.url-name";
const TEXT: &str = "public.utf8-plain-text";
const HTML: &str = "public.html";
/// The shell's own drags: what they carry as it was, and where they come from.
const CARRIED: &str = "app.cadrega.desktop.drag";
/// A chat, as the web build's chatDrag.ts carries it.
pub const CHAT_TYPE: &str = "application/x-cadrega-chat";
/// An artifact (Artefatti v3), as the renderer's artifactDrag.ts carries it: one JSON reference
/// (`ArtifactRef`), which a composer of this Mac attaches as a pointer, never its bytes.
pub const ARTIFACT_TYPE: &str = cadrega_core_client::ARTIFACT_DRAG_MIME;

/// The artifact a drag carries, when it carries a valid one (`ArtifactRef::parse`: a kind the
/// contracts know, every field within its bounds, at most 16 KB).
pub fn artifact_of(data: &DragData) -> Option<cadrega_core_client::ArtifactRef> {
    data.item(ARTIFACT_TYPE).and_then(|item| cadrega_core_client::ArtifactRef::parse(&item.data))
}

/// What a drag of this window carries on its pasteboard, for its own destinations.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Carried {
    /// The surface whose page started it; none for the chrome's.
    pub from: Option<String>,
    pub data: DragData,
}

/// What another app's drag offers, as the pasteboard has it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Offered {
    pub files: Vec<String>,
    pub url: Option<String>,
    pub title: Option<String>,
    pub text: Option<String>,
    pub html: Option<String>,
    image: Option<crate::composer::editor::EditorPaste>,
}

/// What another app offers, as the protocol's drag data: files alone when there are files
/// (the Finder also offers their names as text), else a URL, text and HTML.
pub fn data_from(offered: Offered, mask: u64) -> DragData {
    let mut items = Vec::new();
    if offered.files.is_empty() {
        if let Some(url) = offered.url {
            items.push(DragItem { mime_type: "text/uri-list".into(), data: url, title: offered.title, base_url: None });
        }
        if let Some(text) = offered.text {
            items.push(DragItem { mime_type: "text/plain".into(), data: text, title: None, base_url: None });
        }
        if let Some(html) = offered.html {
            items.push(DragItem { mime_type: "text/html".into(), data: html, title: None, base_url: None });
        }
    }
    DragData { items, files: offered.files, drag_operations_mask: protocol_mask(mask) }
}

/// The operations a source allows, as the protocol's mask: generic is a move, as Chromium reads it.
pub fn protocol_mask(mask: u64) -> i64 {
    let mut out = mask & (COPY | LINK | MOVE);
    if mask & GENERIC != 0 {
        out |= MOVE;
    }
    out as i64
}

/// The protocol's mask as AppKit's operations; -1 is all of them.
pub fn appkit_mask(mask: i64) -> u64 {
    if mask < 0 {
        return COPY | LINK | GENERIC | MOVE;
    }
    let out = mask as u64 & (COPY | LINK | MOVE);
    if out & MOVE != 0 { out | GENERIC } else { out }
}

/// What a page decided, as an operation AppKit may show for a drag allowing `mask`.
pub fn operation(effect: &str, mask: u64) -> u64 {
    let wanted = match effect {
        "copy" => COPY,
        "link" => LINK,
        "move" => MOVE,
        _ => NONE,
    };
    if wanted & mask != 0 {
        wanted
    } else if wanted == MOVE && mask & GENERIC != 0 {
        GENERIC
    } else {
        NONE
    }
}

/// The first address of a `text/uri-list`.
fn first_url(list: &str) -> Option<&str> {
    list.lines().map(str::trim).find(|l| !l.is_empty() && !l.starts_with('#'))
}

/// What a drag of this window writes for other apps, as (pasteboard type, text): its
/// address with its title, its text (the address when it has none) and its HTML.
pub fn writes(data: &DragData) -> Vec<(&'static str, String)> {
    let mut out = Vec::new();
    let uri = data.item("text/uri-list");
    let url = uri.and_then(|i| first_url(&i.data));
    if let Some(url) = url {
        out.push((URL, url.to_string()));
        if let Some(title) = uri.and_then(|i| i.title.clone()).filter(|t| !t.is_empty()) {
            out.push((URL_NAME, title));
        }
    }
    match (data.item("text/plain"), url) {
        (Some(text), _) => out.push((TEXT, text.data.clone())),
        (None, Some(url)) => out.push((TEXT, url.to_string())),
        _ => {}
    }
    if let Some(html) = data.item("text/html") {
        out.push((HTML, html.data.clone()));
    }
    out
}

/// A dragged image, when a page drags one (an <img>, as Chromium's drag of an image carries
/// its address and its markup): its address, a name for its file and its type.
pub fn image_of(data: &DragData) -> Option<(String, String, &'static str)> {
    let html = data.item("text/html")?;
    if !html.data.trim_start().to_ascii_lowercase().starts_with("<img") {
        return None;
    }
    let url = first_url(&data.item("text/uri-list")?.data)?.to_string();
    let (stem, extension) = if let Some(rest) = url.strip_prefix("data:image/") {
        ("image".to_string(), rest.split([';', ',']).next().unwrap_or("png").to_string())
    } else if url.starts_with("http://") || url.starts_with("https://") {
        let path = url.split(['?', '#']).next().unwrap_or_default();
        let last = path.rsplit('/').next().unwrap_or_default();
        match last.rsplit_once('.') {
            Some((stem, ext)) if !stem.is_empty() && ext.len() <= 5 => (stem.to_string(), ext.to_ascii_lowercase()),
            _ => (if last.is_empty() { "image".to_string() } else { last.to_string() }, "png".to_string()),
        }
    } else {
        return None;
    };
    let extension = if extension == "svg+xml" { "svg".to_string() } else if extension == "jpeg" { "jpg".to_string() } else { extension };
    let kind = match extension.as_str() {
        "png" => "public.png",
        "jpg" => "public.jpeg",
        "gif" => "com.compuserve.gif",
        "webp" => "org.webmproject.webp",
        "svg" => "public.svg-image",
        "heic" => "public.heic",
        "avif" => "public.avif",
        _ => "public.image",
    };
    let stem: String = stem.chars().filter(|c| !matches!(c, '/' | ':' | '\0')).take(120).collect();
    Some((url, format!("{}.{extension}", if stem.is_empty() { "image" } else { &stem }), kind))
}

/// What the view tells the window, in the order AppKit says it.
pub enum Event {
    /// A drag came over the window: this window's own (carried), or another app's. `own`: AppKit
    /// says its source is this window's view (`draggingSource`), which no other process can be;
    /// the pasteboard's `Carried` alone any app may write.
    Enter { carried: Option<Carried>, offered: Offered, at: (f32, f32), mask: u64, modifiers: u32, own: bool },
    Over { at: (f32, f32), modifiers: u32 },
    Exit,
    Drop { at: (f32, f32), modifiers: u32 },
    /// A drag this window started is over, with the operation it ended in (NONE: refused).
    Ended { operation: u64 },
    /// Where a dragged image was dropped, the Finder wants its file.
    Save { from: String, url: String, path: String, done: Promise },
}

/// What the view and the window share: the operation AppKit is told, the operations the
/// window's own drag allows, and the way to the window. The main thread's only.
struct Shared {
    operation: Cell<u64>,
    mask: Cell<u64>,
    events: UnboundedSender<Event>,
}


/// A drag that started in this window.
#[derive(Clone, Debug, PartialEq)]
pub enum Source {
    Surface(String),
    Chat(ChatOrigin),
    Tab(String),
}

/// Captured when the row is pressed. A reconnection, replacement or withdrawn row
/// invalidates a gesture already in progress.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChatOrigin {
    key: crate::front::ChatKey,
    authority: Option<(u64, crate::broker::model::Identity)>,
}

#[derive(Clone)]
struct ChatDrag {
    origin: ChatOrigin,
    first_target: Option<(String,crate::references::Exposed)>,
}

/// How far a press in the chrome moves before it is a drag (the web build's rows' 4 px).
pub(crate) const ARM: f32 = 4.;

/// A press in the chrome that becomes a drag once it moves.
#[derive(Clone, Debug)]
pub struct Press {
    pub source: Source,
    pub label: String,
    pub data: DragData,
    pub at: Point<Pixels>,
}

/// The drag over the window.
struct Over {
    image: Option<crate::composer::editor::EditorPaste>,
    data: DragData,
    chat: Option<ChatDrag>,
    mask: u64,
    /// The surface under it.
    target: Option<String>,
    at: (f32, f32),
    modifiers: u32,
}

type NativeContact = (crate::composer::ComposerTarget, crate::references::NativeVisit, u64);

fn accepts_native_contact(previous: Option<&NativeContact>, current: Option<&NativeContact>, chat: bool) -> bool {
    let Some(now) = current else { return false };
    previous.is_none_or(|old| old == now || (!chat && old.0 != now.0))
}

pub struct Dnd {
    view: id,
    shared: Option<Rc<Shared>>,
    native_target: Option<NativeContact>,
    over: Option<Over>,
    source: Option<Source>,
    /// The surface the last drop went to, for the drag's source to know it was its own.
    dropped_on: Option<String>,
    /// The artifact (Artefatti v3) of the drag this window began, by the page it began from and
    /// the reference as it was carried: kept here, in this process's memory, until the session
    /// ends. A drag coming in may carry an artifact only if it is this one.
    began_artifact: Option<(String, String)>,
    pub press: Option<Press>,
    /// Images' files the Finder waits for, by path.
    pub(crate) saving: HashMap<String, Promise>,
}

impl Default for Dnd {
    fn default() -> Self {
        Self { view: nil, shared: None, native_target: None, over: None, source: None, dropped_on: None, began_artifact: None, press: None, saving: HashMap::new() }
    }
}

/// What became of a press past its arming distance (`Shell::begin_press`).
#[derive(Debug, PartialEq)]
pub(crate) enum Begun {
    /// What was pressed is no longer what it was (a chat's row withdrawn, its Computer replaced
    /// or no longer reached): no drag of it.
    Withdrawn,
    /// AppKit started no session (no drag view, the button already up): no drag.
    Declined,
    /// The native drag is under way.
    Dragging,
}

/// What a move of the pointer did to a press in the chrome (`Dnd::pull`).
#[derive(Debug)]
pub(crate) enum Pull {
    /// Not past the arming distance yet: still a press, which a release makes a click.
    Short,
    /// Past it: the press, taken, to begin its drag from where the pointer is now.
    Begin(Press),
}

impl Dnd {
    /// A move of the pointer to `to` after a press in the chrome, wherever it is now: with the
    /// left button `held`, past `ARM` from the press its drag begins, however far the move went
    /// at once; `let_go`, a move that says the button was let go unheard (shell.rs
    /// `let_go_unheard`), forgets it. None: no press.
    pub(crate) fn pull(&mut self, to: Point<Pixels>, held: bool, let_go: bool) -> Option<Pull> {
        let press = self.press.as_ref()?;
        if !held {
            if let_go {
                self.press = None;
            }
            return None;
        }
        let (dx, dy) = (f32::from(to.x - press.at.x), f32::from(to.y - press.at.y));
        if dx * dx + dy * dy < ARM * ARM {
            return Some(Pull::Short);
        }
        self.press.take().map(Pull::Begin)
    }

    /// Lays the view over the window's, once; the events it hears come out of the receiver.
    fn install(&mut self, content: id) -> Option<UnboundedReceiver<Event>> {
        if self.shared.is_some() || content.is_null() {
            return None;
        }
        let (events, receiver) = unbounded();
        let shared = Rc::new(Shared { operation: Cell::new(NONE), mask: Cell::new(NONE), events });
        unsafe {
            let view: id = msg_send![view_class(), alloc];
            let bounds: NSRect = msg_send![content, bounds];
            let view: id = msg_send![view, initWithFrame: bounds];
            (*view).set_ivar::<*mut c_void>(STATE, Box::into_raw(Box::new(shared.clone())) as *mut c_void);
            // NSViewWidthSizable | NSViewHeightSizable
            let _: () = msg_send![view, setAutoresizingMask: 2u64 | 16u64];
            let mut names = vec![FILE_URL, FILENAMES, URL, TEXT, HTML, CARRIED];
            if crate::composer::host::enabled() { names.extend(["public.png", "public.jpeg", "public.tiff"]); }
            let types: Vec<_> = names.into_iter().map(|t| ns_string(t)).collect();
            let array: id = msg_send![class!(NSArray), arrayWithObjects: types.as_ptr() count: types.len()];
            let _: () = msg_send![view, registerForDraggedTypes: array];
            let _: () = msg_send![content, addSubview: view];
            self.view = view;
        }
        self.shared = Some(shared);
        Some(receiver)
    }

    fn set_operation(&self, operation: u64) {
        if let Some(shared) = &self.shared {
            shared.operation.set(operation);
        }
    }

    /// Starts a native drag from the window while the button is still down: what it
    /// carries, its picture, where the picture is (window points) and where it comes from.
    fn begin(&mut self, data: &DragData, from: Option<&str>, picture: id, frame: (f32, f32, f32, f32), source: Source) -> bool {
        if crate::shield::enabled() {
            crate::shield::fail("refused system handoff (native drag)");
        }
        let Some(shared) = self.shared.as_ref() else { return false };
        if self.view.is_null() || picture.is_null() {
            return false;
        }
        unsafe {
            let buttons: u64 = msg_send![class!(NSEvent), pressedMouseButtons];
            if buttons & 1 == 0 {
                return false;
            }
            let carried = serde_json::to_string(&Carried { from: from.map(String::from), data: data.clone() }).unwrap_or_default();
            let extra: id = msg_send![class!(NSPasteboardItem), new];
            let _: BOOL = msg_send![extra, setString: ns_string(&carried) forType: ns_string(CARRIED)];
            for (kind, text) in writes(data) {
                let _: BOOL = msg_send![extra, setString: ns_string(&text) forType: ns_string(kind)];
            }
            // An image also promises its file, which the Finder takes over its address.
            let writer: id = match (from, image_of(data)) {
                (Some(from), Some((url, name, kind))) => {
                    let promise: id = msg_send![promise_class(), alloc];
                    let promise: id = msg_send![promise, initWithFileType: ns_string(kind) delegate: self.view];
                    let info = serde_json::json!({ "from": from, "url": url, "name": name }).to_string();
                    let _: () = msg_send![promise, setUserInfo: ns_string(&info)];
                    (*promise).set_ivar::<id>(EXTRA, extra);
                    promise
                }
                _ => extra,
            };
            let event = drag_event(self.view);
            let item: id = msg_send![class!(NSDraggingItem), alloc];
            let item: id = msg_send![item, initWithPasteboardWriter: writer];
            let _: () = msg_send![writer, release];
            let rect = NSRect::new(NSPoint::new(frame.0 as f64, frame.1 as f64), NSSize::new(frame.2.max(1.) as f64, frame.3.max(1.) as f64));
            let _: () = msg_send![item, setDraggingFrame: rect contents: picture];
            let items: id = msg_send![class!(NSArray), arrayWithObject: item];
            let _: () = msg_send![item, release];
            shared.mask.set(appkit_mask(data.drag_operations_mask));
            let session: id = msg_send![self.view, beginDraggingSessionWithItems: items event: event source: self.view];
            if session.is_null() {
                return false;
            }
        }
        self.end_held_move();
        self.began(&source, data);
        self.source = Some(source);
        self.dropped_on = None;
        true
    }

    /// The session just begun: the artifact it carries, if a page began it, held for its entry.
    fn began(&mut self, source: &Source, data: &DragData) {
        self.began_artifact = match source {
            Source::Surface(from) => data.item(ARTIFACT_TYPE).map(|item| (from.clone(), item.data.clone())),
            _ => None,
        };
    }

    /// GPUI sends the last move made with the button held again and again, 60 times a
    /// second, until the button's release (a selection scrolls on so, the pointer held past
    /// an edge). AppKit's drag keeps that release for itself: without a word the window would
    /// go on hearing the move the drag started from, with the button down, until the next
    /// press in it. The window's view is told the held move is over (vendor/CADREGA.md), as
    /// the drag starts and again as it ends, for a move heard in between.
    fn end_held_move(&self) {
        if self.view.is_null() {
            return;
        }
        unsafe {
            let view: id = msg_send![self.view, superview];
            let hears: BOOL = msg_send![view, respondsToSelector: sel!(cadregaEndSyntheticDrag)];
            if hears != NO {
                let _: () = msg_send![view, cadregaEndSyntheticDrag];
            }
        }
    }
}

// The view.

const STATE: &str = "cadregaState";
const EXTRA: &str = "cadregaExtra";

fn view_class() -> &'static Class {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| unsafe {
        let mut decl = ClassDecl::new("CadregaDragView", class!(NSView)).expect("CadregaDragView");
        decl.add_ivar::<*mut c_void>(STATE);
        decl.add_method(sel!(hitTest:), hit_test as extern "C" fn(&Object, Sel, NSPoint) -> id);
        decl.add_method(sel!(isFlipped), flipped as extern "C" fn(&Object, Sel) -> BOOL);
        decl.add_method(sel!(draggingEntered:), dragging_entered as extern "C" fn(&Object, Sel, id) -> u64);
        decl.add_method(sel!(draggingUpdated:), dragging_updated as extern "C" fn(&Object, Sel, id) -> u64);
        decl.add_method(sel!(draggingExited:), dragging_exited as extern "C" fn(&Object, Sel, id));
        decl.add_method(sel!(prepareForDragOperation:), prepare as extern "C" fn(&Object, Sel, id) -> BOOL);
        decl.add_method(sel!(performDragOperation:), perform as extern "C" fn(&Object, Sel, id) -> BOOL);
        decl.add_method(sel!(draggingSession:sourceOperationMaskForDraggingContext:), source_mask as extern "C" fn(&Object, Sel, id, i64) -> u64);
        decl.add_method(sel!(draggingSession:endedAtPoint:operation:), session_ended as extern "C" fn(&Object, Sel, id, NSPoint, u64));
        decl.add_method(sel!(filePromiseProvider:fileNameForType:), promise_name as extern "C" fn(&Object, Sel, id, id) -> id);
        decl.add_method(
            sel!(filePromiseProvider:writePromiseToURL:completionHandler:),
            promise_write as extern "C" fn(&Object, Sel, id, id, *mut c_void),
        );
        decl.register();
    });
    Class::get("CadregaDragView").unwrap()
}

/// A file promise that also carries the drag's other types: the Finder takes the file,
/// a text field the address, this window its own type.
fn promise_class() -> &'static Class {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| unsafe {
        let mut decl = ClassDecl::new("CadregaFilePromise", class!(NSFilePromiseProvider)).expect("CadregaFilePromise");
        decl.add_ivar::<id>(EXTRA);
        decl.add_method(sel!(writableTypesForPasteboard:), promise_types as extern "C" fn(&Object, Sel, id) -> id);
        decl.add_method(sel!(pasteboardPropertyListForType:), promise_value as extern "C" fn(&Object, Sel, id) -> id);
        decl.add_method(sel!(writingOptionsForType:pasteboard:), promise_options as extern "C" fn(&Object, Sel, id, id) -> u64);
        decl.add_method(sel!(dealloc), promise_dealloc as extern "C" fn(&Object, Sel));
        decl.register();
    });
    Class::get("CadregaFilePromise").unwrap()
}

unsafe fn shared(this: &Object) -> Option<&Rc<Shared>> {
    let state: *mut c_void = unsafe { *this.get_ivar(STATE) };
    (!state.is_null()).then(|| unsafe { &*(state as *const Rc<Shared>) })
}

extern "C" fn hit_test(_: &Object, _: Sel, _: NSPoint) -> id {
    nil
}

extern "C" fn flipped(_: &Object, _: Sel) -> BOOL {
    YES
}

/// Where a drag is, in the view (the window's points from its top left), and its modifiers
/// as the protocol's: Alt 1, Ctrl 2, Meta 4, Shift 8.
unsafe fn place(this: &Object, info: id) -> ((f32, f32), u32) {
    let at: NSPoint = unsafe { msg_send![info, draggingLocation] };
    let at: NSPoint = unsafe { msg_send![this, convertPoint: at fromView: nil] };
    let flags: u64 = unsafe { msg_send![class!(NSEvent), modifierFlags] };
    let modifiers = (flags >> 19 & 1) as u32 | ((flags >> 18 & 1) as u32) << 1 | ((flags >> 20 & 1) as u32) << 2 | ((flags >> 17 & 1) as u32) << 3;
    ((at.x as f32, at.y as f32), modifiers)
}

extern "C" fn dragging_entered(this: &Object, _: Sel, info: id) -> u64 {
    let Some(shared) = (unsafe { shared(this) }) else { return NONE };
    shared.operation.set(NONE);
    unsafe {
        let pasteboard: id = msg_send![info, draggingPasteboard];
        let mask: u64 = msg_send![info, draggingSourceOperationMask];
        let (at, modifiers) = place(this, info);
        let carried = read_string(pasteboard, CARRIED).and_then(|text| serde_json::from_str::<Carried>(&text).ok());
        let offered = if carried.is_some() { Offered::default() } else { offered(pasteboard) };
        // Only a session this window began has its own view for source: another app's (another
        // Cadrega's) has none here.
        let source: id = msg_send![info, draggingSource];
        let own = !source.is_null() && std::ptr::eq(source as *const Object, this as *const Object);
        let _ = shared.events.unbounded_send(Event::Enter { carried, offered, at, mask, modifiers, own });
    }
    shared.operation.get()
}

extern "C" fn dragging_updated(this: &Object, _: Sel, info: id) -> u64 {
    let Some(shared) = (unsafe { shared(this) }) else { return NONE };
    let (at, modifiers) = unsafe { place(this, info) };
    let _ = shared.events.unbounded_send(Event::Over { at, modifiers });
    shared.operation.get()
}

extern "C" fn dragging_exited(this: &Object, _: Sel, _: id) {
    if let Some(shared) = unsafe { shared(this) } {
        shared.operation.set(NONE);
        let _ = shared.events.unbounded_send(Event::Exit);
    }
}

extern "C" fn prepare(_: &Object, _: Sel, _: id) -> BOOL {
    YES
}

extern "C" fn perform(this: &Object, _: Sel, info: id) -> BOOL {
    let Some(shared) = (unsafe { shared(this) }) else { return NO };
    let (at, modifiers) = unsafe { place(this, info) };
    let _ = shared.events.unbounded_send(Event::Drop { at, modifiers });
    if shared.operation.get() != NONE { YES } else { NO }
}

extern "C" fn source_mask(this: &Object, _: Sel, _: id, _: i64) -> u64 {
    unsafe { shared(this) }.map_or(NONE, |s| s.mask.get())
}

extern "C" fn session_ended(this: &Object, _: Sel, _: id, _: NSPoint, operation: u64) {
    if let Some(shared) = unsafe { shared(this) } {
        shared.mask.set(NONE);
        let _ = shared.events.unbounded_send(Event::Ended { operation });
    }
}

/// A promise's user info: where the image comes from, its address and its file's name.
unsafe fn promise_info(promise: id) -> Option<serde_json::Value> {
    let info: id = unsafe { msg_send![promise, userInfo] };
    serde_json::from_str(&unsafe { rust_string(info) }?).ok()
}

extern "C" fn promise_name(_: &Object, _: Sel, promise: id, _: id) -> id {
    let name = unsafe { promise_info(promise) }.and_then(|i| i["name"].as_str().map(String::from)).unwrap_or_else(|| "image.png".into());
    ns_string(&name)
}

extern "C" fn promise_write(this: &Object, _: Sel, promise: id, url: id, done: *mut c_void) {
    let done = Promise::keep(done);
    let (Some(shared), Some(info)) = (unsafe { shared(this) }, unsafe { promise_info(promise) }) else { return done.finish(false) };
    let path = unsafe { rust_string(msg_send![url, path]) }.unwrap_or_default();
    let (Some(from), Some(address)) = (info["from"].as_str(), info["url"].as_str()) else { return done.finish(false) };
    let event = Event::Save { from: from.to_string(), url: address.to_string(), path, done };
    if let Err(error) = shared.events.unbounded_send(event) {
        if let Event::Save { done, .. } = error.into_inner() {
            done.finish(false);
        }
    }
}

extern "C" fn promise_types(this: &Object, _: Sel, pasteboard: id) -> id {
    unsafe {
        let own: id = msg_send![super(this, class!(NSFilePromiseProvider)), writableTypesForPasteboard: pasteboard];
        let extra: id = *this.get_ivar(EXTRA);
        if extra.is_null() {
            return own;
        }
        let more: id = msg_send![extra, types];
        msg_send![own, arrayByAddingObjectsFromArray: more]
    }
}

extern "C" fn promise_value(this: &Object, _: Sel, kind: id) -> id {
    unsafe {
        let extra: id = *this.get_ivar(EXTRA);
        if !extra.is_null() {
            let value: id = msg_send![extra, stringForType: kind];
            if !value.is_null() {
                return value;
            }
        }
        msg_send![super(this, class!(NSFilePromiseProvider)), pasteboardPropertyListForType: kind]
    }
}

extern "C" fn promise_options(this: &Object, _: Sel, kind: id, pasteboard: id) -> u64 {
    unsafe {
        let extra: id = *this.get_ivar(EXTRA);
        if !extra.is_null() {
            let value: id = msg_send![extra, stringForType: kind];
            if !value.is_null() {
                return 0;
            }
        }
        msg_send![super(this, class!(NSFilePromiseProvider)), writingOptionsForType: kind pasteboard: pasteboard]
    }
}

extern "C" fn promise_dealloc(this: &Object, _: Sel) {
    unsafe {
        let extra: id = *this.get_ivar(EXTRA);
        if !extra.is_null() {
            let _: () = msg_send![extra, release];
        }
        let _: () = msg_send![super(this, class!(NSFilePromiseProvider)), dealloc];
    }
}

/// The Finder's completion handler for a promised file, kept until the file is written.
pub struct Promise(*mut c_void);

#[repr(C)]
struct BlockLiteral {
    isa: *const c_void,
    flags: i32,
    reserved: i32,
    invoke: unsafe extern "C" fn(*mut BlockLiteral, id),
}

unsafe extern "C" {
    fn _Block_copy(block: *const c_void) -> *mut c_void;
    fn _Block_release(block: *const c_void);
}

impl Promise {
    fn keep(block: *mut c_void) -> Self {
        Self(if block.is_null() { block } else { unsafe { _Block_copy(block) } })
    }

    /// Tells the Finder the file is written, or that it will not be.
    pub fn finish(mut self, ok: bool) {
        self.answer(ok);
    }
    fn answer(&mut self, ok: bool) {
        let block = std::mem::replace(&mut self.0, std::ptr::null_mut());
        if block.is_null() {
            return;
        }
        unsafe {
            let error: id = if ok {
                nil
            } else {
                msg_send![class!(NSError), errorWithDomain: ns_string("Cadrega") code: 1i64 userInfo: nil]
            };
            let literal = block as *mut BlockLiteral;
            ((*literal).invoke)(literal, error);
            _Block_release(block);
        }
    }
}

/// A promise let go unanswered (its page went, the helper with it, another save took its
/// place) tells the Finder the file will not come, rather than leave it waiting.
impl Drop for Promise {
    fn drop(&mut self) {
        self.answer(false);
    }
}

// The pasteboard.

/// An NSString of a Rust one, autoreleased.
fn ns_string(text: &str) -> id {
    unsafe {
        let string: id = msg_send![class!(NSString), alloc];
        let string: id = msg_send![string, initWithBytes: text.as_ptr() as *const c_void length: text.len() encoding: 4u64];
        msg_send![string, autorelease]
    }
}

unsafe fn rust_string(string: id) -> Option<String> {
    if string.is_null() {
        return None;
    }
    let utf8: *const std::os::raw::c_char = unsafe { msg_send![string, UTF8String] };
    (!utf8.is_null()).then(|| unsafe { CStr::from_ptr(utf8) }.to_string_lossy().into_owned())
}

unsafe fn read_string(pasteboard: id, kind: &str) -> Option<String> {
    unsafe { rust_string(msg_send![pasteboard, stringForType: ns_string(kind)]) }
}

/// What another app's drag offers: its files, else its address, its title, text and HTML.
unsafe fn offered(pasteboard: id) -> Offered {
    let mut out = Offered::default();
    unsafe {
        let classes: id = msg_send![class!(NSArray), arrayWithObject: class!(NSURL)];
        let urls: id = msg_send![pasteboard, readObjectsForClasses: classes options: nil];
        let count: u64 = if urls.is_null() { 0 } else { msg_send![urls, count] };
        for i in 0..count {
            let url: id = msg_send![urls, objectAtIndex: i];
            let file: BOOL = msg_send![url, isFileURL];
            if file == YES {
                out.files.extend(rust_string(msg_send![url, path]));
            } else if out.url.is_none() {
                out.url = rust_string(msg_send![url, absoluteString]);
            }
        }
        if crate::composer::host::enabled() && out.files.is_empty() {
            out.image = crate::composer::editor::read_drag_images(pasteboard);
        }
        out.title = read_string(pasteboard, URL_NAME);
        out.text = read_string(pasteboard, TEXT);
        out.html = read_string(pasteboard, HTML);
    }
    out
}

/// The event a drag starts from: the press or the move being handled, or one made at the
/// pointer when the drag starts later (a page's, heard from the helper).
unsafe fn drag_event(view: id) -> id {
    unsafe {
        let app: id = msg_send![class!(NSApplication), sharedApplication];
        let current: id = msg_send![app, currentEvent];
        // NSEventTypeLeftMouseDown 1, NSEventTypeLeftMouseDragged 6
        let kind: u64 = if current.is_null() { 0 } else { msg_send![current, type] };
        if kind == 1 || kind == 6 {
            return current;
        }
        let window: id = msg_send![view, window];
        let at: NSPoint = msg_send![window, mouseLocationOutsideOfEventStream];
        let number: i64 = msg_send![window, windowNumber];
        let info: id = msg_send![class!(NSProcessInfo), processInfo];
        let time: f64 = msg_send![info, systemUptime];
        msg_send![class!(NSEvent), mouseEventWithType: 6u64 location: at modifierFlags: 0u64 timestamp: time windowNumber: number context: nil eventNumber: 0i64 clickCount: 1i64 pressure: 1.0f32]
    }
}

/// A page's picture of what it drags, a little see-through, as Chromium draws one.
unsafe fn picture_from(path: &str) -> id {
    unsafe {
        let image: id = msg_send![class!(NSImage), alloc];
        let image: id = msg_send![image, initWithContentsOfFile: ns_string(path)];
        if image.is_null() {
            return nil;
        }
        let size: NSSize = msg_send![image, size];
        let out: id = msg_send![class!(NSImage), alloc];
        let out: id = msg_send![out, initWithSize: size];
        let _: () = msg_send![out, lockFocus];
        let whole = NSRect::new(NSPoint::new(0., 0.), size);
        // NSCompositingOperationSourceOver
        let _: () = msg_send![image, drawInRect: whole fromRect: NSRect::new(NSPoint::new(0., 0.), NSSize::new(0., 0.)) operation: 2u64 fraction: 0.8f64];
        let _: () = msg_send![out, unlockFocus];
        let _: () = msg_send![image, release];
        msg_send![out, autorelease]
    }
}

/// A label for what is dragged when there is no picture of it: a chat's title, a tab's.
unsafe fn label(text: &str) -> (id, (f32, f32)) {
    let text: String = if text.chars().count() > 48 { text.chars().take(47).chain(['…']).collect() } else { text.to_string() };
    unsafe {
        let font: id = msg_send![class!(NSFont), systemFontOfSize: 13.0f64 weight: 0.23f64];
        let white: id = msg_send![class!(NSColor), whiteColor];
        let keys = [ns_string("NSFont"), ns_string("NSColor")];
        let values = [font, white];
        let attributes: id = msg_send![class!(NSDictionary), dictionaryWithObjects: values.as_ptr() forKeys: keys.as_ptr() count: 2u64];
        let string: id = msg_send![class!(NSAttributedString), alloc];
        let string: id = msg_send![string, initWithString: ns_string(&text) attributes: attributes];
        let measured: NSSize = msg_send![string, size];
        let size = NSSize::new((measured.width + 24.).ceil(), 28.);
        let image: id = msg_send![class!(NSImage), alloc];
        let image: id = msg_send![image, initWithSize: size];
        let _: () = msg_send![image, lockFocus];
        let fill: id = msg_send![class!(NSColor), colorWithWhite: 0.12f64 alpha: 0.88f64];
        let _: () = msg_send![fill, set];
        let path: id = msg_send![class!(NSBezierPath), bezierPathWithRoundedRect: NSRect::new(NSPoint::new(0., 0.), size) xRadius: 9.0f64 yRadius: 9.0f64];
        let _: () = msg_send![path, fill];
        let _: () = msg_send![string, drawAtPoint: NSPoint::new(12., ((size.height - measured.height) / 2.).round())];
        let _: () = msg_send![image, unlockFocus];
        let _: () = msg_send![string, release];
        (msg_send![image, autorelease], (size.width as f32, size.height as f32))
    }
}

// The window.

impl Shell {
    /// The window takes drags from now on (main.rs, once it exists).
    pub fn install_drags(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(mut events) = self.dnd.install(Self::view(window)) else { return };
        cx.spawn_in(window, async move |this, cx| {
            while let Some(event) = events.next().await {
                if this.update(cx, |shell, cx| shell.drag_event(event, cx)).is_err() {
                    break;
                }
            }
        })
        .detach();
    }

    fn drag_event(&mut self, event: Event, cx: &mut Context<Self>) {
        match event {
            Event::Enter { carried, mut offered, at, mask, modifiers, own } => {
                let image = offered.image.take();
                let data = carried.map_or_else(|| data_from(offered, mask), |carried| self.from_the_apps_pages(carried, own));
                let chat = data.item(CHAT_TYPE).and_then(|item| {
                    let raw = serde_json::from_str(&item.data).ok()?;
                    let reference = crate::references::Reference::read(&raw)?;
                    let key = self.reference_destination(&crate::front::Computer::Here, &reference).ok()?;
                    let origin = self.chat_origin(&key)?;
                    if matches!(&self.dnd.source, Some(Source::Chat(original)) if original != &origin) { return None; }
                    Some(ChatDrag { origin, first_target: None })
                });
                self.dnd.native_target = None;
                self.dnd.over = Some(Over { image, data, chat, mask, target: None, at: (f32::NAN, f32::NAN), modifiers });
                self.drag_route(at, modifiers, cx);
            }
            Event::Over { at, modifiers } => self.drag_route(at, modifiers, cx),
            Event::Exit => {
                self.drag_leave();
                self.dnd.over = None;
            }
            Event::Drop { at, modifiers } => {
                self.drag_route(at, modifiers, cx);
                self.drag_drop(cx);
            }
            Event::Ended { operation } => {
                self.dnd.began_artifact = None;
                let dropped_on = self.dnd.dropped_on.take();
                if let Some(Source::Surface(id)) = self.dnd.source.take() {
                    self.helper.send(&ToHelper::DragEnd { dropped: dropped_on.as_ref() == Some(&id), id });
                }
                if crate::switches::shell_debug().is_some() {
                    eprintln!("drag ended: operation {operation}");
                }
                // AppKit kept the release: the pointer belongs to no surface any more.
                self.dnd.end_held_move();
                self.pointer_surface = None;
                cx.notify();
            }
            Event::Save { from, url, path, done } => {
                if !self.surfaces.has(&from) {
                    return done.finish(false);
                }
                self.dnd.saving.insert(path.clone(), done);
                self.helper.send(&ToHelper::Save { id: from, url, path });
            }
        }
    }

    /// What a drag of this window carries, its artifact (Artefatti v3) only if it is the one of
    /// the session this window began (`own`, and the page and reference kept when it began), from
    /// one of this Mac's own pages. Any app may write the shell's pasteboard type with a page's
    /// name (another Cadrega beside this one, whose pages have the same names); a site in a
    /// browser tab may write the type; another Computer's page names nothing of this Mac's.
    fn from_the_apps_pages(&self, carried: Carried, own: bool) -> DragData {
        let mut data = carried.data;
        let began = self.dnd.began_artifact.as_ref();
        let ours = own
            && carried.from.as_deref().is_some_and(|from| self.local_app_page(from) && began.is_some_and(|(page, _)| page == from))
            && data.items.iter().filter(|item| item.mime_type == ARTIFACT_TYPE).all(|item| began.is_some_and(|(_, payload)| *payload == item.data));
        if !ours {
            data.items.retain(|item| item.mime_type != ARTIFACT_TYPE);
        }
        data
    }

    /// One of this Mac's own app pages: not a browser tab, not a page another Computer's helper
    /// serves here (its composer, its tabs, its Bot's pages).
    pub(crate) fn local_app_page(&self, id: &str) -> bool {
        self.surfaces.is_page(id) && self.helper.other_for(id).is_none() && !crate::remote_tab::routed(id) && !id.starts_with("bot-create@")
    }

    fn drag_route(&mut self, at: (f32, f32), modifiers: u32, cx: &mut Context<Self>) {
        // AppKit says where in the view's points; the window is laid out at its zoom.
        let z = self.surfaces.zoom();
        let at = (at.0 / z, at.1 / z);
        let Some(over) = self.dnd.over.as_ref() else { return };
        let is_chat = over.data.item(CHAT_TYPE).is_some();
        // An artifact is judged as a chat is: a pointer for this Mac's chats only.
        let is_artifact = !is_chat && over.data.item(ARTIFACT_TYPE).is_some();
        if let Some(dest) = self.native_target_at(at) {
            let contact = self.composer_generation(&dest).map(|g| (dest.clone(), self.native_reference_visit(), g));
            let valid = if is_chat {
                !dest.paired() && over.chat.as_ref().is_some_and(|c| self.chat_origin(&c.origin.key).as_ref() == Some(&c.origin))
            } else if is_artifact {
                !dest.paired() && artifact_of(&over.data).is_some()
            } else { !over.data.files.is_empty() || over.image.is_some() };
            let allowed = valid && over.mask & COPY != 0 &&
                accepts_native_contact(self.dnd.native_target.as_ref(), contact.as_ref(), is_chat);
            self.drag_leave();
            if allowed {
                self.dnd.native_target = contact;
                self.dnd.set_operation(COPY);
            }
            let over = self.dnd.over.as_mut().unwrap();
            over.at = at;
            over.modifiers = modifiers;
            return
        }
        if !is_chat && !is_artifact && over.at == at && over.modifiers == modifiers {
            return;
        }
        let previous = over.target.clone();
        let mut target = self.surface_at(at.0, at.1);
        if is_artifact {
            // Forwarded only to a page of this Mac's chat that takes references (its composer,
            // its chat page); refused over another Computer's in the chat drag's words, and
            // carried to no other page.
            match target.as_deref().and_then(|id| self.chat_drop_target(id)) {
                Some(crate::references::ChatDrop::Local(_)) => {}
                Some(crate::references::ChatDrop::Paired) => {
                    let notice = crate::composer::state::artifacts_here_only();
                    self.dnd.set_operation(NONE);
                    if !self.sidebar.notice.as_ref().is_some_and(|(row, words)| row.is_none() && words == notice) {
                        self.sidebar.notice = Some((None, notice.into()));
                        cx.notify();
                    }
                    target = None;
                }
                None => target = None,
            }
        }
        if is_chat {
            let still_listed = over.chat.as_ref().is_some_and(|c| self.chat_origin(&c.origin.key).as_ref() == Some(&c.origin));
            let next = target.as_deref().and_then(|id| match self.chat_drop_target(id) {
                Some(crate::references::ChatDrop::Local(visit)) => Some((id.to_owned(), visit)),
                Some(crate::references::ChatDrop::Paired) if still_listed => {
                    // AppKit need not deliver a drop after NONE. Explain the refusal on hover.
                    let notice = crate::composer::state::artifacts_here_only();
                    self.dnd.set_operation(NONE);
                    if !self.sidebar.notice.as_ref().is_some_and(|(row, words)| row.is_none() && words == notice) {
                        self.sidebar.notice = Some((None, notice.into()));
                        cx.notify();
                    }
                    None
                }
                _ => None,
            });
            let chat = self.dnd.over.as_mut().and_then(|over| over.chat.as_mut());
            if let (true, Some(chat), Some(next)) = (still_listed, chat, next) {
                if chat.first_target.get_or_insert_with(|| next.clone()) != &next { target = None; }
            } else { target = None; }
        }
        if target != previous {
            self.drag_leave();
            let over = self.dnd.over.as_mut().unwrap();
            over.target = target.clone();
            let data = over.data.clone();
            // Nothing is taken until the page says what it takes.
            self.dnd.set_operation(NONE);
            if let Some((id, (x, y))) = target.and_then(|id| self.surfaces.point_in(&id, at.0, at.1).map(|p| (id, p))) {
                self.helper.send(&ToHelper::Drag { id, phase: "enter", x, y, data: Some(data), modifiers });
            }
        } else if let Some(id) = target {
            if let Some((x, y)) = self.surfaces.point_in(&id, at.0, at.1) {
                self.helper.send(&ToHelper::Drag { id, phase: "over", x, y, data: None, modifiers });
            }
        }
        let over = self.dnd.over.as_mut().unwrap();
        over.at = at;
        over.modifiers = modifiers;
    }

    /// The drag goes on to something else: the page it was over hears it leave.
    fn drag_leave(&mut self) {
        let Some(over) = self.dnd.over.as_mut() else { return };
        if let Some(id) = over.target.take() {
            self.helper.send(&ToHelper::Drag { id, phase: "leave", x: -1., y: -1., data: None, modifiers: over.modifiers });
        }
        self.dnd.set_operation(NONE);
    }

    fn drag_drop(&mut self, cx:&mut Context<Self>) {
        let Some(over) = self.dnd.over.take() else { return };
        if let Some(dest) = self.native_target_at(over.at) {
            let contact = self.composer_generation(&dest).map(|g| (dest.clone(), self.native_reference_visit(), g));
            if contact.is_some() && self.dnd.native_target.take() == contact && over.mask & COPY != 0 {
                if let Some(item) = over.data.item(CHAT_TYPE) {
                    if !dest.paired() && over.chat.is_some_and(|c| self.chat_origin(&c.origin.key) == Some(c.origin)) && let Ok(reference) = serde_json::from_str(&item.data) {
                        self.composer_dispatch(dest,crate::composer::ComposerIntent::Reference(reference),cx);
                    }
                } else if over.data.item(ARTIFACT_TYPE).is_some() {
                    // A pointer, attached as one: never the picture or the files the drag also carries.
                    if !dest.paired() && let Some(artifact) = artifact_of(&over.data) {
                        self.composer_dispatch(dest,crate::composer::ComposerIntent::Artifact(artifact),cx);
                    }
                } else {
                    if let Some(image) = over.image { self.paste_native(&dest, &image, cx); }
                    self.attach_native_paths(dest,over.data.files.into_iter().map(Into::into).collect(),cx);
                }
            }
            self.dnd.set_operation(NONE);
            return
        }
        if over.data.item(CHAT_TYPE).is_none() && over.data.item(ARTIFACT_TYPE).is_some() {
            let valid = over.target.as_deref().is_some_and(|id| matches!(self.chat_drop_target(id), Some(crate::references::ChatDrop::Local(_))));
            if !valid { self.dnd.set_operation(NONE); return; }
        }
        if over.data.item(CHAT_TYPE).is_some() {
            let valid = over.chat.as_ref().is_some_and(|chat| self.chat_origin(&chat.origin.key).as_ref() == Some(&chat.origin)
                && chat.first_target.as_ref().is_some_and(|(id, visit)| over.target.as_ref() == Some(id)
                    && matches!(self.chat_drop_target(id), Some(crate::references::ChatDrop::Local(now)) if &now == visit)));
            if !valid { self.dnd.set_operation(NONE); return; }
        }
        if let Some((id, (x, y))) = over.target.and_then(|id| self.surfaces.point_in(&id, over.at.0, over.at.1).map(|p| (id, p))) {
            self.dnd.dropped_on = Some(id.clone());
            self.helper.send(&ToHelper::Drag { id, phase: "drop", x, y, data: None, modifiers: over.modifiers });
        }
        self.dnd.set_operation(NONE);
    }

    /// What the page under the drag decided.
    pub(crate) fn drop_effect(&mut self, id: &str, effect: &str) {
        let Some(over) = self.dnd.over.as_ref() else { return };
        if over.target.as_deref() == Some(id) {
            self.dnd.set_operation(operation(effect, over.mask));
        }
    }

    /// A promised image's file is written, or is not.
    pub(crate) fn drag_saved(&mut self, path: &str, ok: bool) {
        if let Some(done) = self.dnd.saving.remove(path) {
            done.finish(ok);
        }
    }

    /// A page started a drag: carried natively if the person is still pressing in it;
    /// else the page hears at once that it ended.
    pub(crate) fn page_drag(&mut self, id: String, mut data: DragData, at: [f32; 2], image: Option<DragImage>, cx: &mut Context<Self>) {
        // An artifact is carried only from one of this Mac's own pages (Artefatti v3).
        if !self.local_app_page(&id) {
            data.items.retain(|item| item.mime_type != ARTIFACT_TYPE);
        }
        let started = (|| {
            if !self.pointer_surface.as_ref().is_some_and(|(page, generation)| page == &id && self.surfaces.generation(page) == Some(*generation)) {
                return false;
            }
            let Some(place) = self.surfaces.placed(&id) else { return false };
            // From the page's units to the view's points, which the drag's image is placed in.
            let (ox, oy) = place.origin();
            let (z, units) = (self.surfaces.zoom(), if self.surfaces.is_page(&id) { 1. } else { self.surfaces.zoom() });
            let window = |x: f32, y: f32| ((ox + x / units * place.scale) * z, (oy + y / units * place.scale) * z);
            let pictured = image.as_ref().map(|image| (unsafe { picture_from(&image.path) }, image.rect)).filter(|(p, _)| !p.is_null());
            let _ = std::fs::remove_file(image.as_ref().map(|i| i.path.as_str()).unwrap_or_default());
            let (picture, frame) = match pictured {
                Some((picture, [x, y, w, h])) => {
                    let (x, y) = window(x, y);
                    (picture, (x, y, w / units * place.scale * z, h / units * place.scale * z))
                }
                None => {
                    let text = data.item("text/uri-list").and_then(|i| i.title.clone().or_else(|| first_url(&i.data).map(String::from)));
                    let text = text.or_else(|| data.item("text/plain").map(|i| i.data.clone())).unwrap_or_default();
                    let (picture, (w, h)) = unsafe { label(text.lines().next().unwrap_or_default()) };
                    let (x, y) = window(at[0], at[1]);
                    (picture, (x + 6., y + 6., w, h))
                }
            };
            self.dnd.begin(&data, Some(&id), picture, frame, Source::Surface(id.clone()))
        })();
        if started {
            self.pointer_surface = None;
        } else {
            self.helper.send(&ToHelper::DragEnd { id, dropped: false });
        }
        cx.notify();
    }

    /// The pointer moved, anywhere in the window (`follow`): after a press in the chrome, past
    /// `ARM` it becomes a native drag of what was pressed, from where the pointer is now.
    pub(crate) fn press_moved(&mut self, event: &MouseMoveEvent, cx: &mut Context<Self>) {
        let held = event.pressed_button == Some(gpui::MouseButton::Left);
        if let Some(Pull::Begin(press)) = self.dnd.pull(event.position, held, crate::shell::let_go_unheard(event)) {
            self.begin_press(press, event.position, cx);
        }
    }

    /// The button let go: a press in the chrome that did not become a drag is over (its click,
    /// if any, is the pressed element's own).
    pub(crate) fn press_released(&mut self, _: &mut Context<Self>) {
        self.dnd.press = None;
    }

    /// A press past its arming distance: its native drag, picture under the pointer at `at`.
    /// Either way the press is spent (`Dnd::pull` took it): a drag that does not begin leaves
    /// nothing armed, and the release is the pressed element's ordinary click.
    fn begin_press(&mut self, press: Press, at: Point<Pixels>, cx: &mut Context<Self>) -> Begun {
        if let Source::Chat(origin) = &press.source
            && self.chat_origin(&origin.key).as_ref() != Some(origin) { return Begun::Withdrawn; }
        let chat = matches!(press.source, Source::Chat(_));
        let (picture, (w, h)) = unsafe { label(&press.label) };
        let z = self.surfaces.zoom();
        let (x, y) = (f32::from(at.x) * z, f32::from(at.y) * z);
        if !self.dnd.begin(&press.data, None, picture, (x - 12., y - h / 2., w, h), press.source) {
            return Begun::Declined;
        }
        // A row's card goes as its drag starts, as the web build's rows remove theirs.
        if chat {
            self.sidebar.cards.remove(cx);
        }
        cx.notify();
        Begun::Dragging
    }

    /// A chat's row pressed: dragged, it carries the chat as the web build's rows do.
    fn chat_origin(&self, key: &crate::front::ChatKey) -> Option<ChatOrigin> {
        let authority = if let Some(pin) = key.computer().pin() {
            let entry = self.paired_entry(pin)?;
            if !self.computer_reachable_now(pin) || !entry.rows.iter().any(|c| c.id == key.id()) { return None; }
            Some((entry.attachment(), crate::paired::readable(entry)?))
        } else {
            self.model.as_ref()?.state.conversation(key.id())?;
            None
        };
        Some(ChatOrigin { key:key.clone(), authority })
    }

    pub(crate) fn press_chat(&mut self, key: &crate::front::ChatKey, title: &str, at: Point<Pixels>) {
        let Some(origin) = self.chat_origin(key) else { return };
        let computer = key.computer().pin().and_then(|p| self.paired_entry(p).map(|e| (p.clone(),e.name.clone())));
        let reference = crate::references::Reference { id:key.id().into(), title:title.into(), computer };
        let chat = reference.wire().to_string();
        let data = DragData { items: vec![DragItem { mime_type: CHAT_TYPE.into(), data: chat, title: None, base_url: None }], files: vec![], drag_operations_mask: COPY as i64 };
        self.dnd.press = Some(Press { source: Source::Chat(origin), label:title.into(), data, at });
    }

    /// A browser tab pulled out of the strip, the button still down: a native drag of its
    /// page's address. False for a tab with no address, which stays the strip's to move.
    pub(crate) fn tab_out(&mut self, tab: &str, at: (f32, f32), cx: &mut Context<Self>) -> bool {
        let Some(tab) = self.model.as_ref().and_then(|m| m.workspace.as_ref()).and_then(|w| w.tabs.iter().find(|t| t.id == tab)).cloned() else { return false };
        let page = self.pages.get(&format!("tab:{}", tab.id)).cloned().unwrap_or_default();
        let url = Some(page.url).filter(|u| !u.is_empty()).or_else(|| tab.browser.as_ref().and_then(|b| b.url.clone()));
        let Some(url) = url.filter(|u| !u.starts_with("about:")) else { return false };
        let title = [page.title, tab.title.clone()].into_iter().find(|t| !t.is_empty()).unwrap_or_else(|| url.clone());
        let data = DragData {
            items: vec![DragItem { mime_type: "text/uri-list".into(), data: url, title: Some(title.clone()), base_url: None }],
            files: vec![],
            drag_operations_mask: (COPY | LINK) as i64,
        };
        let (picture, (w, h)) = unsafe { label(&title) };
        let z = self.surfaces.zoom();
        let started = self.dnd.begin(&data, None, picture, (at.0 * z - 12., at.1 * z - h / 2., w, h), Source::Tab(tab.id.clone()));
        cx.notify();
        started
    }
}

/// A press in the chrome followed by the window, not by what was pressed: GPUI tells an
/// element's own `on_mouse_move` only while the pointer is over it, so a pull that left a row in
/// its first move (a flick to a composer, a pull down past its edge) was never heard there and
/// the drag never began, unless the pointer was held and moved slowly first. Heard in the
/// Capture phase, before anything under the pointer and taking nothing from it, wherever the
/// pointer is, in the window or past its edge; drawn every frame, so a press and a flick quicker
/// than a frame are both heard, as the tab strip's own following (panel/strip.rs).
pub(crate) fn follow<V: 'static>(view: gpui::WeakEntity<V>, moved: fn(&mut V, &MouseMoveEvent, &mut Context<V>), released: fn(&mut V, &mut Context<V>)) -> gpui::AnyElement {
    use gpui::{DispatchPhase, IntoElement, MouseUpEvent, Styled};
    gpui::canvas(
        |_, _, _| (),
        move |_, _, window: &mut Window, _| {
            let on_move = view.clone();
            window.on_mouse_event(move |e: &MouseMoveEvent, phase, _, cx| {
                if phase == DispatchPhase::Capture {
                    let _ = on_move.update(cx, |v, cx| moved(v, e, cx));
                }
            });
            let on_up = view.clone();
            window.on_mouse_event(move |e: &MouseUpEvent, phase, _, cx| {
                if phase == DispatchPhase::Capture && e.button == gpui::MouseButton::Left {
                    let _ = on_up.update(cx, |v, cx| released(v, cx));
                }
            });
        },
    )
    .absolute()
    .size_0()
    .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{point, px};

    fn press(x: f32, y: f32) -> Press {
        Press { source: Source::Tab("t".into()), label: "Una chat".into(), data: DragData { items: vec![], files: vec![], drag_operations_mask: COPY as i64 }, at: point(px(x), px(y)) }
    }

    #[test]
    fn a_press_is_a_drag_past_four_points_however_far_its_first_move_goes() {
        let mut dnd = Dnd::default();
        assert!(dnd.pull(point(px(500.), px(500.)), true, false).is_none(), "no press: nothing");
        // A slow pull: still a press up to the fourth point, then its drag.
        dnd.press = Some(press(100., 100.));
        for x in [101., 102., 103.] {
            assert!(matches!(dnd.pull(point(px(x), px(100.)), true, false), Some(Pull::Short)));
        }
        assert!(matches!(dnd.pull(point(px(104.), px(100.)), true, false), Some(Pull::Begin(p)) if p.label == "Una chat"));
        assert!(dnd.press.is_none(), "taken: one drag per press");
        // A flick: one move far past the row, the drag at once.
        dnd.press = Some(press(100., 100.));
        assert!(matches!(dnd.pull(point(px(700.), px(420.)), true, false), Some(Pull::Begin(_))));
        // A move that only says the pointer went away keeps the press; one that says the button
        // was let go unheard forgets it.
        dnd.press = Some(press(100., 100.));
        assert!(dnd.pull(Window::POINTER_AWAY, false, false).is_none() && dnd.press.is_some());
        assert!(dnd.pull(point(px(300.), px(100.)), false, true).is_none() && dnd.press.is_none());
    }

    /// A row as the sidebar's are wired: a press sets the press, a click is counted; followed by
    /// the window (`follow`), or, as before 1 Dec 2026, only by the row's own mouse moves.
    /// `declined`: AppKit starts no session for its drag (`Begun::Declined`).
    struct Rows {
        dnd: Dnd,
        began: Vec<(f32, f32)>,
        clicks: usize,
        followed: bool,
        declined: bool,
    }

    impl Rows {
        fn moved(&mut self, e: &MouseMoveEvent, _: &mut Context<Self>) {
            if let Some(Pull::Begin(_)) = self.dnd.pull(e.position, e.pressed_button == Some(gpui::MouseButton::Left), false)
                && !self.declined
            {
                self.began.push((f32::from(e.position.x), f32::from(e.position.y)));
            }
        }

        fn released(&mut self, _: &mut Context<Self>) {
            self.dnd.press = None;
        }
    }

    impl gpui::Render for Rows {
        fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl gpui::IntoElement {
            use gpui::{InteractiveElement, ParentElement, StatefulInteractiveElement, Styled, div, prelude::FluentBuilder};
            let row = div()
                .id("row")
                .absolute()
                .left(px(10.))
                .top(px(100.))
                .w(px(280.))
                .h(px(37.))
                .on_mouse_down(gpui::MouseButton::Left, cx.listener(|this, e: &gpui::MouseDownEvent, _, _| {
                    this.dnd.press = Some(press(f32::from(e.position.x), f32::from(e.position.y)));
                }))
                .on_click(cx.listener(|this, _, _, _| this.clicks += 1))
                .when(!self.followed, |d| d.on_mouse_move(cx.listener(|this, e: &MouseMoveEvent, _, cx| this.moved(e, cx))));
            div().size_full().child(row).when(self.followed, |d| d.child(follow(cx.entity().downgrade(), Rows::moved, Rows::released)))
        }
    }

    fn rows(followed: bool, gesture: impl Fn(&mut gpui::VisualTestContext)) -> (Vec<(f32, f32)>, usize, bool) {
        rows_declined(followed, false, gesture)
    }

    fn rows_declined(followed: bool, declined: bool, gesture: impl Fn(&mut gpui::VisualTestContext)) -> (Vec<(f32, f32)>, usize, bool) {
        let mut app = gpui::TestAppContext::single();
        let (view, cx) = app.add_window_view(|_, _| Rows { dnd: Dnd::default(), began: vec![], clicks: 0, followed, declined });
        cx.run_until_parked();
        gesture(cx);
        view.update(cx, |rows, _| (std::mem::take(&mut rows.began), rows.clicks, rows.dnd.press.is_some()))
    }

    #[test]
    fn a_pull_that_leaves_the_row_at_once_begins_its_drag_as_a_slow_one_does_and_a_click_stays_a_click() {
        use gpui::{Modifiers, MouseButton::Left};
        let at = |x: f32, y: f32| point(px(x), px(y));
        let none = Modifiers::default();
        // A flick toward a composer: its first move is already far out of the row.
        let flick = |cx: &mut gpui::VisualTestContext| {
            cx.simulate_mouse_move(at(150., 118.), None, none);
            cx.simulate_mouse_down(at(150., 118.), Left, none);
            cx.simulate_mouse_move(at(700., 420.), Left, none);
            cx.simulate_mouse_up(at(700., 420.), Left, none);
        };
        assert_eq!(rows(true, flick), (vec![(700., 420.)], 0, false), "followed by the window: the drag begins where the pointer is, and its release is no click");
        // The row's own moves never heard it (the hold the owner had to make first), and its
        // press was left behind for the next row a held pointer crossed.
        assert_eq!(rows(false, flick), (vec![], 0, true));
        // A pull down out of the row in one move, then along: the drag begins on that first move.
        let down = |cx: &mut gpui::VisualTestContext| {
            cx.simulate_mouse_move(at(150., 118.), None, none);
            cx.simulate_mouse_down(at(150., 118.), Left, none);
            cx.simulate_mouse_move(at(150., 143.), Left, none);
            cx.simulate_mouse_move(at(550., 143.), Left, none);
        };
        assert_eq!(rows(true, down).0, [(150., 143.)]);
        assert!(rows(false, down).0.is_empty());
        // A slow pull within the row: at the fourth point, either way.
        let slow = |cx: &mut gpui::VisualTestContext| {
            cx.simulate_mouse_move(at(150., 118.), None, none);
            cx.simulate_mouse_down(at(150., 118.), Left, none);
            for x in 1..=6 {
                cx.simulate_mouse_move(at(150. + x as f32, 118.), Left, none);
            }
        };
        assert_eq!(rows(true, slow).0, [(154., 118.)]);
        assert_eq!(rows(false, slow).0, [(154., 118.)]);
        // A click: the row's own, no drag, nothing left pressed.
        let click = |cx: &mut gpui::VisualTestContext| {
            cx.simulate_mouse_move(at(150., 118.), None, none);
            cx.simulate_mouse_down(at(150., 118.), Left, none);
            cx.simulate_mouse_move(at(152., 119.), Left, none);
            cx.simulate_mouse_up(at(152., 119.), Left, none);
        };
        assert_eq!(rows(true, click), (vec![], 1, false));
        // A drag AppKit declines (no session): the press is spent all the same, and its release
        // on the row is the row's ordinary click.
        let pulled = |cx: &mut gpui::VisualTestContext| {
            cx.simulate_mouse_move(at(150., 118.), None, none);
            cx.simulate_mouse_down(at(150., 118.), Left, none);
            cx.simulate_mouse_move(at(170., 120.), Left, none);
            cx.simulate_mouse_up(at(170., 120.), Left, none);
        };
        assert_eq!(rows_declined(true, true, pulled), (vec![], 1, false));
    }

    #[test]
    fn a_press_whose_row_is_withdrawn_meanwhile_begins_no_drag() {
        use crate::front::ChatKey;
        use gpui::AppContext;
        use serde_json::json;
        let (helper, _wire) = crate::helper::Helper::piped();
        let mut app = gpui::TestAppContext::single();
        let shell = app.new(|cx| Shell::new(helper, cx));
        shell.update(&mut app, |s, cx| {
            let row = json!({"id":"c1","title":"Una chat","cwd":"/w","provider":"codex","state":"idle","updatedAt":1,"waiting":false});
            let mut model = crate::model::Model::new("http://127.0.0.1:1", "test").unwrap();
            model.state.bootstrap(model.state.since(), serde_json::from_value(json!({"conversations":[row],"approvals":[],"defaultCwd":"/w","providers":[]})).unwrap());
            s.model = Some(model);
            let key = ChatKey::here("c1").unwrap();
            let far = point(px(700.), px(420.));
            s.press_chat(&key, "Una chat", point(px(100.), px(118.)));
            let Some(Pull::Begin(press)) = s.dnd.pull(far, true, false) else { panic!("past four points") };
            // Its row is there, so its drag is asked for; a test has no window for AppKit to start
            // a session in, and says so, rather than a drag.
            assert_eq!(s.begin_press(press, far, cx), Begun::Declined);
            assert!(s.dnd.press.is_none(), "spent: nothing left armed");
            s.press_chat(&key, "Una chat", point(px(100.), px(118.)));
            let model = s.model.as_mut().unwrap();
            model.state.bootstrap(model.state.since(), serde_json::from_value(json!({"conversations":[],"approvals":[],"defaultCwd":"/w","providers":[]})).unwrap());
            let Some(Pull::Begin(press)) = s.dnd.pull(far, true, false) else { panic!("past four points") };
            assert_eq!(s.begin_press(press, far, cx), Begun::Withdrawn, "no drag of what is no longer there");
            assert!(s.dnd.press.is_none());
        });
    }

    #[test]
    fn a_chat_drop_uses_its_exposed_local_composer_and_explains_a_paired_refusal() {
        if crate::composer::host::ran_with_web_composer() { return; }
        use crate::broker::{Broker, Said, protocol::FromBroker, supervisor::fake};
        use crate::front::{ChatKey, Computer, Front, Pin};
        use crate::helper::Helper;
        use crate::protocol::SurfaceQuery;
        use gpui::AppContext;
        use serde_json::{Value,json};
        use std::io::Read;
        let pin = Pin::new(&"K".repeat(43)).unwrap();
        let key = ChatKey::new(Computer::Paired(pin.clone()),"same").unwrap();
        let row = json!({"id":"same","title":"Same","cwd":"/w","provider":"codex","state":"idle","updatedAt":1,"waiting":false});
        let (helper, mut wire) = Helper::piped();
        let mut app = gpui::TestAppContext::single();
        let shell = app.new(|cx| Shell::new(helper,cx));
        shell.update(&mut app, |s,cx| {
            let (launch,_) = fake::launch(&std::env::temp_dir(),String::new(),None);
            let (mut broker,_mail) = Broker::new(launch);
            broker.hear(Said::Attached { attachment:1 });
            for value in [
                json!({"type":"computers","list":[{"computer":pin.as_str(),"name":"Studio","incarnation":"1:2:3","status":{"reach":{"state":"reachable"},"access":{"state":"ok"},"version":{"state":"same","here":"1"}}}]}),
                json!({"type":"catalog","computer":pin.as_str(),"incarnation":"1:2:3","generation":{"start":"00112233aabbccdd","n":1},"live":true,"total":1,"rows":[row.clone()]}),
            ] { broker.hear(Said::Frame { attachment:1,frame:FromBroker::parse(&value.to_string()).unwrap() }); }
            s.broker = Some(broker);
            let mut model = crate::model::Model::new("http://127.0.0.1:1","test").unwrap();
            model.state.bootstrap(model.state.since(),serde_json::from_value(json!({"conversations":[row],"approvals":[],"defaultCwd":"/w","providers":[]})).unwrap());
            s.model = Some(model);
            s.column.on = true;
            s.current = Front::here("same").unwrap();
            let page = crate::column::COMPOSER;
            s.surfaces.test_open(&s.helper,page,SurfaceQuery::Composer);
            s.press_chat(&key,"Title",gpui::point(gpui::px(0.),gpui::px(0.)));
            let press = s.dnd.press.take().unwrap();
            let Source::Chat(origin) = press.source else { panic!("the drawn row owns the drag") };
            let reference:Value = serde_json::from_str(&press.data.item(CHAT_TYPE).unwrap().data).unwrap();
            assert_eq!(reference,json!({"id":"same","title":"Title","computer":{"pin":pin.as_str(),"name":"Studio"}}));
            let Some(crate::references::ChatDrop::Local(visit)) = s.chat_drop_target(page) else { panic!("exposed local composer") };
            let over = || Over { image:None, chat:Some(ChatDrag { origin:origin.clone(), first_target:Some((page.into(),visit.clone())) }),
                target:Some(page.into()), at:(0.,0.), mask:COPY, modifiers:0, data:press.data.clone() };
            s.dnd.over = Some(over());
            s.drag_drop(cx);
            assert_eq!(s.dnd.dropped_on.take().as_deref(),Some(page));
            s.dnd.over = Some(over());
            s.references.navigation += 1;
            s.drag_drop(cx);
            assert!(s.dnd.dropped_on.is_none());
            s.current = Front::Chat(key.clone());
            assert!(s.chat_drop_target(page).is_none());
            assert!(s.chat_drop_target(&crate::computer_helpers::page_of(&pin)).is_none());
            let remote_page = crate::computer_helpers::page_of(&pin);
            let (helper, mut remote_wire) = Helper::piped();
            let remote = std::sync::Arc::new(helper);
            s.computers.starter = Some(crate::computer_helpers::Starter {
                pieces: crate::helper::Pieces { app: Default::default(), electron: Default::default(), packaged: false },
                switches: vec![], environment: Default::default()
            });
            s.computers.live.insert(pin.clone(), crate::computer_helpers::tests::live(&pin, &remote));
            s.column.computers.insert(pin.clone(), Default::default());
            s.helper.hold_page(&remote_page, remote);
            s.surfaces.test_open(&s.helper, &remote_page, SurfaceQuery::Composer);
            assert_eq!(s.surface_at(0.5, 0.5).as_deref(), Some(remote_page.as_str()));
            let (events, _receiver) = unbounded();
            let shared = Rc::new(Shared { operation: Cell::new(NONE), mask: Cell::new(COPY), events });
            s.dnd.shared = Some(shared.clone());
            s.dnd.source = Some(Source::Chat(origin.clone()));
            s.drag_event(Event::Enter { carried: Some(Carried { from: None, data: press.data.clone() }),
                offered: Default::default(), at: (0.5, 0.5), mask: COPY, modifiers: 0, own: true }, cx);
            let fixture: Value = serde_json::from_str(include_str!("../../../packages/contracts/src/fixtures/chat-drop.json")).unwrap();
            assert_eq!(shared.operation.get(), operation(fixture["remote"]["operation"].as_str().unwrap(), COPY));
            assert_eq!(s.sidebar.notice.as_ref().map(|(_, words)| words.as_str()), fixture["remote"]["words"].as_str(),
                "AppKit can omit the drop for NONE, so the refusal must already be visible on entry");
            s.drop_effect(&remote_page, "copy");
            assert_eq!(shared.operation.get(), NONE);
            s.drag_event(Event::Drop { at: (0.5, 0.5), modifiers: 0 }, cx);
            assert!(s.dnd.dropped_on.is_none());
            remote_wire.set_nonblocking(true).unwrap();
            let mut received = String::new();
            let _ = remote_wire.read_to_string(&mut received);
            assert!(!received.lines().any(|line| serde_json::from_str::<Value>(line).unwrap()["type"] == "surface.drag"));
            wire.set_nonblocking(true).unwrap();
            let mut logs = String::new();
            let _ = wire.read_to_string(&mut logs);
            let drops = logs.lines().map(|line| serde_json::from_str::<Value>(line).unwrap()).filter(|m| m["phase"]=="drop").count();
            assert_eq!(drops,1);
        });
        app.quit();
    }

    fn item(mime_type: &str, data: &str) -> DragItem {
        DragItem { mime_type: mime_type.into(), data: data.into(), title: None, base_url: None }
    }

    /// Artefatti v3: what a drag's artifact reads as, by the contracts' schema.
    #[test]
    fn an_artifact_drag_reads_only_a_valid_reference() {
        let drag = |data: &str| DragData { items: vec![item("chromium/x-web-custom-data", "…"), item(ARTIFACT_TYPE, data)], files: vec![], drag_operations_mask: COPY as i64 };
        assert_eq!(ARTIFACT_TYPE, "application/x-cadrega-artifact");
        let canvas = "00000000-0000-4000-8000-000000000006";
        for (json, key) in [
            (r#"{"kind":"page","id":"p1","title":"Note"}"#.to_string(), "page:p1".to_string()),
            (format!(r#"{{"kind":"canvas","id":"{canvas}","title":"Tavole"}}"#), format!("canvas:{canvas}")),
            (format!(r#"{{"kind":"canvas","id":"{canvas}","title":"Tavole","pageId":"p","boardId":"b","boardTitle":"Hero"}}"#), format!("canvas:{canvas}:p:b")),
            (format!(r#"{{"kind":"widget","conversationId":"c","itemId":"i","title":"W","sha256":"{}"}}"#, "a".repeat(64)), "widget:c:i".to_string()),
            (r#"{"kind":"media","id":"m1","name":"foto.png","mimeType":"image/png"}"#.to_string(), "media:m1".to_string()),
        ] {
            assert_eq!(artifact_of(&drag(&json)).map(|a| a.key()), Some(key), "{json}");
        }
        for bad in [r#"{"kind":"page","id":"p1""#, r#"{"kind":"folder","id":"x","title":"T"}"#, r#"{"kind":"page","title":"T"}"#, r#"{"kind":"canvas","id":"x","title":"T"}"#, "", "[]"] {
            assert!(artifact_of(&drag(bad)).is_none(), "{bad}");
        }
        assert!(artifact_of(&DragData { items: vec![item("text/plain", "x")], files: vec![], drag_operations_mask: 1 }).is_none());
    }

    /// Artefatti v3: an artifact comes in only with the drag session this window began, from one of
    /// this Mac's own pages. Another app may write the shell's pasteboard type naming a page that
    /// is open here ("chat:new", which another Cadrega's Artefatti page also is): without AppKit's
    /// word that the session is this window's own, and the reference kept when it began, the
    /// type is dropped. Another Computer's page is never a source, whatever it carries.
    #[test]
    fn an_artifact_comes_in_only_with_a_session_this_window_began() {
        use crate::helper::Helper;
        use crate::protocol::SurfaceQuery;
        use gpui::AppContext;
        let page = |id: &str| r#"{"kind":"page","id":"ID","title":"Note"}"#.replace("ID", id);
        let drag = |payload: &str| DragData { items: vec![item("text/plain", "x"), item(ARTIFACT_TYPE, payload)], files: vec![], drag_operations_mask: COPY as i64 };
        let ours = drag(&page("p1"));
        let (helper, _wire) = Helper::piped();
        let mut app = gpui::TestAppContext::single();
        let shell = app.new(|cx| Shell::new(helper, cx));
        shell.update(&mut app, |s, cx| {
            s.surfaces.test_open(&s.helper, "chat:new", SurfaceQuery::Chat { conversation: "new".into() });
            let carried = |from: &str, data: &DragData| Carried { from: Some(from.into()), data: data.clone() };
            let kept = |s: &Shell, from: &str, data: &DragData, own: bool| s.from_the_apps_pages(carried(from, data), own).item(ARTIFACT_TYPE).is_some();
            // Another app's drag naming a page open here, with no session of ours: dropped, the rest kept.
            assert!(!kept(s, "chat:new", &ours, false));
            assert_eq!(s.from_the_apps_pages(carried("chat:new", &ours), false).item("text/plain").map(|i| i.data.as_str()), Some("x"));
            // Ours, begun here: it comes in. The same words from another app while it goes: not.
            s.dnd.began(&Source::Surface("chat:new".into()), &ours);
            assert!(kept(s, "chat:new", &ours, true));
            assert!(!kept(s, "chat:new", &ours, false), "a replay of our pasteboard by another app");
            assert!(!kept(s, "chat:new", &drag(&page("p2")), true), "another reference than the one begun");
            assert!(!kept(s, "overlay", &ours, true), "another page than the one it began from");
            // The session over, nothing of it is kept.
            s.drag_event(Event::Ended { operation: COPY }, cx);
            assert!(!kept(s, "chat:new", &ours, true));
            // Another Computer's composer page here: never a source, neither at the start nor on entry.
            let paired = crate::computer_helpers::page_of(&crate::front::Pin::new(&"K".repeat(43)).unwrap());
            let (other, _other_wire) = Helper::piped();
            s.helper.hold_page(&paired, std::sync::Arc::new(other));
            s.surfaces.test_open(&s.helper, &paired, SurfaceQuery::Composer);
            assert!(s.surfaces.is_page(&paired) && !s.local_app_page(&paired) && s.local_app_page("chat:new"));
            s.dnd.began(&Source::Surface(paired.clone()), &ours);
            assert!(!kept(s, &paired, &ours, true));
            for routed in ["tab@KKKK/chat/x", "activity@KKKK/chat/x", "bot-create@KKKK"] {
                assert!(!s.local_app_page(routed), "{routed}");
            }
        });
        app.quit();
    }

    /// Artefatti v3: an artifact dragged over the pages goes, as a chat does, only to the page of
    /// this Mac's chat in front; over another Computer's composer it is refused on entry, in the
    /// chat drag's words, and nothing of it reaches that page.
    #[test]
    fn an_artifact_drop_reaches_a_local_composer_page_and_never_a_paired_one() {
        if crate::composer::host::ran_with_web_composer() { return; }
        use crate::broker::{Broker, Said, protocol::FromBroker, supervisor::fake};
        use crate::front::{ChatKey, Computer, Front, Pin};
        use crate::helper::Helper;
        use crate::protocol::SurfaceQuery;
        use gpui::AppContext;
        use serde_json::{Value, json};
        use std::io::Read;
        let pin = Pin::new(&"K".repeat(43)).unwrap();
        let key = ChatKey::new(Computer::Paired(pin.clone()), "same").unwrap();
        let row = json!({"id":"same","title":"Same","cwd":"/w","provider":"codex","state":"idle","updatedAt":1,"waiting":false});
        let artifact = DragData { items: vec![item(ARTIFACT_TYPE, r#"{"kind":"page","id":"p1","title":"Note"}"#)], files: vec![], drag_operations_mask: COPY as i64 };
        let (helper, mut wire) = Helper::piped();
        let mut app = gpui::TestAppContext::single();
        let shell = app.new(|cx| Shell::new(helper, cx));
        shell.update(&mut app, |s, cx| {
            let (launch, _) = fake::launch(&std::env::temp_dir(), String::new(), None);
            let (mut broker, _mail) = Broker::new(launch);
            broker.hear(Said::Attached { attachment: 1 });
            for value in [
                json!({"type":"computers","list":[{"computer":pin.as_str(),"name":"Studio","incarnation":"1:2:3","status":{"reach":{"state":"reachable"},"access":{"state":"ok"},"version":{"state":"same","here":"1"}}}]}),
                json!({"type":"catalog","computer":pin.as_str(),"incarnation":"1:2:3","generation":{"start":"00112233aabbccdd","n":1},"live":true,"total":1,"rows":[row.clone()]}),
            ] { broker.hear(Said::Frame { attachment: 1, frame: FromBroker::parse(&value.to_string()).unwrap() }); }
            s.broker = Some(broker);
            let mut model = crate::model::Model::new("http://127.0.0.1:1", "test").unwrap();
            model.state.bootstrap(model.state.since(), serde_json::from_value(json!({"conversations":[row],"approvals":[],"defaultCwd":"/w","providers":[]})).unwrap());
            s.model = Some(model);
            s.column.on = true;
            s.current = Front::here("same").unwrap();
            let page = crate::column::COMPOSER;
            s.surfaces.test_open(&s.helper, page, SurfaceQuery::Composer);
            assert!(matches!(s.chat_drop_target(page), Some(crate::references::ChatDrop::Local(_))));
            // The gallery an artifact is dragged from: one of the app's pages. A site in a browser
            // tab may write the type too: its drag comes in without it.
            s.surfaces.test_open(&s.helper, "tab:gallery", SurfaceQuery::Tab { tab: "gallery".into(), conversation: "same".into() });
            s.surfaces.open_browser(&s.helper, "browser:site", "site", "same", None, (1., 1.));
            assert!(s.surfaces.is_page("tab:gallery") && !s.surfaces.is_page("browser:site"));
            s.dnd.began(&Source::Surface("browser:site".into()), &artifact);
            let from_site = s.from_the_apps_pages(Carried { from: Some("browser:site".into()), data: artifact.clone() }, true);
            assert!(from_site.item(ARTIFACT_TYPE).is_none(), "a site names nothing of this Mac's");
            s.dnd.began(&Source::Surface("tab:gallery".into()), &artifact);
            assert!(s.from_the_apps_pages(Carried { from: None, data: artifact.clone() }, true).item(ARTIFACT_TYPE).is_none());
            assert_eq!(s.from_the_apps_pages(Carried { from: Some("tab:gallery".into()), data: artifact.clone() }, true), artifact);
            // This Mac's composer page: the drop is its own to take.
            s.dnd.over = Some(Over { image: None, chat: None, target: Some(page.into()), at: (0., 0.), mask: COPY, modifiers: 0, data: artifact.clone() });
            s.drag_drop(cx);
            assert_eq!(s.dnd.dropped_on.take().as_deref(), Some(page));
            // A page that is not a chat's of this Mac's takes none.
            s.dnd.over = Some(Over { image: None, chat: None, target: Some("tab:elsewhere".into()), at: (0., 0.), mask: COPY, modifiers: 0, data: artifact.clone() });
            s.drag_drop(cx);
            assert!(s.dnd.dropped_on.is_none());
            // Another Computer's chat in front, its composer page under the drag.
            s.current = Front::Chat(key.clone());
            let remote_page = crate::computer_helpers::page_of(&pin);
            let (helper, mut remote_wire) = Helper::piped();
            let remote = std::sync::Arc::new(helper);
            s.computers.starter = Some(crate::computer_helpers::Starter {
                pieces: crate::helper::Pieces { app: Default::default(), electron: Default::default(), packaged: false },
                switches: vec![], environment: Default::default()
            });
            s.computers.live.insert(pin.clone(), crate::computer_helpers::tests::live(&pin, &remote));
            s.column.computers.insert(pin.clone(), Default::default());
            s.helper.hold_page(&remote_page, remote);
            s.surfaces.test_open(&s.helper, &remote_page, SurfaceQuery::Composer);
            assert_eq!(s.surface_at(0.5, 0.5).as_deref(), Some(remote_page.as_str()));
            let (events, _receiver) = unbounded();
            let shared = Rc::new(Shared { operation: Cell::new(NONE), mask: Cell::new(COPY), events });
            s.dnd.shared = Some(shared.clone());
            s.drag_event(Event::Enter { carried: Some(Carried { from: Some("tab:gallery".into()), data: artifact.clone() }), offered: Default::default(), at: (0.5, 0.5), mask: COPY, modifiers: 0, own: true }, cx);
            assert_eq!(shared.operation.get(), NONE);
            assert_eq!(s.sidebar.notice.as_ref().map(|(_, words)| words.as_str()), Some(crate::composer::state::ARTIFACTS_HERE_ONLY));
            s.drop_effect(&remote_page, "copy");
            assert_eq!(shared.operation.get(), NONE);
            s.drag_event(Event::Drop { at: (0.5, 0.5), modifiers: 0 }, cx);
            assert!(s.dnd.dropped_on.is_none());
            remote_wire.set_nonblocking(true).unwrap();
            let mut received = String::new();
            let _ = remote_wire.read_to_string(&mut received);
            assert!(!received.lines().any(|line| serde_json::from_str::<Value>(line).unwrap()["type"] == "surface.drag"), "{received}");
            wire.set_nonblocking(true).unwrap();
            let mut logs = String::new();
            let _ = wire.read_to_string(&mut logs);
            let drops = logs.lines().map(|line| serde_json::from_str::<Value>(line).unwrap()).filter(|m| m["phase"] == "drop").count();
            assert_eq!(drops, 1, "the local page's drop only");
        });
        app.quit();
    }

    #[test]
    fn what_other_apps_offer() {
        let finder = Offered { files: vec!["/Users/a/b.txt".into()], text: Some("b.txt".into()), ..Default::default() };
        let data = data_from(finder, COPY | LINK | GENERIC | MOVE);
        assert_eq!(data.files, ["/Users/a/b.txt"]);
        assert!(data.items.is_empty(), "files come alone");
        assert_eq!(data.drag_operations_mask, 19);
        let safari = Offered { url: Some("https://example.com/".into()), title: Some("Example".into()), text: Some("https://example.com/".into()), ..Default::default() };
        let data = data_from(safari, COPY);
        assert_eq!(data.item("text/uri-list").unwrap().title.as_deref(), Some("Example"));
        assert_eq!(data.item("text/plain").unwrap().data, "https://example.com/");
        assert_eq!(data.drag_operations_mask, 1);
    }

    #[test]
    fn operations() {
        assert_eq!(appkit_mask(-1), COPY | LINK | GENERIC | MOVE);
        assert_eq!(appkit_mask(17), COPY | MOVE | GENERIC);
        assert_eq!(appkit_mask(1), COPY);
        assert_eq!(operation("copy", COPY | MOVE), COPY);
        assert_eq!(operation("move", COPY | GENERIC), GENERIC);
        assert_eq!(operation("link", COPY), NONE);
        assert_eq!(operation("none", COPY), NONE);
        assert_eq!(protocol_mask(GENERIC), MOVE as i64);
    }

    #[test]
    fn what_a_drag_writes_for_other_apps() {
        let mut link = item("text/uri-list", "# a comment\nhttps://example.com/x\n");
        link.title = Some("X".into());
        let data = DragData { items: vec![link, item("text/html", "<a href=x>X</a>")], files: vec![], drag_operations_mask: -1 };
        assert_eq!(
            writes(&data),
            [(URL, "https://example.com/x".to_string()), (URL_NAME, "X".to_string()), (TEXT, "https://example.com/x".to_string()), (HTML, "<a href=x>X</a>".to_string())]
        );
        let text = DragData { items: vec![item("text/plain", "ciao")], files: vec![], drag_operations_mask: 1 };
        assert_eq!(writes(&text), [(TEXT, "ciao".to_string())]);
        // A chat's own type is for this window alone.
        let chat = DragData { items: vec![item(CHAT_TYPE, "{}")], files: vec![], drag_operations_mask: 1 };
        assert!(writes(&chat).is_empty());
    }

    #[test]
    fn a_dragged_image_promises_its_file() {
        let image = |url: &str| DragData { items: vec![item("text/uri-list", url), item("text/html", "<img src=x>")], files: vec![], drag_operations_mask: -1 };
        assert_eq!(image_of(&image("https://a.b/c/photo.JPG?w=2")), Some(("https://a.b/c/photo.JPG?w=2".into(), "photo.jpg".into(), "public.jpeg")));
        assert_eq!(image_of(&image("data:image/png;base64,AAAA")).map(|i| (i.1, i.2)), Some(("image.png".into(), "public.png")));
        assert_eq!(image_of(&image("https://a.b/render")).map(|i| i.1), Some("render.png".into()));
        assert_eq!(image_of(&image("blob:https://a.b/1")), None);
        let link = DragData { items: vec![item("text/uri-list", "https://a.b/c.png"), item("text/html", "<a href=c.png>c</a>")], files: vec![], drag_operations_mask: -1 };
        assert_eq!(image_of(&link), None);
    }

    #[test]
    fn carried_drags_keep_their_items() {
        let data = DragData { items: vec![item(CHAT_TYPE, r#"{"id":"c1","title":"T"}"#), item("text/x-custom", "z")], files: vec![], drag_operations_mask: 17 };
        let carried = Carried { from: Some("chat:a".into()), data };
        let back: Carried = serde_json::from_str(&serde_json::to_string(&carried).unwrap()).unwrap();
        assert_eq!(back, carried);
    }
}

// The check (`--drop <path>`, main.rs).

/// What AppKit gives a destination about a drag, as the Finder's drag of one file would
/// give it: its pasteboard, where it is (window points from the bottom left), what it allows.
fn probe_class() -> &'static Class {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| unsafe {
        extern "C" fn location(this: &Object, _: Sel) -> NSPoint {
            unsafe { NSPoint::new(*this.get_ivar::<f64>("x"), *this.get_ivar::<f64>("y")) }
        }
        extern "C" fn pasteboard(this: &Object, _: Sel) -> id {
            unsafe { *this.get_ivar::<id>("pasteboard") }
        }
        extern "C" fn mask(_: &Object, _: Sel) -> u64 {
            COPY | LINK | GENERIC | MOVE
        }
        let mut decl = ClassDecl::new("CadregaDragProbe", class!(NSObject)).expect("CadregaDragProbe");
        decl.add_ivar::<f64>("x");
        decl.add_ivar::<f64>("y");
        decl.add_ivar::<id>("pasteboard");
        decl.add_method(sel!(draggingLocation), location as extern "C" fn(&Object, Sel) -> NSPoint);
        decl.add_method(sel!(draggingPasteboard), pasteboard as extern "C" fn(&Object, Sel) -> id);
        decl.add_method(sel!(draggingSourceOperationMask), mask as extern "C" fn(&Object, Sel) -> u64);
        decl.register();
    });
    Class::get("CadregaDragProbe").unwrap()
}

impl Shell {
    /// `--drop <path>`: a file dropped on the chat in front as the Finder would drop it,
    /// through the window's own drag view and AppKit's destination methods; everything but
    /// the person's hand and AppKit's choice of that view (checked apart, docs/shell.md). It
    /// moves from the chat's top to its middle, where the new chat's composer is, says the
    /// operation the page answered, and drops.
    pub fn drop_check(&mut self, path: String, window: &mut Window, cx: &mut Context<Self>) {
        cx.spawn_in(window, async move |this, cx| {
            let wait = |cx: &mut gpui::AsyncWindowContext, ms: u64| cx.background_executor().timer(std::time::Duration::from_millis(ms));
            wait(cx, 6000).await;
            let Ok((view, chat, z)) = this.update(cx, |shell, _| (shell.dnd.view as usize, shell.surfaces.placed(&shell.column_surface(&shell.current)), shell.surfaces.zoom())) else { return };
            let (view, Some(chat)) = (view as id, chat) else {
                println!("drop check: no chat surface in front");
                return;
            };
            let (sx, sy, sw, sh) = chat.shown();
            let (x, top, bottom) = ((sx + sw / 2.) * z, (sy + 60.) * z, (sy + sh / 2.) * z);
            let probe: id = unsafe {
                let board: id = msg_send![class!(NSPasteboard), pasteboardWithUniqueName];
                let _: i64 = msg_send![board, clearContents];
                let url: id = msg_send![class!(NSURL), fileURLWithPath: ns_string(&path)];
                let objects: id = msg_send![class!(NSArray), arrayWithObject: url];
                let _: BOOL = msg_send![board, writeObjects: objects];
                let probe: id = msg_send![probe_class(), new];
                (*probe).set_ivar::<id>("pasteboard", board);
                probe
            };
            let at = |y: f32| unsafe {
                let point: NSPoint = msg_send![view, convertPoint: NSPoint::new(x as f64, y as f64) toView: nil];
                (*probe).set_ivar::<f64>("x", point.x);
                (*probe).set_ivar::<f64>("y", point.y);
            };
            at(top);
            let entered: u64 = unsafe { msg_send![view, draggingEntered: probe] };
            let mut answered = entered;
            for i in 1..=12 {
                wait(cx, 40).await;
                at(top + (bottom - top) * i as f32 / 12.);
                answered = unsafe { msg_send![view, draggingUpdated: probe] };
            }
            // The page's answer to the last move comes back on the next.
            wait(cx, 400).await;
            answered = answered.max(unsafe { msg_send![view, draggingUpdated: probe] });
            let dropped: BOOL = unsafe {
                let _: BOOL = msg_send![view, prepareForDragOperation: probe];
                msg_send![view, performDragOperation: probe]
            };
            println!("drop check: {path} over the chat at ({x}, {bottom}): entered {entered}, the page answered {answered}, dropped {}", dropped == YES);
        })
        .detach();
    }
}

#[test]
fn finder_drag_changes_composer_without_rebinding_a_stale_socket_or_chat_reference() {
    let contact = |name, generation| (crate::composer::host::target(&crate::front::Front::here(name).unwrap()), Default::default(), generation);
    let a = contact("a", 1);
    let b = contact("b", 1);
    assert!(accepts_native_contact(Some(&a), Some(&b), false));
    assert!(!accepts_native_contact(Some(&a), Some(&b), true));
    assert!(!accepts_native_contact(Some(&a), Some(&contact("a", 2)), false));
}
