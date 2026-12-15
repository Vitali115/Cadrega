//! What AppKit gives the native layer's window (popover.rs opens it): no frame and no shadow
//! of its own, the shell's window's child, cut to that window's corners; and under the sheet a
//! backdrop that blurs what is behind the window, the app itself, as the page's
//! `backdrop-filter` blurred the app under it (glass.rs has the popovers', which fill their
//! window; this one lies where the sheet is in a window that covers the shell's).
use cocoa::base::{BOOL, NO, YES, id, nil};
use cocoa::foundation::{NSPoint, NSRect, NSSize};
use gpui::{AnyWindowHandle, App, Window};
use objc::{class, msg_send, sel, sel_impl};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};

/// Where the sheet's backdrop lies in the layer's window, in its logical pixels, and how it
/// blurs: the corners it is cut to, the blur's radius in CSS pixels, the saturation.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Backdrop {
    pub rect: [f32; 4],
    pub radius: f32,
    pub squircle: bool,
    pub blur: f32,
    pub saturate: f32,
}

/// The corners of a window before macOS 26, where the system does not say them.
const CORNERS: f64 = 10.;

fn ns_view(window: &Window) -> id {
    match HasWindowHandle::window_handle(window).map(|h| h.as_raw()) {
        Ok(RawWindowHandle::AppKit(h)) => h.ns_view.as_ptr() as id,
        _ => nil,
    }
}

/// The layer's window as it opens: flat (popover.rs), its window's child, cut to its corners.
pub(super) fn dress(handle: AnyWindowHandle, parent: &Window, cx: &mut App) {
    crate::popover::flat(handle, cx);
    crate::popover::attach(handle, parent, cx);
    mask(handle, parent, cx);
}

/// The corner radius of the window `view` is in, in points: the system's own word where it has
/// one (`-[NSWindow _cornerRadius]`, which AppKit's frame view draws by), none in full screen.
fn corner_radius(parent: &Window) -> f64 {
    if parent.is_fullscreen() {
        return 0.;
    }
    let view = ns_view(parent);
    if view == nil {
        return 0.;
    }
    unsafe {
        let window: id = msg_send![view, window];
        if window == nil {
            return 0.;
        }
        let says: BOOL = msg_send![window, respondsToSelector: sel!(_cornerRadius)];
        if says != NO {
            let radius: f64 = msg_send![window, _cornerRadius];
            if radius.is_finite() && radius >= 0. {
                return radius;
            }
        }
        CORNERS
    }
}

/// Cuts what the layer's window draws to the corners of the shell's window: its scrim covers
/// that window whole, and a square one would show past its round corners.
pub(super) fn mask(handle: AnyWindowHandle, parent: &Window, cx: &mut App) {
    let radius = corner_radius(parent);
    let _ = handle.update(cx, |_, window, _| {
        let view = ns_view(window);
        if view == nil {
            return;
        }
        unsafe {
            let layer: id = msg_send![view, layer];
            if layer == nil {
                return;
            }
            let _: () = msg_send![layer, setCornerRadius: radius];
            let _: () = msg_send![layer, setMasksToBounds: if radius > 0. { YES } else { NO }];
            let curved: BOOL = msg_send![layer, respondsToSelector: sel!(setCornerCurve:)];
            if curved != NO {
                let _: () = msg_send![layer, setCornerCurve: ns("continuous")];
            }
        }
    });
}

/// The sheet's backdrop in `window` (the layer's own): put where the sheet is, or taken away.
/// Under GPUI's view, in a view of its own (GPUI's layer is its Metal layer: a sublayer of it
/// would lie over what GPUI draws), as glass.rs puts a popover's.
pub(super) fn backdrop(window: &Window, backdrop: Option<&Backdrop>) {
    let view = ns_view(window);
    if view == nil {
        return;
    }
    let zoom = window.zoom() as f64;
    unsafe {
        let content: id = msg_send![view, superview];
        if content == nil {
            return;
        }
        let existing = holder_in(content);
        let Some(b) = backdrop else {
            if let Some(holder) = existing {
                let _: () = msg_send![holder, removeFromSuperview];
            }
            return;
        };
        let (Some(backdrop_class), Some(filter_class)) = (objc::runtime::Class::get("CABackdropLayer"), objc::runtime::Class::get("CAFilter")) else {
            return;
        };
        // AppKit counts from the bottom left, in points.
        let bounds: NSRect = msg_send![content, bounds];
        let [x, y, w, h] = b.rect.map(|v| v as f64 * zoom);
        let frame = NSRect::new(NSPoint::new(x, bounds.size.height - y - h), NSSize::new(w, h));
        let holder: id = match existing {
            Some(holder) => holder,
            None => {
                let holder: id = msg_send![class!(NSView), alloc];
                let holder: id = msg_send![holder, initWithFrame: frame];
                let _: () = msg_send![holder, setWantsLayer: YES];
                let _: () = msg_send![holder, setIdentifier: ns(IDENTIFIER)];
                // NSWindowBelow: under GPUI's view.
                let _: () = msg_send![content, addSubview: holder positioned: -1i64 relativeTo: nil];
                let _: () = msg_send![holder, release];
                let layer: id = msg_send![backdrop_class, layer];
                // Sees what the window server puts behind the window: the shell's window.
                let _: () = msg_send![layer, setWindowServerAware: YES];
                let host: id = msg_send![holder, layer];
                let inside: NSRect = msg_send![host, bounds];
                let _: () = msg_send![layer, setFrame: inside];
                // kCALayerWidthSizable | kCALayerHeightSizable
                let _: () = msg_send![layer, setAutoresizingMask: 2u32 | 16u32];
                let _: () = msg_send![host, addSublayer: layer];
                holder
            }
        };
        let _: () = msg_send![holder, setFrame: frame];
        let host: id = msg_send![holder, layer];
        let sublayers: id = msg_send![host, sublayers];
        let layer: id = msg_send![sublayers, firstObject];
        if layer == nil {
            return;
        }
        let gaussian: id = msg_send![filter_class, filterWithType: ns("gaussianBlur")];
        let number: id = msg_send![class!(NSNumber), numberWithDouble: b.blur as f64 * zoom];
        let _: () = msg_send![gaussian, setValue: number forKey: ns("inputRadius")];
        let normalize: id = msg_send![class!(NSNumber), numberWithBool: YES];
        let _: () = msg_send![gaussian, setValue: normalize forKey: ns("inputNormalizeEdges")];
        let saturate: id = msg_send![filter_class, filterWithType: ns("colorSaturate")];
        let amount: id = msg_send![class!(NSNumber), numberWithDouble: b.saturate as f64];
        let _: () = msg_send![saturate, setValue: amount forKey: ns("inputAmount")];
        let filters: id = msg_send![class!(NSArray), arrayWithObjects: [gaussian, saturate].as_ptr() count: 2usize];
        let _: () = msg_send![layer, setFilters: filters];
        let curve = ns(if b.squircle { "continuous" } else { "circular" });
        for target in [host, layer] {
            let _: () = msg_send![target, setCornerRadius: b.radius as f64 * zoom];
            let _: () = msg_send![target, setMasksToBounds: YES];
            let curved: BOOL = msg_send![target, respondsToSelector: sel!(setCornerCurve:)];
            if curved != NO {
                let _: () = msg_send![target, setCornerCurve: curve];
            }
        }
    }
}

const IDENTIFIER: &str = "cadrega-overlay-backdrop";

// ── The shell's traffic lights under the layer ──────────────────────────────────

/// A traffic light of the shell's window: its `NSWindowButton` (close 0, minimise 1, zoom 2) and
/// its box in the layer's window, in its logical pixels.
pub(crate) type Light = (u64, [f32; 4]);

/// The traffic lights of the window the layer covers (its parent): the layer's window lies
/// over them, so it leaves their band clear and hands their presses on. None in full screen
/// (they are not in the window), nor without a window of AppKit's (the checks).
pub(crate) fn traffic_lights(window: &Window) -> Vec<Light> {
    #[cfg(test)]
    if let Some(lights) = LIGHTS.with(|l| l.borrow().clone()) {
        return lights;
    }
    let view = ns_view(window);
    if view == nil {
        return Vec::new();
    }
    let zoom = window.zoom().max(0.01) as f64;
    unsafe {
        let own: id = msg_send![view, window];
        if own == nil {
            return Vec::new();
        }
        let parent: id = msg_send![own, parentWindow];
        if parent == nil {
            return Vec::new();
        }
        // NSWindowStyleMaskFullScreen
        let mask: u64 = msg_send![parent, styleMask];
        if mask & (1 << 14) != 0 {
            return Vec::new();
        }
        let frame: NSRect = msg_send![parent, frame];
        let mut out = Vec::new();
        for kind in [0u64, 1, 2] {
            let button: id = msg_send![parent, standardWindowButton: kind];
            if button == nil {
                continue;
            }
            let hidden: BOOL = msg_send![button, isHiddenOrHasHiddenAncestor];
            if hidden != NO {
                continue;
            }
            let bounds: NSRect = msg_send![button, bounds];
            // In the window's own coordinates, from its bottom left; the layer's window has the
            // same frame, counted from its top left.
            let r: NSRect = msg_send![button, convertRect: bounds toView: nil];
            let top = frame.size.height - r.origin.y - r.size.height;
            out.push((kind, [(r.origin.x / zoom) as f32, (top / zoom) as f32, (r.size.width / zoom) as f32, (r.size.height / zoom) as f32]));
        }
        out
    }
}

/// The band the traffic lights stand in, from the window's top left corner to past the last of
/// them by the room round them: left clear of the layer's scrim, and nobody's press but theirs.
pub(crate) fn traffic_strip(lights: &[Light]) -> Option<[f32; 4]> {
    const ROOM: f32 = 8.;
    let right = lights.iter().map(|(_, r)| r[0] + r[2]).fold(f32::NEG_INFINITY, f32::max);
    let bottom = lights.iter().map(|(_, r)| r[1] + r[3]).fold(f32::NEG_INFINITY, f32::max);
    (right.is_finite() && bottom.is_finite() && right > 0. && bottom > 0.).then(|| [0., 0., right + ROOM, bottom + ROOM])
}

/// The traffic light under `at`, a little wider than it is drawn (as AppKit's own take presses).
pub(crate) fn traffic_light_at(lights: &[Light], at: (f32, f32)) -> Option<u64> {
    const SLOP: f32 = 2.;
    lights.iter().find(|(_, r)| at.0 >= r[0] - SLOP && at.0 < r[0] + r[2] + SLOP && at.1 >= r[1] - SLOP && at.1 < r[1] + r[3] + SLOP).map(|(kind, _)| *kind)
}

/// A traffic light pressed through the layer: the shell's window's own button clicks, once
/// this event is over (closing or minimising the window from inside its child's event would
/// pull the window from under GPUI's hands), as if the person had pressed it.
pub(crate) fn press_traffic_light(window: &Window, kind: u64) {
    #[cfg(test)]
    PRESSED.with(|p| p.borrow_mut().push(kind));
    let view = ns_view(window);
    if view == nil {
        return;
    }
    unsafe {
        let own: id = msg_send![view, window];
        let parent: id = if own == nil { nil } else { msg_send![own, parentWindow] };
        if parent == nil {
            return;
        }
        let button: id = msg_send![parent, standardWindowButton: kind];
        if button != nil {
            let _: () = msg_send![button, performSelector: sel!(performClick:) withObject: nil afterDelay: 0f64];
        }
    }
}

#[cfg(test)]
thread_local! {
    /// The traffic lights a check says the shell's window has (none of AppKit's in the checks).
    pub(crate) static LIGHTS: std::cell::RefCell<Option<Vec<Light>>> = const { std::cell::RefCell::new(None) };
    /// The traffic lights pressed through the layer, for the checks.
    pub(crate) static PRESSED: std::cell::RefCell<Vec<u64>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// The backdrop's view among `content`'s, by its identifier.
unsafe fn holder_in(content: id) -> Option<id> {
    unsafe {
        let subviews: id = msg_send![content, subviews];
        let count: usize = msg_send![subviews, count];
        let wanted = ns(IDENTIFIER);
        for i in 0..count {
            let view: id = msg_send![subviews, objectAtIndex: i];
            let identifier: id = msg_send![view, identifier];
            if identifier != nil {
                let same: BOOL = msg_send![identifier, isEqualToString: wanted];
                if same != NO {
                    return Some(view);
                }
            }
        }
        None
    }
}

fn ns(text: &str) -> id {
    let c = std::ffi::CString::new(text).unwrap_or_default();
    unsafe { msg_send![class!(NSString), stringWithUTF8String: c.as_ptr()] }
}
