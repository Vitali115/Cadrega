//! Whether the Mac has a network, as the island's page read it from `navigator.onLine`: here from
//! the system's own path monitor (Network.framework, which the shell links for the broker's
//! watch). Told when it changes; nothing polls. With no monitor (the checks) the Mac is online.
use crate::shell::Shell;
use gpui::Context;
use std::sync::atomic::{AtomicBool, Ordering};

static ONLINE: AtomicBool = AtomicBool::new(true);

/// Whether the Mac has a network now.
pub fn up() -> bool {
    ONLINE.load(Ordering::Relaxed)
}

/// `nw_path_status_unsatisfied`: no usable route. Anything else (satisfied, satisfiable on
/// demand) is a network, as the page's `onLine` counts it.
#[cfg(not(test))]
const UNSATISFIED: u32 = 2;

#[cfg(not(test))]
unsafe extern "C" {
    fn nw_path_monitor_create() -> *mut std::ffi::c_void;
    fn nw_path_monitor_set_queue(monitor: *mut std::ffi::c_void, queue: *mut std::ffi::c_void);
    fn nw_path_monitor_set_update_handler(monitor: *mut std::ffi::c_void, handler: *const std::ffi::c_void);
    fn nw_path_monitor_start(monitor: *mut std::ffi::c_void);
    fn nw_path_get_status(path: *mut std::ffi::c_void) -> u32;
    fn dispatch_queue_create(label: *const std::ffi::c_char, attr: *const std::ffi::c_void) -> *mut std::ffi::c_void;
}

/// Follows the network for the life of the app, once: a change is told to the window, which
/// reads the island again.
#[cfg(not(test))]
pub fn watch(cx: &mut Context<Shell>) {
    use futures::StreamExt;
    static STARTED: AtomicBool = AtomicBool::new(false);
    if STARTED.swap(true, Ordering::AcqRel) {
        return;
    }
    let (changed, mut changes) = futures::channel::mpsc::unbounded::<()>();
    let handler = block::ConcreteBlock::new(move |path: *mut std::ffi::c_void| {
        let online = unsafe { nw_path_get_status(path) } != UNSATISFIED;
        if ONLINE.swap(online, Ordering::AcqRel) != online {
            let _ = changed.unbounded_send(());
        }
    })
    .copy();
    unsafe {
        let monitor = nw_path_monitor_create();
        if monitor.is_null() {
            return;
        }
        let queue = dispatch_queue_create(c"ai.cadrega.notch.network".as_ptr(), std::ptr::null());
        nw_path_monitor_set_queue(monitor, queue);
        nw_path_monitor_set_update_handler(monitor, &*handler as *const _ as *const std::ffi::c_void);
        nw_path_monitor_start(monitor);
    }
    // The monitor keeps its handler for the life of the app.
    std::mem::forget(handler);
    cx.spawn(async move |this, cx| {
        while changes.next().await.is_some() {
            if this.update(cx, |shell, cx| shell.notch_look_again(cx)).is_err() {
                break;
            }
        }
    })
    .detach();
}

#[cfg(test)]
pub fn watch(_: &mut Context<Shell>) {}
