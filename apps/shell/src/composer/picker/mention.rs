//! «@» in the field: the chats to attach, filtered by what follows the «@» (the editor's
//! `MentionQuery`). The web build attaches a chat only by dropping it; the native field also
//! offers them as it is typed, with the same rules (chatReferences.ts `judgeChatDrop`): at most
//! eight, never the chat itself, the same chat once. A choice replaces «@query» with the chip.
use super::super::editor::MentionSpan;
use super::super::keys::{KeyOutcome, PickerKey, step};
use cadrega_core_client::composer::ChatReference;

/// A chat the popup can offer.
#[derive(Clone, Debug, PartialEq)]
pub struct MentionCandidate {
    pub reference: ChatReference,
    /// Its project, or where it runs: the row's second line.
    pub detail: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct MentionCommit {
    /// The «@query» to take out of the field (UTF-8 bytes).
    pub span: MentionSpan,
    pub reference: ChatReference,
}

pub const MAX_CHATS: usize = 8;
pub const MAX_ROWS: usize = 8;
pub fn full_label() -> &'static str { cadrega_i18n::t("shell.composer.youCanAttachUpTo") }
pub fn empty_label() -> &'static str { cadrega_i18n::t("shell.composer.noChatsFound") }

#[derive(Clone, Debug, PartialEq)]
pub struct MentionState {
    pub span: MentionSpan,
    pub rows: Vec<MentionCandidate>,
    pub highlight: Option<usize>,
    /// Why nothing can be attached now.
    pub notice: Option<&'static str>,
}

/// ChatMention's label: the title, and the Computer for another Computer's chat.
pub fn label(r: &ChatReference) -> String {
    match &r.computer {
        Some(c) => format!("{} · {}", r.title, c.name),
        None => r.title.clone(),
    }
}

fn same(a: &ChatReference, b: &ChatReference) -> bool {
    a.id == b.id && a.computer.as_ref().map(|c| &c.pin) == b.computer.as_ref().map(|c| &c.pin)
}

impl MentionState {
    /// The rows for `span.query` among `all`, leaving out this chat (`own`) and those attached.
    pub fn new(span: MentionSpan, all: &[MentionCandidate], attached: &[ChatReference], own: Option<&str>) -> Self {
        let notice = (attached.len() >= MAX_CHATS).then_some(full_label());
        let query = span.query.to_lowercase();
        let mut scored: Vec<(usize, usize, &MentionCandidate)> = all
            .iter()
            .enumerate()
            .filter(|(_, c)| c.reference.computer.is_some() || Some(c.reference.id.as_str()) != own)
            .filter(|(_, c)| !attached.iter().any(|a| same(a, &c.reference)))
            .filter_map(|(i, c)| {
                let title = label(&c.reference).to_lowercase();
                if query.is_empty() {
                    return Some((0, i, c));
                }
                // Prefix of the title first, then of a word, then anywhere.
                if title.starts_with(&query) {
                    Some((0, i, c))
                } else if title.split_whitespace().any(|w| w.starts_with(&query)) {
                    Some((1, i, c))
                } else if title.contains(&query) {
                    Some((2, i, c))
                } else {
                    None
                }
            })
            .collect();
        scored.sort_by_key(|(rank, i, _)| (*rank, *i));
        let rows: Vec<MentionCandidate> = if notice.is_some() { Vec::new() } else { scored.into_iter().take(MAX_ROWS).map(|(_, _, c)| c.clone()).collect() };
        let highlight = (!rows.is_empty()).then_some(0);
        MentionState { span, rows, highlight, notice }
    }

    pub fn commit(&self, i: usize) -> Option<MentionCommit> {
        self.rows.get(i).map(|c| MentionCommit { span: self.span.clone(), reference: c.reference.clone() })
    }

    /// The field keeps the keyboard: only the keys that move or choose are the popup's.
    pub fn handle_key(&mut self, key: &PickerKey) -> KeyOutcome<MentionCommit> {
        let enabled = vec![true; self.rows.len()];
        match key {
            PickerKey::Escape => KeyOutcome::Close,
            PickerKey::Down if !self.rows.is_empty() => {
                self.highlight = step(&enabled, self.highlight, 1, true);
                KeyOutcome::Handled
            }
            PickerKey::Up if !self.rows.is_empty() => {
                self.highlight = step(&enabled, self.highlight, -1, true);
                KeyOutcome::Handled
            }
            PickerKey::Enter | PickerKey::Tab => match self.highlight.and_then(|i| self.commit(i)) {
                Some(c) => KeyOutcome::Commit(c),
                // Nothing to choose: ↵ goes on to the field (a send), Tab is the field's.
                None => KeyOutcome::Ignored,
            },
            _ => KeyOutcome::Ignored,
        }
    }
}
