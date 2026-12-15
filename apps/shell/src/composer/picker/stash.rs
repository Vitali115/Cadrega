//! The Notes (StashPanel.tsx): what ⌘S put aside, newest first, shared by every chat of this
//! Mac. A row restores into the draft, «Archive» puts it away, ⌥↑/⌥↓ move it; a row under the
//! pointer shows the whole note in a card beside the list. On another Computer's chat the
//! notes are the host Mac's: the panel says so instead of listing.
use super::super::keys::{KeyOutcome, PickerKey, step};
use super::super::state::ComposerSnapshot;
use crate::motion::Rect;
use cadrega_core_client::composer::{Attachment, StashEntry};
use std::collections::HashSet;

#[derive(Clone, Debug, PartialEq)]
pub enum StashCommit {
    /// Restore the entry into the draft, leaving out the attachments no longer on disk.
    Restore { id: String, missing: HashSet<String> },
    Archive(String),
    /// Move the entry from one place to another (the store's `ReorderStash`).
    Move { from: usize, to: usize },
}

#[derive(Clone, Debug)]
pub struct StashPanelState {
    pub entries: Vec<StashEntry>,
    pub highlight: Option<usize>,
    /// Attachments whose file could not be read (a tile that failed to load).
    pub missing: HashSet<String>,
    /// Another Computer's chat: the panel explains instead of listing.
    pub unavailable: Option<String>,
    pub loading: bool,
}

#[cfg(test)]
pub const TITLE: &str = "Notes";
pub fn title() -> &'static str { cadrega_i18n::t("shell.composer.notes") }
#[cfg(test)]
pub const EMPTY: &str = "Non hai ancora salvato nulla. Premi ⌘S nel composer per mettere da parte una nota.";
pub fn empty_label() -> &'static str { cadrega_i18n::t("shell.composer.noSavedNotesYetPress") }
#[cfg(test)]
pub const PAIRED: &str = "Le note sono disponibili sul Mac che ospita la chat";
pub fn paired_label() -> &'static str { cadrega_i18n::t("shell.composer.notesAreAvailableOnThe") }
pub fn no_text() -> &'static str { cadrega_i18n::t("shell.composer.noText") }

/// The button's words under the pointer: «Notes» with none, else how many.
pub fn count_words(count: usize) -> String {
    match count {
        0 => title().into(),
        1 => cadrega_i18n::t("shell.composer.1Note").into(),
        n => cadrega_i18n::tf("shell.composer.noteCount", &[("n", &(n).to_string())]),
    }
}

/// Tiles a row shows before the rest collapse into «+N» (StashPanel.tsx `ROW_TILES`).
pub const ROW_TILES: usize = 2;
/// The first notes whose rows' thumbnails are read as the Notes open; the rows in sight and
/// the note under the pointer are read as they come.
pub const THUMB_ROWS: usize = 25;
/// The rows in sight at most (366 px of 34 px rows), for their thumbnails.
pub const SIGHT_ROWS: usize = 12;

/// The hover card (StashPanel.tsx): how long the pointer rests on a row before it opens, and
/// how long after the pointer left the rows and the card it closes.
pub const PREVIEW_OPEN_MS: u64 = 380;
pub const PREVIEW_CLOSE_MS: u64 = 120;
/// Its distance from the list, and from the window's edges.
pub const PREVIEW_GAP: f32 = 8.;
pub const PREVIEW_MARGIN: f32 = 12.;
pub const PREVIEW_WIDTH: f32 = 432.;
pub const PREVIEW_MAX_HEIGHT: f32 = 624.;
/// `.stash-preview`: its padding, the text's line, the tiles and what parts them.
pub const PREVIEW_PAD: (f32, f32, f32) = (16., 14., 16.);
pub const PREVIEW_LINE: f32 = 28.;
pub const PREVIEW_TILE: f32 = 115.;
pub const PREVIEW_TILE_GAP: f32 = 7.;
/// Between the text and the tiles: the grid's 12 px gap, the rule, the tiles' 12 px above.
pub const PREVIEW_MEDIA_GAP: f32 = 12. + 1. + 12.;

/// The card's width in a window `viewport_w` wide.
pub fn preview_width(viewport_w: f32) -> f32 {
    PREVIEW_WIDTH.min((viewport_w - 2. * PREVIEW_MARGIN).max(240.))
}

/// The tallest the card is in a window `viewport_h` tall; taller, it scrolls inside.
pub fn preview_max_height(viewport_h: f32) -> f32 {
    PREVIEW_MAX_HEIGHT.min((viewport_h - 2. * PREVIEW_MARGIN).max(160.))
}

/// The card's height for a text of `lines` lines and `tiles` attachments at `width`, its
/// border (`inset` a side) included, before the window's room bounds it.
pub fn preview_height(lines: usize, tiles: usize, width: f32, inset: f32) -> f32 {
    let inner = width - 2. * inset - 2. * PREVIEW_PAD.0;
    let per_row = (((inner + PREVIEW_TILE_GAP) / (PREVIEW_TILE + PREVIEW_TILE_GAP)).floor() as usize).max(1);
    let rows = tiles.div_ceil(per_row);
    let media = if rows == 0 { 0. } else { PREVIEW_MEDIA_GAP + rows as f32 * PREVIEW_TILE + (rows - 1) as f32 * PREVIEW_TILE_GAP };
    2. * inset + PREVIEW_PAD.1 + lines.max(1) as f32 * PREVIEW_LINE + media + PREVIEW_PAD.2
}

/// Where the card goes beside the list `notes`, in the window's coordinates, and whether it
/// stands on the list's left: 8 px to its left; to its right when the left has no room and
/// the right has; level with the list's top, or with its bottom when the card is the taller;
/// held 12 px inside the window.
pub fn preview_place(notes: Rect, height: f32, viewport: (f32, f32)) -> (Rect, bool) {
    let width = preview_width(viewport.0);
    let height = height.min(preview_max_height(viewport.1));
    let beside = notes.x - PREVIEW_GAP - width;
    let flipped = notes.x + notes.w + PREVIEW_GAP;
    let left = beside >= PREVIEW_MARGIN || flipped + width + PREVIEW_MARGIN > viewport.0;
    let x = if left { beside } else { flipped };
    let x = x.min(viewport.0 - width - PREVIEW_MARGIN).max(PREVIEW_MARGIN);
    let y = if height <= notes.h { notes.y } else { notes.y + notes.h - height };
    let y = y.min(viewport.1 - height - PREVIEW_MARGIN).max(PREVIEW_MARGIN);
    (Rect { x: x.round(), y: y.round(), w: width, h: height }, left)
}

/// The shadow's room round the card's window (`popover::CARD_PAD`), no wider than the gap on
/// the side that faces the list: the card's window never lies over the list's rows, which
/// keep the pointer to their edge.
pub fn preview_pad(left: bool) -> [f32; 4] {
    let mut pad = crate::popover::CARD_PAD;
    pad[if left { 2 } else { 0 }] = PREVIEW_GAP;
    pad
}

impl StashPanelState {
    pub fn new(snapshot: &ComposerSnapshot, paired: bool) -> Self {
        let mut s = StashPanelState { entries: Vec::new(), highlight: None, missing: HashSet::new(), unavailable: None, loading: false };
        s.sync(snapshot, paired);
        s
    }

    pub fn sync(&mut self, snapshot: &ComposerSnapshot, paired: bool) {
        self.unavailable = paired.then(|| paired_label().to_string());
        self.loading = !paired && snapshot.stash.is_none();
        let ids: Vec<String> = self.entries.iter().map(|e| e.id.clone()).collect();
        let held = self.highlight.and_then(|i| ids.get(i)).cloned();
        self.entries = if paired { Vec::new() } else { snapshot.stash.as_ref().map(|s| s.entries.clone()).unwrap_or_default() };
        // The highlight follows its entry when the list changes under it.
        self.highlight = held.and_then(|id| self.entries.iter().position(|e| e.id == id)).or_else(|| self.highlight.filter(|i| *i < self.entries.len()));
    }

    pub fn count(&self) -> usize {
        self.entries.len()
    }

    pub fn restore(&self, i: usize) -> Option<StashCommit> {
        let e = self.entries.get(i)?;
        let missing = e.attachments.iter().filter(|a| self.missing.contains(&a.id)).map(|a| a.id.clone()).collect();
        Some(StashCommit::Restore { id: e.id.clone(), missing })
    }

    pub fn handle_key(&mut self, key: &PickerKey) -> KeyOutcome<StashCommit> {
        if self.unavailable.is_some() || self.entries.is_empty() {
            return match key {
                PickerKey::Escape => KeyOutcome::Close,
                _ => KeyOutcome::Ignored,
            };
        }
        let enabled = vec![true; self.entries.len()];
        match key {
            PickerKey::Escape => KeyOutcome::Close,
            PickerKey::Down => {
                self.highlight = step(&enabled, self.highlight, 1, true);
                KeyOutcome::Handled
            }
            PickerKey::Up => {
                self.highlight = step(&enabled, self.highlight, -1, true);
                KeyOutcome::Handled
            }
            PickerKey::Home => {
                self.highlight = Some(0);
                KeyOutcome::Handled
            }
            PickerKey::End => {
                self.highlight = Some(self.entries.len() - 1);
                KeyOutcome::Handled
            }
            PickerKey::Enter => self.highlight.and_then(|i| self.restore(i)).map_or(KeyOutcome::Handled, KeyOutcome::Commit),
            PickerKey::Text(t) if t == " " => self.highlight.and_then(|i| self.restore(i)).map_or(KeyOutcome::Handled, KeyOutcome::Commit),
            PickerKey::MoveUp | PickerKey::MoveDown => {
                let Some(from) = self.highlight else { return KeyOutcome::Handled };
                let to = if *key == PickerKey::MoveUp { from.saturating_sub(1) } else { (from + 1).min(self.entries.len() - 1) };
                if to == from {
                    return KeyOutcome::Handled;
                }
                let e = self.entries.remove(from);
                self.entries.insert(to, e);
                self.highlight = Some(to);
                KeyOutcome::Commit(StashCommit::Move { from, to })
            }
            PickerKey::Remove => {
                let Some(i) = self.highlight else { return KeyOutcome::Handled };
                KeyOutcome::Commit(StashCommit::Archive(self.entries[i].id.clone()))
            }
            _ => KeyOutcome::Ignored,
        }
    }
}

/// A row's one line: whitespace collapsed, at most 90 characters and «…»; «(no text)» when empty.
pub fn preview(text: &str) -> Option<String> {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.is_empty() {
        return None;
    }
    let chars: Vec<char> = line.chars().collect();
    Some(if chars.len() > 90 { format!("{}…", chars[..90].iter().collect::<String>()) } else { line })
}

/// stashAge.ts: English and narrow, «now», «5m ago», «yesterday», «19d ago», «last mo.».
pub fn age(saved_at_ms: u64, now_ms: u64) -> String {
    let seconds = now_ms.saturating_sub(saved_at_ms) / 1000;
    if seconds < 60 {
        return cadrega_i18n::t("shell.dates.now").into();
    }
    let minutes = seconds / 60;
    if minutes < 60 {
        return cadrega_i18n::tf("shell.composer.mAgo", &[("minutes", &(minutes).to_string())]);
    }
    let hours = minutes / 60;
    if hours < 24 {
        return cadrega_i18n::tf("shell.composer.hAgo", &[("hours", &(hours).to_string())]);
    }
    let days = hours / 24;
    if days < 30 {
        return if days == 1 { cadrega_i18n::t("shell.dates.yesterday").into() } else { cadrega_i18n::tf("shell.composer.dAgo", &[("days", &(days).to_string())]) };
    }
    let months = days / 30;
    if months < 12 {
        return if months == 1 { cadrega_i18n::t("shell.composer.lastMo").into() } else { cadrega_i18n::tf("shell.composer.moAgo", &[("months", &(months).to_string())]) };
    }
    let years = months / 12;
    if years == 1 { cadrega_i18n::t("shell.composer.lastYr").into() } else { cadrega_i18n::tf("shell.composer.yAgo", &[("years", &(years).to_string())]) }
}

/// A file's extension as a tile writes it: at most 5 letters or digits, in capitals.
fn extension(name: &str) -> Option<String> {
    let ext = name.trim().rsplit_once('.').map(|(_, e)| e)?;
    (!ext.is_empty() && ext.len() <= 5 && ext.chars().all(|c| c.is_ascii_alphanumeric())).then(|| ext.to_ascii_uppercase())
}

/// A tile draws it as a picture (StashPanel.tsx `IMAGE`): one of the four formats a page's
/// `<img>` and this build's decoders both read, by its type, or by its name when it has none.
pub fn is_image(name: &str, mime: &str) -> bool {
    match mime {
        "image/png" | "image/jpeg" | "image/gif" | "image/webp" => true,
        "" | "application/octet-stream" => matches!(extension(name).as_deref(), Some("PNG" | "JPG" | "JPEG" | "GIF" | "WEBP")),
        _ => false,
    }
}

/// `is_image` of a stored attachment.
pub fn is_image_attachment(a: &Attachment) -> bool {
    is_image(&a.name, &a.mime)
}

/// A tile's word for a file that is not an image: its extension (≤ 5 letters), else «file».
pub fn tile_word(name: &str, mime: &str) -> Option<String> {
    if is_image(name, mime) {
        return None;
    }
    Some(extension(name).unwrap_or_else(|| "FILE".into()))
}

/// The attachments whose thumbnails are read, in the order they are wanted: every image of
/// the note the card shows or the pointer is on, then the row tiles of the rows in sight
/// (from `sight`), then those of the first `THUMB_ROWS` notes.
pub fn thumbs_wanted<'a>(entries: &'a [StashEntry], shown: Option<&str>, sight: usize) -> Vec<&'a Attachment> {
    let mut out: Vec<&Attachment> = Vec::new();
    let mut seen: HashSet<&str> = HashSet::new();
    let mut push = |a: &'a Attachment, out: &mut Vec<&'a Attachment>| {
        if is_image_attachment(a) && seen.insert(a.id.as_str()) {
            out.push(a);
        }
    };
    if let Some(entry) = shown.and_then(|id| entries.iter().find(|e| e.id == id)) {
        entry.attachments.iter().for_each(|a| push(a, &mut out));
    }
    let rows = entries.iter().skip(sight).take(SIGHT_ROWS).chain(entries.iter().take(THUMB_ROWS));
    for entry in rows {
        entry.attachments.iter().take(ROW_TILES).for_each(|a| push(a, &mut out));
    }
    out
}
