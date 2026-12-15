//! What the timeline's rows open, fold and show: apps/renderer/src/workLogRules.ts, the rules
//! WorkLog.tsx and Transcript.tsx draw with.
//!
//! **Disclosures** are kept by key (`<row id>`, `group:<first record>`, `item:<id>`), per chat,
//! for the 50 chats seen last. A group names each of its records as an alias, so when a page
//! prepended gives it another first record (another key) the choice comes along. The web keeps
//! the choice twice, in the map and in each component's state; the components keep them equal
//! while drawn (keys are unique to one row, group or record), so here the map alone holds it:
//! `resolve` is the component's first draw and its effect in one.
//!
//! **Automatic opening**: a run's work is open while it runs and folds once done (unless the
//! person chose), a voice call's work folds once the voice speaks again, a group seen at work
//! stays open in Ragionamento, Dettagliata opens every card, a live thought shows its last lines.
use crate::js;
use crate::work_log::{
    EntryKind, Execution, Phrase, TranscriptRow, VoiceState, WorkEntry, WorkRow, activity_headline, activity_phrase, execution_of_item, group_phrase,
    work_section_eligible,
};
use cadrega_core_client::{BridgeMode, BridgeReceipt, Item, ItemKind, ItemStatus, TranscriptView, Turn, TurnPhase, TurnStatus};
use indexmap::IndexMap;
use serde::Serialize;
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

/// What the person opened or closed in one chat.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Disclosures {
    pub state: IndexMap<String, bool>,
}

impl Disclosures {
    /// A disclosure's choice when it is drawn: its own, or one carried by an alias.
    pub fn initial(&self, key: &str, aliases: &[String]) -> Option<bool> {
        self.state.get(key).copied().or_else(|| aliases.iter().find_map(|id| self.state.get(id).copied()))
    }

    /// A choice made is written under the key and every alias, so it survives the key changing.
    pub fn carry(&mut self, key: &str, aliases: &[String], value: Option<bool>) {
        if let Some(value) = value {
            self.state.insert(key.to_owned(), value);
            for id in aliases {
                self.state.insert(id.clone(), value);
            }
        }
    }

    /// The person opens or closes it: the other way from how it is drawn.
    pub fn toggle(&mut self, key: &str, aliases: &[String], open: bool) -> bool {
        self.carry(key, aliases, Some(!open));
        !open
    }

    /// Drawn: the choice (carried to the key and its aliases), or how it opens by itself.
    pub fn resolve(&mut self, key: &str, aliases: &[String], fallback: bool) -> bool {
        let value = self.initial(key, aliases);
        self.carry(key, aliases, value);
        value.unwrap_or(fallback)
    }

    /// Forgets what the rows can no longer show, once the window has moved.
    pub fn prune(&mut self, rows: &[TranscriptRow]) {
        let keys = disclosure_keys(rows);
        self.state.retain(|key, _| keys.contains(key));
    }
}

/// Every key the rows can disclose.
pub fn disclosure_keys(rows: &[TranscriptRow]) -> HashSet<String> {
    let mut keys = HashSet::new();
    for row in rows {
        keys.insert(row.id().to_owned());
        if let TranscriptRow::Messages(band) = row {
            keys.extend(band.ids.iter().map(|id| format!("card:{id}")));
        }
        if let TranscriptRow::Work(work) = row {
            for e in work.entries.iter().chain(&work.tail) {
                keys.insert(format!("group:{}", e.id));
                for id in &e.ids {
                    keys.insert(format!("item:{id}"));
                    keys.insert(format!("group:{id}"));
                }
            }
        }
    }
    keys
}

/// What the person opened outlives the timeline: back on a chat, the same boxes are open.
pub const DISCLOSED_CHATS: usize = 50;

#[derive(Debug, Clone, Default)]
pub struct ChatDisclosures {
    /// Most recent last; the chats left longest ago forget first.
    pub chats: IndexMap<String, Disclosures>,
    none: Disclosures,
}

impl ChatDisclosures {
    /// A chat's disclosures, now the most recent; a new chat ("" or none) keeps nothing.
    pub fn chat(&mut self, id: Option<&str>) -> &mut Disclosures {
        let Some(id) = id.filter(|id| !id.is_empty()) else {
            self.none = Disclosures::default();
            return &mut self.none;
        };
        let state = self.chats.shift_remove(id).unwrap_or_default();
        self.chats.insert(id.to_owned(), state);
        let over = self.chats.len().saturating_sub(DISCLOSED_CHATS);
        self.chats.drain(..over);
        self.chats.get_mut(id).unwrap()
    }
}

/// Where a work row stands among the rows: what it draws at its end depends on it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RowPlace {
    /// The run's last segment: its actions and diff card follow it.
    pub last_segment: bool,
    /// The last turn in the transcript: its action row stays visible.
    pub latest: bool,
    /// The run is read in part: counts refer to what is loaded.
    pub partial: bool,
    /// The run's true end is loaded here (§7 r): its last segment, and the window holds its tail.
    /// Only there a live run shows «Thinking» and the live footer.
    pub edge: bool,
}

pub fn row_places(rows: &[TranscriptRow], cut: &HashMap<String, CutSide>, live: bool, conversation_run_id: Option<&str>) -> Vec<Option<RowPlace>> {
    let mut places = vec![None; rows.len()];
    let mut later: HashSet<&str> = HashSet::new();
    for (index, row) in rows.iter().enumerate().rev() {
        let TranscriptRow::Work(row) = row else { continue };
        let last_segment = !later.contains(row.run_id.as_str());
        let held_apart = !live && Some(row.run_id.as_str()) == conversation_run_id;
        places[index] = Some(RowPlace {
            last_segment,
            latest: later.is_empty(),
            partial: cut.contains_key(&row.run_id) || held_apart,
            edge: last_segment && cut.get(&row.run_id) != Some(&CutSide::Tail) && !held_apart,
        });
        later.insert(&row.run_id);
    }
    places
}

/// Which end of a run a window is missing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CutSide {
    Head,
    Tail,
}

fn running(turn: Option<&Turn>) -> bool {
    turn.is_some_and(|t| t.status == TurnStatus::Running)
}

fn waiting(turn: Option<&Turn>) -> bool {
    running(turn) && turn.is_some_and(|t| t.phase == Some(TurnPhase::WaitingForAgents))
}

/// The disclosure of a run's work, unless the person chose: open while it runs, folded once done.
pub fn work_fallback(row: &WorkRow, turn: Option<&Turn>) -> bool {
    if row.voice.is_some() {
        return false;
    }
    turn.is_none_or(|t| t.status != TurnStatus::Completed) && !waiting(turn)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct WorkLogShape {
    pub live: bool,
    pub waiting: bool,
    /// The header with its clock is drawn.
    pub eligible: bool,
    pub open: bool,
    pub foldable: bool,
    /// "Thinking", alone, before anything has come.
    pub thinking: bool,
    /// Ragionamento and Dettagliata: the turn as it happened, nothing folded.
    pub flow: bool,
    /// The folded body is drawn: open, and with something in it.
    pub body: bool,
}

/// A run's work row as WorkLog draws it, `expanded` being its disclosure's state and `now` the
/// time it last read (at its first draw, then when `eligible_again_in` says), as the run's last
/// loaded row (`work_log_shape_at` for any other).
pub fn work_log_shape(row: &WorkRow, turn: Option<&Turn>, view: TranscriptView, expanded: bool, now: f64) -> WorkLogShape {
    work_log_shape_at(row, turn, view, expanded, now, true)
}

/// `workLogShape(row, turn, view, expanded, now, last)`: `expanded` is the state of the row's
/// disclosure (`WorkRow::disclosure_key`, its header's for a row with `fold`), `last` whether
/// it is the run's last loaded row (`RowPlace.last_segment`).
pub fn work_log_shape_at(row: &WorkRow, turn: Option<&Turn>, view: TranscriptView, expanded: bool, now: f64, last: bool) -> WorkLogShape {
    let live = running(turn);
    let waiting = waiting(turn);
    let voice_active = row.voice.as_ref().is_some_and(|v| v.state == VoiceState::Active);
    let has_work = !row.entries.is_empty();
    let voice = row.voice.is_some();
    // Codex's work during a call always has its header: open while it runs, folded once the
    // voice speaks again.
    // voice speaks again. A segment folded with its header has none of its own, and is open
    // exactly when the header's body is.
    let headed = !voice && work_section_eligible(turn, row.has_run_work, now);
    let eligible = if voice { has_work || voice_active } else { !row.continuation && headed };
    let open = if voice {
        voice_active || expanded
    } else if row.fold.is_some() {
        !headed || (live && !waiting) || expanded
    } else {
        !eligible || (live && !waiting) || expanded
    };
    let foldable = if voice { !voice_active && has_work } else { row.fold.is_none() && (!live || waiting) && has_work };
    // One «Thinking», at the run's loaded tail while it really works with nothing there to
    // show. Never while it waits for its chats: the wait line says so.
    let thinking = !voice && !has_work && live && !waiting && row.tail.is_empty() && last;
    WorkLogShape {
        live,
        waiting,
        eligible,
        open,
        foldable,
        thinking,
        flow: view != TranscriptView::Compact && !voice,
        body: open && (has_work || if voice { live } else { thinking }),
    }
}

/// A short live turn's header appears at six seconds: how long to wait before reading the
/// time again, or None when nothing will change by waiting.
pub fn eligible_again_in(turn: Option<&Turn>, now: f64) -> Option<f64> {
    let turn = turn.filter(|t| t.status == TurnStatus::Running)?;
    if now - turn.started_at >= 6000.0 {
        return None;
    }
    Some((turn.started_at + 6000.0 - now).max(0.0))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EntryShape {
    /// Agents started or finished together, on one line.
    Agents,
    Item,
    Group,
    /// Dettagliata has no groups: every record on its own.
    Items,
}

pub fn entry_shape(entry: &WorkEntry, view: TranscriptView) -> EntryShape {
    if entry.kind.is_some() {
        EntryShape::Agents
    } else if entry.ids.len() == 1 {
        EntryShape::Item
    } else if view == TranscriptView::Detailed {
        EntryShape::Items
    } else {
        EntryShape::Group
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Disclosure {
    pub key: String,
    pub aliases: Vec<String>,
    pub fallback: bool,
}

/// A group's disclosure. In Ragionamento a group seen at work stays open, as in Claude's app;
/// groups read later start closed.
pub fn group_disclosure(entry: &WorkEntry, view: TranscriptView, groups_open: bool, seen_live: bool) -> Disclosure {
    Disclosure {
        key: format!("group:{}", entry.id),
        aliases: entry.ids.iter().map(|id| format!("group:{id}")).collect(),
        fallback: groups_open || (view == TranscriptView::Reasoning && seen_live),
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct GroupShape<'a> {
    /// The record at work: the line shimmers and shows its icon (else the last one's).
    pub active: Option<&'a Item>,
    pub icon: Option<&'a Item>,
    /// Seen at work while drawn: sticky until the group is no longer drawn.
    pub seen_live: bool,
    pub phrase: Phrase,
    /// The record whose own row is live inside the open group.
    pub live_id: Option<String>,
}

pub fn group_shape<'a>(items: &[&'a Item], live: bool, seen_live: bool) -> GroupShape<'a> {
    let active = if live { items.iter().rev().copied().find(|i| i.status == ItemStatus::Running) } else { None };
    GroupShape {
        active,
        icon: active.or(items.last().copied()),
        seen_live: seen_live || active.is_some(),
        phrase: group_phrase(items, active.is_some()),
        live_id: if live { active.map(|a| a.id.clone()) } else { None },
    }
}

/// "3.4s", "47s", "1m 27s": under ten seconds a thought keeps one decimal.
pub fn format_thought(ms: f64) -> String {
    if ms < 60_000.0 {
        let s = ms / 1000.0;
        let shown = if s < 10.0 { (js::round(s * 10.0) / 10.0).max(0.1) } else { js::round(s) };
        return format!("{}s", js::number(shown));
    }
    let total = js::round(ms / 1000.0);
    let minutes = js::number((total / 60.0).floor());
    if total % 60.0 != 0.0 { format!("{minutes}m {}s", js::number(total % 60.0)) } else { format!("{minutes}m") }
}

/// A record's disclosure: Dettagliata opens every card; it can still be closed one by one.
pub fn item_disclosure(item: &Item, view: TranscriptView) -> Disclosure {
    Disclosure { key: format!("item:{}", item.id), aliases: Vec::new(), fallback: view == TranscriptView::Detailed }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ItemBody {
    Questions,
    Prose,
    Plan,
    BotMessage,
    /// Voce & Chiamate 3.5: the card a call left (`item.call`), the Call Summary Pill.
    Call,
    Notice,
    Tool,
}

/// What a notice says under its title (WorkLog.tsx's `<pre>`): its text and, on the «Modello»
/// notice the session bridge left its receipt on (`item.bridge`, Smart Continuity), what the new
/// model was given of the turns it had not seen. The receipt comes after the notice, as an
/// `item.update` that leaves its text as it is: the words are made here, each time it is drawn.
/// A «Continuità» notice, or any other, already says its own.
pub fn notice_text(item: &Item) -> Cow<'_, str> {
    match item.bridge.as_ref().filter(|_| item.title == "Modello").and_then(bridge_words) {
        Some(words) => Cow::Owned(format!("{} · {words}", item.text)),
        None => Cow::Borrowed(&item.text),
    }
}

/// A receipt in words, as WorkLog.tsx writes them after «Modello»'s text (and `formatBridgeNotice`,
/// packages/core/src/session-bridge.ts, in a «Continuità» notice). None for a mode this build
/// does not know: it says nothing rather than something else.
pub fn bridge_words(bridge: &BridgeReceipt) -> Option<String> {
    let missed = bridge.missed;
    Some(match bridge.mode {
        BridgeMode::ShortBridge => {
            let turns = if missed == 1 { cadrega_i18n::t("shell.timeline.theTurn").to_owned() } else { cadrega_i18n::tf("shell.timeline.theTurns", &[("missed", &(missed).to_string())]) };
            cadrega_i18n::tf("shell.timeline.theNewModelReceivedA", &[("turns", &(turns).to_string())])
        }
        BridgeMode::LongIndex => cadrega_i18n::tf("shell.timeline.theNewModelReceivedAn", &[("missed", &(missed).to_string())]),
        BridgeMode::HistoryOff => {
            let turns = if missed == 1 { cadrega_i18n::t("shell.timeline.thePreviousTurn").to_owned() } else { cadrega_i18n::tf("shell.timeline.thePreviousTurns", &[("missed", &(missed).to_string())]) };
            cadrega_i18n::tf("shell.timeline.historyOffTheNewModel", &[("turns", &(turns).to_string())])
        }
        BridgeMode::Unknown => return None,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Press {
    None,
    /// A delegation row leads to the agent itself, in the panel.
    Agent,
    Toggle,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkItemShape {
    pub active: bool,
    pub thinking: bool,
    /// A thought the provider never showed: nothing to open.
    pub silent: bool,
    pub thought: String,
    pub phrase: Phrase,
    pub label: String,
    /// A live thought shows its last lines on its own and folds away when it ends.
    pub preview: bool,
    /// The open views keep a thought where it was thought, in grey and whole.
    pub flow_thought: bool,
    pub body: ItemBody,
    pub press: Press,
    pub agent: Option<String>,
    /// The card or the thought below the line is drawn.
    pub details: bool,
}

/// A record as WorkItem draws it, `open` being its disclosure's state.
pub fn work_item_shape(item: &Item, live: bool, view: TranscriptView, open: bool) -> WorkItemShape {
    let active = live && item.status == ItemStatus::Running;
    let reasoning = item.kind == ItemKind::Reasoning;
    let joined = item
        .parts
        .iter()
        .flatten()
        .filter(|p| ["reasoning", "summary", "text"].contains(&p.kind.as_str()))
        .map(|p| p.text.as_str())
        .collect::<Vec<_>>()
        .join("\n\n");
    let thought = if joined.is_empty() { item.text.clone() } else { joined };
    let silent = reasoning && js::blank(&thought);
    let thinking = reasoning && (active || (silent && live));
    let duration = item.activity.as_ref().and_then(|a| a.duration_ms).filter(|ms| *ms != 0.0 && !ms.is_nan());
    let phrase = if !reasoning {
        activity_phrase(item, active)
    } else if thinking {
        Phrase { verb: cadrega_i18n::t("shell.timeline.thinking").into(), detail: String::new() }
    } else {
        Phrase {
            verb: cadrega_i18n::t("shell.timeline.thought").into(),
            detail: match duration {
                Some(ms) => cadrega_i18n::tf("shell.timeline.for", &[("value", &(format_thought(ms)).to_string())]),
                // UTF-16 units, as `thought.length` counts.
                None if js::utf16_len(&thought) < 400 => "briefly".into(),
                None => String::new(),
            },
        }
    };
    let label = if reasoning { phrase.verb.clone() } else { activity_headline(item, active).title };
    let preview = reasoning && active && !open && !silent;
    let plan = item.activity.as_ref().is_some_and(|a| a.plan_actionable == Some(true));
    let bot_message = item.rest.get("botMessage").is_some_and(|v| !v.is_null());
    let body = if item.questionnaire.is_some() {
        ItemBody::Questions
    } else if item.kind == ItemKind::Assistant {
        ItemBody::Prose
    } else if plan {
        ItemBody::Plan
    } else if item.call.is_some() {
        ItemBody::Call
    } else if item.kind == ItemKind::Notice && bot_message {
        ItemBody::BotMessage
    } else if item.kind == ItemKind::Notice {
        ItemBody::Notice
    } else {
        ItemBody::Tool
    };
    let agent_row = item.activity.as_ref().is_some_and(|a| a.kind == "agent");
    WorkItemShape {
        active,
        thinking,
        silent,
        thought,
        phrase,
        label,
        preview,
        flow_thought: reasoning && view != TranscriptView::Compact,
        body,
        press: if silent {
            Press::None
        } else if agent_row {
            Press::Agent
        } else {
            Press::Toggle
        },
        agent: if agent_row { execution_of_item(item) } else { None },
        details: !silent && (open || preview),
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AgentMark {
    /// The execution, as the Subagenti panel knows it.
    pub id: String,
    /// The record.
    pub item: String,
    pub name: String,
    pub live: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AgentsRowShape {
    pub agents: Vec<AgentMark>,
    pub live: bool,
    /// ": avvio del lavoro", ": fine del lavoro"…
    pub event: String,
    /// The line leads to the first of them in the Subagenti panel.
    pub opens: Option<String>,
}

/// Agents started or finished together, on one line, named as the Subagenti panel names them.
pub fn agents_row_shape(entry: &WorkEntry, items: &[&Item], executions: &[Execution]) -> AgentsRowShape {
    let agents: Vec<AgentMark> = items
        .iter()
        .map(|item| {
            let id = execution_of_item(item).or_else(|| item.activity.as_ref().and_then(|a| a.agent_id.clone())).unwrap_or_else(|| item.id.clone());
            AgentMark {
                name: executions.iter().find(|e| e.id == id).map_or_else(|| item.title.clone(), |e| e.name.clone()),
                item: item.id.clone(),
                live: item.activity.as_ref().and_then(|a| a.agent_status.as_deref()) == Some("running"),
                id,
            }
        })
        .collect();
    let first = items.first().and_then(|i| i.activity.as_ref()).and_then(|a| a.agent_status.as_deref());
    let start = entry.kind == Some(EntryKind::AgentsStart);
    AgentsRowShape {
        live: start && agents.iter().any(|a| a.live),
        event: if start {
            cadrega_i18n::t("shell.timeline.jobStarted")
        } else {
            match first {
                Some("stopped") => cadrega_i18n::t("shell.timeline.jobStopped"),
                Some("failed") => cadrega_i18n::t("shell.timeline.jobFailed"),
                _ => cadrega_i18n::t("shell.timeline.jobFinished"),
            }
        }
        .into(),
        opens: agents.first().map(|a| a.id.clone()),
        agents,
    }
}

/// In the open views, what has just arrived rises into place in 180 ms; what was already there
/// simply is. Read once, when it is first drawn.
pub fn is_fresh(created_at: Option<f64>, view: TranscriptView, now: f64) -> bool {
    view != TranscriptView::Compact && created_at.is_some_and(|c| now - c < 1200.0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct ProseShape {
    /// Markdown takes shape while written (streaming blocks); the settled text is parsed whole.
    pub streaming: bool,
    /// Only the latest portion is kept: the full original is in the history.
    pub truncated: bool,
}

pub fn prose_shape(item: &Item, shown: &str) -> ProseShape {
    ProseShape { streaming: item.status == ItemStatus::Running || shown != item.text, truncated: item.length > js::code_points(&item.text) }
}

#[cfg(test)]
mod notice_tests {
    use super::*;
    use serde_json::{Value, json};

    fn notice(title: &str, text: &str, bridge: Option<Value>) -> Item {
        let mut v = json!({ "id": "n", "conversationId": "c", "runId": "r", "kind": "notice", "status": "completed", "title": title, "text": text, "provider": "claude" });
        if let Some(bridge) = bridge {
            v["bridge"] = bridge;
        }
        serde_json::from_value(v).unwrap()
    }

    fn receipt(mode: &str, missed: u64) -> Value {
        json!({ "mode": mode, "missed": missed, "fromOrdinal": 1, "toOrdinal": missed, "afterSeq": 0, "throughSeq": 50, "providers": ["codex"], "chars": 900, "truncated": false, "masked": 0 })
    }

    /// WorkLog.tsx's `<pre>`, word for word: the notice's text, « · », the receipt.
    #[test]
    fn modello_says_what_the_new_model_was_given_in_each_mode() {
        let said = |mode: &str, missed: u64| notice_text(&notice("Modello", "Claude · Fable 5.2", Some(receipt(mode, missed)))).into_owned();
        assert_eq!(said("short_bridge", 1), "Claude · Fable 5.2 · il nuovo modello ha ricevuto in breve il turno che non aveva visto");
        assert_eq!(said("short_bridge", 4), "Claude · Fable 5.2 · il nuovo modello ha ricevuto in breve i 4 turni che non aveva visto");
        assert_eq!(said("long_index", 1), "Claude · Fable 5.2 · il nuovo modello ha ricevuto l'indice dei 1 turni che non aveva visto e li legge dalla cronologia se servono");
        assert_eq!(said("long_index", 73), "Claude · Fable 5.2 · il nuovo modello ha ricevuto l'indice dei 73 turni che non aveva visto e li legge dalla cronologia se servono");
        assert_eq!(said("history_off", 1), "Claude · Fable 5.2 · cronologia spenta: il nuovo modello non vede il turno precedente");
        assert_eq!(said("history_off", 12), "Claude · Fable 5.2 · cronologia spenta: il nuovo modello non vede i 12 turni precedenti");
        // As the page writes them, also with nothing missed and under an empty text.
        assert_eq!(said("short_bridge", 0), "Claude · Fable 5.2 · il nuovo modello ha ricevuto in breve i 0 turni che non aveva visto");
        assert_eq!(notice_text(&notice("Modello", "", Some(receipt("history_off", 2)))), " · cronologia spenta: il nuovo modello non vede i 2 turni precedenti");
    }

    #[test]
    fn every_other_notice_says_its_text_alone() {
        // «Modello» before its receipt came, or without one.
        assert!(matches!(notice_text(&notice("Modello", "Claude · Fable 5.2", None)), Cow::Borrowed("Claude · Fable 5.2")));
        // «Continuità» carries the receipt too, and already says it in its text; so any other title.
        for title in ["Continuità", "Limite d'uso", "modello", "Modello ", ""] {
            let other = notice(title, "già detto", Some(receipt("short_bridge", 3)));
            assert!(other.bridge.is_some());
            assert!(matches!(notice_text(&other), Cow::Borrowed("già detto")), "{title:?}");
        }
        // A mode of a later core, a receipt that does not read: the text, nothing made up.
        assert_eq!(notice_text(&notice("Modello", "Claude", Some(receipt("folded_index", 3)))), "Claude");
        assert_eq!(notice_text(&notice("Modello", "Claude", Some(json!("?")))), "Claude");
        assert_eq!(bridge_words(&BridgeReceipt::default()), None);
        // Whatever the notice's state, as the page does.
        let mut failed = notice("Modello", "Claude", Some(receipt("long_index", 5)));
        failed.status = ItemStatus::Failed;
        assert_eq!(notice_text(&failed), "Claude · il nuovo modello ha ricevuto l'indice dei 5 turni che non aveva visto e li legge dalla cronologia se servono");
    }
}
