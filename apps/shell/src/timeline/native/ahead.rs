//! Chats laid out before they come in front (docs/shell.md, "The timeline: read and laid out
//! ahead").
//!
//! A swipe brings in a chat whose latest page the timeline read ahead (`Timeline::warm`). In
//! front, the chat shows that page at once, but its blocks used to be laid out only then: 10–30
//! ms in that one frame on the person's chats (2026-11-07), two or three frames missed, swipe
//! after swipe. So the chats a swipe may bring next are laid out beforehand, from that same
//! page, a few milliseconds a frame:
//!
//! - which chats: the shell's walk order (`Frame::neighbours`, the one a switch waits for
//!   first), `CHATS` of them, never one drawn this frame (one crossing keeps its blocks);
//! - at its own column at home (the shell's: its panel open or not, its activity panel), in the
//!   look of the chat in front;
//! - only what shows at its end, the view a chat opens on, bottom first.
//!
//! In front its blocks are made again from the real window (`step_front`), and those laid out
//! here are kept by their keys: `needs_layout` reads the same records, width and look. A chat
//! whose own width differs (its column narrowed by its activity card) is laid out again there.
use super::*;

/// What laying out ahead may spend in a frame: little while the moveset moves (the frame is the
/// crossing's), more at rest.
const MOVING_MS: f64 = 1.5;
const RESTING_MS: f64 = 4.;
/// How many chats are laid out ahead, the likeliest first.
const CHATS: usize = 2;

/// A chat laid out ahead: from which page (when it was read), in which view, at which width
/// and look; and the window it was made from, kept for the frames that finish it.
pub(super) struct Ahead {
    pub(super) made: (f64, TranscriptView, (i32, u64)),
    pub(super) feed: Feed,
    /// The preview contains the resident reading position, so it can lay the list out.
    pub(super) fits: bool,
}

impl NativeTimeline {
    /// One frame's share of laying out the chats a swipe may bring next; true while some is
    /// left for the frames after (the window then draws again, at rest too).
    pub(super) fn lay_out_ahead(&mut self, ahead: &[(String, (f32, f32, f32))], view_of: &dyn Fn(&str) -> TranscriptView, now: f64) -> bool {
        let started = Instant::now();
        let budget = if self.moving { MOVING_MS } else { RESTING_MS };
        // Only the chats still ahead keep what was made for them.
        let next: Vec<(String, (f32, f32, f32))> = ahead.iter().filter(|(c, _)| *c != self.front && !self.drawn_at.contains_key(c)).take(CHATS).cloned().collect();
        self.ahead.retain(|chat, _| next.iter().any(|(c, _)| c == chat));
        for (chat, (w, narrow, h)) in next {
            if started.elapsed().as_secs_f64() * 1000. > budget {
                return true;
            }
            if w <= 0. || h <= 0. {
                continue;
            }
            let Some(read) = self.feed.as_ref().and_then(|f| f.timeline.warm_at(&chat)) else { continue };
            let view = view_of(&chat);
            // At the column it has at home, where `place` puts it when it comes.
            let serves = self.serves;
            let cv = self.chats.entry(chat.clone()).or_insert_with(|| ChatView { serves, ..ChatView::new(&chat) });
            fit_column(cv, w, narrow, h);
            let made = (read, view, cv.laid_for(self.look_generation));
            if self.ahead.get(&chat).is_none_or(|a| a.made != made) {
                let Some(window) = self.feed.as_ref().and_then(|f| f.timeline.warm_window(&chat)) else { continue };
                let feed = Feed::from_window(&chat, window, now);
                let fits = make_blocks(cv, &feed, view, now);
                self.ahead.insert(chat.clone(), Ahead { made, feed, fits });
            }
            if !self.lay_out_end(&chat, view, now, started, budget, false) {
                return true;
            }
        }
        false
    }

    /// Lays out the blocks at a chat's end from its window held ahead, bottom first, until the
    /// budget is spent; true when none is left to lay out. For the `camera` (camera.rs) the
    /// window is the one it read, and what is laid out is what the chat shows where it is (its
    /// end, unless the reader left it elsewhere).
    pub(super) fn lay_out_end(&mut self, chat: &str, view: TranscriptView, now: f64, started: Instant, budget: f64, camera: bool) -> bool {
        let (window_h, look_generation, reduced, frozen) = (self.window.1, self.look_generation, self.reduced_motion, self.frozen);
        let held = if camera { self.shots.get(chat) } else { self.ahead.get(chat) };
        let (Some(ahead), Some(cv), Some(shaper)) = (held, self.chats.get_mut(chat), self.shaper.as_mut()) else { return true };
        let Some(work) = (if cv.narrow { self.narrow_look.as_ref() } else { self.look.as_ref() }) else { return true };
        if !ahead.fits { return true }
        let feed = &ahead.feed;
        let laid_for = cv.laid_for(look_generation);
        let copies = blocks::Copies { until: &cv.copied, now };
        let viewport = cv.list.viewport;
        let end = if camera { cv.list.shown() } else { cv.list.max() };
        // Never laid out, or for another width, look or content; not what animates (it is laid
        // out again each frame in front, not here).
        let stale: Vec<usize> = cv
            .list
            .visible(end - OVERSCAN, end + viewport + OVERSCAN)
            .rev()
            .filter(|&i| {
                let block = &cv.list.items[i].data;
                block.drawn.as_ref().is_none_or(|d| d.laid_for != laid_for || d.signature != blocks::signature(feed, &block.spec, now, copies))
            })
            .collect();
        if stale.is_empty() {
            return true;
        }
        let mut wanted: Vec<(String, String)> = Vec::new();
        let tint_of = super::tinter(&self.tinting.tints, &self.accounts, &self.missed, chat);
        let tint: Option<&dyn Fn(Option<&str>, &str) -> Option<std::sync::Arc<crate::timeline::worklog::tint::Tones>>> = self.tinting.tints.is_some().then_some(&tint_of);
        let mut log = blocks::LogCx {
            references: &self.references,
            look: work,
            data: LogData { items: &feed.timeline.items, turns: &feed.timeline.turns, executions: &cv.executions.1, summaries: &cv.summaries, extra: &self.extra, tint, latest: Some(&feed.latest_sent) },
            settings: LogSettings { view, serves: self.serves, viewport: viewport.max(1.), reduced_motion: reduced, frozen, activity_at: cv.activity.0, plan_docked: self.plan_docked.contains(chat) },
            disclosures: self.disclosures.chat(Some(chat)),
            states: &mut cv.states,
            pictures: &self.picture_sizes,
            wanted: &mut wanted,
            copied: &cv.copied,
            islands: &self.islands.heights,
            editing: None,
            artifact_tiles: self.artifact_on.then_some(&self.artifact_tiles),
        };
        let mut done = true;
        for i in stale {
            if started.elapsed().as_secs_f64() * 1000. > budget {
                done = false;
                break;
            }
            let spec = cv.list.items[i].data.spec.clone();
            let mut drawn = blocks::lay_out(shaper, &work.md, &mut log, feed, &spec, cv.row_width, window_h, now);
            drawn.laid_for = laid_for;
            let height = drawn.laid.height;
            cv.list.items[i].data.drawn = Some(Arc::new(drawn));
            cv.list.set_height(i, height);
            collapse(&mut cv.list, i);
            if i + 1 < cv.list.items.len() {
                collapse(&mut cv.list, i + 1);
            }
            empty_entries(&mut cv.list, i);
        }
        // As in `step_front`: only the pictures never read (none is near a view here).
        self.wanted.extend(wanted.into_iter().filter(|(id, _)| !self.picture_sizes.contains_key(id)));
        if crate::switches::walk_log().is_some() {
            eprintln!("walk {:.0} ahead {} laid in {:.1} ms{}", crate::switches::since_start(), tail(chat), started.elapsed().as_secs_f64() * 1000., if done { ", done" } else { "" });
        }
        done
    }
}

/// A chat's blocks made from a window, as `step_front` makes them: those already laid out are
/// kept by their keys; the list at its end, as a chat opens. A chat read from elsewhere than its
/// end stays where it was read from (`List::replace` holds its block), and a selection stays
/// on its blocks, found again by their keys: put at its end with its selection left on the old
/// rows, the chat came back away from what was read, and a copy cut other blocks' text out of
/// range.
pub(super) fn make_blocks(cv: &mut ChatView, feed: &Feed, view: TranscriptView, now: f64) -> bool {
    let stays = !cv.list.items.is_empty() && !cv.list.pinned;
    let specs = blocks::specs(feed, view, cv.row_width, &cv.smooth, &mut cv.chunks, now);
    // This page was read for a preview. Only the reader in front may replace an older
    // history window with a latest page that lacks its anchor.
    if stays && cv.list.anchor().is_some_and(|(key, _)| !specs.iter().any(|s| s.key == key)) { return false }
    let mut old: HashMap<String, Option<Arc<Drawn>>> = cv.list.items.iter().map(|i| (i.key.clone(), i.data.drawn.clone())).collect();
    let items: Vec<Item<Block>> = specs
        .into_iter()
        .map(|spec| {
            let drawn = old.remove(&spec.key).flatten();
            let height = drawn.as_ref().map_or(spec.estimate, |d| d.laid.height);
            Item::new(spec.key.clone(), spec.gap, height, Block { spec, drawn })
        })
        .collect();
    let top = list::PAD_TOP + if feed.timeline.before.is_some() { list::HISTORY_EDGE } else { 0. };
    let keyed = |p: Option<Pos>, list: &List<Block>| p.and_then(|p| list.items.get(p.row).map(|i| (i.key.clone(), p)));
    let (anchor, head) = (keyed(cv.selection.anchor, &cv.list), keyed(cv.selection.head, &cv.list));
    let origin = cv.selection.origin.and_then(|(a, b)| Some((keyed(Some(a), &cv.list)?, keyed(Some(b), &cv.list)?)));
    if !stays {
        cv.list.pinned = true;
    }
    cv.list.live = feed.timeline.live;
    cv.list.replace(items, top);
    if !stays {
        cv.list.scroll = cv.list.max();
    }
    let back = |k: Option<(String, Pos)>, list: &List<Block>| k.and_then(|(key, p)| list.position(&key).map(|row| Pos { row, ..p }));
    cv.selection.anchor = back(anchor, &cv.list);
    cv.selection.head = back(head, &cv.list);
    cv.selection.origin = origin.and_then(|(a, b)| Some((back(Some(a), &cv.list)?, back(Some(b), &cv.list)?)));
    if cv.selection.anchor.is_none() || cv.selection.head.is_none() {
        cv.selection.clear();
    }
    // In front, made again from the real window.
    cv.made = None;
    cv.view = view;
    true
}
