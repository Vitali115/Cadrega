//! The records a timeline keeps in memory: packages/client/src/window.ts.
use crate::disclosure::CutSide;
use cadrega_core_client::{Item, Page};
use indexmap::IndexMap;
use std::collections::HashSet;

/// Records a timeline keeps in memory. A turn of a long run is several hundred records; the
/// window holds many such turns whole, so a reader scrolling a long chat never meets a turn
/// read in part. Past it, whole runs leave from the far end, never the run being read or the
/// one still working.
pub const TIMELINE_WINDOW: usize = 6000;
/// Records asked per page; the core grows a page to whole runs.
pub const TIMELINE_PAGE: usize = 100;

/// Which end of a window to keep.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Keep {
    Head,
    Tail,
}

/// Keeps `keep` of a window sorted by order, dropping whole runs from the other end until it
/// fits. `protect` (the live run) is never dropped, nor the last run standing: a window over
/// its size is better than a turn in pieces. Answers the range kept.
pub fn fit_window(items: &[&Item], keep: Keep, limit: usize, protect: Option<&str>) -> std::ops::Range<usize> {
    let (mut start, mut end) = (0, items.len());
    if items.len() <= limit {
        return start..end;
    }
    while end - start > limit {
        // The run at the end being dropped, and where it begins or ends.
        let edge = if keep == Keep::Tail { items[start] } else { items[end - 1] };
        if Some(edge.run_id.as_str()) == protect {
            break;
        }
        let mut next = if keep == Keep::Tail { start } else { end };
        if keep == Keep::Tail {
            while next < end && items[next].run_id == edge.run_id {
                next += 1;
            }
        } else {
            while next > start && items[next - 1].run_id == edge.run_id {
                next -= 1;
            }
        }
        if if keep == Keep::Tail { next >= end } else { next <= start } {
            break;
        }
        if keep == Keep::Tail {
            start = next;
        } else {
            end = next;
        }
    }
    start..end
}

/// The direction a page was read in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Direction {
    Latest,
    Older,
    Newer,
}

/// Runs a window holds only in part: a run too long for one page is cut at the page's far
/// edge. A backward page cuts a run's beginning, a forward one its end; a later page in the
/// same direction that reaches past the run completes it.
pub fn cut_runs(current: &IndexMap<String, CutSide>, page: &Page, direction: Direction, kept: &[&Item]) -> IndexMap<String, CutSide> {
    let side = if direction == Direction::Newer { CutSide::Tail } else { CutSide::Head };
    let mut next = if direction == Direction::Latest { IndexMap::new() } else { current.clone() };
    for item in &page.items {
        if next.get(&item.run_id) == Some(&side) && Some(&item.run_id) != page.cut.as_ref() {
            next.shift_remove(&item.run_id);
        }
    }
    if let Some(cut) = &page.cut {
        next.insert(cut.clone(), side);
    }
    let runs: HashSet<&str> = kept.iter().map(|i| i.run_id.as_str()).collect();
    next.retain(|run, _| runs.contains(run.as_str()));
    next
}
