//! «Per dopo» (docs/sidebar.md «Per dopo»; the «Per dopo» part of sidebarView.ts): the third
//! view, its phrases, the switch's number and stops, «Ricordamelo»'s times. The document's own
//! rules (the ops, the refusals, the note) are the reducer's (ops.rs).
use crate::calendar::{add_days, day_number, local_parts, local_time, midnight_of};
use crate::collate::compare_ids;
use crate::format::age;
use crate::held::{Holding, Holds};
use crate::ops::ViewPatch;
use crate::view::{Inputs, passes};
use cadrega_core_client::{Conversation, Later, SidebarGroupBy, SidebarState, SidebarView};
use serde::Deserialize;
use std::collections::{BTreeMap, HashMap, HashSet};

const SECOND: f64 = 1000.;
const MINUTE: f64 = 60. * SECOND;

/// «Fra 1 ora» in the island: a come reminder put off by this much (ms).
pub const LATER_PUT_OFF: f64 = 60. * MINUTE;

/// A reminder that has come by `now`: its chat stands in «Ora», amber, and the island says it.
pub fn later_due(l: &Later, now: f64) -> bool {
    l.until.is_some_and(|until| until <= now)
}

/// A saved chat's entry the view keeps after it left «Per dopo» while the chat was in front
/// (`LaterHeld`), and when it left.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct LaterKept {
    #[serde(flatten)]
    pub later: Later,
    pub taken: f64,
}

/// The chats «Per dopo» keeps while the person is on them: a saved chat in front that is taken
/// up (a message, «Apri», «Togli», brought to the front after its time) keeps its row as it was,
/// without amber, while it is in front; left, it goes once the opening of chats has rested
/// `HELD_REST`, as a chat read in Completate does (`Holding`, the same rule). An archived chat is
/// held by nothing: archived, it loses its row at once, and restored it does not come back. The
/// document says nothing of it: the view keeps the entry as it last saw it. Pure: the caller says
/// the instant and arms the one wake it answers.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct LaterHeld {
    holding: Holding,
    /// The entries as the last step saw them, by chat.
    saved: HashMap<String, Later>,
    /// The held chats' entries no longer saved, and when they left.
    gone: BTreeMap<String, LaterKept>,
}

impl Holds for LaterHeld {
    fn holds(&self, id: &str) -> bool {
        self.holding.holds(id)
    }

    fn fingerprint(&self) -> Option<u64> {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        for id in self.holding.ids() {
            id.hash(&mut h);
        }
        Some(h.finish())
    }
}

impl LaterHeld {
    /// One step, at `now` (ms), with the arrangement (its saves and its archive), the chats as
    /// they are and the open chat (`selected`, "" for none). Answers `wake`. The same step twice
    /// is the same.
    pub fn step(&mut self, state: &SidebarState, conversations: &[Conversation], selected: &str, now: f64) -> Option<f64> {
        let saved: HashMap<String, Later> = state.later.iter().map(|l| (l.id.clone(), l.clone())).collect();
        // Of what is listed, only the chats the step reads (`Holding::wanted`), the archive asked
        // for those few: no set of every chat at every frame.
        let listed: HashSet<&str> = conversations
            .iter()
            .map(|c| c.id.as_str())
            .filter(|id| self.holding.wanted(selected, id) && !state.archived.iter().any(|a| a == id))
            .collect();
        let wake = self.holding.step(saved.keys().cloned().collect(), &listed, selected, now);
        let mut gone = BTreeMap::new();
        for id in self.holding.ids().filter(|id| !saved.contains_key(*id)) {
            if let Some(kept) = self.gone.get(id) {
                gone.insert(id.to_string(), kept.clone());
            } else if let Some(was) = self.saved.get(id) {
                gone.insert(id.to_string(), LaterKept { later: was.clone(), taken: now });
            }
        }
        self.gone = gone;
        self.saved = saved;
        wake
    }

    /// When the chats left go (`Holding::wake`): the one wake a caller arms.
    pub fn wake(&self) -> Option<f64> {
        self.holding.wake()
    }

    /// The held chats' entries no longer saved, in id order: the rows the third view still shows.
    pub fn kept(&self) -> Vec<LaterKept> {
        self.gone.values().cloned().collect()
    }
}

/// The third view's groups.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LaterGroupId {
    /// «Ora»: the reminder has come and nobody took it yet.
    Due,
    /// «Per dopo»: saved without a time.
    Saved,
    /// «In arrivo»: a reminder still to come.
    Coming,
}

impl LaterGroupId {
    /// As the TypeScript names it.
    pub fn id(self) -> &'static str {
        match self {
            LaterGroupId::Due => "later:due",
            LaterGroupId::Saved => "later:saved",
            LaterGroupId::Coming => "later:coming",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            LaterGroupId::Due => cadrega_i18n::t("shell.sidebar.now"),
            LaterGroupId::Saved => cadrega_i18n::t("shell.sidebar.savedForLater"),
            LaterGroupId::Coming => cadrega_i18n::t("shell.sidebar.upcoming"),
        }
    }
}

/// The third view's groups, in their order.
pub const LATER_GROUPS: [LaterGroupId; 3] = [LaterGroupId::Due, LaterGroupId::Saved, LaterGroupId::Coming];

/// The group an entry stands in at a moment (`laterGroupOf`): «Ora» once its reminder has come,
/// «In arrivo» before, «Per dopo» without one.
pub fn later_group_of(l: &Later, at: f64) -> LaterGroupId {
    match l.until {
        None => LaterGroupId::Saved,
        Some(until) if until <= at => LaterGroupId::Due,
        Some(_) => LaterGroupId::Coming,
    }
}

/// A row of the third view.
#[derive(Debug, Clone, PartialEq)]
pub struct LaterRow<'a> {
    pub chat: &'a Conversation,
    pub later: &'a Later,
    /// When it left «Per dopo» while in front (`LaterHeld`); None while it is saved.
    pub taken: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct LaterGroup<'a> {
    pub id: LaterGroupId,
    pub rows: Vec<LaterRow<'a>>,
}

/// A chat «Per dopo» would never list, whatever the arrangement: a Bot, a group, a chat an agent
/// started that is no row.
fn never_listed(c: &Conversation) -> bool {
    c.bot.is_some() || c.group.is_some() || c.is_hidden_started()
}

/// Why a chat cannot be saved «Per dopo», if it cannot (`laterRefusalOf`): `later_unsaveable` for
/// one it would never list (refused by the core, which knows the chat), `later_archived` for an
/// archived one (refused by the reducer too). A project's hiding is no reason: a save is an
/// intention about the chat.
pub fn later_refusal_of(c: &Conversation, state: &SidebarState) -> Option<&'static str> {
    if never_listed(c) {
        Some("later_unsaveable")
    } else if state.archived.contains(&c.id) {
        Some("later_archived")
    } else {
        None
    }
}

/// «Can this chat be saved for later?» (`canSaveLater`): the one rule of the menus that offer «Per
/// dopo» and «Ricordamelo», and of what «Per dopo» lists, counts and says.
pub fn can_save_later(c: &Conversation, state: &SidebarState) -> bool {
    later_refusal_of(c, state).is_none()
}

/// The chats «Per dopo» lists (`saveableChats`): every chat that can be saved (`can_save_later`,
/// its archive read once for the whole list), whatever its project's hiding.
fn saveable<'a>(conversations: &'a [Conversation], state: &SidebarState) -> Vec<&'a Conversation> {
    let archived: HashSet<&str> = state.archived.iter().map(String::as_str).collect();
    conversations.iter().filter(|c| !never_listed(c) && !archived.contains(c.id.as_str())).collect()
}

/// The third view (`laterGroups`): the saved chats «Per dopo» lists (`saveable`) that pass the
/// sidebar's filter, and the ones the view keeps (`LaterHeld::kept`), each where it stood (a kept
/// one where it stood when it was taken). «Ora» the most recently come first; «Per dopo» the most recently saved first;
/// «In arrivo» the soonest first; ties by id. Sort and «Mostra» do not apply: only groups with
/// rows, the list whole. `inputs.held`: Completate's, for the filter.
pub fn later_groups<'a, H: Holds + ?Sized>(inputs: &Inputs<'a, H>, kept: &'a [LaterKept]) -> Vec<LaterGroup<'a>> {
    let shown: HashMap<&str, &'a Conversation> =
        saveable(inputs.conversations, inputs.state).into_iter().filter(|c| passes(c, inputs)).map(|c| (c.id.as_str(), c)).collect();
    let saved: HashSet<&str> = inputs.state.later.iter().map(|l| l.id.as_str()).collect();
    let mut groups: Vec<LaterGroup<'a>> = LATER_GROUPS.iter().map(|&id| LaterGroup { id, rows: Vec::new() }).collect();
    let mut put = |row: LaterRow<'a>, at: f64| {
        let id = later_group_of(row.later, at);
        groups.iter_mut().find(|g| g.id == id).expect("every group is there").rows.push(row);
    };
    for later in &inputs.state.later {
        if let Some(&chat) = shown.get(later.id.as_str()) {
            put(LaterRow { chat, later, taken: None }, inputs.now);
        }
    }
    for k in kept.iter().filter(|k| !saved.contains(k.later.id.as_str())) {
        if let Some(&chat) = shown.get(k.later.id.as_str()) {
            put(LaterRow { chat, later: &k.later, taken: Some(k.taken) }, k.taken);
        }
    }
    let until = |r: &LaterRow| r.later.until.unwrap_or_default();
    for group in &mut groups {
        group.rows.sort_by(|a, b| {
            let order = match group.id {
                LaterGroupId::Due => until(b).total_cmp(&until(a)),
                LaterGroupId::Saved => b.later.at.total_cmp(&a.later.at),
                LaterGroupId::Coming => until(a).total_cmp(&until(b)),
            };
            order.then_with(|| compare_ids(&a.chat.id, &b.chat.id))
        });
    }
    groups.retain(|g| !g.rows.is_empty());
    groups
}

/// The switch's button: how many chats are saved, how many reminders have come, and when the next
/// comes (`LaterCount`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LaterCount {
    pub saved: usize,
    pub due: usize,
    /// The moment (ms) the next reminder comes, when `due` grows: the only one the switch must
    /// wake at.
    pub next: Option<f64>,
}

/// The saved chats the sidebar lists, the filter aside, with their entries (`listedLater`): what
/// the switch and the island count.
fn listed_later<'a>(conversations: &'a [Conversation], state: &'a SidebarState) -> Vec<(&'a Conversation, &'a Later)> {
    // The saved chats are a few among many: only theirs are looked up (`saveable`'s rule, chat
    // by chat), not every chat gathered by its id.
    let saved: HashSet<&str> = state.later.iter().map(|l| l.id.as_str()).collect();
    let mut listed: HashMap<&str, &Conversation> = HashMap::new();
    for c in conversations.iter().filter(|c| saved.contains(c.id.as_str()) && can_save_later(c, state)) {
        listed.insert(c.id.as_str(), c);
    }
    state.later.iter().filter_map(|l| listed.get(l.id.as_str()).map(|&c| (c, l))).collect()
}

/// The first reminder still to come after `now`, among these (`nextComing`).
fn next_coming(rows: &[(&Conversation, &Later)], now: f64) -> Option<f64> {
    rows.iter().filter_map(|(_, l)| l.until).filter(|&until| until > now).reduce(f64::min)
}

/// The switch's number and amber dot (`laterCount`): the saved chats the sidebar lists, the
/// filter aside.
pub fn later_count(conversations: &[Conversation], state: &SidebarState, now: f64) -> LaterCount {
    // Nothing saved, nothing to count: the switch asks at every frame, over every chat.
    if state.later.is_empty() {
        return LaterCount { saved: 0, due: 0, next: None };
    }
    let rows = listed_later(conversations, state);
    LaterCount { saved: rows.len(), due: rows.iter().filter(|(_, l)| later_due(l, now)).count(), next: next_coming(&rows, now) }
}

/// The reminders come, for the island (`LaterCome`).
#[derive(Debug, Clone, PartialEq)]
pub struct LaterCome<'a> {
    /// The saved chats whose reminder has come, the most recently come first.
    pub rows: Vec<(&'a Conversation, &'a Later)>,
    /// The moment (ms) the next reminder comes: the only one the island must wake at.
    pub next: Option<f64>,
}

/// What the island says (`laterCome`): the saved chats the sidebar lists whose reminder has come
/// by `now`, the filter aside, the most recently come first (ties by id), and the next reminder to
/// come. One reading with the switch's (`later_count`).
pub fn later_come<'a>(conversations: &'a [Conversation], state: &'a SidebarState, now: f64) -> LaterCome<'a> {
    let listed = listed_later(conversations, state);
    let mut rows: Vec<(&Conversation, &Later)> = listed.iter().copied().filter(|(_, l)| later_due(l, now)).collect();
    rows.sort_by(|a, b| b.1.until.unwrap_or_default().total_cmp(&a.1.until.unwrap_or_default()).then_with(|| compare_ids(&a.0.id, &b.0.id)));
    LaterCome { rows, next: next_coming(&listed, now) }
}

/// A time of day as the sidebar writes it: «9:00», «18:30».
fn clock(hours: u32, minutes: u32) -> String {
    format!("{hours}:{minutes:02}")
}

fn later_weekday(index: usize) -> &'static str {
    match index {
        0 => cadrega_i18n::t("shell.dates.sun"),
        1 => cadrega_i18n::t("shell.dates.mon"),
        2 => cadrega_i18n::t("shell.dates.tue"),
        3 => cadrega_i18n::t("shell.dates.wed"),
        4 => cadrega_i18n::t("shell.dates.thu"),
        5 => cadrega_i18n::t("shell.dates.fri"),
        6 => cadrega_i18n::t("shell.dates.sat"),
        _ => "",
    }
}

fn later_month(index: usize) -> &'static str {
    match index {
        0 => cadrega_i18n::t("shell.dates.jan"),
        1 => cadrega_i18n::t("shell.dates.feb"),
        2 => cadrega_i18n::t("shell.dates.mar"),
        3 => cadrega_i18n::t("shell.dates.apr"),
        4 => cadrega_i18n::t("shell.dates.may"),
        5 => cadrega_i18n::t("shell.dates.jun"),
        6 => cadrega_i18n::t("shell.dates.jul"),
        7 => cadrega_i18n::t("shell.dates.aug"),
        8 => cadrega_i18n::t("shell.dates.sep"),
        9 => cadrega_i18n::t("shell.dates.oct"),
        10 => cadrega_i18n::t("shell.dates.nov"),
        11 => cadrega_i18n::t("shell.dates.dec"),
        _ => "",
    }
}


/// A row's time in the third view (`LaterTime`).
#[derive(Debug, Clone, PartialEq)]
pub struct LaterTime {
    pub text: String,
    /// A reminder come and not taken: drawn in amber.
    pub amber: bool,
    /// The moment (ms) the words or the row's group change: the only one the view must wake at
    /// for this row; None for a row taken, which no longer changes.
    pub next: Option<f64>,
}

/// Whole seconds from `at` to `now`, never below zero.
fn seconds_since(at: f64, now: f64) -> u64 {
    ((now - at) / SECOND).floor().max(0.) as u64
}

/// A row's time in the third view, English like Activity's (`laterTime`): saved without a time,
/// how long ago it was saved («saved just now», «saved 5d»); a reminder to come, when («today
/// 18:00», «tomorrow 9:00», «Mon 9:00», «12 Dec 9:00», «3 Jan 2028 9:00» a year or more ahead),
/// its words changing at the local midnight they become others and when it comes; a reminder
/// come, in amber, since when («now», then «12m ago»). A row taken while in front (`taken`) says
/// what it said then, without amber, and changes no more.
pub fn later_time(l: &Later, now: f64, taken: Option<f64>) -> LaterTime {
    if let Some(taken) = taken {
        return LaterTime { amber: false, next: None, ..later_time(l, taken, None) };
    }
    let since = |from: f64, word: &str, amber: bool| {
        let s = seconds_since(from, now);
        if s < 60 {
            let text = if word.is_empty() { cadrega_i18n::t("shell.dates.now").to_string() } else { cadrega_i18n::tf("shell.dates.savedJustNow", &[("word", word)]) };
            return LaterTime { text, amber, next: Some(from + MINUTE) };
        }
        let (age, next) = age(s);
        let text = if word.is_empty() { cadrega_i18n::tf("shell.dates.savedAgo", &[("age", &age)]) } else { format!("{word} {age}") };
        LaterTime { text, amber, next: Some(from + next as f64 * SECOND) }
    };
    let Some(until) = l.until else { return since(l.at, cadrega_i18n::t("shell.dates.saved"), false) };
    if until <= now {
        return since(until, "", true);
    }
    let (from, to) = (local_parts(now), local_parts(until));
    let days = day_number(to.year, to.month, to.day) - day_number(from.year, from.month, from.day);
    let time = clock(to.hours, to.minutes);
    let year_ahead = day_number(to.year, to.month, to.day) >= day_number(from.year + 1, from.month, from.day);
    // A clock set back across midnight can put a moment still to come on an earlier date: today's.
    let text = match days {
        ..=0 => cadrega_i18n::tf("shell.dates.today", &[("time", &time)]),
        1 => cadrega_i18n::tf("shell.dates.tomorrow", &[("time", &time)]),
        2..=6 => format!("{} {time}", later_weekday(to.weekday as usize)),
        _ if year_ahead => format!("{} {} {} {time}", to.day, later_month(to.month as usize - 1), to.year),
        _ => format!("{} {} {time}", to.day, later_month(to.month as usize - 1)),
    };
    // The midnight the words become others: «today» on its day, «tomorrow» the day before, the
    // weekday six days before; the year leaves the day after the same date a year before (the 1st
    // of March for a 29th of February).
    let day = (to.year, to.month, to.day);
    let next = match days {
        ..=0 => until,
        1 => midnight_of(day),
        2..=6 => midnight_of(add_days(to.year, to.month, to.day, -1)),
        _ => {
            let weekday = midnight_of(add_days(to.year, to.month, to.day, -6));
            if year_ahead {
                let back = add_days(to.year - 1, to.month, to.day, 0);
                let flip = if (back.1, back.2) == (to.month, to.day) { add_days(back.0, back.1, back.2, 1) } else { back };
                weekday.min(midnight_of(flip))
            } else {
                weekday
            }
        }
    };
    LaterTime { text, amber: false, next: Some(next) }
}

/// The day of a preset that names one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PresetDay {
    Today,
    Tomorrow,
    /// 0 Sunday … 6 Saturday: its next one after today.
    Weekday(u32),
}

/// One of «Ricordamelo ›»'s presets, T3 Code's: a span from now, or a day and a time.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LaterPresetSetting {
    After { minutes: u32 },
    At { day: PresetDay, hours: u32, minutes: u32 },
}

/// The menu's presets, in their order (`LATER_PRESETS`).
pub const LATER_PRESETS: [LaterPresetSetting; 5] = [
    LaterPresetSetting::After { minutes: 60 },
    LaterPresetSetting::After { minutes: 180 },
    LaterPresetSetting::At { day: PresetDay::Today, hours: 18, minutes: 0 },
    LaterPresetSetting::At { day: PresetDay::Tomorrow, hours: 9, minutes: 0 },
    LaterPresetSetting::At { day: PresetDay::Weekday(1), hours: 9, minutes: 0 },
];

const DAY_IDS: [&str; 7] = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/// One of «Ricordamelo ›»'s rows (`LaterPreset`).
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct LaterPreset {
    /// The preset's own («after:60», «at:today:18:00», «at:monday:09:00»): what `later_pick` is
    /// given back.
    pub id: String,
    /// Its words: «Fra 1 ora», «Stasera», «Domani», «Lunedì».
    pub label: String,
    /// When, at the row's end: «19:42», «lun 0:42» on another day, «18:00».
    pub when: String,
    pub until: f64,
}

impl LaterPresetSetting {
    pub fn id(self) -> String {
        match self {
            LaterPresetSetting::After { minutes } => format!("after:{minutes}"),
            LaterPresetSetting::At { day, hours, minutes } => {
                let day = match day {
                    PresetDay::Today => "today",
                    PresetDay::Tomorrow => "tomorrow",
                    PresetDay::Weekday(w) => DAY_IDS[w as usize % 7],
                };
                format!("at:{day}:{hours:02}:{minutes:02}")
            }
        }
    }

    /// The preset at `now`, or None when its time has passed (T3 Code's `resolveSnoozePreset`).
    fn resolve(self, now: f64) -> Option<LaterPreset> {
        let today = local_parts(now);
        match self {
            LaterPresetSetting::After { minutes } => {
                let until = now + f64::from(minutes) * MINUTE;
                let at = local_parts(until);
                let when = clock(at.hours, at.minutes);
                let same_day = day_number(at.year, at.month, at.day) == day_number(today.year, today.month, today.day);
                let label = if minutes % 60 == 0 {
                    cadrega_i18n::t_plural("shell.dates.inHour", i64::from(minutes / 60), &[])
                } else {
                    cadrega_i18n::t_plural("shell.dates.inMinute", i64::from(minutes), &[])
                };
                Some(LaterPreset { id: self.id(), label, when: if same_day { when } else { format!("{} {when}", crate::weekday_short(at.weekday as usize)) }, until })
            }
            LaterPresetSetting::At { day, hours, minutes } => {
                // The days ahead by the calendar: a weekday is its next one after today, a week on
                // when it is today.
                let ahead = match day {
                    PresetDay::Today => 0,
                    PresetDay::Tomorrow => 1,
                    PresetDay::Weekday(w) => match (w + 7 - today.weekday) % 7 {
                        0 => 7,
                        n => n,
                    },
                };
                let (y, m, d) = add_days(today.year, today.month, today.day, ahead as i32);
                // A time already past is not offered (a «today» one comes back tomorrow); nor one
                // the clock skips.
                let until = local_time(y, m, d, hours, minutes).filter(|&until| until > now)?;
                // The words follow the real gap: a Monday on a Sunday reads «Domani».
                let weekday = local_parts(until).weekday as usize;
                let label = match ahead {
                    0 if hours < 12 => cadrega_i18n::t("shell.sidebar.thisMorning").to_string(),
                    0 if hours < 17 => cadrega_i18n::t("shell.sidebar.thisAfternoon").to_string(),
                    0 => cadrega_i18n::t("shell.sidebar.thisEvening").to_string(),
                    1 => cadrega_i18n::t("shell.sidebar.tomorrow").to_string(),
                    7 if weekday == 0 => cadrega_i18n::tf("shell.dates.nextSunday", &[("day", crate::weekday_title(weekday))]),
                    7 => cadrega_i18n::tf("shell.dates.nextDay", &[("day", crate::weekday_title(weekday))]),
                    _ => crate::weekday_title(weekday).to_string(),
                };
                Some(LaterPreset { id: self.id(), label, when: clock(hours, minutes), until })
            }
        }
    }
}

/// «Ricordamelo ›»'s rows at `now` (`laterPresets`; T3 Code's `resolveSnoozePresets`): soonest
/// first, a time already past left out, one row per wake minute (the first preset in the list
/// keeps it). Days by the local calendar, never by 24 hours.
pub fn later_presets(now: f64) -> Vec<LaterPreset> {
    let minute = |p: &LaterPreset| (p.until / MINUTE).floor() as i64;
    let mut rows: Vec<LaterPreset> = LATER_PRESETS.iter().filter_map(|p| p.resolve(now)).collect();
    rows.sort_by_key(minute);
    rows.dedup_by(|b, a| minute(a) == minute(b));
    rows
}

/// The reminder a row picked stands for (`laterPick`; T3 Code's `pickSnoozePreset`): only a row
/// the menu showed; a span counts from the moment it is picked; a day and a time stay as the menu
/// showed them, while still to come. None: no such row, or its time has passed.
pub fn later_pick(shown: &[LaterPreset], id: &str, now: f64) -> Option<f64> {
    let row = shown.iter().find(|p| p.id == id)?;
    if let Some(span) = LATER_PRESETS.iter().find(|p| matches!(p, LaterPresetSetting::After { .. }) && p.id() == id) {
        return span.resolve(now).map(|p| p.until);
    }
    Some(row.until).filter(|&until| until > now)
}

/// Which of «Scegli…»'s fields is wrong.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CustomField {
    Day,
    Time,
}

/// «Scegli…»'s answer (`LaterCustom`): the reminder's moment, or which field is wrong and why, in
/// the person's words.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum LaterCustom {
    Until(f64),
    Wrong { field: CustomField, error: &'static str },
}

/// What JavaScript's `trim` takes away: its white space and line ends (not U+0085), and the BOM.
fn trimmed(text: &str) -> &str {
    text.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
}

/// Digits only, `min` to `max` of them, as a number.
fn digits(part: &str, min: usize, max: usize) -> Option<u32> {
    (part.len() >= min && part.len() <= max && part.bytes().all(|b| b.is_ascii_digit())).then(|| part.parse().ok()).flatten()
}

/// «gg/mm», «gg/mm/aa», «gg/mm/aaaa» (or with dots), or «aaaa-mm-gg»: (day, month, the year
/// written), as `DAY_ITALIAN` and `DAY_ISO` read them.
fn written_day(day: &str) -> Option<(u32, u32, Option<i32>)> {
    let iso: Vec<&str> = day.split('-').collect();
    if let [y, m, d] = iso[..]
        && y.len() == 4
        && let (Some(y), Some(m), Some(d)) = (digits(y, 4, 4), digits(m, 2, 2), digits(d, 2, 2))
    {
        return Some((d, m, Some(y as i32)));
    }
    let parts: Vec<&str> = day.split(['/', '.']).collect();
    match parts[..] {
        [d, m] => Some((digits(d, 1, 2)?, digits(m, 1, 2)?, None)),
        [d, m, y] if y.len() == 2 || y.len() == 4 => {
            let year = digits(y, y.len(), y.len())? as i32;
            Some((digits(d, 1, 2)?, digits(m, 1, 2)?, Some(if y.len() == 2 { year + 2000 } else { year })))
        }
        _ => None,
    }
}

/// «hh:mm» or «h.mm», as `TIME` reads it: (hours, minutes), not yet checked against a clock.
fn written_time(time: &str) -> Option<(u32, u32)> {
    match time.split([':', '.']).collect::<Vec<_>>()[..] {
        [h, m] => Some((digits(h, 1, 2)?, digits(m, 2, 2)?)),
        _ => None,
    }
}

/// «Scegli…»: a day and a time the person wrote, at `now` (`laterCustom`; T3 Code's
/// `resolveCustomSnooze`). The day as «gg/mm», «gg/mm/aa», «gg/mm/aaaa» (or with dots) or a date
/// field's «aaaa-mm-gg»; without a year, this year's, or next year's when that day has gone by. The
/// time as «hh:mm» or «h.mm». Refused: a day the month lacks, an hour the clock skips that day, a
/// moment already past.
pub fn later_custom(day: &str, time: &str, now: f64) -> LaterCustom {
    let wrong = |field, error| LaterCustom::Wrong { field, error };
    let Some((d, m, written)) = written_day(trimmed(day)) else { return wrong(CustomField::Day, cadrega_i18n::t("shell.sidebar.enterTheDateAsDd")) };
    let today = local_parts(now);
    let year = written.unwrap_or(if m < today.month || (m == today.month && d < today.day) { today.year + 1 } else { today.year });
    if local_time(year, m, d, 12, 0).is_none() && local_time(year, m, d, 0, 0).is_none() {
        return wrong(CustomField::Day, cadrega_i18n::t("shell.sidebar.thatDateDoesntExist"));
    }
    if day_number(year, m, d) < day_number(today.year, today.month, today.day) {
        return wrong(CustomField::Day, cadrega_i18n::t("shell.sidebar.thatDateHasPassed"));
    }
    let Some((hours, minutes)) = written_time(trimmed(time)).filter(|&(h, m)| h <= 23 && m <= 59) else {
        return wrong(CustomField::Time, cadrega_i18n::t("shell.sidebar.enterTheTimeAsHh"));
    };
    match local_time(year, m, d, hours, minutes) {
        None => wrong(CustomField::Time, cadrega_i18n::t("shell.sidebar.thatTimeDoesntExistOn")),
        Some(until) if until <= now => wrong(CustomField::Time, cadrega_i18n::t("shell.sidebar.thatTimeHasPassed")),
        Some(until) => LaterCustom::Until(until),
    }
}

/// The views the quick switch and the two-finger swipe stop at, left to right.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SidebarStop {
    Projects,
    Activity,
    Later,
}

impl SidebarStop {
    /// As the TypeScript names it.
    pub fn id(self) -> &'static str {
        match self {
            SidebarStop::Projects => "projects",
            SidebarStop::Activity => "activity",
            SidebarStop::Later => "later",
        }
    }
}

/// The stops, left to right (`SIDEBAR_STOPS`).
pub const SIDEBAR_STOPS: [SidebarStop; 3] = [SidebarStop::Projects, SidebarStop::Activity, SidebarStop::Later];

/// Which stop the view shows (`sidebarStop`); None for the menu's other groupings (Data,
/// Provider, Nessuno).
pub fn sidebar_stop(view: &SidebarView) -> Option<SidebarStop> {
    if view.later {
        return Some(SidebarStop::Later);
    }
    match view.group_by {
        SidebarGroupBy::Project => Some(SidebarStop::Projects),
        SidebarGroupBy::Status => Some(SidebarStop::Activity),
        _ => None,
    }
}

/// One step of the switch or of a swipe (`sidebarStep`): `direction` 1 toward «Per dopo» (the
/// fingers to the right), -1 toward Projects; one stop a step, no wrap at the ends (None: nothing
/// to change). From one of the menu's other groupings, as before the third view: Activity to the
/// right, Projects to the left.
pub fn sidebar_step(view: &SidebarView, direction: i8) -> Option<SidebarStop> {
    let Some(at) = sidebar_stop(view) else {
        return Some(if direction > 0 { SidebarStop::Activity } else { SidebarStop::Projects });
    };
    let here = SIDEBAR_STOPS.iter().position(|s| *s == at)? as isize;
    usize::try_from(here + isize::from(direction.signum())).ok().and_then(|i| SIDEBAR_STOPS.get(i).copied())
}

/// The `view.set` that shows a stop (`stopView`): a grouping turns «Per dopo» off, the flag keeps
/// the grouping under it.
pub fn stop_view(stop: SidebarStop) -> ViewPatch {
    match stop {
        SidebarStop::Later => ViewPatch { later: Some(true), ..ViewPatch::default() },
        SidebarStop::Projects => ViewPatch { group_by: Some(SidebarGroupBy::Project), ..ViewPatch::default() },
        SidebarStop::Activity => ViewPatch { group_by: Some(SidebarGroupBy::Status), ..ViewPatch::default() },
    }
}
