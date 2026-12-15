//! The display's rate while something moves. GPUI draws on a CVDisplayLink, which follows
//! whatever rate macOS has chosen for the display; on a ProMotion screen, with nothing asking
//! for more, that is 60 Hz. A CADisplayLink on our view that asks for 120 makes macOS raise
//! it, and GPUI's link with it. It asks only while something moves or fingers are down, and
//! is paused otherwise: at rest the display may go back down and save its power.
use cocoa::base::{BOOL, NO, YES, id, nil};
use objc::declare::ClassDecl;
use objc::runtime::{Class, Object, Sel};
use objc::{class, msg_send, sel, sel_impl};

/// Decorative timers that mature together wake a window in one GPUI update. Each entity
/// re-evaluates its own deadline on that draw. Input and streaming bypass this clock.
#[derive(Default)]
struct AmbientWindows(std::collections::HashMap<gpui::WindowId, AmbientBeat>);
impl gpui::Global for AmbientWindows {}

struct AmbientBeat {
    at: std::time::Instant,
    timer: Option<gpui::Task<()>>,
    /// One callback per entity and slot: a later ask of the same pair takes the place of the
    /// earlier one, another slot of the same entity never does.
    callbacks: std::collections::BTreeMap<(gpui::EntityId, &'static str), Box<dyn FnOnce(&mut gpui::App)>>,
}

/// The longest wake a time read from data arms: past it, the wake comes then and its owner
/// arms the next (a peer's absurd date never asks for a wait no clock can add).
pub(crate) const LONGEST_WAIT: std::time::Duration = std::time::Duration::from_secs(86_400);

/// A wait of `ms` milliseconds computed from data (a date of a chat, a peer's catalogue): none
/// for a number that is not one, nothing for one already past, at most `LONGEST_WAIT`.
pub(crate) fn wait_ms(ms: f64) -> Option<std::time::Duration> {
    if ms.is_nan() {
        return None;
    }
    Some(std::time::Duration::from_secs_f64((ms / 1000.).clamp(0., LONGEST_WAIT.as_secs_f64())))
}

/// `ambient_in` the entity's own slot.
pub(crate) fn ambient<T: 'static>(
    window: &gpui::Window,
    cx: &mut gpui::Context<T>,
    at: std::time::Instant,
    ready: impl FnOnce(&mut T, &mut gpui::Context<T>) + 'static,
) {
    ambient_in(window, cx, "", at, ready)
}

/// A decorative wake of this entity at `at`, under `slot`: two wakes one entity asks for
/// different reasons (the run dots' beat, the held chats' rest) are both kept.
pub(crate) fn ambient_in<T: 'static>(
    window: &gpui::Window,
    cx: &mut gpui::Context<T>,
    slot: &'static str,
    at: std::time::Instant,
    ready: impl FnOnce(&mut T, &mut gpui::Context<T>) + 'static,
) {
    let id = window.window_handle().window_id();
    let entity = cx.weak_entity();
    let key = (cx.entity_id(), slot);
    let callback = Box::new(move |app: &mut gpui::App| { let _ = entity.update(app, ready); });
    let beats = &mut cx.default_global::<AmbientWindows>().0;
    if let Some(beat) = beats.get_mut(&id) {
        beat.callbacks.insert(key, callback);
        if beat.at <= at { return; }
        beat.at = at;
    } else {
        let mut callbacks = std::collections::BTreeMap::new();
        callbacks.insert(key, callback as Box<dyn FnOnce(&mut gpui::App)>);
        beats.insert(id, AmbientBeat { at, timer: None, callbacks });
    }
    let wait = at.saturating_duration_since(std::time::Instant::now());
    let timer = gpui::App::spawn(cx, async move |cx| {
        cx.background_executor().timer(wait).await;
        let _ = cx.update(|app| {
            let beats = &mut app.default_global::<AmbientWindows>().0;
            if beats.get(&id).is_some_and(|b| b.at == at) {
                let beat = beats.remove(&id).unwrap();
                if let Some(timer) = beat.timer { timer.detach(); }
                for ready in beat.callbacks.into_values() {
                    ready(app);
                }
            }
        });
    });
    // Replacing the handle cancels a superseded, possibly much later deadline.
    cx.default_global::<AmbientWindows>().0.get_mut(&id).unwrap().timer = Some(timer);
}

#[cfg(test)]
mod tests {
    use super::ambient;
    use gpui::{AppContext, Context, Render, TestAppContext, Window};
    use std::{cell::RefCell, rc::Rc, time::{Duration, Instant}};

    struct Widget;
    impl Render for Widget {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl gpui::IntoElement { gpui::div() }
    }

    #[test]
    fn the_first_ambient_deadline_wakes_each_interested_entity_once() {
        let mut cx = TestAppContext::single();
        let window = cx.add_window(|_, _| Widget);
        let child = cx.new(|_| Widget);
        let seen = Rc::new(RefCell::new(Vec::new()));
        let now = Instant::now();
        window.update(&mut cx, |_, window, cx| {
            let first = seen.clone();
            ambient(window, cx, now + Duration::from_secs(5), move |_, _| first.borrow_mut().push("old"));
            let root = seen.clone();
            ambient(window, cx, now + Duration::from_secs(3), move |_, _| root.borrow_mut().push("root"));
            let child_seen = seen.clone();
            child.update(cx, |_, cx| ambient(window, cx, now + Duration::from_secs(2), move |_, _| child_seen.borrow_mut().push("child")));
        }).unwrap();
        cx.run_until_parked();
        cx.executor().advance_clock(Duration::from_secs(1));
        cx.run_until_parked();
        assert!(seen.borrow().is_empty());
        cx.executor().advance_clock(Duration::from_secs(1));
        cx.run_until_parked();
        assert_eq!(seen.borrow().as_slice(), ["root", "child"]);
        cx.executor().advance_clock(Duration::from_secs(8));
        cx.run_until_parked();
        assert_eq!(seen.borrow().len(), 2);
    }

    #[test]
    fn a_wait_from_data_is_bounded_and_a_nonsense_one_is_none() {
        use super::{LONGEST_WAIT, wait_ms};
        assert_eq!(wait_ms(1e30), Some(LONGEST_WAIT));
        assert_eq!(wait_ms(f64::INFINITY), Some(LONGEST_WAIT));
        assert_eq!(wait_ms(-5.), Some(Duration::ZERO));
        assert_eq!(wait_ms(f64::NEG_INFINITY), Some(Duration::ZERO));
        assert_eq!(wait_ms(f64::NAN), None);
        assert_eq!(wait_ms(1500.), Some(Duration::from_millis(1500)));
        // What its callers add it to never overflows.
        assert!(Instant::now().checked_add(wait_ms(1e30).unwrap()).is_some());
    }

    #[test]
    fn two_slots_of_one_entity_both_wake() {
        let mut cx = TestAppContext::single();
        let window = cx.add_window(|_, _| Widget);
        let seen = Rc::new(RefCell::new(Vec::new()));
        let now = Instant::now();
        window.update(&mut cx, |_, window, cx| {
            let beat = seen.clone();
            super::ambient_in(window, cx, "dots", now + Duration::from_millis(33), move |_, _| beat.borrow_mut().push("dots"));
            let rest = seen.clone();
            super::ambient_in(window, cx, "held", now + Duration::from_millis(350), move |_, _| rest.borrow_mut().push("held"));
        }).unwrap();
        cx.run_until_parked();
        cx.executor().advance_clock(Duration::from_millis(400));
        cx.run_until_parked();
        assert_eq!(seen.borrow().as_slice(), ["dots", "held"]);
    }
}

#[repr(C)]
#[derive(Clone, Copy)]
struct CAFrameRateRange {
    minimum: f32,
    maximum: f32,
    preferred: f32,
}
unsafe impl objc::Encode for CAFrameRateRange {
    fn encode() -> objc::Encoding {
        unsafe { objc::Encoding::from_str("{CAFrameRateRange=fff}") }
    }
}

/// The display link's last frame period, in microseconds (0 before any).
pub static PERIOD_US: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
/// How many frames the link has given, for the bench.
pub static TICKS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[link(name = "Foundation", kind = "framework")]
unsafe extern "C" {
    static NSRunLoopCommonModes: id;
}

pub struct HighRate {
    link: id,
    on: bool,
}

impl Drop for HighRate {
    fn drop(&mut self) {
        if self.link != nil {
            unsafe {
                let _: () = msg_send![self.link, invalidate];
                let _: () = msg_send![self.link, release];
            }
        }
    }
}

fn tick_class() -> &'static Class {
    if let Some(class) = Class::get("CadregaTick") {
        return class;
    }
    extern "C" fn tick(_: &Object, _: Sel, link: id) {
        // The display's frame as macOS gives it now, for the bench: a window nobody sees may
        // be given fewer than it asks for.
        TICKS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        unsafe {
            let (at, target): (f64, f64) = (msg_send![link, timestamp], msg_send![link, targetTimestamp]);
            PERIOD_US.store(((target - at) * 1e6).max(0.) as u64, std::sync::atomic::Ordering::Relaxed);
        }
    }
    let mut decl = ClassDecl::new("CadregaTick", class!(NSObject)).unwrap();
    unsafe { decl.add_method(sel!(tick:), tick as extern "C" fn(&Object, Sel, id)) };
    decl.register()
}

impl HighRate {
    pub fn new(view: id) -> Self {
        unsafe {
            let target: id = msg_send![tick_class(), new];
            let responds: BOOL = msg_send![view, respondsToSelector: sel!(displayLinkWithTarget:selector:)];
            if responds == NO {
                let _: () = msg_send![target, release];
                return Self { link: nil, on: false };
            }
            // Autoreleased: held here for the window's life.
            let link: id = msg_send![view, displayLinkWithTarget: target selector: sel!(tick:)];
            let link: id = msg_send![link, retain];
            // The link keeps its target for as long as it lives: `new`'s own hold on it goes.
            let _: () = msg_send![target, release];
            let _: () = msg_send![link, setPreferredFrameRateRange: CAFrameRateRange { minimum: 80., maximum: 120., preferred: 120. }];
            let _: () = msg_send![link, setPaused: YES];
            let run_loop: id = msg_send![class!(NSRunLoop), mainRunLoop];
            // The constant itself: a string with the same letters is taken as a mode of its own,
            // which nothing runs.
            let _: () = msg_send![link, addToRunLoop: run_loop forMode: NSRunLoopCommonModes];
            Self { link, on: false }
        }
    }

    pub fn set(&mut self, on: bool) {
        if self.link != nil && on != self.on {
            self.on = on;
            if crate::switches::shell_debug().is_some() {
                eprintln!("display link {}: {} ticks so far", if on { "on" } else { "off" }, TICKS.load(std::sync::atomic::Ordering::Relaxed));
            }
            unsafe {
                let _: () = msg_send![self.link, setPaused: if on { NO } else { YES }];
            }
        }
    }
}
