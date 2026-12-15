//! The three ways a chat's turns are drawn (⌃O: Compatta, Ragionamento, Dettagliata) and how the
//! choice is kept: packages/client/src/transcript-view.ts, and the renderer's transcriptView.ts
//! (the offer to make a view the default, and the offers turned down).
//!
//! Settings hold the default; a chat's own menu changes only that chat, and a chat whose choice
//! is the default keeps no entry. At most 300 chats keep one; past that the oldest choices go,
//! in the order JavaScript gives an object's keys: integer-like keys first, ascending, then the
//! others as they were put in. A chat id is a UUID, but the rule is followed all the same.
use cadrega_core_client::{Appearance, TranscriptView};
use indexmap::IndexMap;
use serde_json::Value;

pub const TRANSCRIPT_VIEWS: [TranscriptView; 3] = [TranscriptView::Compact, TranscriptView::Reasoning, TranscriptView::Detailed];
/** Chats remembered with a view of their own; the oldest choices go first. */
pub const MAX_CHAT_VIEWS: usize = 300;

/// The views' names, in the chat menu's Italian.
pub fn label(view: TranscriptView) -> &'static str {
    match view {
        TranscriptView::Compact => cadrega_i18n::t("shell.header.compact"),
        TranscriptView::Reasoning => cadrega_i18n::t("shell.header.reasoning"),
        TranscriptView::Detailed => cadrega_i18n::t("shell.header.detailed"),
    }
}

pub fn name(view: TranscriptView) -> &'static str {
    match view {
        TranscriptView::Compact => "compact",
        TranscriptView::Reasoning => "reasoning",
        TranscriptView::Detailed => "detailed",
    }
}

/// The view a chat opens in: its own, or the default.
pub fn view_of(appearance: &Appearance, conversation_id: Option<&str>) -> TranscriptView {
    conversation_id.filter(|id| !id.is_empty()).and_then(|id| appearance.transcript_views.get(id).copied()).unwrap_or(appearance.transcript_view)
}

pub fn next_view(view: TranscriptView) -> TranscriptView {
    let at = TRANSCRIPT_VIEWS.iter().position(|v| *v == view).unwrap_or(TRANSCRIPT_VIEWS.len() - 1);
    TRANSCRIPT_VIEWS[(at + 1) % TRANSCRIPT_VIEWS.len()]
}

/// An array index, which JavaScript lists before an object's other keys: "0", "17", not "017".
fn array_index(key: &str) -> Option<u64> {
    if key.is_empty() || !key.bytes().all(|b| b.is_ascii_digit()) || (key.len() > 1 && key.starts_with('0')) || key.len() > 10 {
        return None;
    }
    key.parse::<u64>().ok().filter(|n| *n < u32::MAX as u64)
}

/// The map in the order `Object.keys` gives.
pub fn js_order<V>(map: IndexMap<String, V>) -> IndexMap<String, V> {
    let mut indexed: Vec<(u64, String, V)> = Vec::new();
    let mut rest: Vec<(String, V)> = Vec::new();
    for (k, v) in map {
        match array_index(&k) {
            Some(n) => indexed.push((n, k, v)),
            None => rest.push((k, v)),
        }
    }
    indexed.sort_by_key(|(n, _, _)| *n);
    indexed.into_iter().map(|(_, k, v)| (k, v)).chain(rest).collect()
}

/// One chat's choice. The default needs no entry: the chat follows it again.
pub fn with_chat_view(appearance: &Appearance, conversation_id: &str, view: TranscriptView) -> IndexMap<String, TranscriptView> {
    let mut views = js_order(appearance.transcript_views.clone());
    views.shift_remove(conversation_id);
    if view != appearance.transcript_view {
        views.insert(conversation_id.to_owned(), view);
    }
    let mut views = js_order(views);
    let over = views.len().saturating_sub(MAX_CHAT_VIEWS);
    views.drain(..over);
    views
}

/// A new default. Chats that had picked that same view now simply follow it.
pub fn with_default_view(appearance: &Appearance, view: TranscriptView) -> (TranscriptView, IndexMap<String, TranscriptView>) {
    let views = js_order(appearance.transcript_views.clone()).into_iter().filter(|(_, v)| *v != view).collect();
    (view, views)
}

/// Claude's nudge: the view just picked is not the default and more than one chat has it now.
/// A view whose offer was turned down is not offered again.
pub fn nudge_for(appearance: &Appearance, picked: TranscriptView, declined: &[Value]) -> Option<TranscriptView> {
    if picked == appearance.transcript_view || declined.iter().any(|v| v.as_str() == Some(name(picked))) {
        return None;
    }
    let chats = appearance.transcript_views.values().filter(|v| **v == picked).count();
    (chats >= 2).then_some(picked)
}

/// The offers turned down, as the page keeps them in `localStorage`: whatever list was written
/// (its members are not checked, as in the TypeScript), or nothing usable.
pub fn read_declined(stored: Option<&str>) -> Vec<Value> {
    match serde_json::from_str::<Value>(stored.unwrap_or("[]")) {
        Ok(Value::Array(list)) => list,
        _ => Vec::new(),
    }
}

/// What the chat's menu, ⌃O, Settings and the offer do, as the renderer's transcriptView.ts
/// does them: the appearance changed, the offer on screen, the offers turned down kept.
#[derive(Debug, Clone, PartialEq)]
pub struct Views {
    pub appearance: Appearance,
    /// The offer on screen, if any: the view to make the default.
    pub nudge: Option<TranscriptView>,
    /// `localStorage["cadrega.transcriptView.declined"]`, as written.
    pub stored: Option<String>,
}

impl Views {
    fn declined(&self) -> Vec<Value> {
        read_declined(self.stored.as_deref())
    }

    /// A chat's view picked from its menu.
    pub fn choose_chat(&mut self, conversation_id: &str, view: TranscriptView) {
        let declined = self.declined();
        self.appearance.transcript_views = with_chat_view(&self.appearance, conversation_id, view);
        self.nudge = nudge_for(&self.appearance, view, &declined);
    }

    /// ⌃O: the chat moves to the next view.
    pub fn cycle_chat(&mut self, conversation_id: &str) {
        let next = next_view(view_of(&self.appearance, Some(conversation_id)));
        self.choose_chat(conversation_id, next);
    }

    /// A new default, from Settings or the offer.
    pub fn choose_default(&mut self, view: TranscriptView) {
        let (default, views) = with_default_view(&self.appearance, view);
        self.appearance.transcript_view = default;
        self.appearance.transcript_views = views;
        self.nudge = None;
    }

    /// The offer turned down: that view is not offered again.
    pub fn decline(&mut self, view: TranscriptView) {
        let mut list = self.declined();
        if !list.iter().any(|v| v.as_str() == Some(name(view))) {
            list.push(Value::from(name(view)));
            self.stored = Some(Value::Array(list).to_string());
        }
        self.nudge = None;
    }
}
