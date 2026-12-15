//! The timeline's rows, as packages/client/src/work-log.ts makes them: user messages, and each
//! run's work, folded or not, with its final answer apart (`transcript_rows`); the work in
//! entries, tools of a lane grouped, approvals under their tool, agents started or finished
//! together on one line (`work_entries`); an agent's lane in activation blocks
//! (`lane_blocks`); and how rows word what they show.
//!
//! Presentation only: the journal's order and records are never rewritten. Names, ids and
//! edge cases are the TypeScript's; where JavaScript's own semantics matter (truthiness of
//! empty strings, `??` against `||`, UTF-16 lengths, whitespace) they are followed on purpose.
use crate::js;
use cadrega_core_client::{Item, ItemKind, ItemStatus, OrchestraSpent, Turn, TurnFailure, TurnPhase, TurnStatus};
use indexmap::IndexSet;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

/// A string the TypeScript tests with `!value`: absent or empty is false.
fn truthy(value: &Option<String>) -> bool {
    value.as_deref().is_some_and(|s| !s.is_empty())
}

fn activity_kind(item: &Item) -> &str {
    item.activity.as_ref().map_or("", |a| a.kind.as_str())
}

fn native_turn(item: &Item) -> Option<&str> {
    item.native.as_ref().and_then(|n| n.turn_id.as_deref()).filter(|t| !t.is_empty())
}

fn native_message(item: &Item) -> Option<&str> {
    item.native.as_ref().and_then(|n| n.message_id.as_deref())
}

/// The stable execution a delegation row activates: the canonical agent, not this activation.
pub fn execution_of_item(item: &Item) -> Option<String> {
    let a = item.activity.as_ref().filter(|a| a.kind == "agent")?;
    Some(a.agent_id.clone().unwrap_or_else(|| item.id.clone()))
}

/// Presentation only: journal order and original activities are never rewritten.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WorkEntry {
    pub id: String,
    pub ids: Vec<String>,
    /// The approvals of a tool, by the tool's id.
    pub approvals: BTreeMap<String, Vec<String>>,
    /// Consecutive agent starts or agent finishes, shown as one line with their marks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<EntryKind>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum EntryKind {
    #[serde(rename = "agents-start")]
    AgentsStart,
    #[serde(rename = "agents-finish")]
    AgentsFinish,
}

/// A delegation row: the start of an agent's work.
pub fn is_agent_start(i: &Item) -> bool {
    i.kind == ItemKind::Tool && activity_kind(i) == "agent"
}

/// The end of an agent's work, reported in the caller's thread.
pub fn is_agent_finish(i: &Item) -> bool {
    i.kind == ItemKind::Tool && i.activity.as_ref().and_then(|a| a.collaboration.as_ref()).is_some_and(|c| c.operation == "finished")
}

/// "Agente uno, Agente due e Agente tre".
pub fn join_names(names: &[String]) -> String {
    match names {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => cadrega_i18n::tf("shell.timeline.and", &[("value", &(rest.join(", ")).to_string()), ("last", &(last).to_string())]),
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum TranscriptRow {
    User { id: String },
    /// A band of messages between chats (contract «Carte», §2.1): consecutive items of one run
    /// and one direction, each carrying `botMessage`, with nothing drawn between them.
    Messages(MessagesRow),
    Work(WorkRow),
}

impl TranscriptRow {
    pub fn id(&self) -> &str {
        match self {
            TranscriptRow::User { id } => id,
            TranscriptRow::Messages(band) => &band.id,
            TranscriptRow::Work(work) => &work.id,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessagesRow {
    pub id: String,
    pub run_id: String,
    pub direction: Direction,
    pub ids: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    In,
    Out,
}

/// A message between chats drawn as a card: the person's own messages and lanes' are not.
pub fn is_card(item: &Item) -> bool {
    card_direction(item).is_some() && item.agent.is_none() && !truthy(&item.parent_item_id)
}

/// `botMessage.direction`, when it is one a card has.
pub fn card_direction(item: &Item) -> Option<Direction> {
    match item.rest.get("botMessage")?.get("direction")?.as_str()? {
        "in" => Some(Direction::In),
        "out" => Some(Direction::Out),
        _ => None,
    }
}

/// The tool items an out row tells by id (`botMessage.call`): drawn once, as the card, once
/// the call has answered. Without that id the tool row stays.
pub fn told_calls(items: &[&Item]) -> HashSet<String> {
    items
        .iter()
        .filter_map(|i| {
            let m = i.rest.get("botMessage")?;
            (m.get("direction")?.as_str()? == "out").then(|| m.get("call")?.as_str().filter(|c| !c.is_empty()).map(str::to_owned)).flatten()
        })
        .collect()
}

/// A message's kind as its row says it (`messageKind`): the rule infers nothing.
pub fn message_kind(item: &Item) -> Option<&'static str> {
    match item.rest.get("botMessage")?.get("kind")?.as_str()? {
        "answer" => Some("answer"),
        "note" => Some("note"),
        "task" => Some("task"),
        "message" => Some("message"),
        _ => None,
    }
}

/// What a card's head calls it (`cardKind`): its kind, or for an old row from a chat (not a
/// Bot) whose text begins `Nota: `, a note.
pub fn card_kind(item: &Item, peer_is_bot: bool) -> Option<&'static str> {
    message_kind(item).or_else(|| {
        let m = item.rest.get("botMessage")?;
        let old_note = m.get("kind").is_none_or(|k| k.is_null() || k.as_str() == Some(""))
            && !peer_is_bot
            && m.get("direction")?.as_str()? == "in"
            && m.get("text")?.as_str()?.starts_with("Nota: ");
        old_note.then_some("note")
    })
}

/// The text a card draws (`cardText`, contract §6 m): the longer of the two it has, and
/// whether «Il resto è nella chat» shows. The row's own text counts only when it is whole as
/// loaded (its `length`, in characters); `more` only when the message was cut and nothing
/// longer is held.
pub fn card_text(item: &Item) -> (String, bool, Option<&'static str>) {
    let (text, more, line) = card_text_ref(item);
    (text.to_string(), more, line)
}

/// A received message whose delivery into a turn was dropped (its row interrupted): «non
/// consegnato» (`cardDropped`).
pub fn card_dropped(item: &Item) -> bool {
    item.rest.get("botMessage").and_then(|m| m.get("direction")).and_then(|d| d.as_str()) == Some("in") && item.status == ItemStatus::Interrupted
}

/// `card_text` without a copy of the text (a card drawn again at each frame of its motion), §7 p:
/// a SENT card draws its message, more when it was cut; a RECEIVED card draws the row's own text
/// when it is whole as loaded (`length`, in characters) and longer than the message, and then more
/// is `rest` (the row's text is not the whole message either), else the message and its `cut`.
/// The line: «Il resto è nella chat» ("chat", a link to the peer), or for a received task or
/// message «Testo abbreviato» ("short", no link: the peer holds no more).
pub fn card_text_ref(item: &Item) -> (&str, bool, Option<&'static str>) {
    let m = item.rest.get("botMessage");
    let field = |k: &str| m.and_then(|m| m.get(k));
    let message = field("text").and_then(|t| t.as_str()).unwrap_or("");
    let received = field("direction").and_then(|d| d.as_str()) == Some("in");
    let own = item.text.chars().count() as u64;
    let drawn = received && item.length <= own && own > message.chars().count() as u64;
    let flag = |k: &str| field(k).and_then(|v| v.as_bool()) == Some(true);
    let more = if drawn { flag("rest") } else { flag("cut") };
    let short = received && matches!(field("kind").and_then(|k| k.as_str()), Some("task" | "message"));
    let line = more.then_some(if short { "short" } else { "chat" });
    (if drawn { item.text.as_str() } else { message }, more, line)
}

/// A card that has just come rises in from its side, in every view (`isFreshCard`).
pub fn is_fresh_card(created_at: Option<f64>, now: f64) -> bool {
    created_at.is_some_and(|c| now - c < 1200.0)
}

/// What a card's head says after the peer, before the time (`MESSAGE_KIND_LABEL`).
pub fn message_kind_label(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "answer" => cadrega_i18n::t("shell.timeline.answer"),
        "note" => cadrega_i18n::t("shell.dialog.note"),
        "task" => cadrega_i18n::t("shell.timeline.task"),
        "message" => cadrega_i18n::t("shell.composer.message"),
        _ => return None,
    })
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkRow {
    pub id: String,
    pub run_id: String,
    pub continuation: bool,
    pub has_run_work: bool,
    pub entries: Vec<WorkEntry>,
    pub tail: Vec<WorkEntry>,
    /// Codex's work during a voice call: folded under its own clock.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice: Option<VoiceWork>,
    /// A segment the run's bands split from its header row (this id): no header of its own,
    /// open exactly when the header's body is open.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fold: Option<String>,
    /// The run's last row after a trailing band: the final answer it names for the actions.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<Vec<String>>,
}

impl WorkRow {
    /// The disclosure it opens and closes by (`workDisclosureKey`): its own, or its header's.
    pub fn disclosure_key(&self) -> &str {
        self.fold.as_deref().unwrap_or(&self.id)
    }
}

/// Codex's work on a request the voice handed over. The voice tells the result, so the work is
/// not an answer: it folds once Codex has answered or moved on, with its written messages inside.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VoiceWork {
    pub state: VoiceState,
    pub since: Option<f64>,
    pub until: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VoiceState {
    Active,
    Done,
    Stopped,
}

fn lane_key(i: &Item) -> String {
    format!(
        "{}:{}:{}",
        i.agent.as_ref().map_or("root", |a| a.id.as_str()),
        i.agent.as_ref().and_then(|a| a.activation_id.as_deref()).unwrap_or(""),
        i.parent_item_id.as_deref().unwrap_or("")
    )
}

fn groupable(i: &Item) -> bool {
    i.kind == ItemKind::Tool
        && i.activity.as_ref().is_none_or(|a| a.collaboration.is_none())
        && !["approval", "agent", "plan", "goal", "compaction"].contains(&activity_kind(i))
}

/// An old journal's goal reset with nothing before it: a placeholder with nothing to show.
fn empty_cleared_goal(item: &Item) -> bool {
    let Some(a) = &item.activity else { return false };
    if a.kind != "goal" || a.goal_status.as_deref() != Some("cleared") {
        return false;
    }
    let Some(p) = item.parts.as_ref().and_then(|parts| parts.iter().find(|p| p.id == "goal" && p.format == "json")) else { return false };
    if js::code_points(&p.text) != p.length {
        return false;
    }
    match serde_json::from_str::<serde_json::Value>(&p.text) {
        Ok(serde_json::Value::Object(goal)) => goal.get("status").and_then(|s| s.as_str()) == Some("cleared") && goal.keys().all(|k| k == "status"),
        _ => false,
    }
}

/// The call that started a chat or declared a score (Orchestra), once it has answered: the
/// chat's own row, with its provider's mark, says it, and two rows for one start said it twice.
/// While the call is still being written, and when it fails, its row stays.
pub fn orchestra_receipt(item: &Item) -> bool {
    if item.kind != ItemKind::Tool || item.status != ItemStatus::Completed {
        return false;
    }
    let Some(a) = &item.activity else { return false };
    if a.kind != "mcp" && a.kind != "tool" {
        return false;
    }
    let field = |key: &str| a.rest.get(key).and_then(|v| v.as_str()).unwrap_or("");
    [field("server"), field("tool"), item.title.as_str()].iter().any(|name| name.contains("orchestra_start") || name.contains("orchestra_score"))
}

/// What the work entries show: not a receipt of a start, a settled question's record, an old
/// goal reset's empty placeholder.
fn shown_in_work(item: &Item) -> bool {
    !(item.kind != ItemKind::User && item.questionnaire.is_some() && item.questionnaire_state() != Some("pending")) && !empty_cleared_goal(item) && !orchestra_receipt(item)
}

/// What the work entries leave out (`drawsNothing`): between two cards it does not separate them either.
pub fn draws_nothing(item: &Item) -> bool {
    !shown_in_work(item)
}

pub fn work_entries(items: &[&Item]) -> Vec<WorkEntry> {
    // Old journals may contain a goal reset projected without any preceding goal. Keep that
    // journal intact, but do not show its empty state-sync placeholder.
    let items: Vec<&Item> = items.iter().copied().filter(|item| shown_in_work(item)).collect();
    let mut approvals: HashMap<&str, Vec<String>> = HashMap::new();
    let mut linked: HashSet<&str> = HashSet::new();
    // Only explicit native identity associates a receipt with a tool. Old approvals without
    // that identity remain a small, clearly labeled row, not another execution. So does the
    // receipt of an agent started or finished: its line draws none.
    for a in items.iter().filter(|i| activity_kind(i) == "approval" && i.questionnaire.is_none()) {
        let Some(native) = a.native.as_ref().filter(|n| truthy(&n.item_id)) else { continue };
        let owner = items.iter().find(|i| {
            i.kind == ItemKind::Tool
                && activity_kind(i) != "approval"
                && !is_agent_start(i)
                && !is_agent_finish(i)
                && i.run_id == a.run_id
                && i.provider == a.provider
                && i.native.as_ref().and_then(|n| n.item_id.as_ref()) == native.item_id.as_ref()
                && (!truthy(&native.thread_id) || i.native.as_ref().and_then(|n| n.thread_id.as_ref()) == native.thread_id.as_ref())
        });
        if let Some(owner) = owner {
            approvals.entry(owner.id.as_str()).or_default().push(a.id.clone());
            linked.insert(a.id.as_str());
        }
    }
    let mut result: Vec<WorkEntry> = Vec::new();
    let mut previous: Option<&Item> = None;
    for item in &items {
        if linked.contains(item.id.as_str()) {
            continue;
        }
        let joins = !result.is_empty()
            && previous.is_some_and(|previous| groupable(item) && groupable(previous) && item.run_id == previous.run_id && lane_key(item) == lane_key(previous));
        if joins {
            let last = result.last_mut().unwrap();
            last.ids.push(item.id.clone());
            if let Some(list) = approvals.get(item.id.as_str()) {
                last.approvals.insert(item.id.clone(), list.clone());
            }
        } else {
            let mut own = BTreeMap::new();
            if let Some(list) = approvals.get(item.id.as_str()) {
                own.insert(item.id.clone(), list.clone());
            }
            result.push(WorkEntry { id: item.id.clone(), ids: vec![item.id.clone()], approvals: own, kind: None });
        }
        previous = Some(item);
    }
    // Agents started together, or finished together, share one line.
    let by_id: HashMap<&str, &Item> = items.iter().map(|i| (i.id.as_str(), *i)).collect();
    let mut merged: Vec<WorkEntry> = Vec::new();
    for entry in result {
        let item = if entry.ids.len() == 1 { by_id.get(entry.id.as_str()).copied() } else { None };
        let kind = item.and_then(|item| {
            if is_agent_start(item) {
                Some(EntryKind::AgentsStart)
            } else if is_agent_finish(item) {
                Some(EntryKind::AgentsFinish)
            } else {
                None
            }
        });
        let prior = merged.last().and_then(|last| by_id.get(last.id.as_str()).copied());
        let joins = match (kind, merged.last(), prior, item) {
            (Some(kind), Some(last), Some(prior), Some(item)) => {
                last.kind == Some(kind)
                    && item.run_id == prior.run_id
                    && lane_key(item) == lane_key(prior)
                    && (kind != EntryKind::AgentsFinish || agent_status(item) == agent_status(prior))
            }
            _ => false,
        };
        if joins {
            merged.last_mut().unwrap().ids.push(entry.id);
        } else {
            merged.push(WorkEntry { kind, ..entry });
        }
    }
    merged
}

fn agent_status(item: &Item) -> Option<&str> {
    item.activity.as_ref().and_then(|a| a.agent_status.as_deref())
}

/// One row of an agent's lane: work entries, or a message between agents shown as an event.
#[derive(Debug, Clone, PartialEq)]
pub enum LaneRow<'a> {
    Entry(WorkEntry),
    Event(&'a Item),
}

/// One agent's lane, one block per activation, read as the chat reads a turn: the register in
/// journal order, the closing reply outside it once the activation is over, and the thought
/// still running as a single quiet line.
#[derive(Debug, Clone, PartialEq)]
pub struct LaneBlock<'a> {
    pub activation_id: String,
    pub rows: Vec<LaneRow<'a>>,
    /// The closing reply of a finished activation, and anything after it.
    pub tail: Vec<LaneRow<'a>>,
    pub thinking: Option<&'a Item>,
    pub live: bool,
}

pub fn is_collaboration_event(item: &Item) -> bool {
    item.kind == ItemKind::Tool
        && (item
            .activity
            .as_ref()
            .and_then(|a| a.collaboration.as_ref())
            .is_some_and(|c| ["sendInput", "sendMessage", "interacted"].contains(&c.operation.as_str()))
            || item.title == "SendMessage")
}

/// Tools between two events or two messages form one group, as in the chat.
fn lane_rows<'a>(items: &[&'a Item]) -> Vec<LaneRow<'a>> {
    let mut rows = Vec::new();
    let mut segment: Vec<&Item> = Vec::new();
    for item in items {
        if is_collaboration_event(item) {
            rows.extend(work_entries(&segment).into_iter().map(LaneRow::Entry));
            segment.clear();
            rows.push(LaneRow::Event(item));
        } else {
            segment.push(item);
        }
    }
    rows.extend(work_entries(&segment).into_iter().map(LaneRow::Entry));
    rows
}

/// What an execution reports of an activation, by its id: live, done, or no answer.
pub type Live<'f> = dyn Fn(&str) -> Option<bool> + 'f;

/// `live` tells, per activation, what the execution reports; without an answer an activation
/// is live while one of its records runs.
pub fn lane_blocks<'a>(items: &[&'a Item], live: Option<&Live<'_>>) -> Vec<LaneBlock<'a>> {
    let mut groups: Vec<(String, Vec<&'a Item>)> = Vec::new();
    for item in items {
        // The spawning row is the activation. Older Meta transcripts did not duplicate it in
        // agent.activationId, and forks made before it was remapped kept the source's row id
        // there: parentItemId is the copy's own.
        let activation = item
            .parent_item_id
            .clone()
            .or_else(|| item.agent.as_ref().and_then(|a| a.activation_id.clone()))
            .or_else(|| item.agent.as_ref().map(|a| a.id.clone()))
            .unwrap_or_default();
        match groups.last_mut() {
            Some((id, list)) if *id == activation => list.push(item),
            _ => groups.push((activation, vec![item])),
        }
    }
    groups
        .into_iter()
        .map(|(activation_id, items)| {
            let running = live.and_then(|live| live(&activation_id)).unwrap_or_else(|| items.iter().any(|i| i.status == ItemStatus::Running));
            let mut thinking = None;
            let mut work: Vec<&'a Item> = Vec::new();
            for item in &items {
                if item.kind == ItemKind::Reasoning && item.status == ItemStatus::Running {
                    thinking = Some(*item);
                } else if !is_silent_thought(item) {
                    work.push(item);
                }
            }
            // While the agent works its words stay where they were said; at the end the last
            // one is the reply, with the pieces of the same native message.
            let mut final_index: isize = if running { -1 } else { work.iter().rposition(|i| i.kind == ItemKind::Assistant).map_or(-1, |i| i as isize) };
            if final_index >= 0 {
                let message = native_message(work[final_index as usize]).filter(|m| !m.is_empty());
                if let Some(message) = message {
                    while final_index > 0 {
                        let before = work[final_index as usize - 1];
                        if before.kind == ItemKind::Assistant && native_message(before) == Some(message) {
                            final_index -= 1;
                        } else {
                            break;
                        }
                    }
                }
            }
            let (rows, tail) = if final_index < 0 {
                (lane_rows(&work), Vec::new())
            } else {
                let (head, tail) = work.split_at(final_index as usize);
                (lane_rows(head), lane_rows(tail))
            };
            LaneBlock { activation_id, rows, tail, thinking, live: running }
        })
        .collect()
}

/// "adesso", "3 m fa", "2 h fa": when something finished, for the list of finished agents.
pub fn relative_time(at: f64, now: f64) -> String {
    let seconds = ((now - at) / 1000.0).floor().max(0.0);
    if seconds < 60.0 {
        return cadrega_i18n::t("shell.timeline.now").into();
    }
    if seconds < 3600.0 {
        return cadrega_i18n::tf("shell.timeline.mAgo", &[("value", &(js::number((seconds / 60.0).floor())).to_string())]);
    }
    if seconds < 86400.0 {
        return cadrega_i18n::tf("shell.timeline.hAgo", &[("value", &(js::number((seconds / 3600.0).floor())).to_string())]);
    }
    cadrega_i18n::tf("shell.timeline.dAgo", &[("value", &(js::number((seconds / 86400.0).floor())).to_string())])
}

/// Finished reasoning whose content the provider never exposed.
pub fn is_silent_thought(item: &Item) -> bool {
    item.kind == ItemKind::Reasoning
        && item.status != ItemStatus::Running
        && js::blank(&item.text)
        && !item
            .parts
            .as_ref()
            .is_some_and(|parts| parts.iter().any(|p| ["reasoning", "summary", "text"].contains(&p.kind.as_str()) && !js::blank(&p.text)))
}

fn is_answer(i: &Item) -> bool {
    i.kind == ItemKind::Assistant && i.agent.is_none() && !truthy(&i.parent_item_id)
}

/// Codex's first step and the end of a short sentence often arrive together ("Ok, un
/// attimo…" ends while Codex starts): steps that began this close to the end of a sentence
/// still come after it.
const SAID_TOGETHER_MS: f64 = 1500.0;

/// What is said in a call takes its place where it ends, as in Codex's timeline: the work
/// Codex did while a sentence was being said stays above it. A sentence still being spoken
/// ends "now". The journal keeps the order things began; only the rows move.
pub fn place_spoken<'a>(items: &[&'a Item], now: f64) -> Vec<&'a Item> {
    let moves = |i: &Item| i.voice == Some(true) && i.agent.is_none() && (i.status == ItemStatus::Running || i.said_at.is_some());
    if !items.iter().any(|i| moves(i)) {
        return items.to_vec();
    }
    let mut out: Vec<&'a Item> = items.iter().copied().filter(|i| !moves(i)).collect();
    let end = |i: &Item| if i.status == ItemStatus::Running { now } else { i.said_at.unwrap_or(f64::NAN) };
    let mut said: Vec<&'a Item> = items.iter().copied().filter(|i| moves(i)).collect();
    said.sort_by(|a, b| {
        let by_end = end(a) - end(b);
        if by_end != 0.0 && !by_end.is_nan() {
            return by_end.partial_cmp(&0.0).unwrap();
        }
        (a.order as f64 - b.order as f64).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut floor = 0;
    for s in said {
        let at = out.iter().enumerate().position(|(j, i)| j >= floor && i.order > s.order && i.created_at.is_some_and(|c| c > end(s) - SAID_TOGETHER_MS));
        let index = at.unwrap_or(out.len());
        out.insert(index, s);
        floor = index + 1;
    }
    out
}

fn voice_work(items: &[&Item], since: Option<f64>, turn: Option<&Turn>, ended: bool) -> VoiceWork {
    let last = items.last();
    // Codex's answer ends its work, even if the voice tells it much later.
    if let Some(last) = last.filter(|l| is_answer(l) && l.status != ItemStatus::Running && l.response_phase.as_deref() == Some("final")) {
        return VoiceWork { state: VoiceState::Done, since, until: last.created_at };
    }
    if let Some(turn) = turn.filter(|t| t.status == TurnStatus::Interrupted) {
        return VoiceWork { state: VoiceState::Stopped, since, until: turn.ended_at };
    }
    if ended || turn.is_some_and(|t| t.status != TurnStatus::Running) {
        let until = last.and_then(|l| l.created_at).or_else(|| turn.and_then(|t| t.ended_at));
        return VoiceWork { state: VoiceState::Done, since, until };
    }
    VoiceWork { state: VoiceState::Active, since, until: None }
}

struct Job<'a> {
    items: Vec<&'a Item>,
    since: Option<f64>,
    row: Option<usize>,
}

/// The rows of a timeline: `transcriptRows(items, turns, now)`.
/// Voce & Chiamate 3.5 (bot-timeline.ts `botItems`): what was said aloud in a call, the
/// person's words (`voice`, or the delegation's input with its `voiceCallId`) and the voice's: on
/// a Bot's chat the call's card holds them, so its timeline does not draw them again. A call's
/// card itself, what was typed, the Bot's answers, its asks and permissions are not spoken.
pub fn spoken_in_call(item: &Item) -> bool {
    let call_id = item.rest.get("voiceCallId").and_then(serde_json::Value::as_str).is_some_and(|id| !id.is_empty());
    item.call.is_none() && matches!(item.kind, ItemKind::User | ItemKind::Assistant) && (item.voice == Some(true) || call_id)
}

/// A Bot's chat's records without what was spoken in its calls (`spoken_in_call`), taken out
/// before anything else is chosen of them, as `botItems` does.
pub fn bot_items<'a>(items: &[&'a Item]) -> Vec<&'a Item> {
    items.iter().copied().filter(|i| !spoken_in_call(i)).collect()
}

pub fn transcript_rows(items: &[&Item], turns: &HashMap<String, Turn>, now: f64) -> Vec<TranscriptRow> {
    // The decision on a permission is saved as a receipt for the journal and the history CLI.
    // In the timeline the approved tool already tells that story, and a receipt between two
    // tools would also split their group.
    // A call an out row tells by id is drawn once, as the card, once it has answered.
    let told = told_calls(items);
    let filtered: Vec<&Item> = items
        .iter()
        .copied()
        .filter(|i| !i.id.starts_with("permission-answer:") && !(told.contains(&i.id) && i.kind == ItemKind::Tool && i.status == ItemStatus::Completed))
        .collect();
    let items = place_spoken(&filtered, now);
    Rows::new(&items, turns).build()
}

struct Rows<'i, 't> {
    items: &'i [&'i Item],
    turns: &'t HashMap<String, Turn>,
    rows: Vec<TranscriptRow>,
    seen_runs: HashSet<String>,
    runs_with_work: HashSet<String>,
    segment: Vec<&'i Item>,
    run_id: String,
    anchor: String,
    /// Runs where a call has spoken: their later work is the voice's.
    voice_runs: HashSet<String>,
    /// Codex's work for each request the voice handed over (a native turn).
    jobs: HashMap<String, Job<'i>>,
    /// A native turn is over once Codex works on another one.
    ended_turns: HashSet<String>,
    /// Each record's place among the rows' records (by address).
    place: HashMap<usize, usize>,
    /// Each run's final answer once it ended: its last message after the person's last input.
    finals: HashMap<String, &'i Item>,
    /// The ids each ended run's actions copy: its answer and what follows it in its segment.
    answers: HashMap<String, Vec<String>>,
    /// Each run's latest input of the person, and its latest record that is work (no card, no
    /// silent thought, no hidden receipt), by order: read once, not at each band (§7 x).
    last_input: HashMap<String, u64>,
    last_work: HashMap<String, u64>,
}

fn address(item: &Item) -> usize {
    item as *const Item as usize
}

/// Nothing drawn: what lies between two cards without separating them (the work entries' rule).
fn unseen(item: &Item) -> bool {
    is_silent_thought(item) || draws_nothing(item)
}

impl<'i, 't> Rows<'i, 't> {
    fn new(items: &'i [&'i Item], turns: &'t HashMap<String, Turn>) -> Self {
        let mut ended_turns = HashSet::new();
        let mut last_turn: Option<&str> = None;
        for i in items {
            if i.voice == Some(true) || i.agent.is_some() || truthy(&i.parent_item_id) {
                continue;
            }
            let Some(t) = native_turn(i) else { continue };
            if let Some(last) = last_turn.filter(|last| *last != t) {
                ended_turns.insert(last.to_owned());
            }
            last_turn = Some(t);
        }
        // A run that ended: its final answer is its last message after the person's last input,
        // whatever follows it (bands, a notice, its diff), as it was before the bands.
        let place = items.iter().enumerate().map(|(n, i)| (address(i), n)).collect();
        let mut finals: HashMap<String, &'i Item> = HashMap::new();
        let mut last_input: HashMap<String, u64> = HashMap::new();
        let mut last_work: HashMap<String, u64> = HashMap::new();
        for i in items.iter().copied() {
            let later = |map: &mut HashMap<String, u64>| {
                let at = map.entry(i.run_id.clone()).or_insert(i.order);
                *at = (*at).max(i.order);
            };
            if i.kind == ItemKind::User && i.agent.is_none() && !is_card(i) {
                later(&mut last_input);
            }
            if !is_card(i) && !unseen(i) {
                later(&mut last_work);
            }
            if is_card(i) {
                continue;
            }
            if i.kind == ItemKind::User && i.agent.is_none() {
                finals.remove(&i.run_id);
            } else if i.kind == ItemKind::Assistant && i.agent.is_none() && !truthy(&i.parent_item_id) && i.voice != Some(true) {
                finals.insert(i.run_id.clone(), i);
            }
        }
        Rows {
            items,
            turns,
            rows: Vec::new(),
            seen_runs: HashSet::new(),
            runs_with_work: HashSet::new(),
            segment: Vec::new(),
            run_id: String::new(),
            anchor: String::new(),
            voice_runs: HashSet::new(),
            jobs: HashMap::new(),
            ended_turns,
            place,
            finals,
            answers: HashMap::new(),
            last_input,
            last_work,
        }
    }

    /// The person's message comes right after a band of its run (in the same turn, before any work).
    fn after_band(&self) -> bool {
        matches!(self.rows.last(), Some(TranscriptRow::Messages(b)) if b.run_id == self.run_id) && self.segment.iter().all(|i| unseen(i))
    }

    fn reset(&mut self) {
        self.segment.clear();
        self.run_id.clear();
        self.anchor.clear();
    }

    /// Closes the segment at hand. Its row is left out when it has nothing to show and a band
    /// of its run follows, or the person's message right after a band: the anchor it had is
    /// returned, for the segment after the band.
    fn flush(&mut self, next: Option<&Item>) -> Option<String> {
        if self.run_id.is_empty() {
            return None;
        }
        // Between two things said in a voice call there may be no work at all: no row, or
        // every pause would draw an empty section.
        // Nor after a card in a call: the request's work goes on in its own fold (§7 q).
        if self.segment.is_empty() && (self.anchor.starts_with(":voice:") || self.anchor.starts_with(":said:") || self.voice_runs.contains(&self.run_id)) {
            self.run_id.clear();
            self.anchor.clear();
            return None;
        }
        let run_id = self.run_id.clone();
        let turn = self.turns.get(&run_id);
        let last_order = self.segment.last().map_or(0, |i| i.order);
        let has_later_input = self.last_input.get(&run_id).is_some_and(|&o| o > last_order);
        // Bands are transparent to the answer: only work after them makes this segment not the
        // run's last word.
        let band_next = next.is_some_and(|n| is_card(n) && n.run_id == run_id);
        let person_next = next.is_some_and(|n| n.kind == ItemKind::User && n.agent.is_none() && !is_card(n) && n.run_id == run_id) && self.after_band();
        let later_work = band_next && next.is_some_and(|n| self.last_work.get(&run_id).is_some_and(|&o| o > n.order));
        let waiting = turn.is_some_and(|t| t.phase == Some(TurnPhase::WaitingForAgents));
        let terminal = turn.is_some_and(|t| t.status != TurnStatus::Running || waiting) && !has_later_input && !later_work;
        // A thought the provider kept to itself has nothing to say once it is over. Dropping it
        // here, before grouping, also lets the tools around it form one group. While it is the
        // newest event of a running turn it stays, as the "Thinking" indicator.
        let thinking_now = turn.is_some_and(|t| t.status == TurnStatus::Running)
            && !waiting
            && !has_later_input
            && !band_next
            // In a call the voice's next words come after the thought.
            && !(self.voice_runs.contains(&run_id) && next.is_some_and(|n| n.status != ItemStatus::Running));
        // Thinking is work too: the clock starts with it.
        let began = self.segment.first().and_then(|i| i.created_at);
        let count = self.segment.len();
        let segment: Vec<&'i Item> =
            self.segment.iter().enumerate().filter(|(i, item)| !is_silent_thought(item) || (thinking_now && *i == count - 1)).map(|(_, item)| *item).collect();
        if self.voice_runs.contains(&run_id) {
            // One fold per request the voice handed to Codex: it stays where the work began and
            // gathers all of it, its written answer included, while the voice goes on talking.
            let native = segment.iter().find_map(|i| native_turn(i)).map(str::to_owned);
            // A provider that names no native turn (Claude, Grok, Meta…) runs one request per
            // turn when a voice stands in front of it: the run is the request.
            let key = match &native {
                Some(n) => Some(format!("{run_id}:{n}")),
                None if segment.iter().any(|i| i.voice != Some(true) && i.kind != ItemKind::Notice) => Some(format!("{run_id}:run")),
                None => None,
            };
            let mut fresh = Job { items: Vec::new(), since: began, row: None };
            let job = match key.as_ref() {
                Some(key) if self.jobs.contains_key(key) => {
                    let job = self.jobs.get_mut(key).unwrap();
                    job.items.extend(segment.iter().copied());
                    job
                }
                Some(key) => {
                    fresh.items = segment.clone();
                    self.jobs.entry(key.clone()).or_insert(fresh)
                }
                None => {
                    fresh.items = segment.clone();
                    &mut fresh
                }
            };
            let ended = match &native {
                Some(native) => self.ended_turns.contains(native),
                // A card that comes is no sign the request ended: its work goes on.
                None => next.is_some_and(|n| n.status != ItemStatus::Running && !is_card(n)),
            };
            let voice = voice_work(&job.items, job.since, turn, ended);
            // While Codex works its written messages wait in the fold: the voice is the one
            // telling them.
            let entries = if voice.state == VoiceState::Active {
                work_entries(&job.items.iter().copied().filter(|i| !is_answer(i)).collect::<Vec<_>>())
            } else {
                work_entries(&job.items)
            };
            if job.items.iter().any(|i| qualifies_for_work_section(i)) {
                self.runs_with_work.insert(run_id.clone());
            }
            if let Some(row) = job.row {
                if let TranscriptRow::Work(work) = &mut self.rows[row] {
                    work.entries = entries;
                    work.voice = Some(voice);
                }
            } else if voice.state == VoiceState::Active || !entries.is_empty() {
                // Finished work with nothing to show (a silent thought) leaves no row.
                job.row = Some(self.rows.len());
                self.rows.push(TranscriptRow::Work(WorkRow {
                    id: format!("work:{run_id}{}", self.anchor),
                    run_id: run_id.clone(),
                    continuation: self.seen_runs.contains(&run_id),
                    has_run_work: false,
                    entries,
                    tail: Vec::new(),
                    voice: Some(voice),
                    fold: None,
                    answer: None,
                }));
                self.seen_runs.insert(run_id);
            }
            self.reset();
            return None;
        }
        let mut final_index: isize = -1;
        // Ended: the run's final answer, wherever it is; a segment after it is all tail.
        let ended = turn.is_some_and(|t| t.status != TurnStatus::Running);
        let final_item = if ended { self.finals.get(&run_id).copied() } else { None };
        let at: isize = final_item.and_then(|f| segment.iter().position(|i| std::ptr::eq(*i, f))).map_or(-1, |p| p as isize);
        let after_final = final_item.is_some_and(|f| at < 0 && !segment.is_empty() && self.place.get(&address(segment[0])) > self.place.get(&address(f)));
        if final_item.is_some() {
            final_index = if at >= 0 { at } else if after_final { 0 } else { -1 };
        } else if !ended {
            for (i, item) in segment.iter().enumerate().rev() {
                if item.kind == ItemKind::Assistant && item.agent.is_none() && !truthy(&item.parent_item_id) {
                    // A live assistant message stays in place when the next tool arrives.
                    if terminal && (!waiting || item.response_phase.as_deref() == Some("final") || i == segment.len() - 1) {
                        final_index = i as isize;
                    }
                    break;
                }
            }
        }
        if final_index >= 0
            && (final_item.is_none() || at >= 0)
            && let Some(message) = native_message(segment[final_index as usize]).filter(|m| !m.is_empty())
        {
            while final_index > 0 {
                let before = segment[final_index as usize - 1];
                if before.kind == ItemKind::Assistant && before.agent.is_none() && native_message(before) == Some(message) {
                    final_index -= 1;
                } else {
                    break;
                }
            }
        }
        if if final_item.is_some() { at >= 0 || after_final } else { terminal } {
            let plan = segment.iter().rposition(|item| {
                item.activity.as_ref().is_some_and(|a| a.plan_actionable == Some(true))
                    && item.agent.is_none()
                    && !truthy(&item.parent_item_id)
                    && item.status == ItemStatus::Completed
            });
            if let Some(plan) = plan {
                let plan = plan as isize;
                final_index = if final_index < 0 { plan } else { final_index.min(plan) };
            }
        }
        let (work, tail) = if final_index < 0 { (&segment[..], &segment[..0]) } else { segment.split_at(final_index as usize) };
        let entries = work_entries(work);
        let tail = if final_index < 0 { Vec::new() } else { work_entries(tail) };
        if at >= 0 {
            self.answers.insert(run_id.clone(), tail.iter().flat_map(|e| e.ids.iter().cloned()).collect());
        }
        // A band with no work before it leaves no empty row: the run's header goes to the first
        // segment that has work. So does the person's message that follows a band at once.
        if (band_next || person_next) && entries.is_empty() && tail.is_empty() {
            let anchor = std::mem::take(&mut self.anchor);
            self.reset();
            return Some(anchor);
        }
        // Keep one run-level header when a question receipt becomes hidden or a user answer
        // splits the timeline. A final answer alone is not work, nor a hidden receipt.
        if work.iter().any(|i| qualifies_for_work_section(i) && !orchestra_receipt(i)) {
            self.runs_with_work.insert(run_id.clone());
        }
        self.rows.push(TranscriptRow::Work(WorkRow {
            id: format!("work:{run_id}{}", self.anchor),
            run_id: run_id.clone(),
            continuation: self.seen_runs.contains(&run_id),
            has_run_work: false,
            entries,
            tail,
            voice: None,
            fold: None,
            answer: None,
        }));
        self.seen_runs.insert(run_id);
        self.reset();
        None
    }

    fn build(mut self) -> Vec<TranscriptRow> {
        let items = self.items;
        for item in items {
            if let Some(direction) = card_direction(item).filter(|_| is_card(item)) {
                // Consecutive cards of one run and one direction, nothing drawn between them: one band.
                if let Some(TranscriptRow::Messages(last)) = self.rows.last_mut()
                    && last.run_id == item.run_id
                    && self.run_id == item.run_id
                    && last.direction == direction
                    && self.segment.iter().all(|i| unseen(i))
                {
                    last.ids.push(item.id.clone());
                    continue;
                }
                let carried = self.flush(Some(item));
                self.rows.push(TranscriptRow::Messages(MessagesRow { id: format!("messages:{}", item.id), run_id: item.run_id.clone(), direction, ids: vec![item.id.clone()] }));
                self.run_id = item.run_id.clone();
                self.anchor = carried.unwrap_or_else(|| if self.seen_runs.contains(&item.run_id) { format!(":messages:{}", item.id) } else { String::new() });
            } else if item.kind == ItemKind::User && item.agent.is_none() {
                // A message in the middle of its run (a steer, an answer, a sentence said in a
                // voice call) starts a segment of its own: its row needs an id of its own too,
                // or the run's segments share one key and the virtual list draws them over each
                // other.
                // After its run's bands alone (the news its turn opens with) it still opens the run.
                let mid_run = self.seen_runs.contains(&item.run_id) || (item.run_id == self.run_id && !self.after_band());
                self.flush(Some(item));
                let voice = item.voice == Some(true);
                if voice {
                    self.voice_runs.insert(item.run_id.clone());
                }
                self.rows.push(TranscriptRow::User { id: item.id.clone() });
                self.run_id = item.run_id.clone();
                self.anchor = if voice {
                    format!(":voice:{}", item.id)
                } else if item.user_input.is_some() || item.questionnaire.is_some() || mid_run {
                    format!(":input:{}", item.id)
                } else {
                    String::new()
                };
            } else if item.call.is_some() || (item.kind == ItemKind::Assistant && item.voice == Some(true) && item.agent.is_none()) {
                // What the voice says is the conversation, as in Codex: a row of its own, never
                // folded into the run's work section nor moved into its final answer. A call's
                // card too (Voce & Chiamate 3.5, work-log.ts): its pill stands in a row of its own.
                if !self.run_id.is_empty() && (item.run_id != self.run_id || !self.segment.is_empty()) {
                    self.flush(Some(item));
                } else {
                    self.reset();
                }
                self.rows.push(TranscriptRow::Work(WorkRow {
                    id: format!("work:{}:say:{}", item.run_id, item.id),
                    run_id: item.run_id.clone(),
                    continuation: true,
                    has_run_work: false,
                    entries: Vec::new(),
                    tail: work_entries(&[item]),
                    voice: None,
                    fold: None,
                    answer: None,
                }));
                self.seen_runs.insert(item.run_id.clone());
                self.voice_runs.insert(item.run_id.clone());
                self.run_id = item.run_id.clone();
                self.anchor = format!(":said:{}", item.id);
            } else {
                if !self.run_id.is_empty() && item.run_id != self.run_id {
                    self.flush(Some(item));
                }
                self.run_id = item.run_id.clone();
                self.segment.push(item);
            }
        }
        self.flush(None);
        // Keys must be unique whatever the journal holds: the virtual list measures and places
        // rows by them.
        let mut used: HashSet<String> = HashSet::new();
        for row in &mut self.rows {
            let id = match row {
                TranscriptRow::User { .. } => continue,
                TranscriptRow::Messages(band) => &mut band.id,
                TranscriptRow::Work(work) => {
                    work.has_run_work = self.runs_with_work.contains(&work.run_id);
                    &mut work.id
                }
            };
            if used.insert(id.clone()) {
                continue;
            }
            let mut n = 2;
            while used.contains(&format!("{id}#{n}")) {
                n += 1;
            }
            *id = format!("{id}#{n}");
            used.insert(id.clone());
        }
        fold_across_bands(&mut self.rows, &self.voice_runs);
        // The run's last row names its answer for the actions when its own tail does not hold it.
        let mut last_of: HashMap<String, usize> = HashMap::new();
        for (n, row) in self.rows.iter().enumerate() {
            if let TranscriptRow::Work(w) = row {
                last_of.insert(w.run_id.clone(), n);
            }
        }
        for (run, ids) in &self.answers {
            let Some(&n) = last_of.get(run) else { continue };
            let TranscriptRow::Work(last) = &mut self.rows[n] else { continue };
            if let Some(first) = ids.first()
                && !last.tail.iter().any(|e| e.ids.contains(first))
            {
                last.answer = Some(ids.clone());
            }
        }
        self.rows
    }
}

/// Segments of a run that only its bands split share the run's one fold: they name its header
/// row (`fold`). A person's message ends that, as it always did.
fn fold_across_bands(rows: &mut [TranscriptRow], voice_runs: &HashSet<String>) {
    let mut last: HashMap<String, usize> = HashMap::new();
    for index in 0..rows.len() {
        let TranscriptRow::Work(row) = &rows[index] else { continue };
        let before = last.insert(row.run_id.clone(), index);
        let Some(before) = before else { continue };
        if row.voice.is_some() || voice_runs.contains(&row.run_id) {
            continue;
        }
        // Only bands of the run between the run's previous work row and this one.
        let between = &rows[before + 1..index];
        if between.is_empty() || !between.iter().all(|r| matches!(r, TranscriptRow::Messages(b) if b.run_id == row.run_id)) {
            continue;
        }
        let TranscriptRow::Work(prev) = &rows[before] else { continue };
        // The previous row is the header, or folds with it: so does this one.
        let head = if prev.continuation { prev.fold.clone() } else { Some(prev.id.clone()) };
        let TranscriptRow::Work(row) = &mut rows[index] else { continue };
        if row.continuation && head.is_some() {
            row.fold = head;
        }
    }
}

/// "4s", "2m 5s", "1h 0m 3s".
pub fn format_duration(ms: f64) -> String {
    let seconds = (ms.max(0.0) / 1000.0).floor();
    hms(seconds)
}

/// "3m 55s", "47s", "1h 2m 5s": the elapsed time of an execution.
pub fn format_elapsed(ms: f64) -> String {
    hms((ms / 1000.0).floor().max(0.0))
}

fn hms(seconds: f64) -> String {
    let hours = (seconds / 3600.0).floor();
    let minutes = ((seconds % 3600.0) / 60.0).floor();
    let s = js::number(seconds % 60.0);
    if hours != 0.0 {
        format!("{}h {}m {s}s", js::number(hours), js::number(minutes))
    } else if minutes != 0.0 {
        format!("{}m {s}s", js::number(minutes))
    } else {
        format!("{s}s")
    }
}

pub fn work_duration(turn: Option<&Turn>, now: f64) -> Option<String> {
    let turn = turn?;
    if turn.legacy || turn.status == TurnStatus::Unknown || !turn.started_at.is_finite() || (turn.status != TurnStatus::Running && turn.ended_at.is_none()) {
        return None;
    }
    Some(format_duration(turn.ended_at.unwrap_or(now) - turn.started_at))
}

/// Same 6-second eligibility gate as the Cadrega-2 work section.
pub fn work_section_eligible(turn: Option<&Turn>, has_work: bool, now: f64) -> bool {
    if !has_work {
        return false;
    }
    let Some(turn) = turn.filter(|t| !t.legacy && t.status != TurnStatus::Unknown) else { return false };
    turn.ended_at.unwrap_or(now) - turn.started_at >= 6000.0
}

pub fn qualifies_for_work_section(item: &Item) -> bool {
    !matches!(item.kind, ItemKind::User | ItemKind::Reasoning | ItemKind::Notice)
        && !item.activity.as_ref().is_some_and(|a| a.kind == "file.change" && a.scope.as_deref() == Some("turn"))
}

/// `path.split(/[\\/]/).at(-1)`.
fn base_name(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

fn file_names(item: &Item) -> String {
    item.activity
        .as_ref()
        .and_then(|a| a.files.as_ref())
        .map(|files| files.iter().map(|f| base_name(&f.path)).filter(|n| !n.is_empty()).collect::<Vec<_>>().join(", "))
        .unwrap_or_default()
}

fn or_title<'a>(text: &'a str, item: &'a Item) -> &'a str {
    if text.is_empty() { &item.title } else { text }
}

fn status_word(item: &Item) -> &'static str {
    match item.status {
        ItemStatus::Running => cadrega_i18n::t("shell.worklog.running"),
        ItemStatus::Completed => cadrega_i18n::t("shell.worklog.completed"),
        ItemStatus::Failed => cadrega_i18n::t("shell.worklog.failedState"),
        ItemStatus::Interrupted => cadrega_i18n::t("shell.worklog.interruptedState"),
        ItemStatus::Unknown => cadrega_i18n::t("shell.worklog.unknown"),
    }
}

fn decision_word(decision: Option<&str>) -> &'static str {
    match decision {
        Some("pending") => cadrega_i18n::t("shell.worklog.approvalRequired"),
        Some("allowed") => cadrega_i18n::t("shell.worklog.approved"),
        Some("denied") => cadrega_i18n::t("shell.worklog.denied"),
        _ => cadrega_i18n::t("shell.worklog.approvalInterrupted"),
    }
}

fn agent_word(item: &Item) -> String {
    match agent_status(item) {
        Some("unobserved") => cadrega_i18n::t("shell.worklog.completionNotReported").into(),
        Some(status) => status.into(),
        None => status_word(item).into(),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Headline {
    pub icon: String,
    pub title: String,
}

fn headline(icon: &str, title: String) -> Headline {
    Headline { icon: icon.into(), title }
}

pub fn activity_headline(item: &Item, live: bool) -> Headline {
    let Some(a) = &item.activity else { return headline("bolt", or_title("", item).to_owned()).or_tool() };
    let files = file_names(item);
    let queries = a.queries.as_ref().filter(|q| !q.is_empty());
    match a.kind.as_str() {
        "approval" => headline("lock", format!("{} · {}", decision_word(a.decision.as_deref()), item.title)),
        "command" => headline(
            "terminal",
            format!(
                "{}{}",
                a.command.as_deref().unwrap_or(&item.title),
                match item.status {
                    ItemStatus::Failed => cadrega_i18n::t("shell.worklog.failed"),
                    ItemStatus::Interrupted => cadrega_i18n::t("shell.worklog.interrupted"),
                    _ => "",
                }
            ),
        ),
        "file.read" => headline("file", format!("{} {}", if live { cadrega_i18n::t("shell.worklog.reading") } else { cadrega_i18n::t("shell.timeline.read") }, or_title(&files, item))),
        "file.change" if a.scope.as_deref() == Some("turn") => headline("edit", cadrega_i18n::t("shell.worklog.turnDiff").into()),
        "file.change" => headline(
            "edit",
            format!("{} {}{}", if live { cadrega_i18n::t("shell.worklog.editing") } else { cadrega_i18n::t("shell.worklog.edited") }, or_title(&files, item), if item.status == ItemStatus::Failed { cadrega_i18n::t("shell.worklog.failedTag") } else { "" }),
        ),
        "search" => headline(
            "search",
            format!("{}{}", if live { cadrega_i18n::t("shell.worklog.searching") } else { cadrega_i18n::t("shell.worklog.searched") }, queries.map_or(cadrega_i18n::t("shell.worklog.workspace").into(), |q| format!(" {}", q.join(", ")))),
        ),
        "web" => headline("globe", format!("{}{}", if live { cadrega_i18n::t("shell.worklog.searchingWeb") } else { cadrega_i18n::t("shell.worklog.searchedWeb") }, queries.map_or(String::new(), |q| format!(" · {}", q.join(", "))))),
        "agent" => headline("automation", format!("{} · {}", if item.title.is_empty() { cadrega_i18n::t("shell.worklog.agent") } else { &item.title }, agent_word(item))),
        "compaction" => headline("changes", if live { cadrega_i18n::t("shell.worklog.compactingContext") } else { cadrega_i18n::t("shell.worklog.contextCompacted") }.into()),
        "plan" => headline(
            "changes",
            if a.plan_actionable == Some(true) {
                cadrega_i18n::t("shell.timeline.proposedPlan")
            } else if live {
                cadrega_i18n::t("shell.worklog.updatingPlan")
            } else {
                cadrega_i18n::t("shell.worklog.updatedPlan")
            }
            .into(),
        ),
        "goal" => headline("automation", cadrega_i18n::tf("shell.worklog.goalStatus", &[("value", a.goal_status.as_deref().unwrap_or(cadrega_i18n::t("shell.worklog.unknown")))])),
        _ => headline("bolt", item.title.clone()).or_tool(),
    }
}

impl Headline {
    fn or_tool(mut self) -> Self {
        if self.title.is_empty() {
            self.title = cadrega_i18n::t("shell.worklog.toolActivity").into();
        }
        self
    }
}

/// The text-first wording of a row: a verb the eye lands on and a quieter detail.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Phrase {
    pub verb: String,
    pub detail: String,
}

fn phrase(verb: impl Into<String>, detail: impl Into<String>) -> Phrase {
    Phrase { verb: verb.into(), detail: detail.into() }
}

pub fn activity_phrase(item: &Item, live: bool) -> Phrase {
    let failed = match item.status {
        ItemStatus::Failed => cadrega_i18n::t("shell.worklog.failedTag"),
        ItemStatus::Interrupted => cadrega_i18n::t("shell.worklog.interruptedTag"),
        _ => "",
    };
    let Some(a) = &item.activity else { return phrase(if live { cadrega_i18n::t("shell.worklog.using") } else { cadrega_i18n::t("shell.worklog.used") }, if item.title.is_empty() { cadrega_i18n::t("shell.worklog.aTool") } else { &item.title }) };
    let files = file_names(item);
    match a.kind.as_str() {
        "approval" => phrase(decision_word(a.decision.as_deref()), item.title.clone()),
        "command" => phrase(if live { cadrega_i18n::t("shell.timeline.running") } else { cadrega_i18n::t("shell.worklog.ran") }, format!("{}{failed}", a.command.as_deref().unwrap_or(&item.title))),
        "file.read" => phrase(if live { cadrega_i18n::t("shell.worklog.reading") } else { cadrega_i18n::t("shell.timeline.read") }, or_title(&files, item)),
        "file.change" if a.scope.as_deref() == Some("turn") => phrase(cadrega_i18n::t("shell.worklog.updated"), cadrega_i18n::t("shell.worklog.turnDiffLower")),
        "file.change" => phrase(if live { cadrega_i18n::t("shell.worklog.editing") } else { cadrega_i18n::t("shell.worklog.edited") }, format!("{}{failed}", or_title(&files, item))),
        "search" => phrase(
            if live { cadrega_i18n::t("shell.worklog.searching") } else { cadrega_i18n::t("shell.worklog.searched") },
            a.queries.as_ref().filter(|q| !q.is_empty()).map_or(cadrega_i18n::t("shell.worklog.workspaceLabel").into(), |q| q.join(", ")),
        ),
        "web" => phrase(if live { cadrega_i18n::t("shell.worklog.searchingWeb") } else { cadrega_i18n::t("shell.worklog.searchedWeb") }, a.queries.as_ref().map_or(String::new(), |q| q.join(", "))),
        "agent" => phrase(if item.title.is_empty() { cadrega_i18n::t("shell.worklog.agent") } else { &item.title }, agent_word(item)),
        "compaction" => phrase(if live { cadrega_i18n::t("shell.worklog.compacting") } else { cadrega_i18n::t("shell.worklog.compacted") }, cadrega_i18n::t("shell.worklog.context")),
        "plan" if a.plan_actionable == Some(true) => phrase(cadrega_i18n::t("shell.worklog.proposed"), cadrega_i18n::t("shell.worklog.plan")),
        "plan" => phrase(if live { cadrega_i18n::t("shell.worklog.updating") } else { cadrega_i18n::t("shell.worklog.updated") }, cadrega_i18n::t("shell.worklog.plan")),
        "goal" => phrase(cadrega_i18n::t("shell.worklog.goal"), a.goal_status.as_deref().unwrap_or(cadrega_i18n::t("shell.worklog.unknown"))),
        _ => phrase(if live { cadrega_i18n::t("shell.worklog.using") } else { cadrega_i18n::t("shell.worklog.used") }, if item.title.is_empty() { cadrega_i18n::t("shell.worklog.aTool") } else { &item.title }),
    }
}

/// A group in one line: "Explored  catalog.ts, 5 searches, ran 1 command". Edits lead because
/// they are what changed; a single named file is shown by name.
pub fn group_phrase(items: &[&Item], live: bool) -> Phrase {
    let mut edited: IndexSet<&str> = IndexSet::new();
    let mut read: IndexSet<&str> = IndexSet::new();
    // An edit or a read that names no file still counts as one, as what it is.
    let (mut unnamed_edits, mut unnamed_reads) = (0usize, 0usize);
    let (mut commands, mut searches, mut other, mut failed) = (0usize, 0usize, 0usize, 0usize);
    for i in items {
        let kind = activity_kind(i);
        if kind == "approval" || i.activity.as_ref().is_some_and(|a| a.scope.as_deref() == Some("turn")) {
            continue;
        }
        if i.status == ItemStatus::Failed {
            failed += 1;
        }
        let files = i.activity.as_ref().and_then(|a| a.files.as_ref()).filter(|f| !f.is_empty());
        match kind {
            "file.change" | "file.read" => {
                let (set, unnamed) = if kind == "file.change" { (&mut edited, &mut unnamed_edits) } else { (&mut read, &mut unnamed_reads) };
                match files {
                    Some(files) => set.extend(files.iter().map(|f| f.path.as_str())),
                    None => *unnamed += 1,
                }
            }
            "command" => commands += 1,
            "search" | "web" => searches += 1,
            _ => other += 1,
        }
    }
    let n = |count: usize, one: &str, many: &str| if count > 0 { format!("{count} {}", if count == 1 { one } else { many }) } else { String::new() };
    let some = |set: &IndexSet<&str>, extra: usize| {
        if set.len() + extra == 1 && set.len() == 1 { base_name(set[0]).to_owned() } else { n(set.len() + extra, cadrega_i18n::t("shell.worklog.file"), cadrega_i18n::t("shell.worklog.files")) }
    };
    let changes = edited.len() + unnamed_edits > 0;
    let parts = [
        some(&edited, unnamed_edits),
        if changes && read.len() + unnamed_reads > 0 { cadrega_i18n::tf("shell.worklog.read", &[("value", &some(&read, unnamed_reads))]) } else { some(&read, unnamed_reads) },
        n(searches, cadrega_i18n::t("shell.worklog.search"), cadrega_i18n::t("shell.worklog.searches")),
        if commands > 0 { format!("{} {}", if live { cadrega_i18n::t("shell.worklog.running") } else { cadrega_i18n::t("shell.worklog.ranLower") }, n(commands, cadrega_i18n::t("shell.worklog.command"), cadrega_i18n::t("shell.worklog.commands"))) } else { String::new() },
        n(other, cadrega_i18n::t("shell.worklog.toolCall"), cadrega_i18n::t("shell.worklog.toolCalls")),
    ];
    let detail = parts.into_iter().filter(|p| !p.is_empty()).collect::<Vec<_>>().join(", ");
    Phrase {
        verb: match (changes, live) {
            (true, true) => cadrega_i18n::t("shell.worklog.editing"),
            (true, false) => cadrega_i18n::t("shell.worklog.edited"),
            (false, true) => cadrega_i18n::t("shell.worklog.exploring"),
            (false, false) => cadrega_i18n::t("shell.worklog.explored"),
        }
        .into(),
        detail: if failed > 0 { cadrega_i18n::tf("shell.worklog.summaryFailed", &[("detail", &detail), ("failed", &failed.to_string())]) } else { detail },
    }
}

pub fn activity_summary(items: &[&Item]) -> String {
    let mut files: HashSet<&str> = HashSet::new();
    let (mut unnamed, mut commands, mut reads, mut searches, mut other, mut failed) = (0usize, 0usize, 0usize, 0usize, 0usize, 0usize);
    for i in items {
        let kind = activity_kind(i);
        if kind == "approval" || i.activity.as_ref().is_some_and(|a| a.scope.as_deref() == Some("turn")) {
            continue;
        }
        if i.status == ItemStatus::Failed {
            failed += 1;
        }
        match kind {
            "file.change" => match i.activity.as_ref().and_then(|a| a.files.as_ref()).filter(|f| !f.is_empty()) {
                Some(list) => files.extend(list.iter().map(|f| f.path.as_str())),
                None => unnamed += 1,
            },
            "command" => commands += 1,
            "file.read" => reads += 1,
            "search" | "web" => searches += 1,
            _ => other += 1,
        }
    }
    let count = |n: usize, singular: &str, plural: &str, verb: &str| {
        if n == 0 {
            String::new()
        } else {
            format!("{n} {}{}", if n == 1 { singular } else { plural }, if verb.is_empty() { String::new() } else { format!(" {verb}") })
        }
    };
    let text = [
        count(files.len() + unnamed, cadrega_i18n::t("shell.worklog.file"), cadrega_i18n::t("shell.worklog.files"), cadrega_i18n::t("shell.worklog.modified")),
        count(reads, cadrega_i18n::t("shell.worklog.file"), cadrega_i18n::t("shell.worklog.files"), cadrega_i18n::t("shell.worklog.readLower")),
        count(searches, cadrega_i18n::t("shell.worklog.search"), cadrega_i18n::t("shell.worklog.searches"), ""),
        count(commands, cadrega_i18n::t("shell.worklog.command"), cadrega_i18n::t("shell.worklog.commands"), cadrega_i18n::t("shell.worklog.executed")),
        count(other, cadrega_i18n::t("shell.worklog.toolCall"), cadrega_i18n::t("shell.worklog.toolCalls"), ""),
    ]
    .into_iter()
    .filter(|p| !p.is_empty())
    .collect::<Vec<_>>()
    .join(cadrega_i18n::t("shell.worklog.and"));
    if failed > 0 { cadrega_i18n::tf("shell.worklog.textFailed", &[("text", &text), ("failed", &failed.to_string())]) } else { text }
}

/// What the model has written in a run, in tokens, while the provider reports none: its
/// messages, its thinking and the inputs of its tools, at four characters (code points) a token.
pub fn run_output_tokens(items: &[&Item]) -> u64 {
    let mut chars: u64 = 0;
    for item in items {
        match item.kind {
            ItemKind::Assistant | ItemKind::Reasoning => {
                let thought: Vec<_> =
                    item.parts.iter().flatten().filter(|p| ["reasoning", "summary", "text"].contains(&p.kind.as_str())).collect();
                chars += if thought.is_empty() { item.length } else { thought.iter().map(|p| p.length).sum() };
            }
            ItemKind::Tool => chars += item.parts.iter().flatten().filter(|p| p.kind == "input").map(|p| p.length).sum::<u64>(),
            _ => {}
        }
    }
    js::round(chars as f64 / 4.0) as u64
}

/// "961 tokens", "2.3k tokens", "13.4k tokens", "1.2M tokens".
pub fn format_tokens(count: f64) -> String {
    let n = js::round(count).max(0.0);
    // Thousands that round to a thousand are a million, written as millions are.
    let thousands = strip_zero(js::to_fixed(n / 1000.0, if n < 100_000.0 { 1 } else { 0 }));
    let short = if n < 1000.0 {
        js::number(n)
    } else if n < 1_000_000.0 && thousands != "1000" {
        format!("{thousands}k")
    } else {
        format!("{}M", strip_zero(js::to_fixed(n / 1_000_000.0, 1)))
    };
    format!("{short} {}", if n == 1.0 { "token" } else { "tokens" })
}

fn strip_zero(text: String) -> String {
    text.strip_suffix(".0").map(str::to_owned).unwrap_or(text)
}

/// The last words of the live row: what the run is doing now.
pub fn run_status(items: &[&Item], turn: Option<&Turn>) -> String {
    if turn.is_some_and(|t| t.phase == Some(TurnPhase::WaitingForAgents)) {
        return cadrega_i18n::t("shell.remote.waiting").into();
    }
    let active = items.iter().rev().find(|i| i.status == ItemStatus::Running && i.agent.is_none() && !truthy(&i.parent_item_id));
    let Some(active) = active else { return cadrega_i18n::t("shell.timeline.thinking").into() };
    match active.kind {
        ItemKind::Reasoning => cadrega_i18n::t("shell.timeline.thinking").into(),
        ItemKind::Assistant => cadrega_i18n::t("shell.worklog.writing").into(),
        ItemKind::Tool => {
            let p = activity_phrase(active, true);
            if p.detail.is_empty() { p.verb } else { format!("{} {}", p.verb, p.detail) }
        }
        _ => cadrega_i18n::t("shell.timeline.working").into(),
    }
}

/// The newest to-do list of a run (Claude's TodoWrite, Codex's plan steps).
pub fn latest_checklist<'a>(items: &[&'a Item]) -> Option<&'a Item> {
    items.iter().rev().copied().find(|item| {
        item.kind == ItemKind::Tool
            && item.activity.as_ref().is_some_and(|a| a.kind == "plan" && a.plan_actionable != Some(true))
            && item.agent.is_none()
            && item.parts.as_ref().is_some_and(|parts| parts.iter().any(|p| p.kind == "plan" && p.format == "json"))
    })
}

/// A command as a row shows it: one line, without the cd its folder already says.
pub fn command_preview(command: &str) -> String {
    let mut one = String::with_capacity(command.len());
    let mut space = false;
    for c in command.chars() {
        if js::is_space(c) {
            space = true;
        } else {
            if space {
                one.push(' ');
                space = false;
            }
            one.push(c);
        }
    }
    if space {
        one.push(' ');
    }
    let one = js::trim(&one);
    strip_cd(one).unwrap_or(one).to_owned()
}

/// `/^cd\s+("[^"]*"|'[^']*'|\S+)\s*(&&|;)\s*/`.
fn strip_cd(text: &str) -> Option<&str> {
    let rest = text.strip_prefix("cd")?;
    let after = rest.trim_start_matches(js::is_space);
    if after.len() == rest.len() {
        return None;
    }
    let mut tries: Vec<&str> = Vec::new();
    for quote in ['"', '\''] {
        if let Some(inner) = after.strip_prefix(quote)
            && let Some(end) = inner.find(quote)
        {
            tries.push(&inner[end + 1..]);
        }
    }
    // \S+ backtracks: every split of the word before the separator.
    let word_end = after.find(js::is_space).unwrap_or(after.len());
    for end in (1..=word_end).rev().filter(|&e| after.is_char_boundary(e)) {
        tries.push(&after[end..]);
    }
    for rest in tries {
        let rest = rest.trim_start_matches(js::is_space);
        let rest = rest.strip_prefix("&&").or_else(|| rest.strip_prefix(';'));
        if let Some(rest) = rest {
            return Some(rest.trim_start_matches(js::is_space));
        }
    }
    None
}

/// What an execution is, as the Subagenti tab tells them apart.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExecutionNature {
    Agent,
    Shell,
    Monitor,
    Mcp,
    Workflow,
}

/// What the timeline reads of an ExecutionSummary.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Execution {
    pub id: String,
    /// "agent", "background-command", "background-task".
    pub kind: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub start_seq: f64,
    #[serde(default)]
    pub tool: Option<String>,
    #[serde(default)]
    pub task_id: Option<String>,
    #[serde(default)]
    pub task_type: Option<String>,
    // Added by the work log (apps/shell/src/timeline/worklog, marked): what its wait box says.
    /// When it began (ms): the wait's "since".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<f64>,
    /// The tokens it has used, when the provider says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokens: Option<f64>,
    /// The provider that runs it: its agent's mark follows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    /// A whole chat this chat's agent started (docs/orchestra.md): the chat, and what it is
    /// doing now. Read leniently: an older core has none, and one written otherwise is none.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient_chat")]
    pub chat: Option<ChatPresence>,
}

/// `ChatPresence` (packages/contracts/src/orchestra.ts): what a started chat is doing, for its
/// starter's rows. Composed by the core when it tells the executions; never stored.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatPresence {
    pub id: String,
    #[serde(default)]
    pub key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub depth: Option<f64>,
    /// "queued", "running", "waiting", "approval", "completed", "failed", "interrupted", "idle".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub doing: Option<String>,
    /// Chats it started itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chats: Option<f64>,
    /// Its own agents: how many still run, and how many it has had in all.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agents: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agents_total: Option<f64>,
    /// The commands and watchers it left in the background, apart from its agents: still running.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jobs: Option<f64>,
    /// Its agent has answered and only waits for what it left running: its turn stays open.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jobs_total: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lingers: Option<bool>,
    /// It and everything under it has ended (its turn, its own agents and jobs, its chats): only
    /// then is it one of the finished, in every place that lists chats.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient")]
    pub settled: Option<bool>,
    /// The chats under it, at any depth, that have not ended.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient")]
    pub chats_at_work: Option<f64>,
    /// Its own agents and jobs that ended badly.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient")]
    pub agents_failed: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient")]
    pub jobs_failed: Option<f64>,
    /// Its own agents and background jobs that run now, the oldest first, each with the id of
    /// its execution in its own chat: its starter's line draws each with its own mark.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient")]
    pub running: Option<Vec<RunningWork>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asks: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shown: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unread: Option<bool>,
    /// What it asks, when it is a question: its first, in a line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub question: Option<String>,
    /// The person's own chat now: detached from its starter, or started for the person.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detached: Option<bool>,
    /// The account it runs on, by name, when its provider has more than one Orchestra may use.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    /// Notes it sent its starter that its starter's agent has not read yet.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient")]
    pub notes: Option<f64>,
    /// It has shown no step for a while: since when (ms).
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient")]
    pub stalled: Option<f64>,
    /// What its own turns have used, and its branch (itself and what it started) when that is more.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient")]
    pub spent: Option<OrchestraSpent>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient")]
    pub branch: Option<OrchestraSpent>,
    /// The dollars its starter set for its branch, and whether the branch is past them.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient")]
    pub budget: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient")]
    pub over_budget: Option<bool>,
    /// Its turn in the queue when not the usual one: 1 before the others, -1 after.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient")]
    pub priority: Option<f64>,
    /// Why its last turn failed, when it did.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient")]
    pub failure: Option<TurnFailure>,
    /// A fork's memory of a chat that stayed with the original: that chat's id. Not one of the
    /// fork's own: shown as it was at the fork, and opened where it lives.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient")]
    pub elsewhere: Option<String>,
}

/// One of a started chat's own agents or jobs at work (`ChatPresence.running`).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct RunningWork {
    pub id: String,
    /// "agent", "background-command", "background-task".
    #[serde(default)]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// An optional field of a presence read as None when it does not read as `T`: one field
/// written otherwise costs that field, not the chat's whole row.
fn lenient<'de, D: serde::Deserializer<'de>, T: serde::de::DeserializeOwned>(deserializer: D) -> Result<Option<T>, D::Error> {
    let value = Option::<serde_json::Value>::deserialize(deserializer)?;
    Ok(value.and_then(|v| T::deserialize(v).ok()))
}

fn lenient_chat<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<ChatPresence>, D::Error> {
    let value = Option::<serde_json::Value>::deserialize(deserializer)?;
    Ok(value.and_then(|v| ChatPresence::deserialize(v).ok()))
}

impl ChatPresence {
    /// Its state in a word, when it is not plainly working: in the queue, waiting for its own
    /// chats, asking, or how its last turn ended.
    /// What it waits for when its turn ended and something of its own still runs: its
    /// subagents, its processes, its process.
    fn waits_for(&self) -> &'static str {
        match (self.agents.unwrap_or(0.), self.jobs.unwrap_or(0.)) {
            (a, _) if a > 0. => cadrega_i18n::t("shell.timeline.waitingForSubagents"),
            (_, j) if j > 1. => cadrega_i18n::t("shell.timeline.waitingForProcesses"),
            _ => cadrega_i18n::t("shell.timeline.waitingForAProcess"),
        }
    }

    pub fn state_label(&self) -> Option<&'static str> {
        if self.asks == Some(true) || self.state.as_deref() == Some("approval") {
            return Some(cadrega_i18n::t("shell.orchestra.needsAResponse"));
        }
        // Its answer is written: the turn, and so its report, wait for what it left running.
        if self.state.as_deref() == Some("running") && self.lingers == Some(true) {
            return Some(self.waits_for());
        }
        // Held with no chat of its own at work (`chatsAtWork` 0: for the tree's budget, or its
        // kept session): what it still runs, else at work (as the pages and the menu say it).
        if self.state.as_deref() == Some("waiting") && self.chats_at_work.is_some_and(|n| n <= 0.) {
            let runs = self.agents.is_some_and(|n| n > 0.) || self.jobs.is_some_and(|n| n > 0.);
            return if runs { Some(self.waits_for()) } else { None };
        }
        Some(match self.state.as_deref()? {
            "queued" => cadrega_i18n::t("shell.orchestra.queuedLower"),
            "waiting" => cadrega_i18n::t("shell.orchestra.waitingForChatsLower"),
            "completed" => cadrega_i18n::t("shell.orchestra.finishedOne"),
            "interrupted" => cadrega_i18n::t("shell.orchestra.stoppedOne"),
            "failed" => cadrega_i18n::t("shell.orchestra.failedOne"),
            _ => return None,
        })
    }

    /// At work: in a turn, waiting for a place, for an answer, or for its own chats. A fork's
    /// memory of a chat is never: it is not the fork's, whatever it was doing then.
    pub fn at_work(&self) -> bool {
        self.elsewhere.is_none() && matches!(self.state.as_deref(), Some("running" | "queued" | "waiting" | "approval"))
    }

    /// What its branch has used: itself and what it started (`branch`), else its own.
    pub fn used(&self) -> Option<OrchestraSpent> {
        self.branch.or(self.spent)
    }

    /// What it is there for, else what runs it: its role, else its model.
    pub fn purpose(&self) -> Option<&str> {
        self.role.as_deref().or(self.model.as_deref()).map(str::trim).filter(|s| !s.is_empty())
    }
}

/// The started chat a delegation row stands for (`activity.chat`, a StartedChat), if it is one.
/// The latest delegation row of each started chat (its id as the row names it → the row's
/// order): made once per window of records, so a row asks «am I the latest?» without a scan.
pub fn latest_delegations<'a>(items: impl IntoIterator<Item = &'a Item>) -> HashMap<String, u64> {
    let mut latest: HashMap<String, u64> = HashMap::new();
    for item in items {
        if let Some(chat) = started_chat_of_item(item) {
            let order = latest.entry(chat.id).or_insert(item.order);
            *order = (*order).max(item.order);
        }
    }
    latest
}

pub fn started_chat_of_item(item: &Item) -> Option<ChatPresence> {
    let a = item.activity.as_ref().filter(|a| a.kind == "agent")?;
    let chat = a.rest.get("chat")?;
    ChatPresence::deserialize(chat).ok().filter(|c| !c.id.is_empty())
}

/// At work for the chat it belongs to. A fork's memory of a chat (`ChatPresence.elsewhere`)
/// never is: the chat lives with the original, and is never counted among the fork's own.
pub fn is_live_execution(e: &Execution) -> bool {
    (e.status == "running" || e.status == "waiting") && e.chat.as_ref().is_none_or(|c| c.elsewhere.is_none())
}

pub fn execution_nature(e: &Execution) -> ExecutionNature {
    let typed = match e.task_type.as_deref().filter(|t| !t.is_empty()) {
        Some(task_type) => match task_type {
            "local_bash" => Some(ExecutionNature::Shell),
            "monitor_mcp" | "monitor_ws" => Some(ExecutionNature::Monitor),
            "mcp_task" => Some(ExecutionNature::Mcp),
            "local_workflow" => Some(ExecutionNature::Workflow),
            _ => None,
        },
        None => e.task_id.as_deref().filter(|id| is_task_id(id)).and_then(|id| match id.as_bytes()[0] {
            b'b' => Some(ExecutionNature::Shell),
            b'm' | b's' => Some(ExecutionNature::Monitor),
            b'k' => Some(ExecutionNature::Mcp),
            b'w' => Some(ExecutionNature::Workflow),
            _ => None,
        }),
    };
    // Untyped shells were once taken for agents: their id says otherwise.
    if e.kind == "agent" {
        return typed.unwrap_or(ExecutionNature::Agent);
    }
    if e.tool.as_deref() == Some("Monitor") { ExecutionNature::Monitor } else { typed.unwrap_or(ExecutionNature::Shell) }
}

/// `/^[bmskw][0-9a-z]{8}$/`.
fn is_task_id(id: &str) -> bool {
    let b = id.as_bytes();
    b.len() == 9 && b"bmskw".contains(&b[0]) && b[1..].iter().all(|c| c.is_ascii_digit() || c.is_ascii_lowercase())
}

pub fn is_background_process(e: &Execution) -> bool {
    execution_nature(e) != ExecutionNature::Agent
}

/// An execution's name; shells once taken for agents carry the agent's placeholder name.
pub fn execution_name(e: &Execution) -> String {
    if e.name == "Agent" && is_background_process(e) { cadrega_i18n::t("shell.timeline.backgroundCommand").into() } else { e.name.clone() }
}

/// Marks in view: three and a number, five only when they are really many.
pub fn wait_marks_shown(total: usize) -> usize {
    if total >= 8 { 5 } else { 3 }
}

/// What a paused run waits for, in their order: agents, then the background work, each kind
/// by age.
pub fn wait_order(live: &[Execution]) -> Vec<&Execution> {
    const ORDER: [ExecutionNature; 5] = [ExecutionNature::Agent, ExecutionNature::Workflow, ExecutionNature::Shell, ExecutionNature::Monitor, ExecutionNature::Mcp];
    let rank = |e: &Execution| ORDER.iter().position(|n| *n == execution_nature(e)).unwrap_or(0);
    let mut out: Vec<&Execution> = live.iter().collect();
    out.sort_by(|a, b| rank(a).cmp(&rank(b)).then(a.start_seq.partial_cmp(&b.start_seq).unwrap_or(std::cmp::Ordering::Equal)));
    out
}

pub fn execution_status_label(status: &str) -> Option<&'static str> {
    Some(match status {
        "running" => cadrega_i18n::t("shell.timeline.runningLower"),
        "waiting" => cadrega_i18n::t("shell.panel.waiting"),
        "completed" => cadrega_i18n::t("shell.timeline.completed"),
        "failed" => cadrega_i18n::t("shell.timeline.failedLower"),
        "stopped" => cadrega_i18n::t("shell.orchestra.stoppedOne"),
        "unobserved" => cadrega_i18n::t("shell.timeline.outcomeUnknown"),
        _ => return None,
    })
}

#[cfg(test)]
mod orchestra_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_started_chat_reads_on_its_execution_and_says_its_state() {
        let e: Execution = serde_json::from_value(json!({ "id": "c1", "kind": "agent", "name": "Review", "status": "running", "provider": "claude",
            "chat": { "id": "c1", "key": "review", "title": "Review", "provider": "claude", "role": "revisione", "model": "opus", "state": "waiting", "chats": 2, "newer": true } })).unwrap();
        let chat = e.chat.as_ref().unwrap();
        assert_eq!((chat.purpose(), chat.state_label(), chat.at_work()), (Some("revisione"), Some("aspetta le sue chat"), true));
        assert_eq!(execution_nature(&e), ExecutionNature::Agent);
        // An older core, or a chat written otherwise: no chat, the execution all the same.
        let old: Execution = serde_json::from_value(json!({ "id": "a", "kind": "agent", "chat": { "id": 5 } })).unwrap();
        assert!(old.chat.is_none());
        let done = ChatPresence { state: Some("failed".into()), ..Default::default() };
        assert_eq!((done.state_label(), done.at_work()), (Some("non riuscita"), false));
        let asks = ChatPresence { state: Some("running".into()), asks: Some(true), model: Some("gpt".into()), ..Default::default() };
        assert_eq!((asks.state_label(), asks.purpose()), (Some("chiede una risposta"), Some("gpt")));
    }

    /// The presence sample of the contract fixtures (scripts/core-client/fixtures.ts), typed
    /// against `Required<ChatPresence>`: every field the shell shows reads.
    #[test]
    fn a_chat_held_with_no_chat_at_work_does_not_wait_for_its_chats() {
        let held = |at_work: Option<f64>, jobs: Option<f64>| ChatPresence { state: Some("waiting".into()), chats: Some(1.), chats_at_work: at_work, jobs, ..Default::default() };
        assert_eq!(held(Some(1.), None).state_label(), Some("aspetta le sue chat"));
        assert_eq!(held(Some(0.), Some(1.)).state_label(), Some("aspetta un suo processo"));
        // Nothing of its own runs: at work, said as a running chat is (no word of its own).
        assert_eq!(held(Some(0.), None).state_label(), None);
        // An older core, without the count: as before.
        assert_eq!(held(None, None).state_label(), Some("aspetta le sue chat"));
    }

    #[test]
    fn a_presence_reads_what_it_used_why_it_failed_and_where_it_lives() {
        let fixtures: serde_json::Value = serde_json::from_str(include_str!("../../core-client/fixtures/contracts.json")).unwrap();
        let p: ChatPresence = serde_json::from_value(fixtures["orchestra"]["presence"].clone()).unwrap();
        assert_eq!((p.notes, p.stalled, p.priority, p.budget, p.over_budget), (Some(2.), Some(1_730_000_000_300.), Some(-1.), Some(5.), Some(true)));
        assert_eq!((p.spent.map(|s| s.cost), p.branch.map(|s| s.cost), p.used().map(|s| s.tokens)), (Some(1.84), Some(5.2), Some(980_000.)));
        assert_eq!(p.failure.as_ref().map(|f| f.class.as_str()), Some("usage_limit"));
        assert_eq!((p.question.as_deref(), p.account.as_deref(), p.detached), (Some("Quale branch uso?"), Some("Lavoro"), Some(false)));
        // The finished in levels (15 November 2026): settled, its chats not ended, what ended badly.
        assert_eq!((p.settled, p.chats_at_work, p.agents_failed, p.jobs_failed, p.jobs_total), (Some(false), Some(2.), Some(1.), Some(1.), Some(2.)));
        // Its own agents and jobs at work, one by one, each with its execution's id.
        let running: Vec<(&str, Option<&str>)> = p.running.iter().flatten().map(|r| (r.kind.as_str(), r.name.as_deref())).collect();
        assert_eq!(running, [("agent", Some("Rilegge il diff")), ("background-command", Some("pnpm test --watch"))]);
        assert!(p.running.iter().flatten().all(|r| !r.id.is_empty()));
        // A fork's memory of a chat: it is never at work for the fork, whatever it was doing.
        assert!(p.elsewhere.is_some());
        let mine = ChatPresence { state: Some("running".into()), ..Default::default() };
        let memory = ChatPresence { elsewhere: Some("x".into()), ..mine.clone() };
        assert!(mine.at_work() && !memory.at_work());
        // A field written otherwise costs that field, not the chat's row.
        let odd: Execution = serde_json::from_value(json!({ "id": "c", "kind": "agent", "chat": { "id": "c", "spent": "lots", "failure": 5, "notes": "two", "state": "failed" } })).unwrap();
        let chat = odd.chat.unwrap();
        assert_eq!((chat.spent, chat.failure, chat.notes, chat.state.as_deref()), (None, None, None, Some("failed")));
    }
}

#[cfg(test)]
mod latest_tests {
    use super::*;

    #[test]
    fn each_started_chat_s_latest_row_is_indexed_once() {
        let row = |id: &str, order: u64, chat: &str| -> Item {
            serde_json::from_value(serde_json::json!({ "id": id, "conversationId": "c", "runId": "r", "order": order, "kind": "tool", "status": "completed", "text": "", "title": "", "provider": "claude", "seq": order,
                "activity": { "kind": "agent", "agentId": chat, "chat": { "id": chat } } }))
            .unwrap()
        };
        let items = [row("a", 1, "x"), row("b", 4, "y"), row("c", 7, "x"), row("d", 2, "y")];
        let latest = latest_delegations(items.iter());
        assert_eq!(latest.get("x"), Some(&7));
        assert_eq!(latest.get("y"), Some(&4));
        assert_eq!(latest.len(), 2);
    }
}

#[cfg(test)]
mod voice_card_tests {
    use super::*;

    /// The reviewer's case: a Claude voice call (no native turn) → a tool → a card → the final
    /// answer. The pages draw ONE fold (the run is the voice's one request) with the band after
    /// it; the expected rows are what packages/client/src/work-log.ts answers for this journal.
    #[test]
    fn a_voice_run_split_by_a_card_keeps_one_fold() {
        let journal: serde_json::Value = serde_json::from_str(r#"{"items": [{"id": "u", "kind": "user", "runId": "r", "conversationId": "c", "text": "Leggi il diario e dimmi cosa trovi.", "title": "", "status": "completed", "provider": "claude", "length": 34, "order": 1, "seq": 1, "createdAt": 1793613601000, "voice": true}, {"id": "t", "kind": "tool", "runId": "r", "conversationId": "c", "text": "", "title": "t", "status": "completed", "provider": "claude", "length": 0, "order": 2, "seq": 2, "createdAt": 1793613602000, "activity": {"kind": "command", "command": "ls"}}, {"id": "m", "kind": "user", "runId": "r", "conversationId": "c", "text": "Nota: fatto.", "title": "Revisore", "status": "completed", "provider": "claude", "length": 12, "order": 3, "seq": 3, "createdAt": 1793613603000, "botMessage": {"direction": "in", "peers": ["child"], "text": "Nota: fatto.", "hop": 0, "kind": "note"}}, {"id": "a", "kind": "assistant", "runId": "r", "conversationId": "c", "text": "Ecco cosa ho trovato.", "title": "", "status": "completed", "provider": "claude", "length": 21, "order": 4, "seq": 4, "createdAt": 1793613604000, "responsePhase": "final"}], "turns": [{"id": "t-r", "conversationId": "c", "runId": "r", "selection": {"provider": "claude", "model": "", "effort": "", "fast": false}, "effectiveModel": null, "workspace": "/w", "providerInstanceId": "claude:default", "sessionBindingId": null, "sessionGeneration": null, "status": "completed", "startedAt": 1793613600000, "endedAt": 1793613660000, "startSeq": 1, "endSeq": 4, "native": {}, "checkpoint": null, "legacy": false}], "now": 1793613700000}"#).unwrap();
        let items: Vec<Item> = serde_json::from_value(journal["items"].clone()).unwrap();
        let turns: Vec<Turn> = serde_json::from_value(journal["turns"].clone()).unwrap();
        let turns: HashMap<String, Turn> = turns.into_iter().map(|t| (t.run_id.clone(), t)).collect();
        let refs: Vec<&Item> = items.iter().collect();
        let rows = serde_json::to_value(transcript_rows(&refs, &turns, journal["now"].as_f64().unwrap())).unwrap();
        let expected: serde_json::Value = serde_json::from_str(r#"[{"type":"user","id":"u"},{"type":"work","id":"work:r:voice:u","runId":"r","continuation":false,"hasRunWork":true,"entries":[{"id":"t","ids":["t"],"approvals":{}},{"id":"a","ids":["a"],"approvals":{}}],"tail":[],"voice":{"state":"done","since":1793613602000.0,"until":1793613604000.0}},{"type":"messages","id":"messages:m","runId":"r","direction":"in","ids":["m"]}]"#).unwrap();
        assert_eq!(rows, expected);
    }
}

#[cfg(test)]
mod call_tests {
    use super::*;
    use serde_json::json;

    /// Voce & Chiamate 3.5 (`botItems`): on a Bot's chat, the person's spoken words and the
    /// voice's are the call card's, not the timeline's; typed messages, the Bot's answers, its
    /// permissions and the card itself stay.
    #[test]
    fn a_bots_timeline_leaves_out_what_was_spoken_in_its_calls() {
        let at = |id: &str, kind: &str, extra: serde_json::Value| {
            let mut v = json!({ "id": id, "conversationId": "b", "runId": "r", "kind": kind, "status": "completed", "title": "", "text": id, "provider": "claude" });
            v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            item(v)
        };
        let spoken = at("spoken", "user", json!({ "voice": true }));
        let delegated = at("delegated", "user", json!({ "voiceCallId": "k" }));
        let voice = at("voice", "assistant", json!({ "voice": true }));
        let typed = at("typed", "user", json!({}));
        let answer = at("answer", "assistant", json!({ "responsePhase": "final" }));
        let tool = at("tool", "tool", json!({ "voice": true }));
        let card = at("card", "notice", json!({ "call": { "callId": "k", "status": "ended", "durationMs": 1 } }));
        let all = [&spoken, &delegated, &voice, &typed, &answer, &tool, &card];
        let kept: Vec<&str> = bot_items(&all).iter().map(|i| i.id.as_str()).collect();
        assert_eq!(kept, ["typed", "answer", "tool", "card"]);
        assert!(!spoken_in_call(&at("empty", "user", json!({ "voiceCallId": "" }))));
    }

    fn item(v: serde_json::Value) -> Item {
        serde_json::from_value(v).unwrap()
    }

    /// Voce & Chiamate 3.5 (work-log.ts): a call's card stands in a row of its own, after the
    /// run's work, never folded into it; its body is the Call Summary Pill.
    #[test]
    fn a_calls_card_stands_in_a_row_of_its_own() {
        let tool = item(json!({ "id": "t", "conversationId": "c", "runId": "r", "order": 1, "seq": 1, "kind": "tool", "status": "completed", "title": "Read", "provider": "claude" }));
        let card = item(json!({ "id": "n", "conversationId": "c", "runId": "r", "order": 2, "seq": 2, "kind": "notice", "status": "completed", "title": "Chiamata", "provider": "claude",
            "call": { "callId": "k", "kind": "linked", "status": "ended", "summaryStatus": "ready", "summary": "Fatto.", "durationMs": 1000 } }));
        let rows = transcript_rows(&[&tool, &card], &HashMap::new(), 10.);
        let own = rows.iter().find_map(|row| match row {
            TranscriptRow::Work(w) if w.id == "work:r:say:n" => Some(w),
            _ => None,
        });
        let own = own.expect("its own row");
        assert!(own.entries.is_empty() && own.tail.iter().any(|e| e.id == "n"));
        assert_eq!(crate::disclosure::work_item_shape(&card, false, cadrega_core_client::TranscriptView::Reasoning, false).body, crate::disclosure::ItemBody::Call);
        // A notice without a card is a notice, as before.
        let plain = item(json!({ "id": "p", "conversationId": "c", "runId": "r", "kind": "notice", "status": "completed", "title": "x", "provider": "claude" }));
        assert_eq!(crate::disclosure::work_item_shape(&plain, false, cadrega_core_client::TranscriptView::Reasoning, false).body, crate::disclosure::ItemBody::Notice);
    }
}
