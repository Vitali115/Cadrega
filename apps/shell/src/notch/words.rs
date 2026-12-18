//! The words and small rules of the island, with no drawing in them: «Segno»'s (segno/words.ts),
//! the kinds' own lines (kinds/call.tsx, kinds/update.tsx), and the times and names the engine
//! says (derive.ts, orchestraWords.ts, providers.ts). Italian, as the web build writes them.
use super::model::{CallData, CallPhase, Severity, UpdateData, UsageRow};
use cadrega_core_client::TurnFailure;

// ── Times, as `it-IT` writes them ─────────────────────────────────────────────────

/// A moment in the person's own calendar (the page's `new Date(at)` getters).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Local {
    pub year: i32,
    /// 1–12.
    pub month: u32,
    pub day: u32,
    pub hours: u32,
    pub minutes: u32,
    /// 0 Sunday … 6 Saturday.
    pub weekday: u32,
}

pub fn local(at: f64) -> Local {
    let seconds = (at / 1000.).floor() as libc::time_t;
    let mut tm = std::mem::MaybeUninit::<libc::tm>::zeroed();
    let tm = unsafe {
        if libc::localtime_r(&seconds, tm.as_mut_ptr()).is_null() {
            return Local { year: 1970, month: 1, day: 1, hours: 0, minutes: 0, weekday: 4 };
        }
        tm.assume_init()
    };
    Local { year: tm.tm_year + 1900, month: tm.tm_mon as u32 + 1, day: tm.tm_mday as u32, hours: tm.tm_hour as u32, minutes: tm.tm_min as u32, weekday: tm.tm_wday as u32 }
}


impl Local {
    /// «18:40» (`toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" })`).
    pub fn time(self) -> String {
        format!("{:02}:{:02}", self.hours, self.minutes)
    }
    /// «gio 20 nov» (`{ weekday: "short", day: "numeric", month: "short" }`).
    pub fn weekday_day_month(self) -> String {
        format!("{} {} {}", cadrega_sidebar::weekday_short(self.weekday as usize % 7), self.day, cadrega_sidebar::month_short((self.month as usize + 11) % 12))
    }
    /// «20 nov» (`{ day: "numeric", month: "short" }`).
    pub fn day_month(self) -> String {
        format!("{} {}", self.day, cadrega_sidebar::month_short((self.month as usize + 11) % 12))
    }
    pub fn same_day(self, other: Local) -> bool {
        (self.year, self.month, self.day) == (other.year, other.month, other.day)
    }
}

/// 0:08, 4:12, 1:02:09 (parts.tsx `formatDuration`).
pub fn format_duration(ms: f64) -> String {
    let total = (ms / 1000.).floor().max(0.) as u64;
    let (h, m, s) = (total / 3600, (total % 3600) / 60, total % 60);
    if h > 0 { format!("{h}:{m:02}:{s:02}") } else { format!("{m}:{s:02}") }
}

// ── Names ────────────────────────────────────────────────────────────────────────

/// A provider as the island names it (derive.ts `providerLabel`).
pub fn provider_label(provider: &str) -> String {
    match provider {
        "codex" => "Codex",
        "claude" => "Claude",
        "grok" => "Grok",
        "meta" => "Muse",
        "antigravity" => "Antigravity",
        "opencode" => "OpenCode",
        "mistral" => "Mistral",
        other => other,
    }
    .to_string()
}

/// A provider as Settings › Providers names it (providers.ts `adapterLabel`).
pub fn adapter_label(provider: &str) -> String {
    match provider {
        "claude" => "Claude",
        "codex" => "Codex",
        "grok" => "Grok",
        "meta" => "Muse Code",
        "antigravity" => "Antigravity",
        "opencode" => "OpenCode",
        "mistral" => "Mistral Vibe",
        "demo" => "Diagnostic",
        other => other,
    }
    .to_string()
}

/// The adapter of an instance id (`claude:default` → `claude`); none without a colon
/// (providers.ts `adapterOf`, whose `slice(0, -1)` is then the id less its last letter: nothing
/// the island's callers keep, they fall back to the id itself).
pub fn adapter_of(id: &str) -> &str {
    id.split_once(':').map_or("", |(adapter, _)| adapter)
}

/// The account's name as Settings › Providers shows it, else its provider's (derive.ts `accountName`).
pub fn account_name(id: &str, names: &std::collections::HashMap<String, String>) -> String {
    names.get(id).cloned().unwrap_or_else(|| adapter_label(if adapter_of(id).is_empty() { id } else { adapter_of(id) }))
}

/// `instanceId`: a chat's account.
pub fn instance_id(provider: &str, instance: Option<&str>) -> String {
    instance.map(str::to_string).unwrap_or_else(|| format!("{provider}:default"))
}

// ── Why a turn failed (orchestraWords.ts `failureWord`) ───────────────────────────

pub fn failure_word(failure: &TurnFailure, now: f64) -> String {
    match failure.class.as_str() {
        "usage_limit" => {
            let whose = cadrega_i18n::t("shell.orchestra.usageLimitReached");
            let Some(reset_at) = failure.reset_at.filter(|at| *at != 0.) else { return whose.into() };
            let (at, today) = (local(reset_at), local(now));
            let clock = at.time();
            let when = if at.same_day(today) { cadrega_i18n::tf("shell.notch.time", &[("clock", &(clock).to_string())]) } else { cadrega_i18n::tf("shell.notch.datedTime", &[("value", &(at.weekday_day_month()).to_string()), ("clock", &(clock).to_string())]) };
            if reset_at > now { cadrega_i18n::tf("shell.notch.resets", &[("whose", &(whose).to_string()), ("when", &(when).to_string())]) } else { cadrega_i18n::tf("shell.notch.reset", &[("whose", &(whose).to_string()), ("when", &(when).to_string())]) }
        }
        "rate_limit" => cadrega_i18n::t("shell.orchestra.providerBusyTryAgain").into(),
        "context_limit" => cadrega_i18n::t("shell.orchestra.noLongerFitsInContext").into(),
        "auth" => cadrega_i18n::t("shell.orchestra.accountNeedsYourAttention").into(),
        "transport" => cadrega_i18n::t("shell.orchestra.connectionLost").into(),
        _ => cadrega_i18n::t("shell.orchestra.providerError").into(),
    }
}

/// A failure as a notice's paragraph: its word with a capital and a full stop (derive.ts `failureBody`).
pub fn failure_body(failure: Option<&TurnFailure>, now: f64) -> Option<String> {
    let word = failure_word(failure?, now);
    let mut letters = word.chars();
    let first = letters.next()?;
    Some(format!("{}{}.", first.to_uppercase(), letters.as_str()))
}

// ── «Segno» ──────────────────────────────────────────────────────────────────────

/// The badge in the mark's corner: × for what failed, ? for what waits for an answer; nothing else.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Badge {
    Error,
    Ask,
}

pub fn badge_of(severity: Severity) -> Option<Badge> {
    match severity {
        Severity::Error => Some(Badge::Error),
        Severity::Block => Some(Badge::Ask),
        _ => None,
    }
}

/// A tint of the capsule's text: nothing else on it is coloured.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ink {
    Danger,
    Warn,
}

/// The tint of the status word and of the explaining text, by severity.
pub fn word_tone(severity: Severity) -> Option<Ink> {
    match severity {
        Severity::Error => Some(Ink::Danger),
        Severity::Warn => Some(Ink::Warn),
        _ => None,
    }
}
pub fn text_tone(severity: Severity) -> Option<Ink> {
    (severity == Severity::Warn).then_some(Ink::Warn)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tick {
    Off,
    On,
    Warn,
    Danger,
}

/// Five ticks for a share used: one every 20%, the last lit one amber from the threshold and red
/// at the limit.
pub fn ticks(pct: f64, threshold: f64) -> [Tick; 5] {
    let p = pct.clamp(0., 100.);
    let lit = (p / 20.).round() as usize;
    std::array::from_fn(|i| {
        if i >= lit {
            Tick::Off
        } else if i + 1 == lit && p >= 100. {
            Tick::Danger
        } else if i + 1 == lit && p >= threshold {
            Tick::Warn
        } else {
            Tick::On
        }
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Level {
    Under,
    Near,
    Reached,
}

pub fn usage_level(pct: f64, threshold: f64) -> Level {
    if pct >= 100. {
        Level::Reached
    } else if pct >= threshold {
        Level::Near
    } else {
        Level::Under
    }
}

/// A usage window in a word: by its kind or by an id every provider shares; other words as they are.
pub fn window_label(window: &str) -> String {
    match window {
        "" => String::new(),
        "session" | "five_hour" => "5 h".into(),
        "weekly" | "seven_day" => cadrega_i18n::t("shell.notch.week").into(),
        "monthly" => cadrega_i18n::t("shell.notch.month").into(),
        "other" | "credits" => cadrega_i18n::t("shell.notch.credits").into(),
        other => other.strip_prefix("model:").map_or_else(|| other.to_string(), |model| cadrega_i18n::tf("shell.notch.modelWeek", &[("model", &(model).to_string())])),
    }
}

/// «reset fra 20 min», «reset fra 2 h» when near; «reset 18:40» later today; a day and time after that.
pub fn reset_label(resets_at: Option<f64>, now: f64) -> String {
    let Some(resets_at) = resets_at else { return String::new() };
    let left = resets_at - now;
    if left <= 0. {
        return String::new();
    }
    let at = local(resets_at);
    if left < 60. * 60_000. {
        return cadrega_i18n::tf("shell.notch.resetsInMin", &[("value", &((left / 60_000.).round().max(1.) as i64).to_string())]);
    }
    if left < 3. * 60. * 60_000. {
        return cadrega_i18n::tf("shell.notch.resetsInH", &[("value", &((left / (60. * 60_000.)).round() as i64).to_string())]);
    }
    if at.same_day(local(now)) {
        return cadrega_i18n::tf("shell.notch.resetTime", &[("value", &(at.time()).to_string())]);
    }
    if left < 6. * 86_400_000. {
        return cadrega_i18n::tf("shell.notch.resetDay", &[("value", &(cadrega_sidebar::weekday_short(at.weekday as usize % 7)).to_string()), ("second", &(at.time()).to_string())]);
    }
    cadrega_i18n::tf("shell.notch.resetTime", &[("value", &(at.day_month()).to_string())])
}

fn whole_pct(pct: f64) -> String {
    format!("{}%", pct.clamp(0., 100.).round() as i64)
}

/// What a segment says after its ticks. Alone: the share, its window and its reset («92% · 5 h ·
/// reset 18:40»). Among others there is room for one thing: the share, or at the limit the reset.
pub fn usage_words(u: &UsageRow, now: f64, alone: bool) -> (Option<String>, String) {
    let reset = reset_label(u.resets_at, now);
    let pct = whole_pct(u.pct);
    if u.pct >= 100. {
        return (reset.is_empty().then_some(pct), reset);
    }
    let rest = if alone { [window_label(&u.window_label), reset].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ") } else { String::new() };
    (Some(pct), rest)
}

/// The card's line for an account: everything, in words.
pub fn usage_detail(u: &UsageRow, now: f64) -> String {
    [whole_pct(u.pct), window_label(&u.window_label), reset_label(u.resets_at, now)].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ")
}

/// The ring's share left for the time left, 0 to 1 (`ringOffset`, read the other way round).
pub fn ring_left(left_ms: f64, total_ms: f64) -> f32 {
    if total_ms > 0. { (left_ms / total_ms).clamp(0., 1.) as f32 } else { 0. }
}

// ── A call (kinds/call.tsx) ──────────────────────────────────────────────────────

/// One line on what happens in the call, as the card says it. A call another window holds: its
/// phase is all this window knows of it.
pub fn call_status(d: &CallData, now: f64) -> String {
    match d.phase {
        CallPhase::Connecting => cadrega_i18n::t("shell.notch.connecting").into(),
        CallPhase::Ending => cadrega_i18n::t("shell.notch.endingVoiceChat").into(),
        CallPhase::Ended => match d.started_at {
            Some(started) => cadrega_i18n::tf("shell.notch.voiceChatEnded", &[("value", &(format_duration(d.ended_at.unwrap_or(now) - started)).to_string())]),
            None => cadrega_i18n::t("shell.notch.voiceEnded").into(),
        },
        CallPhase::Failed => cadrega_i18n::t("shell.notch.voiceChatDidntStart").into(),
        CallPhase::Live => cadrega_i18n::t("shell.notch.online").into(),
    }
}

// ── A provider's update (kinds/update.tsx, the phase the window is told: available) ──

/// The card's paragraph.
pub fn update_body(d: &UpdateData) -> String {
    match d.via.as_str() {
        "cadrega" => cadrega_i18n::tf("shell.notch.cadregaIncludesTheNewVersion", &[("value", &(d.installed).to_string())]),
        "self" => cadrega_i18n::tf("shell.notch.youHaveUpdatesAutomaticallyOn", &[("value", &(d.installed).to_string()), ("second", &(d.provider).to_string())]),
        _ => cadrega_i18n::tf("shell.notch.youHaveOpenChatsWill", &[("value", &(d.installed).to_string())]),
    }
}

/// The headline, for the label read aloud.
pub fn update_title(d: &UpdateData) -> String {
    cadrega_i18n::tf("shell.notch.versionReleased", &[("value", &(d.provider).to_string()), ("second", &(d.latest).to_string())])
}

/// The line's words after the provider's name.
pub fn update_text(d: &UpdateData) -> String {
    cadrega_i18n::tf("shell.notch.release", &[("value", &(d.latest).to_string())])
}
