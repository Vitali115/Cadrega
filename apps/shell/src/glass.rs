//! Glass (docs/shell.md, "Glass"): the system's material behind the window, as the app's
//! window has it, and behind the popovers, as its menus blur the app beneath them.
//!
//! The app's window is Electron's with `vibrancy: "under-window"`: an NSVisualEffectView of
//! the under-window material, blended behind the window and following its active state,
//! under the page, in a window with a clear background. Where Settings › Appearance gives a
//! region glass, the page paints that region's colour at a part of its opacity over it. The
//! shell's window gets the same view under GPUI's, while some region has glass; GPUI then
//! paints only what the regions paint (chrome.rs, `grounds`).
//!
//! A menu, a card or a tip with glass is its tint at a part of its opacity over the app
//! beneath it, blurred and saturated as CSS's `backdrop-filter: blur(…) saturate(130%)`
//! draws it. In the shell they are windows of their own over the shell's (popover.rs): what is
//! beneath them is another window, so the blur is the window server's, a backdrop layer that
//! sees behind its window, with the filters WebKit gives a CSS backdrop filter on macOS
//! (PlatformCAFiltersCocoa.mm): a Gaussian blur of the CSS radius and a saturation of 1.3.
use cocoa::base::{BOOL, NO, YES, id, nil};
use cocoa::foundation::NSRect;
use objc::{class, msg_send, sel, sel_impl};

// NSVisualEffectMaterial, NSVisualEffectBlendingMode, NSVisualEffectState.
const UNDER_WINDOW_BACKGROUND: i64 = 21;
const BEHIND_WINDOW: i64 = 0;
const FOLLOWS_WINDOW_ACTIVE_STATE: i64 = 0;
// NSViewWidthSizable | NSViewHeightSizable; NSWindowBelow.
const SIZABLE: u64 = 2 | 16;
const BELOW: i64 = -1;

/// The window's material under GPUI's view, as Electron's `vibrancy: "under-window"`, or none.
/// `view` is GPUI's view; the material goes under it in the window's content view.
pub fn window(view: id, on: bool) {
    unsafe {
        let content: id = msg_send![view, superview];
        if content == nil {
            return;
        }
        let found = material_in(content);
        match (on, found) {
            (true, None) => {
                let bounds: NSRect = msg_send![content, bounds];
                let effect: id = msg_send![class!(NSVisualEffectView), alloc];
                let effect: id = msg_send![effect, initWithFrame: bounds];
                let _: () = msg_send![effect, setAutoresizingMask: SIZABLE];
                let _: () = msg_send![effect, setMaterial: UNDER_WINDOW_BACKGROUND];
                let _: () = msg_send![effect, setBlendingMode: BEHIND_WINDOW];
                let _: () = msg_send![effect, setState: FOLLOWS_WINDOW_ACTIVE_STATE];
                let _: () = msg_send![effect, setIdentifier: identifier()];
                let _: () = msg_send![content, addSubview: effect positioned: BELOW relativeTo: nil];
                let _: () = msg_send![effect, release];
            }
            (false, Some(effect)) => {
                let _: () = msg_send![effect, removeFromSuperview];
            }
            _ => {}
        }
    }
}

/// Whether the window is clear with its material behind it.
pub fn is_clear(view: id) -> bool {
    unsafe {
        let content: id = msg_send![view, superview];
        content != nil && material_in(content).is_some()
    }
}

/// Hides the window's material, or shows it again: the checks picture what the window paints
/// over it, as the web build's own picture has what its page paints over it.
pub fn hide_material(view: id, hidden: bool) {
    unsafe {
        let content: id = msg_send![view, superview];
        if content == nil {
            return;
        }
        if let Some(effect) = material_in(content) {
            let _: () = msg_send![effect, setHidden: if hidden { YES } else { NO }];
        }
    }
}

fn identifier() -> id {
    unsafe { msg_send![class!(NSString), stringWithUTF8String: c"cadrega-glass".as_ptr()] }
}

unsafe fn material_in(content: id) -> Option<id> {
    unsafe {
        let subviews: id = msg_send![content, subviews];
        let count: usize = msg_send![subviews, count];
        let name = identifier();
        (0..count).map(|i| -> id { msg_send![subviews, objectAtIndex: i] }).find(|v| {
            let own: id = msg_send![*v, identifier];
            own != nil && {
                let same: BOOL = msg_send![own, isEqualToString: name];
                same != NO
            }
        })
    }
}

/// A popover's backdrop: what is behind its window blurred `blur` points and saturated as
/// CSS's `saturate(130%)`, under GPUI's drawing, or none. In a view of its own under GPUI's
/// (whose layer is GPUI's Metal layer: a sublayer of it would lie over what GPUI draws). The
/// window must be clear. `insets` (`[left, top, right, bottom]` points) keeps the backdrop inside
/// the card bounds of a shadow-padded borderless popover, with `NSViewWidthSizable | NSViewHeightSizable`
/// so fixed insets track resizes. When `corner_radius` is `Some`, clips the backdrop to rounded
/// (or squircle) corners.
pub fn backdrop_in_rect(view: id, blur: Option<f32>, insets: [f32; 4], corner_radius: Option<f32>, squircle: bool) {
    backdrop(view, blur, insets, corner_radius, squircle, None);
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Fog {
    radius: Option<f32>,
    rgb: [u8; 3],
    pad: [f32; 4],
    resize_only: bool,
}

impl Fog {
    fn new(blur: Option<f32>, light: bool, zoom: f32, pad: [f32; 4]) -> Self {
        Self {
            // Bound the native blur before zoom. The feather mask keeps it
            // inside the panel, including when a screen edge trims its padding.
            radius: blur.map(|b| b.clamp(0., 22.) * zoom),
            rgb: if light { [246, 246, 249] } else { [14, 14, 17] },
            pad: pad.map(|p| p * zoom),
            resize_only: false,
        }
    }
}

/// Tint and backdrop share a single mask under Metal. The tint also works without
/// either private class, and when menus have no glass at all.
pub fn fog(view: id, blur: Option<f32>, light: bool, zoom: f32, pad: [f32; 4], resize_only: bool) {
    unsafe {
        let _: () = msg_send![class!(CATransaction), begin];
        let _: () = msg_send![class!(CATransaction), setDisableActions: YES];
        let mut fog = Fog::new(blur, light, zoom, pad);
        fog.resize_only = resize_only;
        backdrop(view, fog.radius, [0.; 4], None, false, Some(fog));
        let _: () = msg_send![class!(CATransaction), commit];
    }
}

/// A light wash fades through the four margins, even when
/// the panel hugs a screen edge. One mask sample spans two AppKit points.
fn fog_mask(w: usize, h: usize, pad: [f32; 4]) -> Vec<u8> {
    let edge = |i: usize, room: f32| {
        if room <= 0. { 0. } else { (1. - i as f32 * 2. / room).max(0.) }
    };
    let axis = |n: usize, before: f32, after: f32| {
        (0..n).map(|i| edge(i, before).max(edge(n-1-i, after))).collect::<Vec<_>>()
    };
    let xs = axis(w, pad[0], pad[2]);
    let ys = axis(h, pad[1], pad[3]);
    let mut rgba = Vec::with_capacity(w * h * 4);
    for y in ys {
        for &x in &xs {
            let t = (x*x + y*y).sqrt().min(1.);
            let alpha = 1. - t*t*(3. - 2.*t);
            rgba.extend_from_slice(&[0, 0, 0, (255. * alpha).round() as u8]);
        }
    }
    rgba
}

unsafe fn fit_mask(mask: id, frame: NSRect, fog: &Fog) {
    unsafe {
        let w = ((frame.size.width / 2.).ceil() as usize).max(2);
        let h = ((frame.size.height / 2.).ceil() as usize).max(2);
        let Some(image) = crate::shot::rgba_image(&fog_mask(w, h, fog.pad), w, h) else { return };
        let _: () = msg_send![mask, setFrame: frame];
        let _: () = msg_send![mask, setContents: image as id];
        crate::shot::release(image);
    }
}

unsafe fn feather(host: id, frame: NSRect, fog: &Fog) {
    unsafe {
        let mask: id = msg_send![class!(CALayer), layer];
        fit_mask(mask, frame, fog);
        let _: () = msg_send![host, setMask: mask];

        let [r, g, b] = fog.rgb.map(|n| f64::from(n) / 255.);
        // Also used when the OS cannot supply the blur filter.
        let opacity = if fog.radius.is_some() { 0.025_f64 } else { 0. };
        let tint: id = msg_send![class!(NSColor), colorWithSRGBRed: r green: g blue: b alpha: opacity];
        let color: id = msg_send![tint, CGColor];
        let scrim: id = msg_send![class!(CALayer), layer];
        let _: () = msg_send![scrim, setFrame: frame];
        let _: () = msg_send![scrim, setBackgroundColor: color];
        let _: () = msg_send![host, addSublayer: scrim];
    }
}

fn backdrop(view: id, blur: Option<f32>, insets: [f32; 4], corner_radius: Option<f32>, squircle: bool, fog: Option<Fog>) {
    unsafe {
        let content: id = msg_send![view, superview];
        if content == nil { return }
        let existing = material_in(content);
        if blur.is_none() && fog.is_none() {
            if let Some(holder) = existing {
                let _: () = msg_send![holder, removeFromSuperview];
            }
            return;
        }
        let bounds: NSRect = msg_send![content, bounds];
        let flipped: BOOL = msg_send![content, isFlipped];
        let y = if flipped != NO { insets[1] as f64 } else { insets[3] as f64 };
        let rect = NSRect::new(
            cocoa::foundation::NSPoint::new(insets[0] as f64, y),
            cocoa::foundation::NSSize::new((bounds.size.width - (insets[0] + insets[2]) as f64).max(0.), (bounds.size.height - (insets[1] + insets[3]) as f64).max(0.)),
        );
        let holder: id = match existing {
            Some(holder) => {
                let _: () = msg_send![holder, setFrame: rect];
                holder
            }
            None => {
                let holder: id = msg_send![class!(NSView), alloc];
                let holder: id = msg_send![holder, initWithFrame: rect];
                let _: () = msg_send![holder, setAutoresizingMask: SIZABLE];
                let _: () = msg_send![holder, setWantsLayer: YES];
                let _: () = msg_send![holder, setIdentifier: identifier()];
                let _: () = msg_send![content, addSubview: holder positioned: BELOW relativeTo: nil];
                let _: () = msg_send![holder, release];
                holder
            }
        };
        let host: id = msg_send![holder, layer];
        if host != nil {
            backdrop_layers(host, blur, corner_radius, squircle, fog);
        }
    }
}

/// The host is the backing layer of our own underlay view.
unsafe fn backdrop_layers(host: id, blur: Option<f32>, corner_radius: Option<f32>, squircle: bool, fog: Option<Fog>) {
    unsafe {
        let inner: NSRect = msg_send![host, bounds];
        if let Some(fog) = &fog {
            // A reveal changes size every frame. Keep the WindowServer filter
            // and the tint alive through the entire resize, including reversals.
            if fog.resize_only {
                let mask: id = msg_send![host, mask];
                let layers: id = msg_send![host, sublayers];
                let count: usize = msg_send![layers, count];
                if mask != nil && count > 0 {
                    for i in 0..count {
                        let layer: id = msg_send![layers, objectAtIndex: i];
                        let _: () = msg_send![layer, setFrame: inner];
                    }
                    fit_mask(mask, inner, fog);
                    return;
                }
            }
            // A style change, in particular Glass OFF, must discard old filters.
            let _: () = msg_send![host, setSublayers: nil];
        }
        let (Some(radius), Some(backdrop_class), Some(filter_class)) =
            (blur, objc::runtime::Class::get("CABackdropLayer"), objc::runtime::Class::get("CAFilter")) else {
            if let Some(fog) = fog { feather(host, inner, &fog); }
            return;
        };
        let gaussian: id = msg_send![filter_class, filterWithType: ns("gaussianBlur")];
        if gaussian == nil {
            if let Some(fog) = fog { feather(host, inner, &fog); }
            return;
        }
        // The model picker preserves the colours of the conversation.
        let filters: id = if fog.is_some() {
            msg_send![class!(NSArray), arrayWithObject: gaussian]
        } else {
            let saturate: id = msg_send![filter_class, filterWithType: ns("colorSaturate")];
            if saturate == nil { return }
            let amount: id = msg_send![class!(NSNumber), numberWithDouble: 1.3_f64];
            let _: () = msg_send![saturate, setValue: amount forKey: ns("inputAmount")];
            msg_send![class!(NSArray), arrayWithObjects: [gaussian, saturate].as_ptr() count: 2usize]
        };
        let sublayers: id = msg_send![host, sublayers];
        let mut layer: id = if sublayers == nil { nil } else { msg_send![sublayers, firstObject] };
        if layer == nil {
            layer = msg_send![backdrop_class, layer];
            let _: () = msg_send![layer, setWindowServerAware: YES];
            // kCALayerWidthSizable | kCALayerHeightSizable
            let _: () = msg_send![layer, setAutoresizingMask: 2u32 | 16u32];
            let _: () = msg_send![host, addSublayer: layer];
        }
        let _: () = msg_send![layer, setFrame: inner];
        let number: id = msg_send![class!(NSNumber), numberWithDouble: radius as f64];
        let _: () = msg_send![gaussian, setValue: number forKey: ns("inputRadius")];
        let normalize: id = msg_send![class!(NSNumber), numberWithBool: YES];
        let _: () = msg_send![gaussian, setValue: normalize forKey: ns("inputNormalizeEdges")];
        let _: () = msg_send![layer, setFilters: filters];
        if let Some(fog) = fog {
            feather(host, inner, &fog);
        }
        if let Some(r) = corner_radius {
            let curve = ns(if squircle { "continuous" } else { "circular" });
            for target in [host, layer] {
                let _: () = msg_send![target, setCornerRadius: r as f64];
                let _: () = msg_send![target, setMasksToBounds: YES];
                let has_curve: BOOL = msg_send![target, respondsToSelector: sel!(setCornerCurve:)];
                if has_curve != NO {
                    let _: () = msg_send![target, setCornerCurve: curve];
                }
            }
        }
    }
}

/// Where a popover's backdrop lies in its content view, in points: `size` centred across the
/// view's `bounds` and at its top (counted from the bottom unless the view is `flipped`).
pub fn top_centre(bounds: (f64, f64), size: (f64, f64), flipped: bool) -> [f64; 4] {
    let y = if flipped { 0. } else { bounds.1 - size.1 };
    [(bounds.0 - size.0) / 2., y, size.0, size.1]
}

/// Lays a popover's backdrop (`backdrop_in_rect`) on what it draws rather than over its whole
/// window: `size` points centred at the top of the window, with `radius` corners. Kept there as the
/// window is resized after (its margins left and right flexible, its top fixed), so a window
/// growing towards what it will show blurs nothing beside what it shows now. Nothing without a
/// backdrop.
pub fn backdrop_onto(view: id, size: (f64, f64), radius: f64, squircle: bool) {
    unsafe {
        let content: id = msg_send![view, superview];
        if content == nil {
            return;
        }
        let Some(holder) = material_in(content) else { return };
        let bounds: NSRect = msg_send![content, bounds];
        let flipped: BOOL = msg_send![content, isFlipped];
        let [x, y, w, h] = top_centre((bounds.size.width, bounds.size.height), size, flipped != NO);
        // NSViewMinXMargin | NSViewMaxXMargin, and the margin away from the top.
        let mask: u64 = 1 | 4 | if flipped != NO { 32 } else { 8 };
        // Its own layer's changes follow at once, never in an animation of their own.
        let _: () = msg_send![class!(CATransaction), begin];
        let _: () = msg_send![class!(CATransaction), setDisableActions: YES];
        let _: () = msg_send![holder, setAutoresizingMask: mask];
        let _: () = msg_send![holder, setFrame: NSRect::new(cocoa::foundation::NSPoint::new(x, y), cocoa::foundation::NSSize::new(w, h))];
        let host: id = msg_send![holder, layer];
        if host != nil {
            let inner: NSRect = msg_send![host, bounds];
            let sublayers: id = msg_send![host, sublayers];
            let layer: id = if sublayers == nil { nil } else { msg_send![sublayers, firstObject] };
            let curve = ns(if squircle { "continuous" } else { "circular" });
            for target in [host, layer] {
                if target == nil {
                    continue;
                }
                if target == layer {
                    let _: () = msg_send![target, setFrame: inner];
                }
                let _: () = msg_send![target, setCornerRadius: radius];
                let _: () = msg_send![target, setMasksToBounds: YES];
                let has_curve: BOOL = msg_send![target, respondsToSelector: sel!(setCornerCurve:)];
                if has_curve != NO {
                    let _: () = msg_send![target, setCornerCurve: curve];
                }
            }
        }
        let _: () = msg_send![class!(CATransaction), commit];
    }
}

fn ns(text: &str) -> id {
    let c = std::ffi::CString::new(text).unwrap_or_default();
    unsafe { msg_send![class!(NSString), stringWithUTF8String: c.as_ptr()] }
}

#[cfg(test)]
mod tests {
    use super::top_centre;

    #[test]
    fn fog_tracks_theme_glass_and_zoom() {
        let pad = crate::popover::VETRO_PAD;
        for light in [true, false] {
            let on = super::Fog::new(Some(10.), light, 1.5, pad);
            assert_eq!(on.radius, Some(15.));
            assert_eq!(super::Fog::new(Some(40.), light, 1., pad).radius, Some(22.));
            assert_eq!(super::Fog::new(Some(0.5), light, 1., pad).radius, Some(0.5));
            assert_eq!(on.pad, pad.map(|p| p * 1.5));
            let off = super::Fog::new(None, light, 1., pad);
            assert_eq!(off.radius, None);
            assert_eq!(off.rgb, on.rgb);
            assert_eq!(off.rgb, if light { [246, 246, 249] } else { [14, 14, 17] });
        }
    }

    #[test]
    fn vetro_native_mask_and_tint_survive_switching_glass_off_and_back_on() {
        use super::*;
        use cocoa::foundation::{NSPoint, NSSize};
        unsafe {
            let pool: id = msg_send![class!(NSAutoreleasePool), new];
            let host: id = msg_send![class!(CALayer), layer];
            let frame = NSRect::new(NSPoint::new(0., 0.), NSSize::new(566., 456.));
            for blur in [Some(18.), None, Some(40.)] {
                let _: () = msg_send![host, setFrame: frame];
                let mut fog = Fog::new(blur, blur.is_none(), 1., crate::popover::VETRO_PAD);
                backdrop_layers(host, fog.radius, None, false, Some(fog));
                let mask: id = msg_send![host, mask];
                assert_ne!(mask, nil);
                let image: id = msg_send![mask, contents];
                assert_ne!(image, nil);
                assert_eq!(crate::shot::image_size(image.cast()), (283, 228));
                let layers: id = msg_send![host, sublayers];
                let count: usize = msg_send![layers, count];
                assert_eq!(count, if blur.is_some() { 2 } else { 1 });
                let scrim: id = msg_send![layers, lastObject];
                let background: id = msg_send![scrim, backgroundColor];
                let tint: id = msg_send![class!(NSColor), colorWithCGColor: background];
                let actual: f64 = msg_send![tint, alphaComponent];
                assert!((actual - if blur.is_some() { 0.025 } else { 0. }).abs() < 0.001);
                let first: id = msg_send![layers, firstObject];
                if blur.is_some() {
                    let filters: id = msg_send![first, filters];
                    let count: usize = msg_send![filters, count];
                    assert_eq!(count, 1);
                    let gaussian: id = msg_send![filters, firstObject];
                    let radius: id = msg_send![gaussian, valueForKey: ns("inputRadius")];
                    let value: f64 = msg_send![radius, doubleValue];
                    assert_eq!(value, fog.radius.unwrap() as f64);
                }
                let _: () = msg_send![host, setFrame: NSRect::new(NSPoint::new(0., 0.), NSSize::new(566., 212.))];
                fog.resize_only = true;
                backdrop_layers(host, fog.radius, None, false, Some(fog));
                let resized: id = msg_send![host, sublayers];
                let start: id = msg_send![resized, firstObject];
                let end: id = msg_send![resized, lastObject];
                assert_eq!((start, end), (first, scrim));
                let image: id = msg_send![mask, contents];
                assert_eq!(crate::shot::image_size(image.cast()), (283, 106));
            }
            let _: () = msg_send![pool, drain];
        }
    }

    #[test]
    fn fog_fades_before_all_edges_and_protects_the_list_corners() {
        for (w, h, pad) in [(283, 228, crate::popover::VETRO_PAD), (150, 100, [12.; 4]), (25, 30, [8.; 4])] {
            let rgba = super::fog_mask(w, h, pad);
            let at = |x, y| rgba[(y*w+x)*4+3];
            assert_eq!(at(w/2, h/2), 255);
            assert!((0..w).all(|x| at(x, 0) == 0 && at(x, h-1) == 0));
            assert!((0..h).all(|y| at(0, y) == 0 && at(w-1, y) == 0));
            assert!((1..w/2).all(|x| at(x-1, h/2) <= at(x, h/2)));
            let [l,t,r,b] = pad.map(|p| (p/2.).ceil() as usize);
            assert!((t..h-b).all(|y| (l..w-r).all(|x| at(x,y) == 255)));
            assert!(at(l/2, t/2) < at(l/2, h/2) && at(l/2, h/2) < 245);
        }
    }

    #[test]
    fn a_backdrop_lies_centred_at_the_top_of_its_window() {
        // A window 300 × 148 points growing towards a card, showing a 212 × 36 line now.
        assert_eq!(top_centre((300., 148.), (212., 36.), false), [44., 112., 212., 36.]);
        assert_eq!(top_centre((300., 148.), (212., 36.), true), [44., 0., 212., 36.]);
        // At rest the window is the capsule itself: the backdrop is all of it.
        assert_eq!(top_centre((212., 36.), (212., 36.), false), [0., 0., 212., 36.]);
    }
}
