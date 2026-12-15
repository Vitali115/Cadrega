//! A chat's data for the native timeline: the web client's timeline window (crates/transcript's
//! `Timeline`, the reducer checked against packages/client) with what it asks of the core and
//! the rows `transcriptRows` makes of it. No GPUI here: the view sends the requests this
//! gives and hands back their answers, routes the event stream's pushes to the chat in front,
//! and calls `frame` once a display frame, as the web client drains in `requestAnimationFrame`.
use cadrega_core_client::{Approval, Event, Item, Push, RunActivity, Turn};
use cadrega_transcript::disclosure::{RowPlace, row_places};
use cadrega_transcript::timeline::{Command, Request, Timeline};
use cadrega_transcript::{TranscriptRow, bot_items, transcript_rows};
use serde_json::Value;
use std::collections::HashMap;

/// What a request to the core is, once its `method` is taken out: the call to make.
pub fn call_of(command: &Command) -> Option<(String, Value)> {
    if matches!(command, Command::Watch { .. }) {
        return None;
    }
    let mut json = command.to_json();
    let method = json.get("method").and_then(Value::as_str).unwrap_or_default().to_owned();
    if let Some(object) = json.as_object_mut() {
        object.remove("method");
    }
    Some((method, json))
}

/// A window as its rows were made from it: its layout clock, how many records, the first and
/// the last.
type MadeFrom = (u64, usize, Option<String>, Option<String>);

/// Whether the rows were made from this window: compared where it is, nothing cloned (a
/// frame asks it of every chat it steps, and the window rarely changes).
fn made_from_window(made: Option<&MadeFrom>, layout: u64, ids: &[String]) -> bool {
    made.is_some_and(|(l, len, first, last)| {
        *l == layout && *len == ids.len() && first.as_deref() == ids.first().map(String::as_str) && last.as_deref() == ids.last().map(String::as_str)
    })
}

pub struct Feed {
    pub id: String,
    pub timeline: Timeline,
    pub rows: Vec<TranscriptRow>,
    pub unreadable: Option<(String, String)>,
    pub places: Vec<Option<RowPlace>>,
    /// The selected chat's latest record on this connection. A record can also end its run.
    published_run: Option<(Option<String>, RunActivity)>,
    /// What the rows were made from: the window's layout clock and its records.
    made_from: Option<MadeFrom>,
    /// Moves whenever the rows are made again.
    pub rows_revision: u64,
    /// The latest delegation row of each started chat, made with the rows (§6 l).
    pub latest_sent: HashMap<String, u64>,
    /// When it last came in front, or was read, for the budget.
    pub touched: f64,
    /// Voce & Chiamate 3.5: the chat is a Bot's (its record says so): what was spoken in its
    /// calls is left out of its rows (`bot_items`), the call's card holds it.
    bot: bool,
}

impl Feed {
    pub fn new(id: &str, client_id: &str) -> Feed {
        Feed { id: id.to_owned(), timeline: Timeline::new(Some(client_id.to_owned())), rows: Vec::new(), unreadable: None, published_run: None, places: Vec::new(), made_from: None, rows_revision: 0, latest_sent: HashMap::new(), touched: 0., bot: false }
    }

    /// A chat's window held apart (`Timeline::warm_window`): its rows, for laying it out ahead.
    pub fn from_window(id: &str, timeline: Timeline, now: f64) -> Feed {
        let mut feed = Feed { id: id.to_owned(), timeline, rows: Vec::new(), unreadable: None, published_run: None, places: Vec::new(), made_from: None, rows_revision: 0, latest_sent: HashMap::new(), touched: now, bot: false };
        feed.frame(now, None);
        feed
    }

    pub fn read_result(&mut self, target: Option<&str>, method: &str, error: Option<String>, success: bool) {
        if target != Some(self.id.as_str()) { return; }
        if let Some(message) = error {
            self.unreadable = Some((method.to_owned(), message));
        } else if success && self.unreadable.as_ref().is_some_and(|(source, _)| source == method) {
            self.unreadable = None;
        }
    }

    /// In front: the chat is read again (the same chat keeps its window on screen until its
    /// latest page replaces it), as a chat surface does when it is shown again.
    pub fn select(&mut self) {
        let id = self.id.clone();
        self.clear_record();
        self.timeline.select(&id);
    }

    pub fn clear_record(&mut self) {
        self.published_run = None;
    }

    pub fn decoration_rests(&self, fallback: RunActivity, approvals: &[Approval]) -> bool {
        let Some((run, activity)) = &self.published_run else { return fallback.rests() };
        activity.rests() || approvals.iter().any(|a| a.conversation_id == self.id && Some(&a.run_id) == run.as_ref())
    }

    /// On either Computer the selected chat's own stream publishes its record before the
    /// work that woke it. Every journal packet then takes the ordinary path to a frame.
    pub fn push(&mut self, push: Push) {
        match &push {
            Push::Events(events) => {
                for event in events {
                    if let Event::Conversation(row) = &event.event && row.id == self.timeline.selected() {
                        self.published_run = Some((row.run_id.clone(), row.run_activity()));
                        self.set_bot(row.bot.is_some());
                    }
                }
            }
            Push::Reset => self.clear_record(),
            _ => {}
        }
        self.timeline.push(push);
    }

    /// Whether the chat is a Bot's: its rows are made again when that changes.
    pub fn set_bot(&mut self, bot: bool) {
        if bot != self.bot {
            self.bot = bot;
            self.made_from = None;
        }
    }

    pub fn item(&self, id: &str) -> Option<&Item> {
        self.timeline.items.get(id)
    }

    pub fn turn(&self, run: &str) -> Option<&Turn> {
        self.timeline.turns.get(run)
    }

    /// Whether a turn of the window is running.
    pub fn streaming(&self) -> bool {
        self.timeline.turns.values().any(|t| t.status == cadrega_core_client::TurnStatus::Running)
    }

    /// One frame: what was pushed is applied, and the rows made again if the window's shape
    /// changed (text growing never changes it). Answers whether the rows changed.
    pub fn frame(&mut self, now: f64, run: Option<&str>) -> bool {
        self.timeline.drain();
        let t = &self.timeline;
        if made_from_window(self.made_from.as_ref(), t.layout, &t.ids) {
            return false;
        }
        self.made_from = Some((t.layout, t.ids.len(), t.ids.first().cloned(), t.ids.last().cloned()));
        let items = t.records();
        // A Bot's chat: what was spoken in its calls is its call card's (`botItems`).
        let items = if self.bot { bot_items(&items) } else { items };
        let turns: HashMap<String, Turn> = t.turns.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
        self.rows = transcript_rows(&items, &turns, now);
        self.latest_sent = cadrega_transcript::latest_delegations(items.iter().copied());
        self.places = row_places(&self.rows, &t.cut.iter().map(|(k, v)| (k.clone(), *v)).collect(), t.live, run);
        self.rows_revision += 1;
        true
    }

    pub fn take_requests(&mut self) -> Vec<Request> {
        self.timeline.take_requests()
    }

    /// The bytes it holds: the records' text and parts, roughly.
    pub fn bytes(&self) -> usize {
        self.timeline.items.values().map(|i| i.text.len() + i.parts.as_ref().map_or(0, |p| p.iter().map(|p| p.text.len() + 64).sum()) + 512).sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calls_are_the_commands_without_their_method() {
        let (method, params) = call_of(&Command::Page { conversation: "c".into(), scope: "root".into(), before: Some(7), after: None }).unwrap();
        assert_eq!(method, "timeline.page");
        assert_eq!(params["conversationId"], "c");
        assert_eq!(params["before"], 7);
        assert!(params.get("method").is_none());
        assert!(call_of(&Command::Watch { conversation: "c".into() }).is_none());
    }

    #[test]
    fn an_empty_feed_makes_its_rows_once() {
        let mut feed = Feed::new("chat", "window");
        assert!(feed.frame(0., None), "the first frame makes them");
        let revision = feed.rows_revision;
        assert!(!feed.frame(1., None), "nothing changed");
        assert_eq!(feed.rows_revision, revision);
    }

    /// Voce & Chiamate 3.5: learning the chat is a Bot's (or no longer is) makes its rows again,
    /// what was spoken in its calls left to their cards (`bot_items`).
    #[test]
    fn a_bots_chat_makes_its_rows_again_without_what_was_spoken() {
        let mut feed = Feed::new("chat", "window");
        assert!(feed.frame(0., None));
        feed.set_bot(false);
        assert!(!feed.frame(1., None), "nothing changed");
        feed.set_bot(true);
        assert!(feed.frame(2., None), "made again as a Bot's");
        feed.set_bot(true);
        assert!(!feed.frame(3., None));
    }

    #[test]
    fn the_window_is_compared_by_its_clock_length_and_ends() {
        let ids = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let made = |layout: u64, v: &[String]| (layout, v.len(), v.first().cloned(), v.last().cloned());
        // Empty.
        assert!(!made_from_window(None, 0, &[]));
        assert!(made_from_window(Some(&made(0, &[])), 0, &[]));
        // Unchanged.
        let window = ids(&["a", "b", "c"]);
        let from = made(4, &window);
        assert!(made_from_window(Some(&from), 4, &window));
        // Each of the four, changed alone.
        assert!(!made_from_window(Some(&from), 5, &window), "the layout clock");
        assert!(!made_from_window(Some(&from), 4, &ids(&["a", "b", "x", "c"])), "the length");
        assert!(!made_from_window(Some(&from), 4, &ids(&["x", "b", "c"])), "the first");
        assert!(!made_from_window(Some(&from), 4, &ids(&["a", "b", "x"])), "the last, same length");
        // A record replaced in the middle is the layout clock's to say.
        assert!(made_from_window(Some(&from), 4, &ids(&["a", "x", "c"])));
    }
}

#[cfg(test)]
mod archive_read_tests {
    use super::Feed;

    #[test]
    fn a_row_notice_belongs_to_the_page_that_requested_it() {
        let mut feed = Feed::new("chat", "window");
        feed.read_result(Some("chat"), "history", Some("riga danneggiata".into()), false);
        feed.read_result(Some("other"), "history", None, true);
        feed.read_result(Some("chat"), "executions.list", None, true);
        assert_eq!(feed.unreadable.as_ref().unwrap().1, "riga danneggiata");
        feed.read_result(Some("chat"), "history", None, true);
        assert!(feed.unreadable.is_none());
    }
}
