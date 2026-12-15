//! Puts the deriver's answers into the window's one queue, with their buttons (notch/bind.ts, and
//! the kinds each becomes: island/kinds/*.tsx): what stands is pushed when it changes and removed
//! when it is over; what the person dismissed stays away while it stands; moments are pushed once.
//! What it needs of the core (a group's grant, how much «Concedi» gives) it asks as data (`Ask`),
//! and is told the answer.
use super::derive::{Answer, Moment, ProviderUpdate, Reminder, Standing};
use super::model::{
    js_number, life_ms, notice_class, notification_allowed, priority, Act, Action, ActionTone, ActivityInput, Alert, AskData, CallData, CallPhase, Data, Identity, Kind, LaterData, NoticeData, Request, Rest, Sender, UpdateData,
};
use super::queue::{Patch, Queue};
use super::words;
use cadrega_core_client::Approval;
use indexmap::IndexMap;
use serde_json::{json, Value};
use std::collections::HashMap;

/// «Fra 1 ora» (sidebarView.ts `LATER_PUT_OFF`).
pub const LATER_PUT_OFF: f64 = 60. * 60_000.;
/// The reminders said in a window that are remembered (the oldest forgotten past it).
const LATER_SAID_KEPT: usize = 200;

// ── A permission's request (pill/consent.ts) ─────────────────────────────────────

/// The most a permission may say to be answered outside its chat, where it is then shown whole.
const INLINE_CHARS: usize = 240;
const INLINE_LINES: usize = 3;

/// JavaScript's `\s`.
fn js_space(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// Unicode's format characters (Cf): direction controls, zero-width characters, the BOM, tags.
fn format_char(c: char) -> bool {
    matches!(c as u32,
        0xad | 0x600..=0x605 | 0x61c | 0x6dd | 0x70f | 0x890..=0x891 | 0x8e2 | 0x180e | 0x200b..=0x200f | 0x202a..=0x202e | 0x2060..=0x2064 | 0x2066..=0x206f | 0xfeff | 0xfff9..=0xfffb
        | 0x110bd | 0x110cd | 0x13430..=0x1343f | 0x1bca0..=0x1bca3 | 0x1d173..=0x1d17a | 0xe0001 | 0xe0020..=0xe007f)
}

/// What the chat's own approval card shows of a permission, untruncated and exactly as it is: its
/// resource when it is not the detail itself, then its detail (a command, as code). `whole`: short
/// enough to be shown whole (240 characters and three lines at most, counted on the raw text).
/// `fits`: whole and plainly readable, so that it may be allowed or refused there: no whitespace
/// but ordinary spaces and line breaks, none at either end; no invisible format or control
/// character. Never a «Consenti» beside text the person cannot see in full as it is.
pub fn full_request(detail: &str, resource: Option<&str>) -> Request {
    let resource = resource.unwrap_or("");
    let mut parts = Vec::new();
    if !resource.is_empty() && resource != detail {
        parts.push((resource.to_string(), false));
    }
    if !detail.is_empty() {
        parts.push((detail.to_string(), true));
    }
    // As the page counts them: UTF-16 units.
    let chars: usize = parts.iter().map(|(text, _)| text.encode_utf16().count()).sum();
    let lines: usize = parts.iter().map(|(text, _)| text.split('\n').count()).sum();
    let plain = parts.iter().all(|(text, _)| {
        let ends = text.chars().next().is_some_and(js_space) || text.chars().next_back().is_some_and(js_space);
        let odd_space = text.chars().any(|c| js_space(c) && c != ' ' && c != '\n');
        let hidden = text.chars().any(|c| c != '\n' && (c.is_control() || format_char(c)));
        !ends && !odd_space && !hidden
    });
    let whole = chars <= INLINE_CHARS && lines <= INLINE_LINES;
    Request { parts, whole, fits: plain && whole }
}

/// The allow option an answer here would use: the one for once, else the first that allows.
fn allow_option(options: Option<&Value>) -> Option<&Value> {
    let options = options?.as_array()?;
    let allows = |o: &&Value| o.get("allow").and_then(Value::as_bool) == Some(true);
    options.iter().filter(allows).find(|o| o.get("scope").and_then(Value::as_str) == Some("once")).or_else(|| options.iter().find(allows))
}

// ── The kinds ────────────────────────────────────────────────────────────────────

/// An approval as the island's data, read by the pill's own rule (kinds/ask.tsx `askFromApproval`).
pub fn ask_from_approval(approval: &Approval, title: &str, provider: Option<String>, orchestra: bool) -> AskData {
    let question = approval.questions.as_ref().and_then(Value::as_array).is_some_and(|q| !q.is_empty());
    AskData {
        question,
        approval_id: approval.id.clone(),
        conversation_id: approval.conversation_id.clone(),
        chat: title.to_string(),
        provider,
        orchestra,
        title: if question { cadrega_i18n::t("shell.notch.hasAQuestion").into() } else { approval.title.clone() },
        request: full_request(&approval.detail, approval.resource.as_deref()),
        question_text: question.then(|| approval.detail.clone()),
        allow_label: allow_option(approval.options.as_ref()).and_then(|o| o.get("label")).and_then(Value::as_str).map(str::to_string),
    }
}

/// A permission or a question as an activity: one per approval. «Rifiuta» and «Consenti» only when
/// the WHOLE request is plainly visible (`fits`); otherwise only «Apri».
pub fn ask_activity(d: AskData, option: Option<String>) -> ActivityInput {
    let here = !d.question && d.request.fits;
    let text = d.request.text();
    // What «Rifiuta» and «Consenti» stand for: this approval, with exactly this text.
    let key = format!("{}\u{0}{}", d.approval_id, text);
    let open = Act::Open(d.conversation_id.clone());
    let mut actions = vec![Action { tone: if here { ActionTone::Default } else { ActionTone::Primary }, ..Action::new("open", cadrega_i18n::t("common.open"), open.clone()).compact().key(d.approval_id.clone()) }];
    if d.question {
        actions.push(Action::new("answer", cadrega_i18n::t("shell.notch.openAndAnswer"), open).primary().key(d.approval_id.clone()));
    }
    if here {
        actions.push(Action::new("deny", cadrega_i18n::t("shell.notch.deny"), Act::Resolve { approval: d.approval_id.clone(), allow: false, option: None }).key(key.clone()));
        actions.push(Action::new("allow", d.allow_label.clone().unwrap_or_else(|| cadrega_i18n::t("shell.notch.allow").into()), Act::Resolve { approval: d.approval_id.clone(), allow: true, option }).primary().key(key));
    }
    let label = format!("«{}» {}: {}", d.chat, if d.question { cadrega_i18n::t("shell.notch.questionLower") } else { cadrega_i18n::t("shell.notch.requestsPermission") }, d.title);
    ActivityInput {
        notification_topic: Some("ask".into()),
        actions,
        persistent: true,
        dismissible: false,
        rest: Rest::Minimal,
        alert: Alert::Peek(Some(6000.)),
        ..ActivityInput::new(format!("ask:{}", d.approval_id), Kind::Ask, priority::BLOCKING, label, Data::Ask(d))
    }
}

/// What a call's actions stand for: the chat whose voice session they act on.
fn call_key(conversation: &str) -> String {
    format!("call:{conversation}")
}

/// The call as an activity (kinds/call.tsx), as a window that does not hold it shows it: its
/// phase, «Apri la chat» and the end. Push it again whenever the call changes; a change of phase
/// brings it in front for a moment.
pub fn call_activity(conversation: &str, data: CallData, open: bool, previous: Option<&CallData>) -> ActivityInput {
    let live = data.phase == CallPhase::Live;
    let busy = data.phase == CallPhase::Connecting || live;
    let over = matches!(data.phase, CallPhase::Ended | CallPhase::Failed);
    let phase_changed = previous.is_some_and(|p| p.phase != data.phase);
    let mut actions = Vec::new();
    if open {
        actions.push(Action::new("open", cadrega_i18n::t("shell.panel.openChat"), Act::Open(conversation.to_string())).key(call_key(conversation)));
    }
    actions.push(Action { tone: ActionTone::Danger, disabled: !busy, collapses: Some(false), ..Action::new("end", cadrega_i18n::t("shell.notch.endVoiceChat"), Act::StopVoice(conversation.to_string())).key(call_key(conversation)) });
    let label = cadrega_i18n::tf("shell.notch.voiceChatWith", &[("value", &(data.title).to_string()), ("second", &(words::call_status(&data, data.ended_at.unwrap_or(0.))).to_string())]);
    ActivityInput {
        actions,
        // While it lasts it stays; once over it says so for a moment and goes.
        persistent: !over,
        ttl_ms: over.then_some(2600.),
        dismissible: over,
        alert: if previous.is_none() || phase_changed { Alert::Peek(Some(if over { 2400. } else { 2600. })) } else { Alert::Unset },
        realert: phase_changed && !live,
        ..ActivityInput::new("call", Kind::Call, priority::CALL, label, Data::Call(data))
    }
}

/// What every button of a reminder stands for: this chat's reminder at this time.
fn later_key(chat: &str, until: f64) -> String {
    format!("later:{chat}:{}", js_number(until))
}

/// «Ricordamelo» as the island's activity (kinds/later.tsx): one per chat. It goes when it is
/// taken or put off, never by a ×: the person asked for it.
pub fn later_activity(r: &Reminder) -> ActivityInput {
    let key = later_key(&r.chat, r.until);
    let title = if r.title.is_empty() { cadrega_i18n::t("shell.menu.chat").to_string() } else { r.title.clone() };
    let label = match &r.note {
        Some(note) => format!("Ricordamelo: «{title}». {note}"),
        None => format!("Ricordamelo: «{title}»"),
    };
    ActivityInput {
        notification_topic: Some("later".into()),
        actions: vec![
            Action::new("open", cadrega_i18n::t("common.open"), Act::OpenLater(r.chat.clone())).primary().compact().key(key.clone()),
            Action::new("put-off", cadrega_i18n::t("shell.notch.in1Hour"), Act::PutOff(r.chat.clone())).key(key.clone()),
            Action::new("done", cadrega_i18n::t("shell.notch.done"), Act::TakeLater(r.chat.clone())).key(key),
        ],
        persistent: false,
        ttl_ms: Some(8000.),
        dismissible: false,
        alert: Alert::Peek(Some(8000.)),
        ..ActivityInput::new(format!("later:{}", r.chat), Kind::Later, priority::ATTENTION, label, Data::Later(LaterData { conversation_id: r.chat.clone(), chat: title, note: r.note.clone(), until: r.until }))
    }
}

/// A provider's command has a newer version (kinds/update.tsx, the phase the window is told:
/// available). No «Aggiorna» is built: «Provider» opens its settings.
pub fn update_activity(u: &ProviderUpdate) -> ActivityInput {
    let data = UpdateData { provider_id: u.provider.clone(), provider: u.label.clone(), installed: u.installed.clone(), latest: u.latest.clone(), via: u.via.clone() };
    let label = format!("{}. {}", words::update_title(&data), words::update_body(&data));
    ActivityInput {
        notification_topic: Some("update".into()),
        actions: vec![Action::new("settings", "Provider", Act::OpenProviders(None)).primary()],
        until_seen_ms: Some(10000.),
        dismissible: true,
        alert: Alert::Peek(Some(3000.)),
        realert: true,
        group: Some(format!("update:{}", u.provider)),
        ..ActivityInput::new(format!("update:{}", u.provider), Kind::Update, priority::INFO, label, Data::Update(data))
    }
}

/// Each topic's place (kinds/notice.tsx `NOTICE_SPECS`): its priority, whether the person may
/// close it, and what it is one of (a newer one of the group replaces the older).
fn notice_spec(topic: &str, d: &NoticeData) -> (f64, bool, Option<String>) {
    // One per account or provider: by the stable key of what it is about, never the words shown.
    let per = |what: &str| d.source.as_ref().or(d.provider.as_ref()).map(|of| format!("{what}:{of}"));
    let per_chat = |what: &str| d.chat.as_ref().filter(|chat| !chat.is_empty()).map(|chat| format!("{what}:{chat}"));
    let chat = d.chat.clone().unwrap_or_default();
    match topic {
        "limit-reset" | "orchestra-held" | "orchestra-delivery-failed" | "orchestra-paused" | "orchestra-stalled" | "orchestra-finished" => (priority::ATTENTION, true, None),
        "credits-out" => (priority::BLOCKING, true, per("credits")),
        "credits-low" => (priority::ATTENTION, true, per("credits")),
        "limit-near" => (priority::ATTENTION, true, per("limit")),
        "limit-reached" => (priority::BLOCKING, true, per("limit")),
        "billing-refused" => (priority::BLOCKING, true, per("billing")),
        "login-expired" => (priority::BLOCKING, true, per("login")),
        "login-renew" => (priority::INFO, true, per("login")),
        "key-invalid" => (priority::BLOCKING, true, per("key")),
        "model-swapped" => (priority::ATTENTION, true, per_chat("swap")),
        "net-down" => (priority::ATTENTION, false, Some("net".into())),
        "net-back" => (priority::INFO, true, Some("net".into())),
        "provider-down" => (priority::ATTENTION, true, per("reach")),
        "provider-back" => (priority::INFO, true, per("reach")),
        "core-down" => (priority::BLOCKING, false, Some("core".into())),
        "core-back" => (priority::INFO, true, Some("core".into())),
        "chat-finished" => (priority::INFO, true, per_chat("chat")),
        "chat-failed" => (priority::ATTENTION, true, per_chat("chat")),
        "orchestra-budget" => (priority::ATTENTION, true, Some(format!("orchestra-budget:{chat}"))),
        "orchestra-full" => (priority::ATTENTION, true, Some(format!("orchestra-full:{chat}"))),
        "orchestra-done" => (priority::INFO, true, per_chat("orchestra")),
        "orchestra-failed" => (priority::ATTENTION, true, per_chat("orchestra")),
        "fork-done" => (priority::INFO, true, per_chat("fork")),
        "fork-failed" => (priority::ATTENTION, true, per_chat("fork")),
        "chat-elsewhere" => (priority::ATTENTION, true, per_chat("elsewhere")),
        _ => (priority::INFO, true, None),
    }
}

/// A notice as an activity (kinds/notice.tsx `noticeActivity`).
pub fn notice_activity(data: NoticeData, id: Option<String>, occurrence: Option<String>, actions: Vec<Action>) -> ActivityInput {
    let topic = data.topic.clone();
    let (priority, dismissible, group) = notice_spec(&topic, &data);
    let rule = notice_class(&topic);
    let duration = life_ms(rule.severity, super::model::Duration::Normal);
    let id = id.or_else(|| group.clone()).unwrap_or_else(|| format!("{topic}:{}", data.chat.as_ref().or(data.provider.as_ref()).unwrap_or(&data.title)));
    let label = match &data.body {
        Some(body) => format!("{}. {body}", data.title),
        None => data.title.clone(),
    };
    ActivityInput {
        occurrence,
        notification_topic: Some(topic),
        actions,
        persistent: rule.persistent,
        ttl_ms: (!rule.persistent).then_some(duration),
        rest: if rule.persistent { Rest::Minimal } else { Rest::Compact },
        dismissible,
        alert: Alert::Peek(Some(duration)),
        group,
        ..ActivityInput::new(id, Kind::Notice, priority, label, Data::Notice(data))
    }
}

// ── The binder ───────────────────────────────────────────────────────────────────

/// What the binder asks of the core.
#[derive(Clone, Debug, PartialEq)]
pub enum Ask {
    /// `notifications.group`: one notice for a burst of the same thing in a tree.
    Group { key: String, occurrence: String, cooldown: u64, count: Option<u32> },
    /// How much «Concedi» would give a tree, as its Orchestra rows offer it (`orchestra.chats`).
    More { root: String, budget: bool },
}

#[derive(Default)]
pub struct Binder {
    /// Standing keys pushed, with what they were pushed with.
    pushed: IndexMap<String, String>,
    /// Standing keys the person closed (or that were seen and left) while still true, with the
    /// quota period they were closed in: a limit closed in one period is news again in the next.
    gone: HashMap<String, Option<String>>,
    /// The quota period each standing notice was published with: a closing is counted for that one.
    periods: HashMap<String, Option<String>>,
    /// The «Concedi» offer each key last asked for: an answer for an earlier one is dropped.
    offers: HashMap<String, (u64, u64)>,
    /// The reminders said in this window, by key, with the time each was said for: one that comes
    /// back with the same time returns as its resting pill, not as a new arrival.
    later_said: IndexMap<String, f64>,
    occurrences: HashMap<String, String>,
    /// Occurrences are the core's ledger's to grant: said once on the Mac, whatever window shows them.
    pub receipts: bool,
    asked: u64,
    /// What it asks of the core, for its host to send; and the moments waiting for a group's grant.
    pub asks: Vec<(u64, Ask)>,
    grouping: HashMap<u64, Moment>,
    offering: HashMap<u64, (String, String, bool)>,
}

impl Binder {
    pub fn new(receipts: bool) -> Binder {
        Binder { receipts, ..Binder::default() }
    }

    fn ask(&mut self, ask: Ask) -> u64 {
        self.asked += 1;
        self.asks.push((self.asked, ask));
        self.asked
    }

    pub fn apply(&mut self, answer: Answer, queue: &mut Queue, now: f64) {
        let keys: Vec<&str> = answer.standing.iter().map(Standing::key).collect();
        // What stood and is over: out of the queue.
        let over: Vec<String> = self.pushed.keys().filter(|key| !keys.contains(&key.as_str())).cloned().collect();
        for key in over {
            self.pushed.shift_remove(&key);
            self.gone.remove(&key);
            self.periods.remove(&key);
            self.offers.remove(&key);
            queue.remove(&key);
            queue.forget(&key);
        }
        self.gone.retain(|key, _| keys.contains(&key.as_str()));
        self.periods.retain(|key, _| keys.contains(&key.as_str()) || self.pushed.contains_key(key));
        self.occurrences.retain(|key, _| keys.contains(&key.as_str()));
        for s in &answer.standing {
            let receipt = if self.receipts { standing_identity(s) } else { None };
            if let Some(receipt) = &receipt && self.occurrences.get(s.key()) != Some(&receipt.occurrence) {
                queue.remove(s.key());
                self.gone.remove(s.key());
                self.pushed.shift_remove(s.key());
                self.occurrences.insert(s.key().to_string(), receipt.occurrence.clone());
            }
            self.stand(s, receipt, queue, now);
        }
        for m in answer.moments {
            let root = match &m.notice.sender {
                Some(Sender::Orchestra { root: Some(root) }) => Some(root.clone()),
                _ => None,
            };
            match root.filter(|_| self.receipts && m.notice.topic != "orchestra-finished") {
                Some(root) => {
                    let topic = m.notice.topic.as_str();
                    let held = ["orchestra-paused", "orchestra-held", "orchestra-delivery-failed"].contains(&topic);
                    let key = json!([root, topic, if held { m.occurrence.clone() } else { None }]).to_string();
                    let occurrence = json!([m.conversation_id, m.occurrence, m.notice.count]).to_string();
                    let cooldown = if held { 120000 } else if topic == "orchestra-done" { 60000 } else { 3000 };
                    let id = self.ask(Ask::Group { key, occurrence, cooldown, count: m.notice.count });
                    self.grouping.insert(id, m);
                }
                None => self.moment(m, queue, now),
            }
        }
    }

    /// The core's word on a group: granted, the moment is said with the count the core gives.
    pub fn granted(&mut self, ask: u64, granted: bool, count: Option<u32>, queue: &mut Queue, now: f64) {
        let Some(mut m) = self.grouping.remove(&ask) else { return };
        if granted {
            m.notice.count = count.or(m.notice.count);
            self.moment(m, queue, now);
        }
    }

    /// A group's ask the core never answered: its moment is not said.
    pub fn refused(&mut self, ask: u64) {
        self.grouping.remove(&ask);
        self.offering.remove(&ask);
    }

    fn stand(&mut self, s: &Standing, receipt: Option<Identity>, queue: &mut Queue, now: f64) {
        let key = s.key().to_string();
        let period = match s {
            Standing::Notice { period, .. } => period.clone(),
            _ => None,
        };
        if self.pushed.contains_key(&key) && queue.get(&key).is_none() && queue.ending(&key).is_some() {
            // The person closed it, or it was seen and left: counted for the period of the notice
            // AS IT WAS PUBLISHED, not of this snapshot, which may already be the next one. One
            // taken by its group (another occurrence of the same thing) or trimmed is pushed again.
            self.gone.insert(key.clone(), self.periods.get(&key).cloned().flatten());
            self.pushed.shift_remove(&key);
            queue.forget(&key);
        }
        if let Some(closed_in) = self.gone.get(&key) {
            // Closed in this period: not again while it stands in it.
            if *closed_in == period {
                return;
            }
            // Another period: what was closed belonged to the one before.
            self.gone.remove(&key);
        }
        let known = self.pushed.contains_key(&key);
        if known && queue.get(&key).is_none() {
            self.pushed.shift_remove(&key);
        }
        // Something else holds its id (a moment of the same account: «near the limit» before
        // «reached»): the standing one comes as a new occurrence, so it arrives as itself.
        if !known && queue.get(&key).is_some() {
            queue.remove(&key);
        }
        let sign = signature(s);
        if self.pushed.get(&key) == Some(&sign) {
            return;
        }
        self.pushed.insert(key.clone(), sign);
        self.periods.insert(key.clone(), period.clone());
        match s {
            Standing::Ask { approval, title, provider, orchestra, .. } => {
                let provider = provider.map(|p| words::provider_label(super::derive::provider_id(p)));
                let data = ask_from_approval(approval, title.as_deref().unwrap_or(cadrega_i18n::t("shell.menu.chat")), provider, *orchestra);
                let option = allow_option(approval.options.as_ref()).and_then(|o| o.get("id")).and_then(Value::as_str).map(str::to_string);
                let mut activity = ask_activity(data, option);
                activity.occurrence = receipt.as_ref().map(|r| r.occurrence.clone());
                activity.receipt = receipt;
                queue.push(activity, now);
            }
            Standing::Update { update, .. } => {
                let mut activity = update_activity(update);
                activity.occurrence = receipt.as_ref().map(|r| r.occurrence.clone());
                activity.receipt = receipt;
                queue.push(activity, now);
            }
            Standing::Later { reminder, .. } => {
                // «Ricordamelo»: its document takes it away (taken, put off, archived, the chat
                // taken up elsewhere), in every window; no button closes it by itself.
                let again = queue.get(&key).is_none() && self.later_said.get(&key) == Some(&reminder.until);
                self.later_said.shift_remove(&key);
                self.later_said.insert(key.clone(), reminder.until);
                if self.later_said.len() > LATER_SAID_KEPT {
                    self.later_said.shift_remove_index(0);
                }
                let mut activity = later_activity(reminder);
                activity.receipt = receipt;
                activity.occurrence = Some(js_number(reminder.until));
                if again {
                    activity.alert = Alert::Off;
                }
                queue.push(activity, now);
            }
            Standing::Elsewhere { chat, .. } => {
                // P1b: a paired Computer's chat waiting for the person: «Apri» brings it in front
                // here (by its qualified key, which the shell takes only from its own list);
                // nothing of it is answered from the island.
                let title = if chat.title.is_empty() { cadrega_i18n::t("shell.menu.chat").to_string() } else { chat.title.clone() };
                let data = NoticeData {
                    topic: "chat-elsewhere".into(),
                    chat: Some(chat.key.clone()),
                    title,
                    sender: Some(Sender::Connect { computer: chat.computer.clone() }),
                    body: Some(cadrega_i18n::tf("shell.notch.waitingForYourReplyOn", &[("value", &(chat.computer).to_string())])),
                    short: Some(cadrega_i18n::t("shell.notch.waitingForYou").into()),
                    ..NoticeData::default()
                };
                let open = Action::new("open", cadrega_i18n::t("common.open"), Act::OpenElsewhere(chat.key.clone())).primary().compact().key(format!("elsewhere:{}", chat.key));
                queue.push(notice_activity(data, Some(key), None, vec![open]), now);
            }
            Standing::Notice { notice, root, account, need, .. } => {
                let actions = notice_actions(notice, root.as_deref(), account.as_deref(), need.as_deref());
                queue.push(notice_activity(notice.clone(), Some(key.clone()), period, actions), now);
                if let Some(root) = root.as_ref().filter(|_| notice.topic == "orchestra-budget" || notice.topic == "orchestra-full") {
                    self.offer_more(&key, root, notice.topic == "orchestra-budget", queue);
                }
            }
        }
    }

    /// Adds «Concedi altri $15» / «Concedi altre 24» once the tree has said the amount its rows
    /// offer. The answer belongs to this offer and this occurrence of the notice: one that comes
    /// back after a newer offer, or for a notice that left and came again, is dropped.
    fn offer_more(&mut self, key: &str, root: &str, budget: bool, queue: &Queue) {
        let Some(seq) = queue.get(key).map(|a| a.seq) else { return };
        let ask = self.ask(Ask::More { root: root.to_string(), budget });
        self.offers.insert(key.to_string(), (ask, seq));
        self.offering.insert(ask, (key.to_string(), root.to_string(), budget));
    }

    /// The tree said how much «Concedi» gives (none: it could not be read, or gives nothing).
    pub fn offered(&mut self, ask: u64, amount: Option<f64>, queue: &mut Queue, now: f64) {
        let Some((key, root, budget)) = self.offering.remove(&ask) else { return };
        let Some(amount) = amount.filter(|amount| *amount != 0.) else { return };
        if self.offers.get(&key).is_none_or(|(offer, seq)| *offer != ask || queue.get(&key).map(|a| a.seq) != Some(*seq)) {
            return;
        }
        let label = if budget {
            cadrega_i18n::tf("shell.notch.add", &[("value", &(if amount.fract() == 0. { js_number(amount) } else { format!("{amount:.2}") }).to_string())])
        } else {
            cadrega_i18n::tf("shell.notch.allowMore", &[("value", &(js_number(amount)).to_string())])
        };
        let actions = vec![
            Action::new("open", cadrega_i18n::t("common.open"), Act::Open(root.clone())).compact(),
            // Stands for this amount: a press acts only while the button shows it.
            Action::new("more", label, Act::AllowMore { root, budget, amount }).primary().key(format!("{}:{}", if budget { "budget" } else { "chats" }, js_number(amount))).dismisses(),
        ];
        queue.update(&key, Patch { actions: Some(actions), ..Patch::default() }, now);
    }

    fn moment(&mut self, mut m: Moment, queue: &mut Queue, now: f64) {
        if !notification_allowed(&m.notice.topic, &queue.settings, now) {
            return;
        }
        let id = m.conversation_id.clone();
        let owner = match &m.notice.sender {
            Some(Sender::Orchestra { root: Some(root) }) => Some(root.clone()),
            _ => None,
        };
        let mut group_id = None;
        if let Some(owner) = &owner {
            let group = json!([owner, m.notice.topic]).to_string();
            if queue.get(&group).is_some_and(|old| now - old.created_at >= 3000.) {
                queue.remove(&group);
            }
            if m.notice.count.is_none() {
                m.notice.count = Some(queue.get(&group).and_then(|a| a.presentation.as_ref()).map_or(0, |p| p.count) + 1);
            }
            group_id = Some(group);
        }
        // «Apri» stands for where it goes and for the happening it tells (`Moment::occurrence`).
        let mut actions = Vec::new();
        if let Some(id) = &id {
            if ["orchestra-held", "orchestra-paused", "orchestra-delivery-failed"].contains(&m.notice.topic.as_str()) {
                let resume = m.notice.topic == "orchestra-paused";
                let mut deliver = Action::new(if resume { "resume" } else { "deliver" }, if resume { cadrega_i18n::t("shell.notch.resume") } else { cadrega_i18n::t("shell.composer.deliverNow") }, Act::Deliver { chat: id.clone(), resume, since: m.occurrence.clone() }).compact();
                deliver.key = m.occurrence.clone();
                actions.push(deliver);
            }
            actions.push(Action::new("open", cadrega_i18n::t("common.open"), Act::Open(id.clone())).primary().compact().dismisses().key(format!("open:{id}:{}", m.occurrence.as_deref().unwrap_or(""))));
        }
        let receipt = if self.receipts { moment_identity(&m) } else { None };
        let occurrence = receipt.as_ref().map(|r| r.occurrence.clone()).or(if owner.is_some() { None } else { m.occurrence.clone() });
        let mut activity = notice_activity(m.notice, group_id, occurrence, actions);
        activity.receipt = receipt;
        queue.push(activity, now);
    }
}

fn notice_actions(n: &NoticeData, root: Option<&str>, account: Option<&str>, need: Option<&str>) -> Vec<Action> {
    match n.topic.as_str() {
        // «Concedi» joins once the tree says how much (`offer_more`).
        "orchestra-budget" | "orchestra-full" => root.map(|root| Action::new("open", cadrega_i18n::t("common.open"), Act::Open(root.to_string())).compact().primary()).into_iter().collect(),
        // An account that needs the person: «Apri» opens Settings › Providers at its row, and
        // stands for that account and that need: a press armed on «accesso scaduto» does nothing
        // once the same notice says «pagamento rifiutato».
        "login-expired" | "key-invalid" | "billing-refused" => match account {
            Some(account) => vec![Action::new("open", cadrega_i18n::t("common.open"), Act::OpenProviders(Some(account.to_string()))).primary().compact().key(format!("account:{account}:{}", need.unwrap_or("")))],
            None => vec![Action::new("providers", "Provider", Act::OpenProviders(None)).primary()],
        },
        "limit-reached" | "credits-out" => vec![Action::new("providers", "Provider", Act::OpenProviders(None)).primary()],
        _ => n.chat.as_ref().filter(|chat| !chat.is_empty()).map(|chat| Action::new("open", cadrega_i18n::t("common.open"), Act::Open(chat.clone())).compact()).into_iter().collect(),
    }
}

/// What a standing item was pushed with: pushed again only when it changes.
fn signature(s: &Standing) -> String {
    let join = |parts: &[&str]| parts.join("\u{0}");
    match s {
        Standing::Ask { approval, title, .. } => join(&[&approval.id, &approval.title, &approval.detail, approval.resource.as_deref().unwrap_or(""), title.as_deref().unwrap_or("")]),
        Standing::Update { update, .. } => join(&[&update.installed, &update.latest]),
        Standing::Notice { notice, .. } => join(&[&notice.topic, &notice.title, notice.body.as_deref().unwrap_or(""), &notice.count.unwrap_or(1).to_string(), notice.badge.as_deref().unwrap_or("")]),
        Standing::Elsewhere { chat, .. } => join(&[&chat.key, &chat.title, &chat.computer]),
        Standing::Later { reminder, .. } => join(&[&js_number(reminder.until), &reminder.title, reminder.note.as_deref().unwrap_or("")]),
    }
}

pub fn standing_identity(s: &Standing) -> Option<Identity> {
    match s {
        Standing::Later { key, reminder } => Some(Identity { key: key.clone(), occurrence: js_number(reminder.until) }),
        Standing::Ask { approval, .. } => Some(Identity { key: format!("ask:{}:{}", approval.conversation_id, approval.id), occurrence: approval.id.clone() }),
        Standing::Update { update, .. } => Some(Identity { key: json!(["provider", update.provider, update.latest]).to_string(), occurrence: update.latest.clone() }),
        _ => None,
    }
}

pub fn moment_identity(m: &Moment) -> Option<Identity> {
    let occurrence = m.occurrence.as_ref().filter(|o| !o.is_empty())?;
    ["chat-failed", "chat-finished", "orchestra-finished"].contains(&m.notice.topic.as_str()).then(|| Identity { key: format!("{}:{}", m.notice.topic, m.conversation_id.as_deref().unwrap_or("undefined")), occurrence: occurrence.clone() })
}
