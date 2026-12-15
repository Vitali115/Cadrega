//! Voce & Chiamate 3.5: the window's call layer (`/?surface=call`, CallSurface.tsx). A call's
//! microphone, camera and connection can only live in a page, and its Floating Call Pill (the
//! WebGL2 VoiceOrb, its controls, its transcript) follows the person through every chat: so one
//! page for the window, transparent and as large as the window, over every page (`top`, z 55,
//! just under the notch's 60), and click-through everywhere but where it says it draws
//! (`call.takes`).
//!
//! Its cost at rest is none: no page and no helper until a call is asked for (the composer's
//! call round, on a chat or a Bot's) or comes (`voice.call.ring`, a chat with a call on). It does
//! not close when the chat in front changes; it closes 4 s after the last call ended with nothing
//! asked of it, and what it draws stays shown `EXIT` after it last said it drew anything, so the
//! pill's spring out is seen to its last frame.
//!
//! The pill is the call's one face: no phone in the header, no Voce tab, no line over the
//! composer, nothing on the island (notch/derive.rs). An old page's `call.openPanel` does nothing.
//!
//! The race of the lazy helper is gone: what was asked (`context.call.start`, numbered `n`) stays
//! in the page's context until the page says the call took (`call.state` active or failed), or it
//! is old; a page loaded late reads it all the same, and starts each `n` once.
use crate::composer::ComposerTarget;
use crate::front::Front;
use crate::protocol::SurfaceQuery;
use crate::shell::Shell;
use cocoa::base::id;
use gpui::{AnyElement, Context, InteractiveElement, IntoElement, Window};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::time::{Duration, Instant};

pub const CALL: &str = "call";
/// Over every page of the window, just under the notch's page (notch/mod.rs `Z`, 60).
pub const Z: f32 = 55.;
/// How long the page is kept after its last call ended: a call asked again at once finds it.
pub const GRACE: Duration = Duration::from_secs(4);
/// What the page draws stays shown this long after it last said it drew anything (its takes, or
/// its call on): the pill's spring out (CSS, ~420 ms) plays whole.
pub const EXIT: Duration = Duration::from_millis(600);
/// An ask the page never answered is let go, and said in the composer that asked.
pub const STALE: Duration = Duration::from_secs(30);
/// How long a Bot's ring is a reason for the page, whatever else is said (the core makes it
/// «missed» after 45 s).
pub const RING: Duration = Duration::from_secs(50);
/// The input areas the page's takes get, each its own element: the pill, its menu, a ring.
pub const INPUTS: [&str; 8] = ["call", "call-1", "call-2", "call-3", "call-4", "call-5", "call-6", "call-7"];

/// What starts a call (`context.call.start`).
#[derive(Clone, Debug, PartialEq)]
pub struct CallAsk {
    pub conversation_id: Option<String>,
    pub cwd: Option<String>,
    pub selection: Value,
    /// "inline" on a chat, "bot" on a Bot's (Voce & Chiamate 3.5: never "linked" from here).
    pub mode: Option<String>,
    pub video: bool,
    pub new_linked: bool,
    pub engine: Option<String>,
    pub voice: Option<String>,
}

impl CallAsk {
    #[cfg(test)]
    pub fn chat(id: &str, mode: &str) -> CallAsk {
        CallAsk { conversation_id: Some(id.to_string()), cwd: None, selection: Value::Null, mode: Some(mode.to_string()), video: false, new_linked: false, engine: None, voice: None }
    }
}

#[derive(Clone, Debug)]
struct Pending {
    ask: CallAsk,
    n: u64,
    at_ms: u64,
    asked: Instant,
    /// Whose composer says it when the call does not come.
    from: Option<ComposerTarget>,
}

/// What the page says of its call (`call.state`).
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CallState {
    #[serde(default)]
    pub active: bool,
    #[serde(default)]
    pub phase: Option<String>,
    #[serde(default)]
    pub conversation_id: Option<String>,
    #[serde(default)]
    pub call_id: Option<String>,
    #[serde(default)]
    pub docked: Option<bool>,
    #[serde(default)]
    pub error: Option<String>,
}

/// The window's call layer: what was asked of its page, what it said, and the calls the core told.
#[derive(Default)]
pub struct CallLayer {
    asks: u64,
    pending: Option<Pending>,
    /// What the page said last.
    pub state: CallState,
    /// The calls under way as the core told them (`voice.call.state`), by call: their chat.
    open_calls: HashMap<String, String>,
    /// A Bot ringing (`voice.call.ring`), by call: until when it is a reason for the page.
    rings: HashMap<String, Instant>,
    /// Until when the page is kept after its last reason went.
    hosting: Option<Instant>,
    /// Until when what the page draws stays shown (`EXIT` after it last drew anything).
    shown_until: Option<Instant>,
    /// Where the page takes the pointer, in the window (the page is placed at its top left).
    pub takes: Vec<[f32; 4]>,
    /// Counts each change of what is known of the calls: a composer's facts are read again on it.
    rev: u64,
}

/// Whether the page is wanted now: a call asked, one on, one ringing, or the grace after one.
pub fn wants_page(asked: bool, active: bool, ringing: bool, grace: bool) -> bool {
    asked || active || ringing || grace
}

/// The rectangles a page says it takes, kept only when they make sense: finite, not empty,
/// at most as many as there are input areas.
pub fn valid_takes(rects: &[[f32; 4]]) -> Vec<[f32; 4]> {
    rects.iter().copied().filter(|r| r.iter().all(|v| v.is_finite()) && r[2] > 0. && r[3] > 0.).take(INPUTS.len()).collect()
}

impl CallLayer {
    /// A call asked: numbered, kept until the page answers or it is old.
    pub fn ask(&mut self, ask: CallAsk, from: Option<ComposerTarget>, now: Instant) -> u64 {
        self.asks += 1;
        let at_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
        self.pending = Some(Pending { ask, n: self.asks, at_ms, asked: now, from });
        self.asks
    }

    #[cfg(test)]
    pub fn asked(&self) -> bool {
        self.pending.is_some()
    }

    /// The calls' revision (`rev`).
    pub fn rev(&self) -> u64 {
        self.rev
    }

    /// The ask as the page reads it, or none.
    pub fn start_json(&self) -> Value {
        let Some(p) = &self.pending else { return Value::Null };
        let a = &p.ask;
        let mut start = json!({ "n": p.n, "at": p.at_ms, "selection": a.selection, "video": a.video, "newLinked": a.new_linked });
        let mut put = |key: &str, value: &Option<String>| if let Some(v) = value { start[key] = json!(v) };
        put("conversationId", &a.conversation_id);
        put("cwd", &a.cwd);
        put("mode", &a.mode);
        put("engine", &a.engine);
        put("voice", &a.voice);
        start
    }

    /// The page's word on its call. Answers the ask it was for (active, or failed); returns the
    /// composer to tell of a failure, with its words.
    pub fn heard_state(&mut self, state: CallState) -> Option<(Option<ComposerTarget>, String)> {
        let failed = state.phase.as_deref() == Some("failed");
        let mut tell = None;
        if let Some(p) = &self.pending {
            let same_chat = state.conversation_id.is_none() || p.ask.conversation_id.is_none() || state.conversation_id == p.ask.conversation_id;
            if (state.active || failed) && same_chat {
                if failed {
                    let words = state.error.clone().filter(|e| !e.trim().is_empty()).unwrap_or_else(|| cadrega_i18n::t("shell.launcher.theCallDidntStartCheck").into());
                    tell = Some((p.from.clone(), words));
                }
                self.pending = None;
            }
        } else if failed && let Some(error) = state.error.clone().filter(|e| !e.trim().is_empty()) {
            tell = Some((None, error));
        }
        if self.state != state {
            self.rev += 1;
        }
        self.state = state;
        tell
    }

    /// A call the core told (`voice.call.state`).
    pub fn heard_core(&mut self, call: &cadrega_core_client::VoiceCallState) {
        self.rev += 1;
        if call.is_open() {
            self.open_calls.insert(call.id.clone(), call.conversation_id.clone());
        } else {
            self.open_calls.remove(&call.id);
        }
        if call.status != "ringing" {
            self.rings.remove(&call.id);
        }
    }

    /// A Bot rings (`voice.call.ring`).
    pub fn heard_ring(&mut self, ring: &cadrega_core_client::VoiceCallRing, now: Instant) {
        self.rings.insert(ring.call_id.clone(), now + RING);
    }

    /// The chats with a call under way as the core or the page said.
    pub fn calling(&self, chat: &str) -> bool {
        self.open_calls.values().any(|c| c == chat) || (self.state.active && self.state.conversation_id.as_deref() == Some(chat))
    }

    /// The call under way on a chat, if the core or the page named it.
    #[cfg(test)]
    pub fn call_of(&self, chat: &str) -> Option<String> {
        if self.state.active && self.state.conversation_id.as_deref() == Some(chat) && let Some(id) = &self.state.call_id {
            return Some(id.clone());
        }
        self.open_calls.iter().find(|(_, c)| c.as_str() == chat).map(|(id, _)| id.clone())
    }

    /// An ask grown old, let go: the composer that asked, to say it.
    pub fn stale(&mut self, now: Instant, calling: impl Fn(&str) -> bool) -> Option<Option<ComposerTarget>> {
        let p = self.pending.as_ref()?;
        let answered = p.ask.conversation_id.as_deref().is_some_and(&calling);
        if answered {
            self.pending = None;
            return None;
        }
        if now.duration_since(p.asked) > STALE {
            return self.pending.take().map(|p| p.from);
        }
        None
    }

    /// Wake the dormant Call surface so a guest surface (e.g. Bot Panel starting a call)
    /// can hand off the session to the window-wide Call layer that outlives chat switches.
    pub fn wake(&mut self, now: Instant) {
        let until = now + Duration::from_secs(15);
        self.hosting = Some(self.hosting.map_or(until, |existing| existing.max(until)));
    }

    /// Whether the page is wanted this frame, keeping its grace: a reason now holds it 4 s more.
    pub fn wanted(&mut self, rows_calling: bool, now: Instant) -> (bool, bool) {
        self.rings.retain(|_, until| *until > now);
        let active = self.state.active || !self.open_calls.is_empty() || rows_calling;
        let ringing = !self.rings.is_empty();
        let asked = self.pending.is_some();
        if asked || active || ringing {
            self.hosting = Some(now + GRACE);
        }
        let grace = self.hosting.is_some_and(|until| now < until);
        (wants_page(asked, active, ringing, grace), grace && !asked && !active && !ringing)
    }

    /// The page went (closed, or lost with its helper): what it said goes with it; what was asked stays.
    pub fn page_gone(&mut self) {
        self.takes.clear();
        if self.state != CallState::default() {
            self.rev += 1;
            self.state = CallState::default();
        }
    }

    /// Whether what the page draws shows this frame: while it says it draws (its takes, or its
    /// call on), and `EXIT` after, so the pill's way out is not cut. A page not ready shows nothing.
    pub fn showing(&mut self, ready: bool, now: Instant) -> bool {
        if !ready {
            self.shown_until = None;
            return false;
        }
        if !self.takes.is_empty() || self.state.active {
            self.shown_until = Some(now + EXIT);
            return true;
        }
        self.shown_until.is_some_and(|until| now < until)
    }

    /// Let go of everything but the count (the page closed after its grace).
    pub fn rest(&mut self) {
        self.page_gone();
        self.hosting = None;
        self.shown_until = None;
    }
}

impl Shell {
    /// Whether a realtime voice can be held here now: whenever the call's page can be had.
    pub(crate) fn call_voice_host(&self) -> bool {
        self.helper.accepts_open(CALL)
    }

    /// A call asked (the composer's call round, «Avvia chat vocale»): the page is asked for now
    /// and told the call as soon as it is there.
    pub(crate) fn start_call(&mut self, ask: CallAsk, from: Option<ComposerTarget>, cx: &mut Context<Self>) {
        let n = self.call.ask(ask, from, Instant::now());
        eprintln!("call: asked #{n}");
        self.helper.demand();
        cx.notify();
    }

    /// What a page asks of the call layer (`call.*`): `call.wake` may come from any surface
    /// (e.g. Bot Panel starting a call). Every other request comes from `CALL` alone.
    pub(crate) fn call_request(&mut self, from: &str, request: crate::protocol::Request, cx: &mut Context<Self>) {
        use crate::protocol::Request;
        if matches!(request, Request::CallWake) {
            self.call.wake(Instant::now());
            self.helper.demand();
            cx.notify();
            return;
        }
        if from != CALL {
            return;
        }
        match request {
            Request::CallTakes { rects } => {
                let takes = valid_takes(&rects);
                if takes != self.call.takes {
                    self.call.takes = takes.clone();
                    // None taken: clicked through everywhere.
                    self.surfaces.set_takes(CALL, Some(takes));
                    cx.notify();
                }
            }
            Request::CallState { active, phase, conversation_id, call_id, docked, error } => {
                let state = CallState { active, phase, conversation_id, call_id, docked, error };
                if let Some((from, words)) = self.call.heard_state(state) {
                    // A failure said at once, in the composer that asked (or the chat's).
                    let target = from.or_else(|| self.call.state.conversation_id.as_deref().and_then(Front::here).map(|f| crate::composer::host::target(&f)));
                    if let Some(target) = target {
                        self.composer_dispatch(target, crate::composer::ComposerIntent::Notice(Some(words)), cx);
                    }
                }
                cx.notify();
            }
            // Voce & Chiamate 3.5: there is no Voce tab any more; an old page asking for one is
            // answered with nothing (its call stays in its pill, its transcript in the timeline).
            Request::CallOpenPanel { conversation_id, call_id, mode } => {
                eprintln!("call: call.openPanel ({conversation_id}, {call_id:?}, {mode:?}) opens no tab any more: nothing done");
            }
            Request::CallOpenChat { conversation_id } => {
                if let Some(front) = Front::here(&conversation_id) {
                    self.later_brought(&front);
                    self.go_to(front, 1., 0., cx);
                }
            }
            _ => {}
        }
    }

    /// The core's stream: a call's state or a Bot's ring opens the page at once.
    pub(crate) fn call_heard(&mut self, event: &cadrega_core_client::StreamEvent) -> bool {
        use cadrega_core_client::{StreamEvent, VoiceCallPush};
        let StreamEvent::Push(push) = event else { return false };
        match push.voice_call() {
            Some(VoiceCallPush::State(call)) => {
                self.call.heard_core(&call);
                if call.is_open() {
                    self.helper.demand();
                }
                true
            }
            Some(VoiceCallPush::Ring(ring)) => {
                eprintln!("call: a Bot rings ({})", ring.conversation_id);
                self.call.heard_ring(&ring, Instant::now());
                self.helper.demand();
                true
            }
            _ => false,
        }
    }

    /// Each frame: the call's page when it is wanted, at the window's size over every page;
    /// closed after its grace.
    pub(crate) fn place_call(&mut self, view: id, window: &mut Window, cx: &mut Context<Self>) {
        let now = Instant::now();
        let rows_calling = self.model.as_ref().is_some_and(|m| m.state.conversations.iter().any(|c| c.voice.is_some()));
        let calling = |chat: &str| self.model.as_ref().and_then(|m| m.state.conversation(chat)).is_some_and(|c| c.voice.is_some());
        let stale = self.call.stale(now, calling);
        if let Some(from) = stale {
            eprintln!("call: an ask was never answered");
            if let Some(target) = from {
                self.composer_dispatch(target, crate::composer::ComposerIntent::Notice(Some(cadrega_i18n::t("shell.launcher.theCallDidntStartCheck").into())), cx);
            }
        }
        let (page, only_grace) = self.call.wanted(rows_calling, now);
        if !page || self.core.is_none() {
            if self.surfaces.has(CALL) {
                eprintln!("call: its page closes (no call)");
                self.surfaces.close(&self.helper, CALL);
            }
            self.call.rest();
            return;
        }
        self.helper.demand();
        let size = (self.frame.width.max(1.), self.frame.height.max(1.));
        self.surfaces.open(&self.helper, CALL, SurfaceQuery::Call, size);
        let theme = if self.theme.mode == crate::kit::css::Mode::Light { "light" } else { "dark" };
        let front = self.current.local().unwrap_or_default().to_string();
        let call = json!({ "front": front, "theme": theme, "windowSize": [size.0, size.1], "start": self.call.start_json(), "dock": Value::Null });
        self.surfaces.context(&self.helper, CALL, json!({ "call": call, "visible": true, "theme": theme }));
        if only_grace {
            crate::refresh::ambient_in(window, cx, "call-host", now + GRACE, |_: &mut Shell, cx| cx.notify());
        }
        if let Some(p) = &self.call.pending {
            // Looked at again when it would be old, to say so.
            crate::refresh::ambient_in(window, cx, "call-ask", p.asked + STALE + Duration::from_millis(50), |_: &mut Shell, cx| cx.notify());
        }
        if view.is_null() {
            return;
        }
        let ready = self.surfaces.is_ready(CALL);
        let showing = self.call.showing(ready, now);
        if let Some(until) = self.call.shown_until.filter(|until| *until > now) {
            // Looked at again when the pill's way out is over, to hide what is left of it.
            crate::refresh::ambient_in(window, cx, "call-exit", until + Duration::from_millis(16), |_: &mut Shell, cx| cx.notify());
        }
        let place = crate::surfaces::Place {
            size,
            at: (0., 0.),
            scale: 1.,
            opacity: if showing { 1. } else { 0. },
            radius: 0.,
            top: true,
            z: Z,
            cut: 0.,
            hole: None,
            window: None,
        };
        self.surfaces.place(view, &self.helper, CALL, place);
        // An empty list takes nothing: until it says, and whenever nothing of it shows.
        let takes = if ready { self.call.takes.clone() } else { Vec::new() };
        self.surfaces.set_takes(CALL, Some(takes));
    }

    /// The pointer's areas over what the page takes: one element each, over everything.
    pub(crate) fn call_inputs(&self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        if !self.surfaces.is_ready(CALL) {
            return Vec::new();
        }
        self.call.takes.iter().zip(INPUTS).map(|([x, y, w, h], name)| self.surface_input(name, (*x, *y, *w, *h), cx).occlude().into_any_element()).collect()
    }

    /// Whether a point of the window is the call page's.
    pub(crate) fn call_takes(&self, x: f32, y: f32) -> bool {
        self.surfaces.is_ready(CALL) && self.call.takes.iter().any(|[rx, ry, rw, rh]| x >= *rx && y >= *ry && x < rx + rw && y < ry + rh)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state(v: Value) -> CallState {
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn the_page_is_wanted_only_for_a_call_and_its_grace() {
        let mut layer = CallLayer::default();
        let t0 = Instant::now();
        // At rest: nothing, no page.
        assert_eq!(layer.wanted(false, t0), (false, false));
        // Asked: the page, until answered; then its call holds it, across any change of chat.
        layer.ask(CallAsk::chat("a", "inline"), None, t0);
        assert_eq!(layer.wanted(false, t0).0, true);
        assert!(layer.heard_state(state(json!({ "active": true, "phase": "live", "conversationId": "a", "callId": "k" }))).is_none());
        assert!(!layer.asked() && layer.calling("a") && layer.call_of("a").as_deref() == Some("k"));
        assert_eq!(layer.wanted(false, t0 + Duration::from_secs(60)), (true, false));
        // Ended: 4 s of grace, then no page.
        layer.heard_state(state(json!({ "active": false, "phase": "ended" })));
        let end = t0 + Duration::from_secs(61);
        assert_eq!(layer.wanted(false, end), (true, true));
        assert_eq!(layer.wanted(false, end + GRACE + Duration::from_millis(1)), (false, false));
        // A chat's row with a voice keeps it as a call does.
        assert!(layer.wanted(true, end + GRACE * 3).0);
    }

    #[test]
    fn a_ring_from_a_bot_opens_the_page_and_its_end_lets_it_go() {
        let mut layer = CallLayer::default();
        let t0 = Instant::now();
        let ring = cadrega_core_client::VoiceCallRing { call_id: "r".into(), conversation_id: "bot".into(), bot_name: "Ada".into(), ..Default::default() };
        layer.heard_ring(&ring, t0);
        assert!(layer.wanted(false, t0).0);
        let ended = cadrega_core_client::VoiceCallState { id: "r".into(), conversation_id: "bot".into(), status: "missed".into(), ..Default::default() };
        layer.heard_core(&ended);
        assert_eq!(layer.wanted(false, t0 + GRACE + Duration::from_secs(1)), (false, false));
        // An open call the core told holds it, and names the chat.
        let live = cadrega_core_client::VoiceCallState { id: "k".into(), conversation_id: "c".into(), status: "live".into(), ..Default::default() };
        layer.heard_core(&live);
        assert!(layer.calling("c") && layer.call_of("c").as_deref() == Some("k"));
        assert!(layer.wanted(false, t0 + Duration::from_secs(600)).0);
    }

    #[test]
    fn the_ask_stays_in_the_context_until_answered_and_a_failure_is_said_at_once() {
        let mut layer = CallLayer::default();
        let t0 = Instant::now();
        assert_eq!(layer.start_json(), Value::Null);
        let mut ask = CallAsk::chat("a", "linked");
        ask.engine = Some("grok".into());
        ask.new_linked = true;
        let n = layer.ask(ask, None, t0);
        let start = layer.start_json();
        assert_eq!((start["n"].as_u64(), start["conversationId"].as_str(), start["mode"].as_str(), start["engine"].as_str(), start["newLinked"].as_bool()), (Some(n), Some("a"), Some("linked"), Some("grok"), Some(true)));
        assert!(start["at"].as_u64().unwrap() > 0 && start.get("voice").is_none());
        // A word about another chat's call does not answer it.
        layer.heard_state(state(json!({ "active": true, "conversationId": "b" })));
        assert!(layer.asked());
        // Failed: let go, and said with the page's words.
        let told = layer.heard_state(state(json!({ "active": false, "phase": "failed", "conversationId": "a", "error": "Microfono negato" })));
        assert_eq!(told.map(|(_, w)| w).as_deref(), Some("Microfono negato"));
        assert_eq!(layer.start_json(), Value::Null);
        // Old and never answered: let go.
        layer.ask(CallAsk::chat("a", "inline"), None, t0);
        assert!(layer.stale(t0 + Duration::from_secs(5), |_| false).is_none() && layer.asked());
        assert!(layer.stale(t0 + STALE + Duration::from_secs(1), |_| false).is_some() && !layer.asked());
        // Its chat's call shows: answered.
        layer.ask(CallAsk::chat("a", "inline"), None, t0);
        assert!(layer.stale(t0, |chat| chat == "a").is_none() && !layer.asked());
    }

    #[test]
    fn the_takes_are_checked_and_the_pill_goes_out_whole() {
        let mut layer = CallLayer::default();
        let t0 = Instant::now();
        // Not ready: nothing shows. Drawing (a call on, or what it takes): shown.
        assert!(!layer.showing(false, t0));
        layer.heard_state(state(json!({ "active": true, "docked": true })));
        assert!(layer.showing(true, t0));
        // The call over and the pill's takes gone at once: still shown while it springs out…
        layer.heard_state(state(json!({ "active": false, "phase": "ended" })));
        assert!(layer.showing(true, t0 + Duration::from_millis(300)));
        assert!(layer.showing(true, t0 + EXIT - Duration::from_millis(1)));
        // …and hidden once its way out is over.
        assert!(!layer.showing(true, t0 + EXIT + Duration::from_millis(1)));
        // Up to 8 rectangles: the pill and its open popover.
        assert_eq!(INPUTS.len(), 8);
        let rects = [[0., 0., 10., 10.], [1., 1., 0., 5.], [f32::NAN, 0., 1., 1.], [5., 5., 300., 60.]];
        assert_eq!(valid_takes(&rects), vec![[0., 0., 10., 10.], [5., 5., 300., 60.]]);
        assert_eq!(valid_takes(&[[0., 0., 1., 1.]; 20]).len(), INPUTS.len());
        layer.takes = valid_takes(&rects);
        layer.page_gone();
        assert!(layer.takes.is_empty() && !layer.state.active);
    }

    #[test]
    fn waking_the_dormant_layer_opens_it_for_a_guest_call_start() {
        let mut layer = CallLayer::default();
        let t0 = Instant::now();
        assert_eq!(layer.wanted(false, t0), (false, false));
        layer.wake(t0);
        assert_eq!(layer.wanted(false, t0 + Duration::from_secs(2)), (true, true));
        assert_eq!(layer.wanted(false, t0 + Duration::from_secs(16)), (false, false));
    }
}
