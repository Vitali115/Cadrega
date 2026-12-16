//! What stands above the composer's card that the chat's own row says (ChatColumn.tsx
//! `ChatFooter`): a Bot at work (bots/BotWorking.tsx), a realtime voice on the chat
//! (voice/VoiceStage.tsx), the chats it started that ask the person something, one line each
//! (orchestraAsks.tsx `ComposerAsks`), and the running turn's changes (LiveDiffPill.tsx).
//! `ChatFacts::of` reads them from the conversation's row as the window holds it; the layout
//! gives each its band (layout.rs `Band`), and the functions here draw them by their
//! stylesheets' numbers (bots.css, voice.css, orchestra.css, workspace-diff.css).
use super::state::LiveDiff;
use super::text::{TextMetrics, TextSpec};
use crate::kit::Theme;
use crate::kit::assets::icon;
use crate::kit::elements::{paint_surface, tip};
use crate::kit::fonts::Tracking;
use crate::kit::theme::Surface;
use crate::motion::Rect;
use cadrega_core_client::{Conversation, OrchestraAsk, RunState};
use gpui::{
    AnyElement, App, Bounds, Div, FontWeight, Hsla, InteractiveElement, IntoElement, ParentElement, Pixels, SharedString, StatefulInteractiveElement, Styled, Window, canvas, div,
    prelude::FluentBuilder, px,
};
use std::rc::Rc;

/// A Bot's chat: its name (the field says «Scrivi a …»), how its chat is shown, its face.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct BotFacts {
    pub name: String,
    pub display: String,
    pub shape: String,
    pub color: String,
}

/// One chat that asks: «Titolo chiede: …», and the chat «Apri» opens beside its starter.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AskLine {
    pub chat: String,
    pub title: String,
    pub provider: Option<&'static str>,
    pub text: String,
    pub permission: bool,
}

/// Post-Stop paused strip and held unread answers from started chats (`OrchestraBanner.tsx`).
#[derive(Clone, Debug, PartialEq)]
pub struct OrchestraBannerFacts {
    pub paused: bool,
    pub held_count: u32,
    pub reason: Option<String>,
    pub retry_at: Option<f64>,
    pub active_children: usize,
    pub last_turn_id: Option<String>,
    pub running: bool,
}

impl OrchestraBannerFacts {
    pub fn of(row: &Conversation, all: &[Conversation]) -> Option<Self> {
        if row.bot.is_some() {
            return None;
        }
        let paused = row.orchestra_paused;
        let held = row.orchestra_held.as_ref().filter(|h| h.count > 0);
        if !paused && held.is_none() {
            return None;
        }
        let active_children = all
            .iter()
            .filter(|c| {
                c.orchestra.as_ref().is_some_and(|o| o.parent == row.id && o.at_work())
            })
            .count();
        Some(Self {
            paused,
            held_count: held.map_or(0, |h| h.count),
            reason: held.map(|h| h.reason.clone()),
            retry_at: held.and_then(|h| h.retry_at),
            active_children,
            last_turn_id: row.last_turn_id.clone(),
            running: row.run_id.is_some(),
        })
    }

    pub fn text(&self, now_ms: f64) -> String {
        if self.paused {
            let mut parts = vec![cadrega_i18n::t("shell.composer.turnStopped").to_string()];
            if self.active_children > 0 {
                parts.push(format!(
                    "{} {}",
                    self.active_children,
                    if self.active_children == 1 { cadrega_i18n::t("shell.composer.chatStillRunning") } else { cadrega_i18n::t("shell.composer.chatsStillRunning") }
                ));
            }
            if self.held_count > 0 {
                parts.push(format!(
                    "{} {}",
                    self.held_count,
                    if self.held_count == 1 { cadrega_i18n::t("shell.composer.pendingResponse") } else { cadrega_i18n::t("shell.composer.pendingResponses") }
                ));
            } else {
                parts.push(cadrega_i18n::t("shell.orchestra.deliveriesPaused").to_string());
            }
            parts.join(" · ")
        } else {
            let reason = match self.reason.as_deref().unwrap_or("") {
                "paused" => cadrega_i18n::t("shell.orchestra.deliveriesPaused"),
                "failed" => cadrega_i18n::t("shell.orchestra.previousTurnFailed"),
                "quota" => cadrega_i18n::t("shell.orchestra.accountLimitReached"),
                "wakes" => cadrega_i18n::t("shell.orchestra.wakeLimitReached"),
                "quiet" => cadrega_i18n::t("shell.orchestra.stoppedManually"),
                "manual" => cadrega_i18n::t("shell.orchestra.manualDelivery"),
                "budget" => cadrega_i18n::t("shell.orchestra.budgetReached"),
                "retry_failed" => cadrega_i18n::t("shell.orchestra.deliveryFailed"),
                other => other,
            };
            let retry = self
                .retry_at
                .filter(|&at| at.is_finite() && at > now_ms)
                .and_then(format_hhmm)
                .map(|t| cadrega_i18n::tf("shell.composer.retryAt", &[("t", &(t).to_string())]))
                .unwrap_or_default();
            format!(
                "{} {} · {reason}{retry}",
                self.held_count,
                if self.held_count == 1 { cadrega_i18n::t("shell.composer.pendingResponse") } else { cadrega_i18n::t("shell.composer.pendingResponses") }
            )
        }
    }

    pub fn can_deliver(&self) -> bool {
        !self.running && self.held_count > 0 && self.reason.as_deref() != Some("budget")
    }

    pub fn can_stop_started(&self) -> bool {
        self.paused && !self.running && self.active_children > 0 && self.last_turn_id.is_some()
    }

    pub fn can_resume(&self) -> bool {
        self.paused && !self.can_deliver()
    }

    pub fn is_failure(&self) -> bool {
        !self.paused && matches!(self.reason.as_deref(), Some("failed" | "retry_failed"))
    }
}

fn format_hhmm(ms: f64) -> Option<String> {
    let secs = (ms / 1000.).floor() as libc::time_t;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    // SAFETY: localtime_r writes broken-down local time into `tm`, which outlives the call.
    let ok = unsafe { !libc::localtime_r(&secs, &mut tm).is_null() };
    ok.then(|| format!("{:02}:{:02}", tm.tm_hour, tm.tm_min))
}

/// The chat of a composer as its row says it now.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ChatFacts {
    pub bot: Option<BotFacts>,
    pub group: bool,
    /// A turn runs (`runId`); it waits for the person (`state: approval`); it is being stopped.
    pub running: bool,
    pub waiting: bool,
    pub cancelling: bool,
    /// The chats its agent started still work while its own turn has ended.
    pub chats_at_work: bool,
    /// A realtime voice on this chat: "starting", "active" or "stopping".
    pub voice: Option<String>,
    /// Its history is still being written from Codex: it takes no turn yet (ImportedBanner.tsx
    /// `importPlaceholder`).
    pub importing: bool,
    pub asks: Vec<AskLine>,
    /// Post-Stop paused strip or held unread Orchestra answers above the composer.
    pub orchestra_banner: Option<OrchestraBannerFacts>,
    pub goal: Option<cadrega_core_client::ConversationGoal>,
    /// The chat's folder: what a dictation is transcribed for.
    pub cwd: String,
}

impl ChatFacts {
    /// A chat's facts from its row, `all` the rows of its Computer (the tree's first chat keeps
    /// the asks). `asks`: this Mac's chats only: «Apri» opens a side chat of this window.
    pub fn of(row: &Conversation, all: &[Conversation], asks: bool) -> ChatFacts {
        ChatFacts {
            bot: row.bot.as_ref().map(|b| BotFacts { name: b.name.clone(), display: b.display.clone(), shape: b.shape.clone(), color: b.color.clone() }),
            group: row.group.is_some(),
            running: row.run_id.is_some(),
            waiting: row.state == RunState::Approval,
            cancelling: row.state == RunState::Cancelling,
            chats_at_work: row.chats_at_work,
            voice: row.voice.clone().filter(|v| !v.is_empty()),
            importing: row.imported.as_ref().is_some_and(|i| i["state"] == "importing" && i.get("replacedBy").is_none_or(|r| r.is_null())),
            asks: if asks && row.bot.is_none() { tree_asks(all, &row.id).into_iter().map(|ask| ask_line(all, ask)).collect() } else { Vec::new() },
            goal: row.goal.clone().filter(crate::goal::visible),
            orchestra_banner: if asks { OrchestraBannerFacts::of(row, all) } else { None },
            cwd: if row.projectless { String::new() } else { row.cwd.clone() },
        }
    }

    /// A Bot shown whole in the native timeline is at work: its line above the composer
    /// (`conversation.bot?.display === "full" && conversation.runId`).
    pub fn working(&self) -> Option<&BotFacts> {
        self.bot.as_ref().filter(|b| b.display == "full" && self.running)
    }

    /// What the Bot's line says (BotWorking.tsx `label`).
    pub fn working_words(&self) -> String {
        if self.cancelling {
            cadrega_i18n::t("shell.composer.stopping").into()
        } else if self.waiting {
            cadrega_i18n::t("shell.composer.waitingForYourReply").into()
        } else {
            cadrega_i18n::tf("shell.composer.isWorking", &[("value", &(self.bot.as_ref().map(|b| b.name.as_str()).filter(|n| !n.is_empty()).unwrap_or(cadrega_i18n::t("shell.composer.theBot"))).to_string())])
        }
    }
}

/// The first chat of the tree a chat is in: itself when no agent started it.
fn root_of<'a>(all: &'a [Conversation], id: &'a str) -> &'a str {
    all.iter().find(|c| c.id == id).and_then(|c| c.orchestra.as_ref()).map(|o| o.root.as_str()).filter(|r| !r.is_empty()).unwrap_or(id)
}

/// Whether `chat` was started under `owner`, at any depth, as the conversations' links say.
fn under(all: &[Conversation], chat: &str, owner: &str) -> bool {
    let parent = |id: &str| all.iter().find(|c| c.id == id).and_then(|c| c.orchestra.as_ref()).map(|o| o.parent.clone());
    let mut at = parent(chat);
    // A tree is at most a few levels deep; the bound only guards a broken link.
    for _ in 0..16 {
        match at {
            Some(id) if id == owner => return true,
            Some(id) => at = parent(&id),
            None => return false,
        }
    }
    false
}

/// The asks a chat shows (orchestraAsks.tsx `treeAsks`): those of the chats under it, at any
/// depth, as its tree's first chat keeps them. Never its own: its own question is its card.
pub fn tree_asks<'a>(all: &'a [Conversation], owner: &str) -> Vec<&'a OrchestraAsk> {
    let root = root_of(all, owner);
    let Some(first) = all.iter().find(|c| c.id == root) else { return Vec::new() };
    first.orchestra_asks.iter().filter(|ask| ask.chat != owner && (owner == root || under(all, &ask.chat, owner))).collect()
}

/// What it asks, after its title: «chiede: Quale branch?», «chiede un permesso: Run pnpm test».
pub fn ask_text(ask: &OrchestraAsk) -> String {
    let what = ask.question.as_deref().map(str::trim).filter(|q| !q.is_empty());
    match (ask.is_permission(), what) {
        (true, Some(q)) => cadrega_i18n::tf("shell.orchestra.permissionQuestion", &[("q", &(q).to_string())]),
        (true, None) => cadrega_i18n::t("shell.orchestra.requestsPermission").into(),
        (false, Some(q)) => cadrega_i18n::tf("shell.composer.asks", &[("q", &(q).to_string())]),
        (false, None) => cadrega_i18n::t("shell.orchestra.needsAResponse").into(),
    }
}

fn ask_line(all: &[Conversation], ask: &OrchestraAsk) -> AskLine {
    let chat = all.iter().find(|c| c.id == ask.chat);
    AskLine {
        chat: ask.chat.clone(),
        title: chat.map(|c| c.title.as_str()).filter(|t| !t.is_empty()).unwrap_or(cadrega_i18n::t("shell.composer.startedChat")).to_owned(),
        provider: chat.map(|c| super::labels::provider_id(c.provider)),
        text: ask_text(ask),
        permission: ask.is_permission(),
    }
}

// ── Drawing ───────────────────────────────────────────────────────────────────────────────

fn at(r: Rect) -> Div {
    div().absolute().left(px(r.x)).top(px(r.y)).w(px(r.w)).h(px(r.h))
}

fn words(theme: &Theme, size: f32, line: f32, weight: f32, color: Hsla) -> Div {
    let mut d = div().font_family(theme.font.family(Tracking::Body)).text_size(px(size)).line_height(px(line)).font_weight(FontWeight(weight)).text_color(color).whitespace_nowrap();
    d.text_style().get_or_insert_with(Default::default).font_fallbacks = theme.font.fallbacks();
    d
}

fn painted(s: Surface, corners: crate::kit::style::Corners) -> impl IntoElement {
    canvas(|_, _, _| (), move |b: Bounds<Pixels>, _, window, _| paint_surface(b, &s, corners, window)).absolute().inset_0()
}

fn clock() -> std::time::Instant {
    static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    *START.get_or_init(std::time::Instant::now)
}

/// A press in one of the bands.
pub type Press = Rc<dyn Fn(&mut Window, &mut App)>;

/// `.bot-working`: the Bot's face (65 px, 3 px into the margin), then one line that follows
/// what it does; while it waits for the person, the Stop of what it runs. The line's light
/// passes over it every 2 s (`.status-word.shimmer`), still while it waits.
pub fn working(r: Rect, bot: &BotFacts, label: String, waiting: bool, stop: Option<Press>, theme: &Theme) -> AnyElement {
    let ink = &theme.composer;
    let (shape, color) = (crate::kit::faces::shape(&bot.shape), crate::kit::faces::color(&bot.color));
    // The pass of light: the words between their grey and its highlight, as the shimmer's
    // band crosses them.
    let glow = if waiting { 0. } else { (0.5 - 0.5 * (clock().elapsed().as_secs_f32() / 2. * std::f32::consts::TAU).cos()).powi(3) };
    let mix = |a: Hsla, b: Hsla, t: f32| {
        let (a, b) = (gpui::Rgba::from(a), gpui::Rgba::from(b));
        Hsla::from(gpui::Rgba { r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t, a: a.a + (b.a - a.a) * t })
    };
    let text = if waiting { theme.muted } else { mix(ink.working_ink, ink.working_glow, glow) };
    at(r)
        .id("bot-working")
        .debug_selector(|| "bot-working".into())
        .flex()
        .items_center()
        .child(div().flex_none().ml(px(-3.)).size(px(65.)).child(crate::kit::faces::rest(shape, color, theme.mode, 65.)))
        .child(words(theme, 13., 20., 400., text).min_w(px(0.)).overflow_hidden().child(SharedString::from(label)))
        .when_some(stop, |d, stop| {
            let tip_theme = theme.clone();
            d.child(
                div()
                    .id("bot-stop")
                    .debug_selector(|| "bot-stop".into())
                    .flex_none()
                    .ml(px(6.))
                    .size(px(28.))
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(px(8.))
                    .cursor_pointer()
                    .hover(|d| d.bg(ink.queue_icon_hover))
                    .child(icon("stop").size(px(18.)).color(theme.muted))
                    .tooltip(move |window, cx| tip(cadrega_i18n::t("shell.composer.stopBot").into(), &tip_theme, window, cx))
                    .on_click(move |_, window, cx| stop(window, cx)),
            )
        })
        .into_any_element()
}

/// `.composer-asks`: the card's surface, one compact line per chat that asks: its provider's
/// mark, «Titolo chiede: …» cut to one line (the attention ink on the verb only), «Apri».
pub fn asks(r: Rect, lines: &[AskLine], open: Rc<dyn Fn(usize, &mut Window, &mut App)>, theme: &Theme) -> AnyElement {
    let ink = &theme.composer;
    let mut card = ink.band.clone();
    // `border-radius: var(--s-card-radius, 14px)`: the band's own fallback is 16.
    if card.radius == 16. {
        card.radius = 14.;
    }
    let mut list = div().absolute().inset_0().p(px(5.)).flex().flex_col().gap(px(4.));
    for (i, line) in lines.iter().enumerate() {
        let open = open.clone();
        let title = format!("{} {}", line.title, line.text);
        let tip_theme = theme.clone();
        list = list.child(
            div()
                .id(("composer-ask", i))
                .flex()
                .flex_none()
                .items_center()
                .gap(px(9.))
                .h(px(super::layout::ASK_ROW))
                .pl(px(8.))
                .pr(px(4.))
                .rounded(px(9.))
                .child(crate::sidebar::marks::mark(line.provider.unwrap_or("unknown"), ink.attention, 16.))
                .child(
                    div()
                        .id(("composer-ask-text", i))
                        .flex_1()
                        .min_w(px(0.))
                        .flex()
                        .gap(px(4.))
                        .overflow_hidden()
                        .child(words(theme, 13.5, 18.225, 500., ink.text).flex_none().child(SharedString::from(line.title.clone())))
                        .child(words(theme, 13.5, 18.225, 400., ink.attention).min_w(px(0.)).overflow_hidden().child(SharedString::from(line.text.clone())))
                        .tooltip(move |window, cx| tip(SharedString::from(title.clone()), &tip_theme, window, cx)),
                )
                .child(
                    words(theme, 13.5, 18.225, 500., ink.attention)
                        .id(("composer-ask-open", i))
                        .debug_selector(move || format!("composer-ask-open-{i}"))
                        .flex_none()
                        .h(px(24.))
                        .px(px(10.))
                        .flex()
                        .items_center()
                        .rounded(px(12.))
                        .bg(ink.attention.opacity(0.16))
                        .hover(|d| d.bg(ink.attention.opacity(0.26)))
                        .cursor_pointer()
                        .child(cadrega_i18n::t("common.open"))
                        .on_click(move |_, window, cx| open(i, window, cx)),
                ),
        );
    }
    at(r).id("composer-asks").debug_selector(|| "composer-asks".into()).child(painted(card, theme.corners)).child(list).into_any_element()
}

/// `.orchestra-banner` (OrchestraBanner.tsx): post-Stop paused strip and held unread answers from
/// started chats with one-click «Consegna ora», «Riprendi consegne» and «Ferma anche le chat».
pub fn orchestra_banner(
    r: Rect,
    banner: &OrchestraBannerFacts,
    deliver: Press,
    resume: Press,
    stop_started: Press,
    theme: &Theme,
) -> AnyElement {
    let ink = &theme.composer;
    let mut card = ink.band.clone();
    if card.radius == 16. {
        card.radius = 14.;
    }
    let tone = if banner.is_failure() { ink.failure } else { ink.attention };
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0., |d| d.as_secs_f64() * 1000.);
    let text = banner.text(now_ms);
    let tip_text = text.clone();
    let tip_theme = theme.clone();

    let mut actions = div().flex().flex_none().items_center().gap(px(6.));
    if banner.can_stop_started() {
        actions = actions.child(
            words(theme, 13.5, 18.225, 500., ink.text)
                .id("orchestra-banner-stop")
                .debug_selector(|| "orchestra-banner-stop".into())
                .flex_none()
                .h(px(24.))
                .px(px(10.))
                .flex()
                .items_center()
                .rounded(px(12.))
                .bg(ink.text.opacity(0.10))
                .hover(|d| d.bg(ink.text.opacity(0.18)))
                .cursor_pointer()
                .child(cadrega_i18n::t("shell.composer.stopChatsToo"))
                .on_click(move |_, window, cx| stop_started(window, cx)),
        );
    }
    if banner.can_deliver() {
        actions = actions.child(
            words(theme, 13.5, 18.225, 500., tone)
                .id("orchestra-banner-deliver")
                .debug_selector(|| "orchestra-banner-deliver".into())
                .flex_none()
                .h(px(24.))
                .px(px(10.))
                .flex()
                .items_center()
                .rounded(px(12.))
                .bg(tone.opacity(0.16))
                .hover(|d| d.bg(tone.opacity(0.26)))
                .cursor_pointer()
                .child(cadrega_i18n::t("shell.composer.deliverNow"))
                .on_click(move |_, window, cx| deliver(window, cx)),
        );
    }
    if banner.can_resume() {
        actions = actions.child(
            words(theme, 13.5, 18.225, 500., tone)
                .id("orchestra-banner-resume")
                .debug_selector(|| "orchestra-banner-resume".into())
                .flex_none()
                .h(px(24.))
                .px(px(10.))
                .flex()
                .items_center()
                .rounded(px(12.))
                .bg(tone.opacity(0.16))
                .hover(|d| d.bg(tone.opacity(0.26)))
                .cursor_pointer()
                .child(cadrega_i18n::t("shell.composer.resumeDelivery"))
                .on_click(move |_, window, cx| resume(window, cx)),
        );
    }

    let row = div()
        .id("orchestra-banner-row")
        .flex()
        .flex_none()
        .items_center()
        .gap(px(9.))
        .h(px(super::layout::ASK_ROW))
        .pl(px(8.))
        .pr(px(4.))
        .rounded(px(9.))
        .child(div().flex_none().size(px(16.)).flex().items_center().justify_center().child(crate::orchestra_mark::mark("composer-orchestra-banner", 16., tone)))
        .child(
            words(theme, 13.5, 18.225, 400., tone)
                .id("orchestra-banner-text")
                .flex_1()
                .min_w(px(0.))
                .overflow_hidden()
                .child(SharedString::from(text))
                .tooltip(move |window, cx| tip(SharedString::from(tip_text.clone()), &tip_theme, window, cx)),
        )
        .child(actions);

    let list = div().absolute().inset_0().p(px(5.)).flex().flex_col().child(row);
    at(r).id("orchestra-banner").debug_selector(|| "orchestra-banner".into()).child(painted(card, theme.corners)).child(list).into_any_element()
}

const DIFF_TEXT: TextSpec = TextSpec::new(16., 400.);

fn diff_numbers(diff: &LiveDiff) -> (String, String) {
    (format!("+{}", diff.additions.unwrap_or(0)), format!("-{}", diff.deletions.unwrap_or(0)))
}

/// The live diff pill's width: `padding: 0 13px` inside its 1 px edge, its words, 8 px, the
/// counts 6 px apart.
pub fn diff_width(diff: &LiveDiff, m: &TextMetrics) -> f32 {
    let (added, removed) = diff_numbers(diff);
    2. + 26. + m.width(&diff.words(), DIFF_TEXT) + 8. + m.width(&added, DIFF_TEXT) + 6. + m.width(&removed, DIFF_TEXT)
}

/// `.live-diff-pill`: «N file modificati» and the counts, centred over the composer; a press
/// opens Revisione on the turn.
pub fn live_diff(r: Rect, diff: &LiveDiff, open: Press, theme: &Theme) -> AnyElement {
    let ink = &theme.composer;
    let (added, removed) = diff_numbers(diff);
    let tnum = |mut d: Div| {
        d.text_style().get_or_insert_with(Default::default).font_features = Some(gpui::FontFeatures(std::sync::Arc::new(vec![("tnum".into(), 1)])));
        d
    };
    let tip_theme = theme.clone();
    at(r)
        .id("live-diff-pill")
        .debug_selector(|| "live-diff-pill".into())
        .group("live-diff-pill")
        .flex()
        .items_center()
        .justify_center()
        .gap(px(8.))
        .cursor_pointer()
        .child(painted(ink.chip.clone(), theme.corners))
        .child(
            div()
                .relative()
                .child(div().group_hover("live-diff-pill", |d| d.opacity(0.)).child(words(theme, 16., 19.2, 400., ink.chip_ink).child(SharedString::from(diff.words()))))
                .child(div().absolute().inset_0().opacity(0.).group_hover("live-diff-pill", |d| d.opacity(1.)).child(words(theme, 16., 19.2, 400., ink.chip_ink_hover).child(SharedString::from(diff.words())))),
        )
        .child(div().relative().flex().items_center().gap(px(6.)).child(tnum(words(theme, 16., 19.2, 400., ink.diff_added)).child(SharedString::from(added))).child(tnum(words(theme, 16., 19.2, 400., ink.diff_removed)).child(SharedString::from(removed))))
        .tooltip(move |window, cx| tip(cadrega_i18n::t("shell.composer.changesInThisTurn").into(), &tip_theme, window, cx))
        .on_click(move |_, window, cx| open(window, cx))
        .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn rows() -> Vec<Conversation> {
        serde_json::from_value(json!([
            { "id": "root", "title": "Piano", "cwd": "/w", "provider": "claude", "state": "running", "updatedAt": 1, "runId": "r1",
              "orchestraAsks": [
                { "chat": "child", "at": 1, "kind": "question", "question": " Quale branch? " },
                { "chat": "grand", "at": 2, "kind": "permission", "question": "Run pnpm test" },
                { "chat": "other", "at": 3, "kind": "permission" },
                { "chat": "root", "at": 4, "kind": "question" }
              ] },
            { "id": "child", "title": "Ricerca", "cwd": "/w", "provider": "codex", "state": "approval", "updatedAt": 1, "orchestra": { "parent": "root", "root": "root" } },
            { "id": "grand", "title": "", "cwd": "/w", "provider": "grok", "state": "approval", "updatedAt": 1, "orchestra": { "parent": "child", "root": "root" } },
            { "id": "other", "title": "Altro", "cwd": "/w", "provider": "claude", "state": "approval", "updatedAt": 1, "orchestra": { "parent": "root", "root": "root" } },
            { "id": "alone", "title": "Sola", "cwd": "/w", "provider": "claude", "state": "idle", "updatedAt": 1 }
        ]))
        .unwrap()
    }

    #[test]
    fn a_chat_shows_the_asks_of_the_chats_under_it_never_its_own() {
        let all = rows();
        // The first chat of the tree: every chat under it, at any depth; its own is its card.
        let root = ChatFacts::of(&all[0], &all, true);
        assert_eq!(root.asks.iter().map(|a| a.chat.as_str()).collect::<Vec<_>>(), ["child", "grand", "other"]);
        assert_eq!(root.asks[0], AskLine { chat: "child".into(), title: "Ricerca".into(), provider: Some("codex"), text: "chiede: Quale branch?".into(), permission: false });
        assert_eq!((root.asks[1].title.as_str(), root.asks[1].text.as_str()), ("Chat avviata", "chiede un permesso: Run pnpm test"));
        assert_eq!(root.asks[2].text, "chiede un permesso");
        // A chat in the middle: only what it started, below it.
        let child = ChatFacts::of(&all[1], &all, true);
        assert_eq!(child.asks.iter().map(|a| a.chat.as_str()).collect::<Vec<_>>(), ["grand"]);
        assert!(ChatFacts::of(&all[2], &all, true).asks.is_empty());
        assert!(ChatFacts::of(&all[4], &all, true).asks.is_empty());
        // Another Computer's page: none here («Apri» would open this window's side).
        assert!(ChatFacts::of(&all[0], &all, false).asks.is_empty());
        assert_eq!(ask_text(&serde_json::from_value(json!({ "chat": "x", "kind": "question" })).unwrap()), "chiede una risposta");
    }

    #[test]
    fn a_rows_state_is_what_the_footer_says() {
        let rows: Vec<Conversation> = serde_json::from_value(json!([
            { "id": "bot", "title": "Mia", "cwd": "/bots/mia", "provider": "claude", "state": "running", "updatedAt": 1, "runId": "r", "projectless": true,
              "bot": { "name": "Mia", "display": "full", "shape": "hex", "color": "blue" } },
            { "id": "bubbles", "title": "Leo", "cwd": "/b", "provider": "claude", "state": "running", "updatedAt": 1, "runId": "r", "bot": { "name": "", "display": "messages" } },
            { "id": "call", "title": "Voce", "cwd": "/w", "provider": "codex", "state": "idle", "updatedAt": 1, "voice": "starting",
              "imported": { "state": "importing" } },
            { "id": "done", "title": "Codex", "cwd": "/w", "provider": "codex", "state": "cancelling", "updatedAt": 1, "runId": "r", "imported": { "state": "importing", "replacedBy": "x" } }
        ]))
        .unwrap();
        let bot = ChatFacts::of(&rows[0], &rows, true);
        assert_eq!(bot.working().map(|b| b.name.as_str()), Some("Mia"));
        assert_eq!(bot.working_words(), "Mia sta lavorando…");
        assert_eq!(bot.cwd, "", "a chat without a project has no folder to name");
        // A Bot drawn in bubbles has its line in its own page, not above this composer.
        let bubbles = ChatFacts::of(&rows[1], &rows, true);
        assert!(bubbles.working().is_none());
        assert_eq!(bubbles.working_words(), "Il Bot sta lavorando…");
        let mut waiting = bot.clone();
        waiting.waiting = true;
        assert_eq!(waiting.working_words(), "Aspetto la tua risposta");
        let call = ChatFacts::of(&rows[2], &rows, true);
        assert_eq!((call.voice.as_deref(), call.importing, call.cwd.as_str()), (Some("starting"), true, "/w"));
        let done = ChatFacts::of(&rows[3], &rows, true);
        assert!(!done.importing, "replaced by a newer import: it takes turns again");
        assert_eq!(done.working_words(), "Interruzione…");
        assert!(done.cancelling && done.running);
    }

    #[test]
    fn the_live_diff_pill_counts_this_chats_running_turn() {
        let diff = |v: serde_json::Value| LiveDiff::of(&v, "c1");
        let live = diff(json!({ "conversationId": "c1", "runId": "r1", "revision": 3, "files": 2, "additions": 14, "deletions": 3, "state": "live" })).unwrap();
        assert_eq!(live, LiveDiff { run: "r1".into(), files: 2, additions: Some(14), deletions: Some(3) });
        assert_eq!(live.words(), "2 file modificati");
        assert_eq!(diff_numbers(&live), ("+14".to_string(), "-3".to_string()));
        assert_eq!(diff(json!({ "conversationId": "c1", "runId": "r1", "files": 1, "additions": 1, "deletions": 0 })).unwrap().words(), "1 file modificato");
        // No files yet, another chat's, or not readable: no pill.
        assert!(diff(json!({ "conversationId": "c1", "runId": "r1", "files": 0 })).is_none());
        assert!(diff(json!({ "conversationId": "c2", "runId": "r1", "files": 2 })).is_none());
        assert!(diff(json!({ "conversationId": "c1", "runId": "r1", "files": 2, "state": "unavailable" })).is_none());
        let m = TextMetrics::fixed(0.5);
        assert_eq!(diff_width(&live, &m), 2. + 26. + 17. * 8. + 8. + 3. * 8. + 6. + 2. * 8.);
    }

    #[test]
    fn orchestra_banner_facts_match_paused_held_failure_and_budget_rules() {
        let rows: Vec<Conversation> = serde_json::from_value(json!([
            {
                "id": "p", "title": "Root", "cwd": "/w", "provider": "codex", "state": "idle", "updatedAt": 1,
                "lastTurnId": "t1", "orchestraPaused": true,
                "orchestraHeld": { "count": 2, "reason": "paused" }
            },
            {
                "id": "c1", "title": "Child", "cwd": "/w", "provider": "claude", "state": "running", "updatedAt": 1,
                "orchestra": { "parent": "p", "root": "p", "live": true }
            },
            {
                "id": "failed", "title": "Fail", "cwd": "/w", "provider": "codex", "state": "idle", "updatedAt": 1,
                "orchestraHeld": { "count": 1, "reason": "failed" }
            },
            {
                "id": "budget", "title": "Budget", "cwd": "/w", "provider": "codex", "state": "idle", "updatedAt": 1,
                "orchestraHeld": { "count": 3, "reason": "budget" }
            },
            {
                "id": "paused-only", "title": "Paused", "cwd": "/w", "provider": "codex", "state": "idle", "updatedAt": 1,
                "orchestraPaused": true
            },
            {
                "id": "bot", "title": "Bot", "cwd": "/w", "provider": "claude", "state": "idle", "updatedAt": 1,
                "orchestraPaused": true, "bot": { "name": "Mia", "display": "full" }
            }
        ]))
        .unwrap();

        let p = OrchestraBannerFacts::of(&rows[0], &rows).expect("paused + held banner");
        assert_eq!(p.text(0.), "Turno fermato · 1 chat continua · 2 risposte in attesa");
        assert!(p.can_deliver());
        assert!(p.can_stop_started());
        assert!(!p.can_resume());
        assert!(!p.is_failure());

        let failed = OrchestraBannerFacts::of(&rows[2], &rows).expect("failed held banner");
        assert_eq!(failed.text(0.), "1 risposta in attesa · turno precedente fallito");
        assert!(failed.can_deliver());
        assert!(!failed.can_resume());
        assert!(failed.is_failure());

        let budget = OrchestraBannerFacts::of(&rows[3], &rows).expect("budget held banner");
        assert_eq!(budget.text(0.), "3 risposte in attesa · budget raggiunto");
        assert!(!budget.can_deliver(), "budget hold must not offer manual deliver");
        assert!(!budget.is_failure());

        let paused_only = OrchestraBannerFacts::of(&rows[4], &rows).expect("paused-only banner");
        assert_eq!(paused_only.text(0.), "Turno fermato · risvegli in pausa");
        assert!(!paused_only.can_deliver());
        assert!(paused_only.can_resume());
        assert!(!paused_only.can_stop_started());

        assert!(OrchestraBannerFacts::of(&rows[5], &rows).is_none(), "bot chats do not show OrchestraBanner");
    }
}
