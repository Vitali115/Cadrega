//! A pinch on the trackpad, for the app's page under the pointer (docs/shell.md, «Input»,
//! "A pinch").
//!
//! GPUI hears no magnify gesture and AppKit gives it to no one in the window, so a local event
//! monitor of the shell's sees each `NSEventTypeMagnify` first, on the main thread, with its
//! phase, its magnification and where it is in the window, and lets it go on as it came (to
//! nobody, as before). The shell gives the gesture to the app's page it began over and to no
//! other until it ends, wherever the pointer or the layout go meanwhile; over anything else
//! (a browser tab, the native timeline, the chrome, the Panoramica) it does what it did, which
//! is nothing. The helper makes the same AppKit event again and gives it to Chromium's view of
//! that page (`remote.mm` `magnify`), which turns it into what a pinch is in Chrome: `wheel`
//! events with `ctrlKey`, `deltaX` 0 and `deltaY` = −100 · ln(1 + magnification) at the pointer
//! (`wheel_delta_y`; Chromium divides it by the app's zoom, which the helper's magnification makes
//! up for: shell-host.ts `pinchMagnification`), which a page prevents to zoom what it shows; one
//! it does not prevent zooms nothing and scrolls nothing (Electron keeps the visual zoom off, and
//! Chromium marks these wheels as a zoom's, which never scroll).
//!
//! Two fingers with Control held stay a scroll whose modifiers an app page never hears
//! (surfaces.rs `scroll_with_modifiers`): only a real pinch is a zoom.
use cocoa::base::{BOOL, NO, id, nil};
use cocoa::foundation::{NSPoint, NSRect};
use futures::channel::mpsc::{UnboundedReceiver, unbounded};
use objc::{class, msg_send, sel, sel_impl};

/// `NSEventMaskMagnify`: 1 << `NSEventTypeMagnify` (30).
const MAGNIFY_MASK: u64 = 1 << 30;

/// A step of the gesture, as AppKit says it (`NSEventPhase`) and as the helper hears it
/// (the IOHID phases a CGEvent carries, as a scroll's: began 1, changed 2, ended 4, cancelled 8).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Began,
    Changed,
    Ended,
    Cancelled,
}

impl Phase {
    /// From `-[NSEvent phase]`. A magnify with no phase (none, may begin, stationary) is not a
    /// step of a gesture the shell can follow.
    pub fn from_appkit(phase: u64) -> Option<Self> {
        match phase {
            1 => Some(Self::Began),
            4 => Some(Self::Changed),
            8 => Some(Self::Ended),
            16 => Some(Self::Cancelled),
            _ => None,
        }
    }

    /// What `surface.pinch` carries, and what `remote.mm` sets on the event it makes.
    pub fn wire(self) -> i32 {
        match self {
            Self::Began => 1,
            Self::Changed => 2,
            Self::Ended => 4,
            Self::Cancelled => 8,
        }
    }

    fn ends(self) -> bool {
        matches!(self, Self::Ended | Self::Cancelled)
    }
}

/// One magnify event over the shell's window: where it is in the window's points, from the top
/// left of its view.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Event {
    pub phase: Phase,
    pub magnification: f64,
    pub x: f64,
    pub y: f64,
}

/// The `deltaY` of the `wheel` Chromium gives the page for one step (touchpad_pinch_event_queue.cc:
/// the step's scale is 1 + magnification, as `RenderWidgetHostViewCocoa` reads it, and its delta
/// −100 · ln(scale)), so that `exp(−deltaY / 100)` over a gesture multiplies back to its scale.
/// −100 · magnification to the first order, which is what a page may count on.
pub fn wheel_delta_y(magnification: f64) -> f64 {
    -100. * (1. + magnification.max(-0.99)).ln()
}

/// What is under the pointer when a gesture begins, as the shell knows it.
#[derive(Clone, Copy, Debug)]
pub struct Under<'a> {
    /// A page over the whole window (Settings, the overlay): it takes every gesture, as it takes
    /// every scroll, and nothing under it (the timeline, the Panoramica) is asked.
    pub modal: bool,
    /// The Panoramica on screen: its pages are pictures, two fingers are its own.
    pub pano: bool,
    /// The native timeline under the pointer: drawn by the shell, no page.
    pub native_timeline: bool,
    /// The pointer where a page may be reached (remote_tab/panel.rs `remote_at`).
    pub contact: bool,
    /// The surface under the pointer (shell.rs `surface_at`), and whether it is one of the app's
    /// own pages (surfaces.rs `is_page`): not a browser tab's.
    pub surface: Option<&'a str>,
    pub app_page: bool,
}

/// The page a gesture beginning there is for: an app page of ours, never a browser tab's
/// (its page is a site's, and Chromium's own pinch is not asked of it here), never a place
/// without a page.
pub fn target(under: Under<'_>) -> Option<String> {
    if !under.modal && (under.pano || under.native_timeline) {
        return None;
    }
    let surface = under.surface.filter(|_| under.contact)?;
    (under.app_page && !crate::remote_tab::is_browser(surface)).then(|| surface.to_string())
}

/// The page a gesture is with, and its opening (a page opened again under the same name is
/// another page, which never saw the gesture begin).
#[derive(Clone, Debug, PartialEq)]
struct Held {
    id: String,
    generation: u64,
    at: (f32, f32),
}

/// A gesture, from its beginning to its end, given to one page.
#[derive(Default, Debug)]
pub struct Gesture {
    held: Option<Held>,
}

/// One step for a page: its name, the phase, the magnification and where, in the page's own
/// coordinates.
#[derive(Clone, Debug, PartialEq)]
pub struct Step {
    pub id: String,
    pub phase: Phase,
    pub magnification: f64,
    pub x: f32,
    pub y: f32,
}

impl Gesture {
    /// Who hears this event. `under` is the page under the pointer with its opening, asked only as
    /// a gesture begins; `now` says a page's opening now (None: closed) and where the event is in
    /// it (None: not placed now: its last place stands).
    pub fn route(
        &mut self,
        event: &Event,
        under: Option<(String, u64)>,
        now: impl Fn(&str) -> Option<(u64, Option<(f32, f32)>)>,
    ) -> Vec<Step> {
        let mut steps = Vec::new();
        if event.phase == Phase::Began {
            // One that never said it ended (its end went elsewhere, or never came): its page
            // hears it cancelled, so it starts no gesture over another one.
            if let Some(old) = self.held.take()
                && let Some((generation, at)) = now(&old.id)
                && generation == old.generation
            {
                let (x, y) = at.unwrap_or(old.at);
                steps.push(Step { id: old.id, phase: Phase::Cancelled, magnification: 0., x, y });
            }
            let Some((id, generation)) = under else { return steps };
            let Some((_, Some(at))) = now(&id) else { return steps };
            self.held = Some(Held { id, generation, at });
        }
        let Some(held) = self.held.as_mut() else { return steps };
        match now(&held.id) {
            Some((generation, at)) if generation == held.generation => {
                if let Some(at) = at {
                    held.at = at;
                }
                steps.push(Step { id: held.id.clone(), phase: event.phase, magnification: event.magnification, x: held.at.0, y: held.at.1 });
            }
            // Its page closed, or another opened in its place: the rest goes nowhere.
            _ => self.held = None,
        }
        if event.phase.ends() {
            self.held = None;
        }
        steps
    }

    /// The page the gesture is with, if one is.
    #[cfg(test)]
    pub fn page(&self) -> Option<&str> {
        self.held.as_ref().map(|h| h.id.as_str())
    }
}

/// The monitor on the window of `view`, once; its events come out of the receiver. Each event
/// goes on as it came: the monitor only listens.
pub fn install(view: id) -> Option<UnboundedReceiver<Event>> {
    if view.is_null() {
        return None;
    }
    let (events, receiver) = unbounded();
    let view_address = view as usize;
    let handler = block::ConcreteBlock::new(move |event: id| -> id {
        let view = view_address as id;
        unsafe {
            let window: id = msg_send![view, window];
            let from: id = msg_send![event, window];
            // Another window of the shell's (a popover), or the person's pointer while a check's
            // script has the window (script.rs `SHIELD`).
            if window.is_null() || from != window || crate::script::from_person() {
                return event;
            }
            let phase: u64 = msg_send![event, phase];
            let Some(phase) = Phase::from_appkit(phase) else { return event };
            let magnification: f64 = msg_send![event, magnification];
            let location: NSPoint = msg_send![event, locationInWindow];
            let at: NSPoint = msg_send![view, convertPoint: location fromView: nil];
            let flipped: BOOL = msg_send![view, isFlipped];
            let bounds: NSRect = msg_send![view, bounds];
            let y = if flipped != NO { at.y } else { bounds.size.height - at.y };
            let _ = events.unbounded_send(Event { phase, magnification, x: at.x, y });
        }
        event
    });
    let handler = handler.copy();
    unsafe {
        let monitor: id = msg_send![class!(NSEvent), addLocalMonitorForEventsMatchingMask: MAGNIFY_MASK handler: &*handler];
        if monitor.is_null() {
            return None;
        }
        // The window's for as long as the shell runs: AppKit holds the monitor and its handler.
        let _: id = msg_send![monitor, retain];
    }
    Some(receiver)
}

// The window.

impl crate::shell::Shell {
    /// The window's pinches go to the app's pages from now on (main.rs, once it exists).
    pub fn install_pinch(&mut self, window: &mut gpui::Window, cx: &mut gpui::Context<Self>) {
        use futures::StreamExt;
        let Some(mut events) = install(Self::view(window)) else { return };
        cx.spawn_in(window, async move |this, cx| {
            while let Some(event) = events.next().await {
                if this.update_in(cx, |shell, window, cx| shell.pinch_event(event, window.zoom(), cx)).is_err() {
                    break;
                }
            }
        })
        .detach();
    }

    /// The app page under a point of the window that a pinch beginning there is for.
    fn pinch_target(&self, x: f32, y: f32, cx: &gpui::App) -> Option<String> {
        let modal = self.modal();
        let surface = self.surface_at(x, y);
        target(Under {
            modal,
            pano: self.pano_showing(),
            native_timeline: !modal && self.native_timeline_at(x, y, cx).is_some(),
            contact: self.remote_at(x, y).is_some(),
            surface: surface.as_deref(),
            app_page: surface.as_deref().is_some_and(|id| self.surfaces.is_page(id)),
        })
    }

    /// One magnify event: `zoom` is the window's (its points over its logical pixels, zoom.rs).
    fn pinch_event(&mut self, event: Event, zoom: f32, cx: &gpui::App) {
        let (x, y) = logical(&event, zoom);
        let under = if event.phase == Phase::Began { self.pinch_target(x, y, cx) } else { None };
        deliver(&mut self.pinch, &self.surfaces, &self.helper, &event, (x, y), under);
    }
}

/// Where an event is in the window's logical pixels, which `surface_at` and `point_in` count in.
fn logical(event: &Event, zoom: f32) -> (f32, f32) {
    (event.x as f32 / zoom, event.y as f32 / zoom)
}

/// The event's steps to the helper: for the page the gesture is with (`under`, the page under
/// the pointer as it begins), at `(x, y)` in that page's own CSS pixels, its place now, held
/// inside it (a pointer gone past its edge is on the edge: Chromium's view hears nothing past it).
fn deliver(gesture: &mut Gesture, surfaces: &crate::surfaces::Surfaces, helper: &crate::helper::Helper, event: &Event, (x, y): (f32, f32), under: Option<String>) {
    let under = under.and_then(|id| Some((surfaces.generation(&id)?, id))).map(|(generation, id)| (id, generation));
    let steps = gesture.route(event, under, |id| Some((surfaces.generation(id)?, surfaces.point_held_in(id, x, y))));
    for step in steps {
        if crate::switches::shell_debug().is_some() {
            eprintln!("pinch: {:?} {:.4} (deltaY {:.2}) to {} at {:.1},{:.1}", step.phase, step.magnification, wheel_delta_y(step.magnification), step.id, step.x, step.y);
        }
        helper.send(&crate::protocol::ToHelper::Pinch { id: step.id, phase: step.phase.wire(), magnification: step.magnification, x: step.x, y: step.y });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(phase: Phase, magnification: f64, x: f64, y: f64) -> Event {
        Event { phase, magnification, x, y }
    }

    #[test]
    fn a_step_of_magnification_is_the_wheel_chromium_gives_and_a_gesture_multiplies_back() {
        // −100 × magnification to the first order, exactly −100 · ln(1 + m).
        for m in [0.001, 0.01, -0.01, 0.05] {
            assert!((wheel_delta_y(m) - -100. * m).abs() < 100. * m * m, "{m}");
        }
        assert!((wheel_delta_y(0.1) - -100. * 1.1f64.ln()).abs() < 1e-9);
        assert_eq!(wheel_delta_y(0.), 0.);
        // Out (a magnification > 0): deltaY < 0, as a page that zooms on exp(−deltaY × 0.01) wants.
        assert!(wheel_delta_y(0.02) < 0. && wheel_delta_y(-0.02) > 0.);
        // A page multiplying exp(−deltaY × 0.01) over the gesture comes back to its scale.
        let steps = [0.02, 0.035, -0.01, 0.06, 0.0, -0.004, 0.11];
        let page: f64 = steps.iter().map(|&m| (-wheel_delta_y(m) * 0.01).exp()).product();
        let scale: f64 = steps.iter().map(|&m| 1. + m).product();
        assert!((page - scale).abs() < 1e-12, "{page} {scale}");
        // A step AppKit would never give stays finite.
        assert!(wheel_delta_y(-1.).is_finite());
    }

    #[test]
    fn appkit_phases_are_read_and_said_as_the_helper_hears_them() {
        let read: Vec<_> = [0u64, 1, 2, 4, 8, 16, 32, 128].iter().map(|&p| Phase::from_appkit(p)).collect();
        assert_eq!(read, [None, Some(Phase::Began), None, Some(Phase::Changed), Some(Phase::Ended), Some(Phase::Cancelled), None, None]);
        let wire: Vec<_> = [Phase::Began, Phase::Changed, Phase::Ended, Phase::Cancelled].iter().map(|p| p.wire()).collect();
        assert_eq!(wire, [1, 2, 4, 8]);
    }

    #[test]
    fn only_an_app_page_under_the_pointer_takes_a_pinch() {
        use crate::front::{ChatKey, Computer, Pin};
        use crate::remote_tab::Kind;
        let media = crate::shell::tab_surface("media-1");
        let page = Under { modal: false, pano: false, native_timeline: false, contact: true, surface: Some(&media), app_page: true };
        assert_eq!(target(page), Some(media.clone()));
        // The overlay's page (the image viewer), over everything.
        assert_eq!(target(Under { modal: true, surface: Some("overlay"), ..page }).as_deref(), Some("overlay"));
        // This Mac's browser tab: its page is a site's, not one of the app's (no app zoom).
        let tab = crate::shell::tab_surface("browser-1");
        assert_eq!(target(Under { surface: Some(&tab), app_page: false, ..page }), None);
        // A paired Computer's browser tab is drawn here by an app page (its viewer): still a
        // browser tab, left as it is. Its Media tab is an app page like this Mac's.
        let owner = ChatKey::new(Computer::Paired(Pin::new(&"K".repeat(43)).unwrap()), "mother").unwrap();
        let viewer = Kind::Browser("a".repeat(36)).name(&owner).unwrap();
        assert!(crate::remote_tab::is_browser(&viewer));
        assert_eq!(target(Under { surface: Some(&viewer), ..page }), None);
        let paired_media = Kind::Media.name(&owner).unwrap();
        assert_eq!(target(Under { surface: Some(&paired_media), ..page }), Some(paired_media.clone()));
        // The native timeline, the Panoramica, no surface, no contact: nothing.
        assert_eq!(target(Under { native_timeline: true, ..page }), None);
        assert_eq!(target(Under { pano: true, ..page }), None);
        assert_eq!(target(Under { surface: None, ..page }), None);
        assert_eq!(target(Under { contact: false, ..page }), None);
        // Over the window, the overlay's page still has it, Panoramica or timeline beneath.
        assert_eq!(target(Under { modal: true, pano: true, native_timeline: true, surface: Some("overlay"), ..page }).as_deref(), Some("overlay"));
    }

    #[test]
    fn a_gesture_stays_with_the_page_it_began_over() {
        let mut gesture = Gesture::default();
        // Media's page at (100, 50), 2:1 (a scaled place); the viewer's elsewhere.
        let places = std::cell::RefCell::new(std::collections::HashMap::from([
            ("media".to_string(), (1u64, (100f32, 50f32))),
            ("viewer".to_string(), (4u64, (600f32, 0f32))),
        ]));
        let now = |at: (f64, f64)| {
            let places = places.borrow().clone();
            move |id: &str| places.get(id).map(|&(generation, (ox, oy))| (generation, Some(((at.0 as f32 - ox) * 2., (at.1 as f32 - oy) * 2.))))
        };
        let began = gesture.route(&event(Phase::Began, 0., 150., 80.), Some(("media".into(), 1)), now((150., 80.)));
        assert_eq!(began, [Step { id: "media".into(), phase: Phase::Began, magnification: 0., x: 100., y: 60. }]);
        // The pointer drifts over the viewer's page: still Media's, at the point under it now.
        let moved = gesture.route(&event(Phase::Changed, 0.05, 650., 10.), Some(("viewer".into(), 4)), now((650., 10.)));
        assert_eq!(moved, [Step { id: "media".into(), phase: Phase::Changed, magnification: 0.05, x: 1100., y: -80. }]);
        // The layout moves Media's page under the fingers: the point follows its place.
        places.borrow_mut().insert("media".into(), (1, (0., 0.)));
        let laid = gesture.route(&event(Phase::Changed, -0.02, 150., 80.), None, now((150., 80.)));
        assert_eq!(laid, [Step { id: "media".into(), phase: Phase::Changed, magnification: -0.02, x: 300., y: 160. }]);
        let ended = gesture.route(&event(Phase::Ended, 0., 150., 80.), None, now((150., 80.)));
        assert_eq!(ended.iter().map(|s| (s.id.as_str(), s.phase)).collect::<Vec<_>>(), [("media", Phase::Ended)]);
        assert_eq!(gesture.page(), None);
        // After its end, steps of no gesture go nowhere.
        assert!(gesture.route(&event(Phase::Changed, 0.1, 150., 80.), Some(("media".into(), 1)), now((150., 80.))).is_empty());
    }

    #[test]
    fn a_gesture_begun_over_no_page_or_whose_page_went_goes_nowhere() {
        let mut gesture = Gesture::default();
        let none = |_: &str| None;
        assert!(gesture.route(&event(Phase::Began, 0., 1., 1.), None, none).is_empty());
        assert!(gesture.route(&event(Phase::Changed, 0.2, 1., 1.), None, none).is_empty());
        assert!(gesture.route(&event(Phase::Ended, 0., 1., 1.), None, none).is_empty());
        // A page opened again under its name mid-gesture is another page: it hears nothing.
        let first = |_: &str| Some((1u64, Some((5f32, 5f32))));
        let again = |_: &str| Some((2u64, Some((5f32, 5f32))));
        assert_eq!(gesture.route(&event(Phase::Began, 0., 5., 5.), Some(("media".into(), 1)), first).len(), 1);
        assert!(gesture.route(&event(Phase::Changed, 0.1, 5., 5.), None, again).is_empty());
        assert!(gesture.route(&event(Phase::Changed, 0.1, 5., 5.), None, first).is_empty());
        // A page not placed now keeps its last point: its end still reaches it, so Chromium's
        // gesture there ends.
        let mut gesture = Gesture::default();
        gesture.route(&event(Phase::Began, 0., 5., 5.), Some(("media".into(), 1)), first);
        let hidden = gesture.route(&event(Phase::Ended, 0., 5., 5.), None, |_: &str| Some((1u64, None)));
        assert_eq!(hidden, [Step { id: "media".into(), phase: Phase::Ended, magnification: 0., x: 5., y: 5. }]);
    }

    /// The whole road in the shell: the window's points, its zoom, the page's place and scale,
    /// the helper's line as the helper reads it (its id with the page's opening, its epoch).
    #[test]
    fn the_helper_hears_each_step_for_the_page_it_began_over_in_its_css_pixels() {
        use crate::protocol::SurfaceQuery;
        use crate::surfaces::{Place, Surfaces};
        use std::io::{BufRead, BufReader};
        let (helper, end) = crate::helper::Helper::piped();
        let mut surfaces = Surfaces::new();
        let media = crate::shell::tab_surface("media-1");
        surfaces.test_open(&helper, &media, SurfaceQuery::Tab { tab: "media-1".into(), conversation: "c".into() });
        surfaces.test_open(&helper, "overlay", SurfaceQuery::Overlay);
        // Media's page at (200, 100) in the window at half its size (a crossing, the Panoramica's
        // way there); the overlay's over the whole window.
        surfaces.test_place_at(&media, Some(Place { scale: 0.5, ..Place::at_home(200., 100., 800., 600.) }));
        surfaces.test_place_at("overlay", Some(Place::at_home(0., 0., 1200., 800.)));
        let zoom = 1.1;
        let mut gesture = Gesture::default();
        // The window's points: (330, 154) logical is (363, 169.4) points at 110 %.
        let at = |x: f32, y: f32, phase: Phase, magnification: f64| Event { phase, magnification, x: (x * zoom) as f64, y: (y * zoom) as f64 };
        let mut step = |event: Event, under: Option<&str>| {
            let point = logical(&event, zoom);
            deliver(&mut gesture, &surfaces, &helper, &event, point, under.map(String::from));
        };
        step(at(330., 154., Phase::Began, 0.), Some(&media));
        step(at(330., 154., Phase::Changed, 0.05), Some("overlay"));
        // The pointer over the overlay's page past Media's, the gesture still Media's, at its edge
        // (its 800 × 600 CSS pixels shown at half their size from (200, 100)).
        step(at(1000., 700., Phase::Changed, -0.0125), Some("overlay"));
        step(at(1000., 700., Phase::Ended, 0.), None);
        // Nothing over no page; a browser tab is never asked (`target`).
        step(at(5., 5., Phase::Began, 0.), None);
        step(at(5., 5., Phase::Changed, 0.2), None);
        drop(helper);
        let lines: Vec<serde_json::Value> = BufReader::new(end).lines().map_while(Result::ok)
            .filter_map(|l| serde_json::from_str::<serde_json::Value>(&l).ok())
            .filter(|v| v["type"] == "surface.pinch").collect();
        let near = |a: &serde_json::Value, b: f64| (a.as_f64().unwrap() - b).abs() < 1e-3;
        assert_eq!(lines.len(), 4, "{lines:?}");
        let expected = [(1, 0., 260., 108.), (2, 0.05, 260., 108.), (2, -0.0125, 799., 599.), (4, 0., 799., 599.)];
        for (line, (phase, magnification, x, y)) in lines.iter().zip(expected) {
            assert_eq!(line["id"], format!("{media}#1"), "{line}");
            assert_eq!(line["phase"], phase, "{line}");
            assert!(near(&line["magnification"], magnification) && near(&line["x"], x) && near(&line["y"], y), "{line}");
            assert_eq!(line["epoch"], 0, "{line}");
            let mut keys: Vec<&str> = line.as_object().unwrap().keys().map(String::as_str).collect();
            keys.sort();
            assert_eq!(keys, ["epoch", "id", "magnification", "phase", "type", "x", "y"]);
        }
    }

    #[test]
    fn a_gesture_that_never_ended_is_cancelled_where_it_was_before_the_next_begins() {
        let mut gesture = Gesture::default();
        let at = |id: &str| match id { "media" => Some((1u64, Some((10f32, 10f32)))), "widgets" => Some((3u64, Some((20f32, 20f32)))), _ => None };
        gesture.route(&event(Phase::Began, 0., 0., 0.), Some(("media".into(), 1)), at);
        gesture.route(&event(Phase::Changed, 0.1, 0., 0.), None, at);
        let next = gesture.route(&event(Phase::Began, 0.01, 0., 0.), Some(("widgets".into(), 3)), at);
        assert_eq!(next, [
            Step { id: "media".into(), phase: Phase::Cancelled, magnification: 0., x: 10., y: 10. },
            Step { id: "widgets".into(), phase: Phase::Began, magnification: 0.01, x: 20., y: 20. },
        ]);
        assert_eq!(gesture.page(), Some("widgets"));
    }
}
