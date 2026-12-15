//! The Bots, wherever they are shown: the rail's squares, the sidebar's tiles and rows.
use crate::format::provider_label;
use crate::preview::preview_text;
use cadrega_core_client::{Conversation, RunState};

/// The Bots in the order they are shown: the pinned ones (tiles in the sidebar, first in the
/// rail), most recently pinned last, then the others in the chats' order (newest first).
/// Deleted Bots are only in Settings (`orderedBots` in bots/botOrder.ts).
pub fn ordered_bots<'a>(conversations: &'a [Conversation], pinned: &[String]) -> (Vec<&'a Conversation>, Vec<&'a Conversation>) {
    let bots: Vec<&Conversation> = conversations.iter().filter(|c| c.bot.is_some() && c.bot_deleted_at.unwrap_or(0.) == 0.).collect();
    let tiles = pinned.iter().rev().filter_map(|id| bots.iter().find(|c| c.id == *id).copied()).collect();
    let rows = bots.into_iter().filter(|c| !pinned.contains(&c.id)).collect();
    (tiles, rows)
}

/// A Bot said something since the person last read it, and it is not the one open.
pub fn bot_unread(c: &Conversation, selected: &str) -> bool {
    c.id != selected && c.unseen()
}

/// A Bot's second line (and its card's): what it last said, by whom in a group; before
/// that, its label. A group that has said nothing has its name alone (`botStatus`).
pub fn bot_status(c: &Conversation, all: &[Conversation]) -> String {
    if let Some(preview) = &c.preview {
        let author = preview.author.as_deref().and_then(|id| all.iter().find(|x| x.id == id)).and_then(|x| x.bot.as_ref()).map(|b| b.name.as_str());
        return match author {
            Some(name) if !name.is_empty() => format!("{name}: {}", preview_text(&preview.text)),
            _ => preview_text(&preview.text),
        };
    }
    if c.group.is_some() {
        return String::new();
    }
    if c.state == RunState::Approval {
        return cadrega_i18n::t("shell.sidebar.botWaiting").into();
    }
    match c.bot.as_ref().map(|b| b.label.as_str()) {
        Some(label) if !label.is_empty() => label.to_string(),
        _ => provider_label(c.provider).to_string(),
    }
}
