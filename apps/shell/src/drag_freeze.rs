//! A handle held (the panel's divider, a paired chat's divider, the sidebar's edge): the
//! composers' pages keep the layout they had when it was pressed, and the window alone follows
//! the pointer until it is let go.
//!
//! Before (2026-12-03, `problema chat composer .mov`): every move of the pointer gave the column
//! a new width, and every new width told the composer's page a new layout (`surface.context`,
//! and for the side chat's page `surface.size` as well), at the display's 120 Hz. The helper's
//! queue (apps/desktop/surface-queue.ts) runs a page's messages strictly in order, each one a
//! synchronous React render of the composer; under load the page fell behind, the footer it
//! reported was for a width long gone, and the composer was drawn detached from the divider,
//! catching up a second after the hand stopped.
//!
//! Now, while a handle is held:
//! - **Nothing is told for a width.** On the first frame of the hold each composer page's slot
//!   is noted (`Slot`: the chat it was told, its layout's generation, the page's own life). A
//!   layout for that page that differs from the one it has only by its sizes is held back
//!   (`Freeze::hold`); anything else (another chat, the keyboard elsewhere, the page opened
//!   again) is told at once, and the slot is noted again from that tell (`Freeze::told`).
//! - **The window places what the page laid out**, centred at 1:1 if it fits. A narrower
//!   column shows the entire footer scaled to fit, including the controls at both ends.
//!   The page's focus, marked text, caret, uploads and dictation are never touched.
//! - **Released**, the next frame tells each page once, at the width the hold ended on (the
//!   side chat's size and layout together), and the panel's width is kept once (`finish_resize`).
//!
//! What the pages say back is taken by generation (`accepts`): a report for a layout older than
//! the one the page last reported for is late and dropped, so the footer of a width given before
//! a second hold never overwrites what the page laid out since. A page reporting during a hold
//! reports for the layout it already has: its footer's own height (a line typed, an approval)
//! changes, never its width.
use crate::front::Front;

/// What a hold began on: when any of it changes the slots noted are another layout's.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Scope {
    pub current: Front,
    pub open: bool,
    pub full: bool,
    pub swapped: bool,
    pub active: Option<String>,
}

/// A composer page's layout as last told: the chat in it, the generation of that layout, and
/// the page's own life (`Surfaces::generation`: a page opened again is another page).
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Slot {
    pub owner: String,
    pub generation: u64,
    pub life: Option<u64>,
}

/// What a frame found of the hold (`Freeze::frame`).
#[derive(Debug, PartialEq)]
pub(crate) enum Phase {
    /// No handle held.
    Free,
    /// The hold's first frame: its slots noted.
    Armed,
    Holding,
    /// The chat in front or its panel changed under the hold: every slot dropped.
    Invalidated,
    /// The hold ended: the pages whose layout waited for it, each told once from this frame.
    Released(Vec<String>),
}

#[derive(Debug, Default)]
pub(crate) struct Freeze {
    scope: Option<Scope>,
    slots: Vec<(String, Slot)>,
    held: Vec<String>,
    /// How many layouts were held back, over the shell's life (the tests and `frame_log` read it).
    pub(crate) holds: u64,
}

impl Freeze {
    pub(crate) fn armed(&self) -> bool {
        self.scope.is_some()
    }

    /// Once a frame, before any page is told: armed on a hold's first frame (`slots` noted then),
    /// every slot dropped when what it began on changed, let go when the hold ended.
    pub(crate) fn frame(&mut self, holding: bool, scope: Scope, slots: impl FnOnce() -> Vec<(String, Slot)>) -> Phase {
        match (holding, &self.scope) {
            (false, None) => Phase::Free,
            (false, Some(_)) => {
                self.scope = None;
                self.slots.clear();
                Phase::Released(std::mem::take(&mut self.held))
            }
            (true, None) => {
                self.scope = Some(scope);
                self.slots = slots();
                self.held.clear();
                Phase::Armed
            }
            (true, Some(was)) if *was != scope => {
                self.scope = Some(scope);
                self.slots.clear();
                Phase::Invalidated
            }
            (true, Some(_)) => Phase::Holding,
        }
    }

    /// Whether a page's new layout, which differs from the one it has only by its sizes, waits
    /// for the release: the page is still in the slot noted (same chat, same layout, same page).
    pub(crate) fn hold(&mut self, surface: &str, now: &Slot) -> bool {
        if self.scope.is_none() || !self.slots.iter().any(|(s, slot)| s == surface && slot == now) {
            return false;
        }
        if !self.held.iter().any(|s| s == surface) {
            self.held.push(surface.to_string());
        }
        self.holds += 1;
        true
    }

    /// A page was told a layout (not one held back): during a hold its slot is that layout now.
    pub(crate) fn told(&mut self, surface: &str, slot: Slot) {
        if self.scope.is_none() {
            return;
        }
        self.slots.retain(|(s, _)| s != surface);
        self.slots.push((surface.to_string(), slot));
    }
}

/// A frozen footer needs its entire source rectangle. Cropping a 560 pt box to
/// 422 pt loses 69 pt on the left and, if the page has shrunk too, on the right.
/// Use the same transform for the layer, the timeline inset and pointer mapping.
#[derive(Clone, Copy, Debug)]
pub(crate) struct ComposerFit {
    pub x: f32,
    pub width: f32,
    pub offset: f32,
    pub page: f32,
    pub scale: f32,
}

pub(crate) fn composer_fit(x: f32, laid: f32, column: f32, page: f32) -> ComposerFit {
    if column > 0. && laid > column + 1. {
        ComposerFit { x, width: laid, offset: 0., page: page.max(x + laid), scale: column / laid }
    } else {
        let (x, width, offset) = anchor(x, laid, column, page);
        ComposerFit { x, width, offset, page: page.max(x + width), scale: 1. }
    }
}

/// A document's box, laid out `laid` wide from the page's `bx`, shown in a column `column`
/// wide (the page's units, at the place's scale 1): centred on the column at 1:1 and cut to it.
/// Returns the part of the page shown (its x and width) and how far right of the column's left
/// it is drawn, unscaled. A box laid out at the column's width (within the rounding of a
/// report) is shown as it always was: from `bx`, at most `page` wide.
pub(crate) fn anchor(bx: f32, laid: f32, column: f32, page: f32) -> (f32, f32, f32) {
    let column = column.max(0.);
    if !(laid > 0.) || (laid - column).abs() <= 1. {
        return (bx, column.min(page), 0.);
    }
    if column >= laid {
        (bx, laid, (column - laid) / 2.)
    } else {
        (bx + (laid - column) / 2., column, 0.)
    }
}

/// Whether a page's report for layout `generation` is taken: not older than the page's visit
/// (`epoch`: the chat with the keyboard changed since), nor than the report already taken.
pub(crate) fn accepts(epoch: u64, taken: Option<u64>, generation: u64) -> bool {
    generation >= epoch && taken.is_none_or(|t| t <= generation)
}

/// The window's frames presented with its layers (vendor/CADREGA.md, `set_present_with_layers`):
/// asked for by each part of a frame that needs it, decided once, at the frame's end, so that no
/// part turns off what another turned on.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct PresentLayers {
    /// A page shows in a timeline's list (an island, the diff's preview, a message's editor).
    pub islands: bool,
}

impl PresentLayers {
    pub(crate) fn islands(&mut self, on: bool) {
        self.islands |= on;
    }

    /// While a handle is held the composers' pages move with the divider: in the same frame.
    pub(crate) fn decide(self, holding: bool) -> bool {
        self.islands || holding
    }
}

impl crate::shell::Shell {
    /// Once a frame, before any page is told: the hold followed (`Freeze::frame`), its slots
    /// noted on its first frame.
    pub(crate) fn freeze_frame(&mut self) {
        let web_footer = !crate::composer::host::enabled()
            || !self.column.computers.is_empty() || self.surfaces.has(crate::side::SIDE_COMPOSER);
        let holding = (self.resizing.is_some() || self.frame.chrome.is_some()) && web_footer;
        if !holding && !self.drag_freeze.armed() {
            return;
        }
        let panel = self.panel_of(&self.current);
        let scope = Scope { current: self.current.clone(), open: panel.open, full: panel.full, swapped: panel.swapped, active: panel.active.clone() };
        let slots = if holding && !self.drag_freeze.armed() { self.composer_slots() } else { Vec::new() };
        let phase = self.drag_freeze.frame(holding, scope, || slots);
        crate::motion::frame_log(|| format!("  hold {phase:?}"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scope(chat: &str) -> Scope {
        Scope { current: Front::here(chat).unwrap(), open: true, full: false, swapped: false, active: Some("tab".into()) }
    }
    fn slot(owner: &str, generation: u64) -> Slot {
        Slot { owner: owner.into(), generation, life: Some(1) }
    }

    #[test]
    fn a_hold_keeps_each_slot_noted_and_lets_go_once() {
        let mut f = Freeze::default();
        assert_eq!(f.frame(false, scope("a"), Vec::new), Phase::Free);
        assert!(!f.hold("composer", &slot("a", 3)), "nothing waits with no handle held");
        assert_eq!(f.frame(true, scope("a"), || vec![("composer".into(), slot("a", 3)), ("composer:side".into(), slot("s", 7))]), Phase::Armed);
        for _ in 0..40 {
            assert_eq!(f.frame(true, scope("a"), || unreachable!()), Phase::Holding);
            assert!(f.hold("composer", &slot("a", 3)));
            assert!(f.hold("composer:side", &slot("s", 7)));
        }
        assert_eq!(f.holds, 80);
        // Another chat, another layout, a page opened again: told at once.
        assert!(!f.hold("composer", &slot("b", 3)));
        assert!(!f.hold("composer", &slot("a", 4)));
        assert!(!f.hold("composer", &Slot { life: Some(2), ..slot("a", 3) }));
        assert_eq!(f.frame(false, scope("a"), Vec::new), Phase::Released(vec!["composer".into(), "composer:side".into()]));
        assert!(!f.armed() && !f.hold("composer", &slot("a", 3)));
        assert_eq!(f.frame(false, scope("a"), Vec::new), Phase::Free);
    }

    #[test]
    fn what_the_hold_began_on_changing_drops_its_slots_and_a_tell_notes_them_again() {
        let mut f = Freeze::default();
        f.frame(true, scope("a"), || vec![("composer".into(), slot("a", 3))]);
        assert_eq!(f.frame(true, scope("b"), || unreachable!()), Phase::Invalidated);
        assert!(!f.hold("composer", &slot("a", 3)));
        f.told("composer", slot("b", 4));
        assert!(f.hold("composer", &slot("b", 4)));
        let panel = Scope { full: true, ..scope("b") };
        assert_eq!(f.frame(true, panel, || unreachable!()), Phase::Invalidated);
        assert!(!f.hold("composer", &slot("b", 4)));
        // Out of a hold, a tell notes nothing.
        f.frame(false, scope("b"), Vec::new);
        f.told("composer", slot("b", 5));
        f.frame(true, scope("b"), Vec::new);
        assert!(!f.hold("composer", &slot("b", 5)));
    }

    #[test]
    fn sidebar_drag_keeps_both_end_controls_inside_the_page_and_the_clip() {
        // Fixed 800 pt window, the sidebar dragged from 240 to 378 pt.
        for x in [0., 12.] {
            for column in [560., 540., 501., 500., 499., 422., 380., 560., 650.] {
                let fit = composer_fit(x, 560., column, column);
                assert!(fit.x + fit.width <= fit.page);
                assert_eq!(fit.x, x);
                assert_eq!(fit.width, 560.);
                let shown = fit.width * fit.scale;
                assert!((fit.offset + shown / 2. - column / 2.).abs() < 1e-3);
                for edge in [0., 44., 516., 560.] {
                    let screen = fit.offset + edge * fit.scale;
                    assert!(screen >= 0. && screen <= column + 1e-3);
                    assert!((((screen - fit.offset) / fit.scale + fit.x) - (x + edge)).abs() < 1e-3);
                }
                // Release and the next layout report restore the page to 1:1.
                let settled = composer_fit(0., column, column, column);
                assert_eq!((settled.width, settled.offset, settled.page, settled.scale), (column, 0., column, 1.));
            }
        }
        // A transcript can still be cropped, unlike a footer with edge buttons.
        assert_eq!(anchor(0., 560., 422., 560.), (69., 422., 0.));
        assert_eq!(anchor(4., 640., 640.4, 1400.), (4., 640.4, 0.));
        assert_eq!(anchor(4., 640., 900., 700.), (4., 640., 130.));
        assert_eq!(anchor(4., 0., 900., 700.), (4., 700., 0.));
    }

    /// A second hold pressed before the page reported for the layout the first one ended on:
    /// that report is taken when it comes, and a late one for an older layout never overwrites it.
    #[test]
    fn a_late_report_from_before_a_second_hold_is_refused() {
        let epoch = 1;
        let mut taken = Some(5); // laid out at the first press's width
        // First hold released: generation 6 told at its width. The second hold is pressed, the
        // page still at 5: its footer changes (a line typed) and it says so, for 5.
        assert!(accepts(epoch, taken, 5));
        // Its report for 6 comes during the second hold.
        assert!(accepts(epoch, taken, 6));
        taken = Some(6);
        // A report for 5, late (from before the second hold), is refused.
        assert!(!accepts(epoch, taken, 5));
        // Nor a report from before the chat with the keyboard changed.
        assert!(!accepts(7, None, 6));
    }

    #[test]
    fn no_part_of_a_frame_turns_off_the_layers_another_asked_for() {
        let mut p = PresentLayers::default();
        assert!(!p.decide(false));
        assert!(p.decide(true), "a held divider alone");
        p.islands(true);
        p.islands(false);
        assert!(p.decide(false), "an island alone, whatever was said after it");
        assert!(p.decide(true));
    }
}
