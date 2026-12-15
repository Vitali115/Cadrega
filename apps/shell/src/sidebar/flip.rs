//! A chat changing group in Activity (r9-sidebar's `moveMany`): its state changes first, in
//! place; then it is lifted into a card (the fork's tone), the rows round it open and close, it
//! travels to its place in the gap already opened, and is put down; the counts change when it
//! lands. Rows and headers are laid out where they belong at once; each is then drawn offset from
//! there, the offset starting where it was drawn and going to nothing (`motion.rs`): an
//! interrupted move starts again from where everything is drawn.
//!
//! Which rows changed group is known as the list is built (`moved`); where each was and is, as it
//! is laid out (`Flip`'s prepaint, against the list's own origin, `FlipRoot`, so scrolling moves
//! nothing). A row whose place changes without a move in that frame (a group folding, a row
//! arriving) is not animated here: what moves it has its own motion.
use super::motion::{self, times};
use gpui::{AnyElement, App, Bounds, Element, ElementId, GlobalElementId, InspectorElementId, IntoElement, LayoutId, Pixels, Window, point, px};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::time::{Duration, Instant};

thread_local! {
    /// The list's origin as this frame lays it out (`FlipRoot`).
    static ORIGIN: Cell<f32> = const { Cell::new(0.) };
    /// Each row's and header's place last laid out, from the list's origin, and the list's build
    /// it was laid out in: a place older than the build before is no place (a row scrolled out
    /// of sight and back, or out of the drawn part of a long list, did not move from it).
    static PLACES: RefCell<HashMap<String, (f32, u64)>> = RefCell::new(HashMap::new());
    /// The list's builds, counted (`begin`).
    static BUILD: Cell<u64> = const { Cell::new(0) };
    /// Each row's group as last built, and when it last changed group.
    static GROUPS: RefCell<HashMap<String, (String, Option<Instant>)>> = RefCell::new(HashMap::new());
    /// A row changed group in the frame being built: the others round it open and close.
    static EVENT: Cell<Option<Instant>> = const { Cell::new(None) };
    /// The instant of the build: every move found in it began then.
    static NOW: Cell<Option<Instant>> = const { Cell::new(None) };
    /// The rows the held chats let go in this build (`released`): their state has nothing to
    /// change first, they are lifted at once (activity.ts `settleReading`, `moveMany` at 0).
    static RELEASED: RefCell<std::collections::HashSet<String>> = RefCell::new(std::collections::HashSet::new());
    /// The groups drawn in the build before and in this one (key, label), in order.
    static DRAWN: RefCell<(Vec<(String, String)>, Vec<(String, String)>)> = RefCell::new((Vec::new(), Vec::new()));
    /// The groups a move emptied, still drawn while they go.
    static GOING: RefCell<Vec<Going>> = RefCell::new(Vec::new());
    /// The list leaving a view change is being built (`picture`).
    static PICTURE: Cell<bool> = const { Cell::new(false) };
}

/// Builds the list leaving a view change (mod.rs, the slide) as a picture of itself: nothing of
/// it is scanned, said moved, counted among the groups drawn, nor laid out as a place to fly
/// from. Its rows share their keys with the list coming in (a chat saved «Per dopo» is in
/// Activity too, `chat:<key>` in both): read into the same memory, each frame of the slide the
/// two lists would move every such row from one's group to the other's, and the list coming in
/// would draw the other's groups as emptied by that move, headers without rows closing upward
/// (Activity's In corso, Completate, Inattivo over «Per dopo»).
pub fn picture<R>(build: impl FnOnce() -> R) -> R {
    let was = PICTURE.replace(true);
    let built = build();
    PICTURE.set(was);
    built
}

/// A group a move emptied, drawn while it goes: its header still while the row lifts, then
/// fading and closing its room and the gap beside it in the 260 the rows round it open and close,
/// gone at height zero before the landing (`gone:<key>`, 1 → 0).
#[derive(Clone, Debug, PartialEq)]
pub struct Going {
    pub key: String,
    pub label: String,
    /// The group drawn before it that is still listed (none: it was the first).
    pub after: Option<String>,
}

/// Coming to a grouping from another: nothing was where it is now, nothing moved, and no group
/// of the other is going here (an Activity group a move was emptying as the view changed is not
/// drawn over «Per dopo»).
pub fn forget() {
    PLACES.with(|p| p.borrow_mut().clear());
    GROUPS.with(|g| g.borrow_mut().clear());
    DRAWN.with(|d| *d.borrow_mut() = (Vec::new(), Vec::new()));
    GOING.with(|g| g.borrow_mut().drain(..).for_each(|gone| motion::remove(&format!("gone:{}", gone.key))));
}

/// When the list's build begins: no move yet; the places laid out before the build before go.
pub fn begin() {
    EVENT.set(None);
    DRAWN.with(|d| {
        let mut d = d.borrow_mut();
        let this = std::mem::take(&mut d.1);
        if !this.is_empty() {
            d.0 = this;
        }
    });
    NOW.set(Some(Instant::now()));
    RELEASED.with(|r| r.borrow_mut().clear());
    let build = BUILD.get() + 1;
    BUILD.set(build);
    PLACES.with(|p| p.borrow_mut().retain(|_, (_, at)| *at + 1 >= build));
}

/// Every row of the list (`chat:<key>`, its group's key), out of sight, folded or past a long
/// list's drawn part too, before anything of the list is built: a row's change of group is known
/// where it happens (the headers' counts wait for it, a folded group's included), and the rows
/// no longer listed are forgotten.
pub fn scan(rows: &[(String, String)]) {
    if PICTURE.get() {
        return;
    }
    for (key, group) in rows {
        moved(key, group);
    }
    let listed: std::collections::HashSet<&str> = rows.iter().map(|(k, _)| k.as_str()).collect();
    GROUPS.with(|g| g.borrow_mut().retain(|k, _| listed.contains(k.as_str())));
    motion::forget_rows(&listed);
    super::rows::forget_marks(&listed);
}

/// Activity's groups of one part of the list as this build draws them (key, label), the part
/// told by its keys (a Computer's in «Per computer» `<pin>/group/…`): the groups a move of this
/// build emptied start going, those a chat entered again while they went turn back from where
/// they are drawn, and those gone are forgotten. Answers the ones going, each with its share of
/// its height (1 drawn whole).
pub fn groups(part: &[(String, String)]) -> Vec<(Going, f32)> {
    fn of(key: &str) -> &str {
        key.find("/group/").map_or("", |at| &key[..at + 7])
    }
    if PICTURE.get() {
        return Vec::new();
    }
    let track = |key: &str| format!("gone:{key}");
    let Some(prefix) = part.first().map(|(k, _)| of(k).to_string()) else { return Vec::new() };
    DRAWN.with(|d| d.borrow_mut().1.extend(part.iter().cloned()));
    let listed = |key: &str| part.iter().any(|(k, _)| k == key);
    let before: Vec<(String, String)> = DRAWN.with(|d| d.borrow().0.iter().filter(|(k, _)| of(k) == prefix).cloned().collect());
    GOING.with(|g| {
        let mut going = g.borrow_mut();
        // Entered again while it went: back from where it is drawn.
        going.retain(|gone| {
            if !listed(&gone.key) {
                return true;
            }
            let drawn = motion::drawn(&track(&gone.key)).map_or(1., |(v, _)| v);
            motion::start(&track(&gone.key), drawn, 1., Duration::ZERO, times::TRAVEL.mul_f32(1. - drawn));
            false
        });
        // Emptied by this build's move: still while the row lifts, then away with the gap.
        if let Some(event) = EVENT.get() {
            let now = NOW.get().unwrap_or_else(Instant::now);
            for (n, (key, label)) in before.iter().enumerate() {
                if listed(key) || going.iter().any(|g| g.key == *key) {
                    continue;
                }
                let after = before[..n].iter().rev().find(|(k, _)| listed(k)).map(|(k, _)| k.clone());
                going.push(Going { key: key.clone(), label: label.clone(), after });
                motion::start(&track(key), 1., 0., (times::STATE + times::LIFT).saturating_sub(now.saturating_duration_since(event)), times::TRAVEL);
            }
        }
        // Gone at height zero: forgotten.
        going.retain(|gone| {
            let stays = motion::drawn(&track(&gone.key)).is_some_and(|(v, moving)| moving || v > 0.);
            if !stays {
                motion::remove(&track(&gone.key));
            }
            stays
        });
        going.iter().filter(|gone| of(&gone.key) == prefix).map(|gone| (gone.clone(), motion::drawn(&track(&gone.key)).map_or(0., |(v, _)| v))).collect()
    })
}

/// A listed group's share of its header's height: below 1 while it comes back after a chat
/// entered it again as it went.
pub fn header(key: &str) -> f32 {
    motion::drawn(&format!("gone:{key}")).map_or(1., |(v, _)| v)
}

/// When a going group's track ends (its height zero), for the tests.
#[cfg(test)]
fn gone_at(key: &str) -> Option<Instant> {
    motion::ends(&format!("gone:{key}"))
}

/// The rows (`chat:<key>`) the held chats let go once the opening rested, for this build: their
/// trip starts with the lift, without the 220 of a state that changes first.
pub fn released(keys: impl IntoIterator<Item = String>) {
    RELEASED.with(|r| r.borrow_mut().extend(keys));
}

/// Whether `key` was let go by the held chats in this build.
pub fn is_released(key: &str) -> bool {
    RELEASED.with(|r| r.borrow().contains(key))
}

/// The row `key` is built in `group`: when it changed group, the moment its move began (now, or
/// an earlier one still under way). A row seen for the first time did not move. A row let go by
/// the held chats began its move a state's time ago: it is lifted at once, and the rows round it
/// and the counts keep the same timeline from there.
pub fn moved(key: &str, group: &str) -> Option<Instant> {
    if PICTURE.get() {
        return None;
    }
    let now = NOW.get().unwrap_or_else(Instant::now);
    GROUPS.with(|g| {
        let mut g = g.borrow_mut();
        let entry = g.entry(key.to_string()).or_insert_with(|| (group.to_string(), None));
        if entry.0 != group {
            let start = if is_released(key) && !crate::motion::reduced_cached() { now.checked_sub(times::STATE).unwrap_or(now) } else { now };
            *entry = (group.to_string(), Some(start));
            if EVENT.get().is_none() {
                EVENT.set(Some(start));
            }
            // While its timeline runs the list keeps drawing (and its lift is drawn); under Reduce
            // Motion it fades in where it goes, and the list draws through that fade.
            if crate::motion::reduced_cached() {
                motion::start_quiet(&format!("quiet:{key}"), 0., 1., Duration::ZERO, times::QUIET);
            } else {
                motion::start(&format!("lift:{key}"), 0., 1., Duration::ZERO, whole());
                // Not laid out in the build before (out of sight, folded, past a long list's drawn
                // part): it has no place to fly from, and drawn where it goes at once it would lie
                // over the rows still there. It comes in there as the gap opens.
                if !laid_before(key) {
                    motion::start(&format!("appear:{key}"), 0., 1., (times::STATE + times::LIFT + times::GAP).saturating_sub(now - start), times::TRAVEL);
                }
            }
        }
        entry.1.filter(|at| now.saturating_duration_since(*at) < whole())
    })
}

/// How far a moved row has come in where it goes: under Reduce Motion its fade (`quiet`), else
/// for a row that had no place to fly from its coming in as the gap opens (`appear`); 1 for any
/// other row.
pub fn quiet(key: &str, moving: bool) -> f32 {
    if !moving {
        return 1.;
    }
    let track = if crate::motion::reduced_cached() { "quiet" } else { "appear" };
    motion::drawn(&format!("{track}:{key}")).map_or(1., |(v, _)| v)
}

/// Whether `key` was laid out in the list's build before this one.
fn laid_before(key: &str) -> bool {
    let build = BUILD.get();
    PLACES.with(|p| p.borrow().get(key).is_some_and(|(_, at)| *at + 1 >= build))
}

/// When the moves of the frame being built began, if any.
pub fn event() -> Option<Instant> {
    EVENT.get()
}

/// A move's whole timeline: state, lift, gap, trip, landing; under Reduce Motion the moved row's
/// fade where it goes (activity.ts, «quiet»).
pub fn whole() -> Duration {
    if crate::motion::reduced_cached() { times::QUIET } else { times::STATE + times::LIFT + times::GAP + times::TRAVEL + times::LAND }
}

/// When the cards of the moves begun in this frame land: the counts change then.
pub fn landing() -> Option<Instant> {
    // Under Reduce Motion the moved rows fade in where they go: the counts change as they end.
    let trip = if crate::motion::reduced_cached() { times::QUIET } else { times::STATE + times::LIFT + times::GAP + times::TRAVEL };
    EVENT.get().map(|at| at + trip)
}

/// How far a moved row is lifted into a card at `gone` into its timeline (0 its ground, 1 the
/// card's): up in 120 after its state, held through its trip, down in 180 as it lands.
pub fn lift(gone: Duration) -> f32 {
    // Under Reduce Motion nothing is lifted: the row fades in where it goes (`quiet`).
    if crate::motion::reduced_cached() {
        return 0.;
    }
    let ease = |t: f32| crate::motion::bezier(motion::EASE, t.clamp(0., 1.));
    let ms = |d: Duration| d.as_secs_f32();
    let (up, top, down) = (times::STATE, times::STATE + times::LIFT, times::STATE + times::LIFT + times::GAP + times::TRAVEL);
    if gone < up {
        0.
    } else if gone < top {
        ease(ms(gone - up) / ms(times::LIFT))
    } else if gone < down {
        1.
    } else {
        1. - ease(ms(gone - down) / ms(times::LAND))
    }
}

/// Lays its child out where the list puts it and draws it offset from there while it moves.
pub struct Flip {
    key: String,
    /// It changed group in this frame's build (its trip waits for its lift).
    moved: bool,
    /// Built into the list leaving a view change (`picture`): laid out where it is, still.
    still: bool,
    child: Option<AnyElement>,
}

pub fn flip(key: impl Into<String>, moved: bool, child: impl IntoElement) -> Flip {
    Flip { key: key.into(), moved, still: PICTURE.get(), child: Some(child.into_any_element()) }
}

/// The list whose rows and headers `Flip` places against its origin.
pub struct FlipRoot(Option<AnyElement>);

pub fn root(child: impl IntoElement) -> FlipRoot {
    FlipRoot(Some(child.into_any_element()))
}

impl IntoElement for FlipRoot {
    type Element = Self;
    fn into_element(self) -> Self {
        self
    }
}

impl Element for FlipRoot {
    type RequestLayoutState = AnyElement;
    type PrepaintState = ();
    fn id(&self) -> Option<ElementId> {
        None
    }
    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }
    fn request_layout(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, window: &mut Window, cx: &mut App) -> (LayoutId, AnyElement) {
        let mut child = self.0.take().expect("laid out once");
        (child.request_layout(window, cx), child)
    }
    fn prepaint(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, bounds: Bounds<Pixels>, child: &mut AnyElement, window: &mut Window, cx: &mut App) {
        ORIGIN.set(f32::from(bounds.origin.y));
        child.prepaint(window, cx);
    }
    fn paint(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, _: Bounds<Pixels>, child: &mut AnyElement, _: &mut (), window: &mut Window, cx: &mut App) {
        child.paint(window, cx);
    }
}

impl IntoElement for Flip {
    type Element = Self;
    fn into_element(self) -> Self {
        self
    }
}

impl Element for Flip {
    type RequestLayoutState = AnyElement;
    type PrepaintState = ();
    fn id(&self) -> Option<ElementId> {
        None
    }
    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }
    fn request_layout(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, window: &mut Window, cx: &mut App) -> (LayoutId, AnyElement) {
        let mut child = self.child.take().expect("laid out once");
        (child.request_layout(window, cx), child)
    }
    fn prepaint(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, bounds: Bounds<Pixels>, child: &mut AnyElement, window: &mut Window, cx: &mut App) {
        if self.still {
            child.prepaint(window, cx);
            return;
        }
        let place = f32::from(bounds.origin.y) - ORIGIN.get();
        let track = format!("flip:{}", self.key);
        let build = BUILD.get();
        let before = PLACES.with(|p| p.borrow_mut().insert(self.key.clone(), (place, build))).filter(|(_, at)| *at + 1 >= build).map(|(was, _)| was);
        if let (Some(was), Some(event)) = (before, EVENT.get())
            && (was - place).abs() > 0.5
        {
            // From where it is drawn now (an earlier move's offset included) to its place: a
            // moved row after its state and its lift, the gap opened first; the others round it
            // as its lift ends.
            let drawn = motion::drawn(&track).map_or(0., |(o, _)| o);
            let gone = Instant::now().saturating_duration_since(event);
            let delay = if self.moved { times::STATE + times::LIFT + times::GAP } else { times::STATE + times::LIFT };
            motion::start(&track, was + drawn - place, 0., delay.saturating_sub(gone), times::TRAVEL);
        }
        let offset = motion::drawn(&track).map_or(0., |(o, _)| o);
        window.with_element_offset(point(px(0.), px(offset)), |window| child.prepaint(window, cx));
    }
    fn paint(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, _: Bounds<Pixels>, child: &mut AnyElement, _: &mut (), window: &mut Window, cx: &mut App) {
        // GPUI stored the translated bounds in prepaint. Offsets are invalid in paint.
        child.paint(window, cx);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The reader's fourth finding: under Reduce Motion nothing is lifted nor stays in flight; the
    /// moved row fades in where it goes in 150 and the counts change as it ends (activity.ts,
    /// «quiet»).
    #[test]
    fn under_reduce_motion_a_moved_row_fades_in_where_it_goes() {
        crate::motion::reduced_for_test(true);
        forget();
        begin();
        scan(&[("chat:q".to_string(), "status:done".to_string())]);
        begin();
        scan(&[("chat:q".to_string(), "status:inactive".to_string())]);
        let at = event().expect("a move");
        assert_eq!(whole(), times::QUIET);
        assert_eq!(landing(), Some(at + times::QUIET));
        for ms in [0, 100, 300, 700] {
            assert_eq!(lift(Duration::from_millis(ms)), 0.);
        }
        assert!(motion::drawn("lift:chat:q").is_none());
        assert!(motion::drawn("quiet:chat:q").is_some_and(|(_, moving)| moving));
        assert!(quiet("chat:q", true) < 0.5);
        assert_eq!(quiet("chat:q", false), 1.);
        crate::motion::reduced_for_test(false);
    }

    /// Let go by the held chats once the opening rested, a row is lifted at once (activity.ts
    /// `settleReading`: `moveMany` at 0): its landing 420 ms after the rest, not 640.
    #[test]
    fn a_row_let_go_after_the_rest_is_lifted_at_once() {
        crate::motion::reduced_for_test(false);
        let rows = |g: &str| vec![("chat:r".to_string(), g.to_string())];
        forget();
        begin();
        scan(&rows("status:done"));
        begin();
        released(["chat:r".to_string()]);
        let now = NOW.get().unwrap();
        scan(&rows("status:inactive"));
        let start = moved("chat:r", "status:inactive").expect("moving");
        assert_eq!(now - start, times::STATE);
        assert_eq!(landing(), Some(now + times::LIFT + times::GAP + times::TRAVEL));
        assert_eq!(times::LIFT + times::GAP + times::TRAVEL, Duration::from_millis(420));
        // Lifted from the first frame on: half way up 60 ms in.
        assert!(lift(now - start + Duration::from_millis(60)) > 0.);
        // A row moved by its state keeps the state's 220 first.
        begin();
        scan(&rows("status:done"));
        let start = moved("chat:r", "status:done").unwrap();
        assert_eq!(start, NOW.get().unwrap());
        assert_eq!(lift(Duration::from_millis(60)), 0.);
    }

    /// A group a move emptied goes with the gap (web's `0fdf040f` tests, the same three): a
    /// frame after the move its header is still drawn whole; it is gone at height zero before
    /// the landing, so nothing moves after; a chat entering it again as it goes turns it back.
    #[test]
    fn an_emptied_group_goes_with_the_gap_and_comes_back_from_where_it_is() {
        crate::motion::reduced_for_test(false);
        let groups = |keys: &[&str]| keys.iter().map(|k| (k.to_string(), k.to_uppercase())).collect::<Vec<_>>();
        let rows = |g: &str| vec![("chat:e".to_string(), g.to_string()), ("chat:f".to_string(), "status:inactive".to_string())];
        forget();
        begin();
        scan(&rows("status:done"));
        assert!(super::groups(&groups(&["status:running", "status:done", "status:inactive"])).is_empty());
        // The move empties Completate: drawn whole, after In corso.
        begin();
        scan(&rows("status:inactive"));
        let going = super::groups(&groups(&["status:running", "status:inactive"]));
        assert_eq!(going.len(), 1);
        assert_eq!(going[0].0, Going { key: "status:done".into(), label: "STATUS:DONE".into(), after: Some("status:running".into()) });
        assert_eq!(going[0].1, 1.);
        // Away in the 260 the rows round it move in, gone before the landing.
        let (gone, landing) = (gone_at("status:done").unwrap(), landing().unwrap());
        let due = event().unwrap() + times::STATE + times::LIFT + times::TRAVEL;
        assert!(gone >= due && gone - due < Duration::from_millis(5), "{:?}", gone - due);
        assert!(gone < landing);
        // A frame later, still there; a chat enters it again: it comes back from where it is.
        begin();
        assert_eq!(super::groups(&groups(&["status:running", "status:inactive"])).len(), 1);
        begin();
        scan(&rows("status:done"));
        assert!(super::groups(&groups(&["status:running", "status:done", "status:inactive"])).is_empty());
        assert_eq!(header("status:done"), 1.);
        assert!(gone_at("status:done").is_some_and(|at| at <= Instant::now() + times::TRAVEL));
    }

    type Pairs = Vec<(String, String)>;
    fn pairs(of: &[(&str, &str)]) -> Pairs {
        of.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
    }
    fn activity() -> (Pairs, Pairs) {
        let rows = pairs(&[("chat:s", "status:done"), ("chat:r", "status:running"), ("chat:i", "status:inactive")]);
        (rows, pairs(&[("status:running", "In corso"), ("status:done", "Completate"), ("status:inactive", "Inattivo")]))
    }
    fn later_view() -> (Pairs, Pairs) {
        // The saved chat is in Activity too: `chat:s` in both lists.
        (pairs(&[("chat:s", "later:saved")]), pairs(&[("later:saved", "Salvate")]))
    }

    /// One frame of the slide as mod.rs draws it: the build begins, the view changed at its first
    /// frame (flip_view: `forget`), the list coming in is built, then the one leaving as a
    /// picture. Answers the groups the list coming in draws going, and whether a move was found.
    fn slide_frame(first: bool, coming: &(Pairs, Pairs), leaving: &(Pairs, Pairs)) -> (Vec<String>, bool) {
        begin();
        if first {
            forget();
        }
        scan(&coming.0);
        let going: Vec<String> = groups(&coming.1).into_iter().map(|(g, _)| g.key).collect();
        for (key, group) in &coming.0 {
            assert_eq!(moved(key, group), None, "{key} said moved in the list coming in");
        }
        picture(|| {
            scan(&leaving.0);
            assert!(groups(&leaving.1).is_empty(), "the picture draws no group going");
            for (key, group) in &leaving.0 {
                assert_eq!(moved(key, group), None, "{key} said moved in the picture");
            }
        });
        (going, event().is_some())
    }

    /// The owner's recording of 2 Dec 2026: swiping right from Activity to «Per dopo» (or from
    /// Projects through Activity), Activity's In corso, Completate and Inattivo were drawn without
    /// rows over «Per dopo», closing upward, before the saved chat came. The list leaving the
    /// change was read into the same memory as the one coming in: the saved chat, in both, moved
    /// from Salvate to Completate and back at every frame, and the list coming in drew Activity's
    /// groups as emptied by that move. Built as a picture, the list leaving moves nothing, both
    /// ways and across a slide taken over by another.
    #[test]
    fn the_list_leaving_a_view_change_moves_nothing_in_the_list_coming_in() {
        crate::motion::reduced_for_test(false);
        let (activity, later) = (activity(), later_view());
        let none = (Vec::new(), Vec::new());
        // Activity at rest.
        forget();
        for _ in 0..2 {
            begin();
            scan(&activity.0);
            assert!(groups(&activity.1).is_empty());
        }
        // Activity → «Per dopo», every frame of the slide.
        for n in 0..12 {
            assert_eq!(slide_frame(n == 0, &later, &activity), (Vec::new(), false), "frame {n}");
        }
        assert!(GROUPS.with(|g| g.borrow().get("chat:s").is_some_and(|(group, at)| group == "later:saved" && at.is_none())));
        // «Per dopo» → Activity: nothing goes either way back.
        for n in 0..12 {
            assert_eq!(slide_frame(n == 0, &activity, &later), (Vec::new(), false), "frame {n} back");
        }
        // Projects → Activity (Projects' list touches nothing of this, flip.rs is Activity's),
        // taken over halfway by Activity → «Per dopo»: Activity leaves as a picture.
        for n in 0..4 {
            assert_eq!(slide_frame(n == 0, &activity, &none), (Vec::new(), false), "frame {n} from Projects");
        }
        for n in 0..12 {
            assert_eq!(slide_frame(n == 0, &later, &activity), (Vec::new(), false), "frame {n} on to «Per dopo»");
        }
        // Built into the same memory, as before: from the second frame «Per dopo» draws
        // Activity's three groups going, the bug of the recording.
        begin();
        forget();
        scan(&later.0);
        groups(&later.1);
        scan(&activity.0);
        groups(&activity.1);
        begin();
        scan(&later.0);
        let going: Vec<String> = groups(&later.1).into_iter().map(|(g, _)| g.key).collect();
        assert_eq!(going, ["status:running", "status:done", "status:inactive"]);
        forget();
    }

    /// An Activity group a move was emptying as the view changed is not drawn over «Per dopo»:
    /// coming to another view forgets the groups going and their tracks.
    #[test]
    fn a_group_going_as_the_view_changes_is_not_drawn_in_the_new_view() {
        crate::motion::reduced_for_test(false);
        let rows = |g: &str| pairs(&[("chat:s", g), ("chat:i", "status:inactive")]);
        let activity_groups = |keys: &[&str]| activity().1.into_iter().filter(|(k, _)| keys.contains(&k.as_str())).collect::<Pairs>();
        forget();
        begin();
        scan(&rows("status:done"));
        groups(&activity_groups(&["status:done", "status:inactive"]));
        begin();
        scan(&rows("status:inactive"));
        assert_eq!(groups(&activity_groups(&["status:inactive"])).len(), 1, "Completate goes");
        // The swipe to «Per dopo» at once.
        let (going, moving) = slide_frame(true, &later_view(), &(rows("status:inactive"), activity_groups(&["status:inactive"])));
        assert_eq!((going, moving), (Vec::new(), false));
        assert_eq!(header("status:done"), 1.);
        assert!(motion::drawn("gone:status:done").is_none());
    }

    /// The reader's eighth and sixth findings: a row that changes group where no row of it is
    /// built (folded, out of sight) is known before the headers are, and a place older than the
    /// build before is no place to fly from.
    #[test]
    fn a_change_of_group_unbuilt_is_known_first_and_old_places_go() {
        let rows = |a: &str| vec![("chat:a".to_string(), a.to_string()), ("chat:b".to_string(), "status:inactive".to_string())];
        forget();
        begin();
        scan(&rows("status:done"));
        assert!(event().is_none());
        begin();
        scan(&rows("status:inactive"));
        assert!(event().is_some() && landing().is_some());
        // A chat no longer listed is forgotten.
        begin();
        scan(&rows("status:inactive")[1..]);
        assert!(GROUPS.with(|g| !g.borrow().contains_key("chat:a")));
        // A place laid out in this build is kept one more, then goes.
        PLACES.with(|p| p.borrow_mut().insert("chat:b".into(), (40., BUILD.get())));
        begin();
        assert!(PLACES.with(|p| p.borrow().contains_key("chat:b")));
        begin();
        assert!(PLACES.with(|p| !p.borrow().contains_key("chat:b")));
    }

    #[test]
    fn a_moved_row_is_lifted_after_its_state_held_through_its_trip_and_put_down_as_it_lands() {
        let ms = |n: u64| Duration::from_millis(n);
        assert_eq!(lift(ms(0)), 0.);
        assert_eq!(lift(ms(219)), 0.);
        assert!(lift(ms(280)) > 0. && lift(ms(280)) < 1.);
        assert_eq!(lift(ms(340)), 1.);
        assert_eq!(lift(ms(639)), 1.);
        assert!(lift(ms(730)) < 1. && lift(ms(730)) > 0.);
        assert_eq!(lift(ms(821)), 0.);
        assert_eq!(whole(), ms(820));
    }

    #[test]
    fn a_row_that_changes_group_is_said_moved_and_one_seen_first_is_not() {
        begin();
        assert_eq!(moved("chat:t1", "status:done"), None);
        assert!(EVENT.get().is_none());
        assert!(moved("chat:t1", "status:inactive").is_some());
        assert!(landing().is_some());
        // Built again in its new group while its timeline runs: still moving, no new event.
        begin();
        assert!(moved("chat:t1", "status:inactive").is_some());
        assert!(EVENT.get().is_none());
    }
}
