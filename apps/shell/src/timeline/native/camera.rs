//! A chat laid out for its picture alone (docs/shell.md, "The side chats in the Panoramica").
//!
//! A side chat shows in the Panoramica by a picture of its timeline, as the chat in front does
//! (timeline/pictures.rs). The chat in front is pictured from what it draws at home; a side
//! chat whose tab is not the one in front has never drawn anything. So its timeline is laid out
//! out of sight from one read of its latest page, as a chat is laid out ahead of a swipe
//! (ahead.rs), and painted once for the picture:
//!
//! - **One read** (`Timeline::warm_now`): the chat is not followed. Nothing is pushed for it,
//!   so a chat that writes costs the window nothing until its picture is taken again, and
//!   how often that is belongs to whoever asks (side_pictures.rs keeps the count).
//! - **Only what shows**, a few milliseconds a frame (`camera_lay_out`'s budget): its blocks
//!   are kept by their keys, so a chat pictured again lays out what changed.
//! - **The chat as it opens**: at its end, nothing opened in it. The camera is a timeline of
//!   its own (side.rs): where the reader left the chat and what they opened in it are the
//!   timeline's that showed it, and its picture from the screen has them. The camera's is
//!   taken only of a chat no timeline shows, or one that changed since it was shown.
use super::ahead::{Ahead, make_blocks};
use super::*;

impl NativeTimeline {
    /// Asks for a chat's latest page again; false with no connection to ask it on.
    pub fn camera_read(&mut self, chat: &str, cx: &mut Context<Self>) -> bool {
        let Some(feed) = self.feed.as_mut() else { return false };
        feed.timeline.warm_now(chat);
        self.send(cx);
        true
    }

    /// When the page held for a chat was read (ms), if one is.
    pub fn camera_read_at(&self, chat: &str) -> Option<f64> {
        self.feed.as_ref()?.timeline.warm_at(chat)
    }

    /// One frame's share of laying a chat out for its picture, from its page read last, in a
    /// column `(width, how much narrower its rows are, its view's height)`: true once all it
    /// shows is laid out (its picture can be taken), false while some is left for the frames
    /// after or its page has not been read.
    pub fn camera_lay_out(&mut self, chat: &str, column: (f32, f32, f32), view: TranscriptView, now: f64, budget: f64, resting: bool) -> bool {
        let started = Instant::now();
        let (w, narrow, h) = column;
        if w <= 0. || h <= 0. || self.shaper.is_none() || self.look.is_none() {
            return false;
        }
        let Some(read) = self.camera_read_at(chat) else { return false };
        let serves = self.serves;
        let cv = self.chats.entry(chat.to_string()).or_insert_with(|| ChatView { serves, ..ChatView::new(chat) });
        cv.activity.update(resting, now);
        fit_column(cv, w, narrow, h);
        let made = (read, view, cv.laid_for(self.look_generation));
        // Made again too when its view was let go meanwhile (`trim`): an empty one made anew
        // would pass for the one laid out, and an empty timeline be pictured.
        if self.shots.get(chat).is_none_or(|a| a.made != made) || cv.list.items.is_empty() {
            let Some(window) = self.feed.as_ref().and_then(|f| f.timeline.warm_window(chat)) else { return false };
            let feed = Feed::from_window(chat, window, now);
            let fits = make_blocks(cv, &feed, view, now);
            self.shots.insert(chat.to_string(), Ahead { made, feed, fits });
            // The window's rows and blocks are this frame's share; their layout is the next ones'.
            return false;
        }
        // Twice: the blocks' real heights, once known, may bring others into what shows.
        for _ in 0..2 {
            if !self.lay_out_end(chat, view, now, started, budget, true) {
                return false;
            }
        }
        // At its end, the end as its blocks' real heights put it.
        if let Some(cv) = self.chats.get_mut(chat)
            && cv.list.pinned
        {
            cv.list.scroll = cv.list.max();
        }
        true
    }

    /// The chats no longer pictured this way let go of what was read and laid out for them.
    pub fn camera_keep(&mut self, chats: &[String]) {
        self.shots.retain(|chat, _| chats.contains(chat));
        self.chats.retain(|chat, _| chats.contains(chat));
    }

    /// The pictures a chat's blocks asked for have been read since they were laid out: what
    /// shows of it is laid out again, at their sizes.
    pub fn camera_reflow(&mut self, chat: &str) {
        let Some(cv) = self.chats.get_mut(chat) else { return };
        let (from, viewport) = (cv.list.shown(), cv.list.viewport);
        for i in cv.list.visible(from - OVERSCAN, from + viewport + OVERSCAN) {
            cv.list.items[i].data.drawn = None;
        }
    }
}
