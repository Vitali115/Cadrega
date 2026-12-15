//! The cold start's splash: from the window's first frame, the mark drawn with Metal over the
//! whole window, titlebar included (splash.m draws it, splash.metal is the picture), until the app
//! under it is alive. Then an iris opens onto it, and everything of the splash is let go: the
//! view, its layer, its display link and its thread, the pipeline, the device.
//!
//! What has to be true before the iris opens, each told here by where it happens:
//! - the helper has started and said `Ready` (shell.rs `receive`): the core is up;
//! - the first bootstrap is read (shell.rs `refresh_snapshot`): chats, workspace, sidebar,
//!   appearance;
//! - the active style is read (shell.rs `refresh_core_style`);
//! - the view the window opens on is drawn (shell.rs `opening_view_ready`, then the next frame):
//!   the chat in front laid out on its timeline with its composer, or the new chat's page.
//!
//! The mark stands at 0.91 s: the iris never opens before `EXIT_MIN`, and at once after it if
//! all is ready; with the core ready and the view not drawn after `VIEW_GRACE`, it opens all the
//! same; with nothing after `TIMEOUT`, it opens too (splash.m's safety timer). A question in front
//! (the pages' admission, the archive, a core that stopped) takes it away at once (`abort`).
//!
//! Only an interactive cold start of this Mac's own window shows it: never a check (`--headless`,
//! `--shot`, `--bench`, `--a11y`, `--menus`, a bundle's own check), a fixture, the kit's gallery,
//! a shielded window, a Collaudo started in the background, a window on another Computer; never
//! the window coming back from the Dock (that is `app::show`, which makes no window). A check
//! that pictures it asks for it (`CADREGA_SHELL_SPLASH=1`), and may freeze a moment of it
//! (`CADREGA_SHELL_SPLASH_AT`) and film it (`CADREGA_SHELL_SPLASH_FILM`). Under Reduce Motion it
//! is the mark standing still, faded out when the app is ready (`CADREGA_SHELL_SPLASH_STILL=1`
//! shows that variant to a check).
use std::ffi::c_void;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::time::Instant;

unsafe extern "C" {
    fn cadrega_splash_prepare(source: *const u8, length: usize);
    fn cadrega_splash_reduce_motion() -> i32;
    fn cadrega_splash_attach(view: *mut c_void, reduce: i32, hold_t: f64, hold_ex: f64, wait_ms: i32) -> i32;
    fn cadrega_splash_shown(timeout: f64);
    fn cadrega_splash_now() -> f64;
    fn cadrega_splash_exit_at(at: f64);
    fn cadrega_splash_abort();
    fn cadrega_splash_ground(r: f32, g: f32, b: f32);
}

/// The picture, compiled by Metal while the app starts (`prepare`).
pub const SOURCE: &str = include_str!("splash.metal");
/// The earliest the iris opens: the mark traced and filled (splash.metal: 1.05 s of the
/// prototype's build at 1.15 its pace), then its settle begun.
pub const EXIT_MIN: f64 = 0.96;
/// The core ready and the view still not drawn after this long: the iris opens all the same.
pub const VIEW_GRACE: f64 = 1.5;
/// Nothing ready after this long (a helper that never says Ready, a core that never answers):
/// the iris opens on whatever the window shows.
pub const TIMEOUT: f64 = 10.0;
/// How long the window waits for the pipeline before it shows (it shows black either way).
const WAIT_MS: i32 = 120;

/// What the iris waits for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Signal {
    Helper = 1,
    Bootstrap = 2,
    Style = 4,
    View = 8,
}
const CORE: u8 = Signal::Helper as u8 | Signal::Bootstrap as u8 | Signal::Style as u8;

impl Signal {
    fn name(self) -> &'static str {
        match self {
            Signal::Helper => "helper ready",
            Signal::Bootstrap => "bootstrap read",
            Signal::Style => "style read",
            Signal::View => "view drawn",
        }
    }
}

/// What the command line says of this launch (main.rs).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Launch {
    /// `--headless`, `--shot`, `--bench`, `--a11y`, `--menus`, a bundle's check.
    pub check: bool,
    pub fixture: bool,
    pub gallery: bool,
    pub shielded: bool,
    /// A Collaudo its scripts started, in the background.
    pub background: bool,
    /// A window on another Computer.
    pub remote: bool,
}

/// Whether this launch shows the splash: an interactive cold start of this Mac's window, or a
/// check that asks for it (`CADREGA_SHELL_SPLASH=1`; `0` turns it off).
pub fn wanted(launch: Launch, asked: Option<&str>) -> bool {
    match asked {
        Some("1") => true,
        Some("0") => false,
        _ => !(launch.check || launch.fixture || launch.gallery || launch.shielded || launch.background || launch.remote),
    }
}

/// A check's frozen moment (`CADREGA_SHELL_SPLASH_AT`): `0.35` holds the story at 0.35 s (the
/// mark being traced); `x0.5` lets it run and holds the exit half way (the iris half open on the
/// app). Nothing holds otherwise.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Hold {
    None,
    Time(f64),
    Exit(f64),
}

pub fn hold(text: Option<&str>) -> Hold {
    let Some(text) = text.map(str::trim) else { return Hold::None };
    let (exit, number) = match text.strip_prefix('x') {
        Some(rest) => (true, rest),
        None => (false, text),
    };
    match number.parse::<f64>() {
        Ok(v) if v.is_finite() && exit && (0.0..=1.0).contains(&v) => Hold::Exit(v),
        Ok(v) if v.is_finite() && !exit && v >= 0.0 => Hold::Time(v),
        _ => Hold::None,
    }
}

/// When the iris starts, at story time `now` with everything ready: never before the mark
/// stands, at once after; under Reduce Motion (no mark being built) at once.
pub fn exit_at(now: f64, reduce: bool) -> f64 {
    if reduce { now } else { now.max(EXIT_MIN) }
}

/// The deadline set when the core is ready but the view not yet drawn.
pub fn grace_at(now: f64, reduce: bool) -> f64 {
    exit_at(now + VIEW_GRACE, reduce)
}

// The phases, as an atomic the frame reads cheaply (`wants_view`).
const IDLE: u8 = 0;
const PREPARED: u8 = 1;
const ATTACHED: u8 = 2;
const WAITING: u8 = 3;
const EXITING: u8 = 4;
const GONE: u8 = 5;

static PHASE: AtomicU8 = AtomicU8::new(IDLE);
static SIGNALS: AtomicU8 = AtomicU8::new(0);
static VIEW_ASKED: AtomicBool = AtomicBool::new(false);
static GRACE_SET: AtomicBool = AtomicBool::new(false);

struct Timings {
    started: Instant,
    reduce: bool,
    /// What happened, in order: its name, ms since the process began, story seconds.
    lines: Vec<(&'static str, f64, f64)>,
}

static TIMINGS: Mutex<Option<Timings>> = Mutex::new(None);

/// The process's own start: milliseconds from the kernel's exec to `Instant::now()`, so the log
/// says when the window showed after the app was launched, not after `main` began.
fn exec_offset_ms() -> f64 {
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as i32;
    let read = unsafe { libc::proc_pidinfo(std::process::id() as i32, libc::PROC_PIDTBSDINFO, 0, (&mut info as *mut libc::proc_bsdinfo).cast(), size) };
    if read != size {
        return 0.;
    }
    let start = std::time::UNIX_EPOCH + std::time::Duration::new(info.pbi_start_tvsec, info.pbi_start_tvusec as u32 * 1000);
    std::time::SystemTime::now().duration_since(start).map_or(0., |d| d.as_secs_f64() * 1000.)
}

/// Remembered first thing in `main`: what every line of the splash's log counts from.
pub fn mark_start() {
    let now = Instant::now();
    let offset = std::time::Duration::from_secs_f64(exec_offset_ms().max(0.) / 1000.);
    let mut timings = TIMINGS.lock().unwrap_or_else(|e| e.into_inner());
    if timings.is_none() {
        // Include exec → main in the existing summary, before the log is open.
        *timings = Some(Timings {
            started: now.checked_sub(offset).unwrap_or(now),
            reduce: false,
            lines: vec![("main", offset.as_secs_f64() * 1000., 0.)],
        });
    }
}

fn note(what: &'static str, story: f64) {
    let mut timings = TIMINGS.lock().unwrap_or_else(|e| e.into_inner());
    let timings = timings.get_or_insert_with(|| Timings { started: Instant::now(), reduce: false, lines: Vec::new() });
    let ms = timings.started.elapsed().as_secs_f64() * 1000.;
    timings.lines.push((what, ms, story));
    eprintln!("avvio: splash {what} at {ms:.0} ms (story {story:.3} s)");
}

/// The splash's whole start on one line, once it is gone.
fn summary(ended: &'static str) {
    let timings = TIMINGS.lock().unwrap_or_else(|e| e.into_inner());
    let Some(timings) = timings.as_ref() else { return };
    let parts: Vec<String> = timings.lines.iter().map(|(what, ms, _)| format!("{what} {ms:.0}")).collect();
    eprintln!("avvio: splash {ended}{}: {} (ms since launch)", if timings.reduce { " (Reduce Motion)" } else { "" }, parts.join(" · "));
}

/// The pipeline compiled on Metal's own queues while the rest of the app starts: called as soon
/// as the launch is known to show the splash, before the app's run loop.
pub fn prepare() {
    if PHASE.compare_exchange(IDLE, PREPARED, Ordering::SeqCst, Ordering::SeqCst).is_ok() {
        unsafe { cadrega_splash_prepare(SOURCE.as_ptr(), SOURCE.len()) };
        let ms = TIMINGS.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map_or(0., |t| t.started.elapsed().as_secs_f64() * 1000.);
        eprintln!("avvio: splash prepared at {ms:.0} ms");
    }
}

/// The splash on the window that is being made, hidden (main.rs opens it so): its first frame
/// drawn and presented with the transaction that will show the window. False if it could not be
/// (no Metal device, no window yet): the window shows as it always did.
pub fn attach(window: &gpui::Window) -> bool {
    if PHASE.load(Ordering::SeqCst) != PREPARED {
        return false;
    }
    let Some(view) = ns_view(window) else { return false };
    // Reduce Motion, or a check that pictures its variant without touching the Mac's setting.
    let reduce = unsafe { cadrega_splash_reduce_motion() } == 1 || std::env::var("CADREGA_SHELL_SPLASH_STILL").as_deref() == Ok("1");
    let (hold_t, hold_ex) = match hold(std::env::var("CADREGA_SHELL_SPLASH_AT").ok().as_deref()) {
        Hold::None => (-1., -1.),
        Hold::Time(t) => (t, -1.),
        Hold::Exit(e) => (-1., e),
    };
    let attached = unsafe { cadrega_splash_attach(view, reduce as i32, hold_t, hold_ex, WAIT_MS) } == 1;
    if attached {
        PHASE.store(ATTACHED, Ordering::SeqCst);
        if let Some(timings) = TIMINGS.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            timings.reduce = reduce;
        }
    } else {
        // Nothing of it from now: the frames stop asking (`ground`, `wants_view`).
        PHASE.store(GONE, Ordering::SeqCst);
        eprintln!("avvio: splash: not attached (no Metal device or no window): the window shows as before");
    }
    attached
}

/// The window is on screen: the story's clock starts.
pub fn shown() {
    if PHASE.compare_exchange(ATTACHED, WAITING, Ordering::SeqCst, Ordering::SeqCst).is_ok() {
        unsafe { cadrega_splash_shown(TIMEOUT) };
    }
}

/// One of the four things the iris waits for, from where it happens. Once all four are in, the
/// iris opens (at `EXIT_MIN` at the earliest); with the core's three and no view, after
/// `VIEW_GRACE`.
pub fn signal(signal: Signal) {
    let phase = PHASE.load(Ordering::SeqCst);
    if phase != WAITING && phase != ATTACHED {
        return;
    }
    let before = SIGNALS.fetch_or(signal as u8, Ordering::SeqCst);
    if before & signal as u8 != 0 {
        return;
    }
    let now = unsafe { cadrega_splash_now() };
    note(signal.name(), now);
    let signals = before | signal as u8;
    let reduce = TIMINGS.lock().unwrap_or_else(|e| e.into_inner()).as_ref().is_some_and(|t| t.reduce);
    if signals & CORE == CORE && signals & Signal::View as u8 != 0 {
        unsafe { cadrega_splash_exit_at(exit_at(now, reduce)) };
    } else if signals & CORE == CORE && !GRACE_SET.swap(true, Ordering::SeqCst) {
        unsafe { cadrega_splash_exit_at(grace_at(now, reduce)) };
    }
}

/// Whether a frame should look at the view the window opens on (shell.rs `render`): only while
/// the splash waits for it with the core ready, until it is asked once.
pub fn wants_view() -> bool {
    PHASE.load(Ordering::Relaxed) == WAITING
        && SIGNALS.load(Ordering::Relaxed) & CORE == CORE
        && !VIEW_ASKED.load(Ordering::Relaxed)
}

/// The view is laid out this frame: drawn once the next one begins.
pub fn view_ready(window: &mut gpui::Window) {
    if VIEW_ASKED.swap(true, Ordering::SeqCst) {
        return;
    }
    window.on_next_frame(|_, _| signal(Signal::View));
    window.request_animation_frame();
}

/// The colour last told as the ground, to tell only a change (frames ask every time).
static GROUND: Mutex<Option<[f32; 3]>> = Mutex::new(None);

/// The app's own ground for the splash to stand on (its theme's main ground, never pure black):
/// before the first frame from the theme the window is made with (main.rs: the look this Mac
/// saved, shell.rs `SavedLook`, so a person's #050505 is the first frame's, never Cadrega's
/// #141414), then from every frame of the app while the splash is up (shell.rs `render`), so a
/// style read meanwhile is followed.
pub fn ground(color: gpui::Hsla) {
    let phase = PHASE.load(Ordering::Relaxed);
    if phase == IDLE || phase == GONE {
        return;
    }
    let rgb = ground_rgb(color);
    let mut told = GROUND.lock().unwrap_or_else(|e| e.into_inner());
    if *told != Some(rgb) {
        *told = Some(rgb);
        unsafe { cadrega_splash_ground(rgb[0], rgb[1], rgb[2]) };
    }
}

/// A ground as the splash is told it: the values GPUI writes for that colour (0 to 1, the same
/// encoding, no conversion), which splash.m puts on screen unmatched as GPUI's layer does.
fn ground_rgb(color: gpui::Hsla) -> [f32; 3] {
    let rgba = gpui::Rgba::from(color);
    [rgba.r, rgba.g, rgba.b]
}

/// Something the person has to read is in front (`why` says what): the splash goes at once.
pub fn abort(why: &str) {
    let phase = PHASE.load(Ordering::SeqCst);
    if phase == ATTACHED || phase == WAITING || phase == EXITING {
        eprintln!("avvio: splash taken away: {why}");
        unsafe { cadrega_splash_abort() };
    }
}

fn ns_view(window: &gpui::Window) -> Option<*mut c_void> {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    match HasWindowHandle::window_handle(window).map(|h| h.as_raw()) {
        Ok(RawWindowHandle::AppKit(h)) => Some(h.ns_view.as_ptr()),
        _ => None,
    }
}

/// What splash.m tells, always on the main thread.
#[unsafe(no_mangle)]
pub extern "C" fn cadrega_splash_event(kind: i32, at: f64, detail: f64) {
    match kind {
        7 => note("shown", at),
        1 => {
            note("frame 0 presented", at);
            if detail >= 0. {
                eprintln!("avvio: splash pipeline ready {detail:.0} ms after prepare");
            }
        }
        5 if at < 0. => eprintln!("avvio: splash: its picture could not be made (see the system log); the window stands on its ground and fades out"),
        5 if detail > 0. => note("frame 0 the ground alone (no picture)", at),
        5 => note("frame 0 the ground alone (the pipeline still compiling)", at),
        8 => eprintln!("avvio: splash display at {detail:.0} Hz"),
        9 => note("ended by its backstop (no frame ended it)", at),
        6 => {
            let missing: Vec<&str> = [Signal::Helper, Signal::Bootstrap, Signal::Style, Signal::View]
                .into_iter()
                .filter(|s| SIGNALS.load(Ordering::SeqCst) & *s as u8 == 0)
                .map(Signal::name)
                .collect();
            note("safety timeout", at);
            eprintln!("avvio: splash opens without: {}", missing.join(", "));
        }
        2 => {
            PHASE.store(EXITING, Ordering::SeqCst);
            note("iris opening", at);
        }
        3 | 4 => {
            PHASE.store(GONE, Ordering::SeqCst);
            note(if kind == 3 { "gone" } else { "taken away" }, at);
            if at > 0. {
                eprintln!("avvio: splash drew {detail:.0} frames in {at:.3} s ({:.0} a second)", detail / at);
            }
            summary(if kind == 3 { "done" } else { "aborted" });
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    unsafe extern "C" {
        fn cadrega_splash_compile_check(source: *const u8, length: usize, error: *mut u8, capacity: usize) -> i32;
        fn cadrega_splash_render_check(source: *const u8, length: usize, width: i32, height: i32, dpr: f32, t: f32, ex: f32, still: f32, r: f32, g: f32, b: f32, out: *mut u8) -> i32;
        fn cadrega_splash_write_png(path: *const std::ffi::c_char, width: i32, height: i32, rgba: *const u8) -> i32;
    }

    /// `CADREGA_SPLASH_FRAMES=<folder> cargo test splash::tests::frames_to_look_at -- --ignored`:
    /// the picture at the moments a person would look at, as PNGs (a window of 1450 × 950 points
    /// at 2×, on a ground of #050505), to set beside the prototype's.
    #[test]
    #[ignore]
    fn frames_to_look_at() {
        let folder = std::env::var("CADREGA_SPLASH_FRAMES").expect("CADREGA_SPLASH_FRAMES=<folder>");
        std::fs::create_dir_all(&folder).unwrap();
        let (w, h) = (1450 * 2, 950 * 2);
        let moments = [
            (0., 0.), (0.12, 0.), (0.25, 0.), (0.35, 0.), (0.45, 0.), (0.55, 0.), (0.7, 0.), (0.85, 0.), (1.0, 0.), (1.2, 0.),
            // «Staffetta»: each block at its pulse's height, in turn.
            (1.66, 0.), (1.86, 0.), (2.06, 0.), (2.26, 0.), (2.6, 0.),
            // «Carica», then the iris.
            (1.0, 0.04), (1.0, 0.08), (1.0, 0.12), (1.0, 0.16), (1.1, 0.3), (1.2, 0.5), (1.3, 0.7), (1.4, 0.9),
        ];
        for (t, ex) in moments {
            let f = frame_on(w, h, t, ex, 0., DARKEST);
            let path = std::ffi::CString::new(format!("{folder}/t{:04}-x{:03}.png", (t * 1000.) as i32, (ex * 100.) as i32)).unwrap();
            assert_eq!(unsafe { cadrega_splash_write_png(path.as_ptr(), w, h, f.as_ptr()) }, 1);
        }
    }

    #[test]
    fn only_an_interactive_cold_start_of_this_macs_window() {
        let person = Launch::default();
        assert!(wanted(person, None));
        for launch in [
            Launch { check: true, ..person },
            Launch { fixture: true, ..person },
            Launch { gallery: true, ..person },
            Launch { shielded: true, ..person },
            Launch { background: true, ..person },
            Launch { remote: true, ..person },
        ] {
            assert!(!wanted(launch, None), "{launch:?}");
            // A check that pictures it asks for it.
            assert!(wanted(launch, Some("1")), "{launch:?}");
        }
        assert!(!wanted(person, Some("0")));
        // Any other word is no word.
        assert!(wanted(person, Some("yes")));
        assert!(!wanted(Launch { check: true, ..person }, Some("")));
    }

    #[test]
    fn a_held_moment_is_read_or_ignored() {
        assert_eq!(hold(None), Hold::None);
        assert_eq!(hold(Some("0")), Hold::Time(0.));
        assert_eq!(hold(Some("0.35")), Hold::Time(0.35));
        assert_eq!(hold(Some(" 1.8 ")), Hold::Time(1.8));
        assert_eq!(hold(Some("x0.5")), Hold::Exit(0.5));
        assert_eq!(hold(Some("x1")), Hold::Exit(1.));
        for nothing in ["", "x", "x1.5", "-1", "x-0.1", "NaN", "inf", "mezzo"] {
            assert_eq!(hold(Some(nothing)), Hold::None, "{nothing}");
        }
    }

    #[test]
    fn the_iris_waits_for_the_mark_and_not_longer() {
        // Ready in 300 ms: the mark is still being built, the iris opens as it stands.
        assert_eq!(exit_at(0.3, false), EXIT_MIN);
        // Ready later: at once.
        assert_eq!(exit_at(1.7, false), 1.7);
        // Reduce Motion builds nothing: at once.
        assert_eq!(exit_at(0.3, true), 0.3);
        // The core ready, the view not: after the grace, never before the mark stands.
        assert_eq!(grace_at(0.2, false), 1.7);
        assert_eq!(grace_at(0.2, true), 1.7);
        assert!(EXIT_MIN >= 0.85 && EXIT_MIN <= 1.0, "the person asked for 0.85–1.0 s");
        assert!(TIMEOUT > VIEW_GRACE + EXIT_MIN);
    }

    #[test]
    fn the_picture_compiles_on_this_macs_gpu_without_a_word() {
        let mut error = vec![0u8; 4096];
        let ok = unsafe { cadrega_splash_compile_check(SOURCE.as_ptr(), SOURCE.len(), error.as_mut_ptr(), error.len()) } == 1;
        let text = String::from_utf8_lossy(&error[..error.iter().position(|b| *b == 0).unwrap_or(0)]).to_string();
        assert!(ok, "splash.metal: {text}");
        // Fast math, as it ships (splash.m `compileOptions`): no error, and no warning either.
        assert!(text.is_empty(), "splash.metal compiles with warnings: {text}");
    }

    /// Cadrega's own dark ground, #141414 (kit/theme.rs `--main`).
    const GROUND: f32 = 20. / 255.;
    /// A person's darkest ground (Settings › Aspetto, «Superficie» #050505).
    const DARKEST: [f32; 3] = [5. / 255.; 3];
    /// A coloured ground (Nord's, #2e3440): no channel of it lifted or mixed.
    const NORD: [f32; 3] = [46. / 255., 52. / 255., 64. / 255.];

    /// A frame of the picture off screen on `ground`: RGBA, premultiplied, `w` × `h` pixels at 2×.
    fn frame_on(w: i32, h: i32, t: f32, ex: f32, still: f32, ground: [f32; 3]) -> Vec<u8> {
        let mut out = vec![0u8; (w * h * 4) as usize];
        let [r, g, b] = ground;
        let ok = unsafe { cadrega_splash_render_check(SOURCE.as_ptr(), SOURCE.len(), w, h, 2., t, ex, still, r, g, b, out.as_mut_ptr()) } == 1;
        assert!(ok, "the frame at {t} s (exit {ex}) was not drawn");
        out
    }

    /// A frame on Cadrega's own dark ground.
    fn frame(w: i32, h: i32, t: f32, ex: f32, still: f32) -> Vec<u8> {
        frame_on(w, h, t, ex, still, [GROUND; 3])
    }

    fn pixel(f: &[u8], w: i32, x: i32, y: i32) -> [u8; 4] {
        let i = ((y * w + x) * 4) as usize;
        [f[i], f[i + 1], f[i + 2], f[i + 3]]
    }

    /// A ground's colour as the frame holds it (8 bits a channel).
    fn bytes(ground: [f32; 3]) -> [u8; 3] {
        ground.map(|c| (c * 255.).round() as u8)
    }

    /// Within the logo's box at the window's centre (82 × 64 points at 1.8 per unit, in pixels at 2×).
    fn logo_box(w: i32, h: i32) -> (i32, i32, i32, i32) {
        let half_w = (41. * 1.8 * 2.) as i32;
        let half_h = (32. * 1.8 * 2.) as i32;
        (w / 2 - half_w, h / 2 - half_h, w / 2 + half_w, h / 2 + half_h)
    }

    /// How many pixels of `area` (every other one) are lit above `level` (green, 0–255).
    fn lit(f: &[u8], w: i32, (x0, y0, x1, y1): (i32, i32, i32, i32), level: u8) -> usize {
        let mut n = 0;
        for y in (y0..y1).step_by(2) {
            for x in (x0..x1).step_by(2) {
                if pixel(f, w, x, y)[1] > level {
                    n += 1;
                }
            }
        }
        n
    }

    /// The mark's four blocks as splash.metal has them (`bdat`): centre and half size, in units.
    const BLOCKS: [[f32; 4]; 4] = [[-31., 0., 10., 32.], [-10.5, 16., 10.5, 16.], [10., -16., 10., 16.], [30.5, 16., 10.5, 16.]];

    /// The scale of a unit in points, as splash.metal makes it for a window of `w` × `h` pixels at
    /// 2× and an exit at `ex` (`S`).
    fn scale(w: i32, h: i32, ex: f32) -> f32 {
        let unit = ((w.min(h) as f32 / 2.) / 400.).clamp(1., 1.8);
        let e = 1. - (1. - ex.clamp(0., 1.)).powi(3);
        unit * (1. + 0.04 * e)
    }

    /// How far pixel `x`, `y` (its centre) is from the mark's silhouette, in device pixels: 0
    /// inside it.
    fn outside_by(w: i32, h: i32, ex: f32, x: i32, y: i32) -> f32 {
        let s = scale(w, h, ex);
        let qx = ((x as f32 + 0.5) / 2. - w as f32 / 4.) / s;
        let qy = ((y as f32 + 0.5) / 2. - h as f32 / 4.) / s;
        let d = BLOCKS
            .iter()
            .map(|[cx, cy, hx, hy]| {
                let (dx, dy) = ((qx - cx).abs() - hx, (qy - cy).abs() - hy);
                (dx.max(0.).hypot(dy.max(0.))) + dx.max(dy).min(0.)
            })
            .fold(f32::MAX, f32::min);
        d.max(0.) * s * 2.
    }

    /// The pixel at a point of the logo (in units from its centre).
    fn at(f: &[u8], w: i32, h: i32, ex: f32, q: (f32, f32)) -> [u8; 4] {
        let s = scale(w, h, ex);
        let x = (w as f32 / 2. + q.0 * s * 2.) as i32;
        let y = (h as f32 / 2. + q.1 * s * 2.) as i32;
        pixel(f, w, x, y)
    }

    /// Every pixel more than a device pixel off the mark's silhouette is the ground, opaque, to
    /// the last value: no glow, no beam, no spectrum, no dither, nothing lifted.
    fn only_inside(f: &[u8], w: i32, h: i32, ex: f32, ground: [f32; 3], what: &str) {
        let want = bytes(ground);
        let mut outside = 0;
        for y in 0..h {
            for x in 0..w {
                if outside_by(w, h, ex, x, y) <= 1. {
                    continue;
                }
                outside += 1;
                let [r, g, b, a] = pixel(f, w, x, y);
                assert_eq!(a, 255, "{what}: opaque at {x},{y}");
                for (got, want) in [r, g, b].into_iter().zip(want) {
                    assert!(got.abs_diff(want) <= 1, "{what}: light outside the mark at {x},{y}: {r} {g} {b} on {want:?}");
                }
            }
        }
        assert!(outside > (w * h) as usize / 2, "{what}: most of the window is outside the mark");
    }

    #[test]
    fn frame_zero_is_the_apps_ground_edge_to_edge() {
        let (w, h) = (1450 * 2 / 4, 950 * 2 / 4);
        for ground in [[GROUND; 3], DARKEST, NORD, [249. / 255.; 3]] {
            let want = bytes(ground);
            let f = frame_on(w, h, 0., 0., 0., ground);
            for y in 0..h {
                for x in 0..w {
                    let [r, g, b, a] = pixel(&f, w, x, y);
                    assert_eq!(a, 255, "opaque at {x},{y}");
                    // Exactly the ground: nothing of the picture, no dither, no easing from black.
                    assert_eq!([r, g, b], want, "the ground {want:?} at {x},{y}");
                }
            }
        }
    }

    #[test]
    fn a_dark_ground_stays_that_dark_beside_the_mark() {
        // #050505 is #050505 at every moment before the iris, not #141414 nor anything lifted.
        let (w, h) = (900, 700);
        for t in [0.35, 1.0, 1.75] {
            let f = frame_on(w, h, t, 0., 0., DARKEST);
            for (x, y) in [(0, 0), (w - 1, h - 1), (w / 2, 20), (20, h / 2), (w / 2, h - 30), (w - 40, h / 2)] {
                assert_eq!(pixel(&f, w, x, y), [5, 5, 5, 255], "at {t} s, {x},{y}");
            }
        }
    }

    #[test]
    fn light_lives_only_inside_the_mark_until_the_iris() {
        // A window of 450 × 350 points at 2× (a unit a point): the tracing, the fill, the settle,
        // «Staffetta» with each block's pulse, and «Carica» before the iris starts (exit < 0.15).
        let (w, h) = (900, 700);
        for (t, ex) in [(0.12, 0.), (0.35, 0.), (0.5, 0.), (0.7, 0.), (1.0, 0.), (1.2, 0.), (1.66, 0.), (1.75, 0.), (2.06, 0.), (2.26, 0.), (3.1, 0.), (1.2, 0.04), (1.2, 0.08), (1.2, 0.14)] {
            let f = frame_on(w, h, t, ex, 0., DARKEST);
            only_inside(&f, w, h, ex, DARKEST, &format!("{t} s, exit {ex}"));
        }
        // On a coloured ground, and under Reduce Motion, the same.
        only_inside(&frame_on(w, h, 1.66, 0., 0., NORD), w, h, 0., NORD, "Nord's ground");
        only_inside(&frame_on(w, h, 3., 0., 1., DARKEST), w, h, 0., DARKEST, "Reduce Motion");
    }

    #[test]
    fn the_mark_is_traced_then_filled_then_stands() {
        let (w, h) = (1450 * 2, 950 * 2);
        let area = logo_box(w, h);
        // Traced: hairlines only (about half white), nothing filled yet.
        let traced = frame(w, h, 0.3, 0., 0.);
        let lines = lit(&traced, w, area, 60);
        let full = ((area.2 - area.0) / 2 * (area.3 - area.1) / 2) as usize;
        assert!(lines > 0 && lines < full / 10, "tracing: {lines} lit of {full}");
        // Half filled from the bottom: a block's bottom is lit, its top still dark.
        let filling = frame(w, h, 0.45, 0., 0.);
        let (cx, cy) = (w / 2, h / 2);
        // The first block (the tall one), 10 units in from its left edge.
        let x = cx + ((-31. * 1.8) * 2.) as i32;
        assert!(pixel(&filling, w, x, cy + (28. * 1.8 * 2.) as i32)[1] > 150, "its bottom filled");
        assert!(pixel(&filling, w, x, cy - (26. * 1.8 * 2.) as i32)[1] < 60, "its top not yet (the ground)");
        // Standing: the four blocks' area lit (3,264 of the box's 5,248 square units: 62 %).
        let standing = frame(w, h, 1.2, 0., 0.);
        let blocks = lit(&standing, w, area, 120);
        assert!(blocks > full * 55 / 100 && blocks < full * 70 / 100, "standing: {blocks} of {full}");
    }

    #[test]
    fn the_four_blocks_hand_the_light_on_in_turn() {
        // «Staffetta»: block i's pulse at its height at 1.66 + 0.2·i s, then resting; the blocks'
        // centres read every 40 ms from 1.5 s to 2.5 s.
        let (w, h) = (900, 700);
        let times: Vec<f32> = (0..=25).map(|k| 1.5 + 0.04 * k as f32).collect();
        let frames: Vec<Vec<u8>> = times.iter().map(|t| frame_on(w, h, *t, 0., 0., DARKEST)).collect();
        let mut peaks = Vec::new();
        for (i, [bx, by, ..]) in BLOCKS.iter().enumerate() {
            let greens: Vec<u8> = frames.iter().map(|f| at(f, w, h, 0., (*bx, *by))[1]).collect();
            let (top, peak) = greens.iter().enumerate().max_by_key(|(_, g)| **g).map(|(k, g)| (times[k], *g)).unwrap();
            let low = *greens.iter().min().unwrap();
            assert!(peak - low >= 40, "block {i}: a pulse that shows ({low} to {peak}): {greens:?}");
            assert!((top - (1.66 + 0.2 * i as f32)).abs() < 0.05, "block {i} at its height at {top} s: {greens:?}");
            peaks.push(top);
        }
        assert!(peaks.windows(2).all(|p| p[0] < p[1]), "one after the other: {peaks:?}");
        // While one block is lit the others are not: at block 0's height, block 3 is the calm silver.
        let first = &frames[4];
        let lit0 = at(first, w, h, 0., (-31., 0.))[1];
        let calm3 = at(first, w, h, 0., (30.5, 16.))[1];
        assert!(lit0 > calm3 + 30, "block 0 {lit0}, block 3 {calm3}");
    }

    #[test]
    fn the_flash_gathers_inwards_inside_the_mark_then_the_iris_opens() {
        let (w, h) = (900, 700);
        let far = (-38., 28.); // block 0's bottom left, 47 units from the centre
        let near = (-5., 10.); // block 1, 11 units from it
        let before = frame_on(w, h, 1.2, 0., 0., DARKEST);
        // «Carica» half way: the far ends white, the centre not yet.
        let charging = frame_on(w, h, 1.2, 0.08, 0., DARKEST);
        let (far0, far1) = (at(&before, w, h, 0., far)[1], at(&charging, w, h, 0.08, far)[1]);
        let (near0, near1) = (at(&before, w, h, 0., near)[1], at(&charging, w, h, 0.08, near)[1]);
        assert!(far1 >= 250 && far1 > far0 + 10, "the far end goes white: {far0} → {far1}");
        assert!(near1.abs_diff(near0) <= 3 && near1 < 245, "the centre not yet: {near0} → {near1}");
        // Gathered: all of the mark white, and nothing outside it.
        let gathered = frame_on(w, h, 1.2, 0.16, 0., DARKEST);
        for q in [far, near, (10., -16.), (30.5, 16.)] {
            assert!(at(&gathered, w, h, 0.16, q)[1] >= 250, "white at {q:?}");
        }
        only_inside(&charging, w, h, 0.08, DARKEST, "charging");
        // The iris in the window's smallest size (800 × 600 points at 2×), half way: open at the
        // centre, where the blocks met; the corners still covered.
        let (w, h) = (1600, 1200);
        let half = frame_on(w, h, 1.5, 0.5, 0., DARKEST);
        assert_eq!(pixel(&half, w, w / 2, h / 2)[3], 0, "open at the centre");
        assert_eq!(pixel(&half, w, 0, 0)[3], 255, "the corner still covered");
        // Open: nothing of it left, to the corners.
        let open = frame_on(w, h, 1.8, 1., 0., DARKEST);
        assert!(open.chunks(4).all(|p| p[3] == 0), "open everywhere");
    }

    #[test]
    fn the_iris_opens_from_the_centre_onto_the_app() {
        // The window's smallest size (800 × 600 points at 2×): the iris reaches its corners too.
        let (w, h) = (1600, 1200);
        let half = frame(w, h, 1.4, 0.4, 0.);
        // Open (clear) beside the mark, 150 points right of the centre; the corners still covered.
        assert!(pixel(&half, w, w / 2 + 300, h / 2)[3] < 8, "open beside the centre");
        assert_eq!(pixel(&half, w, 2, 2)[3], 255, "corner covered");
        let open = frame(w, h, 1.6, 1., 0.);
        for (x, y) in [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1), (w / 2, h / 2), (w / 2 + 300, h / 2)] {
            assert_eq!(pixel(&open, w, x, y)[3], 0, "open at {x},{y}");
        }
    }

    #[test]
    fn reduce_motion_draws_the_mark_standing_bright_and_no_relay() {
        let (w, h) = (1450, 950);
        let a = frame(w, h, 3., 0., 1.);
        let b = frame(w, h, 3., 0., 1.);
        assert_eq!(a, b, "one frame, the same each time");
        assert!(lit(&a, w, logo_box(w, h), 120) > 0);
        // Its one frame (splash.m `STILL_TIME`) at another moment is the same: no pulse runs, at
        // block 0's height (3.56 s) as anywhere.
        let (w, h) = (900, 700);
        let still = frame_on(w, h, 3., 0., 1., DARKEST);
        let later = frame_on(w, h, 3.56, 0., 1., DARKEST);
        assert!(still.iter().zip(&later).all(|(a, b)| a.abs_diff(*b) <= 1), "no relay under Reduce Motion");
        // Bright, as the mark stands once built (0.925 of white at the middle of its height), not
        // the calm silver the animation rests at.
        let bright = at(&still, w, h, 0., (-31., 0.))[1];
        let moving = at(&frame_on(w, h, 3.56, 0., 0., DARKEST), w, h, 0., (-31., 0.))[1];
        assert!(bright >= 200, "standing bright: {bright}");
        assert!(moving > bright, "the relay lights block 0 at 3.56 s when it moves: {moving} against {bright}");
    }

    #[test]
    fn the_saved_ground_reaches_the_first_frame_as_it_is() {
        // The whole way: Settings › Aspetto saved with a «Superficie» of #050505 and Fumé in use,
        // read before the window opens (shell.rs `SavedLook`), the theme's `main` (the splash's
        // `ground`), told as GPUI writes it, drawn by Metal: #050505 on the first frame.
        let data = tempfile::tempdir().unwrap();
        std::fs::write(
            data.path().join("appearance.json"),
            r##"{"theme":"dark","themes":{"dark":{"preset":"custom","accent":"#339cff","surface":"#050505","ink":"#dedede","contrast":50},"light":{"preset":"cadrega","accent":"#339cff","surface":"#f9f9f9","ink":"#212121","contrast":50}}}"##,
        )
        .unwrap();
        std::fs::create_dir_all(data.path().join("styles")).unwrap();
        std::fs::write(data.path().join("styles/active.json"), r#"{"id":"fume","botLight":false}"#).unwrap();
        let saved = crate::shell::SavedLook::read(data.path());
        let ground = ground_rgb(saved.theme(gpui::WindowAppearance::Dark).main);
        assert_eq!(bytes(ground), [5, 5, 5], "{ground:?}");
        let f = frame_on(450, 350, 0., 0., 0., ground);
        assert!(f.chunks(4).all(|p| p == [5, 5, 5, 255]), "the first frame is #050505 edge to edge");
        // With nothing saved (a new person): Cadrega Dark Pro, the app's first frame under it.
        let none = crate::shell::SavedLook::read(&data.path().join("nothing"));
        assert_eq!(bytes(ground_rgb(none.theme(gpui::WindowAppearance::Dark).main)), [10, 10, 10]);
    }
}
