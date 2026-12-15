//! Which side chat is pictured next, and when (docs/shell.md, "The side chats in the
//! Panoramica").
//!
//! Every side chat of the panel shows in the Panoramica by a picture (side_pictures.rs). A
//! picture is taken by reading the chat's latest page once and laying out what shows of it
//! (timeline/native/camera.rs): cheap, but not free, and ten chats may write at once. So the
//! pictures are taken one at a time, in a round, and the round has a pace that does not grow
//! with the chats:
//!
//! - **A chat at rest costs nothing.** Its picture stands for it as the chats' list last said
//!   it (`Stamp`: when it last changed, its running turn): taken once after it changes, never
//!   looked at again until it does.
//! - **A chat at work** the Panoramica shows is followed there by a timeline of its own, which
//!   pictures it as it writes (side_pictures.rs `side_follow`): the round leaves it alone. The
//!   chats at work past those it has room to follow are pictured again by the camera, no
//!   sooner than `MOVING_EVERY` after their last picture and never more than one chat every
//!   `MOVING_PACE`: four pictures a second in all. Out of the Panoramica nobody sees a chat
//!   at work: it is pictured once, when its turn ends.
//! - **Catching up** (a tab just opened, a turn just ended, the Panoramica just opened on
//!   pictures taken before it did): one after the other, `CATCH_UP` apart.
//! - **A tab the pointer is over** is about to be chosen: its chat is pictured as one the
//!   Panoramica shows, so that coming in front it shows where the chat is now, not where it
//!   was when its picture was taken some minutes ago (the side chats' timeline lays it out
//!   for its picture, and shows that until the chat's page is read).
//! - **While something moves** (the Panoramica opening or closing, a chat crossing, a switch, a
//!   resize) the frames are the motion's. In the Panoramica the catching up goes on (a window
//!   comes in showing the present, not a picture some turns old that changes once it lands);
//!   the pictures taken again of chats at work wait for the calm. Out of it, everything does.
//! - **A read that fails** is not asked again for `BACK_OFF`.
//!
//! No clock runs for it: the round is looked at when the window draws, and says how long until
//! the next picture is due, for one timer.
use std::collections::HashMap;
use std::time::{Duration, Instant};

/// Between two pictures that bring a chat up to date.
pub const CATCH_UP: Duration = Duration::from_millis(40);
/// Between two pictures of chats at work: four a second at most, however many they are.
pub const MOVING_PACE: Duration = Duration::from_millis(250);
/// A chat at work is pictured again no sooner than this after its last picture.
pub const MOVING_EVERY: Duration = Duration::from_millis(1000);
/// A chat whose page could not be read is left alone this long.
pub const BACK_OFF: Duration = Duration::from_secs(10);
/// A picture asked for and not back after this long is given up (the read, or the GPU).
pub const GIVE_UP: Duration = Duration::from_secs(3);

/// What a picture stands for: the chat as the chats' list said it (its last change, its turn)
/// and the look it was drawn in (the theme, the style, the chat's view): a picture taken in
/// another look is of another drawing.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Stamp {
    pub updated: u64,
    pub run: Option<String>,
    pub look: u64,
}

/// A side chat of the panel, as the round sees it this frame.
#[derive(Clone, Debug)]
pub struct Tab {
    pub chat: String,
    pub stamp: Stamp,
    /// A turn runs in it.
    pub running: bool,
    /// It has a picture, and one of the size it shows at.
    pub pictured: bool,
    pub fits: bool,
    /// The pointer is over its tab.
    pub wanted: bool,
    /// A timeline of its own follows it in the Panoramica, and pictures it as it writes.
    pub followed: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Next {
    /// This chat's picture is taken now.
    Shoot(String),
    /// Nothing now; something is due this long from now.
    Wait(Duration),
    /// Nothing until a chat changes.
    Nothing,
}

struct Seen {
    stamp: Stamp,
    at: Instant,
}

#[derive(Default)]
pub struct Round {
    /// What each chat's last picture was taken of, and when it was asked.
    seen: HashMap<String, Seen>,
    /// When the last picture was asked.
    last: Option<Instant>,
    /// The chats whose read failed, and until when they are left alone.
    failed: HashMap<String, Instant>,
    /// Since when the Panoramica has shown them: a picture of a chat at work taken before is
    /// caught up with, not paced.
    opened: Option<Instant>,
}

impl Round {
    /// The next picture to take among `tabs`. `open`: the Panoramica shows them (chats at work
    /// are pictured again); `calm`: nothing moves (a picture that brings one up to date waits
    /// for it).
    pub fn next(&mut self, tabs: &[Tab], open: bool, calm: bool, now: Instant) -> Next {
        self.note_open(open, now);
        let opened = self.opened;
        let since_last = self.last.map(|l| now.saturating_duration_since(l));
        // How long until a shot `pace` after the last one may start.
        let until = |pace: Duration| since_last.map_or(Duration::ZERO, |d| pace.saturating_sub(d));
        let mut wait: Option<Duration> = None;
        let mut soonest = |d: Duration| wait = Some(wait.map_or(d, |w: Duration| w.min(d)));
        // The oldest picture first among those due now.
        let mut due: Option<(&Tab, Duration)> = None;
        for tab in tabs {
            if let Some(until) = self.failed.get(&tab.chat).filter(|u| **u > now) {
                soonest(until.saturating_duration_since(now));
                continue;
            }
            let seen = self.seen.get(&tab.chat);
            let age = seen.map(|s| now.saturating_duration_since(s.at));
            let changed = seen.is_none_or(|s| s.stamp != tab.stamp);
            // Never pictured, or pictured at another size: at once. At rest: once it changed.
            // At work: only where it shows, again every so often.
            let pace = if !tab.pictured || seen.is_none() {
                (open || calm).then_some(CATCH_UP)
            } else if !tab.fits {
                // Of another size (the window resized since): taken again where it shows, not
                // for every tab at home at each resize.
                open.then_some(CATCH_UP)
            } else if !tab.running {
                (changed && (open || calm)).then_some(CATCH_UP)
            } else if !open && !tab.wanted {
                None
            } else {
                let before = seen.is_some_and(|s| opened.is_some_and(|o| s.at < o));
                match age {
                    _ if before => Some(CATCH_UP),
                    // About to be chosen: now, unless just pictured.
                    Some(age) if tab.wanted && age >= MOVING_EVERY => Some(CATCH_UP),
                    // Its own timeline pictures it.
                    _ if tab.followed => None,
                    _ if !calm => None,
                    Some(age) if age < MOVING_EVERY => {
                        soonest(MOVING_EVERY - age);
                        None
                    }
                    _ => Some(MOVING_PACE),
                }
            };
            let Some(pace) = pace else { continue };
            let left = until(pace);
            if !left.is_zero() {
                soonest(left);
                continue;
            }
            // Those never pictured before every other, then the oldest picture.
            let rank = if seen.is_none() || !tab.pictured { Duration::MAX } else { age.unwrap_or(Duration::MAX) };
            if due.is_none_or(|(_, r)| rank > r) {
                due = Some((tab, rank));
            }
        }
        match (due, wait) {
            (Some((tab, _)), _) => Next::Shoot(tab.chat.clone()),
            (None, Some(wait)) => Next::Wait(wait),
            (None, None) => Next::Nothing,
        }
    }

    /// Whether the Panoramica shows the side chats now: said at every frame, whether a picture
    /// is on its way or not (one closed and opened again during a shot opened again).
    pub fn note_open(&mut self, open: bool, now: Instant) {
        if !open {
            self.opened = None;
        } else if self.opened.is_none() {
            self.opened = Some(now);
        }
    }

    /// A picture of `chat` as `stamp` says it was asked.
    pub fn asked(&mut self, chat: &str, stamp: Stamp, now: Instant) {
        self.seen.insert(chat.to_string(), Seen { stamp, at: now });
        self.last = Some(now);
        self.failed.remove(chat);
    }

    /// A chat pictured from the screen (the side chat in front, at home): its picture stands
    /// for it as it is, and the round's pace is not spent.
    pub fn noted(&mut self, chat: &str, stamp: Stamp, now: Instant) {
        self.seen.insert(chat.to_string(), Seen { stamp, at: now });
    }

    /// Its page could not be read, or its picture never came: asked again after the back off,
    /// as one never pictured.
    pub fn failed(&mut self, chat: &str, now: Instant) {
        self.seen.remove(chat);
        self.failed.insert(chat.to_string(), now + BACK_OFF);
    }

    /// Only the chats that still have a picture, or are tabs now, are remembered: a chat back
    /// among the tabs with its picture kept is pictured again only if it changed meanwhile.
    pub fn keep(&mut self, kept: impl Fn(&str) -> bool) {
        self.seen.retain(|chat, _| kept(chat));
        self.failed.retain(|chat, _| kept(chat));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tab(chat: &str, updated: u64, running: bool, pictured: bool) -> Tab {
        Tab { chat: chat.into(), stamp: Stamp { updated, run: running.then(|| "r".into()), look: 0 }, running, pictured, fits: pictured, wanted: false, followed: false }
    }

    #[test]
    fn a_picture_of_another_look_or_another_size_is_taken_again_where_it_shows() {
        let mut round = Round::default();
        let t = Instant::now();
        let a = tab("a", 1, false, true);
        round.asked("a", a.stamp.clone(), t);
        // The theme changed: the chat did not, its drawing did.
        let themed = Tab { stamp: Stamp { look: 7, ..a.stamp.clone() }, ..a.clone() };
        assert_eq!(round.next(&[themed], false, true, t + ms(5000)), Next::Shoot("a".into()));
        // The window resized: at home it waits, in the Panoramica it is taken again.
        let resized = Tab { fits: false, ..a };
        assert_eq!(round.next(&[resized.clone()], false, true, t + ms(5000)), Next::Nothing);
        assert_eq!(round.next(&[resized], true, true, t + ms(5000)), Next::Shoot("a".into()));
    }

    #[test]
    fn the_panoramica_opened_again_during_a_shot_catches_up_again() {
        let mut round = Round::default();
        let t = Instant::now();
        let a = tab("a", 1, true, true);
        assert_eq!(round.next(&[], true, true, t), Next::Nothing);
        round.asked("a", a.stamp.clone(), t + ms(10));
        // Closed and opened again while that shot was on its way: nobody asked `next` meanwhile.
        round.note_open(false, t + ms(20));
        round.note_open(true, t + ms(400));
        assert_eq!(round.next(&[a], true, true, t + ms(450)), Next::Shoot("a".into()));
    }

    #[test]
    fn a_chat_its_own_timeline_follows_is_left_to_it_once_it_is_up_to_date() {
        let mut round = Round::default();
        let t = Instant::now();
        // Pictured before the Panoramica opened: caught up with once, by the camera.
        round.asked("a", Stamp { updated: 1, run: Some("r".into()), look: 0 }, t);
        let a = Tab { followed: true, ..tab("a", 5, true, true) };
        assert_eq!(round.next(&[a.clone()], true, true, t + ms(2000)), Next::Shoot("a".into()));
        round.asked("a", a.stamp.clone(), t + ms(2000));
        // Then never again while it is followed, however long it writes.
        for later in [3000, 10_000, 60_000] {
            assert_eq!(round.next(&[Tab { stamp: Stamp { updated: later, run: Some("r".into()), look: 0 }, ..a.clone() }], true, true, t + ms(later)), Next::Nothing);
        }
        // Its own timeline noting a picture counts as one: no catching up after it.
        let mut round = Round::default();
        round.asked("b", Stamp { updated: 1, run: Some("r".into()), look: 0 }, t);
        let b = Tab { followed: true, ..tab("b", 5, true, true) };
        assert_eq!(round.next(&[], true, true, t + ms(1000)), Next::Nothing);
        round.noted("b", b.stamp.clone(), t + ms(1010));
        assert_eq!(round.next(&[b], true, true, t + ms(1020)), Next::Nothing);
    }

    #[test]
    fn a_tab_under_the_pointer_is_pictured_as_it_is_now_before_it_is_chosen() {
        let mut round = Round::default();
        let t = Instant::now();
        let a = tab("a", 1, true, true);
        round.asked("a", a.stamp.clone(), t);
        // At work, out of the Panoramica: left alone for minutes.
        assert_eq!(round.next(&[a.clone()], false, true, t + ms(90_000)), Next::Nothing);
        // The pointer over its tab: pictured now, and once a second while it stays there.
        let over = Tab { wanted: true, ..a };
        assert_eq!(round.next(&[over.clone()], false, true, t + ms(90_000)), Next::Shoot("a".into()));
        round.asked("a", over.stamp.clone(), t + ms(90_000));
        assert_eq!(round.next(&[over.clone()], false, true, t + ms(90_300)), Next::Wait(ms(700)));
        assert_eq!(round.next(&[over], false, true, t + ms(91_000)), Next::Shoot("a".into()));
    }
    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    #[test]
    fn a_chat_at_rest_is_pictured_once_and_again_only_when_it_changes() {
        let mut round = Round::default();
        let t = Instant::now();
        let a = tab("a", 1, false, false);
        assert_eq!(round.next(&[a.clone()], false, true, t), Next::Shoot("a".into()));
        round.asked("a", a.stamp.clone(), t);
        let a = tab("a", 1, false, true);
        // Pictured, unchanged: nothing, in the Panoramica or out of it, however long after.
        assert_eq!(round.next(&[a.clone()], true, true, t + ms(10_000)), Next::Nothing);
        assert_eq!(round.next(&[a], false, true, t + ms(10_000)), Next::Nothing);
        // It changed (a turn ended): once more.
        let a = tab("a", 2, false, true);
        assert_eq!(round.next(&[a.clone()], false, true, t + ms(10_000)), Next::Shoot("a".into()));
        round.asked("a", a.stamp.clone(), t + ms(10_000));
        assert_eq!(round.next(&[a], false, true, t + ms(10_050)), Next::Nothing);
    }

    #[test]
    fn out_of_the_panoramica_a_chat_at_work_is_left_alone_and_nothing_is_taken_while_things_move() {
        let mut round = Round::default();
        let t = Instant::now();
        let a = tab("a", 1, true, true);
        round.asked("a", a.stamp.clone(), t);
        let a = tab("a", 9, true, true);
        assert_eq!(round.next(&[a.clone()], false, true, t + ms(5000)), Next::Nothing);
        // The Panoramica opening on it catches up with it at once (its picture is from before).
        assert_eq!(round.next(&[a], true, true, t + ms(5000)), Next::Shoot("a".into()));
        // A tab never pictured waits for the calm out of the Panoramica, not in it.
        let b = tab("b", 1, false, false);
        assert_eq!(round.next(&[b.clone()], false, false, t), Next::Nothing);
        assert_eq!(round.next(&[b], true, false, t + ms(100)), Next::Shoot("b".into()));
        // While the Panoramica moves, a chat at work pictured in it waits for the calm to be
        // pictured again; one that changed and rests is caught up with, there and not outside.
        let mut round = Round::default();
        assert_eq!(round.next(&[], true, true, t), Next::Nothing);
        round.asked("d", Stamp { updated: 1, run: Some("r".into()), look: 0 }, t);
        let d = [tab("d", 2, true, true)];
        assert_eq!(round.next(&d, true, false, t + ms(5000)), Next::Nothing);
        assert_eq!(round.next(&d, true, true, t + ms(5000)), Next::Shoot("d".into()));
        round.asked("c", Stamp { updated: 1, run: None, look: 0 }, t);
        let c = [tab("c", 2, false, true)];
        assert_eq!(round.next(&c, true, false, t + ms(5000)), Next::Shoot("c".into()));
        assert_eq!(round.next(&c, false, false, t + ms(5000)), Next::Nothing);
    }

    #[test]
    fn chats_at_work_share_four_pictures_a_second_however_many_they_are() {
        for chats in [2usize, 10, 20] {
            let mut round = Round::default();
            let start = Instant::now();
            let names: Vec<String> = (0..chats).map(|i| format!("c{i}")).collect();
            assert_eq!(round.next(&[], true, true, start), Next::Nothing);
            for name in &names {
                round.noted(name, Stamp { updated: 1, run: Some("r".into()), look: 0 }, start);
            }
            // Ten seconds of the Panoramica, looked at every 8 ms as a window drawing would.
            let mut shots: HashMap<String, usize> = HashMap::new();
            let mut total = 0;
            for step in 0..1250u64 {
                let now = start + ms(step * 8);
                let tabs: Vec<Tab> = names.iter().map(|n| tab(n, 1 + step, true, true)).collect();
                if let Next::Shoot(chat) = round.next(&tabs, true, true, now) {
                    round.asked(&chat, tabs.iter().find(|t| t.chat == chat).unwrap().stamp.clone(), now);
                    *shots.entry(chat).or_default() += 1;
                    total += 1;
                }
            }
            // Four a second at most in all; with two chats, one a second each.
            assert!(total <= 41, "{chats} chats: {total} pictures in 10 s");
            if chats == 2 {
                assert!((18..=22).contains(&total), "two chats: {total}");
            } else {
                assert!(total >= 36, "{chats} chats: {total}");
            }
            // Every chat has its turn: none starves, none is taken twice as often as another.
            let (least, most) = (names.iter().map(|n| shots.get(n).copied().unwrap_or(0)).min().unwrap(), shots.values().copied().max().unwrap());
            assert!(least >= 1 && most - least <= 1, "{chats} chats: {least} to {most} each");
        }
    }

    #[test]
    fn what_is_due_later_is_said_for_one_timer_and_a_failed_read_backs_off() {
        let mut round = Round::default();
        let t = Instant::now();
        let a = tab("a", 1, true, true);
        // The Panoramica open, the chat pictured in it.
        assert_eq!(round.next(&[], true, true, t), Next::Nothing);
        round.asked("a", a.stamp.clone(), t);
        // At work, just pictured: due again a second after.
        assert_eq!(round.next(&[a.clone()], true, true, t + ms(400)), Next::Wait(ms(600)));
        assert_eq!(round.next(&[a.clone()], true, true, t + ms(1000)), Next::Shoot("a".into()));
        // Its read failed: left alone for the back off, then asked again.
        round.failed("a", t + ms(1000));
        assert_eq!(round.next(&[a.clone()], true, true, t + ms(2000)), Next::Wait(BACK_OFF - ms(1000)));
        assert_eq!(round.next(&[a], true, true, t + ms(1000) + BACK_OFF), Next::Shoot("a".into()));
        // A chat with no picture left and no tab is forgotten.
        round.keep(|_| false);
        assert_eq!(round.next(&[tab("a", 1, false, true)], false, true, t + ms(60_000)), Next::Shoot("a".into()));
    }

    #[test]
    fn catching_up_goes_one_after_the_other_those_never_pictured_first() {
        let mut round = Round::default();
        let t = Instant::now();
        round.asked("old", Stamp { updated: 1, run: None, look: 0 }, t);
        let tabs = [tab("old", 2, false, true), tab("new", 1, false, false)];
        let later = t + ms(500);
        assert_eq!(round.next(&tabs, true, true, later), Next::Shoot("new".into()));
        round.asked("new", tabs[1].stamp.clone(), later);
        // The next one no sooner than the catch up's pace.
        assert_eq!(round.next(&[tab("old", 2, false, true), tab("new", 1, false, true)], true, true, later + ms(10)), Next::Wait(CATCH_UP - ms(10)));
        assert_eq!(round.next(&[tab("old", 2, false, true), tab("new", 1, false, true)], true, true, later + CATCH_UP), Next::Shoot("old".into()));
    }
}
