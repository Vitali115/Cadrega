//! Streamed text revealed frame by frame: apps/renderer/src/smoothTextModel.ts (SmoothText) and
//! the way useSmoothText drives it (smoothText.ts), with the time given by the caller.
//!
//! The core journals streamed text in batches of about 60 ms; shown as it arrives a line jumps
//! a dozen characters at a time. While a record is active, what grew is held back and caught up
//! on every frame: an exponential approach (140 ms) plus 0.02 of a unit per millisecond, so the
//! delay stays near 140 ms at any display rate. A burst past 1,200 units appears at once but for
//! its last 1,200; text that shrinks or restarts is a replacement, nothing held back; with
//! reduced motion nothing rolls; what is still held back when the record ends keeps rolling.
//! Lengths are UTF-16 code units, as `string.length` counts, and the cut never halves a pair.
use crate::js;

pub const CATCH_UP_MS: f64 = 140.0;
/// A burst larger than this appears at once, except for its last characters.
pub const MAX_BACKLOG: usize = 1200;
/// A frame longer than this (a page out of sight) counts as this long.
pub const MAX_FRAME_MS: f64 = 64.0;

#[derive(Debug, Clone, PartialEq)]
pub struct SmoothText {
    /// UTF-16 units at the end of the text that are not shown yet.
    pub hidden: usize,
    pub length: usize,
    /// The fraction of a unit owed to the next frame.
    pub carry: f64,
    pub last: f64,
    /// Rolls that ran to the end: each frees the driver to start frames again.
    pub rounds: u64,
    /// prefers-reduced-motion, read once: nothing rolls.
    pub reduced: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Frame {
    /// More is shown: draw again.
    pub painted: bool,
    /// Another frame is wanted.
    pub more: bool,
}

impl SmoothText {
    pub fn new(text: &str, reduced: bool) -> Self {
        SmoothText { hidden: 0, length: js::utf16_len(text), carry: 0.0, last: 0.0, rounds: 0, reduced }
    }

    /// A render with this text: what grew is held back while `active`. Answers whether anything
    /// is pending.
    pub fn take(&mut self, text: &str, active: bool) -> bool {
        let length = js::utf16_len(text);
        if length != self.length {
            self.hidden = if active && !self.reduced && length > self.length { (self.hidden + length - self.length).min(MAX_BACKLOG) } else { 0 };
            self.length = length;
        }
        self.hidden > 0
    }

    /// Rolling starts: frames count from `now`.
    pub fn start(&mut self, now: f64) {
        self.last = now;
    }

    /// One frame at `now`.
    pub fn frame(&mut self, now: f64) -> Frame {
        let elapsed = (now - self.last).min(MAX_FRAME_MS);
        self.last = now;
        // Exponential approach: fast through a burst, gentle at the writing edge.
        self.carry += self.hidden as f64 * (1.0 - (-elapsed / CATCH_UP_MS).exp()) + 0.02 * elapsed;
        let whole = self.carry.floor();
        let mut painted = false;
        if whole > 0.0 {
            self.carry -= whole;
            self.hidden = self.hidden.saturating_sub(whole as usize);
            painted = true;
        }
        let more = self.hidden > 0;
        if !more {
            self.carry = 0.0;
            self.rounds += 1;
        }
        Frame { painted, more }
    }

    /// What is shown of `text`: all of it but what is held back, never half a surrogate pair.
    /// Read from the end, as far back as is held back (at most `MAX_BACKLOG` units), so a long
    /// answer costs no more than a short one.
    pub fn shown<'a>(&self, text: &'a str) -> &'a str {
        if self.hidden == 0 {
            return text;
        }
        let mut removed = 0;
        for (at, c) in text.char_indices().rev() {
            removed += c.len_utf16();
            if removed >= self.hidden {
                return &text[..at];
            }
        }
        ""
    }
}

/// useSmoothText's own rhythm, for a view that is not React: `render` when the text or `active`
/// changes or a frame painted, `commit` once that render is on screen (the hook's effect: it runs
/// again when pending or the rolls ended change, stopping the frames, and starting them when
/// something is pending), `frame` on every display frame while `rolling`. The rolls ended count
/// so that the frame showing the last character and more text, reaching one render, start the
/// frames again (fixture "a frame that empties the backlog as more arrives").
#[derive(Debug, Clone, PartialEq)]
pub struct SmoothDriver {
    pub text: SmoothText,
    /// Pending at the last render.
    pub pending: bool,
    /// What the hook's effect last ran with: pending, and the rolls ended.
    pub committed: (bool, u64),
    /// Frames are being asked for.
    pub rolling: bool,
}

impl SmoothDriver {
    pub fn new(text: &str, reduced: bool) -> Self {
        SmoothDriver { text: SmoothText::new(text, reduced), pending: false, committed: (false, 0), rolling: false }
    }

    pub fn render(&mut self, text: &str, active: bool) {
        self.pending = self.text.take(text, active);
    }

    pub fn commit(&mut self, now: f64) {
        let deps = (self.pending, self.text.rounds);
        if deps == self.committed {
            return;
        }
        self.committed = deps;
        self.rolling = self.pending;
        if self.pending {
            self.text.start(now);
        }
    }

    /// A display frame; None when no frame was asked for.
    pub fn frame(&mut self, now: f64) -> Option<Frame> {
        if !self.rolling {
            return None;
        }
        let frame = self.text.frame(now);
        self.rolling = frame.more;
        Some(frame)
    }
}
