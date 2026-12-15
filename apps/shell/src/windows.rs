//! What the window shows beyond the chat and its tabs (docs/shell.md, "Windows and panels"):
//! a Bot's panel (bot.rs), the chat floating over a tool (floating.rs), the deck of the
//! agents' pages (deck.rs), and what the pill and the deck ask of the window. This is where
//! they meet the frame: the requests they answer, whether they move, and their chrome.
use crate::layout::Regions;
use crate::model::Panel;
use crate::protocol::Request;
use crate::shell::Shell;
use gpui::{AnyElement, Context, Window};
use std::time::Instant;

impl Shell {
    /// What a page, the pill or the deck asks that is theirs.
    pub(crate) fn windows_request(&mut self, from: &str, request: Request, window: &mut Window, cx: &mut Context<Self>) {
        match request {
            Request::BotPanel { open, width, saved } => self.bot_request(open, width, saved, cx),
            Request::Obstacles { rects } => {
                self.deck_obstacles(from, rects);
                cx.notify();
            }
            Request::Composer { height } => {
                self.floating_foot(from, height, None);
                cx.notify();
            }
            // A card of the deck: its chat in front, and its page in the chat's panel, if the
            // panel has it (as the web build's `showPage`).
            // A page of a chat started under the one in front opens in the front chat's panel
            // (`place`): the person stays on the chat they are on. The tab is given to that
            // panel (`take`), which a later `browser.sync` leaves as it is.
            // A page browsed with no chat (the browser's home: a new chat's tabs) names no chat to
            // go to: it opens in the panel of what is in front, a chat or a new chat of this Mac's
            // (the pill's card, the web deck's over a new chat, which has no place to say).
            Request::PageShow { conversation_id, page_id, place } => {
                let (owner, take, to) = self.page_show_target(conversation_id, place);
                let op = serde_json::json!({ "type": "page.show", "owner": owner, "pageId": page_id, "take": take });
                self.apply(vec![op], cx);
                if let Some(front) = to {
                    self.go_to(front, 1., 0., cx);
                }
            }
            // As the web build's `files.onOpenLocal`: a File tab of the chat in front, as a preview.
            Request::FileOpen { cwd, path } => {
                let Some(owner) = self.current.local() else { return };
                let op = serde_json::json!({ "type": "file.open", "owner": owner, "path": path, "cwd": cwd, "preview": true, "id": crate::header::new_id() });
                self.apply(vec![op], cx);
            }
            Request::WindowShow => {
                if crate::shield::enabled() {
                    crate::shield::fail("refused system handoff (show and activate the shell window)");
                }
                // A picture also keeps the person’s focus in their app; and a Collaudo in the
                // background shows nothing on any screen (collaudo.rs).
                if crate::script::SHIELD.load(std::sync::atomic::Ordering::Relaxed) {
                    eprintln!("window.show: asked, not taken (shielded)");
                } else if crate::collaudo::background() {
                    eprintln!("window.show: asked, not taken (a Collaudo in the background)");
                } else {
                    cx.activate(true);
                    window.activate_window();
                }
            }
            _ => {}
        }
    }

    /// Where a page asked for (`Request::PageShow`) opens: the panel's owner, whether its tab is
    /// given to that panel (`take`), and what comes in front. A page of this Mac names a chat of
    /// this Mac; `place`, the chat or new chat in front, keeps the person where they are. A page of
    /// the browser's home (browsed with no chat, a new chat's tabs) names no chat: with no place it
    /// opens in the panel of what is in front of this Mac's, and nothing is gone to for its profile.
    pub(crate) fn page_show_target(&self, conversation_id: String, place: Option<String>) -> (String, bool, Option<crate::front::Front>) {
        let place = place.filter(|p| !p.is_empty()).or_else(|| self.is_browser_home(&conversation_id).then(|| self.current.local().map(str::to_string)).flatten());
        let take = place.is_some();
        let owner = place.unwrap_or(conversation_id);
        let to = crate::front::Front::here(&owner).filter(|_| !self.is_browser_home(&owner));
        (owner, take, to)
    }

    /// For `--open` checks: a Bot's panel opened by its pill, the floating chat open on its
    /// chat, or reduced to its round button.
    pub(crate) fn windows_check(&mut self, what: &str, cx: &mut Context<Self>) {
        match what {
            "bot-panel" => self.toggle_bot_panel(cx),
            "floating-reduced" => self.floating_reduce(cx),
            _ => self.floating_open(cx),
        }
    }

    /// Whether any of them moves this frame: the window draws the next one too.
    pub(crate) fn windows_moving(&self, now: Instant) -> bool {
        self.bot_moving(now) || self.floating_moving()
    }

    /// Their part of a frame, once the chats are placed: the deck hears about the chat in
    /// front, and their chrome is drawn over the workspace (the Bot panel's edge, the floating
    /// card's title row, edges and ground).
    pub(crate) fn windows(&mut self, regions: &Regions, homes: &[(crate::front::Front, Regions, Panel, f32, f32)], moving: bool, window: &mut Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        self.tell_deck(moving);
        self.pip_frame(moving, window, cx);
        if self.covered() || self.pano_is_open() {
            return Vec::new();
        }
        let front = homes.iter().find(|(chat, ..)| *chat == self.current).map_or(*regions, |(_, r, ..)| *r);
        let mut out = self.bot_chrome(&front, cx);
        out.extend(self.floating_chrome(window, cx));
        out
    }
}
