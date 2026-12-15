use crate::broker::Why;
use cocoa::base::{BOOL, YES, id, nil};
use gpui::Window;
use objc::{msg_send, sel, sel_impl};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use futures::channel::mpsc::{UnboundedReceiver, UnboundedSender, unbounded};
use std::ffi::c_void;

unsafe extern "C" {
    fn cadrega_broker_watch(sender: *mut c_void, notify: extern "C" fn(*mut c_void, bool), release: extern "C" fn(*mut c_void)) -> *mut c_void;
    fn cadrega_broker_unwatch(watch: *mut c_void);
}

extern "C" fn changed(sender: *mut c_void, wake: bool) {
    let sender = unsafe { &*sender.cast::<UnboundedSender<Why>>() };
    let _ = sender.unbounded_send(if wake { Why::Wake } else { Why::Network });
}

extern "C" fn release(sender: *mut c_void) {
    drop(unsafe { Box::from_raw(sender.cast::<UnboundedSender<Why>>()) });
}

pub(crate) struct BrokerWatch(*mut c_void);

impl BrokerWatch {
    pub(crate) fn start() -> (Self, UnboundedReceiver<Why>) {
        let (sender, events) = unbounded();
        let owner = Box::into_raw(Box::new(sender)).cast();
        (Self(unsafe { cadrega_broker_watch(owner, changed, release) }), events)
    }
}

impl Drop for BrokerWatch {
    fn drop(&mut self) { unsafe { cadrega_broker_unwatch(self.0) }; }
}

/// Finder, Dock, Spotlight and login-item launches have launchd as their parent.
pub(crate) fn desktop_launch() -> bool {
    std::os::unix::process::parent_id() == 1
}

/// Restore a minimized window before GPUI activates it.
pub(crate) fn restore_window(window: &Window) {
    let Ok(RawWindowHandle::AppKit(handle)) = HasWindowHandle::window_handle(window).map(|h| h.as_raw()) else { return };
    let view = handle.ns_view.as_ptr() as id;
    unsafe {
        let native: id = msg_send![view, window];
        if native != nil {
            let minimized: BOOL = msg_send![native, isMiniaturized];
            if minimized == YES {
                let _: () = msg_send![native, deminiaturize: nil];
            }
        }
    }
}
