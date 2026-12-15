//! Hooks awaiting a Windows or Linux implementation.
use crate::broker::Why;
use futures::channel::mpsc::{UnboundedReceiver, unbounded};

pub(crate) struct BrokerWatch;

impl BrokerWatch {
    /// A closed stream ends the listener immediately on platforms without a monitor.
    pub(crate) fn start() -> (Self, UnboundedReceiver<Why>) {
        let (_, events) = unbounded();
        (Self, events)
    }
}

pub(crate) fn desktop_launch() -> bool { false }

pub(crate) fn restore_window(_: &gpui::Window) {}
