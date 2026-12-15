//! The island's state machine (island/machine.ts). Pure: the host feeds it the queue's ranked
//! activities (`Event::Sync`), the person's gestures and the clock (`Event::Tick`), and draws what
//! `view` derives from the state.
//!
//! ```text
//!   hidden ──sync(≥1)──▶ compact | minimal ──expand/toggle──▶ expanded(user)
//!      ▲                    ▲   │ new alert                    │ collapse / outside
//!      └──sync(0)───────────┤   ▼                              ▼
//!                           └── alert: peek (the pill in front) or open (the card)
//!                                 ──tick past alert_until──▶ next alert | rest
//! ```
use super::model::{priority, Activity, Alert, Kind, Mode, Rest, Severity};

/// How long an alert keeps the island open when it does not say.
pub const DEFAULT_ALERT_MS: f64 = 4000.;
/// When more alerts wait, each gets at most this long.
pub const QUEUED_ALERT_MS: f64 = 2600.;
/// How long an arrival stays in front, compact, when it does not say.
pub const DEFAULT_PEEK_MS: f64 = 2600.;
/// When others wait their turn in front, each gets at most this long.
pub const QUEUED_PEEK_MS: f64 = 1100.;
/// In a burst, how many peeks take their turn in front (the one showing included).
pub const MAX_WAITING_PEEKS: usize = 3;
/// After the pointer leaves an alert whose time ran out, it stays this much longer.
pub const RELEASE_GRACE_MS: f64 = 1200.;

/// Why the island is open: the person opened it, or an alert did (and will close it by itself).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExpandedBy {
    User,
    Alert,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct State {
    pub mode: Mode,
    /// The ranked activities, as the queue last gave them.
    pub activities: Vec<Activity>,
    /// The activity in the main body.
    pub focus_id: Option<String>,
    /// The person chose what to look at («+N»): kept until it leaves or the island closes.
    pub pinned_id: Option<String>,
    pub expanded_by: Option<ExpandedBy>,
    /// When the alert showing now gives the island back.
    pub alert_until: Option<f64>,
    /// Alerts waiting for their turn, in order.
    pub pending_alerts: Vec<String>,
    /// The newest `alert_seq` already seen: what is newer is a new alert.
    pub alert_watermark: u64,
    /// The pointer is on the island, or the window is out of sight: alerts hold still.
    pub held: bool,
    pub held_at: Option<f64>,
    /// A menu or a modal confirmation is open under the island: it makes way. Arrivals only peek
    /// (the card never opens by itself), and an open card goes back to its pill.
    pub quiet: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Event {
    Sync { activities: Vec<Activity>, now: f64 },
    Expand { id: Option<String>, now: f64 },
    Collapse { now: f64 },
    Toggle { id: Option<String>, now: f64 },
    Focus { id: String, now: f64 },
    Tick { now: f64 },
    Hold { now: f64 },
    Release { now: f64 },
    Quiet { on: bool, now: f64 },
}

fn find<'a>(s: &'a State, id: Option<&str>) -> Option<&'a Activity> {
    let id = id?;
    s.activities.iter().find(|a| a.id == id)
}

/// An arrival that brings the pill to the front instead of opening the card.
pub fn is_peek(a: &Activity) -> bool {
    matches!(a.alert, Alert::Peek(_))
}

/// A call is in front: what else arrives only peeks, the call's card is never covered by another.
fn call_in_front(s: &State) -> bool {
    s.activities.first().is_some_and(|a| a.kind == Kind::Call)
}

/// How an alert shows itself now: a peek, or the card.
fn peeks(s: &State, a: &Activity) -> bool {
    a.presentation.is_some() || is_peek(a) || s.quiet || (a.kind != Kind::Call && call_in_front(s))
}

fn alert_ms(a: &Activity, peek: bool) -> f64 {
    a.alert.ms().unwrap_or(if peek { DEFAULT_PEEK_MS } else { DEFAULT_ALERT_MS })
}

fn rest_mode(a: &Activity) -> Mode {
    if a.rest == Rest::Minimal { Mode::Minimal } else { Mode::Compact }
}

/// A timed notification: one with a presentation that does not stay.
fn timed(a: &Activity) -> bool {
    a.presentation.is_some() && !a.persistent
}

/// The island at rest: the pinned activity or the first one, compact or minimal as it rests.
fn rest(mut s: State) -> State {
    let preferred = find(&s, s.pinned_id.as_deref()).or(s.activities.first());
    // A resting mark yields the capsule even to a timed notice without an arrival peek.
    let behind_mark = preferred.filter(|p| p.rest == Rest::Minimal).and_then(|_| s.activities.iter().find(|a| timed(a)));
    let held = if s.held { find(&s, s.pinned_id.as_deref().or(s.focus_id.as_deref())) } else { None };
    let Some(main) = held.or(behind_mark).or(preferred) else {
        return State { mode: Mode::Hidden, focus_id: None, pinned_id: None, expanded_by: None, alert_until: None, pending_alerts: Vec::new(), ..s };
    };
    let (mode, id) = (rest_mode(main), main.id.clone());
    s.mode = mode;
    s.focus_id = Some(id);
    s.expanded_by = None;
    s.alert_until = None;
    s
}

/// Switching away from a timed occurrence puts its unspent turn back in the queue.
fn waiting_after_focus(s: &State, target: &str, pending: &[String]) -> Vec<String> {
    let mut waiting: Vec<String> = pending.iter().filter(|id| id.as_str() != target).cloned().collect();
    if let Some(current) = find(s, s.focus_id.as_deref()) && timed(current) && current.id != target && !waiting.contains(&current.id) {
        waiting.push(current.id.clone());
    }
    waiting
}

/// Opens the island on the next waiting alert, if any is still there; otherwise rests.
fn next_alert(mut s: State, now: f64, take: Option<&str>) -> State {
    let pending: Vec<String> = s.pending_alerts.iter().filter(|id| find(&s, Some(id.as_str())).is_some()).cloned().collect();
    let Some(id) = take.map(str::to_string).or_else(|| pending.first().cloned()) else {
        s.pending_alerts = Vec::new();
        return rest(s);
    };
    let Some(a) = find(&s, Some(&id)) else {
        s.pending_alerts = pending;
        return rest(s);
    };
    let more = pending.len() > 1;
    let peek = peeks(&s, a);
    let ms = alert_ms(a, peek);
    let duration = if more && a.presentation.is_none() { ms.min(if peek { QUEUED_PEEK_MS } else { QUEUED_ALERT_MS }) } else { ms };
    // A timed notification leaves via the queue's visible-time clock, including after preemption.
    let alert_until = if timed(a) { None } else { Some(s.held_at.unwrap_or(now) + duration) };
    let waiting = waiting_after_focus(&s, &id, &pending);
    s.mode = if peek { Mode::Compact } else { Mode::Expanded };
    s.focus_id = Some(id);
    s.expanded_by = Some(ExpandedBy::Alert);
    s.alert_until = alert_until;
    s.pending_alerts = waiting;
    s
}

/// Whether an arrival should get a turn in front. A user-opened card defers queued peeks.
fn queue_arrival(s: &State, candidate: &Activity) -> bool {
    // An alert is showing: the new one waits its turn.
    if s.expanded_by == Some(ExpandedBy::Alert) {
        return true;
    }
    let peek = peeks(s, candidate);
    if s.mode != Mode::Expanded {
        // Over a call only what wants a look comes to the front; news waits behind the «+N».
        if peek && call_in_front(s) && candidate.kind != Kind::Call {
            return candidate.priority >= priority::ATTENTION;
        }
        // At rest a peek always comes forward, briefly: it is small.
        if peek {
            return true;
        }
        // A card that opens by itself: only when nothing higher is in front, or when it blocks.
        return find(s, s.focus_id.as_deref()).is_none_or(|main| candidate.priority >= main.priority) || candidate.priority >= priority::BLOCKING;
    }
    // The person is reading a card: peeks wait quietly; only something blocking, and as important, takes it.
    if peek {
        return Some(candidate.id.as_str()) != s.focus_id.as_deref();
    }
    candidate.priority >= priority::BLOCKING && find(s, s.focus_id.as_deref()).is_none_or(|open| candidate.priority >= open.priority)
}

/// Keep every notification. The legacy burst cap applies only to other compact activities.
fn cap_peeks(ids: Vec<String>, s: &State) -> Vec<String> {
    let mut count = 0;
    ids.into_iter()
        .filter(|id| {
            let Some(a) = find(s, Some(id)) else { return true };
            if a.presentation.is_some() || !peeks(s, a) {
                return true;
            }
            count += 1;
            count <= MAX_WAITING_PEEKS
        })
        .collect()
}

pub fn reduce(s: State, e: Event) -> State {
    match e {
        Event::Sync { activities, now } => {
            let watermark = s.alert_watermark;
            let mut next = State { activities, ..s };
            if next.activities.is_empty() {
                next.pinned_id = None;
                next.pending_alerts = Vec::new();
                return rest(next);
            }
            if next.pinned_id.is_some() && find(&next, next.pinned_id.as_deref()).is_none() {
                next.pinned_id = None;
            }
            // New alerts: whatever alerted after the watermark (ranked, as the queue gives them).
            let fresh: Vec<Activity> = next.activities.iter().filter(|a| a.alert_seq.is_some_and(|n| n > watermark)).cloned().collect();
            if let Some(newest) = fresh.iter().filter_map(|a| a.alert_seq).max() {
                next.alert_watermark = watermark.max(newest);
            }
            let focus = find(&next, next.focus_id.as_deref()).cloned();
            let showing_alert = next.expanded_by == Some(ExpandedBy::Alert) && focus.as_ref().is_some_and(|f| f.alert != Alert::Off);
            let reading = next.expanded_by == Some(ExpandedBy::User) && focus.is_some();
            let mut waiting: Vec<String> = next.pending_alerts.iter().filter(|id| find(&next, Some(id.as_str())).is_some_and(|a| a.alert.is_some() || timed(a))).cloned().collect();
            for a in &fresh {
                // The card showing alerted again (a call that changed state): its time starts again.
                if showing_alert && Some(a.id.as_str()) == next.focus_id.as_deref() {
                    if !timed(a) {
                        next.alert_until = Some(next.held_at.unwrap_or(now) + alert_ms(a, next.mode != Mode::Expanded));
                    }
                } else if a.alert.is_some() && queue_arrival(&next, a) && !waiting.contains(&a.id) {
                    waiting.push(a.id.clone());
                }
                // Otherwise it waits in the queue quietly: the count, «+N».
            }
            let ordered: Vec<String> = next.activities.iter().filter(|a| waiting.contains(&a.id)).map(|a| a.id.clone()).collect();
            next.pending_alerts = cap_peeks(ordered, &next);
            // An alert showing finishes its time; the others wait their turn. A peek in a burst gives way sooner.
            if showing_alert {
                if focus.as_ref().is_some_and(|f| f.presentation.is_none()) && next.mode != Mode::Expanded && !next.pending_alerts.is_empty() && let Some(until) = next.alert_until {
                    next.alert_until = Some(until.min(now + QUEUED_PEEK_MS));
                }
                return next;
            }
            if reading {
                let interrupt = next.pending_alerts.iter().find(|id| find(&next, Some(id.as_str())).is_some_and(|a| !peeks(&next, a))).cloned();
                return match interrupt {
                    Some(id) if !next.held => next_alert(next, now, Some(&id)),
                    _ => next,
                };
            }
            if !next.pending_alerts.is_empty() && !next.held {
                return next_alert(next, now, None);
            }
            rest(next)
        }
        Event::Expand { id, now: _ } => {
            let Some(target) = find(&s, id.as_deref()).or_else(|| find(&s, s.focus_id.as_deref())).or(s.activities.first()).map(|a| a.id.clone()) else { return s };
            let pending = waiting_after_focus(&s, &target, &s.pending_alerts);
            State { mode: Mode::Expanded, pinned_id: if id.is_some() { Some(target.clone()) } else { s.pinned_id.clone() }, focus_id: Some(target), expanded_by: Some(ExpandedBy::User), alert_until: None, pending_alerts: pending, ..s }
        }
        Event::Collapse { now } => {
            if s.mode != Mode::Expanded {
                return s;
            }
            next_alert(State { pinned_id: None, ..s }, now, None)
        }
        Event::Toggle { id, now } => {
            if s.mode == Mode::Expanded && (id.is_none() || id == s.focus_id) {
                return reduce(s, Event::Collapse { now });
            }
            reduce(s, Event::Expand { id, now })
        }
        Event::Focus { id, now } => {
            if find(&s, Some(&id)).is_none() {
                return s;
            }
            if s.mode == Mode::Expanded {
                return reduce(s, Event::Expand { id: Some(id), now });
            }
            rest(State { pinned_id: Some(id), ..s })
        }
        Event::Tick { now } => {
            if s.expanded_by != Some(ExpandedBy::Alert) || s.held || !s.alert_until.is_some_and(|until| now >= until) {
                return s;
            }
            next_alert(s, now, None)
        }
        Event::Quiet { on, now: _ } => {
            if s.quiet == on {
                return s;
            }
            let next = State { quiet: on, ..s };
            // Making way: an open card goes back to its pill; what waits to show only peeks from now.
            if on && next.mode == Mode::Expanded {
                return rest(State { pinned_id: None, ..next });
            }
            next
        }
        Event::Hold { now } => {
            if s.held {
                return s;
            }
            State { held: true, held_at: Some(now), ..s }
        }
        Event::Release { now } => {
            if !s.held {
                return s;
            }
            let was_held_at = s.held_at;
            let presented = find(&s, s.focus_id.as_deref()).is_some_and(|a| a.presentation.is_some());
            let mut next = State { held: false, held_at: None, ..s };
            if let (Some(held_at), true, Some(until)) = (was_held_at, presented, next.alert_until) {
                next.alert_until = Some(until + (now - held_at).max(0.));
            } else if next.expanded_by == Some(ExpandedBy::Alert) && next.alert_until.is_some_and(|until| until < now + RELEASE_GRACE_MS) {
                next.alert_until = Some(now + RELEASE_GRACE_MS);
            }
            // An alert that arrived while held gets its turn now.
            if next.expanded_by != Some(ExpandedBy::Alert) && next.mode != Mode::Expanded && !next.pending_alerts.is_empty() {
                return next_alert(next, now, None);
            }
            next
        }
    }
}

/// When the machine next needs a `Tick`, or none.
pub fn next_wake(s: &State) -> Option<f64> {
    if s.expanded_by == Some(ExpandedBy::Alert) && !s.held { s.alert_until } else { None }
}

/// What to draw, derived from the state.
#[derive(Clone, Debug, PartialEq)]
pub struct View {
    pub mode: Mode,
    pub main: Option<Activity>,
    /// The second activity (compact or minimal only): what the line's «+N» counts from.
    pub secondary: Option<Activity>,
    /// Blocking requests already at rest. Waiting arrivals still have their compact turn ahead.
    pub resting_count: usize,
    /// Activities not on screen.
    pub more: usize,
    /// The main activity's place in the ranked list, and the list's length.
    pub index: usize,
    pub total: usize,
}

pub fn view(s: &State) -> View {
    let main = find(s, s.focus_id.as_deref());
    let total = s.activities.len();
    let resting_count = s
        .activities
        .iter()
        .filter(|a| a.presentation.as_ref().is_some_and(|p| p.severity == Severity::Block) && !s.pending_alerts.contains(&a.id) && !(Some(a.id.as_str()) == s.focus_id.as_deref() && s.expanded_by == Some(ExpandedBy::Alert)))
        .count();
    let Some(main) = main.filter(|_| !s.quiet && s.mode != Mode::Hidden) else {
        return View { mode: Mode::Hidden, main: None, secondary: None, resting_count, more: 0, index: 0, total };
    };
    let index = s.activities.iter().position(|a| a.id == main.id).unwrap_or(0);
    let secondary = if s.mode == Mode::Expanded { None } else { s.activities.iter().find(|a| a.id != main.id) };
    let shown = 1 + usize::from(secondary.is_some());
    View { mode: s.mode, main: Some(main.clone()), secondary: secondary.cloned(), resting_count, more: total.saturating_sub(shown), index, total }
}
