//! Input for the checks, where the system's own events cannot be posted: AppKit events made
//! here and handed to the window under them (the shell's, or a popover over it), as
//! the person's would be, so a `--shot` can picture a hover, a menu or a drag.
//!
//!   --input "wait 6000; move 1200 25; wait 300; rdown 1200 25; rup 1200 25; key down"
//!
//! `move`, `down`, `up`, `rdown`, `rup`, `click x y` (pressed and let go in the shell's own window,
//! whatever window of the app lies over it there), `drag x0 y0 x1 y1` and `swing x y dx ms` (pressed at
//! (x, y) and moved back and forth by ±dx, a cycle a second, for `ms`, then let go: a divider
//! dragged to and fro) take the shell window's logical pixels (its points at its zoom);
//! `wheel x y dx dy` is two fingers' travel; `fling x y dy ms` two fingers moving `dy` over `ms`
//! and let go, the momentum AppKit gives after them (as a trackpad's flick: it carries on and
//! slows over about a second); `key` one of down, up, left, right, enter, escape, a, b, c, f, n, u, w, k, 0, =, `,`, with modifiers (`cmd-c`); `text …`
//! words committed through the window's text input (`\\n` a line break); `activate` makes the
//! window key (for focus-sensitive checks); `hide` and `show` the app;
//! `film <directory> <ms>` samples the window off-thread (at most 3 s), for transition checks;
//! `minimize` and `restore` the window (to the Dock and back); `size w h` the window resized to
//! w by h points, its top left where it was; `place dx dy` the window moved by dx, dy points at
//! once and `glide dx dy ms` moved so over ms, a step every 8 ms (as a window dragged by its
//! title bar goes, which no script can do: the window server drags it); `await <path>` waits
//! (two minutes at most) for a file there, for a check to say when the next steps come;
//! `leave x y` the pointer gone from the window under
//! (x, y), as its tracking area tells it; `say <label>` prints where the keyboard is and what is
//! selected, natively and in each page shown (`Shell::say`; the pages' with
//! CADREGA_SHELL_CHECK=1), never through the clipboard, and the chat in front (its text form:
//! `<pin>/chat/<id>` for a paired Computer's); `pano` opens the Panoramica and
//! `pano-close` closes it (⌘ twice is no key a script can press), at the script's own moment;
//! `picture <path>` writes the window's own picture there (the pages in it with
//! CADREGA_SHELL_PICTURE) and prints what it shows of each page placed, the page or its still;
//! `beliefs <label>` prints what the shell believes of each page against what the page last
//! said (placed where, size sent and drawn, ready, context: surfaces.rs `beliefs`); `press
//! <name>` presses a control of the sidebar or titlebar where it was drawn (`sb-usage|tb-usage`:
//! the first of them drawn); `hover <name>` moves the pointer onto such a control and leaves it
//! there; `geometry <path>` writes where each of them was drawn, as JSON; `walk next|previous`
//! the chat after or before, as ⌃⌘→ ⌃⌘← take it; `view projects|activity` the sidebar's view, as
//! two fingers sideways switch it;
//! `viewer` opens the image viewer as a page's `overlay.open` does; `type <ms> <text>` types
//! letters, digits and spaces as key-down events `ms` apart; `mark <text>` sets marked text and
//! `replace <start> <length> <text>` inserts over a range, on the window's text input as input
//! methods and macOS's corrections do; `edit <action>` gives the page an Edit menu command.
use cocoa::base::{id, nil};
use cocoa::foundation::{NSPoint, NSRect};
use gpui::AsyncWindowContext;
use objc::{class, msg_send, sel, sel_impl};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::ffi::c_void;
use std::time::Duration;

#[derive(Clone, Debug, PartialEq)]
pub enum Step {
    Wait(u64),
    /// Pause the UI consumer briefly while the shielded rig tests queue overflow.
    HoldUi(u64),
    /// An AppKit mouse event: its type, where.
    Mouse(u64, f32, f32),
    Drag(f32, f32, f32, f32),
    T3Divider(String, f32),
    BotWheel(String, f32),
    /// Pressed and let go at (x, y), in the shell's own window.
    Click(f32, f32),
    /// Pressed at (x, y), moved by ±dx a cycle a second for ms, let go.
    Swing(f32, f32, f32, f32),
    Wheel(f32, f32, f32, f32),
    /// Fingers moving `dy` over `ms` at (x, y), then their momentum.
    Fling(f32, f32, f32, f32),
    /// A pinch from (x, y) to the last point: AppKit's magnify began, `count` steps of
    /// `magnification` each (the pointer moving evenly), ended, through the application as the
    /// trackpad's (pinch.rs hears it in its monitor).
    Pinch(f32, f32, f32, u32, f32, f32),
    Key(String),
    /// Text, as AppKit's text input gives it to the window (an input method's commit).
    Text(String),
    /// Bring the check's window forward and give it the keyboard before an interaction.
    Activate,
    /// The window sampled off the main thread into a folder, for a while (shot.rs `film`).
    Film(String, u64),
    /// The app hidden (⌘H) or shown again: the window out of sight and back (sight.rs).
    Hide(bool),
    /// The window minimised to the Dock, or back from it.
    Minimize(bool),
    /// The window resized to w by h points, its top left kept.
    Size(f32, f32),
    /// The window moved by dx, dy points, over ms (0: at once).
    Place(f32, f32, f32),
    /// The script waits for a file at this path to exist.
    Await(String),
    /// Where the keyboard is and what is selected, printed under a label.
    Say(String),
    /// The qualified reader and its actual top block, in a shielded window.
    P3Reading(String),
    /// The Panoramica opened, or closed onto the chat as it is.
    Pano(bool),
    /// In the Panoramica, a new tab from its bar (it arrives, the others glide), or the chat in
    /// front's last tab closed from it (it shrinks away, the others glide).
    PanoTab(bool),
    /// The window's own picture now, written to a path, and what it shows of each page placed
    /// (`Surfaces::state`): the page, or its picture, at what size.
    Picture { path: String, material: bool },
    /// Each placed page with a timeline scrolled by script at 1,600 px/s for that long (up,
    /// then back down), every animation frame's interval measured there (docs/visivi.md, "Misure").
    Measure(u64),
    /// What the shell believes of each page against what the page last said
    /// (`Surfaces::beliefs`), printed under a label: no picture, nothing asked of the pages.
    Beliefs(String),
    #[cfg(feature = "frame-probe")]
    FrameCount(String),
    /// At the very end of the rest scene, order out only its own shielded window.
    CoverForCheck,
    /// A press on a control of the sidebar or the titlebar by its name (`sb-usage`), where it
    /// was drawn last: pressed and let go in the shell's own window.
    Press(String, u64),
    /// The pointer moved onto a control of the sidebar or the titlebar by its name, where it was
    /// drawn last, and left there: a hover, nothing pressed, the window not made key.
    Hover(String),
    /// Where the sidebar and the titlebar drew each control they name (`Sidebar::placed`, a
    /// row's parts with CADREGA_SIDEBAR_GEOMETRY), in the window's logical pixels, with the
    /// window's zoom and scale, written as JSON to a path (scripts/shell/sidebar-scene.mjs).
    Geometry(String),
    /// The chat after or before the one in front, as ⌃⌘→ and ⌃⌘← and the fingers' walk take it
    /// (`Shell::go`, the moveset's order): +1 or −1.
    Walk(f32),
    /// Projects, Activity or «Per dopo» (`later`), as the switch and two fingers sideways over the
    /// list take it (the same `switch_stop` and operation as the gesture, the lists sliding).
    View(String),
    /// A fixture's chat (no core) starts, ends or fails a turn by its id, as a core's update
    /// would say it: `turn start|end|fail <id>`, so a state is born and a row changes group.
    Turn(String, String),
    P3Command,
    P3Sample(String),
    P3Watch(String),
    P4Ax(String),
    P3Hit(String),
    P3Hover(String),
    P3PressPart(String, bool),
    P3Hold(String),
    P3At(u64),
    P3Reconcile,
    ContinuityWake(String),
    ContinuityContext(String),
    ContinuityChoose(String),
    /// The pointer onto a row of the open menu, without a press (`c3-hover <row>`): a row with a
    /// submenu opens it, as a hand resting there does (a scene's picture of «Ricordamelo ›»).
    ContinuityHover(usize),
    P3TabTo(String),
    P3Accent(bool),
    P3Browse(String),
    /// The image viewer opened over the window, as a page's `overlay.open` asks for it, on an
    /// image that is not there (its bar and its ground show).
    Viewer,
    /// A window-wide layer by its kind, as the menus ask for one: `layer search`, `layer rename
    /// <chat>`, `layer bot.delete <chat>`, `layer error <words>`, `layer confirm <title>`.
    Layer(String, String),
    /// Keys typed, one key-down event each, `ms` apart, through the window as the keyboard's
    /// come (GPUI's key handling, then AppKit's text input): letters, digits and spaces.
    Type(u64, String),
    /// Marked text, as an input method or a dead key sets it on the window's text input
    /// (`setMarkedText:selectedRange:replacementRange:`, no range to replace).
    Mark(String),
    /// Text inserted over a range of the field (`insertText:replacementRange:`), as an accent
    /// held down, dictation's corrections or autocorrection give it.
    Replace(usize, usize, String),
    /// An Edit menu command (`undo`, `redo`, `paste`…), as its menu item gives it to the page.
    Edit(String),
}

// NSEventType
const LEFT_DOWN: u64 = 1;
const LEFT_UP: u64 = 2;
const RIGHT_DOWN: u64 = 3;
const RIGHT_UP: u64 = 4;
const MOVED: u64 = 5;
const LEFT_DRAGGED: u64 = 6;
const KEY_DOWN: u64 = 10;
const EXITED: u64 = 9;

/// While a check's script runs in a window the person's pointer may cross (`--shot`): their
/// pointer's events are not the check's, and the timeline and the pages leave them; the
/// script's own, sent while `SCRIPTING`, are taken.
pub static SHIELD: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static SCRIPTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// A pointer event the person made while a check's script has the window: left alone.
pub fn from_person() -> bool {
    use std::sync::atomic::Ordering::Relaxed;
    SHIELD.load(Relaxed) && !SCRIPTING.load(Relaxed)
}

/// Sends one of the script's events, marked as the script's.
unsafe fn send_event(window: id, event: id) {
    use std::sync::atomic::Ordering::Relaxed;
    SCRIPTING.store(true, Relaxed);
    let _: () = unsafe { msg_send![window, sendEvent: event] };
    SCRIPTING.store(false, Relaxed);
}

/// The pointer out of the window, so nothing is under it.
pub fn away() -> Step {
    Step::Mouse(MOVED, -40., -40.)
}

pub fn parse(text: &str) -> Vec<Step> {
    text.split(';')
        .filter_map(|step| {
            let words: Vec<&str> = step.split_whitespace().collect();
            let n = |i: usize| words.get(i).and_then(|w| w.parse::<f32>().ok());
            Some(match *words.first()? {
                "wait" => Step::Wait(n(1)? as u64),
                "hold-ui" => Step::HoldUi(words.get(1)?.parse::<u64>().ok().filter(|ms| (1..=5000).contains(ms))?),
                "move" => Step::Mouse(MOVED, n(1)?, n(2)?),
                "down" => Step::Mouse(LEFT_DOWN, n(1)?, n(2)?),
                "up" => Step::Mouse(LEFT_UP, n(1)?, n(2)?),
                // One move with the left button held, as far as it goes: a pull as quick as a
                // flick, which `drag`'s even steps cannot give.
                "dragged" => Step::Mouse(LEFT_DRAGGED, n(1)?, n(2)?),
                "rdown" => Step::Mouse(RIGHT_DOWN, n(1)?, n(2)?),
                "rup" => Step::Mouse(RIGHT_UP, n(1)?, n(2)?),
                "drag" => Step::Drag(n(1)?, n(2)?, n(3)?, n(4)?),
                "t3-divider" => Step::T3Divider(words.get(1)?.to_string(), n(2)?),
                "t4-bot-wheel" => Step::BotWheel(words.get(1)?.to_string(), n(2)?),
                "click" => Step::Click(n(1)?, n(2)?),
                "swing" => Step::Swing(n(1)?, n(2)?, n(3)?, n(4)?),
                "wheel" => Step::Wheel(n(1)?, n(2)?, n(3)?, n(4)?),
                "fling" => Step::Fling(n(1)?, n(2)?, n(3)?, n(4)?),
                "pinch" => Step::Pinch(n(1)?, n(2)?, n(3)?.clamp(-0.5, 0.5), n(4)?.clamp(0., 200.) as u32, n(5).unwrap_or(n(1)?), n(6).unwrap_or(n(2)?)),
                "layer" => Step::Layer(words.get(1)?.to_string(), words.get(2..).unwrap_or_default().join(" ")),
                "key" => Step::Key(words.get(1)?.to_string()),
                "text" => Step::Text(words[1..].join(" ").replace("\\n", "\n")),
                "activate" => Step::Activate,
                "film" => Step::Film(words.get(1)?.to_string(), n(2)? as u64),
                "leave" => Step::Mouse(EXITED, n(1)?, n(2)?),
                "cover-for-check" => Step::CoverForCheck,
                "hide" => Step::Hide(true),
                "show" => Step::Hide(false),
                "minimize" => Step::Minimize(true),
                "restore" => Step::Minimize(false),
                "size" => Step::Size(n(1)?, n(2)?),
                "place" => Step::Place(n(1)?, n(2)?, 0.),
                "glide" => Step::Place(n(1)?, n(2)?, n(3)?),
                "await" => Step::Await(words.get(1)?.to_string()),
                "say" => Step::Say(words[1..].join(" ")),
                "p3-read" => Step::P3Reading(words.get(1)?.to_string()),
                "pano" => Step::Pano(true),
                "pano-close" => Step::Pano(false),
                "pano-tab" => Step::PanoTab(true),
                "pano-untab" => Step::PanoTab(false),
                "picture" | "picture-material" => Step::Picture {
                    path: words.get(1)?.to_string(),
                    material: words[0] == "picture-material",
                },
                "measure" => Step::Measure(n(1)? as u64),
                "beliefs" => Step::Beliefs(words[1..].join(" ")),
                #[cfg(feature = "frame-probe")]
                "frame-count" => Step::FrameCount(words.get(1)?.to_string()),
                "press" => Step::Press(words.get(1)?.to_string(), 40),
                "press-now" => Step::Press(words.get(1)?.to_string(), 0),
                "hover" => Step::Hover(words.get(1)?.to_string()),
                "geometry" => Step::Geometry(words.get(1)?.to_string()),
                "walk" => Step::Walk(match *words.get(1)? { "next" => 1., "previous" => -1., _ => return None }),
                "view" => Step::View(words.get(1)?.to_string()),
                "turn" => Step::Turn(words.get(1).filter(|w| matches!(**w, "start" | "end" | "fail"))?.to_string(), words.get(2)?.to_string()),
                "double-command" => Step::P3Command,
                "p3-sample" => Step::P3Sample(words.get(1)?.to_string()),
                "p3-watch" => Step::P3Watch(words.get(1)?.to_string()),
                "p4-ax" | "t1-ax" | "t3-ax" => Step::P4Ax(words.get(1)?.to_string()),
                "p3-down" => Step::P3PressPart(words.get(1)?.to_string(), true),
                "p3-up" => Step::P3PressPart(words.get(1)?.to_string(), false),
                "p3-hold" => Step::P3Hold(words.get(1)?.to_string()),
                "p3-at" => Step::P3At(words.get(1)?.parse().ok()?),
                "p3-reconcile" => Step::P3Reconcile,
                "c3-wake" => Step::ContinuityWake(words.get(1)?.to_string()),
                "c3-context" => Step::ContinuityContext(words.get(1)?.to_string()),
                "c3-choose" => {
                    let row = *words.get(1)?;
                    Step::ContinuityChoose(if row == crate::sidebar::menu::BOT_PROFILE_ACTION { row.into() } else { row.parse::<usize>().ok()?.to_string() })
                }
                "c3-hover" => Step::ContinuityHover(words.get(1)?.parse().ok()?),
                "p3-tab-to" => Step::P3TabTo(words.get(1)?.to_string()),
                "p3-option-e" => Step::P3Accent(true),
                "p3-e" => Step::P3Accent(false),
                "p3-hit" => Step::P3Hit(words.get(1)?.to_string()),
                "p3-hover" => Step::P3Hover(words.get(1)?.to_string()),
                "p3-browse" => Step::P3Browse(words.get(1)?.to_string()),
                "viewer" => Step::Viewer,
                "type" => Step::Type(n(1)? as u64, words[2..].join(" ")),
                "mark" => Step::Mark(words[1..].join(" ")),
                "replace" => Step::Replace(n(1)? as usize, n(2)? as usize, words[3..].join(" ")),
                "edit" => Step::Edit(words.get(1)?.to_string()),
                _ => return None,
            })
        })
        .collect()
}

pub async fn run(steps: Vec<Step>, shell: gpui::WeakEntity<crate::shell::Shell>, cx: &mut AsyncWindowContext) {
    if crate::shell::pano_measure::enabled() {
        let targets = steps.iter().filter_map(|step| match step {
            Step::P3Browse(target) => crate::front::ChatKey::parse(target),
            _ => None,
        }).collect::<std::collections::BTreeSet<_>>();
        let _ = shell.update(cx, |shell, _| shell.measure_catalog_targets(targets));
    }
    let wait = |cx: &mut AsyncWindowContext, ms: u64| cx.background_executor().timer(Duration::from_millis(ms));
    // The window's view, read inside GPUI; the events are sent outside it, as AppKit's
    // would come, so GPUI handles them as its own.
    let view = |cx: &mut AsyncWindowContext| -> Option<usize> {
        cx.update(|window, _| match HasWindowHandle::window_handle(window).map(|h| h.as_raw()) {
            Ok(RawWindowHandle::AppKit(h)) => Some(h.ns_view.as_ptr() as usize),
            _ => None,
        })
        .ok()
        .flatten()
    };
    // Steps are in the window's logical pixels; AppKit's events in its points.
    let zoom = |cx: &mut AsyncWindowContext| cx.update(|window, _| window.zoom()).unwrap_or(1.);
    let send = |cx: &mut AsyncWindowContext, kind: u64, x: f32, y: f32| {
        let z = zoom(cx);
        if let Some(v) = view(cx) {
            unsafe { mouse(v as id, kind, x * z, y * z) };
        }
    };
    let mut scene_origin = None;
    for step in steps {
        if crate::switches::shell_debug().is_some() {
            eprintln!("script: {step:?} at {:.0}", crate::timeline::native::epoch_ms());
        }
        let watch_page = matches!(&step, Step::P3Watch(_));
        let hover_only = matches!(&step, Step::P3Hover(_));
        let press_part = match &step { Step::P3PressPart(_,down) => Some(*down), _ => None };
        match step {
            Step::Wait(ms) => wait(cx, ms).await,
            Step::HoldUi(ms) => {
                if crate::shield::enabled() {
                    std::thread::sleep(Duration::from_millis(ms));
                }
            }
            Step::Film(directory, ms) => {
                if let Some(v) = view(cx) {
                    crate::shot::film(v as id, directory, ms);
                }
            }
            Step::Activate => {
                let _ = cx.update(|window, cx| {
                    cx.activate(true);
                    window.activate_window();
                });
            }
            Step::Mouse(kind, x, y) => send(cx, kind, x, y),
            Step::Drag(x0, y0, x1, y1) => {
                send(cx, MOVED, x0, y0);
                send(cx, LEFT_DOWN, x0, y0);
                for i in 1..=24 {
                    let t = i as f32 / 24.;
                    send(cx, LEFT_DRAGGED, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t);
                    wait(cx, 16).await;
                }
                send(cx, LEFT_UP, x1, y1);
            }
            Step::T3Divider(label,dx) => {
                if !crate::shield::enabled() || !label.starts_with("t3-") || !(-512.0..=512.0).contains(&dx) {continue;}
                let Some((x,y))=shell.update(cx,|s,_|s.p3_button(&label)).ok().flatten() else {continue};
                let Some(v)=view(cx) else {continue};
                let z=zoom(cx);
                unsafe {mouse_in(v as id,MOVED,x*z,y*z,true);mouse_in(v as id,LEFT_DOWN,x*z,y*z,true);}
                for i in 1..=12 {
                    wait(cx,16).await;
                    unsafe {mouse_in(v as id,LEFT_DRAGGED,(x+dx*i as f32/12.)*z,y*z,true);}
                }
                unsafe {mouse_in(v as id,LEFT_UP,(x+dx)*z,y*z,true);}
            }
            Step::P4Ax(label) => {
                if !p4_enabled() && !t1_enabled() && !t3_pages_enabled() { continue; }
                let key = p3_file(&label,"hit").and_then(|path| std::fs::read(path).ok())
                    .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
                    .and_then(|v| v["ax"].as_str().filter(|key| check_tab_action(key, p4_enabled(), t1_enabled(), t3_pages_enabled())).map(str::to_owned));
                if let Some(key) = key {
                    let found = shell.update_in(cx, |shell,window,cx| {
                        if let Some(press) = shell.accessibility.press(&key) {
                            press(shell,window,cx);
                            return true;
                        }
                        false
                    }).unwrap_or(false);
                    eprintln!("p4.ax {label} found={found}");
                }
            }
            Step::Click(x, y) => {
                let z = zoom(cx);
                if let Some(v) = view(cx) {
                    unsafe {
                        mouse_in(v as id, MOVED, x * z, y * z, true);
                        mouse_in(v as id, LEFT_DOWN, x * z, y * z, true);
                    }
                }
                wait(cx, 40).await;
                if let Some(v) = view(cx) {
                    unsafe { mouse_in(v as id, LEFT_UP, x * z, y * z, true) };
                }
            }
            Step::Swing(x, y, dx, ms) => {
                let own = |cx: &mut AsyncWindowContext, kind: u64, x: f32| {
                    let z = zoom(cx);
                    if let Some(v) = view(cx) {
                        unsafe { mouse_in(v as id, kind, x * z, y * z, true) };
                    }
                };
                own(cx, MOVED, x);
                own(cx, LEFT_DOWN, x);
                let start = std::time::Instant::now();
                let mut at = x;
                while start.elapsed().as_secs_f32() * 1000. < ms {
                    at = x + dx * (start.elapsed().as_secs_f32() * std::f32::consts::TAU).sin();
                    own(cx, LEFT_DRAGGED, at);
                    wait(cx, 8).await;
                }
                own(cx, LEFT_UP, at);
            }
            Step::Wheel(x, y, dx, dy) => {
                let z = zoom(cx);
                if let Some(v) = view(cx) {
                    unsafe { wheel(v as id, x * z, y * z, dx * z, dy * z) };
                }
            }
            Step::BotWheel(label, dy) => {
                if !t4_bot_pages_enabled() || !label.starts_with("t4-bot-") || !(-2048.0..=2048.0).contains(&dy) { continue; }
                let at = shell.update(cx, |shell, _| shell.p3_button(&label)).ok().flatten();
                if let Some((x, y)) = at && let Some(v) = view(cx) {
                    let z = zoom(cx);
                    unsafe { wheel(v as id, x * z, y * z, 0., dy * z) };
                }
            }
            Step::Fling(x, y, dy, ms) => {
                let z = zoom(cx);
                for (phase, momentum, delta, wait_ms) in fling(dy, ms) {
                    if let Some(v) = view(cx) {
                        unsafe { scroll_event(v as id, x * z, y * z, delta * z, phase, momentum) };
                    }
                    if wait_ms > 0 {
                        wait(cx, wait_ms).await;
                    }
                }
            }
            Step::Pinch(x, y, magnification, count, x2, y2) => {
                let z = zoom(cx);
                let steps = std::iter::once((1, 0.)).chain((0..count).map(|_| (2, magnification as f64))).chain(std::iter::once((4, 0.)));
                let last = (count + 1) as f32;
                for (i, (phase, magnification)) in steps.enumerate() {
                    let t = i as f32 / last;
                    let (px, py) = (x + (x2 - x) * t, y + (y2 - y) * t);
                    if let Some(v) = view(cx) {
                        unsafe { magnify_event(v as id, px * z, py * z, phase, magnification) };
                    }
                    wait(cx, 16).await;
                }
            }
            Step::Key(name) => {
                if let Some(v) = view(cx) {
                    unsafe { key(v as id, &name) };
                }
            }
            Step::Text(text) => {
                if crate::switches::check_typed().is_some() {
                    eprintln!("typed: script {text:?}");
                }
                if let Some(v) = view(cx) {
                    unsafe { insert_text(v as id, &text) };
                }
            }
            Step::P3Reading(label) => {
                if crate::shield::enabled() {
                    let _ = shell.update(cx, |shell, cx| {
                        let position = shell.current.chat().and_then(|key| {
                            let (entity, id) = shell.timeline_of(key)?;
                            let timeline = entity.read(cx);
                            if timeline.front != id { return None; }
                            let list = &timeline.view(id)?.list;
                            let (block, offset) = list.anchor()?;
                            Some(serde_json::json!({"block": block, "offset_px": offset, "pinned": list.pinned,
                                "live": list.live, "scroll_px": list.scroll, "max_px": list.max()}))
                        });
                        let value = serde_json::json!({"label":label, "front":shell.current.text(), "position":position});
                        use std::io::Write;
                        let _ = std::io::stderr().write_all(format!("p3.read {value}\n").as_bytes());
                    });
                }
            }
            Step::Say(label) => {
                let Ok((line, asked)) = shell.update_in(cx, |shell, window, cx| {
                    if crate::shield::enabled() && window.is_window_active() {
                        crate::shield::fail("GPUI reported window active true");
                    }
                    shell.say(window, cx)
                }) else { continue };
                // The pages' own answers (check.eval), a moment later.
                for _ in 0..20 {
                    if shell.update(cx, |shell, _| asked.iter().all(|(r, _)| shell.checks.contains_key(r))).unwrap_or(true) {
                        break;
                    }
                    wait(cx, 50).await;
                }
                eprintln!("say {label}: {line}");
                for (reference, id) in asked {
                    let answer = shell.update(cx, |shell, _| shell.checks.remove(&reference)).ok().flatten();
                    eprintln!("say {label}:   {id}: {}", answer.as_ref().and_then(|a| a.as_str()).map_or_else(|| format!("{answer:?}"), str::to_string));
                }
            }
            Step::Pano(open) => {
                let _ = shell.update(cx, |shell, cx| if open { shell.pano_open(cx) } else { shell.pano_close(None, cx) });
            }
            Step::PanoTab(new) => {
                let _ = shell.update(cx, |shell, cx| {
                    if new {
                        shell.pano_new_tab(cx);
                    } else if let Some(tab) = shell.panel_of(&shell.current.clone()).tabs.last().map(|t| t.id.clone()) {
                        shell.pano_close_tab(tab, cx);
                    }
                });
            }
            Step::Measure(ms) => {
                static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(90_000);
                let asked: Vec<(u64, String)> = shell
                    .update(cx, |shell, _| {
                        let ids: Vec<String> = shell.surfaces.ids().filter(|id| shell.surfaces.placed(id).is_some()).cloned().collect();
                        ids.into_iter()
                            .map(|id| {
                                let reference = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                                shell.helper.send(&crate::protocol::ToHelper::CheckEval { reference, id: id.clone(), script: MEASURE_PAGE.replace("{MS}", &ms.to_string()) });
                                (reference, id)
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                for _ in 0..(ms / 50 + 80) {
                    if shell.update(cx, |shell, _| asked.iter().all(|(r, _)| shell.checks.contains_key(r))).unwrap_or(true) {
                        break;
                    }
                    wait(cx, 50).await;
                }
                for (reference, id) in asked {
                    let answer = shell.update(cx, |shell, _| shell.checks.remove(&reference)).ok().flatten();
                    if let Some(text) = answer.as_ref().and_then(|a| a.as_str()).filter(|t| t.starts_with('{')) {
                        eprintln!("measure {id}: {text}");
                    }
                }
            }
            Step::Picture { path, material } => {
                // Its parts in a new private folder of this process's own (installation.rs `scratch`),
                // never beside the picture the person named, which is written once, at the end.
                let Ok(dir) = crate::installation::scratch("picture") else {
                    eprintln!("picture {path}: no folder of its own for its parts: not taken");
                    continue;
                };
                // Draw the shielded window even if it is covered, as --shot does.
                let shielded = crate::shield::enabled();
                if shielded && let Some(v) = view(cx) {
                    if !material {
                        crate::glass::hide_material(v as id, true);
                    }
                    // An AppKit display request can present GPUI's existing scene. Invalidate
                    // the window first so the forced frame relays out the current column.
                    let _ = cx.update(|window, _| window.refresh());
                    crate::shot::draw_frame(v as id);
                    wait(cx, 200).await;
                }
                // Compose the window with each page's own picture or the still in its place.
                let state = shell
                    .update(cx, |shell, cx| {
                        let native = shell.native.as_ref().map(|t| t.read(cx).visual_report()).filter(|r| !r.is_empty());
                        let side = shell.side.timeline().map(|t| t.read(cx).visual_report()).filter(|r| !r.is_empty()).map(|r| format!("side {r}"));
                        [Some(shell.surfaces.state()), shell.side.shown.clone(), native, side].into_iter().flatten().collect::<Vec<_>>().join("; ")
                    })
                    .unwrap_or_default();
                let base = dir.join("window.png").to_string_lossy().to_string();
                let taken = view(cx).is_some_and(|v| {
                    let taken = crate::shot::window(v as id, &base);
                    if material {
                        let glass = crate::glass::is_clear(v as id);
                        eprintln!("material {path}: {}", if glass { "on" } else { "absent" });
                    } else if shielded {
                        crate::glass::hide_material(v as id, false);
                        eprintln!("material {path}: off");
                    }
                    taken
                });
                let (asked, mut layers) = shell.update(cx, |shell, _| shell.picture_layers(&dir)).unwrap_or_default();
                for _ in 0..60 {
                    if shell.update(cx, |shell, _| asked.iter().all(|id| shell.captured.contains_key(id))).unwrap_or(true) {
                        break;
                    }
                    wait(cx, 50).await;
                }
                // The chrome's popovers over it, as `--shot` has them: a menu, the address's list.
                let popovers = cx.update(|window, cx| crate::popover::pictures(&dir, window, cx)).unwrap_or_default();
                layers.extend(popovers.into_iter().map(|(path, rect)| crate::shot::Layer { path, rect, cut: 0., hole: None, shown: None }));
                let width = cx.update(|window, _| f32::from(window.viewport_size().width)).unwrap_or(0.);
                let drawn = taken.then(|| crate::shot::compose(&base, &layers, width, &path)).flatten();
                if let Some(count) = drawn {
                    eprintln!("picture.layers {path}: {count}/{}", layers.len());
                }
                eprintln!("picture {path}: {}", if drawn.is_some() { "taken" } else { "not taken" });
                eprintln!("surfaces {path}: {state}");
                let beliefs = shell.update(cx, |shell, _| shell.surfaces.beliefs()).unwrap_or_default();
                eprintln!("beliefs {path}: {beliefs}");
            }
            Step::P3Command => {
                if !crate::shield::enabled() { continue; }
                for down in [true, false, true, false] {
                    if let Some(v) = view(cx) { unsafe { command_flag(v as id, down); } }
                    wait(cx, 12).await;
                }
            }
            Step::P3Sample(label) | Step::P3Watch(label) => {
                if !crate::shield::enabled() { continue; }
                let done = p3_file(&label, "seen");
                for _ in 0..if watch_page { 240 } else { 1 } {
                    let _ = shell.update_in(cx, |shell, window, cx| shell.p3_sample(&label, window, cx));
                    if !watch_page { break; }
                    wait(cx, 250).await;
                    if done.as_ref().is_some_and(|p| p.exists()) { break; }
                }
            }
            Step::P3Hold(front) => {
                if !crate::shield::enabled() { continue; }
                if let Some(front) = crate::front::Front::parse(&front).filter(|f| f.paired().is_some()) {
                    let _ = shell.update(cx, |shell,_| shell.p3_hold = Some((front, std::time::Instant::now() + Duration::from_secs(20))));
                }
            }
            Step::ContinuityWake(label) => {
                if crate::shield::enabled() {
                    let _ = shell.update_in(cx, |s, w, cx| {
                        s.broker_refresh(crate::broker::Why::Wake, w, cx);
                        s.p3_sample(&label, w, cx);
                    });
                }
            }
            Step::ContinuityContext(name) => {
                if !crate::shield::enabled() { continue; }
                let point = shell.update(cx, |s, _| s.sidebar.placed.borrow().get(&name)
                    .map(|b| (f32::from(b.origin.x + b.size.width / 2.), f32::from(b.origin.y + b.size.height / 2.)))).ok().flatten();
                if let Some((x, y)) = point {
                    for kind in [MOVED, RIGHT_DOWN, RIGHT_UP] { send(cx, kind, x, y); }
                }
            }
            Step::ContinuityChoose(index) => {
                let named = index == crate::sidebar::menu::BOT_PROFILE_ACTION;
                if !crate::shield::enabled() || named && !t4_bot_pages_enabled() { continue; }
                let started = std::time::Instant::now();
                let expected = shell.update(cx, |s, _| {
                    s.sidebar.menu.scripted_choice = None;
                    s.sidebar.menu.open_key().map(str::to_owned)
                }).ok().flatten();
                let row = loop {
                    let row = shell.update(cx, |s, cx| {
                        (s.sidebar.menu.open_key() == expected.as_deref()).then(|| s.sidebar.menu.scripted_row(&index, cx)).flatten()
                    }).ok().flatten();
                    if row.is_some() || started.elapsed() >= Duration::from_secs(2) { break row; }
                    wait(cx, 20).await;
                };
                let waited = started.elapsed().as_millis();
                if let Some((handle, x, y, label)) = row {
                    for kind in [MOVED, LEFT_DOWN, LEFT_UP] {
                        if named && !shell.update(cx, |s, cx| t4_bot_pages_enabled()
                            && s.sidebar.menu.open_key() == expected.as_deref()
                            && s.sidebar.menu.scripted_row(&index,cx).is_some_and(|(now,nx,ny,_)| now == handle && nx == x && ny == y)).unwrap_or(false) { break; }
                        let target = cx.update(|_, cx| handle.update(cx, |_, win, _| {
                            let RawWindowHandle::AppKit(h) = HasWindowHandle::window_handle(win).ok()?.as_raw() else { return None };
                            Some((h.ns_view.as_ptr() as usize, win.zoom()))
                        }).ok().flatten()).ok().flatten();
                        let Some((v, z)) = target else { break };
                        unsafe { mouse_in(v as id, kind, x*z, y*z, true); }
                        if kind == LEFT_DOWN { wait(cx, 40).await; }
                    }
                    let fired = shell.update(cx, |s, _| s.sidebar.menu.scripted_choice.take()).ok().flatten();
                    eprintln!("c3.choose point=({x},{y}) row={index} label={label:?} action={fired:?} waited_ms={waited}");
                } else {
                    eprintln!("c3.choose point=none row={index} action=none waited_ms={waited} timed_out=true menu={expected:?}");
                }
            }
            Step::ContinuityHover(index) => {
                if !crate::shield::enabled() { continue; }
                let row = shell.update(cx, |s, cx| s.sidebar.menu.scripted_row(&index.to_string(), cx)).ok().flatten();
                let Some((handle, x, y, _)) = row else { eprintln!("c3.hover row={index} unavailable"); continue };
                let target = cx.update(|_, cx| handle.update(cx, |_, win, _| {
                    let RawWindowHandle::AppKit(h) = HasWindowHandle::window_handle(win).ok()?.as_raw() else { return None };
                    Some((h.ns_view.as_ptr() as usize, win.zoom()))
                }).ok().flatten()).ok().flatten();
                if let Some((v, z)) = target {
                    unsafe { mouse_in(v as id, MOVED, x * z, y * z, true); }
                }
            }
            Step::P3Reconcile => {
                if crate::shield::enabled() { let _ = shell.update(cx, |shell,_| shell.broker_reconcile()); }
            }
            Step::P3At(ms) => {
                if !crate::shield::enabled() { continue }
                if ms == 0 {
                    scene_origin = Some(std::time::Instant::now());
                } else if let Some(start) = scene_origin {
                    let left = Duration::from_millis(ms).saturating_sub(start.elapsed());
                    wait(cx, left.as_millis() as u64).await;
                }
            }
            Step::P3TabTo(label) => {
                if !crate::shield::enabled() { continue }
                for index in 0..32 {
                    let tag = format!("{label}-{index}");
                    let Some(reply) = p3_file(&tag,"tab") else { break };
                    let _ = shell.update_in(cx, |shell,window,cx| shell.p3_sample(&tag,window,cx));
                    for _ in 0..100 {
                        if reply.exists() { break }
                        wait(cx, 25).await;
                    }
                    if std::fs::read_to_string(reply).as_deref().ok() != Some("next") { break }
                    if let Some(v)=view(cx) { unsafe {key(v as id,"tab");} }
                    wait(cx, 55).await;
                }
            }
            Step::P3Accent(option) => {
                if crate::shield::enabled() && let Some(v)=view(cx) { unsafe {physical_e(v as id, option);} }
            }
            Step::P3Hit(label) | Step::P3Hover(label) | Step::P3PressPart(label, _) => {
                if !crate::shield::enabled() { continue; }
                let at = shell.update(cx, |shell, _| shell.p3_button(&label)).ok().flatten();
                if let Some((x, y)) = at {
                    let z = zoom(cx);
                    if press_part != Some(false) && let Some(v) = view(cx) {
                        unsafe {
                            mouse_in(v as id, MOVED, x*z, y*z, true);
                            if hover_only { continue; }
                            mouse_in(v as id, LEFT_DOWN, x*z, y*z, true);
                        }
                    }
                    if press_part.is_none() { wait(cx, 40).await; }
                    if press_part != Some(true) && let Some(v) = view(cx) { unsafe { mouse_in(v as id, LEFT_UP, x*z, y*z, true); } }
                } else {
                    eprintln!("p3.hit {label} unavailable");
                }
            }
            Step::P3Browse(target) => {
                if !crate::shield::enabled() { continue; }
                // Only actual wheel events move the strip. Read its order again after each crossing.
                for _ in 0..32 {
                    let travel = shell.update(cx, |shell, _| {
                        let open = shell.pano_is_open();
                        let drawn = shell.drawn_spaces();
                        let to = drawn.iter().position(|f| f.text() == target);
                        let from = drawn.iter().position(|f| f == &shell.current);
                        let dy = from.zip(to).filter(|(i,j)| open && i != j).map(|(i,j)| if j<i {96.} else {-96.});
                        if crate::shell::pano_measure::enabled() {
                            crate::shell::pano_measure::wheel("aim", serde_json::json!({"front":shell.current.text(),
                                "target":target,"open":open,"from_index":from,"to_index":to,"dy":dy}));
                        }
                        let r = shell.frame_for(&shell.current).0.regions().workspace;
                        Some((r.x + r.w/2., r.y + r.h/2., dy?, shell.current.clone()))
                    }).ok().flatten();
                    let Some((x, y, dy, before)) = travel else { break; };
                    let z = zoom(cx);
                    if let Some(v) = view(cx) { unsafe { wheel(v as id, x*z, y*z, 0., dy*z); } }
                    wait(cx, 650).await;
                    if shell.update(cx, |shell, _| shell.current == before).unwrap_or(true) { break; }
                }
            }
            Step::Press(name, held) => {
                if held == 0 && !crate::shield::enabled() { continue }
                let centre = shell
                    .update(cx, |shell, _| {
                        // `sb-usage|tb-usage`: the first of them drawn.
                        let placed = shell.sidebar.placed.borrow();
                        name.split('|').find_map(|n| if n == "pano-close-front" {
                            placed.get(&format!("pano.close:{}", shell.current))
                        } else { placed.get(n) }).map(|b| (f32::from(b.origin.x + b.size.width / 2.), f32::from(b.origin.y + b.size.height / 2.)))
                    })
                    .ok()
                    .flatten();
                let Some((x, y)) = centre else {
                    let known = shell.update(cx, |shell, _| shell.sidebar.placed.borrow().keys().cloned().collect::<Vec<_>>().join(" ")).unwrap_or_default();
                    eprintln!("press {name}: not drawn (drawn: {known})");
                    continue;
                };
                let z = zoom(cx);
                if let Some(v) = view(cx) {
                    unsafe {
                        mouse_in(v as id, MOVED, x * z, y * z, true);
                        mouse_in(v as id, LEFT_DOWN, x * z, y * z, true);
                    }
                }
                if held > 0 { wait(cx, held).await; }
                if let Some(v) = view(cx) {
                    unsafe { mouse_in(v as id, LEFT_UP, x * z, y * z, true) };
                }
            }
            Step::Hover(name) => {
                let centre = shell
                    .update(cx, |shell, _| shell.sidebar.placed.borrow().get(&name).map(|b| (f32::from(b.origin.x + b.size.width / 2.), f32::from(b.origin.y + b.size.height / 2.))))
                    .ok()
                    .flatten();
                // Two moves, as a pointer arrives, with frames drawn between them: a covered check
                // window draws every 40 ms (`--shot`), and one move, or two within a frame, left
                // the row unlit in the scene's pictures.
                match centre {
                    Some((x, y)) => {
                        send(cx, MOVED, x - 1., y);
                        wait(cx, 120).await;
                        send(cx, MOVED, x, y);
                    }
                    None => eprintln!("hover {name}: not drawn"),
                }
            }
            Step::Walk(dir) => {
                let _ = shell.update(cx, |shell, cx| if shell.pano_is_open() { shell.pano_go(dir, false, cx) } else { shell.go(dir, 0., cx) });
            }
            Step::View(view) => {
                let to = match view.as_str() {
                    "projects" => Some(cadrega_sidebar::SidebarStop::Projects),
                    "activity" => Some(cadrega_sidebar::SidebarStop::Activity),
                    "later" => Some(cadrega_sidebar::SidebarStop::Later),
                    _ => None,
                };
                let _ = shell.update(cx, |shell, cx| {
                    let op = to.zip(shell.model.as_ref()).and_then(|(to, model)| shell.sidebar.switch_stop(model, to));
                    match op {
                        Some(op) => shell.sidebar_event(crate::sidebar::Event::Arrange(op), cx),
                        None => eprintln!("view {view}: nothing to switch"),
                    }
                });
            }
            Step::Turn(how, id) => {
                let _ = shell.update(cx, |shell, cx| {
                    if shell.core.is_some() {
                        return eprintln!("turn {how} {id}: a fixture's step, and a core is there");
                    }
                    let now = shell.now();
                    let Some(c) = shell.model.as_mut().and_then(|m| m.state.conversations.iter_mut().find(|c| c.id == id)) else {
                        return eprintln!("turn {how} {id}: no such chat");
                    };
                    c.updated_at = now;
                    if how == "start" {
                        c.run_id = Some(format!("scena-{now}"));
                        c.state = cadrega_core_client::RunState::Running;
                        c.turn_started_at = Some(now);
                    } else {
                        c.run_id = None;
                        c.state = if how == "end" { cadrega_core_client::RunState::Completed } else { cadrega_core_client::RunState::Failed };
                        c.turn_ended_at = Some(now);
                        c.outcome = c.outcome.max(c.seen) + 1;
                    }
                    cx.notify();
                });
            }
            Step::Geometry(path) => {
                let placed = shell
                    .update(cx, |shell, _| {
                        shell.sidebar.placed.borrow().iter().map(|(k, b)| (k.clone(), [f32::from(b.origin.x), f32::from(b.origin.y), f32::from(b.size.width), f32::from(b.size.height)])).collect::<std::collections::BTreeMap<_, _>>()
                    })
                    .unwrap_or_default();
                let window = cx.update(|window, _| (window.zoom(), window.scale_factor(), f32::from(window.viewport_size().width), f32::from(window.viewport_size().height))).ok();
                let Some((zoom, scale, width, height)) = window else { continue };
                let text = serde_json::json!({ "zoom": zoom, "scale": scale, "viewport": [width, height], "placed": placed }).to_string();
                let written = std::fs::write(&path, text).is_ok();
                eprintln!("geometry {path}: {} places{}", placed.len(), if written { "" } else { ", not written" });
            }
            Step::Type(ms, text) => {
                for c in text.chars() {
                    if crate::switches::check_typed().is_some() {
                        eprintln!("typed: script {:?}", c.to_string());
                    }
                    if let Some(v) = view(cx) {
                        crate::shell::pano_measure::attempt();
                        unsafe { type_key(v as id, c) };
                    }
                    if ms > 0 {
                        wait(cx, ms).await;
                    }
                }
            }
            Step::Mark(text) => {
                if let Some(v) = view(cx) {
                    unsafe { mark_text(v as id, &text) };
                }
            }
            Step::Replace(start, length, text) => {
                if crate::switches::check_typed().is_some() {
                    eprintln!("typed: script range {text:?}");
                }
                if let Some(v) = view(cx) {
                    unsafe { replace_text(v as id, start, length, &text) };
                }
            }
            Step::Edit(action) => {
                let action: &'static str = match action.as_str() {
                    "undo" => "undo",
                    "redo" => "redo",
                    "paste" => "paste",
                    "cut" => "cut",
                    "copy" => "copy",
                    "selectAll" => "selectAll",
                    _ => continue,
                };
                let _ = shell.update_in(cx, |shell, window, _| crate::app::edit(shell, window, action));
            }
            Step::Layer(kind, rest) => {
                let _ = shell.update(cx, |shell, cx| {
                    let args = match kind.as_str() {
                        "error" => serde_json::json!({ "message": rest }),
                        "confirm" => serde_json::json!({ "title": rest, "body": "Questa azione non si può annullare." }),
                        _ => serde_json::json!({ "conversationId": rest }),
                    };
                    shell.sidebar_event(crate::sidebar::Event::Overlay(serde_json::json!({ "kind": kind, "args": args })), cx);
                    cx.notify();
                });
            }
            Step::Viewer => {
                let _ = shell.update(cx, |shell, cx| {
                    let image = serde_json::json!({ "id": "00000000-0000-4000-8000-000000000000", "name": "prova.png", "size": 1, "type": "image/png" });
                    shell.show_overlay(serde_json::json!({ "kind": "image", "args": { "images": [image], "index": 0 } }));
                    cx.notify();
                });
            }
            #[cfg(feature = "frame-probe")]
            Step::FrameCount(label) => {
                if let Some(sites) = gpui::frame_probe::take() {
                    let record = serde_json::json!({"v":1, "label":label, "sites":sites});
                    // stderr is shared with the helper. Submit the whole record in one write.
                    let line = format!("frame.count {record}\n");
                    unsafe { libc::write(libc::STDERR_FILENO, line.as_ptr().cast(), line.len()) };
                }
            }
            Step::Beliefs(label) => {
                // The tip in sight first: a check hooked on the beliefs line has read it by then.
                let tip = shell.update(cx, |shell, _| shell.tips.shown().map(|(k, t)| format!("{k} «{t}»"))).ok().flatten();
                eprintln!("tip {label}: {}", tip.as_deref().unwrap_or("none"));
                let beliefs = shell.update(cx, |shell, _| shell.surfaces.beliefs()).unwrap_or_default();
                eprintln!("beliefs {label}: {beliefs}");
            }
            Step::CoverForCheck => {
                if crate::shield::enabled() && crate::switches::shell_check().as_deref() == Some("1")
                    && let Some(v) = view(cx)
                {
                    unsafe {
                        let window: id = msg_send![v as id, window];
                        let _: () = msg_send![window, orderOut: nil];
                    }
                }
            }
            Step::Hide(hide) => unsafe {
                if crate::shield::enabled() { crate::shield::fail("script cannot hide or show the application"); }
                let app: id = msg_send![class!(NSApplication), sharedApplication];
                if hide {
                    let _: () = msg_send![app, hide: nil];
                } else {
                    let _: () = msg_send![app, unhideWithoutActivation];
                }
            },
            Step::Minimize(minimize) => {
                if crate::shield::enabled() { crate::shield::fail("script cannot minimize or restore the window"); }
                if let Some(v) = view(cx) {
                    unsafe {
                        let window: id = msg_send![v as id, window];
                        if minimize {
                            let _: () = msg_send![window, miniaturize: nil];
                        } else {
                            let _: () = msg_send![window, deminiaturize: nil];
                        }
                    }
                }
            }
            Step::Await(path) => {
                let start = std::time::Instant::now();
                while !std::path::Path::new(&path).exists() && start.elapsed() < Duration::from_secs(120) {
                    wait(cx, 50).await;
                }
                if !std::path::Path::new(&path).exists() { eprintln!("script: await timed out after 120 s: {path}"); }
            }
            Step::Place(dx, dy, ms) => {
                // From where the window is: AppKit's frames count up from the screen's bottom.
                let Some(v) = view(cx) else { continue };
                let from: NSPoint = unsafe {
                    let window: id = msg_send![v as id, window];
                    let frame: NSRect = msg_send![window, frame];
                    frame.origin
                };
                let steps = ((ms / 8.).ceil() as u32).max(1);
                // When it began and ended, for a check to set against what followed the window.
                eprintln!("place: by {dx} {dy} over {ms} ms, began at {:.0}", crate::timeline::native::epoch_ms());
                for i in 1..=steps {
                    let t = i as f64 / steps as f64;
                    if let Some(v) = view(cx) {
                        unsafe {
                            let window: id = msg_send![v as id, window];
                            let to = NSPoint::new(from.x + dx as f64 * t, from.y - dy as f64 * t);
                            let _: () = msg_send![window, setFrameOrigin: to];
                        }
                    }
                    if i < steps {
                        wait(cx, 8).await;
                    }
                }
                eprintln!("place: ended at {:.0}", crate::timeline::native::epoch_ms());
            }
            Step::Size(w, h) => {
                if let Some(v) = view(cx) {
                    unsafe {
                        let window: id = msg_send![v as id, window];
                        let frame: NSRect = msg_send![window, frame];
                        let top = frame.origin.y + frame.size.height;
                        let to = NSRect::new(NSPoint::new(frame.origin.x, top - h as f64), cocoa::foundation::NSSize::new(w as f64, h as f64));
                        let _: () = msg_send![window, setFrame: to display: true];
                    }
                }
            }
        }
    }
}

/// A mouse event at a point of the shell's window, sent to the window under it there: a
/// popover over the shell's (a menu) or the shell's own.
unsafe fn mouse(view: id, kind: u64, x: f32, y: f32) {
    unsafe { mouse_in(view, kind, x, y, false) }
}

/// The same, to the shell's own window whatever is over it (`own`): a drag stays with the
/// window that took its press, as AppKit's does.
unsafe fn mouse_in(view: id, kind: u64, x: f32, y: f32, own: bool) {
    unsafe {
        let window: id = msg_send![view, window];
        let frame: NSRect = msg_send![window, frame];
        let screen = NSPoint::new(frame.origin.x + x as f64, frame.origin.y + frame.size.height - y as f64);
        // The app's window highest under the point: a popover over the shell's (popover.rs), or
        // the shell's own.
        let mut target = window;
        let mut level: i64 = if own { i64::MAX } else { msg_send![window, level] };
        let app: id = msg_send![class!(NSApplication), sharedApplication];
        let windows: id = msg_send![app, windows];
        let count: usize = msg_send![windows, count];
        for i in 0..count {
            let other: id = msg_send![windows, objectAtIndex: i];
            let visible: bool = msg_send![other, isVisible];
            let other_level: i64 = msg_send![other, level];
            let r: NSRect = msg_send![other, frame];
            let inside = screen.x >= r.origin.x && screen.x < r.origin.x + r.size.width && screen.y >= r.origin.y && screen.y < r.origin.y + r.size.height;
            if visible && inside && other != window && other_level > level {
                target = other;
                level = other_level;
            }
        }
        // A popover hears the pointer's moves from its tracking area, not from the window
        // (GPUI's PopUp does not take them): one sent to it would be dropped, and a row of a
        // menu never lit by the script.
        if kind == MOVED && target != window {
            let _: () = msg_send![target, setAcceptsMouseMovedEvents: cocoa::base::YES];
        }
        let r: NSRect = msg_send![target, frame];
        let local = NSPoint::new(screen.x - r.origin.x, screen.y - r.origin.y);
        let number: i64 = msg_send![target, windowNumber];
        // The pointer gone from the window: what its tracking area gives its view.
        if kind == EXITED {
            let event: id = msg_send![class!(NSEvent), enterExitEventWithType: EXITED location: local modifierFlags: 0u64 timestamp: 0f64
                windowNumber: number context: nil eventNumber: 0i64 trackingNumber: 0i64 userData: std::ptr::null_mut::<c_void>()];
            let responder: id = msg_send![target, firstResponder];
            use std::sync::atomic::Ordering::Relaxed;
            SCRIPTING.store(true, Relaxed);
            let _: () = msg_send![responder, mouseExited: event];
            SCRIPTING.store(false, Relaxed);
            return;
        }
        let mut event: id = msg_send![class!(NSEvent), mouseEventWithType: kind location: local modifierFlags: 0u64 timestamp: 0f64
            windowNumber: number context: nil eventNumber: 0i64 clickCount: 1i64 pressure: 1f32];
        // An NSEvent made so says its button is the left one: the right's is set on its
        // CGEvent (kCGMouseEventButtonNumber) and read back.
        if kind == RIGHT_DOWN || kind == RIGHT_UP {
            let cg: *mut c_void = msg_send![event, CGEvent];
            let copy = CGEventCreateCopy(cg);
            CGEventSetIntegerValueField(copy, 3, 1);
            event = msg_send![class!(NSEvent), eventWithCGEvent: copy];
            CFRelease(copy);
        }
        send_event(target, event);
    }
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGEventCreateCopy(event: *mut c_void) -> *mut c_void;
    fn CGEventCreate(source: *const c_void) -> *mut c_void;
    fn CGEventSetType(event: *mut c_void, kind: u32);
    fn CGEventCreateScrollWheelEvent2(source: *const c_void, units: u32, count: u32, y: i32, x: i32, z: i32) -> *mut c_void;
    fn CGEventCreateKeyboardEvent(source: *mut c_void, code:u16, down:bool) -> *mut c_void;
    fn CGEventSetFlags(event: *mut c_void, flags: u64);
    fn CGEventSetIntegerValueField(event: *mut c_void, field: u32, value: i64);
    fn CGEventSetDoubleValueField(event: *mut c_void, field: u32, value: f64);
    fn CGEventSetLocation(event: *mut c_void, at: NSPoint);
    fn CFRelease(cf: *const c_void);
}
unsafe extern "C" {
    fn dlsym(handle: *mut c_void, symbol: *const u8) -> *mut c_void;
}

/// Physical E on this layout, optionally with Option. Create a Quartz keyboard event
/// for its layout translation and deliver it to this NSWindow alone.
unsafe fn physical_e(view:id, option:bool) {
    unsafe {
        let window:id = msg_send![view,window];
        let number:i64 = msg_send![window,windowNumber];
        for down in [true,false] {
            let cg = CGEventCreateKeyboardEvent(std::ptr::null_mut(),14,down);
            if cg.is_null() { return }
            CGEventSetFlags(cg, if option {1 << 19} else {0});
            CGEventSetIntegerValueField(cg,51,number);
            let event:id = msg_send![class!(NSEvent),eventWithCGEvent:cg];
            send_event(window,event);
            CFRelease(cg);
        }
    }
}

/// Two fingers' travel over a point: begun, moved, ended, in pixels.
unsafe fn wheel(view: id, x: f32, y: f32, dx: f32, dy: f32) {
    unsafe {
        let window: id = msg_send![view, window];
        let frame: NSRect = msg_send![window, frame];
        // CGEvent's places count from the top of the main display, not of the window's own.
        let screen_h: f64 = {
            let screens: id = msg_send![class!(NSScreen), screens];
            let screen: id = msg_send![screens, firstObject];
            let r: NSRect = msg_send![screen, frame];
            r.size.height
        };
        // CGEvent's places count from the top of the main screen.
        let at = NSPoint::new(frame.origin.x + x as f64, screen_h - (frame.origin.y + frame.size.height - y as f64));
        // kCGScrollWheelEventScrollPhase: began, changed, ended.
        for (phase, (ex, ey)) in [(1i64, (0., 0.)), (2, (dx, dy)), (4, (0., 0.))] {
            let event = CGEventCreateScrollWheelEvent2(std::ptr::null(), 0, 2, ey as i32, ex as i32, 0);
            if event.is_null() {
                continue;
            }
            CGEventSetFlags(event, 0);
            CGEventSetLocation(event, at);
            // The window it is for, and where in it (what NSEvent reads its location from), as
            // the bench's own: else the place is the screen's, off by the window's.
            let number: i64 = msg_send![window, windowNumber];
            CGEventSetIntegerValueField(event, 51, number);
            let set_location = dlsym(-2isize as *mut c_void, b"CGEventSetWindowLocation\0".as_ptr());
            if !set_location.is_null() {
                let set_location: extern "C" fn(*mut c_void, NSPoint) = std::mem::transmute(set_location);
                set_location(event, NSPoint::new(x as f64, y as f64));
            }
            CGEventSetIntegerValueField(event, 99, phase);
            let ns: id = msg_send![class!(NSEvent), eventWithCGEvent: event];
            if crate::shell::pano_measure::enabled() {
                let ns_phase: u64 = msg_send![ns, phase];
                let flags: u64 = msg_send![ns, modifierFlags];
                let precise: cocoa::base::BOOL = msg_send![ns, hasPreciseScrollingDeltas];
                let ns_dy: f64 = msg_send![ns, scrollingDeltaY];
                crate::shell::pano_measure::wheel("synthetic", serde_json::json!({"cg_phase":phase,"ns_phase":ns_phase,
                    "precise":precise != cocoa::base::NO,"dy":ns_dy,"command":flags & (1 << 20) != 0,"shift":flags & (1 << 17) != 0}));
            }
            send_event(window, ns);
            CFRelease(event);
        }
    }
}

/// A flick of two fingers as AppKit reports it, every 8 ms: began, `dy` spread over `ms` (the
/// fingers speeding up and slowing down), ended; then momentum began, deltas decaying from the
/// fingers' last speed (AppKit's deceleration, a time constant of about 325 ms) until under
/// half a point, and momentum ended. (phase, momentum phase, delta, wait after in ms.)
pub fn fling(dy: f32, ms: f32) -> Vec<(i64, i64, f32, u64)> {
    let frame = 8.;
    let n = ((ms / frame).round() as usize).max(2);
    // Faster towards the end, as a flick is: the release carries the speed.
    let curve = |i: usize| ((i as f32 + 1.) / n as f32).powf(1.5);
    let sum: f32 = (0..n).map(curve).sum();
    let mut out = vec![(1, 0, 0., 8)];
    let mut last = 0.;
    for i in 0..n {
        last = dy * curve(i) / sum;
        out.push((2, 0, last, 8));
    }
    out.push((4, 0, 0., 8));
    out.push((0, 1, last, 8));
    let decay = (-frame / 325f32).exp();
    let mut v = last * decay;
    while v.abs() >= 0.5 {
        out.push((0, 2, v, 8));
        v *= decay;
    }
    out.push((0, 3, 0., 0));
    out
}

/// One scroll event of a gesture: its phase (kCGScrollWheelEventScrollPhase) and momentum
/// phase (kCGScrollWheelEventMomentumPhase), a delta in points (positive: the content moves
/// down, towards the top), at a point of the window.
unsafe fn scroll_event(view: id, x: f32, y: f32, dy: f32, phase: i64, momentum: i64) {
    unsafe {
        let window: id = msg_send![view, window];
        let event = CGEventCreateScrollWheelEvent2(std::ptr::null(), 0, 2, dy.round() as i32, 0, 0);
        if event.is_null() {
            return;
        }
        CGEventSetFlags(event, 0);
        // Continuous (a trackpad's), its deltas exact.
        CGEventSetIntegerValueField(event, 88, 1);
        CGEventSetIntegerValueField(event, 99, phase);
        // AppKit lets a made momentum event go wherever it is sent; the shell reads what comes
        // after the fingers' end as their momentum (GPUI gives both as moves), so it goes as an
        // event of no phase, as a precise wheel's.
        let _ = momentum;
        for field in [93, 96] {
            CGEventSetDoubleValueField(event, field, dy as f64);
        }
        let number: i64 = msg_send![window, windowNumber];
        CGEventSetIntegerValueField(event, 51, number);
        let set_location = dlsym(-2isize as *mut c_void, b"CGEventSetWindowLocation\0".as_ptr());
        if !set_location.is_null() {
            let set_location: extern "C" fn(*mut c_void, NSPoint) = std::mem::transmute(set_location);
            set_location(event, NSPoint::new(x as f64, y as f64));
        }
        let ns: id = msg_send![class!(NSEvent), eventWithCGEvent: event];
        // Through the application, as the system's own: a window handed a momentum event
        // directly lets it go.
        use std::sync::atomic::Ordering::Relaxed;
        SCRIPTING.store(true, Relaxed);
        let app: id = msg_send![class!(NSApplication), sharedApplication];
        let _: () = msg_send![app, sendEvent: ns];
        SCRIPTING.store(false, Relaxed);
        let _ = window;
        CFRelease(event);
    }
}

/// One step of a pinch, as the trackpad's magnify (a kCGSEventGesture whose IOHID type is zoom,
/// what NSEvent reads a magnify from; remote.mm `magnify` makes the same for the page): its phase
/// as a CGEvent's (began 1, changed 2, ended 4), at a point of the window, through the application,
/// where its local monitors hear events.
unsafe fn magnify_event(view: id, x: f32, y: f32, phase: i64, magnification: f64) {
    unsafe {
        let window: id = msg_send![view, window];
        let event = CGEventCreate(std::ptr::null());
        if event.is_null() {
            return;
        }
        CGEventSetType(event, 29);
        CGEventSetIntegerValueField(event, 110, 8);
        CGEventSetDoubleValueField(event, 113, magnification);
        CGEventSetIntegerValueField(event, 132, phase);
        let number: i64 = msg_send![window, windowNumber];
        CGEventSetIntegerValueField(event, 51, number);
        let set_location = dlsym(-2isize as *mut c_void, b"CGEventSetWindowLocation\0".as_ptr());
        if !set_location.is_null() {
            let set_location: extern "C" fn(*mut c_void, NSPoint) = std::mem::transmute(set_location);
            set_location(event, NSPoint::new(x as f64, y as f64));
        }
        let ns: id = msg_send![class!(NSEvent), eventWithCGEvent: event];
        use std::sync::atomic::Ordering::Relaxed;
        SCRIPTING.store(true, Relaxed);
        let app: id = msg_send![class!(NSApplication), sharedApplication];
        let _: () = msg_send![app, sendEvent: ns];
        SCRIPTING.store(false, Relaxed);
        CFRelease(event);
    }
}

/// Text committed through the view's own text input (`insertText:replacementRange:`), as an
/// input method commits it.
/// A range as AppKit's text input takes it.
#[repr(C)]
struct TextRange {
    location: u64,
    length: u64,
}
unsafe impl objc::Encode for TextRange {
    fn encode() -> objc::Encoding {
        unsafe { objc::Encoding::from_str("{_NSRange=QQ}") }
    }
}

/// Marked text on the window's text input, as an input method sets it: its selection at its end,
/// no range to replace.
unsafe fn mark_text(view: id, text: &str) {
    unsafe {
        let string: id = msg_send![class!(NSString), stringWithUTF8String: format!("{text}\0").as_ptr()];
        let length: u64 = msg_send![string, length];
        use std::sync::atomic::Ordering::Relaxed;
        SCRIPTING.store(true, Relaxed);
        let _: () = msg_send![view, setMarkedText: string selectedRange: TextRange { location: length, length: 0 } replacementRange: TextRange { location: u64::MAX >> 1, length: 0 }];
        SCRIPTING.store(false, Relaxed);
    }
}

/// Text inserted over a range of the field, as an accent held down or a correction gives it.
unsafe fn replace_text(view: id, start: usize, length: usize, text: &str) {
    unsafe {
        let string: id = msg_send![class!(NSString), stringWithUTF8String: format!("{text}\0").as_ptr()];
        use std::sync::atomic::Ordering::Relaxed;
        SCRIPTING.store(true, Relaxed);
        let _: () = msg_send![view, insertText: string replacementRange: TextRange { location: start as u64, length: length as u64 }];
        SCRIPTING.store(false, Relaxed);
    }
}

/// One flagsChanged for the left Command key, delivered to this NSWindow in this process.
unsafe fn command_flag(view: id, down: bool) {
    unsafe {
        let window: id = msg_send![view, window];
        let number: i64 = msg_send![window, windowNumber];
        let empty: id = msg_send![class!(NSString), string];
        let flags: u64 = if down { 1 << 20 } else { 0 };
        let event: id = msg_send![class!(NSEvent), keyEventWithType: 12u64 location: NSPoint::new(0.,0.) modifierFlags: flags timestamp: 0f64
            windowNumber: number context: nil characters: empty charactersIgnoringModifiers: empty isARepeat: false keyCode: 55u16];
        send_event(window, event);
    }
}

/// One key-down with its character, through the window and AppKit's text input.
unsafe fn type_key(view: id, c: char) {
    const LETTERS: &str = "asdfhgzxcv\0bqweryt123465=97-80]ou[ip\0lj'k;\\,/nm.";
    let code: u16 = match c {
        ' ' => 49,
        c => LETTERS.chars().position(|l| l == c.to_ascii_lowercase()).map_or(0, |p| p as u16),
    };
    let flags: u64 = if c.is_ascii_uppercase() { 1 << 17 } else { 0 };
    unsafe {
        let window: id = msg_send![view, window];
        let number: i64 = msg_send![window, windowNumber];
        let text = c.to_string();
        let chars: id = msg_send![class!(NSString), stringWithUTF8String: format!("{text}\0").as_ptr()];
        let lower: id = msg_send![class!(NSString), stringWithUTF8String: format!("{}\0", text.to_lowercase()).as_ptr()];
        let event: id = msg_send![class!(NSEvent), keyEventWithType: KEY_DOWN location: NSPoint::new(0., 0.) modifierFlags: flags timestamp: 0f64
            windowNumber: number context: nil characters: chars charactersIgnoringModifiers: lower isARepeat: false keyCode: code];
        send_event(window, event);
    }
}

unsafe fn insert_text(view: id, text: &str) {
    #[repr(C)]
    struct NSRange {
        location: u64,
        length: u64,
    }
    unsafe impl objc::Encode for NSRange {
        fn encode() -> objc::Encoding {
            unsafe { objc::Encoding::from_str("{_NSRange=QQ}") }
        }
    }
    unsafe {
        let string: id = msg_send![class!(NSString), stringWithUTF8String: format!("{text}\0").as_ptr()];
        use std::sync::atomic::Ordering::Relaxed;
        SCRIPTING.store(true, Relaxed);
        let _: () = msg_send![view, insertText: string replacementRange: NSRange { location: u64::MAX >> 1, length: 0 }];
        SCRIPTING.store(false, Relaxed);
    }
}

/// A key, as the keyboard gives it, with its modifiers before it (`ctrl-alt-cmd-right`).
unsafe fn key(view: id, name: &str) {
    let (mods, name) = name.rsplit_once('-').unwrap_or(("", name));
    let mut flags: u64 = 0;
    for m in mods.split('-').filter(|m| !m.is_empty()) {
        flags |= match m {
            "shift" => 1 << 17,
            "ctrl" => 1 << 18,
            "alt" => 1 << 19,
            "cmd" => 1 << 20,
            _ => 0,
        };
    }
    let (code, character): (u16, u32) = match name {
        "down" => (125, 0xF701),
        "up" => (126, 0xF700),
        "left" => (123, 0xF702),
        "right" => (124, 0xF703),
        "enter" => (36, 13),
        "tab" => (48, 9),
        "escape" => (53, 27),
        "backspace" => (51, 0x7F),
        "a" => (0, 'a' as u32),
        "v" => (9, 'v' as u32),
        "x" => (7, 'x' as u32),
        "z" => (6, 'z' as u32),
        "b" => (11, 'b' as u32),
        "c" => (8, 'c' as u32),
        "f" => (3, 'f' as u32),
        "n" => (45, 'n' as u32),
        "u" => (32, 'u' as u32),
        "w" => (13, 'w' as u32),
        "k" => (40, 'k' as u32),
        // ⌘Q: a check's window quits as the person's does (scripts/connect/app-check.mjs).
        "q" => (12, 'q' as u32),
        "0" => (29, '0' as u32),
        "=" => (24, '=' as u32),
        "," => (43, ',' as u32),
        _ => return,
    };
    // The arrows are the keypad's and function keys, as AppKit flags them.
    if (123..=126).contains(&code) {
        flags |= 1 << 21 | 1 << 23;
    }
    unsafe {
        let window: id = msg_send![view, window];
        let number: i64 = msg_send![window, windowNumber];
        let text = char::from_u32(character).unwrap_or(' ').to_string();
        let chars: id = msg_send![class!(NSString), stringWithUTF8String: format!("{text}\0").as_ptr()];
        let event: id = msg_send![class!(NSEvent), keyEventWithType: KEY_DOWN location: NSPoint::new(0., 0.) modifierFlags: flags timestamp: 0f64
            windowNumber: number context: nil characters: chars charactersIgnoringModifiers: chars isARepeat: false keyCode: code];
        let _: () = msg_send![window, sendEvent: event];
    }
}

fn side_timeline_line(drawn: Option<(&str, crate::timeline::layout::Rect)>) -> String {
    match drawn {
        Some((chat, r)) => format!("side timeline {chat} {:.0}..{:.0}", r.x, r.x + r.w),
        None => "side timeline -".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_scene_can_select_a_live_browser_tab_by_its_drawn_action() {
        let action = "browser.panel-tab:tab@pin/owner/browser/row#1:3:5:page:2:1:1:8";
        assert!(check_tab_action(action, false, false, true));
        assert!(!check_tab_action(action, true, true, false));
        assert!(check_tab_action("panel-tab:tab@pin/owner/media#2:5", false, true, false));
        assert!(!check_tab_action("browser.close:tab@pin/owner/browser/row", false, false, true));
    }

    #[test]
    fn side_timeline_names_only_a_drawn_conversation() {
        assert_eq!(side_timeline_line(None), "side timeline -");
        let r = crate::timeline::layout::Rect { x: 103.4, w: 481.4, ..Default::default() };
        assert_eq!(side_timeline_line(Some(("child", r))), "side timeline child 103..585");
    }

    #[test]
    fn steps_read_as_written() {
        let steps = parse("wait 10; move 1 2; rdown 3 4; key down; nonsense; size 1200 800; minimize; restore; say after the divider");
        assert_eq!(
            steps,
            vec![Step::Wait(10), Step::Mouse(MOVED, 1., 2.), Step::Mouse(RIGHT_DOWN, 3., 4.), Step::Key("down".into()), Step::Size(1200., 800.), Step::Minimize(true), Step::Minimize(false), Step::Say("after the divider".into())]
        );
        // A window-wide layer by its kind, with the chat it is on or the words it says.
        assert_eq!(parse("layer search; layer rename c-1; layer error two words; layer"), vec![
            Step::Layer("search".into(), String::new()), Step::Layer("rename".into(), "c-1".into()), Step::Layer("error".into(), "two words".into())]);
        assert_eq!(parse("double-command; press-now r; p3-sample x; p3-hit x; p3-browse b"), vec![Step::P3Command, Step::Press("r".into(),0), Step::P3Sample("x".into()), Step::P3Hit("x".into()), Step::P3Browse("b".into())]);
        assert_eq!(parse("p3-read prima; p3-read dopo"), vec![Step::P3Reading("prima".into()), Step::P3Reading("dopo".into())]);
        // The sidebar scene's: the pointer left on a row, and where everything was drawn.
        assert_eq!(parse("hover chat:a; geometry /tmp/g.json; hover"), vec![Step::Hover("chat:a".into()), Step::Geometry("/tmp/g.json".into())]);
        assert_eq!(parse("walk next; walk previous; walk around; view activity"), vec![Step::Walk(1.), Step::Walk(-1.), Step::View("activity".into())]);
        // «Per dopo»'s stop, and a menu row hovered without a press (its submenu opens).
        assert_eq!(parse("view later; c3-hover 2; c3-hover x"), vec![Step::View("later".into()), Step::ContinuityHover(2)]);
        assert_eq!(parse("turn end c-1; turn stop c-1; turn start c-2"), vec![Step::Turn("end".into(), "c-1".into()), Step::Turn("start".into(), "c-2".into())]);
        // The window moved at once or over a while, after a check's file says so.
        assert_eq!(parse("await /tmp/go; place 10 -20; glide 300 120 600"), vec![Step::Await("/tmp/go".into()), Step::Place(10., -20., 0.), Step::Place(300., 120., 600.)]);
        // A pinch: where, each step's magnification, how many steps; held to what a hand gives.
        assert_eq!(parse("pinch 400 300 0.02 10; pinch 1 2 -3 999; pinch 1 2; pinch 400 300 0.02 4 100 300"), vec![
            Step::Pinch(400., 300., 0.02, 10, 400., 300.), Step::Pinch(1., 2., -0.5, 200, 1., 2.), Step::Pinch(400., 300., 0.02, 4, 100., 300.)]);
    }
}

/// For `measure`: the page's timeline scrolled by script at 1,600 px/s, up then down, for `{MS}`
/// ms, and its animation frames' intervals (as .test-data/visivi/probe.mjs measured them).
const MEASURE_PAGE: &str = r#"new Promise((done) => {
  const s = document.querySelector(".chat-scroll");
  if (!s) return done("no timeline");
  const MS = {MS}, v = 1.6, top = s.scrollTop, d = [];
  let last = 0, start = 0;
  const step = (t) => {
    d.push(t - last); last = t;
    const el = t - start;
    if (el < MS) {
      s.scrollTop = el < MS / 2 ? top - v * el : top - v * (MS / 2) + v * (el - MS / 2);
      requestAnimationFrame(step);
      return;
    }
    d.shift(); d.sort((a, b) => a - b);
    const q = (p) => d[Math.min(d.length - 1, Math.floor(p * d.length))];
    const g = globalThis.__cadregaVisualGate;
    done(JSON.stringify({ frames: d.length, fps: Math.round(d.length / (MS / 1000)), p50: +q(0.5).toFixed(1), p99: +q(0.99).toFixed(1), max: +d[d.length - 1].toFixed(1), over12_5: d.filter((x) => x > 12.5).length, live: g ? g.size : 0, holds: g ? g.stats.holds : 0 }));
  };
  requestAnimationFrame((t) => { last = t; start = t; requestAnimationFrame(step); });
})"#;

/// What a page says of its keyboard and its selection, for `say` (in the page's own world).
const SAY_PAGE: &str = r#"(() => {
  const a = document.activeElement, s = getSelection();
  let at = "";
  if (a && (a.tagName === "TEXTAREA" || a.tagName === "INPUT")) at = ` [${a.selectionStart},${a.selectionEnd}] of ${a.value.length} ${JSON.stringify(a.value.slice(0, 40))}`;
  else if (s && s.rangeCount && a && a.isContentEditable && a.contains(s.anchorNode)) at = ` caret ${s.anchorOffset}${s.isCollapsed ? "" : "…" + s.focusOffset}`;
  const name = a ? a.tagName.toLowerCase() + (typeof a.className === "string" && a.className ? "." + a.className.trim().split(/\s+/)[0] : "") : "-";
  const text = s ? s.toString() : "";
  // What is open of the page's folds and menus: a press on one changes it.
  const folds = document.querySelectorAll("[aria-expanded]");
  const open = document.querySelectorAll('[aria-expanded="true"]').length;
  // The pages an agent showed that are in view: live (L), held over their still (H), loading (l),
  // their still (S), or nothing (0); for the widget checks.
  const shows = [...document.querySelectorAll(".visual-frame")].filter((f) => { const r = f.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.height > 0; }).map((f) => {
    const live = f.dataset.live, img = f.querySelector("img.visual-still");
    return live === "ready" ? "L" : live === "held" ? "H" : live === "loading" ? (img && img.complete && img.naturalWidth ? "S" : "l") : img && img.complete && img.naturalWidth ? "S" : "0";
  }).join("");
  // The lines over pages given up, in view.
  const lines = [...document.querySelectorAll(".visual-stuck")].map((l) => l.textContent);
  const g = globalThis.__cadregaVisualGate, gate = g ? `, gate live ${g.size} pins ${g.pins} mounts ${g.stats.mounts} woken ${g.stats.woken ?? 0} stuck ${g.stats.stuck ?? 0} lost ${g.stats.lost ?? 0} holds ${g.stats.holds} focus ${g.stats.focus ?? 0} taken ${g.stats.taken ?? 0}${lines.length ? ` lines ${JSON.stringify(lines)}` : ""}` : "";
  return `${document.hasFocus() ? "has focus" : "no focus"}, active ${name}${at}, selection ${text.length} ${JSON.stringify(text.slice(0, 32))}, open ${open} of ${folds.length}, laid ${innerWidth}x${innerHeight}${shows ? `, visuals ${shows}` : ""}${gate}`;
})()"#;

pub(crate) fn t1_enabled() -> bool {
    crate::shield::enabled() && crate::switches::shell_check().as_deref() == Some("1") && std::env::var("CADREGA_CHECK_T1_PAGES").as_deref()==Ok("1")
}

pub(crate) fn t3_pages_enabled() -> bool {
    crate::shield::enabled() && crate::switches::shell_check().as_deref() == Some("1")
        && std::env::var("CADREGA_CHECK_T3_PAGES").as_deref() == Ok("1")
}

pub(crate) fn t4_bot_pages_enabled() -> bool {
    crate::shield::enabled()
        && std::env::var("CADREGA_SHELL_CHECK").as_deref() == Ok("1")
        && std::env::var("CADREGA_CHECK_T4_BOT_PAGES").as_deref() == Ok("1")
}

pub(crate) fn t4_work_pages_enabled() -> bool {
    crate::shield::enabled()
        && std::env::var("CADREGA_SHELL_CHECK").as_deref() == Ok("1")
        && std::env::var("CADREGA_CHECK_T4_WORK_PAGES").as_deref() == Ok("1")
}

fn check_tab_action(key: &str, media: bool, panels: bool, browser: bool) -> bool {
    (media && key.starts_with("media-fold:tab@"))
        || ((panels || browser) && key.starts_with("panel-tab:tab@"))
        || (browser && key.starts_with("browser.panel-tab:tab@"))
}

fn p4_enabled() -> bool {
    crate::shield::enabled() && std::env::var("CADREGA_CHECK_P4_MEDIA").as_deref() == Ok("1")
}

fn p3_file(label: &str, purpose: &str) -> Option<std::path::PathBuf> {
    if label.is_empty() || label.len() > 80 || !label.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-') { return None; }
    let root = std::path::PathBuf::from(std::env::var_os("CADREGA_DATA_DIR")?);
    Some(root.join(format!("p3-{purpose}-{label}.json")))
}

#[derive(serde::Serialize, serde::Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct BotPageTarget {
    page: String,
    life: u64,
    wire: u64,
    exposure: u64,
}

#[derive(serde::Serialize, serde::Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct WorkPageTarget {
    page: String,
    life: u64,
    wire: u64,
    exposure: u64,
    navigation: u64,
    overlay: u64,
    band: Option<u64>,
}

impl crate::shell::Shell {
    /// Centre of the front Bot's pill, once the window can open its panel with a click.
    fn check_bot_pill(&self) -> Option<(f32, f32)> {
        if !t4_bot_pages_enabled() || self.bot_open() || self.modal() || self.pano_showing()
            || self.pending_chat().is_some() || self.switch.is_some() || !self.remote_bot_profile(self.current.chat()?) { return None; }
        let [x, y, w, h, _] = self.bot_pill_hole(&self.current, 0.)?;
        (w > 0. && h > 0.).then_some((x + w / 2., y + h / 2.))
    }

    fn check_bot_target(&self) -> Option<BotPageTarget> {
        if !t4_bot_pages_enabled() || self.pano_showing() || self.pending_chat().is_some() || self.switch.is_some() { return None; }
        let (page, exposure) = if let Some((page, visit)) = self.exposed_bot_form() {
            (page.to_owned(), visit)
        } else {
            if self.modal() || !self.remote_bot_profile(self.current.chat()?) || !self.bot_open() { return None; }
            let page = crate::bot::panel_page(&self.current);
            self.surfaces.page(&page).filter(|p| p.ready && p.placed)?;
            (page, self.computers.panel_exposure + 1)
        };
        Some(BotPageTarget { life: self.surfaces.generation(&page)?, wire: self.helper.generation(&page)?, page, exposure })
    }
    fn check_work_target(&self, page: &str) -> Option<WorkPageTarget> {
        if !t4_work_pages_enabled() { return None; }
        let surface = self.surfaces.page(page).filter(|p| p.ready && p.placed)?;
        if self.surfaces.placed(page)?.opacity <= 0. { return None; }
        let exposure = if let Some(shown) = self.reference_exposed(page) {
            self.references.exposure_for(page, &shown)?
        } else if self.panel.summary.page_rect().is_some() && self.summary_page() == page {
            self.remote_panel_context(page).get("exposure")?.as_u64()?
        } else { return None };
        Some(WorkPageTarget {
            page: page.into(), life: surface.generation, wire: self.helper.generation(page)?, exposure,
            navigation: self.references.navigation, overlay: self.overlay_layer, band: self.surfaces.told_band_generation(page),
        })
    }

    fn sample_work_pages(&self, label: &str) -> serde_json::Value {
        let parent = self.current.paired().map_or_else(|| self.column_surface(&self.current), crate::computer_helpers::page_of);
        let mut pages = std::collections::BTreeSet::from([parent, crate::side::SIDE_COMPOSER.to_owned()]);
        if let Some(job) = self.exposed_job() {
            pages.insert(job.target_surface());
        }
        if self.panel.summary.page_rect().is_some() { pages.insert(self.summary_page()); }
        let mut sampled = serde_json::Map::new();
        for page in pages {
            let Some(target) = self.check_work_target(&page) else { continue };
            self.helper.send(&crate::protocol::ToHelper::CheckWorkPage { id: page.clone(), label: label.into() });
            sampled.insert(page, serde_json::json!(target));
        }
        sampled.into()
    }
    /// Shield evidence from placement, independent of automatic read dispatch and its history.
    pub(crate) fn audit_placed_chat(&self, place: crate::model::ChatPlace<'_>, cx: &gpui::App) {
        use crate::model::ChatPlace;
        if !crate::shield::enabled() || self.pano_is_open() || self.modal() || self.remote_tab_covers(&self.current)
            || (place == ChatPlace::Card && !self.floating_expanded()) { return; }
        let key = match place {
            ChatPlace::Side { conversation, .. } => crate::front::ChatKey::here(conversation),
            _ => self.current.chat().cloned(),
        };
        let Some(key) = key else { return };
        let timeline = if matches!(place, ChatPlace::Side { .. }) { self.side.timeline() }
            else { self.timeline_of(&key).map(|(t, _)| t.clone()) };
        if !timeline.is_some_and(|t| t.read(cx).drawn_front().is_some_and(|(id, r)| id == key.id() && r.w > 0. && r.h > 0.)) { return; }
        thread_local! { static DRAWN: std::cell::RefCell<std::collections::HashSet<crate::front::ChatKey>> = Default::default(); }
        DRAWN.with(|drawn| {
            if drawn.borrow_mut().insert(key.clone()) { eprintln!("c3.present {}", key.text()); }
        });
    }

    fn p3_sample(&self, label: &str, window: &gpui::Window, cx:&gpui::App) {
        let page = self.keyboard_surface(&self.current);
        let placed = self.sidebar.placed.borrow();
        let open = self.pano_is_open();
        let chips: Vec<_> = self.drawn_spaces().iter()
            .filter(|f| open && placed.contains_key(&format!("pano.space:{f}")))
            .map(|f| f.text()).collect();
        let hit = open && placed.contains_key(&format!("pano.window:{}:{}", self.current, crate::model::CHAT_TAB));
        let mut rows:Vec<_> = placed.keys().filter_map(|k| k.strip_prefix("chat:")).collect();
        rows.sort_unstable();
        let blocked:Vec<_> = self.spaces.iter().filter(|s| !self.may_come_in(s)).map(crate::front::Front::text).collect();
        let mut record = serde_json::json!({"label":label, "front":self.current.text(), "open":open, "settings":self.settings.is_some(),
            "rows":rows,"bar":placed.contains_key("pano-new"),"blocked":blocked,"pending":self.pending_chat().as_ref().map(crate::front::Front::text),
            "listed":self.paired_entries().iter().map(|c| c.pin.as_str()).collect::<Vec<_>>(),
            "drafts":self.drafts.iter().map(|d|&d.id).collect::<Vec<_>>(),
            "chips":chips, "catalog":self.catalog_sample(), "window":hit, "keyboard":self.surfaces.focused, "focus":self.surface_focus.is_focused(window),
            "page":page, "generation":self.surfaces.generation(&page)});
        if label.starts_with("c3-") {
            record["continuity"] = serde_json::json!({
                "stable": self.switch.is_none() && self.pending_chat().is_none() && !self.chrome_motion.moving(),
                "order": self.order.iter().map(|k| k.text()).collect::<Vec<_>>(),
                "archivedHeader": placed.contains_key(&format!("archived:{}", self.current.text()))
                    .then(|| self.paired_header_words(&self.current)).flatten().map(|(_, subtitle)| subtitle),
                "pending": self.broker.as_ref().map_or(0, |b| b.pending_writes()),
                "island": self.notch.elsewhere, "notice": self.sidebar.notice.as_ref().map(|(_, message)| message), "menu": self.sidebar.menu.open_key(),
                "computers": self.paired_entries().iter().map(|e| serde_json::json!({
                    "generation":e.generation, "live":e.live, "pin":e.pin.as_str(), "sessionSince":e.status.access.since,
                    "archived":e.archived,"pinned":e.pinned,
                    "marks":e.rows.iter().map(|c| (&c.id, [c.outcome,c.seen])).collect::<std::collections::HashMap<_,_>>()
                })).collect::<Vec<_>>(),
            });
        }
        if label.starts_with("t2-") { record["t2"]=self.t2_sidebar(); }
        if label.starts_with("t3-") {
            record["t3"] = self.t3_browser();
            if t3_pages_enabled() && !record["t3"].is_null() {
                let browser = self.front_tab().filter(|id| crate::remote_tab::is_browser(id));
                let activity = self.panel.summary.is_open().then(|| self.summary_page());
                let mut pages = serde_json::Map::new();
                for (kind, id) in [("composer", Some(page.clone())), ("browser", browser), ("activity", activity)] {
                    let Some(id) = id else { continue };
                    if self.surfaces.is_ready(&id) && self.surfaces.placed(&id).is_some()
                        && let Some(wire) = self.helper.generation(&id)
                    {
                        pages.insert(kind.into(), serde_json::json!(format!("{id}#{wire}")));
                        self.helper.send(&crate::protocol::ToHelper::CheckBrowserPage { id, label: label.into() });
                    }
                }
                record["t3"]["pages"] = pages.into();
            }
        }
        if label.starts_with("t4-") && crate::shield::enabled() {
            let mut bots = Vec::new();
            let model = self.model.as_ref();
            let pinned = model.and_then(|m| m.sidebar.as_ref()).map(|s| s.pinned.as_slice()).unwrap_or_default();
            let chats = model.map(|m| m.state.conversations.as_slice()).unwrap_or_default();
            for bot in crate::rail::listed(chats,pinned,self.paired_entries(),&self.sidebar.computers) {
                let key = bot.key.text();
                let anchor = ["bot", "rail"].into_iter().map(|k| format!("{k}:{key}")).find(|k| placed.contains_key(k));
                bots.push(serde_json::json!({"key":key,"anchor":anchor,"confirmed":bot.confirmed,"pinned":bot.pinned,
                    "running":bot.confirmed && bot.chat.run_id.as_deref().is_some_and(|id| !id.is_empty()),
                    "shape":bot.chat.bot.as_ref().map(|b| crate::kit::faces::shape(&b.shape)),
                    "color":bot.chat.bot.as_ref().map(|b| crate::kit::faces::color(&b.color)),
                    "selected":self.current.chat()==Some(&bot.key)}));
            }
            let panel = self.current.chat().and_then(|key| self.sidebar.computers.panel(key).map(|p| {
                serde_json::json!({"owner":key.text(),"selected":p.selected().and_then(|k| k.name(key)),"open":p.open,"full":p.full})
            }));
            let job = self.exposed_job().map(|binding| {
                let page = binding.target_surface();
                let reader = if binding.target.computer().is_here() {
                    self.side.timeline().filter(|_| self.side.chat == binding.target.id()).map(|lens| {
                        if lens.read(cx).connected() { "connected" } else { "connecting" }
                    })
                } else {
                    use crate::paired::ReaderLease;
                    self.paired.side.as_ref().filter(|side| side.child == binding.target).map(|side| match side.reader.lease {
                        ReaderLease::Asked(_) => "asked", ReaderLease::Granted(_) => "granted",
                        ReaderLease::Refused(_) => "refused", ReaderLease::Ended => "ended", ReaderLease::Suspended => "suspended",
                    })
                };
                serde_json::json!({"owner":binding.owner.text(),"target":binding.target.text(),"tab":binding.relation.name(&binding.owner),
                    "exposure":binding.exposure,"page":page,"wire":self.helper.generation(&page),"reader":reader,
                    "band":self.band_number(&binding.target),"painted":self.surfaces.band_painted(&page),
                    "keyboard":self.surfaces.focused.as_deref()==Some(page.as_str())})
            });
            record["t4"] = serde_json::json!({"bots":bots,"form":self.bot_visit_observation(),"panel":panel,
                "register":self.computers.jobs.observation(),"job":job,"references":self.references.observation()});
            if t4_bot_pages_enabled() {
                // A scene can picture the reply once this Bot's visible transcript has painted its outcome.
                let transcript = crate::bot::chat_page(&self.current);
                if self.bot_transcript_shown(&transcript) {
                    record["t4"]["botPaintedOutcome"] = self.surfaces.said(&transcript).presented_outcome.into();
                }
                record["t4"]["add"] = serde_json::json!(placed.keys().filter(|anchor| anchor.starts_with("bot-new:")
                    || matches!(anchor.as_str(), "tip:bots-new" | "tip:rail-add")).collect::<Vec<_>>());
                if self.check_bot_pill().is_some() {
                    record["t4"]["botPill"] = format!("bot-pill:{}", self.current).into();
                }
                if let Some(target) = self.check_bot_target() {
                    self.helper.send(&crate::protocol::ToHelper::CheckBotPage { id: target.page.clone(), label: label.into() });
                    let focused = self.surfaces.focused.as_deref() == Some(target.page.as_str());
                    record["t4"]["fieldReady"] = (focused && self.surfaces.text.selection().is_some()).into();
                    record["t4"]["composing"] = (focused && self.surfaces.text.composing()).into();
                    if label.ends_with("-seconda-riga") && let Some(owner) = self.current.chat() {
                        record["t4"]["jobTargets"] = self.observed_job_targets(owner);
                    }
                    record["t4"]["botPage"] = serde_json::json!(target);
                }
            }
            if t4_work_pages_enabled() {
                record["t4"]["workPages"] = self.sample_work_pages(label);
                if label.starts_with("t4-riferimenti-") {
                    record["t4"]["reach"] = serde_json::json!(self.paired_entries().iter().take(64).map(|entry|
                        serde_json::json!({"pin":entry.pin.as_str(), "live":entry.live,
                            "unreachable":entry.status.reach.state == crate::broker::protocol::ReachState::Unreachable})
                    ).collect::<Vec<_>>());
                }
                if let Some(page) = self.surfaces.focused.as_deref()
                    && record["t4"]["workPages"].get(page).is_some() {
                    record["t4"]["workField"] = serde_json::json!({"page":page,
                        "ready":self.surfaces.text.selection().is_some(), "composing":self.surfaces.text.composing()});
                }
            }
        }
        if t1_enabled() && let Some(owner) = self.remote_owner(&self.current) {
            let panel = self.sidebar.computers.panel(owner).unwrap_or_default();
            // `selected` is the PAGE of the tab in front, as the scenes address it (its life, its
            // wire); `selectedTab` the tab's own name, which differs for a subagent's tab only.
            // Of the panel AS SHOWN (`window_panel`): what is kept may hold a lane no longer this
            // chat's, and leaves its Computer's browser pages out.
            let shown_panel = self.window_panel(owner);
            let selected = shown_panel.selected().and_then(|kind| kind.surface_name(owner));
            let selected_tab = shown_panel.selected().and_then(|kind| kind.name(owner));
            let execution = shown_panel.selected().and_then(|kind| kind.lane());
            let summary = self.panel.summary.is_open().then(||self.summary_page());
            let side = self.paired.side.as_ref();
            let reader = |r:&crate::paired::Reader| r.entity.as_ref().map(|e| {
                let native=e.read(cx);
                let jobs = native.feed.iter().flat_map(|feed| &feed.timeline.executions).filter_map(|e| Some((e["id"].as_str()?, e["status"].as_str()?))).collect::<std::collections::BTreeMap<_,_>>();
                serde_json::json!({"serial":native.serial,"chat":native.subscribed_chat(),"jobs":jobs})
            });
            let pages = [Some(page.clone()),selected.clone(),summary.clone()].into_iter().flatten().map(|name| {
                let fact=serde_json::json!({"life":self.surfaces.generation(&name),"wire":self.helper.generation(&name)});
                (name,fact)
            }).collect::<serde_json::Map<String,serde_json::Value>>();
            let tab_actions = panel.tabs.iter().filter_map(|tab| {
                let name = tab.name(owner)?;
                let action = self.tab_target(&self.current, &name)?.control_id("panel-tab");
                Some((name, action))
            }).collect::<std::collections::BTreeMap<_,_>>();
            let boxes = self.column.rested.iter().map(|(key,r)|serde_json::json!({"front":key.text(),"rect":[r.x,r.y,r.w,r.h]})).collect::<Vec<_>>();
            record["panel"]=serde_json::json!({"owner":owner.id(),"shown":shown_panel.open,"full":shown_panel.full,"tabs":panel.tabs,"pinned":panel.summary_pinned,
                "selected":selected,"selectedTab":selected_tab,"tabActions":tab_actions,"execution":execution,"exposure":self.computers.panel_exposure+1,"popover":summary,"boxes":boxes,
                "child":side.map(|s|s.child.id()),"pages":pages,"mainReader":self.current.paired().and_then(|p|self.paired.readers.get(p)).and_then(reader),"sideReader":side.and_then(|s| reader(&s.reader)),"notice":self.sidebar.notice.as_ref().map(|(_,m)|m)});
            let mut shown=vec![page.clone()];
            if let Some(tab)=selected.filter(|tab|crate::remote_tab::is_page(tab)) {shown.push(tab);}
            if let Some(pop)=summary {shown.push(pop);}
            for id in shown {
                if self.surfaces.is_ready(&id) && self.surfaces.placed(&id).is_some() {
                    self.helper.send(&crate::protocol::ToHelper::CheckRemotePage {id,label:label.into()});
                }
            }
        }
        if p4_enabled() && let Some(target) = self.remote_target(&self.current) {
            let (frame,panel) = self.frame_for(&self.current);
            let fold = target.control_id("media-fold");
            let id = target.page;
            record["media"] = serde_json::json!({"page":id,"life":self.surfaces.generation(&id),
                "wire":self.helper.generation(&id),"exposure":self.computers.panel_exposure,"ready":self.surfaces.is_ready(&id),
                "open":panel.open,"full":panel.full,"laid_width":frame.regions().strip.map(|strip|strip.w + crate::layout::PANEL_EDGE),"fold":fold,
                "refused":self.current.chat().and_then(|key|self.remote_refusal(key,&id)),
                "root":self.focus.is_focused(window) && self.surfaces.focused.is_none(),"moving":self.pano_moving(),
                "thumbnail":open && placed.contains_key(&format!("pano.window:{}:{id}",self.current))});
            if self.surfaces.is_ready(&id) {
                self.helper.send(&crate::protocol::ToHelper::CheckMedia { id, label:label.into() });
            }
        }
        use std::io::Write;
        let _ = std::io::stderr().write_all(format!("p3.shell {record}\n").as_bytes());
        if self.surfaces.is_ready(&page) {
            self.helper.send(&crate::protocol::ToHelper::CheckP3 { id:page, label:label.into() });
        }
    }

    fn t3_browser(&self) -> serde_json::Value {
        use serde_json::json;
        let Some(owner) = self.remote_owner(&self.current) else {return serde_json::Value::Null};
        let Some(watch) = self.browser_watch(owner) else {return serde_json::Value::Null};
        let (access,revision) = watch.observation();
        let layout = self.window_panel(owner);
        let active = layout.selected().and_then(|kind|kind.surface_name(owner));
        let page = active.as_deref().filter(|p|crate::remote_tab::is_browser(p));
        let aim = page.and_then(|p|self.browser_aim(&self.current,p));
        let aimable = page.is_some_and(|p| self.browser_input_aim(p).is_some());
        let state = aim.as_ref().and_then(|a|watch.state(&a.id));
        let placed=self.sidebar.placed.borrow();
        let controls=["take","release","address","back","forward","reload"].into_iter()
            .filter(|name|placed.contains_key(&format!("browser.{name}"))).collect::<Vec<_>>();
        let rows = watch.rows(owner.id()).iter().filter_map(|row| {
            let name = crate::remote_tab::Kind::Browser(row.id.clone()).name(owner)?;
            let action = self.tab_target(&self.current, &name)
                .filter(|_| placed.contains_key(&format!("panel.tab:{name}")))
                .map(|target| target.control_id("panel-tab"));
            Some(json!({"id":row.id,"pageId":row.page_id,"pageChat":row.page_chat,
                "tabOwner":row.tab_owner,"pinned":row.pinned,"action":action}))
        }).collect::<Vec<_>>();
        let regions=self.frame_for(&self.current).0.regions();
        let context = page.map(|p|self.browser_context(p)).unwrap_or_default();
        let viewers=watch.rows(owner.id()).iter().filter_map(|r| {let p=crate::remote_tab::Kind::Browser(r.id.clone()).name(owner)?; self.surfaces.has(&p).then_some(r.id.as_str())}).collect::<Vec<_>>();
        let ready=page.is_some_and(|p|self.surfaces.is_ready(p));
        json!({"owner":owner.id(),"watch":watch.visit,"revision":revision,"access":access,"rows":rows,"viewers":viewers,
            "tabs":layout.tabs,"selected":active,"open":layout.open,"full":layout.full,"width":layout.width,
            "divider":regions.divider.filter(|_|layout.open && !layout.full).map(|r|[r.x+r.w/2.,r.y+r.h/2.]),
            "page":page,"ready":ready,"life":page.and_then(|p|self.surfaces.generation(p)),"exposure":self.computers.panel_exposure+1,
            "target":aim.as_ref().map(|a|&a.target),"aimable":aimable,
            "fieldReady":aimable && self.surfaces.focused.as_deref() == page && self.surfaces.text.browser_field_ready(),
            "holder":state.map(|s|&s.holder),"controlling":state.is_some_and(|s|s.ours()),"agentWaiting":state.is_some_and(|s|s.agent_waiting),
            "card":context["card"],"paused":context["paused"],"controls":controls,
            "thumbnail":page.is_some_and(|p|self.pano_is_open() && placed.contains_key(&format!("pano.window:{}:{p}",self.current))),
            "notice":self.sidebar.notice.is_some()})
    }

    fn t2_sidebar(&self) -> serde_json::Value {
        use crate::broker::protocol::{Road, ReachState, VersionState};
        use serde_json::{Value,json};
        let name=|c:&crate::front::Computer| c.pin().map_or("here".to_owned(),ToString::to_string);
        let sections=self.sidebar.drawn_sections.iter().map(|h|{
            let who=name(&h.computer);
            let e=h.computer.pin().and_then(|p|self.paired_entry(p));
            let env=e.map(|e|crate::sidebar::merged::environment(e,&|_|String::new()));
            let activity=h.activity;
            let status=e.map(|e|&e.status);
            let mut section=json!({"computer":who,"readable":h.readable,"open":h.open,"state":env.as_ref().map_or("reachable",|e|e.state),
                "reach":status.map_or("reachable",|s|match s.reach.state {ReachState::Reachable=>"reachable",ReachState::Connecting=>"connecting",ReachState::Unreachable=>"unreachable",ReachState::Unknown=>"unknown"}),
                "road":status.and_then(|s|s.reach.road).map(|r|match r {Road::Direct=>"direct",Road::Bridge=>"bridge"}),
                "version":status.map_or("same",|s|match s.version.state {VersionState::Same=>"same",VersionState::Other=>"other",VersionState::Unknown=>"unknown"}),
                "working":activity.map(|a|a.working),"waiting":activity.map(|a|a.waiting),
                "seen":env.as_ref().and_then(|e|e.seen),"since":status.and_then(|s|s.reach.since)});
            let card=if self.tips.shown().is_some_and(|(id,_)|id==format!("etat:{who}")) {
                let mut card=section.clone();
                card["hereVersion"]=json!(status.map(|s|&s.version.here)); card["thereVersion"]=json!(status.and_then(|s|s.version.there.as_ref()));
                card["checkedAt"]=json!(status.and_then(|s|s.reach.checked_at)); card
            } else {Value::Null};
            section["card"]=card; section
        }).collect::<Vec<_>>();
        let apart=self.sidebar.drawn_by_computer;
        let projects=self.sidebar.projects.iter().filter(|p|!apart || self.sidebar.drawn_sections.iter().any(|h| h.computer==p.computer && h.open)).map(|f|{
            let p=self.project_catalog(&f.computer).and_then(|list|list.find(&f.cwd));
            let pin=f.computer.pin();
            let related=self.sidebar.relations.source(&f.computer,&f.cwd).map(|s|self.sidebar.relations.others(&s)
                .filter(|(_,_,items)|!items.is_empty()).map(|(on,_,items)|json!({"computer":name(on),"cwds":items.iter().map(|p|&p.cwd).collect::<Vec<_>>()})).collect::<Vec<_>>()).unwrap_or_default();
            json!({"computer":name(&f.computer),"cwd":f.cwd,"pinned":p.is_some_and(|p|p.pinned),"hidden":false,
                "muted":pin.and_then(|p|self.paired_entry(p)).is_some_and(|e|crate::paired::readable(e).is_none()),"related":related})
        }).collect::<Vec<_>>();
        json!({"view":if apart {"byComputer"} else {"mixed"},"sections":sections,"projects":projects,
            "launch":self.check_launch(),"workspaceWidth":self.workspace.doc.as_ref().map(|workspace| workspace.width)})
    }

    fn p3_button(&self, label: &str) -> Option<(f32, f32)> {
        let path = p3_file(label, "hit")?;
        let v: serde_json::Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
        if label.starts_with("t4-lavoro-") || label.starts_with("t4-riferimenti-") {
            let target: WorkPageTarget = serde_json::from_value(v.get("workPage")?.clone()).ok()?;
            if self.current.text() != v["front"].as_str()? || self.check_work_target(&target.page)? != target { return None; }
            let place = self.surfaces.placed(&target.page)?;
            let (ox, oy) = place.origin();
            let [dx, dy]: [f32; 2] = serde_json::from_value(v.get("point")?.clone()).ok()?;
            let (x, y) = (ox + dx * place.scale, oy + dy * place.scale);
            return (place.opacity >= crate::pano::POINTER_OPACITY && place.contains(x, y)
                && self.surface_at(x,y).as_deref() == Some(target.page.as_str())).then_some((x,y));
        }
        if label.starts_with("t4-bot-") {
            if self.current.text() != v["front"].as_str()? { return None; }
            if let Some(pill) = v["botPill"].as_str() {
                if pill != format!("bot-pill:{}", self.current) { return None; }
                return self.check_bot_pill();
            }
            let target: BotPageTarget = serde_json::from_value(v.get("botPage")?.clone()).ok()?;
            if self.check_bot_target()? != target { return None; }
            let place = self.surfaces.placed(&target.page)?;
            let (ox, oy) = place.origin();
            let [dx, dy]: [f32; 2] = serde_json::from_value(v.get("point")?.clone()).ok()?;
            let (x, y) = (ox + dx * place.scale, oy + dy * place.scale);
            return (place.opacity >= crate::pano::POINTER_OPACITY && place.contains(x, y)
                && self.surface_at(x, y).as_deref() == Some(target.page.as_str())).then_some((x, y));
        }
        if label.starts_with("t3-") && v["t3"].as_bool()==Some(true) {
            if self.current.text() != v["front"].as_str()? || self.pano_showing() || self.modal() {return None;}
            let owner = self.remote_owner(&self.current)?;
            if self.browser_watch(owner)?.visit != v["watch"].as_u64()? || self.computers.panel_exposure+1 != v["exposure"].as_u64()? {return None;}
            if let Some(offset) = v["dividerOffset"].as_i64() {
                if !(-512..=512).contains(&offset) {return None;}
                let frame = self.frame_for(&self.current).0;
                let divider = frame.regions().divider?;
                return Some((divider.x+divider.w/2.+offset as f32, divider.y+divider.h/2.));
            }
            let page=v["page"].as_str()?;
            let aim=self.browser_aim(&self.current,page)?;
            if self.front_tab().as_deref()!=Some(page) || aim.life!=v["life"].as_u64() || serde_json::json!(aim.target)!=v["target"] {return None;}
            if let Some(control) = v["control"].as_str() {
                if !["take","release","address","back","forward","reload"].contains(&control) {return None;}
                let placed=self.sidebar.placed.borrow();
                let b=placed.get(&format!("browser.{control}"))?;
                return Some((f32::from(b.origin.x)+f32::from(b.size.width)*0.5, f32::from(b.origin.y)+f32::from(b.size.height)*0.5));
            }
            let place=self.surfaces.placed(page)?;
            let (ox,oy)=place.origin();
            let x=ox+v["point"][0].as_f64()? as f32*place.scale;
            let y=oy+v["point"][1].as_f64()? as f32*place.scale;
            return (place.opacity>=crate::pano::POINTER_OPACITY && self.surface_at(x,y).as_deref()==Some(page)).then_some((x,y));
        }
        if label.starts_with("t2-") {
            if let Some(visit)=v["t2visit"].as_u64() && self.launch.n!=visit { return None }
            if let Some(key)=v["t2control"].as_str() {
                if v["front"].as_str()?!=self.current.text() || !["group:","tip:new:","computer:","tip:new-computer:","tip:more:computer:","related:"].iter().any(|p|key.starts_with(p)) { return None }
                let placed=self.sidebar.placed.borrow();
                let b=placed.get(key)?;
                let x=f32::from(b.origin.x)+f32::from(b.size.width)*if key.starts_with("group:") || key.starts_with("computer:") { 0.24 } else { 0.5 };
                let y=f32::from(b.origin.y)+f32::from(b.size.height)*0.5;
                return self.sidebar.list_bounds().filter(|bounds| bounds.contains(&gpui::point(gpui::px(x),gpui::px(y)))).map(|_|(x,y));
            }
        }
        if t1_enabled() && v["t1"].as_bool()==Some(true) {
            let page=v["page"].as_str()?;
            if self.pano_showing() || v["front"].as_str()? != self.current.text() || v["generation"].as_u64() != self.surfaces.generation(page)
                || v["exposure"].as_u64() != Some(self.computers.panel_exposure+1) {return None;}
            let mut place=self.surfaces.placed(page)?;
            if let Some(band)=v["band"].as_str() {
                let pin=self.current.paired()?;
                if page != crate::computer_helpers::page_of(pin) || v["bandGeneration"].as_u64() != self.column.computers.get(pin).map(|p|p.band_generation) {return None;}
                if self.current.chat()?.id() != band {
                    if self.selected_child(&self.current)?.id() != band {return None;}
                    place=self.surfaces.band_place(page)?;
                }
            } else if self.remote_panel_context(page).is_null() {return None;}
            let (ox,oy)=place.origin();
            let x=ox+v["button"][0].as_f64()? as f32*place.scale;
            let y=oy+v["button"][1].as_f64()? as f32*place.scale;
            return (place.opacity>=crate::pano::POINTER_OPACITY && place.contains(x,y) && self.surface_at(x,y).as_deref()==Some(page)).then_some((x,y));
        }
        let media = v["page"].as_str()?.starts_with(crate::remote_tab::PREFIX);
        let page = if media {
            if !p4_enabled() || v["exposure"].as_u64()? != self.computers.panel_exposure { return None; }
            self.remote_shown()?.page
        } else { self.keyboard_surface(&self.current) };
        if v["front"].as_str()? != self.current.text() || v["open"].as_bool()? != self.pano_is_open()
            || v["page"].as_str()? != page || Some(v["generation"].as_u64()?) != self.surfaces.generation(&page) {
            return None;
        }
        let placed = self.surfaces.placed(&page);
        if label.starts_with("t2-") && self.current.draft_on().is_some() {
            eprintln!("p3.aim {label} button={} placed={placed:?}", v["button"]);
        }
        let place = placed?;
        let (ox, oy) = place.origin();
        let x = ox + v["button"][0].as_f64()? as f32 * place.scale;
        let y = oy + v["button"][1].as_f64()? as f32 * place.scale;
        if media && self.surface_at(x,y).as_deref() != Some(&page) { return None; }
        if !place.contains(x, y) || place.opacity < crate::pano::POINTER_OPACITY { return None; }
        if self.pano_is_open() {
            let placed = self.sidebar.placed.borrow();
            let bounds = placed.get(&format!("pano.window:{}:{}", self.current, crate::model::CHAT_TAB))?;
            if !bounds.contains(&gpui::point(gpui::px(x), gpui::px(y))) { return None; }
        }
        Some((x, y))
    }

    /// For `say`: who has the keyboard in the window (the GPUI focus, the surface told it has
    /// it), the native timeline's selection, and the question asked of each page shown.
    pub(crate) fn say(&mut self, window: &mut gpui::Window, cx: &mut gpui::Context<Self>) -> (String, Vec<(u64, String)>) {
        let timeline = self.native.as_ref().map(|t| t.read(cx));
        let focus = if self.focus.is_focused(window) {
            "window"
        } else if self.surface_focus.is_focused(window) {
            "pages"
        } else if timeline.is_some_and(|t| t.focus.is_focused(window)) {
            "timeline"
        } else if self.current.paired().is_some() && self.front_timeline().is_some_and(|t| t.read(cx).focus.is_focused(window)) {
            // A paired Computer's chat in front: its reader.
            "timeline"
        } else if window.focused(cx).is_some() {
            "a field"
        } else {
            "nothing"
        };
        let selection = timeline.and_then(|t| t.chats.get(&t.front)).map_or_else(
            || "no timeline".to_string(),
            |view| {
                let text = view.copied_text();
                match view.selection.ordered() {
                    Some((a, b)) => format!("{}:{}:{}..{}:{}:{} {} {:?}", a.row, a.text, a.at, b.row, b.text, b.at, text.chars().count(), text.chars().take(32).collect::<String>()),
                    None => "none".into(),
                }
            },
        );
        let regions = self.frame_for(&self.current.clone()).0.regions();
        let drawn = timeline.and_then(|t| t.drawn_at.get(&t.front)).map_or("-".to_string(), |(r, _)| format!("{:.0}..{:.0}", r.x, r.x + r.w));
        let side = self.side.timeline();
        let side_drawn = side_timeline_line(side.as_ref().and_then(|entity| entity.read(cx).drawn_front()));
        let transcript = timeline.and_then(|t| t.chats.get(&t.front)).map_or("-", |view| cadrega_transcript::views::name(view.view));
        let reader = self.current.chat().filter(|key| !key.computer().is_here()).and_then(|key| {
            let (entity, id) = self.timeline_of(key)?;
            let feed = entity.read(cx).feed.as_ref().filter(|feed| feed.timeline.selected() == id)?;
            Some(format!(", paired records {}", feed.timeline.items.len()))
        }).unwrap_or_default();
        let paired = self.current.paired().and_then(|pin| self.paired_entry(pin)).map(|entry| {
            // As drawn: none while its Computer's composer page shows its composer there (P1a).
            let footer = if self.page_key(&self.current).is_some() { format!("composer {}", crate::computer_helpers::page_of(&entry.pin)) } else { self.paired_line(&self.current, cx).unwrap_or_default() };
            let connected = self.paired.readers.get(&entry.pin).is_some_and(|reader| matches!(reader.lease, crate::paired::ReaderLease::Granted(_)));
            format!(", paired rows {} live {} lease {} reach {:?} seen {:.0} footer {:?}", entry.rows.len(), entry.live, connected, entry.status.reach.state, entry.seen_at.unwrap_or(0.), footer)
        }).unwrap_or_default();
        let line = format!(
            "window active {}, in sight {}, transcript {transcript}, focus {focus}, keyboard {}, timeline selection {selection} (sidebar's edge at {:.0}, divider at {}, timeline {drawn}, {side_drawn}{}{reader}{paired}), front {}",
            window.is_window_active(),
            self.in_sight(),
            self.surfaces.focused.as_deref().unwrap_or("-"),
            regions.sidebar.x + regions.sidebar.w,
            regions.divider.map_or("-".to_string(), |d| format!("{:.0}", d.x + d.w / 2.)),
            self.floating_rect().map_or(String::new(), |r| format!(", floating card {:.0},{:.0} {:.0}×{:.0}", r.x, r.y, r.w, r.h)),
            self.current,
        );
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(5000);
        let ids: Vec<String> = self.surfaces.ids().filter(|id| self.surfaces.placed(id).is_some()).cloned().collect();
        let asked = ids
            .into_iter()
            .map(|id| {
                let reference = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                self.helper.send(&crate::protocol::ToHelper::CheckEval { reference, id: id.clone(), script: SAY_PAGE.into() });
                (reference, id)
            })
            .collect();
        (line, asked)
    }
}
