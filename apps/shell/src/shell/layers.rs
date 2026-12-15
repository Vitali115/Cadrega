//! The chats of a crossing composited one after the other, each a whole window: its ground, its
//! timeline and its composer, then the next chat's over them (docs/moveset.md, "The chat beside").
//!
//! Drawn by kind instead (every ground, then every timeline, then every composer) the chat coming
//! had its ground under the going chat's rows, and the going chat's composer over the coming
//! chat's rows: from a started chat to a new chat its rows stayed whole through the coming ground
//! and fell only on the going chat's own fade (`motion::Fade`, `1 - u^5`, its knee in one frame),
//! and the new chat's composer, centred, sat on those rows at the coming opacity; back, the new
//! chat's composer stayed over the rows coming until that same knee took it in one frame (the
//! owner's recording 2026-12-07 22.03.43, at 0.58 → 0.60 s and 0.99 → 1.01 s).
use crate::front::Front;

/// What the frame draws of one chat, or of no chat of the crossing, by kind, in its order.
pub(crate) struct Layer<T> {
    pub ground: Vec<T>,
    pub timeline: Vec<T>,
    pub footer: Vec<T>,
}

impl<T> Default for Layer<T> {
    fn default() -> Self {
        Self { ground: Vec::new(), timeline: Vec::new(), footer: Vec::new() }
    }
}

impl<T> Layer<T> {
    /// Back to front: its ground, its timeline, its composer.
    pub(crate) fn into_stack(self) -> impl Iterator<Item = T> {
        self.ground.into_iter().chain(self.timeline).chain(self.footer)
    }
}

/// The frame's native column, each element with the chat it is of: the columns' grounds
/// (column.rs), the timelines (shell/timeline.rs), the composers (composer/host.rs); and what is
/// of no chat (the side chat's ground and what is over it, the diff card's preview).
pub(crate) struct Parts<T> {
    pub ground: Vec<(Option<Front>, T)>,
    pub timeline: Vec<(Option<Front>, T)>,
    pub footer: Vec<(Option<Front>, T)>,
    pub side_ground: Vec<T>,
    pub side_over: Vec<T>,
    pub diff: Option<T>,
}

/// The chats a frame crosses between, back to front: two chats or more, each once; else none,
/// and the frame is drawn by kind, as one chat at rest is (one chat twice is a switch turned
/// back to the chat it left).
pub(crate) fn crossing(chats: Vec<Front>) -> Vec<Front> {
    let twice = chats.iter().enumerate().any(|(i, c)| chats[..i].contains(c));
    if chats.len() < 2 || twice { Vec::new() } else { chats }
}

/// Each chat of `chats` (back to front) with what is its own of the frame's grounds, timelines and
/// composers, and what is of no chat of them (a side chat, a page laid out out of sight), each kept
/// in the order it was drawn in.
fn by_chat<T>(chats: &[Front], ground: Vec<(Option<Front>, T)>, timeline: Vec<(Option<Front>, T)>, footer: Vec<(Option<Front>, T)>) -> (Vec<Layer<T>>, Layer<T>) {
    let mut layers: Vec<Layer<T>> = chats.iter().map(|_| Layer::default()).collect();
    let mut rest = Layer::default();
    let mut sort = |part: Vec<(Option<Front>, T)>, pick: fn(&mut Layer<T>) -> &mut Vec<T>| {
        for (front, element) in part {
            match front.and_then(|f| chats.iter().position(|c| *c == f)) {
                Some(i) => pick(&mut layers[i]).push(element),
                None => pick(&mut rest).push(element),
            }
        }
    };
    sort(ground, |l| &mut l.ground);
    sort(timeline, |l| &mut l.timeline);
    sort(footer, |l| &mut l.footer);
    (layers, rest)
}

/// At home: what goes under the pages' input (the chat going's ground, as a chat's at rest, then
/// the grounds of no chat of the crossing, the side chat's last), and what goes over it, under the
/// panel's chrome: the chat going's timeline and composer, then each chat coming whole, its
/// ground over them, then what is of no chat of the crossing. Out of a crossing, by kind.
pub(crate) fn at_home<T>(chats: &[Front], parts: Parts<T>) -> (Vec<T>, Vec<T>) {
    let Parts { ground, timeline, footer, side_ground, side_over, diff } = parts;
    let (layers, rest) = by_chat(chats, ground, timeline, footer);
    let mut layers = layers.into_iter();
    let first = layers.next().unwrap_or_default();
    let under = first.ground.into_iter().chain(rest.ground).chain(side_ground).collect();
    let over = first.timeline.into_iter().chain(first.footer).chain(layers.flat_map(Layer::into_stack)).chain(rest.timeline).chain(side_over).chain(rest.footer).chain(diff).collect();
    (under, over)
}

/// In the Panoramica, over its ground: each chat's windows (`frames`, one list a chat of `chats`;
/// out of a crossing, one list of them all), each followed by that chat's column, timeline and
/// composer, the chat going under the one coming, then what is of no chat of the crossing.
pub(crate) fn in_pano<T>(chats: &[Front], frames: Vec<Vec<T>>, parts: Parts<T>, floating: Vec<T>) -> Vec<T> {
    let Parts { ground, timeline, footer, side_ground, side_over, diff } = parts;
    let (mut layers, mut rest) = by_chat(chats, ground, timeline, footer);
    // Only the front chat carries its floating card into and out of the grid. Its ground
    // covers the tab window, but must stay underneath its own timeline and composer.
    layers.last_mut().unwrap_or(&mut rest).ground.extend(floating);
    let mut layers = layers.into_iter();
    let mut stack = Vec::new();
    for windows in frames {
        stack.extend(windows);
        stack.extend(layers.next().into_iter().flat_map(Layer::into_stack));
    }
    stack.extend(layers.flat_map(Layer::into_stack));
    stack.extend(rest.ground.into_iter().chain(side_ground).chain(rest.timeline).chain(side_over).chain(rest.footer).chain(diff));
    stack
}

/// The elements alone, for what asks for them with no crossing: as they were tagged.
#[cfg(test)]
pub(crate) fn untagged<T>(part: Vec<(Option<Front>, T)>) -> Vec<T> {
    part.into_iter().map(|(_, element)| element).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::motion::{Fade, coverage};

    fn here(id: &str) -> Front {
        Front::here(id).unwrap()
    }

    type Tagged = Vec<(Option<Front>, &'static str)>;

    /// A frame's parts with `from` and `to` both drawn, and a side chat and a composer laid out
    /// out of sight that are of neither.
    fn parts(from: &Front, to: &Front) -> Parts<&'static str> {
        let tag = |f: &Front, name: &'static str| (Some(f.clone()), name);
        let (ground, timeline, footer): (Tagged, Tagged, Tagged) = (
            vec![tag(from, "from ground"), tag(to, "to ground")],
            vec![tag(from, "from timeline"), tag(to, "to timeline"), (Some(here("side")), "side timeline")],
            vec![tag(from, "from footer"), tag(to, "to footer"), (None, "pending footer")],
        );
        Parts { ground, timeline, footer, side_ground: vec!["side ground"], side_over: vec!["side over"], diff: Some("diff") }
    }

    /// A started chat going and the new chat coming, and back, at home (a switch, `self.switch`):
    /// every part of the chat going is under every part of the chat coming, whichever has a
    /// timeline, the chat going's ground under the pages' input as at rest.
    #[test]
    fn at_home_each_chat_is_one_layer() {
        let (started, new) = (here("verifica"), Front::new_chat());
        for (from, to) in [(&started, &new), (&new, &started)] {
            let chats = crossing(vec![from.clone(), to.clone()]);
            let (under, over) = at_home(&chats, parts(from, to));
            assert_eq!(under, ["from ground", "side ground"], "{from} → {to}");
            assert_eq!(over, ["from timeline", "from footer", "to ground", "to timeline", "to footer", "side timeline", "side over", "pending footer", "diff"], "{from} → {to}");
        }
    }

    /// The same crossing in the Panoramica (`pano.cross`): each chat's windows, then its column,
    /// timeline and composer; the chat coming's windows over the chat going's composer.
    #[test]
    fn in_the_panoramica_each_chat_is_one_layer() {
        let (started, new) = (here("verifica"), Front::new_chat());
        for (from, to) in [(&started, &new), (&new, &started)] {
            let chats = crossing(vec![from.clone(), to.clone()]);
            let stack = in_pano(&chats, vec![vec!["from window"], vec!["to window", "to tab window"]], parts(from, to), vec!["floating"]);
            assert_eq!(
                stack,
                ["from window", "from ground", "from timeline", "from footer", "to window", "to tab window", "to ground", "floating", "to timeline", "to footer", "side ground", "side timeline", "side over", "pending footer", "diff"],
                "{from} → {to}"
            );
        }
    }

    /// Out of a crossing, and with one chat twice (a switch turned back to the chat it left),
    /// everything is drawn by kind, in the order it always was: at home every ground under the
    /// pages' input, then every timeline, what is over the side chat, every composer; in the
    /// Panoramica every window, then the columns, the timelines, the composers.
    #[test]
    fn out_of_a_crossing_the_order_is_by_kind() {
        let (a, b) = (here("a"), here("b"));
        for chats in [vec![a.clone()], vec![a.clone(), a.clone()], Vec::new()] {
            let chats = crossing(chats);
            assert!(chats.is_empty());
            let (under, over) = at_home(&chats, parts(&a, &b));
            assert_eq!(under, ["from ground", "to ground", "side ground"]);
            assert_eq!(over, ["from timeline", "to timeline", "side timeline", "side over", "from footer", "to footer", "pending footer", "diff"]);
            let stack = in_pano(&chats, vec![vec!["from window", "to window"]], parts(&a, &b), vec!["floating"]);
            assert_eq!(stack, ["from window", "to window", "from ground", "to ground", "floating", "side ground", "from timeline", "to timeline", "side timeline", "side over", "from footer", "to footer", "pending footer", "diff"]);
        }
        assert_eq!(untagged(vec![(Some(a), 5), (None, 6)]), [5, 6]);
    }

    /// The going chat's rows as they show, each frame of a crossing at 60 Hz, on its whole ground
    /// (`motion::Fade`): stacked by kind, they were the going chat's own opacity, whole for most of
    /// the crossing and more than halved in one frame; stacked by chat, the coming chat's opaque
    /// ground takes them, and no frame takes much more of them than an even share, both ways and
    /// for a crossing turned back half way.
    #[test]
    fn the_rows_going_fall_without_a_step() {
        const FRAMES: usize = 6;
        for fade in [Fade::FRESH, Fade::reversed(0.6, 0.95), Fade::reversed(0.3, 1.)] {
            let at = |i: usize| fade.at(i as f32 / FRAMES as f32);
            let mut by_kind = Vec::new();
            let mut by_chat = Vec::new();
            for i in 0..=FRAMES {
                let (coming, going) = at(i);
                // By kind: the coming ground under the going rows.
                by_kind.push(going);
                // By chat: the going rows under the coming ground.
                by_chat.push(going * (1. - coming));
                // Never a hole: the two grounds cover the pixel (motion.rs, 93 % at least).
                assert!(coverage(coming, going) > 0.92, "{fade:?} at {i}");
            }
            let step = |seen: &[f32]| seen.windows(2).map(|w| w[0] - w[1]).fold(0f32, f32::max);
            let share = by_chat[0] / FRAMES as f32;
            assert!(by_chat.windows(2).all(|w| w[1] <= w[0] + 1e-6), "{fade:?}: {by_chat:?}");
            assert!(by_chat[FRAMES] < 1e-6, "{fade:?}: {by_chat:?}");
            assert!(step(&by_chat) <= 2.2 * share, "{fade:?}: by chat {by_chat:?}");
            if fade == Fade::FRESH {
                // What the recording showed, by kind: a step of over twice and a half the even share.
                assert!(step(&by_kind) > 2.5 * share, "{by_kind:?}");
            }
        }
    }
}
