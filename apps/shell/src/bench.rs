//! `--bench <scenario>` (docs/shell.md, "Measurements"): the shell makes the moves itself and
//! records what they cost, for scripts/shell/bench.mjs, which reads the pages' own frames
//! beside it. A child of shell.rs, so it drives the window's state without making it public.
//!
//!   cadrega-shell --bench all|scroll|keys|swipe|burst|pano|pano-move|divider|resize|cold
//!                 [--bench-wait] [--bench-out bench-shell.json]
//!
//! - **GPUI's frames:** the gap between one render and the next while something moves (a
//!   switch, the Panoramica, the divider, the window's size). GPUI draws and presents on the
//!   main thread, so a long gap is a frame the display missed.
//! - **Where surfaces were placed**, each frame of the divider and the resize: the pages'
//!   own frames then tell which showed a size they no longer had.
//! - **Input:** when each scroll and key went in, as AppKit events to this window (made as
//!   scripts/stress-switch makes them for the app's), so the page's first frame showing it
//!   can be found.
//! - **Switches:** when each was asked for, when the chat's surface had drawn, when the
//!   crossing began; for the cold ones, the chat's surface was closed just before.
//!
//! Times are milliseconds since the epoch, as `performance.timeOrigin` plus a frame's time is
//! in a page. The window shows over the others without taking the focus, letting the pointer
//! through, at opacity 0 (CADREGA_BENCH_VISIBLE=1 shows it): covered, macOS stops its frames.
//! With `--bench-wait` it says `bench ready` once every chat has been in front, waits for a
//! line on stdin, and after `bench done <report>` waits for another before quitting.
use super::{Resize, Shell, chat_surface, tab_surface};
use cocoa::base::{NO, YES, id, nil};
use cocoa::foundation::{NSPoint, NSRect};
use futures::StreamExt;
use futures::channel::mpsc::{UnboundedReceiver, unbounded};
use gpui::{AsyncWindowContext, WeakEntity, Window};
use objc::{class, msg_send, sel, sel_impl};
use serde_json::{Value, json};
use std::ffi::c_void;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const SCENARIOS: [&str; 10] = ["scroll", "keys", "swipe", "burst", "pano", "pano-move", "divider", "resize", "cold", "walk"];
/// The divider and the window move back and forth this long.
const DRAG: f32 = 2.;

pub struct Bench {
    /// An instant and the epoch then: every time recorded is on the pages' clock.
    base: (Instant, f64),
    phases: Vec<Phase>,
    phase: Option<usize>,
    /// The last frame: when, and whether something moved in it.
    last: Option<(Instant, bool)>,
    /// Per frame while something moved: its phase, when, the gap since the one before (ms).
    gaps: Vec<(usize, f64, f32)>,
    periods: Vec<f32>,
    /// Per frame of the divider and the resize: the surface and its size as placed.
    places: Vec<(usize, f64, String, f32, f32)>,
    watch: bool,
    /// The surfaces each phase showed, at any opacity above none.
    seen: std::collections::BTreeSet<(usize, String)>,
    /// The divider dragged by the bench: since when, the width it started from.
    divider: Option<(Instant, f32)>,
    resizing: bool,
    inputs: Vec<Value>,
    switches: Vec<Switched>,
}

struct Phase {
    name: String,
    start: f64,
    end: f64,
    load: String,
}

struct Switched {
    chat: String,
    cold: bool,
    asked: f64,
    ready: Option<f64>,
    crossing: Option<f64>,
}

impl Bench {
    pub fn new() -> Self {
        let epoch = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs_f64() * 1000.;
        Self {
            base: (Instant::now(), epoch),
            phases: Vec::new(),
            phase: None,
            last: None,
            gaps: Vec::new(),
            periods: Vec::new(),
            places: Vec::new(),
            watch: false,
            seen: Default::default(),
            divider: None,
            resizing: false,
            inputs: Vec::new(),
            switches: Vec::new(),
        }
    }

    fn epoch(&self, at: Instant) -> f64 {
        epoch(self.base, at)
    }

    fn now(&self) -> f64 {
        self.epoch(Instant::now())
    }
}

fn epoch((instant, epoch): (Instant, f64), at: Instant) -> f64 {
    let ms = if at >= instant { at.duration_since(instant).as_secs_f64() } else { -instant.duration_since(at).as_secs_f64() };
    epoch + ms * 1000.
}

/// Each frame, before anything is laid out: the divider where the bench drags it, and the
/// frame recorded.
pub fn frame(shell: &mut Shell, window: &mut Window, now: Instant) {
    // No bench (every run but the bench's): nothing made, every frame.
    if shell.bench.is_none() {
        return;
    }
    let switching = shell.pending.is_some() || shell.switch.is_some();
    let pano = shell.pano.as_ref().is_some_and(|p| !p.spring.resting(0.001) || p.cross.is_some());
    let mut watched = vec![chat_surface(&shell.current.text())];
    watched.extend(shell.front_tab().map(|t| tab_surface(&t)));
    let (current, crossing) = (shell.current.text(), shell.switch.is_some());
    let Some(bench) = shell.bench.as_mut() else { return };
    let at = bench.epoch(now);
    if let Some((since, base)) = bench.divider {
        let t = now.duration_since(since).as_secs_f32();
        if t < DRAG {
            shell.panel_width = Some(base + 220. * (t * std::f32::consts::TAU).sin());
        } else {
            shell.panel_width = None;
            shell.resizing = None;
            bench.divider = None;
        }
    }
    let moving = switching || pano || bench.divider.is_some() || bench.resizing;
    let before = bench.last.map(|(t, _)| bench.epoch(t));
    if let Some(phase) = bench.phase {
        if let (Some((last, true)), true) = (bench.last, moving) {
            bench.gaps.push((phase, at, now.duration_since(last).as_secs_f32() * 1000.));
            bench.periods.push(crate::refresh::PERIOD_US.load(std::sync::atomic::Ordering::Relaxed) as f32 / 1000.);
        }
        for id in shell.surfaces.ids() {
            if shell.surfaces.placed(id).is_some_and(|p| p.opacity > 0.01) && !bench.seen.contains(&(phase, id.clone())) {
                bench.seen.insert((phase, id.clone()));
            }
        }
        // What the frame before placed is what has been on screen since.
        if let (true, Some(before)) = (bench.watch, before) {
            for id in watched {
                if let Some(place) = shell.surfaces.placed(&id) {
                    bench.places.push((phase, before, id, place.size.0, place.size.1));
                }
            }
        }
    }
    if let Some(switched) = bench.switches.last_mut() {
        if switched.ready.is_none() && shell.surfaces.is_ready(&chat_surface(&switched.chat)) {
            switched.ready = Some(at);
        }
        if switched.crossing.is_none() && crossing && current == switched.chat {
            switched.crossing = before;
        }
    }
    bench.last = Some((now, moving));
    if moving && bench.phase.is_some() {
        window.request_animation_frame();
    }
}

type Cx = AsyncWindowContext;

async fn sleep(cx: &mut Cx, ms: u64) {
    cx.background_executor().timer(Duration::from_millis(ms)).await;
}

fn load() -> String {
    std::process::Command::new("sysctl")
        .args(["-n", "vm.loadavg"])
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().trim_matches(|c| c == '{' || c == '}').trim().to_string())
        .unwrap_or_default()
}

fn begin(shell: &mut Shell, name: &str) {
    let Some(bench) = shell.bench.as_mut() else { return };
    bench.phases.push(Phase { name: name.into(), start: bench.now(), end: 0., load: load() });
    bench.phase = Some(bench.phases.len() - 1);
    bench.last = None;
    say(&format!("bench phase {name}"));
}

fn end(shell: &mut Shell) {
    let Some(bench) = shell.bench.as_mut() else { return };
    let now = bench.now();
    if let Some(phase) = bench.phase.take().and_then(|i| bench.phases.get_mut(i)) {
        phase.end = now;
    }
    bench.watch = false;
}

/// The window, quiet: over the others, never taking the focus or the pointer.
fn quiet(ns: id) {
    if ns == nil {
        return;
    }
    let visible = std::env::var("CADREGA_BENCH_VISIBLE").is_ok_and(|v| v == "1");
    unsafe {
        // NSFloatingWindowLevel
        if !crate::shield::enabled() {
            let _: () = msg_send![ns, setLevel: 3i64];
        }
        let _: () = msg_send![ns, setIgnoresMouseEvents: YES];
        if !visible {
            // CADREGA_BENCH_ALPHA: a window at 0 is taken as unseen, and its view's display
            // link (refresh.rs) is never run.
            let alpha = std::env::var("CADREGA_BENCH_ALPHA").ok().and_then(|a| a.parse::<f64>().ok()).unwrap_or(0.);
            let _: () = msg_send![ns, setAlphaValue: alpha];
        }
        let _: () = msg_send![ns, orderFrontRegardless];
    }
}

fn ns_window(window: &Window) -> id {
    let view = Shell::view(window);
    if view.is_null() { nil } else { unsafe { msg_send![view, window] } }
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGEventCreateScrollWheelEvent2(source: *const c_void, units: u32, count: u32, wheel1: i32, wheel2: i32, wheel3: i32) -> *mut c_void;
    fn CGEventSetTimestamp(event: *mut c_void, at: u64);
    fn CGEventSetFlags(event: *mut c_void, flags: u64);
    fn CGEventSetIntegerValueField(event: *mut c_void, field: u32, value: i64);
    fn CGEventSetDoubleValueField(event: *mut c_void, field: u32, value: f64);
}
#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRelease(cf: *const c_void);
}
unsafe extern "C" {
    fn dlsym(handle: *mut c_void, symbol: *const u8) -> *mut c_void;
    fn clock_gettime_nsec_np(clock: u32) -> u64;
}
const CLOCK_UPTIME_RAW: u32 = 8;

/// One scroll event with its phases, as apps/desktop/native/trackpad.mm's `inject` makes it:
/// `phase` and `momentum` as CGEvent has them, deltas as a wheel event's, `x` and `y` in the
/// window's points from its top left. It goes the whole way: AppKit, GPUI, the shell.
fn scroll(window: id, phase: i64, momentum: i64, dx: f64, dy: f64, x: f64, y: f64, command: bool) {
    unsafe {
        let event = CGEventCreateScrollWheelEvent2(std::ptr::null(), 0, 2, -dy as i32, -dx as i32, 0);
        if event.is_null() {
            return;
        }
        CGEventSetTimestamp(event, clock_gettime_nsec_np(CLOCK_UPTIME_RAW));
        if command {
            CGEventSetFlags(event, 0x0010_0000);
        }
        CGEventSetIntegerValueField(event, 88, 1);
        CGEventSetIntegerValueField(event, 99, phase);
        CGEventSetIntegerValueField(event, 123, momentum);
        for (field, value) in [(93, -dy), (94, -dx), (96, -dy), (97, -dx)] {
            CGEventSetDoubleValueField(event, field, value);
        }
        let number: i64 = msg_send![window, windowNumber];
        CGEventSetIntegerValueField(event, 51, number);
        let set_location = dlsym(-2isize as *mut c_void, b"CGEventSetWindowLocation\0".as_ptr());
        if !set_location.is_null() {
            let set_location: extern "C" fn(*mut c_void, NSPoint) = std::mem::transmute(set_location);
            set_location(event, NSPoint::new(x, y));
        }
        let wrapped: id = msg_send![class!(NSEvent), eventWithCGEvent: event];
        CFRelease(event);
        let app: id = msg_send![class!(NSApplication), sharedApplication];
        let _: () = msg_send![app, sendEvent: wrapped];
    }
}

/// A key typed into this window: down and up, as AppKit hands them to GPUI.
fn key(window: id, text: &str, code: u16) {
    unsafe {
        let characters: id = msg_send![class!(NSString), alloc];
        let characters: id = msg_send![characters, initWithBytes: text.as_ptr() length: text.len() encoding: 4u64];
        let number: i64 = msg_send![window, windowNumber];
        let at = clock_gettime_nsec_np(CLOCK_UPTIME_RAW) as f64 / 1e9;
        for kind in [10u64, 11u64] {
            let event: id = msg_send![class!(NSEvent), keyEventWithType: kind location: NSPoint::new(0., 0.) modifierFlags: 0u64 timestamp: at windowNumber: number context: nil characters: characters charactersIgnoringModifiers: characters isARepeat: NO keyCode: code];
            let _: () = msg_send![window, sendEvent: event];
        }
        let _: () = msg_send![characters, release];
    }
}

/// A trackpad's gesture over `ms`, travelling `far` points along one axis, as
/// scripts/stress-switch's `gesture`: the fingers speed up and slow down, then lift.
fn gesture(dy: f64, far: f64, ms: f64) -> Vec<(i64, f64)> {
    let frame = 1000. / 120.;
    let n = ((ms / frame).round() as usize).max(2);
    let curve = |i: usize| (std::f64::consts::PI * (i as f64 + 0.5) / n as f64).sin();
    let sum: f64 = (0..n).map(curve).sum();
    let mut events = vec![(128, 0.)];
    events.extend((0..n).map(|i| (if i == 0 { 1 } else { 2 }, dy.signum() * far * curve(i) / sum)));
    events.push((4, 0.));
    events
}

/// Plays a gesture over a point of the window; returns when its first delta went in. Events
/// go in outside any update: GPUI handles them as AppKit hands them over.
async fn fingers(cx: &mut Cx, clock: (Instant, f64), window: id, at: (f32, f32), dy: f64) -> f64 {
    let mut first = 0.;
    for (phase, delta) in gesture(dy, 300., 150.) {
        if first == 0. && delta != 0. {
            first = epoch(clock, Instant::now());
        }
        scroll(window, phase, 0, 0., delta, at.0 as f64, at.1 as f64, false);
        sleep(cx, 8).await;
    }
    first
}

/// `CADREGA_BENCH_UP=<px>`: before the divider or the window moves, the native timeline of the
/// chat in front read that far up from its end, so the block at its top, not the tail, is what
/// holds (the checks of a resize's anchor, with CADREGA_LIST_LOG).
fn read_up(this: &WeakEntity<Shell>, cx: &mut Cx) {
    let Some(up) = std::env::var("CADREGA_BENCH_UP").ok().and_then(|v| v.parse::<f32>().ok()) else { return };
    let _ = this.update(cx, |shell, cx| {
        let Some(entity) = shell.native.clone() else { return };
        let Some(chat) = shell.current.here_chat().map(str::to_string) else { return };
        entity.update(cx, |t, cx| {
            if let Some(view) = t.view_mut(&chat) {
                view.list.scroll_by(-up, crate::timeline::native::epoch_ms());
            }
            cx.notify();
        });
    });
}

/// The chats the moveset walks (Activity's active ones), whichever is in front.
fn order(this: &WeakEntity<Shell>, cx: &mut Cx) -> Vec<String> {
    this.update(cx, |shell, _| shell.active.iter().map(|k| k.text()).collect()).unwrap_or_default()
}

/// A line for bench.mjs; a reader that went away is no reason to stop.
fn say(line: &str) {
    use std::io::Write;
    let _ = writeln!(std::io::stdout(), "{line}");
}

fn go_to(this: &WeakEntity<Shell>, cx: &mut Cx, chat: &str, cold: bool) {
    let chat = chat.to_string();
    let _ = this.update(cx, |shell, cx| {
        if cold {
            shell.surfaces.close_keeping_still(&shell.helper, &chat_surface(&chat));
        }
        if let Some(bench) = shell.bench.as_mut() {
            let asked = bench.now();
            bench.switches.push(Switched { chat: chat.clone(), cold, asked, ready: None, crossing: None });
        }
        let Some(to) = crate::front::Front::here(&chat) else { return };
        let dir = match (shell.order.iter().position(|c| to.is(c)), shell.order.iter().position(|c| shell.current.is(c))) {
            (Some(a), Some(b)) if a < b => -1.,
            _ => 1.,
        };
        shell.go_to(to, dir, 0., cx);
    });
}

fn go(this: &WeakEntity<Shell>, cx: &mut Cx, dir: f32) {
    let _ = this.update(cx, |shell, cx| {
        let at = shell.order.iter().position(|c| shell.current.is(c)).map_or(0, |i| i as isize + dir as isize);
        let next = shell.order.get(at.max(0) as usize).map(|k| k.text());
        if let (Some(next), Some(bench)) = (next, shell.bench.as_mut()) {
            let asked = bench.now();
            bench.switches.push(Switched { chat: next, cold: false, asked, ready: None, crossing: None });
        }
        shell.go(dir, 0., cx);
    });
}

/// The chat in front, and the regions of the window where its chat and its tab are.
fn regions(this: &WeakEntity<Shell>, cx: &mut Cx) -> Option<(String, crate::layout::Regions, Option<String>)> {
    this.update(cx, |shell, _| {
        let current = shell.current.clone();
        (current.text(), shell.frame_for(&current).0.regions(), shell.front_tab())
    })
    .ok()
}

/// Runs a scenario (or `all`) once the chats are drawn, then writes the report.
pub async fn run(this: WeakEntity<Shell>, cx: &mut Cx, scenario: String, wait: bool, out: String) {
    let window = cx.update(|window, _| ns_window(window)).unwrap_or(nil);
    quiet(window);
    let Ok(Some(clock)) = this.update(cx, |shell, _| shell.bench.as_ref().map(|b| b.base)) else { return };
    let mut stdin = lines();
    // Ready: the core read, the chats known, the one in front drawn.
    for _ in 0..240 {
        let ready = this
            .update(cx, |shell, _| {
                let current = shell.current.clone();
                !shell.active.is_empty() && if shell.column_native(&current) { shell.column_ready(&current) } else { shell.surfaces.is_ready(&chat_surface(&current.text())) }
            })
            .unwrap_or(false);
        if ready {
            break;
        }
        sleep(cx, 250).await;
    }
    // Each chat in front once, resting long enough for its tabs to be read ahead, as the
    // app's run does; then the first.
    let chats = order(&this, cx);
    // `walk` alone goes into chats never shown: no warm-up before it.
    let warm = scenario != "walk";
    for chat in chats.iter().chain(chats.first()).filter(|_| warm) {
        go_to(&this, cx, chat, false);
        sleep(cx, 2600).await;
    }
    let _ = this.update(cx, |shell, _| {
        if let Some(bench) = shell.bench.as_mut() {
            bench.switches.clear();
        }
    });
    if wait {
        say("bench ready");
        stdin.next().await;
    }
    let scenarios: Vec<&str> = if scenario == "all" { SCENARIOS.to_vec() } else { scenario.split(',').collect() };
    for name in scenarios {
        let first = order(&this, cx).first().cloned().unwrap_or_default();
        go_to(&this, cx, &first, false);
        sleep(cx, 1500).await;
        let _ = this.update(cx, |shell, _| begin(shell, name));
        match name {
            // Two fingers up and down over the timeline, then over the page beside it.
            "scroll" => {
                for target in ["chat", "page"] {
                    for k in 0..10 {
                        let Some((chat, r, tab)) = regions(&this, cx) else { break };
                        let (rect, surface) = match target {
                            "chat" => (r.chat, chat_surface(&chat)),
                            _ => (r.body, tab.map(|t| tab_surface(&t)).unwrap_or_default()),
                        };
                        let Some(rect) = rect else { break };
                        let at = (rect.x + rect.w / 2., rect.y + rect.h / 2.);
                        // The timeline opens at its end, a page at its top: first away from it.
                        let away = if target == "chat" { -1. } else { 1. };
                        let dy = if k % 2 == 0 { away } else { -away };
                        let first = fingers(cx, clock, window, at, dy).await;
                        let _ = this.update(cx, |shell, _| {
                            if let Some(bench) = shell.bench.as_mut() {
                                bench.inputs.push(json!({ "kind": "scroll", "surface": surface, "at": first }));
                            }
                        });
                        sleep(cx, 450).await;
                    }
                }
            }
            // Keys typed into the composer of the chat in front.
            "keys" => {
                let chat = this
                    .update_in(cx, |shell, window, cx| {
                        let chat = chat_surface(&shell.current.text());
                        window.focus(&shell.surface_focus);
                        shell.press_keyboard(Some(&chat));
                        cx.notify();
                        chat
                    })
                    .unwrap_or_default();
                sleep(cx, 300).await;
                for _ in 0..12 {
                    let at = epoch(clock, Instant::now());
                    key(window, "a", 0);
                    let _ = this.update(cx, |shell, _| {
                        if let Some(bench) = shell.bench.as_mut() {
                            bench.inputs.push(json!({ "kind": "key", "surface": chat, "at": at }));
                        }
                    });
                    sleep(cx, 300).await;
                }
                let _ = this.update(cx, |shell, _| shell.press_keyboard(None));
            }
            // scripts/stress-switch's moves: one at a time along the row and back, twice;
            // then four rounds of five, 240 ms apart.
            "swipe" => {
                let n = chats.len().saturating_sub(1).max(1);
                for round in 0..4 {
                    for _ in 0..n {
                        go(&this, cx, if round % 2 == 0 { 1. } else { -1. });
                        sleep(cx, 600).await;
                    }
                }
            }
            // Swipes one way into chats never shown, 350 ms apart, then back: past what is read
            // ahead of the chat in front (the person, 2026-11-07: the fourth and fifth weigh).
            "walk" => {
                let order = this.update(cx, |shell, _| shell.order.clone()).unwrap_or_default();
                say(&format!("bench walk over {} chats", order.len()));
                let n = order.len().saturating_sub(1).max(1);
                for dir in [1., -1.] {
                    for _ in 0..n {
                        go(&this, cx, dir);
                        sleep(cx, 350).await;
                    }
                    sleep(cx, 800).await;
                }
            }
            "burst" => {
                for round in 0..4 {
                    for _ in 0..5 {
                        go(&this, cx, if round % 2 == 0 { 1. } else { -1. });
                        sleep(cx, 240).await;
                    }
                    sleep(cx, 600).await;
                }
            }
            // Opened and closed on every chat, at rest.
            "pano" => {
                for chat in &chats {
                    go_to(&this, cx, chat, false);
                    sleep(cx, 2000).await;
                    let _ = this.update(cx, |shell, cx| shell.pano_open(cx));
                    sleep(cx, 1100).await;
                    let _ = this.update(cx, |shell, cx| shell.pano_close(None, cx));
                    sleep(cx, 1100).await;
                }
            }
            // In it, six moves sideways and six up and down.
            "pano-move" => {
                let _ = this.update(cx, |shell, cx| shell.pano_open(cx));
                sleep(cx, 1200).await;
                for k in 0..12 {
                    let _ = this.update(cx, |shell, cx| shell.pano_go(if k % 6 < 3 { 1. } else { -1. }, k >= 6, cx));
                    sleep(cx, 600).await;
                }
                let _ = this.update(cx, |shell, cx| shell.pano_close(None, cx));
                sleep(cx, 1100).await;
            }
            // Dragged back and forth for two seconds, as at 120 Hz, beside a page and
            // beside a canvas.
            "divider" => {
                for chat in chats.iter().filter(|c| side(&this, cx, c)).take(2).cloned().collect::<Vec<_>>() {
                    go_to(&this, cx, &chat, false);
                    sleep(cx, 2000).await;
                    read_up(&this, cx);
                    let _ = this.update(cx, |shell, cx| {
                        let w0 = shell.frame_for(&shell.current.clone()).0.panel;
                        shell.resizing = Some(Resize::Panel { x0: 0., w0, swapped: false });
                        if let Some(bench) = shell.bench.as_mut() {
                            bench.watch = true;
                            bench.divider = Some((Instant::now(), w0));
                        }
                        cx.notify();
                    });
                    sleep(cx, (DRAG * 1000.) as u64 + 600).await;
                }
            }
            // The window's width, back and forth by 200 points for two seconds.
            "resize" => {
                if let Some(chat) = chats.iter().find(|c| side(&this, cx, c)).cloned() {
                    go_to(&this, cx, &chat, false);
                    sleep(cx, 2000).await;
                    read_up(&this, cx);
                }
                let frame: NSRect = unsafe { msg_send![window, frame] };
                let _ = this.update(cx, |shell, _| {
                    if let Some(bench) = shell.bench.as_mut() {
                        bench.watch = true;
                        bench.resizing = true;
                    }
                });
                let start = Instant::now();
                while start.elapsed().as_secs_f32() < DRAG {
                    let t = start.elapsed().as_secs_f32();
                    let mut to = frame;
                    to.size.width = frame.size.width + 200. * (t * std::f32::consts::TAU).sin() as f64;
                    unsafe {
                        let _: () = msg_send![window, setFrame: to display: YES];
                    }
                    sleep(cx, 8).await;
                }
                unsafe {
                    let _: () = msg_send![window, setFrame: frame display: YES];
                }
                let _ = this.update(cx, |shell, _| {
                    if let Some(bench) = shell.bench.as_mut() {
                        bench.resizing = false;
                    }
                });
                sleep(cx, 600).await;
            }
            // The chats whose column shows, each brought in with its surface closed just before,
            // from the first and back, twice.
            "cold" => {
                let shown: Vec<String> = chats.iter().skip(1).filter(|c| column_shows(&this, cx, c)).cloned().collect();
                for _ in 0..2 {
                    for chat in &shown {
                        go_to(&this, cx, chat, true);
                        sleep(cx, 2500).await;
                        go_to(&this, cx, &first, false);
                        sleep(cx, 1500).await;
                    }
                }
            }
            other => eprintln!("bench: no scenario {other}"),
        }
        let _ = this.update(cx, |shell, _| end(shell));
    }
    let report = this.update(cx, |shell, _| report(shell, &scenario)).unwrap_or(Value::Null);
    let _ = std::fs::write(&out, serde_json::to_string(&report).unwrap_or_default());
    say(&format!("bench done {out}"));
    if wait {
        stdin.next().await;
    }
    let _ = cx.update(|_, cx| cx.quit());
}

/// Whether a chat's panel sits beside it, open: where the divider is.
fn side(this: &WeakEntity<Shell>, cx: &mut Cx, chat: &str) -> bool {
    this.update(cx, |shell, _| {
        let panel = shell.panel_of_owner(chat);
        panel.open && !panel.full
    })
    .unwrap_or(false)
}

/// Whether a chat's own column is on screen: not under a tab over the whole workspace.
fn column_shows(this: &WeakEntity<Shell>, cx: &mut Cx, chat: &str) -> bool {
    this.update(cx, |shell, _| {
        let panel = shell.panel_of_owner(chat);
        panel.chat_place(chat) == crate::model::ChatPlace::Column
    })
    .unwrap_or(true)
}

/// Lines from stdin, for `--bench-wait`.
fn lines() -> UnboundedReceiver<String> {
    let (tx, rx) = unbounded();
    std::thread::spawn(move || {
        use std::io::BufRead;
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            if tx.unbounded_send(line).is_err() {
                return;
            }
        }
    });
    rx
}

fn stats(gaps: &mut [f32]) -> Value {
    gaps.sort_by(|a, b| a.total_cmp(b));
    let at = |p: f32| gaps.get(((gaps.len() as f32 * p) as usize).min(gaps.len().saturating_sub(1))).copied().unwrap_or(0.);
    let vsync = if at(0.5) < 11. { 8.33 } else { 16.67 };
    let missed: f32 = gaps.iter().map(|g| ((g / vsync).round() - 1.).max(0.)).sum();
    json!({ "frames": gaps.len(), "p50": at(0.5), "p95": at(0.95), "p99": at(0.99), "max": gaps.last().copied().unwrap_or(0.), "missed": missed })
}

fn report(shell: &Shell, scenario: &str) -> Value {
    let Some(bench) = shell.bench.as_ref() else { return Value::Null };
    let phases: Vec<Value> = bench
        .phases
        .iter()
        .enumerate()
        .map(|(i, p)| {
            let mut gaps: Vec<f32> = bench.gaps.iter().filter(|g| g.0 == i).map(|g| g.2).collect();
            json!({ "name": p.name, "start": p.start, "end": p.end, "load": p.load, "frames": stats(&mut gaps) })
        })
        .collect();
    let rss = std::process::Command::new("ps")
        .args(["-o", "rss=", "-p", &std::process::id().to_string()])
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .and_then(|s| s.trim().parse::<u64>().ok())
        .unwrap_or(0);
    json!({
        "app": "shell",
        "scenario": scenario,
        "pid": std::process::id(),
        "load": load(),
        "rssMb": rss / 1024,
        "window": [shell.frame.width, shell.frame.height],
        "chats": shell.order.iter().map(|k| k.text()).collect::<Vec<_>>(),
        "phases": phases,
        "gaps": bench.gaps.iter().map(|(p, at, gap)| json!([bench.phases[*p].name, at, gap])).collect::<Vec<_>>(),
        // The display link's frame period at each of those frames (refresh.rs), in ms.
        "periods": bench.periods,
        "ticks": crate::refresh::TICKS.load(std::sync::atomic::Ordering::Relaxed),
        "seen": bench.seen.iter().map(|(p, id)| json!([bench.phases[*p].name, id])).collect::<Vec<_>>(),
        "places": bench.places.iter().map(|(p, at, id, w, h)| json!([bench.phases[*p].name, at, id, w, h])).collect::<Vec<_>>(),
        "inputs": bench.inputs,
        "switches": bench.switches.iter().map(|s| json!({ "chat": s.chat, "cold": s.cold, "asked": s.asked, "ready": s.ready, "crossing": s.crossing })).collect::<Vec<_>>(),
    })
}
