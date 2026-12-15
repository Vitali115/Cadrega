//! What the island holds and how it may say it: the activity model (island/types.ts), the
//! presentation and the policy every notification is drawn from (notch/model.ts), and Settings ›
//! Notifiche as the core keeps them (packages/contracts/src/notifications.ts). Pure: no clock of
//! its own, no window, no core. The words are the web build's, letter for letter.
use serde_json::Value;

// ── Settings › Notifiche ─────────────────────────────────────────────────────────

/// The categories the person can turn on or off (`NOTIFICATION_CATEGORIES`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Category {
    Ask,
    Orchestra,
    Limits,
    Background,
    Errors,
    Reminders,
    Connect,
    Providers,
}

impl Category {
    pub const ALL: [Category; 8] = [Category::Ask, Category::Orchestra, Category::Limits, Category::Background, Category::Errors, Category::Reminders, Category::Connect, Category::Providers];
    pub fn name(self) -> &'static str {
        match self {
            Category::Ask => "ask",
            Category::Orchestra => "orchestra",
            Category::Limits => "limits",
            Category::Background => "background",
            Category::Errors => "errors",
            Category::Reminders => "reminders",
            Category::Connect => "connect",
            Category::Providers => "providers",
        }
    }
}

/// `NOTIFICATION_DURATION_SCALE`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Duration {
    Short,
    #[default]
    Normal,
    Long,
}

impl Duration {
    pub fn scale(self) -> f64 {
        match self {
            Duration::Short => 0.6,
            Duration::Normal => 1.,
            Duration::Long => 1.6,
        }
    }
}

/// «Non disturbare» (`NOTIFICATION_DND_MODES`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Dnd {
    #[default]
    Off,
    Hour,
    Morning,
    On,
}

/// A usage window silenced until it resets (`NotificationMute`), and a limit's cycle as the
/// core's ledger says it (`LimitCycle`, whose first four fields are a mute's).
#[derive(Clone, Debug, PartialEq)]
pub struct Mute {
    pub provider: String,
    pub account: String,
    pub window: String,
    pub resets_at: Option<f64>,
}

impl Mute {
    /// `notificationMuteKey`: one per provider, account and window.
    pub fn key(&self) -> String {
        format!("{}\u{0}{}\u{0}{}", self.provider, self.account, self.window)
    }
    pub fn read(value: &Value) -> Option<Mute> {
        Some(Mute {
            provider: value.get("provider")?.as_str()?.to_string(),
            account: value.get("account")?.as_str()?.to_string(),
            window: value.get("window")?.as_str()?.to_string(),
            resets_at: value.get("resetsAt").and_then(Value::as_f64),
        })
    }
    pub fn json(&self) -> Value {
        serde_json::json!({ "provider": self.provider, "account": self.account, "window": self.window, "resetsAt": self.resets_at.map(|at| at as i64) })
    }
}

/// `NotificationSettings`, with the defaults of `NOTIFICATION_DEFAULTS`.
#[derive(Clone, Debug, PartialEq)]
pub struct Settings {
    pub enabled: bool,
    /// By `Category::ALL`'s order.
    pub categories: [bool; 8],
    /// `orchestraFinished`: each started chat that finishes ("each"), or the whole work ("end").
    pub orchestra_each: bool,
    pub limit_threshold: f64,
    pub limit_reset: bool,
    pub muted: Vec<Mute>,
    pub duration: Duration,
    pub dnd: Dnd,
    pub dnd_until: Option<f64>,
    pub dnd_pass_blocking: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings { enabled: false, categories: [true; 8], orchestra_each: false, limit_threshold: 90., limit_reset: true, muted: Vec::new(), duration: Duration::Normal, dnd: Dnd::Off, dnd_until: None, dnd_pass_blocking: true }
    }
}

impl Settings {
    /// The core's document, each field read by itself: one it writes otherwise costs that field's
    /// default, not the settings.
    pub fn read(value: &Value) -> Settings {
        let mut s = Settings::default();
        let flag = |key: &str, default: bool| value.get(key).and_then(Value::as_bool).unwrap_or(default);
        s.enabled = flag("enabled", s.enabled);
        for (i, category) in Category::ALL.iter().enumerate() {
            s.categories[i] = value.get("categories").and_then(|c| c.get(category.name())).and_then(Value::as_bool).unwrap_or(true);
        }
        s.orchestra_each = value.get("orchestraFinished").and_then(Value::as_str) == Some("each");
        s.limit_threshold = value.get("limitThreshold").and_then(Value::as_f64).filter(|t| (50. ..=95.).contains(t)).unwrap_or(s.limit_threshold);
        s.limit_reset = flag("limitReset", s.limit_reset);
        s.muted = value.get("muted").and_then(Value::as_array).map(|list| list.iter().filter_map(Mute::read).collect()).unwrap_or_default();
        s.duration = match value.get("duration").and_then(Value::as_str) {
            Some("short") => Duration::Short,
            Some("long") => Duration::Long,
            _ => Duration::Normal,
        };
        s.dnd = match value.get("dnd").and_then(Value::as_str) {
            Some("hour") => Dnd::Hour,
            Some("morning") => Dnd::Morning,
            Some("on") => Dnd::On,
            _ => Dnd::Off,
        };
        s.dnd_until = value.get("dndUntil").and_then(Value::as_f64);
        s.dnd_pass_blocking = flag("dndPassBlocking", s.dnd_pass_blocking);
        s
    }

    pub fn category(&self, category: Category) -> bool {
        self.categories[Category::ALL.iter().position(|c| *c == category).unwrap_or(0)]
    }

    /// `notificationDndActive`.
    pub fn dnd_active(&self, now: f64) -> bool {
        match self.dnd {
            Dnd::Off => false,
            Dnd::On => true,
            Dnd::Hour | Dnd::Morning => self.dnd_until.is_some_and(|until| now < until),
        }
    }
}

// ── The policy: a topic's class, its time, whether it may be said ─────────────────

/// How much it matters. Only `Error` (×) and `Block` (?) put a badge on the mark.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Severity {
    Ok,
    Info,
    Warn,
    Error,
    Block,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rule {
    pub severity: Severity,
    pub category: Category,
    pub persistent: bool,
}

/// `noticeClass`: a class determines a notification's visible time and resting form.
pub fn notice_class(topic: &str) -> Rule {
    let rule = |severity, category, persistent| Rule { severity, category, persistent };
    if topic == "ask" || topic == "chat-elsewhere" {
        return rule(Severity::Block, if topic == "ask" { Category::Ask } else { Category::Connect }, true);
    }
    if topic == "done" {
        return rule(Severity::Ok, Category::Background, false);
    }
    if topic == "later" {
        return rule(Severity::Warn, Category::Reminders, false);
    }
    if topic.starts_with("orchestra-") {
        if topic.ends_with("budget") || topic.ends_with("full") {
            return rule(Severity::Block, Category::Orchestra, true);
        }
        let severity = if topic.ends_with("failed") {
            Severity::Error
        } else if topic.contains("held") || topic.contains("stalled") {
            Severity::Warn
        } else {
            Severity::Info
        };
        return rule(severity, Category::Orchestra, false);
    }
    if topic.starts_with("limit-") || topic.starts_with("credits-") {
        return rule(if topic.ends_with("reset") { Severity::Info } else { Severity::Warn }, Category::Limits, false);
    }
    if ["billing-refused", "login-expired", "key-invalid"].contains(&topic) {
        return rule(Severity::Block, Category::Providers, true);
    }
    if ["net-down", "core-down"].contains(&topic) {
        return rule(Severity::Error, Category::Errors, true);
    }
    if topic.ends_with("-back") {
        return rule(Severity::Ok, Category::Errors, false);
    }
    if topic.ends_with("-failed") || topic.ends_with("-down") {
        return rule(Severity::Error, if topic == "fork-failed" { Category::Background } else { Category::Errors }, false);
    }
    if topic.starts_with("fork-") || topic == "chat-finished" {
        return rule(if topic.starts_with("fork-") { Severity::Ok } else { Severity::Info }, Category::Background, false);
    }
    rule(Severity::Info, Category::Providers, false)
}

/// `lifeMs`: how long a class stays on screen, by the settings' one lever.
pub fn life_ms(severity: Severity, duration: Duration) -> f64 {
    let base = match severity {
        Severity::Ok => 2400.,
        Severity::Info => 5000.,
        Severity::Warn => 8000.,
        Severity::Error => 10000.,
        Severity::Block => 6000.,
    };
    base * duration.scale()
}

/// `actionNeedsArming`: the answers that take a press only once seen for a while.
pub fn action_needs_arming(id: &str) -> bool {
    id == "allow" || id == "deny" || id == "more"
}

/// `notificationAllowed`: whether a topic may be said now, by the settings.
pub fn notification_allowed(topic: &str, config: &Settings, now: f64) -> bool {
    if topic == "call" {
        return true;
    }
    let rule = notice_class(topic);
    let required = ["net-down", "core-down", "net-back", "core-back", "login-expired", "key-invalid", "billing-refused"].contains(&topic);
    config.enabled && (!config.dnd_active(now) || (rule.severity == Severity::Block && config.dnd_pass_blocking)) && (config.category(rule.category) || required)
}

/// `usageWindowLabel`: a usage window in the person's words.
pub fn usage_window_label(id: &str, kind: Option<&str>, minutes: Option<f64>) -> String {
    let minutes = minutes.filter(|m| *m != 0.);
    if id == "credits" {
        return cadrega_i18n::t("shell.notch.credits").into();
    }
    if let Some(model) = id.strip_prefix("model:") {
        return cadrega_i18n::tf("shell.notch.modelWeekly", &[("model", &(model).to_string())]);
    }
    if minutes == Some(10080.) || kind == Some("weekly") || id == "seven_day" || (minutes.is_none() && id == "secondary") {
        return cadrega_i18n::t("shell.notch.weekly").into();
    }
    if kind == Some("monthly") {
        return cadrega_i18n::t("shell.notch.monthly").into();
    }
    if let Some(m) = minutes {
        return if m % 60. == 0. { format!("{} ore", js_number(m / 60.)) } else { format!("{} min", js_number(m)) };
    }
    if kind == Some("session") || id == "five_hour" || id == "primary" {
        return cadrega_i18n::t("shell.composer.5Hours").into();
    }
    id.to_string()
}

/// A number as JavaScript writes it in a template: whole ones without a fraction.
pub fn js_number(n: f64) -> String {
    if n.is_finite() && n.fract() == 0. && n.abs() < 9e15 { format!("{}", n as i64) } else { format!("{n}") }
}

// ── The presentation ─────────────────────────────────────────────────────────────

/// Who speaks, drawn on the left: a provider's logo, Orchestra's circle, or one of Cadrega's marks.
#[derive(Clone, Debug, PartialEq)]
pub enum Sender {
    Provider { provider: String, account: Option<String>, account_label: Option<String> },
    Orchestra { root: Option<String> },
    Cadrega,
    Reminder,
    Connect { computer: String },
    /// Several accounts at once: the usage gauge, whoever sent them (segno/words.ts `senderOf`).
    Usage,
}

impl Sender {
    pub fn provider(provider: impl Into<String>) -> Sender {
        Sender::Provider { provider: provider.into(), account: None, account_label: None }
    }
}

/// One account's usage window: a segment of five ticks in the capsule, a meter in the card.
#[derive(Clone, Debug, PartialEq)]
pub struct UsageRow {
    pub provider: String,
    pub account: String,
    pub label: String,
    pub pct: f64,
    pub window: String,
    pub window_label: String,
    pub resets_at: Option<f64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PresentedAction {
    pub id: &'static str,
    pub label: String,
    pub compact: bool,
    pub disabled: bool,
    pub requires_arming: bool,
}

/// `NotificationPresentation`: what one notification says, whatever kind it is.
#[derive(Clone, Debug, PartialEq)]
pub struct Presentation {
    pub sender: Sender,
    pub severity: Severity,
    pub category: Category,
    pub subject: String,
    pub text: String,
    pub detail: Option<String>,
    pub code: Option<String>,
    pub word: Option<String>,
    pub usage: Vec<UsageRow>,
    pub count: u32,
    pub dismissible: bool,
    pub limit_threshold: f64,
    pub actions: Vec<PresentedAction>,
    pub life_ms: f64,
}

/// `presentationActions`: the answer first («Consenti», «Concedi», «Apri e rispondi»), then the
/// primary one, then the rest, each in the order given.
pub fn presentation_actions(actions: &[Action]) -> Vec<PresentedAction> {
    let rank = |a: &Action| if a.id == "allow" || a.id == "more" || a.id == "answer" { 0 } else if a.tone == ActionTone::Primary { 1 } else { 2 };
    let mut ordered: Vec<&Action> = actions.iter().collect();
    ordered.sort_by_key(|a| rank(a));
    ordered.into_iter().map(|a| PresentedAction { id: a.id, label: a.label.clone(), compact: a.compact, disabled: a.disabled, requires_arming: action_needs_arming(a.id) }).collect()
}

// ── Activities ───────────────────────────────────────────────────────────────────

/// How the island is showing: nothing, the mark alone, the line, or the card.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Mode {
    #[default]
    Hidden,
    Minimal,
    Compact,
    Expanded,
}

/// `PRIORITY`, highest first.
pub mod priority {
    pub const CALL: f64 = 100.;
    pub const BLOCKING: f64 = 80.;
    pub const ATTENTION: f64 = 60.;
    pub const INFO: f64 = 20.;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum ActionTone {
    #[default]
    Default,
    Primary,
    Danger,
    Toggle,
}

/// What a button does in this window, as data: the shell runs it (mod.rs `Shell::notch_act`).
#[derive(Clone, Debug, PartialEq, Default)]
pub enum Act {
    #[default]
    None,
    /// Brings a chat of this Mac to the front.
    Open(String),
    /// «Apri» on a paired Computer's chat, by its qualified key: only one still told and waiting.
    OpenElsewhere(String),
    /// «Ricordamelo», «Apri»: the chat in front, the reminder taken.
    OpenLater(String),
    /// «Fatto»: the reminder taken, the chat left where it is.
    TakeLater(String),
    /// «Fra 1 ora».
    PutOff(String),
    /// An approval answered once: allowed with that option, or refused.
    Resolve { approval: String, allow: bool, option: Option<String> },
    /// Settings › Providers, at that account's row when one is named.
    OpenProviders(Option<String>),
    StopVoice(String),
    /// «Riprendi» or «Consegna ora», for the held answers it was said for (`since`).
    Deliver { chat: String, resume: bool, since: Option<String> },
    /// «Concedi altri $15» / «Concedi altre 24».
    AllowMore { root: String, budget: bool, amount: f64 },
    /// «Silenzia»: that usage window until it resets.
    Mute(Mute),
}

/// A button an activity offers in its card (and, for the compact one, on the line).
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Action {
    pub id: &'static str,
    pub label: String,
    pub tone: ActionTone,
    /// For toggles: whether it is on.
    pub pressed: bool,
    pub disabled: bool,
    /// Removing the activity once the action ran.
    pub dismisses: bool,
    /// Also offered on the line, as text (the one thing to do: «Apri»).
    pub compact: bool,
    /// What the action stands for beyond its words: an amount, an approval's id and text.
    pub key: Option<String>,
    /// Collapsing the island once the action ran (default: true for non-toggles).
    pub collapses: Option<bool>,
    pub run: Act,
}

impl Action {
    pub fn new(id: &'static str, label: impl Into<String>, run: Act) -> Action {
        Action { id, label: label.into(), run, ..Action::default() }
    }
    pub fn primary(mut self) -> Action {
        self.tone = ActionTone::Primary;
        self
    }
    pub fn compact(mut self) -> Action {
        self.compact = true;
        self
    }
    pub fn key(mut self, key: impl Into<String>) -> Action {
        self.key = Some(key.into());
        self
    }
    pub fn dismisses(mut self) -> Action {
        self.dismisses = true;
        self
    }
    /// `actionFace`: what a button showed for an action. A press acts only while the activity's
    /// current action has the same face.
    pub fn face(&self) -> String {
        let tone = match self.tone {
            ActionTone::Default => "",
            ActionTone::Primary => "primary",
            ActionTone::Danger => "danger",
            ActionTone::Toggle => "toggle",
        };
        [self.id, &self.label, tone, if self.pressed { "on" } else { "" }, if self.disabled { "off" } else { "" }, self.key.as_deref().unwrap_or("")].join("\u{0}")
    }
}

/// The small × on a card the person may dismiss: an action of its own, under the same rule.
pub const DISMISS: &str = "dismiss";

/// An arrival (`ActivityAlert`): not said (`undefined`), refused (`false`), the pill brought to
/// the front, or the card popped open. The two «no» differ where the web build's do: an activity
/// pushed again without a word on its arrival does not end the turn it is having in front.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Alert {
    Unset,
    Off,
    Peek(Option<f64>),
    /// The card popped open: no kind the window is told asks for it today (every notification
    /// peeks), the machine keeps its rule.
    #[allow(dead_code)]
    Open(Option<f64>),
}

impl Alert {
    /// Whether it asks to show itself (a truthy `alert`).
    pub fn is_some(self) -> bool {
        matches!(self, Alert::Peek(_) | Alert::Open(_))
    }
    pub fn ms(self) -> Option<f64> {
        match self {
            Alert::Unset | Alert::Off => None,
            Alert::Peek(ms) | Alert::Open(ms) => ms,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Rest {
    #[default]
    Compact,
    Minimal,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Notice,
    Ask,
    Call,
    Later,
    Update,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Kind::Notice => "notice",
            Kind::Ask => "ask",
            Kind::Call => "call",
            Kind::Later => "later",
            Kind::Update => "update",
        }
    }
}

/// `NoticeData`: one of Cadrega's own reasons to interrupt, in words.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct NoticeData {
    pub topic: String,
    pub sender: Option<Sender>,
    pub usage: Vec<UsageRow>,
    pub count: Option<u32>,
    pub word: Option<String>,
    /// The headline: «Claude ha finito i crediti».
    pub title: String,
    pub body: Option<String>,
    /// The line's few words, when the title is long: «Crediti finiti».
    pub short: Option<String>,
    pub badge: Option<String>,
    /// The provider, as the person reads it: «Claude».
    pub provider: Option<String>,
    /// The stable key of what it is about: an account (`claude:default`) or a provider (`codex`).
    pub source: Option<String>,
    /// The chat it is about: its id, for groups and ids, never shown.
    pub chat: Option<String>,
    pub chat_name: Option<String>,
}

/// A permission's request exactly as the pill reads it (pill/consent.ts `fullRequest`).
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Request {
    /// Each part's text, and whether it is code (a command) or words (a resource).
    pub parts: Vec<(String, bool)>,
    pub whole: bool,
    pub fits: bool,
}

impl Request {
    /// `askText`: what the person sees, joined as the pill joins it.
    pub fn text(&self) -> String {
        self.parts.iter().map(|(text, _)| text.as_str()).collect::<Vec<_>>().join("\n")
    }
}

#[derive(Clone, Debug, PartialEq, Default)]
pub struct AskData {
    pub question: bool,
    pub approval_id: String,
    pub conversation_id: String,
    /// The chat's title.
    pub chat: String,
    pub provider: Option<String>,
    pub orchestra: bool,
    /// What it wants, in a few words (the approval's title, or «Ti fa una domanda»).
    pub title: String,
    pub request: Request,
    /// A question's own words.
    pub question_text: Option<String>,
    pub allow_label: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum CallPhase {
    Connecting,
    #[default]
    Live,
    /// Voce & Chiamate 3.5: a call is no longer the island's (the call layer's pill says it);
    /// the phases stay for the web island's scenes and words.
    #[allow(dead_code)]
    Ending,
    Ended,
    /// A call that did not start: said by the window that holds it, never by one that only hears of it.
    #[allow(dead_code)]
    Failed,
}

#[derive(Clone, Debug, PartialEq, Default)]
pub struct CallData {
    pub phase: CallPhase,
    /// The chat the call talks to.
    pub title: String,
    pub started_at: Option<f64>,
    pub ended_at: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Default)]
pub struct LaterData {
    pub conversation_id: String,
    pub chat: String,
    pub note: Option<String>,
    pub until: f64,
}

#[derive(Clone, Debug, PartialEq, Default)]
pub struct UpdateData {
    pub provider_id: String,
    /// As the person reads it: «Codex», «Claude Code».
    pub provider: String,
    pub installed: String,
    pub latest: String,
    /// "cli", "cadrega" or "self".
    pub via: String,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Data {
    Notice(NoticeData),
    Ask(AskData),
    Call(CallData),
    Later(LaterData),
    Update(UpdateData),
}

/// An occurrence's identity for the core's ledger (`NotificationIdentity`): said once on the Mac.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Identity {
    pub key: String,
    pub occurrence: String,
}

/// `ActivityInput`: what any part of the engine pushes into the queue.
#[derive(Clone, Debug, PartialEq)]
pub struct ActivityInput {
    /// Stable: pushing the same id again updates the activity in place.
    pub id: String,
    pub kind: Kind,
    pub priority: f64,
    /// Read aloud and shown as a tooltip.
    pub label: String,
    pub data: Data,
    pub actions: Vec<Action>,
    pub persistent: bool,
    pub ttl_ms: Option<f64>,
    pub until_seen_ms: Option<f64>,
    pub dismissible: bool,
    pub alert: Alert,
    /// Same group: pushing replaces the others of the group.
    pub group: Option<String>,
    pub rest: Rest,
    /// Pushing again with `alert` re-alerts even though the id is known.
    pub realert: bool,
    pub occurrence: Option<String>,
    pub notification_topic: Option<String>,
    pub presentation: Option<Presentation>,
    pub receipt: Option<Identity>,
    pub limit_cycle: Option<Mute>,
}

impl ActivityInput {
    pub fn new(id: impl Into<String>, kind: Kind, priority: f64, label: impl Into<String>, data: Data) -> ActivityInput {
        ActivityInput {
            id: id.into(),
            kind,
            priority,
            label: label.into(),
            data,
            actions: Vec::new(),
            persistent: false,
            ttl_ms: None,
            until_seen_ms: None,
            dismissible: false,
            alert: Alert::Unset,
            group: None,
            rest: Rest::Compact,
            realert: false,
            occurrence: None,
            notification_topic: None,
            presentation: None,
            receipt: None,
            limit_cycle: None,
        }
    }

    /// The topic the settings judge it by (`a.notificationTopic ?? a.kind`).
    pub fn topic(&self) -> &str {
        self.notification_topic.as_deref().unwrap_or(self.kind.name())
    }
}

/// An activity as the queue keeps it.
#[derive(Clone, Debug, PartialEq)]
pub struct Activity {
    pub input: ActivityInput,
    /// When it was first pushed (ms). Ties in priority go to the newest.
    pub created_at: f64,
    pub updated_at: f64,
    /// In-place content changes; a new occurrence starts at zero.
    pub revision: u32,
    /// Visible time left for a timed notification while it waits off screen.
    pub remaining_ms: Option<f64>,
    /// When it leaves by itself, or none while waiting or persistent.
    pub expires_at: Option<f64>,
    pub alerted_at: Option<f64>,
    /// The queue's count of alerts when it last asked to show: the machine's watermark compares these.
    pub alert_seq: Option<u64>,
    /// Push order: breaks ties between activities pushed in the same millisecond.
    pub seq: u64,
    pub seen_at: Option<f64>,
}

impl std::ops::Deref for Activity {
    type Target = ActivityInput;
    fn deref(&self) -> &ActivityInput {
        &self.input
    }
}

/// `presentActivity`: the policy laid over what was pushed. A class decides its visible time and
/// its resting form; the presentation is what «Segno» draws.
pub fn present_activity(mut input: ActivityInput, settings: &Settings, now: f64) -> ActivityInput {
    let Some(topic) = input.notification_topic.clone() else { return input };
    let rule = notice_class(&topic);
    let duration = life_ms(rule.severity, settings.duration);
    // What each kind's data says for the fields the presentation reads (`d` in model.ts).
    struct Facts {
        sender: Option<Sender>,
        orchestra: bool,
        provider: Option<String>,
        provider_id: Option<String>,
        chat: Option<String>,
        chat_name: Option<String>,
        text: Option<String>,
        body: Option<String>,
        code: Option<String>,
        word: Option<String>,
        usage: Vec<UsageRow>,
        count: Option<u32>,
    }
    let d = match &input.data {
        Data::Notice(n) => Facts {
            sender: n.sender.clone(),
            orchestra: false,
            provider: n.provider.clone(),
            provider_id: None,
            chat: n.chat.clone(),
            chat_name: n.chat_name.clone(),
            text: Some(n.short.clone().unwrap_or_else(|| n.title.clone())),
            body: n.body.clone(),
            code: None,
            word: n.word.clone().or_else(|| n.badge.clone()),
            usage: n.usage.clone(),
            count: n.count,
        },
        Data::Ask(a) => Facts {
            sender: None,
            orchestra: a.orchestra,
            provider: a.provider.clone(),
            provider_id: None,
            chat: Some(a.chat.clone()),
            chat_name: None,
            text: Some(a.question_text.clone().unwrap_or_else(|| a.title.clone())),
            body: None,
            code: Some(a.request.text()),
            word: None,
            usage: Vec::new(),
            count: None,
        },
        Data::Later(l) => Facts { sender: None, orchestra: false, provider: None, provider_id: None, chat: Some(l.chat.clone()), chat_name: None, text: l.note.clone(), body: None, code: None, word: None, usage: Vec::new(), count: None },
        Data::Update(u) => Facts { sender: None, orchestra: false, provider: Some(u.provider.clone()), provider_id: Some(u.provider_id.clone()), chat: None, chat_name: None, text: None, body: None, code: None, word: None, usage: Vec::new(), count: None },
        Data::Call(_) => Facts { sender: None, orchestra: false, provider: None, provider_id: None, chat: None, chat_name: None, text: None, body: None, code: None, word: None, usage: Vec::new(), count: None },
    };
    let sender = d.sender.unwrap_or_else(|| {
        if d.orchestra || topic.starts_with("orchestra-") {
            Sender::Orchestra { root: d.chat.clone() }
        } else if let Some(provider) = &d.provider {
            Sender::provider(d.provider_id.clone().unwrap_or_else(|| provider.to_lowercase()))
        } else if input.kind == Kind::Later {
            Sender::Reminder
        } else {
            Sender::Cadrega
        }
    });
    let subject = d.chat_name.or(if input.kind == Kind::Ask || input.kind == Kind::Later { d.chat } else { d.provider }).unwrap_or_else(|| "Cadrega".into());
    input.presentation = Some(Presentation {
        sender,
        severity: rule.severity,
        category: rule.category,
        subject,
        text: d.text.unwrap_or_else(|| input.label.clone()),
        detail: d.body,
        code: d.code,
        word: d.word,
        usage: d.usage,
        count: d.count.unwrap_or(1),
        dismissible: input.dismissible,
        limit_threshold: settings.limit_threshold,
        actions: presentation_actions(&input.actions),
        life_ms: duration,
    });
    input.persistent = rule.persistent;
    input.rest = if rule.persistent { Rest::Minimal } else { Rest::Compact };
    input.until_seen_ms = None;
    input.ttl_ms = Some(duration);
    input.alert = if input.alert == Alert::Off || ["net-down", "core-down"].contains(&topic.as_str()) || settings.dnd_active(now) { Alert::Off } else { Alert::Peek(Some(duration)) };
    input
}
