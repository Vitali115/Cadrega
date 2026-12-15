//! Whether the person can see the window: not covered by another app's, on this Space, not
//! minimised, the app not hidden. AppKit says it as the window's occlusion state; GPUI stops
//! drawing then, and the pages beside it are told to stop too (`shell.sight`), as the web
//! build's window stops its own.
use cocoa::base::{id, nil};
use futures::channel::mpsc::{UnboundedReceiver, UnboundedSender, unbounded};
use objc::declare::ClassDecl;
use objc::runtime::{Class, Object, Sel};
use objc::{class, msg_send, sel, sel_impl};
use std::ffi::c_void;

/// NSWindowOcclusionStateVisible.
const VISIBLE: u64 = 1 << 1;

/// AppKit reports window occlusion and display sleep on different notification centers.
#[derive(Clone, Copy)]
pub enum Change { Window(bool), Displays(bool) }

pub struct Visibility {
    window: bool,
    displays: bool,
}

impl Visibility {
    pub fn new(window: id) -> Self {
        Self { window: shown(window), displays: display_awake(window) }
    }
    pub fn shown(&self) -> bool { self.window && self.displays }
    pub fn update(&mut self, change: Change) -> bool {
        match change {
            Change::Window(value) => self.window = value,
            Change::Displays(value) => self.displays = value,
        }
        self.shown()
    }
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" { fn CGDisplayIsAsleep(display: u32) -> u32; }

fn display_awake(window: id) -> bool {
    unsafe {
        let screen: id = msg_send![window, screen];
        if screen == nil { return true; }
        let description: id = msg_send![screen, deviceDescription];
        let key: id = msg_send![class!(NSString), stringWithUTF8String: c"NSScreenNumber".as_ptr()];
        let number: id = msg_send![description, objectForKey: key];
        if number == nil { return true; }
        let display: u32 = msg_send![number, unsignedIntValue];
        CGDisplayIsAsleep(display) == 0
    }
}

fn observer_class() -> &'static Class {
    if let Some(class) = Class::get("CadregaSight") {
        return class;
    }
    extern "C" fn changed(this: &Object, _: Sel, notification: id) {
        unsafe {
            let sender = *this.get_ivar::<*mut c_void>("sender") as *const UnboundedSender<Change>;
            let window: id = msg_send![notification, object];
            if sender.is_null() || window == nil {
                return;
            }
            let _ = (*sender).unbounded_send(Change::Window(shown(window)));
        }
    }
    extern "C" fn display_changed(this: &Object, selector: Sel, _: id) {
        unsafe {
            let sender = *this.get_ivar::<*mut c_void>("sender") as *const UnboundedSender<Change>;
            if !sender.is_null() { let _ = (*sender).unbounded_send(Change::Displays(selector == sel!(woke:))); }
        }
    }
    let mut decl = ClassDecl::new("CadregaSight", class!(NSObject)).unwrap();
    decl.add_ivar::<*mut c_void>("sender");
    unsafe {
        decl.add_method(sel!(changed:), changed as extern "C" fn(&Object, Sel, id));
        decl.add_method(sel!(slept:), display_changed as extern "C" fn(&Object, Sel, id));
        decl.add_method(sel!(woke:), display_changed as extern "C" fn(&Object, Sel, id));
    }
    decl.register()
}

/// Whether the window is in sight now.
pub fn shown(window: id) -> bool {
    unsafe {
        let state: u64 = msg_send![window, occlusionState];
        state & VISIBLE != 0
    }
}

/// Each change of the window's sight, from now on, for as long as the window lives.
pub fn watch(window: id) -> UnboundedReceiver<Change> {
    let (sender, receiver) = unbounded();
    unsafe {
        let observer: id = msg_send![observer_class(), new];
        // Held by the observer for the app's life, as the observer is by the notification
        // centre: the window is the app's one.
        (*observer).set_ivar::<*mut c_void>("sender", Box::into_raw(Box::new(sender)) as *mut c_void);
        let name: id = msg_send![class!(NSString), stringWithUTF8String: c"NSWindowDidChangeOcclusionStateNotification".as_ptr()];
        let center: id = msg_send![class!(NSNotificationCenter), defaultCenter];
        let _: () = msg_send![center, addObserver: observer selector: sel!(changed:) name: name object: window];
        let workspace: id = msg_send![class!(NSWorkspace), sharedWorkspace];
        let center: id = msg_send![workspace, notificationCenter];
        for (notification, selector) in [(c"NSWorkspaceScreensDidSleepNotification", sel!(slept:)),
                                         (c"NSWorkspaceScreensDidWakeNotification", sel!(woke:))] {
            let name: id = msg_send![class!(NSString), stringWithUTF8String: notification.as_ptr()];
            let _: () = msg_send![center, addObserver: observer selector: selector name: name object: nil];
        }
    }
    receiver
}

/// The window a view is in, or nil.
pub fn window_of(view: id) -> id {
    if view == nil { return nil; }
    unsafe { msg_send![view, window] }
}

/// The window's top left on the desktop, in points from the top left of the main screen
/// (the one with the menu bar), as Electron's `screen` counts: GPUI's `bounds()` counts from
/// the window's own screen, which on any other screen is somewhere else for the helper.
pub fn desktop_origin(view: id) -> Option<(f32, f32)> {
    unsafe {
        let window = window_of(view);
        if window == nil {
            return None;
        }
        let frame: cocoa::foundation::NSRect = msg_send![window, frame];
        let screens: id = msg_send![class!(NSScreen), screens];
        let count: usize = msg_send![screens, count];
        if count == 0 {
            return None;
        }
        let main: id = msg_send![screens, objectAtIndex: 0usize];
        let main: cocoa::foundation::NSRect = msg_send![main, frame];
        Some((frame.origin.x as f32, (main.size.height - (frame.origin.y + frame.size.height)) as f32))
    }
}

/// What of the window's motion AppKit says begins or ends: a live resize (the person dragging
/// an edge) or a change to or from full screen. While either lasts the helper's windows over
/// this one (the deck, apps/desktop/pip-follow.ts) stay aside even when the frame holds still
/// a moment. A move by the title bar has no such pair (its "will move" comes on any press there,
/// a click too): the deck steps aside on the frame's first change instead.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Motion {
    Resize,
    FullScreen,
}

/// The notifications watched, each with what it says.
const MOTIONS: [(&std::ffi::CStr, Motion, bool); 6] = [
    (c"NSWindowWillStartLiveResizeNotification", Motion::Resize, true),
    (c"NSWindowDidEndLiveResizeNotification", Motion::Resize, false),
    (c"NSWindowWillEnterFullScreenNotification", Motion::FullScreen, true),
    (c"NSWindowDidEnterFullScreenNotification", Motion::FullScreen, false),
    (c"NSWindowWillExitFullScreenNotification", Motion::FullScreen, true),
    (c"NSWindowDidExitFullScreenNotification", Motion::FullScreen, false),
];

fn motion_class() -> &'static Class {
    if let Some(class) = Class::get("CadregaMotion") {
        return class;
    }
    extern "C" fn changed(this: &Object, _: Sel, notification: id) {
        unsafe {
            let sender = *this.get_ivar::<*mut c_void>("sender") as *const UnboundedSender<(Motion, bool)>;
            if sender.is_null() {
                return;
            }
            let name: id = msg_send![notification, name];
            let utf8: *const std::os::raw::c_char = msg_send![name, UTF8String];
            if utf8.is_null() {
                return;
            }
            let name = std::ffi::CStr::from_ptr(utf8);
            if let Some((_, motion, on)) = MOTIONS.iter().find(|(n, ..)| *n == name) {
                let _ = (*sender).unbounded_send((*motion, *on));
            }
        }
    }
    let mut decl = ClassDecl::new("CadregaMotion", class!(NSObject)).unwrap();
    decl.add_ivar::<*mut c_void>("sender");
    unsafe { decl.add_method(sel!(changed:), changed as extern "C" fn(&Object, Sel, id)) };
    decl.register()
}

/// Each live resize and full-screen change of the window, as it begins and ends, from now on.
pub fn watch_motion(window: id) -> UnboundedReceiver<(Motion, bool)> {
    let (sender, receiver) = unbounded();
    unsafe {
        let observer: id = msg_send![motion_class(), new];
        // Held for the app's life, as `watch`'s.
        (*observer).set_ivar::<*mut c_void>("sender", Box::into_raw(Box::new(sender)) as *mut c_void);
        let center: id = msg_send![class!(NSNotificationCenter), defaultCenter];
        for (name, ..) in MOTIONS {
            let name: id = msg_send![class!(NSString), stringWithUTF8String: name.as_ptr()];
            let _: () = msg_send![center, addObserver: observer selector: sel!(changed:) name: name object: window];
        }
    }
    receiver
}

/// The window's motion as the notifications left it: what of it is in course.
#[derive(Default, Clone, Copy, Debug, PartialEq, Eq)]
pub struct Moving {
    pub resize: bool,
    pub full_screen: bool,
}

impl Moving {
    pub fn set(&mut self, motion: Motion, on: bool) {
        match motion {
            Motion::Resize => self.resize = on,
            Motion::FullScreen => self.full_screen = on,
        }
    }
    pub fn any(&self) -> bool {
        self.resize || self.full_screen
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn display_waking_respects_window_occlusion() {
        let mut sight = Visibility { window: true, displays: true };
        assert!(!sight.update(Change::Displays(false)));
        assert!(!sight.update(Change::Window(false)));
        assert!(!sight.update(Change::Displays(true)));
        assert!(sight.update(Change::Window(true)));
        assert!(!sight.update(Change::Displays(false)));
        assert!(!sight.update(Change::Window(true)));
        assert!(sight.update(Change::Displays(true)));
    }

    #[test]
    fn a_resize_and_a_full_screen_change_each_hold_the_window_moving_until_their_end() {
        let mut moving = Moving::default();
        assert!(!moving.any());
        moving.set(Motion::Resize, true);
        moving.set(Motion::FullScreen, true);
        moving.set(Motion::Resize, false);
        assert!(moving.any(), "the full-screen change still goes on");
        moving.set(Motion::FullScreen, false);
        assert!(!moving.any());
        // Every pair begins and ends: a will for a did.
        for motion in [Motion::Resize, Motion::FullScreen] {
            let ons = MOTIONS.iter().filter(|(_, m, on)| *m == motion && *on).count();
            let offs = MOTIONS.iter().filter(|(_, m, on)| *m == motion && !*on).count();
            assert!(ons >= 1 && offs >= 1);
        }
    }
}
