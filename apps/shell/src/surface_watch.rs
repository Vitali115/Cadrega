//! Surfaces that must show (docs/shell.md, "Surfaces that must show"). What the shell believes
//! of a page it shows, set against what the page last said, and a net under it.
//!
//! The shell places a page's layers in the frame it draws and tells the page its size; the
//! page lays itself out at that size and Chromium draws it, later and elsewhere. Until then the
//! layer shows the page's last frame, at the size it had. Each page now says when it has drawn
//! at a size (`surface.drawn`, two frames after the size reached it), so the shell knows, for
//! every page it shows, whether it shows a frame of the size it placed. One that should show
//! and has had none for `LATE` gets its size and place sent again and a repaint asked
//! (`surface.repaint`), up to `TRIES` times, each wait twice the last: what a resize of the
//! window did by hand. While all is well, nothing here allocates or sends anything.
//!
//! The trace: the last `RING` things that happened to the surfaces (opened, sized, drawn,
//! placed, hidden, rested, their layers, the net's acts), by surface id, with numbers and no
//! content. It stays in memory, and is written to the log (stderr: the app's avvio.log) only
//! when something went wrong: a page that should show had no frame of its size for `ANOMALY`,
//! or the net gave up. At most once every `DUMP_EVERY`, and `DUMPS_PER_RUN` times a run: nothing
//! rotates avvio.log. The net's own lines are capped too (`LINES_PER_RUN`, `Trace::say`).
use std::time::{Duration, Instant};

/// How long a page that should show may go without a frame of the size it was placed at
/// before the net acts.
pub const LATE: Duration = Duration::from_millis(400);
/// How many times the net acts for one page in one episode.
pub const TRIES: u8 = 4;
/// How long without a frame of its size makes an anomaly, which writes the trace to the log.
pub const ANOMALY: Duration = Duration::from_millis(1000);
/// The trace is written at most this often.
pub const DUMP_EVERY: Duration = Duration::from_secs(30);
/// How many of the surfaces' events the trace keeps.
pub const RING: usize = 1024;
/// The log takes at most this many dumps of the trace in a run, and this many of the net's lines:
/// nothing rotates or caps avvio.log (the launcher appends to it for good), so a page that keeps
/// failing must not fill it.
pub const DUMPS_PER_RUN: u32 = 20;
pub const LINES_PER_RUN: u32 = 200;

/// One page's episode: since when it should show and has no frame of its size, and what the
/// net did about it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Watch {
    /// When the episode began: the anomaly and the recovery count from here.
    first: Option<Instant>,
    /// When its last size was asked, or the episode began: the net's waits count from here.
    since: Option<Instant>,
    next: Option<Instant>,
    tries: u8,
    spent: bool,
    told: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Verdict {
    /// It shows what it should, or need not show.
    Fine,
    /// Not right yet: look again in this long (`None`: nothing more to do until it changes).
    Wait(Option<Duration>),
    /// Act now, for the nth time; look again in this long.
    Act(u8, Duration),
    /// Acted every time it may and still not right: said once; nothing more until it shows
    /// right or goes out of sight.
    Spent,
    /// Right again after the net acted or an anomaly was said: how long the episode lasted,
    /// how many times the net acted.
    Recovered(Duration, u8),
}

impl Watch {
    /// A new size was asked of the page: its time to draw at it starts again. A divider being
    /// dragged asks one every frame, and each has its own time, so a drag is no episode.
    pub fn resized(&mut self, now: Instant) {
        if self.since.is_some() {
            self.since = Some(now);
            self.next = Some(now + LATE);
            self.tries = 0;
            self.spent = false;
        }
    }

    /// A look, once a frame or when a wait it asked for is over: `due`, the page should show
    /// (placed, not faded out, not resting); `sound`, it shows a frame of its size.
    pub fn step(&mut self, now: Instant, due: bool, sound: bool) -> Verdict {
        if !due || sound {
            let verdict = match self.first {
                Some(first) if self.tries > 0 || self.told => Verdict::Recovered(now.saturating_duration_since(first), self.tries),
                _ => Verdict::Fine,
            };
            *self = Self::default();
            return verdict;
        }
        self.first.get_or_insert(now);
        let since = *self.since.get_or_insert(now);
        let next = *self.next.get_or_insert(since + LATE);
        if self.spent {
            return Verdict::Wait(None);
        }
        if now < next {
            return Verdict::Wait(Some(next - now));
        }
        if self.tries >= TRIES {
            self.spent = true;
            return Verdict::Spent;
        }
        self.tries += 1;
        let wait = LATE * (1u32 << self.tries);
        self.next = Some(now + wait);
        Verdict::Act(self.tries, wait)
    }

    /// Whether this episode just became an anomaly (once per episode).
    pub fn anomaly(&mut self, now: Instant) -> bool {
        match self.first {
            Some(first) if !self.told && now.saturating_duration_since(first) >= ANOMALY => {
                self.told = true;
                true
            }
            _ => false,
        }
    }

    /// How long the episode has lasted, if one is going on.
    pub fn lasted(&self, now: Instant) -> Option<Duration> {
        self.first.map(|f| now.saturating_duration_since(f))
    }
}

/// Debug only. The helper uses the same wall clock (Date.now). Correlate by the
/// shell-generated tab id, never a URL, title or owner.
pub(crate) fn tab_time(tab: &str, stage: &str) {
    if crate::switches::shell_debug().is_some() && uuid::Uuid::try_parse(tab).is_ok() {
        let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis();
        eprintln!("Shell: tab:{tab} {stage} at {at}");
    }
}

/// What happened to a surface.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum What {
    #[default]
    Opened,
    /// Its size told to the page (a, b: width and height in the page's units).
    Sized,
    /// Shown, after a frame that did not place it (a, b: width and height shown).
    Shown,
    /// Out of sight: the frame did not place it.
    Hidden,
    /// Its layers' context (a).
    Layers,
    /// It said it drew its first frame.
    Ready,
    /// It said it drew at a size (a, b), or that it could not be checked while it loads (a, b: -1).
    Drawn,
    Rested,
    Woke,
    Gone,
    /// The shell closed it.
    Closed,
    /// A word that it drew, for an earlier state than its own (a: epoch, b: revision): ignored.
    Stale,
    /// Its picture standing in its place (a: 1) or taken away (a: 0).
    Still,
    /// Its layers hosted again (a: 1) or not hosted while its page rests or wakes (a: 0).
    Hosted,
    /// The helper said a message for it waited long behind another (a: milliseconds).
    Held,
    /// The net acted, for the nth time (a), after so long (b: milliseconds).
    Acted,
    /// The net gave up (b: milliseconds).
    Spent,
    /// Right again after so long (b: milliseconds) and so many acts (a).
    Recovered,
    /// No frame of its size for so long (b: milliseconds): the trace goes to the log.
    Anomaly,
    /// Opened so many times (a) in a burst: not opened again for so long (b: milliseconds).
    Refrained,
}

#[derive(Clone, Copy, Debug, Default)]
struct Event {
    /// Milliseconds since the trace began.
    at: u32,
    who: u16,
    what: What,
    a: i32,
    b: i32,
}

/// The ring of the surfaces' events. Made once; a note copies a few numbers into it, and
/// learns a surface's id the first time it sees it.
pub struct Trace {
    ring: Vec<Event>,
    next: usize,
    full: bool,
    names: Vec<String>,
    start: Instant,
    dumped: Option<Instant>,
    /// How many dumps and lines the log has had from this run.
    dumps: u32,
    lines_said: u32,
}

impl Default for Trace {
    fn default() -> Self {
        Self::new()
    }
}

impl Trace {
    pub fn new() -> Self {
        Self { ring: vec![Event::default(); RING], next: 0, full: false, names: Vec::with_capacity(64), start: Instant::now(), dumped: None, dumps: 0, lines_said: 0 }
    }

    fn who(&mut self, id: &str) -> u16 {
        if let Some(i) = self.names.iter().position(|n| n == id) {
            return i as u16;
        }
        // Every opening is a new id (`chat:<id>` again after it closed is the same one), so the
        // names grow slowly; past this many the oldest events are forgotten with them.
        if self.names.len() >= 512 {
            self.names.clear();
            self.next = 0;
            self.full = false;
        }
        self.names.push(id.to_string());
        (self.names.len() - 1) as u16
    }

    pub fn note(&mut self, id: &str, what: What, a: i32, b: i32) {
        if let Some(tab) = id.strip_prefix("tab:") {
            match what {
                What::Opened => tab_time(tab, "surface.open"),
                What::Ready => tab_time(tab, "surface.ready"),
                What::Shown => tab_time(tab, "placed"),
                What::Drawn if a > 0 => tab_time(tab, "surface.drawn"),
                _ => {}
            }
        }
        let who = self.who(id);
        let at = self.start.elapsed().as_millis().min(u32::MAX as u128) as u32;
        self.ring[self.next] = Event { at, who, what, a, b };
        self.next = (self.next + 1) % RING;
        self.full |= self.next == 0;
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        if self.full { RING } else { self.next }
    }

    /// Whether a dump may be written now (one every `DUMP_EVERY`, `DUMPS_PER_RUN` in a run);
    /// marks it written.
    pub fn may_dump(&mut self, now: Instant) -> bool {
        if self.dumps >= DUMPS_PER_RUN || self.dumped.is_some_and(|d| now.saturating_duration_since(d) < DUMP_EVERY) {
            return false;
        }
        self.dumped = Some(now);
        self.dumps += 1;
        true
    }

    /// A line of the net for the log, within `LINES_PER_RUN`; past it, one line says the rest are
    /// left out.
    pub fn say(&mut self, line: impl FnOnce() -> String) {
        if self.lines_said < LINES_PER_RUN {
            eprintln!("{}", line());
        } else if self.lines_said == LINES_PER_RUN {
            eprintln!("Shell: the surfaces' net has said {LINES_PER_RUN} lines in this run; the next ones are left out");
        }
        self.lines_said = self.lines_said.saturating_add(1);
    }

    /// The events, oldest first, one line each, timed back from now: `-1234 ms chat:a sized 900x700`.
    pub fn lines(&self) -> Vec<String> {
        let now = self.start.elapsed().as_millis() as i64;
        let (start, count) = if self.full { (self.next, RING) } else { (0, self.next) };
        (0..count)
            .map(|i| self.ring[(start + i) % RING])
            .map(|e| {
                let who = self.names.get(e.who as usize).map_or("?", String::as_str);
                let numbers = match e.what {
                    What::Sized | What::Shown => format!(" {}x{}", e.a, e.b),
                    What::Drawn if e.a < 0 => " (loading, not checked)".to_string(),
                    What::Drawn => format!(" {}x{}", e.a, e.b),
                    What::Stale => format!(" epoch {} revision {}", e.a, e.b),
                    What::Layers => format!(" context {}", e.a as u32),
                    What::Still | What::Hosted => format!(" {}", if e.a != 0 { "on" } else { "off" }),
                    What::Held => format!(" {} ms", e.a),
                    What::Acted => format!(" try {} after {} ms", e.a, e.b),
                    What::Spent | What::Anomaly => format!(" after {} ms", e.b),
                    What::Recovered => format!(" after {} ms, {} tries", e.b, e.a),
                    What::Refrained => format!(" after {} openings, for {} ms", e.a, e.b),
                    _ => String::new(),
                };
                format!("{:>7} ms {who} {:?}{numbers}", e.at as i64 - now, e.what)
            })
            .collect()
    }

    /// The trace as the log takes it, under a line that says why.
    pub fn dump(&self, why: &str) -> String {
        let lines = self.lines();
        let mut out = format!("Shell: surface trace ({why}); the last {} events, times back from now:\n", lines.len());
        for line in lines {
            out += "Shell:   ";
            out += &line;
            out.push('\n');
        }
        out
    }
}

/// How many times one surface may be opened within `OPENS_WITHIN` before the shell stops asking
/// the helper for it: more than a person or a page ever needs (a new tab's home giving way to
/// its page is two; a bench walking the same two chats cold is a few).
pub const OPENS: usize = 6;
pub const OPENS_WITHIN: Duration = Duration::from_secs(2);
/// The longest a surface opened again and again is left alone before it is tried once more.
pub const HELD_AT_MOST: Duration = Duration::from_secs(30);

/// The rule that no surface is closed and opened again in a burst, whatever asks for it.
///
/// On 2026-11-21 a workspace with two tabs of one id had the window close and open a browser
/// tab's surface twice a frame for half a minute, 7,359 times: every opening a message to the
/// helper, a window shown, a page asked to draw. The cause is put right where it was (model.rs
/// `panel`); this is what holds whatever the next cause is: a surface opened `OPENS` times
/// within `OPENS_WITHIN` is not opened again for a while (the frame draws without it: its
/// picture, or what is under it), twice as long each time it happens again soon after, up to
/// `HELD_AT_MOST`. Once it stays open, the count starts over.
///
/// It holds what nobody asked for, never what the person did: the first opening of a surface
/// after a key or a press of the person's (`acted`) is given at once, held or not, and is not
/// counted. So a tab chosen, a panel opened and closed seven times in two seconds, are never
/// left absent; and a cause that lasts gets one opening a gesture, not two a frame.
#[derive(Debug, Default)]
pub struct Opens {
    by: std::collections::HashMap<String, Opened>,
    /// The person's last key or press.
    acted: Option<Instant>,
}

#[derive(Debug, Default)]
struct Opened {
    /// When it was last opened, the latest last: at most `OPENS`.
    at: std::collections::VecDeque<Instant>,
    /// Not opened before then.
    until: Option<Instant>,
    /// When it was last let go of, and how many times in a row it has been held.
    released: Option<Instant>,
    strikes: u32,
    /// The gesture of the person's it was last opened for (`Opens::acted`): one opening each.
    served: Option<Instant>,
    /// When it was last asked for, given or held: what says it is not long quiet.
    asked: Option<Instant>,
}

/// What `Opens::ask` says of an opening.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Ask {
    /// Open it.
    Open,
    /// Not now: it has been opened too often. `first`: this is when it began to be held, for
    /// one line in the log (`opens` times in `within`); ask again at `until`.
    Held { until: Instant, first: Option<(usize, Duration)> },
}

impl Opens {
    /// The person pressed a key or a button: what is opened next was asked for.
    pub fn acted(&mut self, now: Instant) {
        self.acted = Some(now);
    }

    /// A surface is about to be opened, now.
    pub fn ask(&mut self, id: &str, now: Instant) -> Ask {
        // Every opening of a page an agent showed is a new id: those long quiet are forgotten.
        // Quiet is «not asked for»: a surface asked for at every frame is never forgotten,
        // whatever its count holds. (It was «no counted opening lately», and a surface just
        // given its one opening for a gesture, or just let go of a hold, has none: forgotten
        // among more than 256 others, the gesture was new to it at every asking, and its
        // holds never grew longer.)
        if self.by.len() > 256 {
            self.by.retain(|_, o| o.until.is_some_and(|u| u > now) || o.asked.is_some_and(|t| now.saturating_duration_since(t) < HELD_AT_MOST));
        }
        let acted = self.acted;
        let opened = self.by.entry(id.to_string()).or_default();
        opened.asked = Some(now);
        // Its first opening since the person acted: theirs, given at once and not counted.
        // What holds it for the openings nobody asked for stays as it is.
        if acted.is_some() && opened.served != acted {
            opened.served = acted;
            return Ask::Open;
        }
        if let Some(until) = opened.until {
            if now < until {
                return Ask::Held { until, first: None };
            }
            opened.until = None;
            opened.released = Some(until);
        }
        while opened.at.front().is_some_and(|t| now.saturating_duration_since(*t) >= OPENS_WITHIN) {
            opened.at.pop_front();
        }
        if opened.at.len() >= OPENS {
            let within = now.saturating_duration_since(*opened.at.front().expect("some"));
            // Again soon after it was let go of: left alone twice as long.
            let again = opened.released.is_some_and(|r| now.saturating_duration_since(r) < OPENS_WITHIN * 2);
            opened.strikes = if again { opened.strikes + 1 } else { 1 };
            let wait = (OPENS_WITHIN * 2u32.saturating_pow(opened.strikes - 1)).min(HELD_AT_MOST);
            let until = now + wait;
            opened.until = Some(until);
            opened.at.clear();
            return Ask::Held { until, first: Some((OPENS, within)) };
        }
        opened.at.push_back(now);
        Ask::Open
    }

    /// When the next surface held may be opened, if one is held.
    pub fn next(&self, now: Instant) -> Option<Duration> {
        self.by.values().filter_map(|o| o.until).filter(|u| *u > now).min().map(|u| u.saturating_duration_since(now))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_opening_the_person_asked_for_is_never_held() {
        let start = Instant::now();
        // A panel opened and closed by its key, twenty times in two seconds: every opening
        // follows a key, and each is given (the seventh was held for two seconds).
        let mut opens = Opens::default();
        for press in 0..20u64 {
            opens.acted(at(start, press * 100));
            assert_eq!(opens.ask("tab:x", at(start, press * 100 + 8)), Ask::Open, "press {press}");
        }
        // A surface held for a burst nobody asked for: the person chooses its tab, and it opens
        // at the next frame, not when the wait ends.
        let mut opens = Opens::default();
        let mut ms = 0;
        while opens.ask("tab:x", at(start, ms)) == Ask::Open {
            ms += 4;
        }
        assert!(matches!(opens.ask("tab:x", at(start, ms + 4)), Ask::Held { .. }));
        opens.acted(at(start, ms + 100));
        assert_eq!(opens.ask("tab:x", at(start, ms + 108)), Ask::Open);
        // The gesture gave one opening, not the burst back: closed and asked for again with no
        // gesture, it is still held until its wait ends.
        assert!(matches!(opens.ask("tab:x", at(start, ms + 116)), Ask::Held { .. }));
        assert!(opens.next(at(start, ms + 116)).is_some());
        assert_eq!(opens.ask("tab:x", at(start, ms + 4 + 2000)), Ask::Open);
    }

    #[test]
    fn a_cause_that_lasts_gets_one_opening_a_gesture_while_the_person_types() {
        let start = Instant::now();
        let mut opens = Opens::default();
        // Two openings a frame for a minute, as on 2026-11-21, the person typing ten keys a second.
        let mut granted = 0;
        for frame in 0..7500u64 {
            if frame % 12 == 0 {
                opens.acted(at(start, frame * 8));
            }
            for _ in 0..2 {
                granted += (opens.ask("tab:x", at(start, frame * 8)) == Ask::Open) as usize;
            }
        }
        // One for each of the 625 keys, and the bursts at each wait's end: never the 15,000 asked.
        assert!((625..=625 + OPENS * 6).contains(&granted), "{granted} openings in a minute");
    }

    #[test]
    fn a_surface_opened_again_and_again_is_left_alone_longer_each_time() {
        let start = Instant::now();
        let mut opens = Opens::default();
        // A frame every 8 ms, two openings a frame, as the window did on 2026-11-21, for a minute.
        let mut granted = Vec::new();
        let mut said = 0;
        for frame in 0..7500u64 {
            for _ in 0..2 {
                match opens.ask("tab:x", at(start, frame * 8)) {
                    Ask::Open => granted.push(frame * 8),
                    Ask::Held { first, .. } => said += first.is_some() as usize,
                }
            }
        }
        // 15,000 askings: a first burst, then one burst at each wait's end (2, 4, 8, 16, 30 s).
        assert!(granted.len() <= OPENS * 6, "{} openings in a minute", granted.len());
        assert_eq!(granted.iter().filter(|ms| **ms < 1000).count(), OPENS);
        assert_eq!(said, granted.len() / OPENS, "one line for each time it began to be held");
        // Another surface is not held for it.
        assert_eq!(opens.ask("tab:y", at(start, 60_000)), Ask::Open);
        assert!(opens.next(at(start, 60_000)).is_some());
    }

    #[test]
    fn what_a_person_does_is_never_held_and_a_surface_that_stays_starts_over() {
        let start = Instant::now();
        let mut opens = Opens::default();
        // A new tab's home, then its page; closed and opened by hand a few times a second apart.
        for ms in [0, 40, 1000, 2000, 3000, 4000, 5000, 6000, 7000] {
            assert_eq!(opens.ask("tab:x", at(start, ms)), Ask::Open, "at {ms} ms");
        }
        // A burst holds it once, for `OPENS_WITHIN`...
        let mut opens = Opens::default();
        for n in 0..OPENS as u64 {
            assert_eq!(opens.ask("tab:x", at(start, n)), Ask::Open);
        }
        let Ask::Held { until, first } = opens.ask("tab:x", at(start, 10)) else { panic!("not held") };
        assert_eq!((until, first.map(|f| f.0)), (at(start, 10) + OPENS_WITHIN, Some(OPENS)));
        assert_eq!(opens.next(at(start, 10)), Some(OPENS_WITHIN));
        assert_eq!(opens.ask("tab:x", at(start, 500)), Ask::Held { until, first: None });
        // ...and once it has stayed open a while, a later burst is a first one again.
        assert_eq!(opens.ask("tab:x", at(start, 2010)), Ask::Open);
        for n in 0..OPENS as u64 - 1 {
            assert_eq!(opens.ask("tab:x", at(start, 20_000 + n)), Ask::Open);
        }
        assert_eq!(opens.ask("tab:x", at(start, 20_000 + OPENS as u64)), Ask::Open);
        let Ask::Held { until, .. } = opens.ask("tab:x", at(start, 20_010)) else { panic!("not held") };
        assert_eq!(until, at(start, 20_010) + OPENS_WITHIN);
    }

    fn at(start: Instant, ms: u64) -> Instant {
        start + Duration::from_millis(ms)
    }

    #[test]
    fn a_page_that_shows_right_is_left_alone() {
        let t = Instant::now();
        let mut w = Watch::default();
        for ms in [0, 16, 5000] {
            assert_eq!(w.step(at(t, ms), true, true), Verdict::Fine);
        }
        // Not due: nothing to say however long, and no anomaly.
        assert_eq!(w.step(at(t, 9000), false, false), Verdict::Fine);
        assert!(!w.anomaly(at(t, 20_000)));
    }

    #[test]
    fn a_late_frame_is_waited_for_then_asked_again_with_backoff_then_given_up() {
        let t = Instant::now();
        let mut w = Watch::default();
        assert_eq!(w.step(t, true, false), Verdict::Wait(Some(LATE)));
        assert_eq!(w.step(at(t, 399), true, false), Verdict::Wait(Some(Duration::from_millis(1))));
        assert_eq!(w.step(at(t, 400), true, false), Verdict::Act(1, Duration::from_millis(800)));
        assert_eq!(w.step(at(t, 900), true, false), Verdict::Wait(Some(Duration::from_millis(300))));
        assert_eq!(w.step(at(t, 1200), true, false), Verdict::Act(2, Duration::from_millis(1600)));
        assert_eq!(w.step(at(t, 2800), true, false), Verdict::Act(3, Duration::from_millis(3200)));
        assert_eq!(w.step(at(t, 6000), true, false), Verdict::Act(4, Duration::from_millis(6400)));
        assert_eq!(w.step(at(t, 12_400), true, false), Verdict::Spent);
        // Spent: quiet, no timer, however long.
        assert_eq!(w.step(at(t, 60_000), true, false), Verdict::Wait(None));
        // Right at last: how long, how many acts.
        assert_eq!(w.step(at(t, 61_000), true, true), Verdict::Recovered(Duration::from_millis(61_000), 4));
        assert_eq!(w.step(at(t, 61_016), true, true), Verdict::Fine);
    }

    #[test]
    fn a_frame_that_comes_in_time_is_no_episode() {
        let t = Instant::now();
        let mut w = Watch::default();
        assert!(matches!(w.step(t, true, false), Verdict::Wait(_)));
        assert_eq!(w.step(at(t, 120), true, true), Verdict::Fine, "drawn within LATE: nothing acted, nothing to recover");
        assert_eq!(w, Watch::default());
    }

    #[test]
    fn each_size_of_a_drag_has_its_own_time() {
        let t = Instant::now();
        let mut w = Watch::default();
        // A divider dragged for two seconds: a new size every 8 ms, the page always a size behind.
        let mut ms = 0;
        while ms < 2000 {
            w.resized(at(t, ms));
            assert!(matches!(w.step(at(t, ms), true, false), Verdict::Wait(_)), "no act during the drag, at {ms}");
            ms += 8;
        }
        // Still none 400 ms after the last size: the net acts, counting from that size.
        assert!(matches!(w.step(at(t, 2300), true, false), Verdict::Wait(_)));
        assert_eq!(w.step(at(t, 2392), true, false), Verdict::Act(1, Duration::from_millis(800)));
        // But the episode began with the drag: an anomaly by now.
        assert!(w.anomaly(at(t, 2392)));
        assert!(!w.anomaly(at(t, 3000)), "said once");
    }

    #[test]
    fn out_of_sight_ends_the_episode() {
        let t = Instant::now();
        let mut w = Watch::default();
        w.step(t, true, false);
        assert!(matches!(w.step(at(t, 400), true, false), Verdict::Act(1, _)));
        // Hidden: recovered as far as the net is concerned (it acted once); a new episode next time.
        assert_eq!(w.step(at(t, 500), false, false), Verdict::Recovered(Duration::from_millis(500), 1));
        assert_eq!(w.step(at(t, 600), true, false), Verdict::Wait(Some(LATE)));
    }

    #[test]
    fn an_anomaly_alone_is_reported_when_it_ends() {
        let t = Instant::now();
        let mut w = Watch::default();
        w.step(t, true, false);
        assert!(!w.anomaly(at(t, 999)));
        assert!(w.anomaly(at(t, 1000)));
        assert_eq!(w.lasted(at(t, 1100)), Some(Duration::from_millis(1100)));
        assert!(matches!(w.step(at(t, 1100), true, true), Verdict::Recovered(_, _)));
    }

    #[test]
    fn the_trace_keeps_the_last_events_in_order_and_names_each_surface_once() {
        let mut trace = Trace::new();
        for i in 0..(RING + 10) {
            trace.note(if i % 2 == 0 { "chat:a" } else { "overlay" }, What::Sized, i as i32, 7);
        }
        assert_eq!(trace.len(), RING);
        assert_eq!(trace.names.len(), 2, "a surface's name is learnt once");
        let lines = trace.lines();
        assert_eq!(lines.len(), RING);
        assert!(lines[0].ends_with(&format!("chat:a Sized {}x7", 10)), "{}", lines[0]);
        assert!(lines.last().unwrap().ends_with(&format!("overlay Sized {}x7", RING + 9)), "{}", lines.last().unwrap());
        let dump = trace.dump("test");
        assert!(dump.starts_with("Shell: surface trace (test)"));
        assert_eq!(dump.lines().count(), RING + 1);
    }

    #[test]
    fn the_trace_is_dumped_at_most_once_in_a_while_and_a_few_times_a_run() {
        let mut trace = Trace::new();
        let t = Instant::now();
        assert!(trace.may_dump(t));
        assert!(!trace.may_dump(t + Duration::from_secs(5)));
        assert!(trace.may_dump(t + DUMP_EVERY));
        let dumped = (2..200).filter(|i| trace.may_dump(t + DUMP_EVERY * *i)).count() as u32;
        assert_eq!(dumped + 2, DUMPS_PER_RUN, "the log takes at most {DUMPS_PER_RUN} dumps a run");
        let mut said = 0;
        for _ in 0..(LINES_PER_RUN + 50) {
            trace.say(|| {
                said += 1;
                String::new()
            });
        }
        assert_eq!(said, LINES_PER_RUN, "and at most {LINES_PER_RUN} of the net's lines");
    }

    #[test]
    fn a_trace_line_says_numbers_and_never_more() {
        let mut trace = Trace::new();
        trace.note("tab:t", What::Drawn, -1, -1);
        trace.note("tab:t", What::Acted, 2, 1200);
        trace.note("tab:t", What::Recovered, 2, 1500);
        let lines = trace.lines();
        assert!(lines[0].ends_with("tab:t Drawn (loading, not checked)"), "{}", lines[0]);
        assert!(lines[1].ends_with("tab:t Acted try 2 after 1200 ms"), "{}", lines[1]);
        assert!(lines[2].ends_with("tab:t Recovered after 1500 ms, 2 tries"), "{}", lines[2]);
    }
}

#[cfg(test)]
mod many_ids {
    //! The brake with many surfaces counted at once (GPT-6.2 Astra's reading of 543fa9ec).
    use super::*;

    /// Two rows of one id asking in turn 120 times a second for `seconds`, after `others`
    /// surfaces were each opened once: how many openings are given. `gesture`: the person
    /// presses a key once, just before.
    fn given(others: usize, seconds: u64, gesture: bool) -> u32 {
        let mut opens = Opens::default();
        let start = Instant::now();
        for other in 0..others {
            assert_eq!(opens.ask(&format!("tab:other-{other}"), start), Ask::Open);
        }
        if gesture {
            opens.acted(start);
        }
        (0..seconds * 120).map(|at| matches!(opens.ask("tab:t", start + Duration::from_micros(at * 8_333)), Ask::Open) as u32).sum()
    }

    #[test]
    fn one_gesture_is_one_opening_however_many_surfaces_are_counted() {
        // With more than 256 surfaces counted, the clearing of the quiet ones took away the
        // entry of the surface just given its one opening for the person's gesture (it has no
        // counted opening yet), and at the next asking the same gesture was new to it: every
        // asking was given, 400 of 400, and the brake was off for as long as nobody pressed
        // another key. One gesture, one opening: then six counted ones, then held.
        for others in [0, 255, 256, 1_000, 10_000] {
            assert_eq!(given(others, 1, true), 1 + OPENS as u32, "{others} other surfaces");
            assert_eq!(given(others, 1, false), OPENS as u32, "{others} other surfaces, no gesture");
        }
    }

    #[test]
    fn a_loop_is_left_alone_longer_each_time_however_many_surfaces_are_counted() {
        // The same clearing took away a surface whose hold had just ended (its counted
        // openings are cleared when it is held), and with them how many times in a row it had
        // been held: six openings every two seconds for ever, where the hold doubles up to
        // thirty. Ten minutes of a loop: about a hundred openings, with one surface or 10,000.
        let alone = given(0, 600, false);
        assert!((100..=160).contains(&alone), "{alone} openings in ten minutes");
        for others in [256, 1_000, 10_000] {
            assert_eq!(given(others, 600, false), alone, "{others} other surfaces");
        }
    }

    #[test]
    fn surfaces_long_quiet_are_still_forgotten() {
        // What the clearing is for: every page an agent shows is a new id, opened once.
        let mut opens = Opens::default();
        let start = Instant::now();
        for other in 0..1_000 {
            opens.ask(&format!("tab:other-{other}"), start);
        }
        assert_eq!(opens.by.len(), 1_000);
        opens.ask("tab:t", start + HELD_AT_MOST + Duration::from_secs(1));
        assert_eq!(opens.by.len(), 1, "the thousand opened half a minute ago are forgotten");
    }
}
