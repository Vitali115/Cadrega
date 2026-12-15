//! The one motion that carries the window between the Bots' places and the sidebar put away or
//! shown. The rail fraction p and the hidden sidebar fraction c drive the visible edges,
//! including the chat, panel and Panoramica. Every mover follows a quintic Hermite segment of
//! 300 ms from its current position, speed and acceleration, including on reversal (C2).
//! Within the card the New Chat row, list and footer move against the card itself.
//! The Bots' faces fly between the sidebar's
//! rows and the rail (5 ms apart, a 10 px arc when they change rows), each growing or shrinking
//! on its way from the face it leaves to the face it lands on (a tile's 60, a row's or the
//! rail's 36), so nothing changes size when the real one takes over; the Bot section's text
//! fades on its own.
use std::collections::HashMap;
use std::time::Instant;

/// One flight's length, ms.
pub const DURATION: f32 = 300.;
const STAGGER: f32 = 5.;
const BEND: f32 = -10.;
/// A face's box in flight.
pub const AVATAR: f32 = 44.;
/// The least a flight aimed anew mid-way takes to its new end, ms: what is left of it, but never
/// so little that the turn is made in a frame.
const REAIM_LEAST: f32 = 120.;
/// How long the frame a face showed as it took off mid-clip stays over its flight, going as the
/// rests come in under it, ms: about the first third of the flight, where its size has hardly
/// begun to change.
const TAKEOFF: f32 = 100.;

/// A face's frame as it took off in the middle of a clip (held among the live ones,
/// `faces::hold_live`), shown over its flight for `TAKEOFF` and then let go.
pub struct TakeOff {
    pub id: String,
    pub held: crate::kit::faces::Held,
    pub at: Instant,
}

impl TakeOff {
    /// How much of it shows at `now`: all of it at first, none after `TAKEOFF`.
    pub fn left(&self, now: Instant) -> f32 {
        1. - smooth((now.saturating_duration_since(self.at).as_secs_f32() * 1000. / TAKEOFF).clamp(0., 1.))
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Segment {
    start: f32,
    duration: f32,
    from: f32,
    to: f32,
    /// The speed and acceleration it started with, per second (to rebuild it for a new end).
    v0: f32,
    a0: f32,
    c: [f32; 6],
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Sample {
    pub v: f32,
    /// Per second, and per second squared.
    pub d: f32,
    pub a: f32,
    pub u: f32,
    pub done: bool,
}

/// From `from` at `velocity` and `acceleration` to `to` at rest, in `duration` ms from `start`.
pub fn segment(from: f32, to: f32, start: f32, duration: f32, velocity: f32, acceleration: f32) -> Segment {
    let t = duration / 1000.;
    let (d, v, a) = (to - from, velocity * t, acceleration * t * t);
    Segment { start, duration, from, to, v0: velocity, a0: acceleration, c: [from, v, a / 2., 10. * d - 6. * v - 1.5 * a, -15. * d + 8. * v + 1.5 * a, 6. * d - 3. * v - 0.5 * a] }
}

impl Segment {
    /// The same flight to another end, taken up at `t` from where it is and as fast, for what is
    /// left of it (`REAIM_LEAST` at least): no step in place, speed or acceleration. Not yet
    /// begun, it begins as it would have, for the new end.
    fn to(self, to: f32, t: f32) -> Segment {
        if t <= self.start {
            return segment(self.from, to, self.start, self.duration, self.v0, self.a0);
        }
        let now = sample(&self, t);
        segment(now.v, to, t, (self.start + self.duration - t).max(REAIM_LEAST), now.d, now.a)
    }
}

pub fn sample(s: &Segment, now: f32) -> Sample {
    if now < s.start {
        return Sample { v: s.from, ..Sample::default() };
    }
    let u = ((now - s.start) / s.duration.max(1e-3)).clamp(0., 1.);
    if u >= 1. {
        return Sample { v: s.to, u: 1., done: true, ..Sample::default() };
    }
    let [c0, c1, c2, c3, c4, c5] = s.c;
    let t = s.duration / 1000.;
    Sample {
        v: c0 + u * (c1 + u * (c2 + u * (c3 + u * (c4 + u * c5)))),
        d: (c1 + u * (2. * c2 + u * (3. * c3 + u * (4. * c4 + u * 5. * c5)))) / t,
        a: (2. * c2 + u * (6. * c3 + u * (12. * c4 + u * 20. * c5))) / (t * t),
        u,
        done: false,
    }
}

/// How much of the Bots' text shows with the Bots' place `p` and the sidebar put away `c`: gone
/// in the first quarter of the way to the rail, back in the last quarter of the way from it.
pub fn bots_text(p: f32, c: f32) -> f32 {
    (1. - smooth((p / 0.25).clamp(0., 1.))) * (1. - c)
}

/// The quintic smoothstep (no speed nor acceleration at either end).
pub fn smooth(u: f32) -> f32 {
    u * u * u * (10. + u * (-15. + 6. * u))
}

/// Where the Bots are and whether the sidebar is put away.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct State {
    pub rail: bool,
    pub collapsed: bool,
}

impl State {
    pub fn p(self) -> f32 {
        if self.rail { 1. } else { 0. }
    }
    pub fn c(self) -> f32 {
        if self.collapsed { 1. } else { 0. }
    }
}

/// Each mover's place in a layout, against the mover that holds it.
pub type Positions = HashMap<&'static str, [f32; 2]>;

/// A face's box (44 square, its centre the face's) in the window, whether it shows there, and
/// the face's size there.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Spot {
    pub x: f32,
    pub y: f32,
    pub opacity: f32,
    pub size: f32,
}

#[derive(Clone, Copy, Debug)]
struct Layout {
    x: Segment,
    y: Segment,
    now: Option<[Sample; 2]>,
}

#[derive(Clone, Debug)]
struct Flight {
    bend: f32,
    /// When the arc begins and how long it lasts, ms: on its own clock, so aiming the flight
    /// anew does not start it over.
    arc: (f32, f32),
    x: Segment,
    y: Segment,
    o: Segment,
    /// The face's size, from the face it leaves to the face it lands on.
    s: Segment,
    /// The smallest and the largest it is on the way: the faces it goes between, whose pictures
    /// it shows (`bots::flying`).
    ends: [f32; 2],
    now: Option<[Sample; 4]>,
}

/// A face in flight this frame.
#[derive(Clone, Debug, PartialEq)]
pub struct Face {
    pub id: String,
    pub spot: Spot,
    /// The smallest and the largest it is on the way (the faces it goes between).
    pub ends: [f32; 2],
}

/// One frame of the motion.
#[derive(Clone, Debug, Default)]
pub struct Now {
    pub p: f32,
    pub c: f32,
    /// Each mover's place now, against its holder.
    pub at: Positions,
    /// Where each rests in the layout now.
    pub rest: Positions,
    pub faces: Vec<Face>,
    /// The motion goes through the sidebar layout (the Bot section's text shows).
    pub labels: bool,
}

impl Now {
    /// A mover's place now, against its holder.
    pub fn at(&self, key: &str) -> [f32; 2] {
        self.at.get(key).or_else(|| self.rest.get(key)).copied().unwrap_or_default()
    }
    /// How far a mover is from where it rests, along a chain of holders (the first the outermost).
    pub fn off(&self, chain: &[&str], axis: usize) -> f32 {
        chain.iter().map(|k| self.at(k)[axis] - self.rest.get(k).map_or(0., |r| r[axis])).sum()
    }
}

#[derive(Default)]
pub struct ChromeMotion {
    epoch: Option<Instant>,
    /// What the window is laid out for.
    pub state: Option<State>,
    p: f32,
    c: f32,
    pv: f32,
    pa: f32,
    cv: f32,
    ca: f32,
    run: Option<[Segment; 2]>,
    rail_moves: bool,
    sidebar_moves: bool,
    layouts: HashMap<&'static str, Layout>,
    rest: Positions,
    flights: Vec<(String, Flight)>,
    labels: bool,
    /// When the motion (and any change of mind in it) began, for the frame-by-frame dump.
    pub since: Option<Instant>,
    /// When the window asked for the state it is laid out for next (a key, a press): the
    /// flight sets off from then.
    pub asked: Option<Instant>,
    /// The frames faces showed as they took off, kept through a motion's end until let go.
    pub takeoffs: Vec<TakeOff>,
}

impl ChromeMotion {
    fn ms(&mut self, now: Instant) -> f32 {
        let epoch = *self.epoch.get_or_insert(now);
        now.saturating_duration_since(epoch).as_secs_f32() * 1000.
    }

    pub fn moving(&self) -> bool {
        self.run.is_some()
    }

    fn chrome(&self, n: &Now) -> crate::layout::Chrome {
        crate::layout::Chrome { p: n.p, c: n.c, rail_moves: self.rail_moves, sidebar_moves: self.sidebar_moves }
    }

    /// The first state: where the window is, nothing moving.
    pub fn settle(&mut self, state: State) {
        *self = ChromeMotion { epoch: self.epoch, state: Some(state), p: state.p(), c: state.c(), asked: self.asked, takeoffs: std::mem::take(&mut self.takeoffs), ..ChromeMotion::default() };
    }

    /// The take-off frames no longer shown (gone over, or the motion over), let go of.
    pub fn takeoffs_done(&mut self, now: Instant) -> Vec<TakeOff> {
        let moving = self.moving();
        let (done, kept) = std::mem::take(&mut self.takeoffs).into_iter().partition(|t| !moving || t.left(now) <= 0.);
        self.takeoffs = kept;
        done
    }

    /// From what shows now to `to`: `from` and `to` the movers' places in the layout left and
    /// the one laid out now, `faces_from` and `faces_to` the faces' (by id, in order).
    pub fn go(&mut self, to: State, from: &Positions, dest: Positions, faces_from: &[(String, Spot)], faces_to: &[(String, Spot)], now: Instant) {
        let Some(previous) = self.state.replace(to) else {
            self.settle(to);
            return;
        };
        if previous == to {
            return;
        }
        // Time is counted from where a motion sets off with nothing in flight, never from the
        // launch's first: f32 milliseconds resolve 8 ms after 19 hours and 16 after 37, and a
        // flight of 300 ms went by those steps in a window left open. A change of mind in
        // flight keeps the clock its segments were made on.
        if self.run.is_none() {
            self.epoch = Some(now);
        }
        let t = self.ms(now);
        let interrupted = self.run.is_some();
        if interrupted {
            self.sample(t);
        }
        // `CADREGA_MOTION_SLOW=<factor>`: every flight that many times longer, to look at one.
        let slow = std::env::var("CADREGA_MOTION_SLOW").ok().and_then(|v| v.parse::<f32>().ok()).unwrap_or(1.).max(0.01);
        let duration = DURATION * slow;
        self.rail_moves |= previous.rail != to.rail;
        self.sidebar_moves |= previous.collapsed != to.collapsed;
        self.labels = self.labels && interrupted || !previous.rail || !to.rail;
        self.since = if interrupted { self.since.or(Some(now)) } else { Some(now) };
        self.run = Some([segment(self.p, to.p(), t, duration, self.pv, self.pa), segment(self.c, to.c(), t, duration, self.cv, self.ca)]);
        let old = std::mem::take(&mut self.layouts);
        for (key, d) in &dest {
            let prev = old.get(key).and_then(|l| l.now);
            let s = prev.map(|[x, y]| [x.v, y.v]).or_else(|| from.get(key).copied()).unwrap_or(*d);
            if prev.is_none() && (s[0] - d[0]).abs() < 0.01 && (s[1] - d[1]).abs() < 0.01 {
                continue;
            }
            let [vx, vy] = prev.map_or([0., 0.], |[x, y]| [x.d, y.d]);
            let [ax, ay] = prev.map_or([0., 0.], |[x, y]| [x.a, y.a]);
            self.layouts.insert(key, Layout { x: segment(s[0], d[0], t, duration, vx, ax), y: segment(s[1], d[1], t, duration, vy, ay), now: None });
        }
        self.rest = dest;
        let old = std::mem::take(&mut self.flights);
        for (i, (id, d)) in faces_to.iter().enumerate() {
            let prev = old.iter().find(|(k, _)| k == id).map(|(_, f)| f);
            let s = match prev.and_then(|f| f.now) {
                Some([x, y, o, size]) => Spot { x: x.v, y: y.v, opacity: o.v, size: size.v },
                None => faces_from.iter().find(|(k, _)| k == id).map_or(Spot { opacity: 0., ..*d }, |(_, s)| *s),
            };
            if prev.is_none() && s.opacity == 0. && d.opacity == 0. {
                continue;
            }
            let start = t + if interrupted { 0. } else { (i as f32 * STAGGER).min(30.) * slow };
            let bend = if !interrupted && (d.y - s.y).abs() > 20. { BEND } else { 0. };
            let [vx, vy, ax, ay] = prev.and_then(|f| f.now).map_or([0.; 4], |[x, y, ..]| [x.d, y.d, x.a, y.a]);
            let [vs, as_] = prev.and_then(|f| f.now).map_or([0.; 2], |[.., size]| [size.d, size.a]);
            let [low, high] = prev.map_or([f32::MAX, 0.], |f| f.ends);
            let ends = [low.min(s.size).min(d.size), high.max(s.size).max(d.size)];
            self.flights.push((
                id.clone(),
                Flight {
                    bend,
                    arc: (start, duration),
                    x: segment(s.x, d.x, start, duration, vx, ax),
                    y: segment(s.y, d.y, start, duration, vy, ay),
                    o: segment(s.opacity, d.opacity, start, duration, 0., 0.),
                    s: segment(s.size, d.size, start, duration, vs, as_),
                    ends,
                    now: None,
                },
            ));
        }
    }

    /// The destinations as the layout now measures them (a Bot's row is only known once the
    /// sidebar has been laid out for it, a pin moves a Bot between a row and a tile): each
    /// flight goes on there from where it is at `now` and as fast (`Segment::to`).
    pub fn aim(&mut self, dest: Positions, faces_to: &[(String, Spot)], now: Instant) {
        if self.run.is_none() {
            return;
        }
        let t = self.ms(now);
        for (key, l) in self.layouts.iter_mut() {
            if let Some(d) = dest.get(key) {
                if (l.x.to - d[0]).abs() > 0.01 {
                    l.x = l.x.to(d[0], t);
                }
                if (l.y.to - d[1]).abs() > 0.01 {
                    l.y = l.y.to(d[1], t);
                }
            }
        }
        for (id, f) in self.flights.iter_mut() {
            let Some((_, d)) = faces_to.iter().find(|(k, _)| k == id) else { continue };
            if (f.x.to - d.x).abs() > 0.01 || (f.y.to - d.y).abs() > 0.01 || f.o.to != d.opacity || (f.s.to - d.size).abs() > 0.01 {
                f.x = f.x.to(d.x, t);
                f.y = f.y.to(d.y, t);
                f.o = f.o.to(d.opacity, t);
                f.s = f.s.to(d.size, t);
                f.ends = [f.ends[0].min(d.size), f.ends[1].max(d.size)];
            }
        }
        self.rest = dest;
    }

    fn sample(&mut self, t: f32) -> bool {
        let Some([sp, sc]) = self.run else { return true };
        let (p, c) = (sample(&sp, t), sample(&sc, t));
        (self.p, self.pv, self.pa, self.c, self.cv, self.ca) = (p.v, p.d, p.a, c.v, c.d, c.a);
        let mut done = p.done && c.done;
        for l in self.layouts.values_mut() {
            let (x, y) = (sample(&l.x, t), sample(&l.y, t));
            l.now = Some([x, y]);
            done &= x.done && y.done;
        }
        for (_, f) in self.flights.iter_mut() {
            let (x, y, o, s) = (sample(&f.x, t), sample(&f.y, t), sample(&f.o, t), sample(&f.s, t));
            // A 10 px arc sideways, with no speed nor acceleration at either end.
            let (start, length) = f.arc;
            let (u, tt, b) = (((t - start) / length.max(1e-3)).clamp(0., 1.), length / 1000., f.bend);
            let bump = b * 64. * (u.powi(3) - 3. * u.powi(4) + 3. * u.powi(5) - u.powi(6));
            let bv = b * 64. * (3. * u.powi(2) - 12. * u.powi(3) + 15. * u.powi(4) - 6. * u.powi(5)) / tt;
            let ba = b * 64. * (6. * u - 36. * u.powi(2) + 60. * u.powi(3) - 30. * u.powi(4)) / (tt * tt);
            f.now = Some([Sample { v: x.v + bump, d: x.d + bv, a: x.a + ba, ..x }, y, o, s]);
            done &= x.done && y.done && o.done && s.done && (b == 0. || u >= 1.);
        }
        done
    }

    /// This frame's values; none once the motion has ended (everything where the layout puts it).
    pub fn step(&mut self, now: Instant) -> Option<Now> {
        self.run?;
        let t = self.ms(now);
        if self.sample(t) {
            let state = self.state.unwrap_or(State { rail: false, collapsed: false });
            self.settle(state);
            return None;
        }
        let at = self.layouts.iter().filter_map(|(k, l)| l.now.map(|[x, y]| (*k, [x.v, y.v]))).collect();
        let faces = self
            .flights
            .iter()
            .filter_map(|(id, f)| f.now.map(|[x, y, o, s]| Face { id: id.clone(), spot: Spot { x: x.v, y: y.v, opacity: o.v.clamp(0., 1.), size: s.v }, ends: f.ends }))
            .collect();
        Some(Now { p: self.p.clamp(0., 1.), c: self.c.clamp(0., 1.), at, rest: self.rest.clone(), faces, labels: self.labels })
    }
}

/// The faces for the frame-by-frame dump: the first one's box (`face-x`, `face-y`, fidelity.mjs),
/// and every face's centre and size (`face:<id>:x|y|size`), in flight or where it rests.
fn dump_faces<'a>(since: Instant, faces: impl Iterator<Item = (&'a str, &'a Spot)>) {
    if !crate::motion::dumping() {
        return;
    }
    for (k, (id, spot)) in faces.enumerate() {
        if k == 0 {
            crate::motion::dump("face-x", since, spot.x);
            crate::motion::dump("face-y", since, spot.y);
        }
        crate::motion::dump(&format!("face:{id}:x"), since, spot.x + AVATAR / 2.);
        crate::motion::dump(&format!("face:{id}:y"), since, spot.y + AVATAR / 2.);
        crate::motion::dump(&format!("face:{id}:size"), since, spot.size);
    }
}

/// The footer's height in the sidebar layout (its row of 37, 8 over and under, its rule).
const FOOTER: f32 = crate::sidebar::FOOTER;
/// The New Chat row's.
const NAV_ROW: f32 = crate::sidebar::NAV_H;

impl crate::shell::Shell {
    /// The movers inside the card. Workspace geometry comes from Frame::regions.
    pub(crate) fn chrome_places(&self, state: State) -> Positions {
        use crate::layout::EDGE;
        use crate::sidebar::{NAV_RAIL, NAV_SIDEBAR};
        let mut out = Positions::new();
        let nav = if state.rail { NAV_RAIL } else { NAV_SIDEBAR };
        // The one Bot section over the list; «Per computer» there is none (each part has its Bots).
        let grouped = self.model.as_ref().and_then(|m| m.sidebar.as_ref()).is_some_and(|s| crate::sidebar::by_computer(s, self.paired_entries()));
        let bots = if state.rail || grouped { 0. } else { self.sidebar.measure.section.map_or(0., |s| s.h) };
        out.insert("nav", [0., nav]);
        out.insert("list", [0., nav + NAV_ROW + crate::sidebar::style::metrics::LIST_TOP + bots]);
        out.insert("footer", [0., if state.rail { self.frame.height - EDGE } else { self.frame.height - FOOTER }]);
        out
    }

    /// Where each Bot's face is in the layout for `state` (chromeMotion.ts's `avatarPosition`):
    /// its square in the rail, or its row or tile in the sidebar (as last laid out), a 44 box,
    /// shown if it is in sight there (a face out of the list's sight, or under the rail's "⋯",
    /// flies unseen).
    fn chrome_faces(&self, state: State) -> Vec<(String, Spot)> {
        use crate::layout::{HEADER, RAIL};
        use crate::sidebar::style::rail as r;
        let Some(model) = self.model.as_ref() else { return Vec::new() };
        let conversations = model.state.conversations.as_slice();
        let pinned = model.sidebar.as_ref().map(|s| s.pinned.clone()).unwrap_or_default();
        let (tiles, rows) = cadrega_sidebar::ordered_bots(conversations, &pinned);
        let h = self.frame.height;
        let fallback = Spot { x: 10., y: 60., opacity: 0., size: r::FACE_SIZE };
        let fit = |y: f32, top: f32, bottom: f32| ((y >= top - 2. && y + AVATAR <= bottom + 2.), y.clamp(top, top.max(bottom - AVATAR)));
        if state.rail {
            // The rail's run holds every Computer's Bots: a face of this Mac's flies to its square there.
            let run = crate::rail::listed(conversations, &pinned, self.paired_entries(), &self.sidebar.computers);
            let (fits, more) = crate::rail::room(run.len(), h - HEADER);
            let view = (HEADER, HEADER + AVATAR.max(h - 155.));
            return tiles
                .iter()
                .chain(rows.iter())
                .map(|c| {
                    let spot = match run[..fits].iter().position(|s| s.key.here_id() == Some(c.id.as_str())) {
                        Some(k) => {
                            let (seen, y) = fit(HEADER + r::TOP + k as f32 * r::PITCH + (r::SQUARE - AVATAR) / 2., view.0, view.1);
                            Spot { x: r::LEFT + (r::SQUARE - AVATAR) / 2., y, opacity: if seen { 1. } else { 0. }, size: r::FACE_SIZE }
                        }
                        None => more.map_or(fallback, |top| Spot { x: r::LEFT + (r::SQUARE - AVATAR) / 2., y: HEADER + top + (r::SQUARE - AVATAR) / 2., ..fallback }),
                    };
                    (c.id.clone(), spot)
                })
                .collect();
        }
        let m = &self.sidebar.measure;
        let card = RAIL * state.p() - self.frame.sidebar_width() * state.c();
        let (top, bottom) = m.list[0].unwrap_or((crate::sidebar::NAV_SIDEBAR + NAV_ROW, h - FOOTER));
        tiles
            .iter()
            .chain(rows.iter())
            .map(|c| {
                let spot = match m.faces.iter().find(|(id, _)| *id == c.id) {
                    Some((_, b)) => {
                        let (seen, y) = fit(b.y + (b.h - AVATAR) / 2., top, bottom);
                        Spot { x: card + b.x + (b.w - AVATAR) / 2., y, opacity: if seen && !state.collapsed { 1. } else { 0. }, size: b.w }
                    }
                    None => fallback,
                };
                (c.id.clone(), spot)
            })
            .collect()
    }

    /// Once a frame, as the core's arrangement is read: the Bots moved or the sidebar put away
    /// or shown sets the chrome moving from what shows; then this frame of it.
    pub(crate) fn step_chrome(&mut self, window: &mut gpui::Window, cx: &mut gpui::Context<Self>) {
        let state = State { rail: self.frame.rail, collapsed: !self.frame.sidebar_open };
        let now = Instant::now();
        self.frame.chrome = None;
        self.chrome_since = None;
        // Not before the window has its size and the core's arrangement (a fixture's never moves).
        if self.frame.width <= 0. || self.model.as_ref().is_none_or(|m| m.sidebar.is_none()) {
            self.chrome_now = None;
            return;
        }
        let Some(was) = self.chrome_motion.state else {
            self.chrome_motion.settle(state);
            self.chrome_now = None;
            return;
        };
        let asked = self.chrome_motion.asked.take().filter(|t| now.saturating_duration_since(*t) < std::time::Duration::from_millis(100));
        for done in self.chrome_motion.takeoffs_done(now) {
            crate::kit::faces::set_live(&done.held.key, None);
        }
        // With macOS's Reduce Motion the window is where it ends at once, as the web build's
        // under `prefers-reduced-motion` (chromeMotion.ts).
        if was != state && crate::motion::reduced() {
            self.chrome_motion.settle(state);
            self.chrome_now = None;
            return;
        }
        if was != state {
            let (dest, faces_to) = (self.chrome_places(state), self.chrome_faces(state));
            let (from, faces_from) = (self.chrome_places(was), self.chrome_faces(was));
            self.chrome_motion.go(state, &from, dest, &faces_from, &faces_to, asked.unwrap_or(now));
            if self.chrome_motion.moving() {
                self.take_off(was, &faces_from, asked.unwrap_or(now));
                // After the frame: popovers are closed outside the window's drawing.
                cx.defer_in(window, |shell, _, cx| shell.chrome_set_off(cx));
            }
        } else if self.chrome_motion.moving() {
            // Where the layout puts them now (a Bot's row is known once laid out).
            let (dest, faces_to) = (self.chrome_places(state), self.chrome_faces(state));
            self.chrome_motion.aim(dest, &faces_to, now);
        } else {
            self.chrome_now = None;
            return;
        }
        // Taken first: a motion that ends here forgets when it began.
        let since = self.chrome_motion.since.unwrap_or(now);
        self.chrome_since = Some(since);
        self.chrome_now = self.chrome_motion.step(now);
        let Some(n) = self.chrome_now.as_ref() else {
            cx.defer_in(window, |shell, window, cx| shell.chrome_settled(window, cx));
            // Ended: where everything rests, for the frame-by-frame dump.
            crate::motion::dump("main", since, self.frame.regions().workspace.x);
            crate::motion::dump("chat", since, 0.);
            crate::motion::dump("card", since, crate::layout::RAIL * state.p() - self.frame.sidebar_width() * state.c());
            dump_faces(since, self.chrome_faces(state).iter().map(|(id, spot)| (id.as_str(), spot)));
            return;
        };
        self.frame.chrome = Some(self.chrome_motion.chrome(n));
        if crate::motion::dumping() {
            let frame = self.frame_for(&self.current).0;
            let live = frame.regions();
            let rest = crate::layout::Frame { chrome: None, ..frame }.regions();
            crate::motion::dump("main", since, live.workspace.x);
            crate::motion::dump("chat", since, live.chat.zip(rest.chat).map_or(0., |(a, b)| a.x - b.x));
        }
        crate::motion::dump("card", since, crate::layout::RAIL * n.p - self.frame.sidebar_width() * n.c);
        dump_faces(since, n.faces.iter().map(|f| (f.id.as_str(), &f.spot)));
        window.request_animation_frame();
    }

    /// The faces taking off mid-clip: the frame each showed where it was is held among the live
    /// ones under its flight's key and shown over its flight a moment (`TakeOff`), so its first frame in flight is
    /// the one last seen.
    fn take_off(&mut self, was: State, faces_from: &[(String, Spot)], at: Instant) {
        let places: &[&str] = if was.rail { &["rail"] } else { &["tile", "row"] };
        for (id, from) in faces_from {
            if from.opacity <= 0. || self.chrome_motion.takeoffs.iter().any(|t| t.id == *id) {
                continue;
            }
            let key = format!("{}{id}", crate::kit::faces::FLIGHT);
            let Some(canvas) = places.iter().find_map(|place| crate::kit::faces::hold_live(&format!("{place}:{id}"), &key)) else { continue };
            self.chrome_motion.takeoffs.push(TakeOff { id: id.clone(), held: crate::kit::faces::Held { key, canvas, size: from.size }, at });
        }
    }

    /// The chrome sets off (chromeMoving.ts's `chromeMoving`): a row's hover card goes, and none
    /// comes until it has settled (SidebarCards.tsx); a tip that shows waits for the end out of
    /// sight (chrome.css, `#shell.switching .tip`).
    fn chrome_set_off(&mut self, cx: &mut gpui::Context<Self>) {
        self.sidebar.cards.remove(cx);
        self.tips_hold(cx);
    }

    /// The chrome has settled: a tip held meanwhile shows, by its control where the layout puts it.
    fn chrome_settled(&mut self, window: &mut gpui::Window, cx: &mut gpui::Context<Self>) {
        self.tips_release(window, cx);
    }

    /// The card as this frame has it: at rest, or moved and cut, its parts off their places.
    pub(crate) fn chrome_card(&self) -> crate::sidebar::Card {
        use crate::layout::{EDGE, HEADER, RAIL};
        let (w, h) = (self.frame.sidebar_width(), self.frame.height);
        let Some(n) = self.chrome_now.as_ref() else { return crate::sidebar::Card::rest(self.frame.rail, w, h) };
        let (p, c) = (n.p, n.c);
        let nav = if self.frame.rail { crate::sidebar::NAV_RAIL } else { crate::sidebar::NAV_SIDEBAR };
        let flow = nav + NAV_ROW + crate::sidebar::style::metrics::LIST_TOP;
        crate::sidebar::Card {
            x: RAIL * p - w * c,
            width: w,
            height: h,
            top: HEADER * p,
            bottom: EDGE * p,
            cut: w * c,
            radius: crate::sidebar::style::frame::RADIUS * p,
            nav: n.off(&["nav"], 1),
            list: Some(n.at("list")[1] - flow),
            footer: Some((n.off(&["footer"], 1), 1. - p)),
            bots: Some(bots_text(p, c)),
        }
    }

    /// What the chrome draws over the card while it moves: the Bot section's text fading on its
    /// own (from where the sidebar layout has it), and the Bots' faces in flight.
    pub(crate) fn chrome_flights(&mut self, theme: &crate::kit::Theme, window: &gpui::Window, cx: &mut gpui::Context<Self>) -> Vec<gpui::AnyElement> {
        use gpui::{IntoElement, ParentElement, Styled, div, px};
        let Some(n) = self.chrome_now.clone() else { return Vec::new() };
        let mut out = Vec::new();
        let (w, h) = (self.frame.sidebar_width(), self.frame.height);
        let (p, c) = (n.p, n.c);
        let x = crate::layout::RAIL * p;
        let fade = bots_text(p, c);
        // The one section's text; «Per computer» each part's Bot block fades in its place (`Card::bots`).
        let grouped = self.model.as_ref().and_then(|m| m.sidebar.as_ref()).is_some_and(|s| crate::sidebar::by_computer(s, self.paired_entries()));
        if let (true, Some(origin), true, false) = (n.labels, self.sidebar.measure.section, fade > 0.002, grouped) {
            let m = &self.sidebar.measure;
            let a = m.list[0].unwrap_or((crate::sidebar::NAV_SIDEBAR + NAV_ROW, h - FOOTER));
            let b = m.list[1].unwrap_or((crate::sidebar::NAV_RAIL + NAV_ROW, h - crate::layout::EDGE));
            let (top, bottom) = (a.0 + (b.0 - a.0) * p, a.1 + (b.1 - a.1) * p);
            let (left, right) = ((x - w * c).max(0.), x + w * (1. - c));
            let at = (origin.x + x - w * c + 8. * p, origin.y + 12. * p);
            if let Some(labels) = self.sidebar.labels(self.model.as_ref(), self.paired_entries(), theme, origin.w, window, cx) {
                out.push(
                    div()
                        .absolute()
                        .left(px(left))
                        .top(px(top))
                        .w(px((right - left).max(0.)))
                        .h(px((bottom - top).max(0.)))
                        .overflow_hidden()
                        .opacity(fade)
                        .child(div().absolute().left(px(at.0 - left)).top(px(at.1 - top)).w(px(origin.w)).child(labels))
                        .into_any_element(),
                );
            }
        }
        let Some(model) = self.model.as_ref() else { return out };
        let all = model.state.conversations.as_slice();
        let now = Instant::now();
        for face in &n.faces {
            let Some(conversation) = model.state.conversation(&face.id) else { continue };
            let s = face.spot;
            let takeoff = self.chrome_motion.takeoffs.iter().find(|t| t.id == face.id).map(|t| (&t.held, t.left(now)));
            let inset = (AVATAR - s.size) / 2.;
            out.push(
                div()
                    .absolute()
                    .left(px(s.x + inset))
                    .top(px(s.y + inset))
                    .opacity(s.opacity)
                    .child(crate::sidebar::bots::flying(conversation, all, s.size, face.ends, theme.mode, takeoff))
                    .into_any_element(),
            );
        }
        out
    }
}

#[cfg(test)]
mod trajectory;

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn a_segment_starts_as_it_is_and_ends_at_rest() {
        let s = segment(10., 110., 0., 300., 200., -50.);
        let a = sample(&s, 0.);
        assert!((a.v - 10.).abs() < 1e-4 && (a.d - 200.).abs() < 1e-2 && (a.a + 50.).abs() < 1e-1, "{a:?}");
        let b = sample(&s, 299.999);
        assert!((b.v - 110.).abs() < 1e-2 && b.d.abs() < 1. && b.a.abs() < 50., "{b:?}");
        assert!(sample(&s, 300.).done);
        // From rest to rest it is the quintic smoothstep.
        let s = segment(0., 1., 0., 300., 0., 0.);
        assert!((sample(&s, 120.).v - smooth(0.4)).abs() < 1e-5);
    }

    fn places(x: f32) -> Positions {
        HashMap::from([("main", [x, 0.])])
    }

    #[test]
    fn a_change_of_mind_picks_up_the_speed() {
        let t0 = Instant::now();
        let mut m = ChromeMotion::default();
        let open = State { rail: true, collapsed: false };
        let away = State { rail: true, collapsed: true };
        m.go(open, &places(384.), places(384.), &[], &[], t0);
        assert!(m.step(t0).is_none());
        m.go(away, &places(384.), places(64.), &[], &[], t0);
        let at = |m: &mut ChromeMotion, ms: u64| m.step(t0 + Duration::from_millis(ms)).map(|n| (n.at("main")[0], n.c));
        let (x, c) = at(&mut m, 150).unwrap();
        assert!((x - (384. - 320. * smooth(0.5))).abs() < 0.5 && (c - 0.5).abs() < 0.01, "{x} {c}");
        // Back, 150 ms in: it goes on the way it went for a moment, then turns, and ends at rest.
        let t1 = t0 + Duration::from_millis(150);
        m.go(open, &places(64.), places(384.), &[], &[], t1);
        let (x1, _) = at(&mut m, 151).unwrap();
        assert!(x1 < x, "it keeps its speed: {x1} < {x}");
        // Still past the turn halfway back (it came at full speed), home near the end.
        let (x2, c2) = at(&mut m, 300).unwrap();
        assert!(x2 < x1 && c2 > 0.5, "{x2} {c2}");
        let (x3, c3) = at(&mut m, 400).unwrap();
        assert!(x3 > 360. && c3 < 0.06, "{x3} {c3}");
        assert!(at(&mut m, 460).is_none());
    }

    #[test]
    fn faces_fly_staggered_on_an_arc_and_land_where_measured() {
        let t0 = Instant::now();
        let mut m = ChromeMotion::default();
        m.go(State { rail: false, collapsed: false }, &Positions::new(), Positions::new(), &[], &[], t0);
        let spot = |x, y| Spot { x, y, opacity: 1., size: 36. };
        let from = [("a".to_string(), spot(14., 160.)), ("b".to_string(), spot(14., 210.))];
        let to = [("a".to_string(), spot(10., 59.5)), ("b".to_string(), spot(10., 112.5))];
        m.go(State { rail: true, collapsed: false }, &Positions::new(), Positions::new(), &from, &to, t0);
        let n = m.step(t0 + Duration::from_millis(5)).unwrap();
        // The second leaves 5 ms after the first.
        assert!(n.faces[0].spot.y < 160. && (n.faces[1].spot.y - 210.).abs() < 1e-3);
        // Halfway the arc takes it 10 px to the left at most (64 / 64 of it).
        let n = m.step(t0 + Duration::from_millis(150)).unwrap();
        let straight = 14. + (10. - 14.) * smooth(0.5);
        assert!((n.faces[0].spot.x - (straight - 10.)).abs() < 0.05, "{:?}", n.faces[0]);
        // Measured again, the flight ends there from where it began.
        m.aim(Positions::new(), &[("a".to_string(), spot(10., 70.))], t0 + Duration::from_millis(150));
        let n = m.step(t0 + Duration::from_millis(299)).unwrap();
        assert!((n.faces[0].spot.y - 70.).abs() < 0.1, "{:?}", n.faces[0]);
    }

    /// A tile's face (60) going to the rail (36) and back, as the window lays them out.
    fn tile_and_square() -> ([(String, Spot); 1], [(String, Spot); 1]) {
        let tile = Spot { x: 31., y: 160., opacity: 1., size: 60. };
        let square = Spot { x: 10., y: 59.5, opacity: 1., size: 36. };
        ([("a".to_string(), tile)], [("a".to_string(), square)])
    }

    fn sidebar_to_rail(t0: Instant) -> ChromeMotion {
        let mut m = ChromeMotion::default();
        m.go(State { rail: false, collapsed: false }, &Positions::new(), Positions::new(), &[], &[], t0);
        let (tile, square) = tile_and_square();
        m.go(State { rail: true, collapsed: false }, &Positions::new(), Positions::new(), &tile, &square, t0);
        m
    }

    #[test]
    fn a_face_changes_size_along_its_flight_and_lands_at_the_size_it_lands_on() {
        let t0 = Instant::now();
        let mut m = sidebar_to_rail(t0);
        let mut sizes = Vec::new();
        // At 120 frames a second, to the last frame before the real square takes over.
        for k in 0..36 {
            let n = m.step(t0 + Duration::from_micros(k * 8_333)).unwrap();
            let f = &n.faces[0];
            // It goes between the tile's face and the square's.
            assert_eq!(f.ends, [36., 60.]);
            sizes.push(f.spot.size);
        }
        assert!((sizes[0] - 60.).abs() < 1e-4, "it leaves at the tile's size: {}", sizes[0]);
        assert!((sizes[18] - (60. - 24. * smooth(150. / 300.))).abs() < 0.05, "halfway, the quintic: {}", sizes[18]);
        assert!(sizes.windows(2).all(|w| w[1] <= w[0]), "it only shrinks: {sizes:?}");
        // The largest step a frame is the curve's top speed (24 × 15/8 over 300 ms) by a frame.
        let step = sizes.windows(2).map(|w| w[0] - w[1]).fold(0., f32::max);
        assert!(step <= 24. * 1.875 * 8.333 / 300. + 1e-3, "{step}");
        // The last frame in flight is the square's size within a hundredth of a point: the hand-over
        // to the real square changes nothing.
        let last = m.step(t0 + Duration::from_micros(299_900)).unwrap().faces[0].spot.size;
        assert!((last - 36.).abs() < 0.01, "{last}");
        assert!(m.step(t0 + Duration::from_millis(300)).is_none());
    }

    #[test]
    fn a_face_turned_back_mid_flight_keeps_its_size_and_its_speed() {
        let t0 = Instant::now();
        let mut m = sidebar_to_rail(t0);
        let t1 = t0 + Duration::from_millis(120);
        let before = m.step(t1 - Duration::from_millis(1)).unwrap().faces[0].spot.size;
        let at = m.step(t1).unwrap().faces[0].spot.size;
        assert!(at < 55. && before - at > 0.05, "shrinking on its way: {before} {at}");
        // Back to the sidebar, 120 ms in: from where it is, as fast as it shrinks.
        let (tile, square) = tile_and_square();
        m.go(State { rail: false, collapsed: false }, &Positions::new(), Positions::new(), &square, &tile, t1);
        let after = m.step(t1 + Duration::from_millis(1)).unwrap().faces[0].spot.size;
        assert!(((after - at) - (at - before)).abs() < 0.02, "the same speed across the turn: {before} {at} {after}");
        let n = m.step(t1 + Duration::from_millis(1)).unwrap();
        assert_eq!(n.faces[0].ends, [36., 60.], "between the same two faces");
        let last = m.step(t1 + Duration::from_micros(299_900)).unwrap().faces[0].spot.size;
        assert!((last - 60.).abs() < 0.02, "home at the tile's size: {last}");
        assert!(m.step(t1 + Duration::from_millis(300)).is_none());
    }

    #[test]
    fn a_face_measured_again_lands_at_the_size_measured() {
        let t0 = Instant::now();
        let mut m = ChromeMotion::default();
        m.go(State { rail: true, collapsed: false }, &Positions::new(), Positions::new(), &[], &[], t0);
        let (tile, square) = tile_and_square();
        // The sidebar not yet laid out: the face's tile is guessed at a row's size, then measured.
        let guess = [("a".to_string(), Spot { size: 36., ..tile[0].1 })];
        m.go(State { rail: false, collapsed: false }, &Positions::new(), Positions::new(), &square, &guess, t0);
        assert_eq!(m.step(t0 + Duration::from_millis(16)).unwrap().faces[0].ends, [36., 36.]);
        m.aim(Positions::new(), &tile, t0 + Duration::from_millis(16));
        let mid = m.step(t0 + Duration::from_millis(150)).unwrap().faces[0].spot.size;
        assert!(mid > 40. && mid < 56., "growing on its way to the measured tile: {mid}");
        let n = m.step(t0 + Duration::from_micros(299_900)).unwrap();
        assert!((n.faces[0].spot.size - 60.).abs() < 0.02 && n.faces[0].ends == [36., 60.], "{:?}", n.faces[0]);
    }

    #[test]
    fn a_flight_aimed_anew_mid_way_goes_on_from_where_it_is_as_fast() {
        let t0 = Instant::now();
        let mut m = ChromeMotion::default();
        m.go(State { rail: true, collapsed: false }, &Positions::new(), Positions::new(), &[], &[], t0);
        // From the rail's square to a row (36 both), on an arc; the main column with it.
        let square = [("a".to_string(), Spot { x: 10., y: 59.5, opacity: 1., size: 36. })];
        let row = [("a".to_string(), Spot { x: 18., y: 248., opacity: 1., size: 36. })];
        let tile = [("a".to_string(), Spot { x: 128., y: 150., opacity: 1., size: 60. })];
        m.go(State { rail: false, collapsed: false }, &places(464.), places(400.), &square, &row, t0);
        let at = |m: &mut ChromeMotion, us: u64| {
            let n = m.step(t0 + Duration::from_micros(us)).unwrap();
            let f = n.faces[0].spot;
            [f.x, f.y, f.size, n.at("main")[0]]
        };
        // The values just before, at and just after an aim, and the steps either side.
        let check = |m: &mut ChromeMotion, us: u64, dest: &[(String, Spot)], main: f32, what: &str| {
            let (before, here) = (at(m, us - 1_000), at(m, us));
            m.aim(places(main), dest, t0 + Duration::from_micros(us));
            let (again, after) = (at(m, us), at(m, us + 1_000));
            for k in 0..4 {
                assert!((again[k] - here[k]).abs() < 1e-3, "{what}, value {k}: {} then {}", here[k], again[k]);
                let (was, is) = (here[k] - before[k], after[k] - again[k]);
                assert!((is - was).abs() < 0.05, "{what}, speed {k}: {was} a ms, then {is}");
            }
        };
        // 150 ms in, the row turns out to be a tile (a pin): from 36 to 60, elsewhere.
        check(&mut m, 150_000, &tile, 400., "row to tile");
        // And 60 ms later, unpinned again: back to the row.
        check(&mut m, 210_000, &row, 400., "tile to row");
        // It lands where it was last aimed, its size the row's, within the least time an aim takes.
        let end = 210_000 + (REAIM_LEAST as u64) * 1_000 - 100;
        let last = at(&mut m, end);
        assert!((last[0] - 18.).abs() < 0.05 && (last[1] - 248.).abs() < 0.05 && (last[2] - 36.).abs() < 0.01, "{last:?}");
        assert!(m.step(t0 + Duration::from_micros(end + 1_000)).is_none());
    }

    #[test]
    fn a_motion_days_after_the_first_goes_as_finely() {
        let t0 = Instant::now();
        let mut m = ChromeMotion::default();
        let open = State { rail: true, collapsed: false };
        let away = State { rail: true, collapsed: true };
        m.go(open, &places(384.), places(384.), &[], &[], t0);
        m.go(away, &places(384.), places(64.), &[], &[], t0);
        assert!(m.step(t0 + Duration::from_millis(400)).is_none());
        // Three days on, a millisecond is still a millisecond (counted from the first motion,
        // time went by steps of 16).
        let t1 = t0 + Duration::from_secs(3 * 86_400);
        m.go(open, &places(64.), places(384.), &[], &[], t1);
        let mut c = |ms: u64| m.step(t1 + Duration::from_millis(ms)).unwrap().c;
        let (a, b) = (c(150), c(151));
        assert!((a - 0.5).abs() < 1e-3 && b < a, "{a} {b}");
    }
}
