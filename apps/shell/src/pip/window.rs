//! The deck's window (spec-pip-overlay.md §2.2, §2.4): a clear child of the shell's window as large
//! as it, as the native layer's (popover.rs `open_flat`, then `attach`), so it moves, hides
//! and changes Space with it and needs no stepping aside; kept at the shell's size (`place`) and
//! beneath the shell's other children (`beneath`). It lets every press and move through to the
//! shell (`ignoresMouseEvents`) except while the pointer is on a card or a control or a gesture is
//! in course (`interactive`): the shell, which hears every move over its pages, turns it on
//! (`Shell::pip_hit`), the deck turns it off. It is opened and closed once a frame is over (a window
//! is neither opened nor closed while one is drawn), and never in a Collaudo in the background,
//! where `popover::open` gives none and the deck lives without one.
use super::view::PipDeck;
use crate::popover::{self, Place};
use crate::shell::Shell;
use gpui::{AnyWindowHandle, App, Context, Entity, Subscription, Window};

/// The deck's entity and its window.
#[derive(Default)]
pub struct DeckWindow {
    pub deck: Option<Entity<PipDeck>>,
    pub handle: Option<AnyWindowHandle>,
    /// Its window was asked for: opened, or refused (a Collaudo in the background).
    pub windowed: bool,
    size: (f32, f32),
    pub(super) syncing: bool,
    /// Windows of a deck that left, taken off the screen once the frame is over.
    closing: Vec<AnyWindowHandle>,
    /// The shell's other children the window was last put beneath.
    pub(super) beneath: Vec<AnyWindowHandle>,
    pub(super) events: Option<Subscription>,
}

impl DeckWindow {
    /// Whether the window has work waiting for the frame's end: one to open, one to size, one to close.
    pub fn work(&self, size: (f32, f32)) -> bool {
        !self.closing.is_empty() || self.deck.as_ref().is_some_and(|_| !self.windowed || (self.handle.is_some() && self.size != size))
    }

    /// The deck left: its entity goes now, its window once the frame is over.
    pub fn let_go(&mut self) {
        self.closing.extend(self.handle.take());
        self.deck = None;
        self.windowed = false;
        self.events = None;
        self.beneath.clear();
    }

    /// Windows waiting to close, for the checks.
    #[cfg(test)]
    pub fn closing(&self) -> usize {
        self.closing.len()
    }
}

/// Whether the deck's window takes the pointer. AppKit's flag is set once the event that asked is
/// over: inside its own event a window is out of GPUI's hands and could not be reached.
pub fn interactive(handle: AnyWindowHandle, on: bool, cx: &mut App) {
    #[cfg(test)]
    INTERACTIVE.with(|i| i.borrow_mut().push(on));
    cx.defer(move |cx| popover::interactive(handle, on, cx));
}

#[cfg(test)]
thread_local! {
    /// What the deck's window was told, in order, for the checks.
    pub(crate) static INTERACTIVE: std::cell::RefCell<Vec<bool>> = const { std::cell::RefCell::new(Vec::new()) };
}

impl Shell {
    /// The deck's window as the last frame decided it: those of decks that left withdrawn, the
    /// window of the one that shows opened over the shell's and kept at its size.
    pub(super) fn pip_window_sync(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        for handle in std::mem::take(&mut self.pip.window.closing) {
            popover::withdraw(handle, cx);
        }
        let size = (self.frame.width, self.frame.height);
        let w = &mut self.pip.window;
        let Some(deck) = w.deck.clone() else { return };
        let place = Place { at: (0., 0.), size, interactive: false, glass: None };
        if !w.windowed {
            w.windowed = true;
            w.size = size;
            let shown = deck.clone();
            // Flat before it is on screen: no rim, shadow or fade of AppKit's for a frame (popover.rs).
            w.handle = popover::open_flat(window, place, cx, move |_, _| shown);
            if let Some(handle) = w.handle {
                popover::attach(handle, window, cx);
                popover::beneath(handle, &mut w.beneath, cx);
                if deck.read(cx).interactive {
                    interactive(handle, true, cx);
                }
            }
        } else if let Some(handle) = w.handle
            && w.size != size
        {
            w.size = size;
            popover::place(handle, window, place, cx);
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::pip::view::tests::meta;
    use crate::protocol::FromHelper;
    use crate::shell::Shell;
    use gpui::{Entity, TestAppContext, VisualTestContext};
    use serde_json::{Value, json};
    use std::os::unix::net::UnixStream;
    use std::time::Duration;

    /// The shell's real root in a window, with a helper on a socket pair and a core's chats.
    fn shell_window(app: &mut TestAppContext) -> (Entity<Shell>, &mut VisualTestContext, UnixStream) {
        app.update(crate::app::init_test);
        let (helper, wire) = crate::helper::Helper::piped();
        let (shell, cx) = app.add_window_view(|_, cx| {
            let mut shell = Shell::new(helper, cx);
            let fixture = serde_json::from_value(json!({
                "bootstrap": { "conversations": [
                    { "id": "alpha", "title": "Alpha plan", "cwd": "/work/app", "provider": "demo", "state": "completed", "updatedAt": 10 }
                ], "approvals": [], "providers": [], "defaultCwd": "/work/app" },
                "selected": "alpha"
            }))
            .unwrap();
            shell.load_fixture(fixture);
            shell.core = Some(("http://127.0.0.1:9".into(), "test".into()));
            shell.pip.context = Some(chat_at_rest());
            shell
        });
        (shell, cx, wire)
    }

    /// The chat in front at rest in its column, as `Shell::deck_context` gives it.
    fn chat_at_rest() -> crate::deck::DeckContext {
        crate::deck::DeckContext { conversation_id: "alpha".into(), area: Some(crate::protocol::ShellRect { x: 200., y: 50., width: 800., height: 600. }), ..Default::default() }
    }

    fn frames(cx: &mut VisualTestContext, shell: &Entity<Shell>, count: usize) {
        for _ in 0..count {
            shell.update(cx, |_, cx| cx.notify());
            cx.executor().advance_clock(Duration::from_millis(16));
            cx.run_until_parked();
        }
    }

    fn said(wire: &mut UnixStream) -> Vec<Value> {
        use std::io::Read;
        wire.set_nonblocking(true).unwrap();
        let mut data = String::new();
        if let Err(err) = wire.read_to_string(&mut data) {
            assert_eq!(err.kind(), std::io::ErrorKind::WouldBlock);
        }
        data.lines().filter_map(|l| serde_json::from_str(l).ok()).collect()
    }

    fn card(shell: &Entity<Shell>, cx: &mut VisualTestContext, id: &str) {
        shell.update(cx, |s, cx| {
            if s.pip_hear(FromHelper::PipCard { card: crate::protocol::PipCardMeta { rev: 1, ..meta(id, "alpha") }, image: Some(crate::pip::pictures::tests::jpeg(16, 10, [40, 80, 120])) }) {
                cx.notify();
            }
        });
    }

    /// `CADREGA_NATIVE_PIP=0`, the fallback: no deck, no window, nothing of the deck on the wire.
    #[test]
    fn pip_switch_off_makes_no_deck_and_no_window() {
        crate::pip::FORCED.with(|f| f.set(Some(false)));
        let mut app = TestAppContext::single();
        let (shell, cx, mut wire) = shell_window(&mut app);
        frames(cx, &shell, 3);
        said(&mut wire);
        card(&shell, cx, "a");
        frames(cx, &shell, 3);
        shell.update(cx, |s, cx| s.pip_hit(gpui::point(gpui::px(500.), gpui::px(100.)), cx));
        shell.read_with(cx, |s, _| {
            assert!(s.pip.cards.is_empty(), "off: nothing heard");
            assert!(s.pip.window.deck.is_none() && s.pip.window.handle.is_none() && !s.pip.window.windowed);
        });
        assert!(!said(&mut wire).iter().any(|v| v["type"].as_str().is_some_and(|t| t.starts_with("pip.") && t != "pip.context")));
        crate::pip::FORCED.with(|f| f.set(None));
        app.quit();
    }

    #[test]
    fn pip_switch_on_opens_the_window_over_the_chat_and_withdraws_it_after_the_exit() {
        crate::pip::FORCED.with(|f| f.set(Some(true)));
        let mut app = TestAppContext::single();
        let (shell, cx, mut wire) = shell_window(&mut app);
        frames(cx, &shell, 3);
        card(&shell, cx, "a");
        frames(cx, &shell, 4);
        let (handle, deck) = shell.read_with(cx, |s, _| (s.pip.window.handle, s.pip.window.deck.clone()));
        let (handle, deck) = (handle.expect("a window over the shell's"), deck.expect("the deck"));
        assert!(said(&mut wire).iter().any(|v| v["type"] == "pip.showing" && v["front"] == "a"));
        // The picture decoded off the window's thread, then drawn by the deck.
        frames(cx, &shell, 2);
        deck.read_with(cx, |d, _| assert!(d.scene().cards[0].image.is_some() && d.scene().shown));
        // The shell's pointer over the card: the deck's window takes it.
        let r = deck.read_with(cx, |d, _| d.scene().clone());
        let a = r.area.unwrap();
        let (x, y) = ((a.x + a.width - 100.) / r.zoom, (a.y + 60.) / r.zoom);
        super::INTERACTIVE.with(|i| i.borrow_mut().clear());
        shell.update(cx, |s, cx| s.pip_hit(gpui::point(gpui::px(x as f32), gpui::px(y as f32)), cx));
        cx.run_until_parked();
        assert_eq!(super::INTERACTIVE.with(|i| i.borrow().clone()), [true]);
        // Settings over the chat: the deck leaves, lets the pointer go, then its window goes.
        shell.update(cx, |s, cx| {
            s.settings = Some("general".into());
            // What the layout then says (deck.rs `hides_deck`): no column for the deck.
            assert!(s.deck_context(false).area.is_none());
            s.pip.context.as_mut().unwrap().area = None;
            cx.notify();
        });
        frames(cx, &shell, 2);
        assert_eq!(super::INTERACTIVE.with(|i| i.borrow().clone()), [true, false]);
        assert!(said(&mut wire).iter().any(|v| v["type"] == "pip.showing" && v["ids"] == json!([])));
        for _ in 0..30 {
            deck.update(cx, |_, cx| cx.notify());
            frames(cx, &shell, 1);
        }
        shell.read_with(cx, |s, _| assert!(s.pip.window.deck.is_none() && s.pip.window.handle.is_none() && s.pip.window.closing() == 0));
        assert!(crate::popover::WITHDRAWN.with(|w| w.borrow().contains(&handle)));
        // Back on the chat: a deck and a window again.
        shell.update(cx, |s, cx| {
            s.settings = None;
            s.pip.context = Some(chat_at_rest());
            cx.notify();
        });
        frames(cx, &shell, 3);
        shell.read_with(cx, |s, _| assert!(s.pip.window.deck.is_some() && s.pip.window.handle.is_some()));
        crate::pip::FORCED.with(|f| f.set(None));
        app.quit();
    }

    /// A Collaudo in the background has no window (`popover::open` gives none): the deck's state is
    /// kept, nothing panics, and it is let go at once when it has nothing to show.
    #[test]
    fn pip_without_a_window_the_deck_lives_and_goes_at_once() {
        crate::pip::FORCED.with(|f| f.set(Some(true)));
        let mut app = TestAppContext::single();
        let (shell, cx, _wire) = shell_window(&mut app);
        frames(cx, &shell, 3);
        card(&shell, cx, "a");
        frames(cx, &shell, 3);
        // As if the window had been refused.
        shell.update(cx, |s, cx| {
            if let Some(handle) = s.pip.window.handle.take() {
                crate::popover::close(handle, cx);
            }
        });
        card(&shell, cx, "b");
        frames(cx, &shell, 3);
        shell.read_with(cx, |s, cx| {
            assert_eq!(s.pip.cards.len(), 2);
            assert_eq!(s.pip.window.deck.as_ref().unwrap().read(cx).scene().cards.len(), 2, "its state is current");
            assert!(s.pip.window.handle.is_none());
        });
        shell.update(cx, |s, cx| {
            s.pip_hear(FromHelper::PipDock { dock: crate::protocol::PipDock::Pill });
            cx.notify();
        });
        frames(cx, &shell, 1);
        shell.read_with(cx, |s, _| assert!(s.pip.window.deck.is_none() && s.pip.window.closing() == 0));
        crate::pip::FORCED.with(|f| f.set(None));
        app.quit();
    }
}
