//! Motion and placement: the springs of the web build, and where the Panoramica puts
//! windows (as `moveset/windows.ts`).

/// A rectangle in points from the window's top left.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl Rect {
    pub fn lerp(self, to: Rect, t: f32) -> Rect {
        Rect { x: self.x + (to.x - self.x) * t, y: self.y + (to.y - self.y) * t, w: self.w + (to.w - self.w) * t, h: self.h + (to.h - self.h) * t }
    }
    pub fn offset(self, dx: f32, dy: f32) -> Rect {
        Rect { x: self.x + dx, y: self.y + dy, ..self }
    }
}

pub const GAP: f32 = 22.;
/// The largest scale a window is shown at.
pub const MOST: f32 = 0.9;

/// The windows in rows, in their order and shapes, at one scale: the rows that give the
/// largest (moveset/windows.ts `arrange`, ported). Each row fills up to about its share of
/// all the widths, is centred, and centres its windows in its height; `gap` between them,
/// none round them. Returns each window's place in `area`, the row it is in, and the scale.
pub fn arrange(sizes: &[(f32, f32)], area: Rect) -> Vec<(Rect, usize)> {
    arrange_with(sizes, area, GAP).0
}

fn arrange_with(sizes: &[(f32, f32)], area: Rect, gap: f32) -> (Vec<(Rect, usize)>, f32) {
    let n = sizes.len();
    if n == 0 {
        return (Vec::new(), 0.);
    }
    let total: f32 = sizes.iter().map(|s| s.0).sum();
    let mut best: (Vec<Vec<usize>>, f32) = (Vec::new(), 0.);
    for count in 1..=n {
        let share = total / count as f32;
        let mut rows: Vec<Vec<usize>> = Vec::new();
        let (mut row, mut used) = (Vec::new(), 0.);
        for (i, size) in sizes.iter().enumerate() {
            let left = count - rows.len();
            // A window goes on the next row when it would pass the share by more than half
            // of itself, or when the windows left are only enough for the rows left.
            if !row.is_empty() && left > 1 && (used + size.0 / 2. > share || n - i < left) {
                rows.push(std::mem::take(&mut row));
                used = 0.;
            }
            row.push(i);
            used += size.0;
        }
        rows.push(row);
        let widest = rows
            .iter()
            .map(|r| (area.w - gap * (r.len() - 1) as f32) / r.iter().map(|&i| sizes[i].0).sum::<f32>())
            .fold(f32::INFINITY, f32::min);
        let tall: f32 = rows.iter().map(|r| r.iter().map(|&i| sizes[i].1).fold(f32::NEG_INFINITY, f32::max)).sum();
        let s = widest.min((area.h - gap * (rows.len() - 1) as f32) / tall).min(MOST);
        if s > best.1 {
            best = (rows, s);
        }
    }
    // So many windows that the gaps alone pass the area: they go first; with no area at
    // all, they still have a place.
    if best.0.is_empty() && gap > 0. {
        return arrange_with(sizes, area, 0.);
    }
    if best.0.is_empty() {
        best = (vec![(0..n).collect()], 0.01);
    }
    let (rows, s) = best;
    let heights: Vec<f32> = rows.iter().map(|r| r.iter().map(|&i| sizes[i].1).fold(f32::NEG_INFINITY, f32::max) * s).collect();
    let mut y = (area.h - (heights.iter().sum::<f32>() + gap * (rows.len() - 1) as f32)) / 2.;
    let mut out = vec![(Rect::default(), 0); n];
    for (k, r) in rows.iter().enumerate() {
        let mut x = (area.w - (r.iter().map(|&i| sizes[i].0 * s).sum::<f32>() + gap * (r.len() - 1) as f32)) / 2.;
        for &i in r {
            let (w, h) = (sizes[i].0 * s, sizes[i].1 * s);
            out[i] = (Rect { x: area.x + x, y: area.y + y + (heights[k] - h) / 2., w, h }, k);
            x += w + gap;
        }
        y += heights[k] + gap;
    }
    (out, s)
}

/// The longest time a spring is stepped through, in seconds: by then a chat coming in from
/// its 96 points (switch.rs, the one spring stepped by the clock alone) is within a twentieth
/// of one.
const LONGEST_STEP: f32 = 1.;

/// A damped spring towards zero, stepped by the millisecond.
#[derive(Clone, Copy, Debug)]
pub struct Spring {
    pub x: f32,
    pub v: f32,
    pub w: f32,
    pub z: f32,
}

impl Spring {
    pub fn new(x: f32, v: f32, w: f32, z: f32) -> Self {
        Self { x, v, w, z }
    }
    pub fn step(&mut self, dt: f32) {
        // A step of more than a second lands it at rest: by the millisecond, the first frame
        // of a window back after hours out of sight would loop once for each of them.
        if dt > LONGEST_STEP {
            (self.x, self.v) = (0., 0.);
            return;
        }
        let n = (dt * 1000.).ceil().max(1.) as usize;
        let h = dt / n as f32;
        for _ in 0..n {
            let a = -self.w * self.w * self.x - 2. * self.z * self.w * self.v;
            self.v += a * h;
            self.x += self.v * h;
        }
    }
    /// Within `eps` of zero, and nearly still.
    pub fn resting(&self, eps: f32) -> bool {
        self.x.abs() < eps && self.v.abs() < eps * 20.
    }
}

pub fn smooth(t: f32) -> f32 {
    let t = t.clamp(0., 1.);
    t * t * (3. - 2. * t)
}

/// A crossfade between two layers the window server lays one over the other (src-over), the
/// coming one on top. Linear opacities that add up to one leave a hole: two layers at 0.5 cover
/// 0.75, and the ground shows through at every change (the strobe seen in the owner's recordings
/// of a quick switch, 2026-12-03). Here the coming layer rises on `smooth`, and the leaving one
/// stays nearly whole until the coming one covers it (`1 - u^5`): together they never cover less
/// than 93 % of a pixel (`1 - s^5 + s^6`, its least at s = 5/6).
///
/// `from` is the coming layer's opacity when it began, `leave` the leaving one's: a fresh
/// crossing is `Fade::FRESH` (0 and 1); one turned back half way starts each where it was.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Fade {
    pub from: f32,
    pub leave: f32,
}

impl Fade {
    pub const FRESH: Fade = Fade { from: 0., leave: 1. };

    /// Reverse the draw order without changing either picture's visible contribution.
    /// The former bottom layer becomes the top layer; its visible share was attenuated
    /// by the former top layer. The new bottom layer fills the same share as before.
    pub fn reversed(coming: f32, leaving: f32) -> Self {
        let from = leaving * (1. - coming);
        let room = 1. - from;
        Self { from, leave: if room > 0. { (coming / room).min(1.) } else { 0. } }
    }

    /// The coming layer's opacity and the leaving one's at `t` of the crossing (0 to 1).
    pub fn at(&self, t: f32) -> (f32, f32) {
        let u = smooth(t);
        (self.from + (1. - self.from) * u, self.leave * (1. - u.powi(5)))
    }
}

/// How much of a pixel two layers cover, one at `a` over one at `b` (src-over).
#[cfg(test)]
pub fn coverage(a: f32, b: f32) -> f32 {
    a + b * (1. - a)
}

/// Whether macOS's Reduce Motion is on (System Settings, Accessibility, Display): the chrome's
/// own motions are then at once, as the web build's are under `prefers-reduced-motion`. Read
/// as a motion is about to start, on the main thread. A check asks for it with
/// `CADREGA_REDUCE_MOTION=1` (switches.rs), the Mac's setting untouched.
pub fn reduced() -> bool {
    use objc::{class, msg_send, sel, sel_impl};
    if crate::switches::reduce_motion() == Some("1") {
        return true;
    }
    unsafe {
        let workspace: cocoa::base::id = msg_send![class!(NSWorkspace), sharedWorkspace];
        let on: cocoa::base::BOOL = msg_send![workspace, accessibilityDisplayShouldReduceMotion];
        on != cocoa::base::NO
    }
}

thread_local! {
    static REDUCED_READ: std::cell::Cell<Option<(std::time::Instant, bool)>> = const { std::cell::Cell::new(None) };
}

/// `reduced`, read at most every two seconds: for what asks every frame (the Orchestra mark).
pub fn reduced_cached() -> bool {
    REDUCED_READ.with(|read| match read.get() {
        Some((at, on)) if at.elapsed() < std::time::Duration::from_secs(2) => on,
        _ => {
            let on = reduced();
            read.set(Some((std::time::Instant::now(), on)));
            on
        }
    })
}

/// Reduce Motion said for this thread's next two seconds, for the tests of what it changes.
#[cfg(test)]
pub fn reduced_for_test(on: bool) {
    REDUCED_READ.with(|read| read.set(Some((std::time::Instant::now(), on))));
}

/// `CADREGA_MOTION_DUMP`, read once.
fn dump_path() -> Option<&'static std::path::Path> {
    static PATH: std::sync::OnceLock<Option<std::path::PathBuf>> = std::sync::OnceLock::new();
    PATH.get_or_init(|| std::env::var_os("CADREGA_MOTION_DUMP").map(Into::into)).as_deref()
}

/// Whether `CADREGA_MOTION_DUMP` is set (read once): what makes a line's words only when it is.
pub fn dumping() -> bool {
    dump_path().is_some()
}

/// `CADREGA_MOTION_DUMP=<file>`: a value that moves, a line a frame (`what seconds value`), the
/// seconds from `since`, for the checks' frame by frame (fidelity.mjs `motion`). Unset, it
/// does nothing: no environment read, no file, every frame it is called in.
pub fn dump(what: &str, since: std::time::Instant, value: f32) {
    dump_to(dump_path(), what, since, value);
}

fn dump_to(path: Option<&std::path::Path>, what: &str, since: std::time::Instant, value: f32) {
    let Some(path) = path else { return };
    use std::io::Write;
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "{what} {} {value}", since.elapsed().as_secs_f32());
    }
}

/// `CADREGA_FRAME_LOG=<file>`: what each frame drew of the chrome that moves with its chat (the
/// divider, the strip, the panel's page), a line each after the frame's own (`frame <ms>`, the
/// milliseconds since the first): the checks' frame by frame. `text` is made only when asked.
pub fn frame_log(text: impl FnOnce() -> String) {
    use std::io::Write;
    use std::sync::OnceLock;
    static LOG: OnceLock<Option<std::sync::Mutex<std::fs::File>>> = OnceLock::new();
    let log = LOG.get_or_init(|| {
        let path = std::env::var_os("CADREGA_FRAME_LOG")?;
        std::fs::OpenOptions::new().create(true).append(true).open(path).ok().map(std::sync::Mutex::new)
    });
    if let Some(file) = log
        && let Ok(mut file) = file.lock()
    {
        let _ = writeln!(file, "{}", text());
    }
}

/// The atlases' tiles made so far, in a build with the `atlas-count` feature (vendor/CADREGA.md);
/// none in any other.
pub fn atlas_tiles() -> Option<usize> {
    #[cfg(feature = "atlas-count")]
    return Some(gpui::ATLAS_TILES_MADE.load(std::sync::atomic::Ordering::Relaxed));
    #[cfg(not(feature = "atlas-count"))]
    None
}

/// The milliseconds since the frame log's first frame, for its lines.
pub fn frame_ms() -> f32 {
    use std::sync::OnceLock;
    static START: OnceLock<std::time::Instant> = OnceLock::new();
    START.get_or_init(std::time::Instant::now).elapsed().as_secs_f32() * 1000.
}

/// CSS's `cubic-bezier(x1, y1, x2, y2)` at `t` of the way: x solved by halving, then y.
pub fn bezier([x1, y1, x2, y2]: [f32; 4], t: f32) -> f32 {
    if t <= 0. {
        return 0.;
    }
    if t >= 1. {
        return 1.;
    }
    let at = |a: f32, b: f32, s: f32| 3. * a * s * (1. - s) * (1. - s) + 3. * b * s * s * (1. - s) + s * s * s;
    let (mut lo, mut hi) = (0., 1.);
    for _ in 0..30 {
        let mid = (lo + hi) / 2.;
        if at(x1, x2, mid) < t {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    at(y1, y2, (lo + hi) / 2.)
}

/// CSS's `ease`.
pub const EASE: [f32; 4] = [0.25, 0.1, 0.25, 1.];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_crossfade_never_leaves_a_hole() {
        for fade in [Fade::FRESH, Fade { from: 0.3, leave: 0.9 }, Fade { from: 0.97, leave: 0.29 }] {
            let mut least: f32 = 1.;
            for i in 0..=1000 {
                let (coming, leaving) = fade.at(i as f32 / 1000.);
                least = least.min(coverage(coming, leaving));
            }
            let start = coverage(fade.from, fade.leave);
            assert!(least >= 0.90_f32.min(start) - 1e-4, "{fade:?}: covers {least:.3}");
        }
        assert_eq!(Fade::FRESH.at(0.), (0., 1.));
        assert_eq!(Fade::FRESH.at(1.), (1., 0.));
        // Two linear halves cover three quarters: the hole this replaces.
        assert!((coverage(0.5, 0.5) - 0.75).abs() < 1e-6);
    }
    // moveset.test.ts's "windows in rows", against the same numbers.
    #[test]
    fn every_shape_keeps_one_scale_inside_the_area() {
        let sizes: Vec<(f32, f32)> = std::iter::once((663., 1030.)).chain(std::iter::repeat_n((684., 980.), 7)).collect();
        let area = Rect { x: 0., y: 0., w: 1304., h: 900. };
        let (placed, s) = arrange_with(&sizes, area, GAP);
        assert!(s > 0.3);
        for (size, (r, _)) in sizes.iter().zip(&placed) {
            assert!(r.x >= -0.01 && r.y >= -0.01 && r.x + size.0 * s <= 1304.01 && r.y + size.1 * s <= 900.01);
        }
    }

    #[test]
    fn a_step_of_hours_lands_the_spring_at_rest() {
        // A window back after days out of sight: one step, not one for each millisecond.
        let mut s = Spring::new(96., -400., 15.8, 1.24);
        s.step(3. * 86_400.);
        assert_eq!((s.x, s.v), (0., 0.));
        assert!(s.resting(0.01));
        // A frame's step is stepped through as ever.
        let mut s = Spring::new(96., 0., 15.8, 1.24);
        s.step(0.016);
        assert!(s.x > 90. && s.x < 96. && s.v < 0., "{s:?}");
    }

    #[test]
    fn a_window_alone_has_the_largest_scale_centred() {
        let (placed, s) = arrange_with(&[(1000., 800.)], Rect { x: 0., y: 0., w: 1000., h: 800. }, GAP);
        assert_eq!(s, MOST);
        assert!((placed[0].0.x - 50.).abs() < 1e-3 && (placed[0].0.y - 40.).abs() < 1e-3);
    }

    #[test]
    fn every_window_has_a_place_and_the_order_is_kept() {
        let many = vec![(684., 720.); 500];
        for (w, h) in [(420., 596.), (800., 600.), (0., 0.)] {
            let (placed, s) = arrange_with(&many, Rect { x: 0., y: 0., w, h }, GAP);
            assert_eq!(placed.len(), 500);
            assert!(s > 0.);
        }
        let (placed, _) = arrange_with(&[(600., 400.); 5], Rect { x: 0., y: 0., w: 1300., h: 900. }, GAP);
        for pair in placed.windows(2) {
            assert!(pair[1].0.y > pair[0].0.y || pair[1].0.x > pair[0].0.x);
        }
    }

    #[test]
    fn a_dump_unset_writes_nothing_and_set_writes_a_line() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("motion.txt");
        dump_to(None, "x", std::time::Instant::now(), 1.);
        assert!(!file.exists());
        dump_to(Some(&file), "x", std::time::Instant::now(), 2.5);
        let text = std::fs::read_to_string(&file).unwrap();
        assert!(text.starts_with("x ") && text.trim_end().ends_with(" 2.5"), "{text}");
        // The tests run without it: unset, the dump is read once and stays off.
        if std::env::var_os("CADREGA_MOTION_DUMP").is_none() {
            assert!(!dumping() && dump_path().is_none());
        }
    }
}
