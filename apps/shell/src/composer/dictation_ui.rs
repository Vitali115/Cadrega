//! The dictation capsule where the microphone was (DictationStrip.tsx, voice.css
//! `.dictation-capsule`, dictation.css): recording, cancel, the engine's mark, live bars and
//! the stop that writes the text; stopped, the bars close on the total while the text comes;
//! with the cleanup on, «Sistemo il testo…» and then its review («Originale» puts back the
//! words as said); done, it folds into the microphone with a tick; a failure stays in it with
//! what went wrong, Riprova when audio was kept, and the cross that lets it go.
//!
//! `Capsule::of` reads what to show from the take's status, `geometry` lays its parts out by
//! the stylesheet's numbers, `element` draws them in the theme's capsule ink. The bars move
//! with the frames (the window's own rate, 120 Hz on a ProMotion screen), eased by time so
//! they breathe the same at any rate.
use super::dictation::{DictationWatch, Intent, Phase, Status};
use super::text::{TextMetrics, TextSpec};
use crate::kit::Theme;
use crate::kit::assets::icon;
use crate::kit::elements::{paint_surface, tip};
use crate::kit::fonts::Tracking;
use crate::kit::theme::Surface;
use crate::motion::Rect;
use cadrega_core_client::voice::{FailureKind, VoiceError};
use gpui::{
    AnyElement, App, Bounds, Div, FontWeight, Hsla, InteractiveElement, IntoElement, ParentElement, PathBuilder, Pixels, SharedString, Stateful, StatefulInteractiveElement, Styled, Window,
    canvas, div, point, prelude::FluentBuilder, px,
};
use std::cell::RefCell;
use std::rc::Rc;
use std::time::{Duration, Instant};

/// `.dictation-capsule { height: 34px; border-radius: 17px }`, its round buttons 26 px.
pub const HEIGHT: f32 = 34.;
const ROUND: f32 = 26.;
/// `.dictation-capsule-middle`: the bars' box and the total's.
const MIDDLE: (f32, f32) = (73., 22.);
const ENGINE: f32 = 14.;
/// Fifteen bars, 3 px wide and 2 px apart: 73 px.
pub const BARS: usize = 15;
/// The total's beat and the fold into the microphone (voiceRecorder.ts `CLOSING_MS`).
pub const CLOSING: Duration = Duration::from_millis(760);
const LABEL: TextSpec = TextSpec::new(13., 400.);
const PILL: TextSpec = TextSpec::new(12.5, 400.);

/// What a press in the capsule asks.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum CapsuleAction {
    /// The cross while it records or transcribes: nothing said is kept.
    Cancel,
    /// The stop: the text goes into the message.
    Stop,
    Retry,
    RetryWithChatGpt,
    /// The cross on a failure: it goes, with the audio it kept.
    Dismiss,
    /// The cross on «Sistemo il testo…»: the words go in as said.
    SkipCleanup,
    /// «Originale»: the words as said in place of the cleaned text.
    Original,
    /// The tick on a review: the text stays as it is.
    Keep,
}

/// What the capsule shows.
#[derive(Clone, Debug, PartialEq)]
pub enum Capsule {
    /// The microphone is open (or opening: `starting`, its stop not armed yet).
    Live { engine: Option<&'static str>, starting: bool },
    /// Stopped: the total while the text comes; `send` when it goes as soon as it is there.
    Transcribing { engine: Option<&'static str>, total: String, send: bool },
    /// The text went in: the total and a tick, folding into the microphone (`progress` 0–1).
    Closing { engine: Option<&'static str>, total: String, progress: f32 },
    Cleaning { send: bool },
    Review { cleaned: bool, reason: Option<String> },
    Failed { engine: Option<&'static str>, label: String, error: String, retry: bool, chatgpt: bool },
}

/// 0:07, 12:40: minutes and seconds, as a voice memo counts (DictationStrip.tsx `clock`).
pub fn clock(seconds: f32) -> String {
    let whole = seconds.max(0.).round() as u64;
    format!("{}:{:02}", whole / 60, whole % 60)
}

/// The provider's mark an engine shows (voice/engines.ts `ENGINE_MARKS`).
pub fn engine_mark(engine: &str) -> Option<&'static str> {
    Some(match engine {
        "codex" => "codex",
        "claude" => "claude",
        "grok" => "grok",
        "meta" => "meta",
        "gemini" => "antigravity",
        _ => return None,
    })
}

/// An engine by the short name the capsule says (`ENGINE_SHORT`).
pub fn engine_short(mark: &str) -> &'static str {
    match mark {
        "codex" => "ChatGPT",
        "claude" => "Claude",
        "grok" => "Grok",
        "meta" => "Meta",
        "antigravity" => "Gemini",
        _ => "",
    }
}

/// A failure in two words (voice/dictation.ts `LABELS`, `describe`), for a place too small for
/// the sentence, and the sentence itself for the hover.
pub fn failure_words(error: Option<&VoiceError>) -> (String, String) {
    let Some(error) = error else { return (cadrega_i18n::t("shell.orchestra.failed").into(), cadrega_i18n::t("shell.composer.dictationFailed").into()) };
    let message = error.message.as_str();
    if message.starts_with(cadrega_i18n::t("shell.composer.microphoneAccessDenied")) {
        return (cadrega_i18n::t("shell.composer.microphoneBlocked").into(), cadrega_i18n::t("shell.composer.microphoneAccessDeniedAllowIt").into());
    }
    if message.starts_with(cadrega_i18n::t("shell.composer.microphoneUnavailable")) {
        return (cadrega_i18n::t("shell.composer.microphoneUnavailable").into(), cadrega_i18n::t("shell.composer.theMicrophoneIsBusyOr").into());
    }
    if message.starts_with(cadrega_i18n::t("shell.composer.noSpeechDetected")) {
        return (cadrega_i18n::t("shell.composer.noSpeech").into(), message.into());
    }
    let label = match error.kind {
        FailureKind::SignedOut => cadrega_i18n::t("shell.composer.signInRequired"),
        FailureKind::Expired => cadrega_i18n::t("shell.composer.signInExpired"),
        FailureKind::Unavailable => cadrega_i18n::t("shell.composer.unavailable"),
        FailureKind::Timeout => cadrega_i18n::t("shell.composer.noResponse"),
        FailureKind::Network => cadrega_i18n::t("shell.sidebar.unreachable"),
        FailureKind::Rejected => cadrega_i18n::t("shell.composer.declined"),
        _ => cadrega_i18n::t("shell.composer.notTranscribed"),
    };
    (label.into(), if message.is_empty() { cadrega_i18n::t("shell.composer.transcriptionFailed").into() } else { message.into() })
}

impl Capsule {
    /// What a dictation shows now. `closing`: the text just went in (how far the fold is, and
    /// the dictation's seconds); `settings_engine`: who Settings name, while the take has not
    /// said; `chatgpt`: ChatGPT can transcribe here, so another engine's failure offers it.
    pub fn of(status: &Status, closing: Option<(f32, f32)>, settings_engine: Option<&str>, chatgpt: bool) -> Option<Capsule> {
        let engine = status.engine.as_deref().or(settings_engine).and_then(engine_mark);
        let send = status.intent == Intent::Send;
        Some(match status.phase {
            Phase::Recording => Capsule::Live { engine, starting: status.last_level_at.is_none() },
            Phase::Transcribing => Capsule::Transcribing { engine, total: clock(status.seconds), send },
            Phase::Cleaning => Capsule::Cleaning { send },
            Phase::Review => {
                let review = status.review.as_ref()?;
                Capsule::Review { cleaned: review.cleaned, reason: review.reason.clone() }
            }
            Phase::Failed => {
                let failed = status.error.as_ref().and_then(|e| e.engine.as_deref()).and_then(engine_mark);
                let (label, error) = failure_words(status.error.as_ref());
                Capsule::Failed { engine: failed, label, error, retry: status.retryable, chatgpt: status.retryable && chatgpt && failed.is_some_and(|e| e != "codex") }
            }
            Phase::Idle => {
                let (progress, seconds) = closing?;
                Capsule::Closing { engine, total: clock(seconds), progress }
            }
        })
    }

    /// Recording, or its text still on its way: the round button sends once it is there
    /// (Composer.tsx `dictating`).
    pub fn busy(&self) -> bool {
        matches!(self, Capsule::Live { .. } | Capsule::Transcribing { .. } | Capsule::Cleaning { .. })
    }

    /// It moves by itself: the window keeps drawing while it shows.
    pub fn animated(&self) -> bool {
        matches!(self, Capsule::Live { .. } | Capsule::Transcribing { .. } | Capsule::Closing { .. } | Capsule::Cleaning { .. })
    }
}

/// A part of the capsule, each a target of its own where it can be pressed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Part {
    Cancel,
    Engine,
    Middle,
    /// The round button at the end: stop, busy, or the tick.
    Round,
    Alert,
    Label,
    Retry,
    ChatGpt,
    Original,
}

#[derive(Clone, Debug, PartialEq)]
pub struct CapsuleGeometry {
    pub width: f32,
    /// Each part's box, from the capsule's top left.
    pub parts: Vec<(Part, Rect)>,
}

impl CapsuleGeometry {
    pub fn rect(&self, part: Part) -> Option<Rect> {
        self.parts.iter().find(|(p, _)| *p == part).map(|(_, r)| *r)
    }
}

#[cfg(test)]
pub const RETRY: &str = "Riprova";
pub fn retry_label() -> &'static str { cadrega_i18n::t("common.retry") }
#[cfg(test)]
pub const RETRY_CHATGPT: &str = "Riprova con ChatGPT";
pub fn retry_chatgpt() -> &'static str { cadrega_i18n::t("shell.composer.retryWithChatGPT") }
#[cfg(test)]
pub const ORIGINAL: &str = "Originale";
pub fn original_label() -> &'static str { cadrega_i18n::t("shell.composer.original") }
#[cfg(test)]
pub const CLEANING: &str = "Sistemo il testo…";
pub fn cleaning() -> &'static str { cadrega_i18n::t("shell.composer.cleaningUpText") }

/// A pill button's width (`.dictation-capsule-retry { padding: 0 10px }`), with its icon.
fn pill_width(text: &str, glyph: bool, m: &TextMetrics) -> f32 {
    10. + if glyph { 12. + 5. } else { 0. } + m.width(text, PILL) + 10.
}

/// The capsule's parts by the stylesheet's numbers: `padding: 0 4px` and `gap: 8px`; a
/// failure's `gap: 7px; padding-left: 10px`; a review's `gap: 6px; padding-left: 12px`.
pub fn geometry(capsule: &Capsule, m: &TextMetrics) -> CapsuleGeometry {
    let mut parts = Vec::new();
    let mut x;
    let mut put = |part: Part, w: f32, h: f32, x: &mut f32, gap: f32| {
        parts.push((part, Rect { x: *x, y: (HEIGHT - h) / 2., w, h }));
        *x += w + gap;
    };
    let gap;
    match capsule {
        Capsule::Live { engine, .. } | Capsule::Transcribing { engine, .. } | Capsule::Closing { engine, .. } => {
            (x, gap) = (4., 8.);
            put(Part::Cancel, ROUND, ROUND, &mut x, gap);
            if engine.is_some() {
                put(Part::Engine, ENGINE, ENGINE, &mut x, gap);
            }
            put(Part::Middle, MIDDLE.0, MIDDLE.1, &mut x, gap);
            put(Part::Round, ROUND, ROUND, &mut x, gap);
        }
        Capsule::Cleaning { .. } => {
            (x, gap) = (4., 8.);
            put(Part::Cancel, ROUND, ROUND, &mut x, gap);
            // `.dictation-capsule-cleaning { padding: 0 2px }`.
            put(Part::Label, m.width(cleaning(), LABEL) + 4., 18., &mut x, gap);
            put(Part::Round, ROUND, ROUND, &mut x, gap);
        }
        Capsule::Review { cleaned, .. } => {
            (x, gap) = (12., 6.);
            let label = if *cleaned { cadrega_i18n::t("shell.composer.textCleanedUp") } else { cadrega_i18n::t("shell.composer.textUnchanged") };
            put(Part::Label, m.width(label, LABEL) + 4., 18., &mut x, gap);
            if *cleaned {
                put(Part::Original, pill_width(original_label(), true, m), ROUND, &mut x, gap);
            }
            put(Part::Round, ROUND, ROUND, &mut x, gap);
        }
        Capsule::Failed { engine, label, retry, chatgpt, .. } => {
            (x, gap) = (10., 7.);
            put(Part::Alert, 15., 15., &mut x, gap);
            if engine.is_some() {
                put(Part::Engine, ENGINE, ENGINE, &mut x, gap);
            }
            // `.dictation-capsule-label { max-width: 180px }`.
            put(Part::Label, m.width(label, LABEL).min(180.), 18., &mut x, gap);
            if *retry {
                put(Part::Retry, pill_width(retry_label(), false, m), ROUND, &mut x, gap);
            }
            if *chatgpt {
                put(Part::ChatGpt, pill_width(retry_chatgpt(), false, m), ROUND, &mut x, gap);
            }
            put(Part::Cancel, ROUND, ROUND, &mut x, gap);
        }
    }
    // The last gap is the capsule's right padding (4 px) instead.
    CapsuleGeometry { width: x - gap + 4., parts }
}

/// The bars' rest: taller in the middle, a soft bell under the voice (DictationStrip.tsx
/// `SHAPE`), each with its own phase.
fn shape(i: usize) -> f32 {
    let d = (i as f32 - (BARS as f32 - 1.) / 2.) / ((BARS as f32 - 1.) / 2.);
    0.35 + 0.65 * (-d * d * 1.6).exp()
}
fn phase(i: usize) -> f32 {
    (i as f32 * 2.39) % std::f32::consts::TAU
}

/// The bars as they stand: quick to rise, slower to fall, each breathing on its own.
pub struct Bars {
    level: f32,
    pub heights: [f32; BARS],
    last: Option<Instant>,
    born: Instant,
    /// What the capsule showed last, and since when: the wave closes on the total over a beat.
    shown: Option<(std::mem::Discriminant<Capsule>, Instant)>,
}

impl Default for Bars {
    fn default() -> Self {
        Bars { level: 0., heights: [0.12; BARS], last: None, born: Instant::now(), shown: None }
    }
}

impl Bars {
    /// One frame: `target` is the newest block's loudness (0 when blocks stopped coming).
    /// DictationStrip.tsx eases per frame at 60 Hz (0.45 up, 0.12 down, 0.35 a bar); the same
    /// curves here by the time that passed, so 120 Hz moves no faster.
    pub fn step(&mut self, level: f32, fresh: bool, now: Instant) {
        let dt = self.last.map_or(1. / 60., |last| now.saturating_duration_since(last).as_secs_f32()).clamp(0., 0.1);
        self.last = Some(now);
        let ease = |per_frame: f32| 1. - (1. - per_frame).powf(dt * 60.);
        let target = if fresh { ((level - 0.08) / 0.92).max(0.) } else { 0. };
        self.level += (target - self.level) * ease(if target > self.level { 0.45 } else { 0.12 });
        let ms = now.saturating_duration_since(self.born).as_secs_f32() * 1000.;
        for i in 0..BARS {
            let wobble = 0.65 + 0.35 * (ms / 90. + phase(i)).sin();
            let want = (self.level * shape(i) * wobble * 1.3).clamp(0.12, 1.);
            self.heights[i] += (want - self.heights[i]) * ease(0.35);
        }
    }

    /// The bars at rest (a recording that has not opened its microphone yet).
    pub fn rest(&mut self) {
        self.level = 0.;
        self.heights = [0.12; BARS];
        self.last = None;
    }

    /// How long the capsule has shown what it shows now.
    fn since(&mut self, capsule: &Capsule, now: Instant) -> f32 {
        let kind = std::mem::discriminant(capsule);
        match self.shown {
            Some((shown, at)) if shown == kind => now.saturating_duration_since(at).as_secs_f32(),
            _ => {
                self.shown = Some((kind, now));
                0.
            }
        }
    }
}

fn words(theme: &Theme, spec: TextSpec, line: f32, color: Hsla) -> Div {
    let mut d = div().font_family(theme.font.family(Tracking::Body)).text_size(px(spec.size)).line_height(px(line)).font_weight(FontWeight(spec.weight)).text_color(color).whitespace_nowrap();
    d.text_style().get_or_insert_with(Default::default).font_fallbacks = theme.font.fallbacks();
    d
}

fn at(r: Rect) -> Div {
    div().absolute().left(px(r.x)).top(px(r.y)).w(px(r.w)).h(px(r.h))
}

fn painted(s: Surface, corners: crate::kit::style::Corners) -> impl IntoElement {
    canvas(|_, _, _| (), move |b: Bounds<Pixels>, _, window, _| paint_surface(b, &s, corners, window)).absolute().inset_0()
}

/// `.voice-spinner`: a ring with a quarter missing, turning every 0.8 s.
pub fn spinner(color: Hsla, size: f32) -> impl IntoElement {
    canvas(
        |_, _, _| (),
        move |b: Bounds<Pixels>, _, window, _| {
            let c = b.center();
            let r = size / 2. - 1.;
            let turn = (spin_clock().elapsed().as_millis() % 800) as f32 / 800. * std::f32::consts::TAU;
            let mut path = PathBuilder::stroke(px(2.));
            let steps = 24;
            for i in 0..=steps {
                let a = turn + std::f32::consts::TAU * 0.75 * i as f32 / steps as f32;
                let p = point(c.x + px(r * a.cos()), c.y + px(r * a.sin()));
                if i == 0 { path.move_to(p) } else { path.line_to(p) }
            }
            if let Ok(p) = path.build() {
                window.paint_path(p, color);
            }
        },
    )
    .size(px(size))
}

fn spin_clock() -> Instant {
    static START: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
    *START.get_or_init(Instant::now)
}

/// What the capsule is drawn with, besides what it shows.
pub struct CapsuleDraw<'a> {
    pub theme: &'a Theme,
    pub metrics: &'a TextMetrics<'a>,
    pub bars: Rc<RefCell<Bars>>,
    pub watch: Option<DictationWatch>,
    /// A press in it: the composer's own.
    pub act: Rc<dyn Fn(CapsuleAction, &mut Window, &mut App)>,
}

/// A round button of the capsule: its ground, the ground under the pointer, its content.
fn round(id: &'static str, r: Rect, ground: Surface, hover: Option<Hsla>, theme: &Theme) -> Stateful<Div> {
    let corners = theme.corners;
    at(r)
        .id(id)
        .group(id)
        .flex()
        .items_center()
        .justify_center()
        .child(painted(ground, corners))
        .when_some(hover, |d, hover| d.child(div().absolute().inset_0().rounded(px(ROUND / 2.)).bg(hover).opacity(0.).group_hover(id, |d| d.opacity(1.))))
}

/// An icon that takes another colour under its button's pointer.
fn glyph(group: &'static str, name: &'static str, size: f32, rest: Hsla, lit: Hsla) -> Div {
    div()
        .relative()
        .size(px(size))
        .child(div().absolute().inset_0().group_hover(group, |d| d.opacity(0.)).child(icon(name).size(px(size)).color(rest)))
        .child(div().absolute().inset_0().opacity(0.).group_hover(group, |d| d.opacity(1.)).child(icon(name).size(px(size)).color(lit)))
}

/// The capsule, at `r` in the footer.
pub fn element(capsule: &Capsule, r: Rect, draw: CapsuleDraw) -> AnyElement {
    let theme = draw.theme;
    let ink = &theme.composer;
    let g = geometry(capsule, draw.metrics);
    let failed = matches!(capsule, Capsule::Failed { .. });
    let ground = if failed { ink.capsule_failed.clone() } else { ink.capsule.clone() };
    let now = Instant::now();
    let since = draw.bars.borrow_mut().since(capsule, now);
    let press = |action: CapsuleAction| {
        let act = draw.act.clone();
        move |_: &gpui::ClickEvent, window: &mut Window, cx: &mut App| act(action, window, cx)
    };
    let tooltip = |d: Stateful<Div>, text: &str| {
        let (text, theme) = (SharedString::from(text.to_string()), theme.clone());
        d.tooltip(move |window, cx| tip(text.clone(), &theme, window, cx))
    };
    let mark = |r: Rect, engine: &str, title: String, opacity: f32| {
        tooltip(at(r).id("dc-engine").flex().items_center().justify_center().opacity(opacity).child(crate::sidebar::marks::mark(engine, if failed { ink.capsule_failed_ink } else { ink.capsule_ink }, 13.)), &title)
    };
    let pill = |id: &'static str, r: Rect, text: &'static str, with_glyph: bool, review: bool| {
        let (edge, color) = if review { (ink.capsule_review_edge, ink.capsule_review_ink) } else { (ink.capsule_retry_edge, ink.capsule_retry_ink) };
        at(r)
            .id(id)
            .debug_selector(move || id.to_string())
            .flex()
            .items_center()
            .justify_center()
            .gap(px(5.))
            .rounded(px(13.))
            .border_1()
            .border_color(edge)
            .bg(ink.capsule_retry)
            .hover(|d| d.bg(ink.capsule_retry_hover))
            .cursor_pointer()
            .when(with_glyph, |d| d.child(icon("undo").size(px(12.)).color(color)))
            .child(words(theme, PILL, 16., color).child(text))
    };
    // The cross: cancel, skip the cleanup, or let a failure go.
    let cross = |r: Rect, action: CapsuleAction, label: &str, enabled: bool| {
        let (ground, hover, rest, lit) = if failed {
            let mut s = ink.capsule_cancel.clone();
            s.fill = crate::kit::css::Paint::Solid(ink.capsule_failed_cancel);
            s.shadows.clear();
            (s, Hsla::from(gpui::rgba(0xffffff1a)), ink.capsule_failed_cancel_ink, Hsla::from(gpui::rgb(0xffffff)))
        } else {
            (ink.capsule_cancel.clone(), ink.capsule_cancel_hover.solid(), ink.capsule_cancel_ink, ink.capsule_cancel_ink_hover)
        };
        let b = round("dc-cancel", r, ground, enabled.then_some(hover), theme).debug_selector(|| "dc-cancel".into()).child(glyph("dc-cancel", "close", 13., rest, if enabled { lit } else { rest }));
        let b = if enabled { b.cursor_pointer().on_click(press(action)) } else { b.opacity(0.5) };
        tooltip(b, label)
    };

    let mut root = at(Rect { w: g.width, ..r }).id("dictation-capsule").debug_selector(|| "dictation-capsule".into()).child(painted(ground, theme.corners));
    match capsule {
        Capsule::Live { engine, .. } | Capsule::Transcribing { engine, .. } | Capsule::Closing { engine, .. } => {
            let live = matches!(capsule, Capsule::Live { .. });
            let closing = matches!(capsule, Capsule::Closing { .. });
            root = root.child(cross(g.rect(Part::Cancel).unwrap_or_default(), CapsuleAction::Cancel, cadrega_i18n::t("shell.composer.cancelDictationAndDiscardThe"), !closing));
            if let (Some(engine), Some(r)) = (engine, g.rect(Part::Engine)) {
                root = root.child(mark(r, engine, cadrega_i18n::tf("shell.composer.transcribedBy", &[("value", &(engine_short(engine)).to_string())]), 0.72));
            }
            // The middle: the bars while it records; stopped, they close to a point (0.3 s) and
            // the total takes their place (from 0.14 s, over 0.2 s).
            let total = match capsule {
                Capsule::Transcribing { total, .. } | Capsule::Closing { total, .. } => Some(total.clone()),
                _ => None,
            };
            let (bars_shown, total_shown) = if live { (1., 0.) } else if closing { (0., 1.) } else { (1. - (since / 0.22).clamp(0., 1.), ((since - 0.14) / 0.2).clamp(0., 1.)) };
            let squeeze = if live { 0. } else { (since / 0.3).clamp(0., 1.) };
            let (bars, watch, color) = (draw.bars.clone(), draw.watch.clone(), ink.capsule_ink);
            let starting = matches!(capsule, Capsule::Live { starting: true, .. });
            let middle = g.rect(Part::Middle).unwrap_or_default();
            root = root.child(
                at(middle)
                    .child(
                        canvas(
                            |_, _, _| (),
                            move |b: Bounds<Pixels>, _, window, _| {
                                if bars_shown <= 0. {
                                    return;
                                }
                                let mut bars = bars.borrow_mut();
                                if live {
                                    match watch.as_ref().map(|w| w.meter()).filter(|_| !starting) {
                                        Some(meter) => bars.step(meter.level, meter.fresh, Instant::now()),
                                        None => bars.rest(),
                                    }
                                }
                                // `transform: scale(.25, .1)` about the middle as the wave closes.
                                let (sx, sy) = (1. - 0.75 * squeeze, 1. - 0.9 * squeeze);
                                let c = b.center();
                                for (i, h) in bars.heights.iter().enumerate() {
                                    let x = (i as f32 * 5. + 1.5 - MIDDLE.0 / 2.) * sx;
                                    let (w, h) = (3. * sx, MIDDLE.1 * h * sy);
                                    let r = Bounds::new(point(c.x + px(x - w / 2.), c.y - px(h / 2.)), gpui::size(px(w), px(h)));
                                    window.paint_quad(gpui::fill(r, color.opacity(color.a * bars_shown)).corner_radii(px((w / 2.).min(h / 2.).min(2.))));
                                }
                            },
                        )
                        .absolute()
                        .inset_0(),
                    )
                    .when_some(total.filter(|_| total_shown > 0.), |d, total| {
                        let mut label = words(theme, LABEL, MIDDLE.1, ink.capsule_total).absolute().inset_0().flex().items_center().justify_center().opacity(total_shown).child(SharedString::from(total));
                        label.text_style().get_or_insert_with(Default::default).font_features = Some(gpui::FontFeatures(std::sync::Arc::new(vec![("tnum".into(), 1)])));
                        d.child(label)
                    }),
            );
            let end = g.rect(Part::Round).unwrap_or_default();
            root = root.child(match capsule {
                Capsule::Live { starting, .. } => {
                    // The stop: a square on the primary ground; not armed while the microphone opens.
                    let mut lit = ink.capsule_stop.clone();
                    lit.fill = crate::kit::css::Paint::Solid(ink.capsule_stop_hover);
                    let b = round("dc-stop", end, ink.capsule_stop.clone(), (!starting).then_some(ink.capsule_stop_hover), theme).debug_selector(|| "dc-stop".into()).child(div().relative().size(px(9.)).rounded(px(2.)).bg(ink.capsule_stop_mark));
                    let b = if *starting { b.opacity(0.5) } else { b.cursor_pointer().on_click(press(CapsuleAction::Stop)) };
                    tooltip(b, cadrega_i18n::t("shell.composer.stopAndInsertIntoThe")).into_any_element()
                }
                Capsule::Transcribing { send, engine, .. } => {
                    let with = engine.map(|e| cadrega_i18n::tf("shell.composer.with", &[("value", &(engine_short(e)).to_string())])).unwrap_or_default();
                    let title = format!("{}{with}…", if *send { cadrega_i18n::t("shell.composer.transcribingAndSending") } else { cadrega_i18n::t("shell.composer.transcribing") });
                    tooltip(at(end).id("dc-busy").debug_selector(|| "dc-busy".into()).flex().items_center().justify_center().child(spinner(ink.capsule_busy, 12.)), &title).into_any_element()
                }
                _ => at(end).id("dc-done").flex().items_center().justify_center().rounded(px(ROUND / 2.)).bg(ink.capsule_done).child(icon("check").size(px(13.)).strokes(2.4).color(ink.capsule_done_ink)).into_any_element(),
            });
        }
        Capsule::Cleaning { send } => {
            root = root.child(cross(g.rect(Part::Cancel).unwrap_or_default(), CapsuleAction::SkipCleanup, cadrega_i18n::t("shell.composer.keepYourOriginalWordsWithout"), true));
            // `dictation-cleaning 1.6s ease-in-out infinite`: the words breathe to 55 %.
            let pulse = 0.775 + 0.225 * (since / 1.6 * std::f32::consts::TAU).cos();
            if let Some(r) = g.rect(Part::Label) {
                root = root.child(at(r).flex().items_center().px(px(2.)).opacity(pulse).child(words(theme, LABEL, 18., ink.capsule_total).child(cleaning())));
            }
            let title = if *send { cadrega_i18n::t("shell.composer.cleaningUpTextAndSending") } else { cadrega_i18n::t("shell.composer.cleaningUpText") };
            root = root.child(tooltip(at(g.rect(Part::Round).unwrap_or_default()).id("dc-busy").debug_selector(|| "dc-busy".into()).flex().items_center().justify_center().child(spinner(ink.capsule_busy, 12.)), title));
        }
        Capsule::Review { cleaned, reason } => {
            if let Some(r) = g.rect(Part::Label) {
                let label = at(r).id("dc-review").flex().items_center().px(px(2.)).child(words(theme, LABEL, 18., ink.capsule_total).child(if *cleaned { cadrega_i18n::t("shell.composer.textCleanedUp") } else { cadrega_i18n::t("shell.composer.textUnchanged") }));
                root = root.child(match reason {
                    Some(reason) => tooltip(label, reason).into_any_element(),
                    None => label.into_any_element(),
                });
            }
            if let Some(r) = g.rect(Part::Original) {
                root = root.child(tooltip(pill("dc-original", r, original_label(), true, true).on_click(press(CapsuleAction::Original)), cadrega_i18n::t("shell.composer.restoreYourOriginalWords")));
            }
            let keep = if *cleaned { cadrega_i18n::t("shell.composer.keepTheCleanedUpText") } else { cadrega_i18n::t("common.close") };
            root = root.child(tooltip(
                at(g.rect(Part::Round).unwrap_or_default())
                    .id("dc-keep")
                    .debug_selector(|| "dc-keep".into())
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(px(ROUND / 2.))
                    .bg(ink.capsule_done)
                    .cursor_pointer()
                    .child(icon("check").size(px(13.)).strokes(2.4).color(ink.capsule_done_ink))
                    .on_click(press(CapsuleAction::Keep)),
                keep,
            ));
        }
        Capsule::Failed { engine, label, error, retry, .. } => {
            if let Some(r) = g.rect(Part::Alert) {
                root = root.child(at(r).child(icon("alert").size(px(15.)).color(ink.capsule_failed_icon)));
            }
            if let (Some(engine), Some(r)) = (engine, g.rect(Part::Engine)) {
                root = root.child(mark(r, engine, cadrega_i18n::tf("shell.composer.transcriptionWith", &[("value", &(engine_short(engine)).to_string())]), 0.85));
            }
            if let Some(r) = g.rect(Part::Label) {
                root = root.child(tooltip(at(r).id("dc-label").debug_selector(|| "dc-label".into()).flex().items_center().overflow_hidden().child(words(theme, LABEL, 18., ink.capsule_failed_ink).overflow_hidden().child(SharedString::from(label.clone()))), error));
            }
            if let Some(r) = g.rect(Part::Retry) {
                root = root.child(pill("dc-retry", r, retry_label(), false, false).on_click(press(CapsuleAction::Retry)));
            }
            if let Some(r) = g.rect(Part::ChatGpt) {
                root = root.child(tooltip(pill("dc-retry-chatgpt", r, retry_chatgpt(), false, false).on_click(press(CapsuleAction::RetryWithChatGpt)), cadrega_i18n::t("shell.composer.transcribeWithChatGPTInsteadOf")));
            }
            root = root.child(cross(g.rect(Part::Cancel).unwrap_or_default(), CapsuleAction::Dismiss, if *retry { cadrega_i18n::t("shell.composer.closeAndDiscardTheRecording") } else { cadrega_i18n::t("common.close") }, true));
        }
    }
    // Done: after a beat on the total it folds into the microphone on its right
    // (`dictation-close .5s cubic-bezier(.4,0,.2,1) .22s`), fading as it goes.
    if let Capsule::Closing { progress, .. } = capsule {
        let t = ((progress * CLOSING.as_secs_f32() - 0.22) / 0.5).clamp(0., 1.);
        let eased = crate::motion::bezier([0.4, 0., 0.2, 1.], t);
        let cut = (g.width - 30.) * eased;
        return div()
            .absolute()
            .left(px(r.x + cut))
            .top(px(r.y))
            .w(px(g.width - cut))
            .h(px(HEIGHT))
            .overflow_hidden()
            .opacity(1. - eased)
            .child(root.left(px(-cut)).top(px(0.)))
            .into_any_element();
    }
    root.into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::dictation::Review;
    use std::collections::VecDeque;

    fn status(phase: Phase) -> Status {
        Status { phase, intent: Intent::Insert, engine: None, retryable: false, started: None, last_level_at: None, level_step: Duration::from_millis(20), seconds: 0., levels: VecDeque::new(), error: None, review: None }
    }

    fn metrics() -> TextMetrics<'static> {
        TextMetrics::fixed(0.5)
    }

    #[test]
    fn the_capsule_shows_each_state_of_a_dictation() {
        assert_eq!(Capsule::of(&status(Phase::Idle), None, Some("codex"), true), None, "at rest the microphone is back");
        // Opening the microphone, then recording: who transcribes is Settings' until the take says.
        assert_eq!(Capsule::of(&status(Phase::Recording), None, Some("gemini"), true), Some(Capsule::Live { engine: Some("antigravity"), starting: true }));
        let mut s = status(Phase::Recording);
        s.last_level_at = Some(Instant::now());
        s.engine = Some("codex".into());
        assert_eq!(Capsule::of(&s, None, Some("gemini"), true), Some(Capsule::Live { engine: Some("codex"), starting: false }));
        // Stopped: the total, and whether it sends once the text is there.
        s.phase = Phase::Transcribing;
        s.seconds = 64.4;
        s.intent = Intent::Send;
        assert_eq!(Capsule::of(&s, None, None, true), Some(Capsule::Transcribing { engine: Some("codex"), total: "1:04".into(), send: true }));
        s.phase = Phase::Cleaning;
        assert_eq!(Capsule::of(&s, None, None, true), Some(Capsule::Cleaning { send: true }));
        // A cleaned text: its review with the way back; one left as said: only its reason.
        s.phase = Phase::Review;
        s.review = Some(Review { at: 0, len: 3, raw: "è sì".into(), text: "Sì.".into(), cleaned: true, reason: None });
        assert_eq!(Capsule::of(&s, None, None, true), Some(Capsule::Review { cleaned: true, reason: None }));
        s.review = Some(Review { at: 0, len: 3, raw: "sì".into(), text: "sì".into(), cleaned: false, reason: Some("Hai scelto di lasciare il testo com'è.".into()) });
        assert_eq!(Capsule::of(&s, None, None, true), Some(Capsule::Review { cleaned: false, reason: Some("Hai scelto di lasciare il testo com'è.".into()) }));
        // Delivered with nothing to review: the total and a tick while it folds.
        assert_eq!(Capsule::of(&status(Phase::Idle), Some((0.5, 7.)), Some("codex"), true), Some(Capsule::Closing { engine: Some("codex"), total: "0:07".into(), progress: 0.5 }));
        assert_eq!(clock(0.), "0:00");
        assert_eq!(clock(759.6), "12:40");
    }

    #[test]
    fn a_failure_says_what_went_wrong_in_two_words_and_offers_what_can_work() {
        let fail = |kind, engine: Option<&str>, message: &str, retryable| {
            let mut s = status(Phase::Failed);
            s.retryable = retryable;
            s.error = Some(VoiceError { kind, message: message.into(), engine: engine.map(str::to_string) });
            s
        };
        for (kind, label) in [
            (FailureKind::SignedOut, "Accesso mancante"),
            (FailureKind::Expired, "Accesso scaduto"),
            (FailureKind::Unavailable, "Non disponibile"),
            (FailureKind::Timeout, "Nessuna risposta"),
            (FailureKind::Network, "Non raggiungibile"),
            (FailureKind::Rejected, "Rifiutata"),
            (FailureKind::Failed, "Non trascritta"),
        ] {
            let Some(Capsule::Failed { label: shown, retry, chatgpt, engine, .. }) = Capsule::of(&fail(kind, Some("grok"), "x", true), None, None, true) else { panic!() };
            assert_eq!((shown.as_str(), retry, chatgpt, engine), (label, true, true, Some("grok")));
        }
        // ChatGPT is offered only for another engine's failure, with audio kept, where it can work.
        let offered = |s: &Status, chatgpt| matches!(Capsule::of(s, None, None, chatgpt), Some(Capsule::Failed { chatgpt: true, .. }));
        assert!(!offered(&fail(FailureKind::Expired, Some("codex"), "x", true), true));
        assert!(!offered(&fail(FailureKind::Expired, Some("grok"), "x", false), true));
        assert!(!offered(&fail(FailureKind::Expired, Some("grok"), "x", true), false));
        assert!(!offered(&fail(FailureKind::Expired, None, "x", true), true));
        // The microphone's own failures, and a recording with no words.
        let words = |message: &str| failure_words(Some(&VoiceError { kind: FailureKind::Unavailable, message: message.into(), engine: None })).0;
        assert_eq!(words("Accesso al microfono negato"), "Microfono negato");
        assert_eq!(words("Microfono non disponibile (-50)"), "Microfono non disponibile");
        assert_eq!(failure_words(Some(&VoiceError { kind: FailureKind::Rejected, message: "Non ho sentito parole nella registrazione.".into(), engine: None })).0, "Nessuna parola");
        assert_eq!(failure_words(None).0, "Non riuscita");
    }

    #[test]
    fn the_capsule_is_laid_out_by_the_stylesheets_numbers() {
        let m = metrics();
        // Recording: 4 + 26 + 8 + 73 + 8 + 26 + 4, and 22 more with the engine's mark.
        let bare = geometry(&Capsule::Live { engine: None, starting: false }, &m);
        assert_eq!(bare.width, 149.);
        let marked = geometry(&Capsule::Live { engine: Some("codex"), starting: false }, &m);
        assert_eq!(marked.width, 171.);
        assert_eq!(marked.rect(Part::Cancel), Some(Rect { x: 4., y: 4., w: 26., h: 26. }));
        assert_eq!(marked.rect(Part::Engine), Some(Rect { x: 38., y: 10., w: 14., h: 14. }));
        assert_eq!(marked.rect(Part::Middle), Some(Rect { x: 60., y: 6., w: 73., h: 22. }));
        assert_eq!(marked.rect(Part::Round), Some(Rect { x: 141., y: 4., w: 26., h: 26. }));
        // Stopped and closing keep the recording's width: the capsule does not jump.
        assert_eq!(geometry(&Capsule::Transcribing { engine: Some("codex"), total: "0:04".into(), send: false }, &m).width, 171.);
        assert_eq!(geometry(&Capsule::Closing { engine: Some("codex"), total: "0:04".into(), progress: 0. }, &m).width, 171.);
        // «Sistemo il testo…»: cancel, the words (2 px each side), busy.
        let label = m.width(CLEANING, LABEL) + 4.;
        assert_eq!(geometry(&Capsule::Cleaning { send: false }, &m).width, 4. + 26. + 8. + label + 8. + 26. + 4.);
        // The review: 12 px before its words, 6 px gaps, «Originale» with its glyph, the tick.
        let review = geometry(&Capsule::Review { cleaned: true, reason: None }, &m);
        let pill = 10. + 12. + 5. + m.width(ORIGINAL, PILL) + 10.;
        assert_eq!(review.width, 12. + m.width("Testo sistemato", LABEL) + 4. + 6. + pill + 6. + 26. + 4.);
        assert!(geometry(&Capsule::Review { cleaned: false, reason: None }, &m).rect(Part::Original).is_none(), "nothing to give back");
        // A failure: 10 px, the alert, the mark, the label (180 px at most), the pills, the cross.
        let failed = Capsule::Failed { engine: Some("grok"), label: "Accesso scaduto".into(), error: "x".into(), retry: true, chatgpt: true };
        let g = geometry(&failed, &m);
        let (retry, chatgpt) = (20. + m.width(RETRY, PILL), 20. + m.width(RETRY_CHATGPT, PILL));
        assert_eq!(g.width, 10. + 15. + 7. + 14. + 7. + m.width("Accesso scaduto", LABEL) + 7. + retry + 7. + chatgpt + 7. + 26. + 4.);
        let long = Capsule::Failed { engine: None, label: "x".repeat(80), error: "x".into(), retry: false, chatgpt: false };
        assert_eq!(geometry(&long, &m).rect(Part::Label).unwrap().w, 180.);
        assert!(geometry(&long, &m).rect(Part::Retry).is_none());
    }

    #[test]
    fn the_bars_breathe_with_the_voice_the_same_at_any_frame_rate() {
        let run = |hz: f32, level: f32, fresh: bool| {
            let mut bars = Bars::default();
            let start = bars.born;
            let frames = (hz * 0.5) as usize;
            for i in 1..=frames {
                bars.step(level, fresh, start + Duration::from_secs_f32(i as f32 / hz));
            }
            bars
        };
        // Silence: every bar at its floor.
        assert!(run(120., 0., true).heights.iter().all(|h| (*h - 0.12).abs() < 1e-4));
        // A voice: the middle bars rise above the edges, none past its box.
        let loud = run(120., 0.9, true);
        assert!(loud.heights[7] > 0.5 && loud.heights[7] > loud.heights[0], "{:?}", loud.heights);
        assert!(loud.heights.iter().all(|h| (0.12..=1.).contains(h)));
        // Half a second at 60 Hz and at 120 Hz land on the same level.
        let (slow, fast) = (run(60., 0.9, true), run(120., 0.9, true));
        assert!((slow.level - fast.level).abs() < 0.01, "{} vs {}", slow.level, fast.level);
        // Blocks stopped coming: the bars fall back, slower than they rose (a tenth of a second
        // up covers nearly all the way; down, about half).
        let mut falling = run(120., 0.9, true);
        let (top, at) = (falling.level, falling.last.unwrap());
        for i in 1..=12 {
            falling.step(0.9, false, at + Duration::from_secs_f32(i as f32 / 120.));
        }
        assert!(falling.level < top * 0.6 && falling.level > top * 0.35, "{} of {top}", falling.level);
        let mut rising = Bars::default();
        for i in 1..=12 {
            rising.step(0.9, true, rising.born + Duration::from_secs_f32(i as f32 / 120.));
        }
        assert!(rising.level > top * 0.9, "{} of {top}", rising.level);
        // The wave closes over a beat counted from when the capsule changed.
        let mut bars = Bars::default();
        let now = Instant::now();
        let live = Capsule::Live { engine: None, starting: false };
        assert_eq!(bars.since(&live, now), 0.);
        assert!((bars.since(&live, now + Duration::from_millis(100)) - 0.1).abs() < 1e-3);
        assert_eq!(bars.since(&Capsule::Cleaning { send: false }, now + Duration::from_millis(200)), 0.);
    }
}
