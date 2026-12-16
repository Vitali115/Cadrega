//! Native popovers: hover cards and menus in windows of their own, above the window and its
//! surfaces. A page's layers are composed over everything GPUI draws in the window, so a card
//! that reaches over the chat can only be another window: a panel that never takes the key
//! (GPUI's PopUp), clear where nothing is drawn, with the system's shadow following what is.
//!
//! One that takes the pointer covers its part of the window under it (`Window::set_covered`,
//! vendor/CADREGA.md): the pointer on it is away from the window, so nothing under it is
//! hovered through it and what was hovered stops being, as a page's menu covers what is under it.
use cocoa::base::{BOOL, NO, YES, id, nil};
use cocoa::foundation::{NSPoint, NSRect, NSSize};
use gpui::{
    AnyView, AnyWindowHandle, App, AppContext as _, Bounds, Context, Entity, IntoElement, InteractiveElement, ParentElement, Pixels, Render, Styled, Window,
    WindowBackgroundAppearance, WindowBounds, WindowKind, WindowOptions, div, point, px, size,
};
use objc::{class, msg_send, sel, sel_impl};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};

/// Where a popover goes: `at` in the parent window's logical pixels, its size, and whether
/// the pointer may use it (a card that only tells lets the pointer through to what is under
/// it). The popover is drawn at its parent's zoom.
#[derive(Clone, Copy)]
pub struct Place {
    pub at: (f32, f32),
    pub size: (f32, f32),
    pub interactive: bool,
    /// With the menus' glass, how far what is beneath it is blurred, in CSS pixels: its
    /// backdrop (glass.rs) under what it draws, which paints its tint (the theme's sheets).
    pub glass: Option<f32>,
}

/// Transparent shadow margin `[left, top, right, bottom]` around flat borderless popover cards
/// and menus (`open_card`), so GPUI paints the real CSS drop shadow while AppKit's system shadow
/// (and its bright WindowServer rim on macOS) stays off.
pub const CARD_PAD: [f32; 4] = [24., 10., 24., 34.];

/// Opens `view` as a popover over `parent`.
pub fn open<V: Render + 'static>(parent: &Window, place: Place, cx: &mut App, view: impl FnOnce(&mut Window, &mut App) -> Entity<V>) -> Option<AnyWindowHandle> {
    open_with(parent, place, None, [0.; 4], 1., false, cx, view)
}

/// `open`, flat from before it is on screen: borderless, without the system's shadow and without
/// AppKit's entrance (a PopUp panel's utility animation), then ordered in. GPUI orders a window in
/// as it makes it, titled and shadowed, and `flat` after it could only follow: for one frame the
/// system's rim, its shadow and its fade showed round a clear window as large as the shell's (the
/// deck of the agents' pages, pip/window.rs).
pub fn open_flat<V: Render + 'static>(parent: &Window, place: Place, cx: &mut App, view: impl FnOnce(&mut Window, &mut App) -> Entity<V>) -> Option<AnyWindowHandle> {
    open_with(parent, place, None, [0.; 4], 1., true, cx, view)
}

/// Opens `view` as a borderless popover card without AppKit's window shadow or WindowServer rim,
/// expanded by `pad` (`[left, top, right, bottom]`) so GPUI paints the surface's true CSS rim and
/// drop shadow while `place` stays the tight card rectangle for hit-testing and `cover`.
pub fn open_card<V: Render + 'static>(
    parent: &Window,
    place: Place,
    pad: [f32; 4],
    radius: f32,
    squircle: bool,
    cx: &mut App,
    view: impl FnOnce(&mut Window, &mut App) -> Entity<V>,
) -> Option<AnyWindowHandle> {
    open_with(parent, place, Some(Shape::Card(radius, squircle)), pad, 1., true, cx, view)
}

/// Opens `view` as a borderless popover card over `parent`, without the system's titled window
/// bezel/corner rim so its own rounded corners and shadow are the only frame drawn.
pub fn open_shaped<V: Render + 'static>(
    parent: &Window,
    place: Place,
    radius: f32,
    squircle: bool,
    cx: &mut App,
    view: impl FnOnce(&mut Window, &mut App) -> Entity<V>,
) -> Option<AnyWindowHandle> {
    open_with(parent, place, Some(Shape::Card(radius, squircle)), [0.; 4], 1., false, cx, view)
}

/// `open_shaped`, its window unseen until `fade` shows it: its glass and its shade are not on
/// screen before what it draws has its size (the island's capsule, measured once drawn).
pub fn open_shaped_unseen<V: Render + 'static>(
    parent: &Window,
    place: Place,
    radius: f32,
    squircle: bool,
    cx: &mut App,
    view: impl FnOnce(&mut Window, &mut App) -> Entity<V>,
) -> Option<AnyWindowHandle> {
    open_with(parent, place, Some(Shape::Card(radius, squircle)), [0.; 4], 0., false, cx, view)
}

#[derive(Clone, Copy)]
enum Shape {
    Card(f32, bool),
    Vetro { light: bool },
}

mod vetro;
pub use vetro::{VETRO_PAD, close_vetro, open_vetro, place_vetro, vetro_layout};

/// Keep the content fixed and trim only the fog where it reaches a window edge.
fn vetro_pad(place: &Place, viewport: gpui::Size<Pixels>, below: bool, zoom: f32) -> [f32; 4] {
    let (x, y) = place.at;
    let mut pad = VETRO_PAD;
    if below { pad.swap(1, 3); }
    // The launcher often starts on a half point. AppKit rounds a new panel
    // outwards, but rounds a later setFrame differently. Snap the outer fog
    // edges inward in window points, leaving the range exactly on its anchor.
    let before = |start: f32, limit: f32| (start - ((start - limit).max(0.) * zoom).ceil() / zoom).max(0.);
    let after = |end: f32, limit: f32, size: Pixels| (((end + limit).min(size.into()) * zoom).floor() / zoom - end).max(0.);
    [before(x, pad[0]), before(y, pad[1]), after(x + place.size.0, pad[2], viewport.width), after(y + place.size.1, pad[3], viewport.height)]
}

fn open_with<V: Render + 'static>(
    parent: &Window,
    place: Place,
    shaped: Option<Shape>,
    pad: [f32; 4],
    shown: f32,
    flat: bool,
    cx: &mut App,
    view: impl FnOnce(&mut Window, &mut App) -> Entity<V>,
) -> Option<AnyWindowHandle> {
    // A Collaudo in the background shows nothing: a popover is a window of its own, shown above
    // every app (PopUp), whether or not its parent is on screen.
    if crate::collaudo::background() {
        return None;
    }
    let origin = parent.bounds().origin;
    let zoom = parent.zoom();
    let bounds = Bounds {
        origin: point(origin.x + px((place.at.0 - pad[0]) * zoom), origin.y + px((place.at.1 - pad[1]) * zoom)),
        size: size(px((place.size.0 + pad[0] + pad[2]) * zoom), px((place.size.1 + pad[1] + pad[3]) * zoom)),
    };
    let options = WindowOptions {
        window_bounds: Some(WindowBounds::Windowed(bounds)),
        titlebar: None,
        focus: false,
        // Flat, it is ordered in once dressed (below).
        show: !flat,
        kind: WindowKind::PopUp,
        is_movable: false,
        window_background: WindowBackgroundAppearance::Transparent,
        display_id: parent.display(cx).map(|d| d.id()),
        ..Default::default()
    };
    let interactive = place.interactive;
    let rect = [place.at.0, place.at.1, place.size.0, place.size.1];
    let owner = parent.window_handle();
    // A check's window kept out of the person's way (`CADREGA_SHELL_QUIET`) has its popovers
    // as faint as it is: they would show over the person's work, at the popovers' level.
    let host = ns_window(parent);
    let alpha: f64 = if host == nil { 1. } else { unsafe { msg_send![host, alphaValue] } };
    let handle = cx
        .open_window(options, |window, cx| {
            window.set_zoom(zoom);
            dress(window, interactive, shaped.is_some() || flat, !flat);
            if flat {
                let ns = ns_window(window);
                if ns != nil {
                    unsafe {
                        let _: () = msg_send![ns, setAnimationBehavior: NS_WINDOW_ANIMATION_BEHAVIOR_NONE];
                    }
                }
            }
            let start = alpha * shown.clamp(0., 1.) as f64;
            if start < 1. {
                let ns = ns_window(window);
                if ns != nil {
                    unsafe {
                        let _: () = msg_send![ns, setAlphaValue: start];
                    }
                }
            }
            let fog = if let Some(Shape::Vetro { light }) = shaped { Some((place.glass, light)) } else { None };
            if fog.is_none() && let Ok(RawWindowHandle::AppKit(h)) = HasWindowHandle::window_handle(window).map(|h| h.as_raw()) {
                let (radius, squircle) = match shaped {
                    Some(Shape::Card(r, sq)) => (Some(r * zoom), sq),
                    _ => (None, false),
                };
                let insets = pad.map(|v| v * zoom);
                crate::glass::backdrop_in_rect(h.ns_view.as_ptr() as id, place.glass.map(|blur| blur * zoom), insets, radius, squircle);
            }
            let inner: AnyView = view(window, cx).into();
            if flat {
                // Dressed: on screen now, as GPUI would have put it (its level already set).
                let ns = ns_window(window);
                if ns != nil {
                    unsafe {
                        let _: () = msg_send![ns, orderFront: nil];
                    }
                }
            }
            cx.new(|_| Held { inner, owner, pad, fog, fog_size: None })
        })
        .ok()?;
    let handle: AnyWindowHandle = handle.into();
    OPEN.with(|open| open.borrow_mut().push(Open { handle, rect, pad, owner, covers: interactive, alpha, vetro: None, pending_frame: None }));
    cover(owner, cx);
    Some(handle)
}

/// The view a popover was opened with (`open` holds it in a view of its own).
pub fn view<V: 'static>(handle: AnyWindowHandle, cx: &App) -> Option<Entity<V>> {
    handle.downcast::<Held>()?.read(cx).ok()?.inner.clone().downcast::<V>().ok()
}

/// Another view in an open popover's window, in place of the one it shows: its place, glass,
/// shadow and level kept (the Riepilogo's next card after a switch, panel/activity.rs
/// `summary_card_sync`). False if the window is gone.
pub fn replace_view<V: Render + 'static>(handle: AnyWindowHandle, view: Entity<V>, cx: &mut App) -> bool {
    let Some(held) = handle.downcast::<Held>() else { return false };
    held.update(cx, |held, _, cx| {
        held.inner = view.into();
        cx.notify();
    })
    .is_ok()
}

/// What a popover's window shows: the view it was opened with, and on the pointer's first
/// move over it the window it is over told the pointer has gone from it (`pointer_away`):
/// AppKit's key window also hears the moves, so the covered part (`cover`) is the rule, this
/// the word that comes first.
struct Held {
    inner: AnyView,
    owner: AnyWindowHandle,
    pad: [f32; 4],
    fog: Option<(Option<f32>, bool)>,
    fog_size: Option<(f32, f32, f32, [f32; 4])>,
}

pub fn restyle_vetro(handle: AnyWindowHandle, blur: Option<f32>, light: bool, cx: &mut App) {
    if let Some(held) = handle.downcast::<Held>() {
        let _ = held.update(cx, |held, _, cx| {
            if held.fog.is_some() {
                held.fog = Some((blur, light));
                held.fog_size = None;
                cx.notify();
            }
        });
    }
}

impl Render for Held {
    fn render(&mut self, window: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let owner = self.owner;
        let pad = self.pad;
        let vp = window.viewport_size();
        let (vw, vh) = (f32::from(vp.width), f32::from(vp.height));
        // AppKit sets the frame asynchronously in place(). Recompute the masks here
        // once the actual drawable size is known, including any change in zoom.
        let size = (vw, vh, window.zoom(), pad);
        if let Some((blur, light)) = self.fog
            && self.fog_size != Some(size)
            && let Ok(RawWindowHandle::AppKit(h)) = HasWindowHandle::window_handle(window).map(|h| h.as_raw())
        {
            let resize_only = self.fog_size.is_some_and(|(_, _, zoom, _)| zoom == window.zoom());
            crate::glass::fog(h.ns_view.as_ptr() as id, blur, light, window.zoom(), pad, resize_only);
            self.fog_size = Some(size);
        }
        div()
            .id("popover")
            .size_full()
            .pl(px(pad[0]))
            .pt(px(pad[1]))
            .pr(px(pad[2]))
            .pb(px(pad[3]))
            .on_mouse_move(move |e, _, cx| {
                let (x, y) = (f32::from(e.position.x), f32::from(e.position.y));
                let inside = x >= pad[0] && x <= vw - pad[2] && y >= pad[1] && y <= vh - pad[3];
                if e.pressed_button.is_none() && inside {
                    let _ = owner.update(cx, |_, window, cx| window.pointer_away(cx));
                }
            })
            .child(self.inner.clone())
    }
}

/// Tells `owner` which parts of it its popovers that take the pointer cover, now or, while
/// it is in use, as soon as it is not.
fn cover(owner: AnyWindowHandle, cx: &mut App) {
    let rects = |owner: AnyWindowHandle| -> Vec<Bounds<Pixels>> {
        OPEN.with(|open| {
            open.borrow()
                .iter()
                .filter(|o| o.owner == owner && o.covers)
                .map(|o| Bounds::new(point(px(o.rect[0]), px(o.rect[1])), size(px(o.rect[2]), px(o.rect[3]))))
                .collect()
        })
    };
    let covered = rects(owner);
    if owner.update(cx, |_, window, cx| window.set_covered(covered, cx)).is_err() {
        cx.defer(move |cx| {
            let covered = rects(owner);
            let _ = owner.update(cx, |_, window, cx| window.set_covered(covered, cx));
        });
    }
}

/// A parent resize or zoom can change the margins even if the content did not move.
fn vetro_frame(handle: AnyWindowHandle, parent: &Window, next: Place, below: bool, moved: bool, cx: &mut App) {
    let Some(held) = handle.downcast::<Held>() else { return };
    let Ok(current) = held.read(cx) else { return };
    let pad = vetro_pad(&next, parent.viewport_size(), below, parent.zoom());
    if pad != current.pad {
        let _ = held.update(cx, |held, _, cx| {
            held.pad = pad;
            cx.notify();
        });
        OPEN.with(|open| {
            if let Some(o) = open.borrow_mut().iter_mut().find(|o| o.handle == handle) { o.pad = pad; }
        });
    } else if !moved && current.fog_size.is_none_or(|(_, _, zoom, _)| zoom == parent.zoom()) {
        return;
    }
    place(handle, parent, next, cx);
}

/// AppKit counts from the bottom left, in screen points. The shell's content
/// fills its window. Include the transparent margins in the child frame only.
fn screen_frame(parent: NSRect, place: Place, pad: [f32; 4], zoom: f64) -> NSRect {
    let [left, top, right, bottom] = pad.map(f64::from);
    let x = parent.origin.x + (place.at.0 as f64 - left) * zoom;
    let y = parent.origin.y + parent.size.height - (place.at.1 as f64 + place.size.1 as f64 + bottom) * zoom;
    NSRect::new(NSPoint::new(x, y), NSSize::new(
        (place.size.0 as f64 + left + right) * zoom,
        (place.size.1 as f64 + top + bottom) * zoom,
    ))
}

fn frame_changed(now: NSRect, to: NSRect, backing_scale: f64) -> bool {
    let tolerance = 0.5 / backing_scale.max(1.);
    (now.origin.x - to.origin.x).abs() > tolerance || (now.origin.y - to.origin.y).abs() > tolerance
        || (now.size.width - to.size.width).abs() > tolerance || (now.size.height - to.size.height).abs() > tolerance
}

/// Moves an open popover to another place over its window, as what it belongs to moves (the
/// divider's swap button while the divider is dragged).
pub fn place(handle: AnyWindowHandle, parent: &Window, place: Place, cx: &mut App) {
    sync_frame(handle, parent, place, true, cx);
}

/// An attached card's local rectangle can stay unchanged while AppKit moves
/// the parent or one of its edges. Check the actual child on every such frame.
pub(crate) fn sync_frame(handle: AnyWindowHandle, parent_window: &Window, place: Place, local_changed: bool, cx: &mut App) {
    let parent = ns_window(parent_window);
    if parent == nil { return; }
    let frame: NSRect = unsafe { msg_send![parent, frame] };
    let z = parent_window.zoom() as f64;
    let pad = OPEN.with(|open| open.borrow().iter().find(|o| o.handle == handle).map_or([0.; 4], |o| o.pad));
    let to = screen_frame(frame, place, pad, z);
    let ns = handle.update(cx, |_, window, _| {
        if window.zoom() != z as f32 { window.set_zoom(z as f32); }
        ns_window(window)
    }).unwrap_or(nil);
    if ns != nil {
        let now: NSRect = unsafe { msg_send![ns, frame] };
        let settled = !local_changed && !frame_changed(now, to, unsafe { msg_send![ns, backingScaleFactor] });
        let resize = !settled && (now.size.width != to.size.width || now.size.height != to.size.height);
        // Keep only the most recent request. A pure move or a return to the
        // original size cancels a stale resize, including on the release frame.
        let queued = OPEN.with(|open| {
            let mut open = open.borrow_mut();
            let Some(card) = open.iter_mut().find(|o| o.handle == handle) else { return false };
            std::mem::replace(&mut card.pending_frame, resize.then_some(to)).is_some()
        });
        if settled { return; }
        if !resize {
            // A move: at once, as the control it follows moves.
            unsafe {
                let _: () = msg_send![ns, setFrame: to display: YES];
            }
        } else if !queued {
            // A new size: AppKit tells GPUI through the window's resize callback, which updates
            // the window through the app. Called inside an update, as here (a sheet that grows as
            // what it lists grows: the Orchestra menu), that update cannot happen, the callback
            // drops it, and GPUI goes on drawing the sheet at its old size inside the larger
            // window. So the frame changes once this update is over, outside it.
            unsafe {
                let _: () = msg_send![ns, retain];
            }
            let ns = ns as usize;
            cx.spawn(async move |_| unsafe {
                let ns = ns as id;
                let latest = OPEN.with(|open| open.borrow_mut().iter_mut().find(|o| o.handle == handle)?.pending_frame.take());
                if let Some(to) = latest {
                    let _: () = msg_send![ns, setFrame: to display: YES];
                    let _: () = msg_send![ns, invalidateShadow];
                }
                let _: () = msg_send![ns, release];
            })
            .detach();
        }
    }
    if !local_changed { return; }
    let rect = [place.at.0, place.at.1, place.size.0, place.size.1];
    OPEN.with(|open| open.borrow_mut().iter_mut().filter(|o| o.handle == handle).for_each(|o| o.rect = rect));
    cover(parent_window.window_handle(), cx);
}

/// Makes an open popover its window's own: a child of it at the windows' ordinary level, just
/// above it. For a card that stays (the Riepilogo, pinned): a popover is above every app and
/// stands where it was put, which suits what comes and goes with the pointer; one that stays
/// must go behind another app's window with its own, and move, hide and change Space with it,
/// as the page's layer it replaces did. Not under the shield: a check's windows keep the level
/// the shield gives them.
///
/// It also stays when another app is in front, as its window does (the web layer it replaces
/// stayed with the page): an `NSPanel` hides on deactivation by default, and GPUI's PopUp joins
/// every Space; attached, it neither hides nor joins them, it is managed with its window.
pub fn attach(handle: AnyWindowHandle, parent: &Window, cx: &mut App) {
    let host = ns_window(parent);
    if host == nil || crate::shield::enabled() {
        return;
    }
    let _ = handle.update(cx, |_, window, _| {
        let ns = ns_window(window);
        if ns != nil {
            unsafe {
                let _: () = msg_send![ns, setHidesOnDeactivate: NO];
                let behavior: u64 = msg_send![ns, collectionBehavior];
                let _: () = msg_send![ns, setCollectionBehavior: attached_behavior(behavior)];
                // NSNormalWindowLevel, then NSWindowAbove its parent.
                let _: () = msg_send![ns, setLevel: 0i64];
                let _: () = msg_send![host, addChildWindow: ns ordered: 1i64];
            }
        }
    });
}

/// Keeps an open popover beneath the other popovers of its window (spec-pip-overlay.md §2.4): the
/// deck of the agents' pages is its window's child at the ordinary level, as the native layer's
/// sheet, the attached Riepilogo and the notch are, and among those the last added stands on top.
/// Ordered just below the backmost of them (`orderWindow:NSWindowBelow relativeTo:`). `known`: the
/// others it was put beneath last; while they are the same nothing is asked of AppKit, so it can
/// be called at every frame.
pub fn beneath(handle: AnyWindowHandle, known: &mut Vec<AnyWindowHandle>, cx: &mut App) {
    let others: Vec<AnyWindowHandle> = OPEN.with(|open| {
        let open = open.borrow();
        let Some(owner) = open.iter().find(|o| o.handle == handle).map(|o| o.owner) else { return Vec::new() };
        open.iter().filter(|o| o.owner == owner && o.handle != handle).map(|o| o.handle).collect()
    });
    if *known == others {
        return;
    }
    *known = others.clone();
    let numbers: Vec<i64> = others
        .iter()
        .filter_map(|other| {
            other
                .update(cx, |_, window, _| {
                    let ns = ns_window(window);
                    (ns != nil).then(|| unsafe { msg_send![ns, windowNumber] })
                })
                .ok()
                .flatten()
        })
        .collect();
    if numbers.is_empty() {
        return;
    }
    let _ = handle.update(cx, |_, window, _| {
        let ns = ns_window(window);
        if ns == nil {
            return;
        }
        unsafe {
            // The app's windows front to back: the last of the others is the backmost.
            let app: id = msg_send![class!(NSApplication), sharedApplication];
            let ordered: id = msg_send![app, orderedWindows];
            let count: usize = msg_send![ordered, count];
            let mut back = None;
            for i in 0..count {
                let w: id = msg_send![ordered, objectAtIndex: i];
                let n: i64 = msg_send![w, windowNumber];
                if numbers.contains(&n) {
                    back = Some(n);
                }
            }
            if let Some(n) = back {
                // NSWindowBelow
                let _: () = msg_send![ns, orderWindow: -1i64 relativeTo: n];
            }
        }
    });
}

/// `NSWindowCollectionBehavior` bits (NSWindow.h).
const COLLECTION_CAN_JOIN_ALL_SPACES: u64 = 1 << 0;
const COLLECTION_MOVE_TO_ACTIVE_SPACE: u64 = 1 << 1;
const COLLECTION_MANAGED: u64 = 1 << 2;
const COLLECTION_TRANSIENT: u64 = 1 << 3;
const COLLECTION_STATIONARY: u64 = 1 << 4;

/// The collection behavior of a popover made its window's own: managed with its window, in its
/// window's Space only; what else it had (full-screen auxiliary) kept.
pub(crate) fn attached_behavior(behavior: u64) -> u64 {
    (behavior & !(COLLECTION_CAN_JOIN_ALL_SPACES | COLLECTION_MOVE_TO_ACTIVE_SPACE | COLLECTION_TRANSIENT | COLLECTION_STATIONARY)) | COLLECTION_MANAGED
}

/// How much of an open popover shows, 0 to 1: its window's own opacity, so what it draws, the
/// glass under it and its shadow come and go as one (a card that fades where it stands).
pub fn fade(handle: AnyWindowHandle, alpha: f32, cx: &mut App) {
    let most = OPEN.with(|open| open.borrow().iter().find(|o| o.handle == handle).map_or(1., |o| o.alpha));
    let _ = handle.update(cx, |_, window, _| {
        let ns = ns_window(window);
        if ns != nil {
            unsafe {
                let _: () = msg_send![ns, setAlphaValue: alpha.clamp(0., 1.) as f64 * most];
            }
        }
    });
}

/// A child window has its own display link. AppKit can stop it while the
/// window is transparent or occluded, even when its parent is still animating.
/// Let a visible card run on its own clock. Always deliver the landing frame.
/// Ask outside GPUI's update, as for a resize in `place`: displayLayer: calls
/// straight back into the window.
pub(crate) fn refresh_card(handle: AnyWindowHandle, landed: bool, cx: &mut App) {
    let needs_display = handle.update(cx, |_, window, _| {
        window.refresh();
        let ns = ns_window(window);
        ns != nil && (landed || !crate::sight::shown(ns))
    }).unwrap_or(false);
    if !needs_display { return; }
    cx.spawn(async move |cx| {
        let view = handle.update(cx, |_, window, _| {
            match HasWindowHandle::window_handle(window).map(|h| h.as_raw()) {
                Ok(RawWindowHandle::AppKit(h)) => h.ns_view.as_ptr() as id,
                _ => nil,
            }
        }).unwrap_or(nil);
        if view != nil {
            unsafe {
                let _: () = msg_send![view, setNeedsDisplay: YES];
                let _: () = msg_send![view, displayIfNeeded];
            }
        }
    }).detach();
}

/// Whether an open popover takes the pointer now: one that does not lets every press and move
/// through to what is under it (a card fading out, or not yet shown), and covers nothing of its
/// window (`cover`). Under the shield, or for a picture, it never takes it (`dress`).
pub fn interactive(handle: AnyWindowHandle, on: bool, cx: &mut App) {
    let takes = on && !PICTURE.load(std::sync::atomic::Ordering::Relaxed) && !crate::shield::enabled();
    let _ = handle.update(cx, |_, window, _| {
        let ns = ns_window(window);
        if ns != nil {
            unsafe {
                let _: () = msg_send![ns, setIgnoresMouseEvents: if takes { NO } else { YES }];
            }
        }
    });
    let owner = OPEN.with(|open| {
        let mut open = open.borrow_mut();
        let found = open.iter_mut().find(|o| o.handle == handle)?;
        found.covers = on;
        Some(found.owner)
    });
    if let Some(owner) = owner {
        cover(owner, cx);
    }
}

/// An open popover's backdrop made again: another style's glass (or none), another corner,
/// another zoom (`open_shaped` made it as the style was then). `glass` and `radius` in the
/// parent's pixels, at the popover's zoom.
pub fn restyle(handle: AnyWindowHandle, glass: Option<f32>, radius: f32, squircle: bool, cx: &mut App) {
    let pad = OPEN.with(|open| open.borrow().iter().find(|o| o.handle == handle).map_or([0.; 4], |o| o.pad));
    let _ = handle.update(cx, |_, window, _| {
        let zoom = window.zoom();
        if let Ok(RawWindowHandle::AppKit(h)) = HasWindowHandle::window_handle(window).map(|h| h.as_raw()) {
            let insets = pad.map(|v| v * zoom);
            crate::glass::backdrop_in_rect(h.ns_view.as_ptr() as id, glass.map(|blur| blur * zoom), insets, Some(radius * zoom), squircle);
        }
    });
}

/// An open popover's backdrop laid on what it draws: `size` points, centred at the top of its
/// window, with `radius` corners in points (glass.rs `backdrop_onto`).
pub fn backdrop_onto(handle: AnyWindowHandle, size: (f32, f32), radius: f32, squircle: bool, cx: &mut App) {
    let _ = handle.update(cx, |_, window, _| {
        if let Ok(RawWindowHandle::AppKit(h)) = HasWindowHandle::window_handle(window).map(|h| h.as_raw()) {
            crate::glass::backdrop_onto(h.ns_view.as_ptr() as id, (size.0 as f64, size.1 as f64), radius as f64, squircle);
        }
    });
}

/// The shadow of an open popover drawn again from what it shows now: what it draws moved
/// inside its window (a card sliding into it), which the system's shadow follows only when told.
pub fn reshadow(handle: AnyWindowHandle, cx: &mut App) {
    let _ = handle.update(cx, |_, window, _| {
        window.on_next_frame(|window, _| {
            let ns = ns_window(window);
            if ns != nil {
                unsafe {
                    let _: () = msg_send![ns, invalidateShadow];
                }
            }
        });
    });
}

/// Flat: without the system's shadow, and borderless, so its corners are what it draws
/// (a titled window has the system's rounded ones, which make a small square round). For
/// what draws no shadow round it, as a button lying on a line.
pub fn flat(handle: AnyWindowHandle, cx: &mut App) {
    let _ = handle.update(cx, |_, window, _| {
        let ns = ns_window(window);
        if ns != nil {
            unsafe {
                let _: () = msg_send![ns, setHasShadow: NO];
                // NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                let _: () = msg_send![ns, setStyleMask: 1u64 << 7];
            }
        }
    });
}

/// Forgets a popover that closes itself (from inside its own window, which is in hand).
pub fn forget(handle: AnyWindowHandle, cx: &mut App) {
    let owner = OPEN.with(|open| {
        let mut open = open.borrow_mut();
        let owner = open.iter().find(|o| o.handle == handle).map(|o| o.owner);
        open.retain(|o| o.handle != handle);
        owner
    });
    if let Some(owner) = owner {
        cover(owner, cx);
    }
}

/// Closes a popover, from anywhere: from the shell's window, or from inside the popover's own
/// (a choice in it, the pointer leaving it). There GPUI has the window out of its hands until
/// the event is handled and cannot reach it, so the window goes once it is back, in the same
/// turn of the run loop; before, such a close did nothing and the popover stayed on screen.
pub fn close(handle: AnyWindowHandle, cx: &mut App) {
    forget(handle, cx);
    if handle.update(cx, |_, window, _| window.remove_window()).is_err() {
        cx.defer(move |cx| {
            let _ = handle.update(cx, |_, window, _| window.remove_window());
        });
    }
}

/// Closes a popover that must be gone at once (a hover card, the next of which may come in the
/// same moment): off the screen now, without the fade AppKit gives a PopUp panel as it goes
/// (GPUI's `NSWindowAnimationBehaviorUtilityWindow`), then closed as `close` does. GPUI closes
/// the panel on a later turn of the run loop, and the fade then kept it on screen, fully drawn
/// at first, about 180 ms more: walked quickly over the Bots, the cards passed stayed up
/// together over one another, each going on its own.
pub fn withdraw(handle: AnyWindowHandle, cx: &mut App) {
    #[cfg(test)]
    WITHDRAWN.with(|w| w.borrow_mut().push(handle));
    let hide = |window: &mut Window| {
        let ns = ns_window(window);
        if ns != nil {
            unsafe {
                let _: () = msg_send![ns, setAnimationBehavior: NS_WINDOW_ANIMATION_BEHAVIOR_NONE];
                let _: () = msg_send![ns, orderOut: nil];
            }
        }
    };
    if handle.update(cx, |_, window, _| hide(window)).is_err() {
        cx.defer(move |cx| {
            let _ = handle.update(cx, |_, window, _| hide(window));
        });
    }
    close(handle, cx);
}

#[cfg(test)]
thread_local! {
    /// The popovers `withdraw` took off the screen, for the tests.
    pub(crate) static WITHDRAWN: std::cell::RefCell<Vec<AnyWindowHandle>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// `NSWindowAnimationBehaviorNone`: a window ordered in or out without the system's animation.
const NS_WINDOW_ANIMATION_BEHAVIOR_NONE: i64 = 2;

/// A popover open: where it is over the window it belongs to, in that window's logical
/// pixels, and whether it takes the pointer there.
struct Open {
    handle: AnyWindowHandle,
    vetro: Option<vetro::Vetro>,
    /// A later layout can supersede a queued AppKit resize before GPUI yields.
    pending_frame: Option<NSRect>,
    rect: [f32; 4],
    pad: [f32; 4],
    owner: AnyWindowHandle,
    covers: bool,
    /// How much of it shows at most: its window's own opacity as it opened (a check's faint
    /// window has faint popovers), which `fade` goes under and never past.
    alpha: f64,
}

thread_local! {
    static OPEN: std::cell::RefCell<Vec<Open>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Pictures of the popovers on screen, written in `dir`, with where each is over `parent`:
/// `--shot` lays them on its picture as the window server shows them. Every window of the app
/// at the popovers' level that is in sight, not only those the shell knows of: one it lost
/// track of would be on the person's screen and must be in the check's picture too.
pub fn pictures(dir: &std::path::Path, parent: &Window, cx: &mut App) -> Vec<(String, [f32; 4])> {
    let main = parent.window_handle();
    let host = ns_window(parent);
    if host == nil {
        return Vec::new();
    }
    let zoom = parent.zoom() as f64;
    let frame: cocoa::foundation::NSRect = unsafe { msg_send![host, frame] };
    let mut out = Vec::new();
    for (i, handle) in cx.windows().into_iter().filter(|h| *h != main).enumerate() {
        let file = dir.join(format!("popover-{i}.png")).to_string_lossy().to_string();
        // Under the shield every window of a check is at the shield's level, below the desktop,
        // and a card that stays is its window's child at the ordinary level (`attach`): the
        // popovers this shell opened are in its picture at whatever level they stand.
        let ours = OPEN.with(|open| open.borrow().iter().any(|o| o.handle == handle));
        let taken = handle.update(cx, |_, window, _| {
            let ns = ns_window(window);
            if ns == nil {
                return None;
            }
            let (visible, level): (BOOL, i64) = unsafe { (msg_send![ns, isVisible], msg_send![ns, level]) };
            // NSPopUpMenuWindowLevel: GPUI's PopUp.
            if visible == NO || (level != 101 && !ours) {
                return None;
            }
            let f: cocoa::foundation::NSRect = unsafe { msg_send![ns, frame] };
            let rect = [
                ((f.origin.x - frame.origin.x) / zoom) as f32,
                ((frame.origin.y + frame.size.height - f.origin.y - f.size.height) / zoom) as f32,
                (f.size.width / zoom) as f32,
                (f.size.height / zoom) as f32,
            ];
            let view = match HasWindowHandle::window_handle(window).map(|h| h.as_raw()) {
                Ok(RawWindowHandle::AppKit(h)) => h.ns_view.as_ptr() as id,
                _ => return None,
            };
            crate::shot::window(view, &file).then_some(rect)
        });
        if let Ok(Some(rect)) = taken {
            out.push((file, rect));
        }
    }
    eprintln!("popovers in sight: {}{}", out.len(), out.iter().map(|(_, r)| format!(" [{:.0} {:.0} {:.0}×{:.0}]", r[0], r[1], r[2], r[3])).collect::<String>());
    out
}

fn ns_window(window: &Window) -> id {
    match HasWindowHandle::window_handle(window).map(|h| h.as_raw()) {
        Ok(RawWindowHandle::AppKit(h)) => unsafe { msg_send![h.ns_view.as_ptr() as id, window] },
        _ => nil,
    }
}

/// A picture for the checks is being taken (`--shot`): the person's pointer goes through the
/// popovers as it goes through the window, and only `--input`'s reaches them.
pub static PICTURE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Clear around what is drawn, so the corners are the card's and the shadow its shape.
fn dress(window: &mut Window, interactive: bool, borderless: bool, shadow: bool) {
    let interactive = interactive && !PICTURE.load(std::sync::atomic::Ordering::Relaxed);
    let ns = ns_window(window);
    if ns == nil {
        return;
    }
    unsafe {
        if borderless {
            // NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel: strips the
            // system's titled-window 16 pt corner rim so cards with their own radius (such as
            // the 24 pt model picker) never show a double border.
            let _: () = msg_send![ns, setStyleMask: 1u64 << 7];
        }
        // These panels take the pointer, while the shell keeps the keyboard. Otherwise
        // AppKit makes a clicked menu key on mouse-down: the shell's blur handler closes
        // it before mouse-up can choose its row. GPUIView has no field needing the key.
        let _: () = msg_send![ns, setBecomesKeyOnlyIfNeeded: YES];
        let clear: id = msg_send![class!(NSColor), clearColor];
        let _: () = msg_send![ns, setBackgroundColor: clear];
        let _: () = msg_send![ns, setOpaque: NO];
        let _: () = msg_send![ns, setHasShadow: if shadow { YES } else { NO }];
        let _: () = msg_send![ns, setIgnoresMouseEvents: if interactive && !crate::shield::enabled() { NO } else { YES }];
    }
    // For a picture, nothing is under the pointer at first: GPUI reads where the person's is.
    if PICTURE.load(std::sync::atomic::Ordering::Relaxed) {
        unsafe {
            let number: i64 = msg_send![ns, windowNumber];
            let away = cocoa::foundation::NSPoint::new(-100., -100.);
            // NSEventTypeMouseMoved
            let event: id = msg_send![class!(NSEvent), mouseEventWithType: 5u64 location: away modifierFlags: 0u64 timestamp: 0f64
                windowNumber: number context: nil eventNumber: 0i64 clickCount: 0i64 pressure: 0f32];
            // From the run loop, once GPUI is not in the middle of opening the window.
            let _: () = msg_send![ns, performSelector: sel!(sendEvent:) withObject: event afterDelay: 0.05f64];
        }
    }
    // The shadow follows what was drawn: once there is something.
    if shadow {
        window.on_next_frame(|window, _| {
            let ns = ns_window(window);
            if ns != nil {
                unsafe {
                    let _: () = msg_send![ns, invalidateShadow];
                }
            }
        });
    }
}

/// Where `bounds` (in the parent's points) is, for a popover placed beside it.
pub fn edges(bounds: Bounds<Pixels>) -> (f32, f32, f32, f32) {
    (f32::from(bounds.origin.x), f32::from(bounds.origin.y), f32::from(bounds.size.width), f32::from(bounds.size.height))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attached_card_follows_the_parents_top_in_screen_pixels_at_every_zoom() {
        use crate::poses::{Pose, summary_place};
        use crate::motion::Rect;
        let parent = |y, h| NSRect::new(NSPoint::new(-1200., y), NSSize::new(1200., h));
        let column = Rect { x: 300., y: 50., w: 440., h: 700. };
        let workspace = Rect { w: 900., ..column };
        let pad = crate::panel::activity::card::SHADOW_PAD;
        for pose in [Pose::NormalFull, Pose::Split, Pose::FullChat] {
            let p = summary_place(pose, column, workspace, Some(Rect { y: 0., h: 50., ..workspace }), 760.);
            let place = Place { at: (p.x, p.y), size: (p.w, 170.), interactive: true, glass: None };
            for zoom in [0.8, 1., 1.25, 1.5] {
                let frame = |y, h| screen_frame(parent(y, h), place, pad, zoom);
                let now = frame(100., 760.);
                assert!((now.origin.x + 1200. - (p.x as f64 - 24.) * zoom).abs() < 1e-6);
                assert!((now.origin.y + now.size.height - (860. - (p.y as f64 - 8.) * zoom)).abs() < 1e-6);
                assert_eq!(now.size.height, (170. + 8. + 36.) * zoom);
                assert_eq!(now.size.width, (p.w as f64 + 24. + 8.) * zoom);
                for delta in [-155., 90.] {
                    let top = frame(100., 760. + delta);
                    assert!(frame_changed(now, top, 2.));
                    assert!((top.origin.y - now.origin.y - delta).abs() < 1e-6);
                    let bottom = frame(100. - delta, 760. + delta);
                    assert!(!frame_changed(now, bottom, 2.));
                    // AppKit may have carried the child along with the new bottom.
                    assert!(frame_changed(frame(100. - delta, 760.), bottom, 2.));
                }
                for scale in [1., 2.] {
                    assert!(!frame_changed(now, frame(100., 760. + 0.5 / scale), scale));
                    assert!(frame_changed(now, frame(100., 760. + 0.51 / scale), scale));
                }
            }
        }
    }

    #[test]
    fn vetro_fog_stays_inside_the_parent_when_the_catalog_resizes() {
        let pad = |at, w, h| vetro_pad(&Place { at, size: (w, h), interactive: true, glass: None }, size(px(600.), px(510.)), false, 1.);
        assert_eq!(pad((89., 100.), 422., 370.), VETRO_PAD);
        assert_eq!(pad((12., 20.), 422., 480.), [12., 20., 44., 8.]);
        assert_eq!(pad((165., 24.), 422., 470.), [44., 24., 13., 8.]);
        assert_eq!(pad((12., 12.), 576., 486.), [12., 12., 12., 8.]);
    }

    #[test]
    fn vetro_fog_keeps_the_same_native_edge_when_the_launcher_is_on_a_half_point() {
        for zoom in [0.85_f32, 1., 1.25, 1.5] {
            let mut last = None;
            for h in [110., 167., 382., 210., 110.] {
                let p = Place { at: (105.25, 403.5 - h), size: (422., h), interactive: true, glass: None };
                let pad = vetro_pad(&p, size(px(800.), px(600.)), false, zoom);
                let top = (p.at.1 - pad[1]) * zoom;
                let bottom = top + (pad[1] + p.size.1 + pad[3]) * zoom;
                assert!((top - top.round()).abs() < 0.001 && (bottom - bottom.round()).abs() < 0.001);
                assert_eq!(*last.get_or_insert(bottom.round()), bottom.round());
            }
        }
    }

    #[test]
    fn an_attached_popover_is_managed_with_its_window_and_joins_no_other_space() {
        // GPUI's PopUp: on every Space, a full-screen auxiliary.
        let popup = COLLECTION_CAN_JOIN_ALL_SPACES | (1 << 8);
        let attached = attached_behavior(popup);
        assert_eq!(attached & COLLECTION_MANAGED, COLLECTION_MANAGED);
        assert_eq!(attached & COLLECTION_CAN_JOIN_ALL_SPACES, 0);
        assert_eq!(attached & (1 << 8), 1 << 8, "what else it had is kept");
        for gone in [COLLECTION_MOVE_TO_ACTIVE_SPACE, COLLECTION_TRANSIENT, COLLECTION_STATIONARY] {
            assert_eq!(attached_behavior(gone | popup) & gone, 0);
        }
    }
}
