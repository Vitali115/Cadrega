//! The native timeline's blocks: a chat's rows (`transcriptRows`) as the pieces the list
//! places and measures, each keyed by the identity of what it shows (an item's id, a run's),
//! never by its index, so a page prepended or a group regrouped keeps every key.
//!
//! - A person's message is one block: its attachments, its bubble, its row of actions
//!   (UserMessage.tsx, UserMessageActions.tsx), the turn's padding and margin.
//! - An answer is one block per few of its Markdown blocks (`streamingBlocks`' cuts, gathered
//!   to about `CHUNK` bytes), so a long answer is several blocks the list can leave out of
//!   view; margins collapse between them as between the blocks of one answer.
//! - What the work log draws (its header, groups, rows, thoughts, cards) is the work log's
//!   (another stage): a plain block of an estimated height stands in its place.
//! - Under a finished turn, its actions (TurnActions.tsx); at the end of a running one, the
//!   live row (RunFooter in TranscriptFlow.tsx).
//!
//! The vertical rhythm is the stylesheets' (runtime.css, work-log.css, transcript-view.css,
//! workspace-diff.css), as the corpus's reference measures it: rows touch; a work row ends
//! 22 px under its last block; its blocks are 19 px apart (`--cadrega-timeline-row-gap`); the
//! actions 16 px under the answer; the live row 19 px under the work.
use super::feed::Feed;
use super::layout::{BlockBox, BoxLook, CODE_HEADER, Deco, Laid, Rect, Role, TextBox, answer_at, label};
use super::markdown::{Block, Doc, parse};
use super::shaper::{Glyphs, GpuiShaper};
use super::style::Look;
use super::worklog::{self, Piece};
use cadrega_core_client::{ItemKind, ItemStatus, TranscriptView, Turn, TurnStatus};
use cadrega_transcript::disclosure::{EntryShape, entry_shape, prose_shape, work_fallback, work_item_shape, work_log_shape_at};
use cadrega_transcript::smooth::SmoothDriver;
use cadrega_transcript::{TranscriptRow, WorkEntry, streaming_blocks};
use gpui::Hsla;
use std::collections::HashMap;
use std::sync::Arc;

/// `--cadrega-timeline-row-gap` in the work log at Cadrega 3's scale.
pub const ROW_GAP: f32 = 19.;
/// `.work-turn { padding-bottom: 22px }`.
pub const WORK_END: f32 = 22.;
/// `.turn-actions { margin-top: 16px; min-height: 30px }`.
pub const ACTIONS_TOP: f32 = 16.;
pub const ACTION: f32 = 30.;
/// An answer is cut into blocks of about this many bytes of Markdown.
pub const CHUNK: usize = 1600;
/// `.work-turn .work-item { padding: 0 16px }`: an answer's inset in its row.
pub const INSET: f32 = 16.;

/// What a block shows.
#[derive(Clone, Debug, PartialEq)]
pub enum Kind {
    /// A person's message, its row whole.
    User { item: String },
    /// Part of an answer: its Markdown from `from` (bytes of the shown text) to `to`.
    /// `last`: the answer's last piece, which keeps the margin its last block lets escape.
    /// `src` is shared with the cut it came from and `hash` is its text's, made once: a frame
    /// compares pieces without reading their text.
    Prose { item: String, chunk: usize, last: bool, src: Arc<str>, hash: u64, open_fence: bool, streaming: bool, parsed: Option<std::sync::Arc<Vec<Block>>> },
    /// What the work log draws (worklog/): a piece of the work row `row` (its id), or with no
    /// piece a person's questionnaire row whole. Under a finished turn its actions and at the end
    /// of a running one the live row are such pieces.
    Log { row: String, piece: Option<Piece> },
    /// A Bot's message in a chat (BotMessageLine): a stand-in of an estimated height.
    Stand { estimate: f32 },
    /// A page an agent showed (VisualSlot, `.visual-block`), the record's: a web island in
    /// the list's flow (islands.rs), its frame `.visual-block`'s margins in.
    Visual { item: String },
    /// The space after the last row.
    End,
}

/// A block as the rows make it, before it is laid out.
#[derive(Clone, Debug)]
pub struct Spec {
    pub key: String,
    /// The transcript row it belongs to (for the geometry), and that row's id.
    pub row: usize,
    pub row_id: String,
    pub kind: Kind,
    pub gap: f32,
    pub estimate: f32,
}

/// A press on something a block draws.
#[derive(Clone, Debug, PartialEq)]
pub enum Action {
    /// Copy an answer whole (its items' full text, fetched when cut).
    CopyAnswer(Vec<String>),
    CopyMessage(String),
    /// One block's unwrapped source. Keep a reference, never a copy in every hit and AX node.
    CopyCode { block: String, index: usize },
    /// «Biforca da qui» from a person's message (its record).
    Fork(String),
    /// An attached chat: it comes in front.
    OpenChatReference(crate::references::Chip),
    /// An attached artifact's tile (Artefatti v3): what it points to opens, as the web pills do.
    OpenArtifact(cadrega_core_client::ArtifactRef),
}

/// An icon a block draws, where, and what a press on its button does.
#[derive(Clone, Debug)]
pub struct Icon {
    pub name: &'static str,
    pub rect: Rect,
    pub color: Hsla,
    /// Only while the pointer is over the turn (or always, for the latest).
    pub hover: bool,
    /// Its button (30 px, around it) and what it does.
    pub button: Option<(Rect, Action)>,
}

/// A block laid out: the prototype's text and decorations, the icons, and which of its texts
/// show only under the pointer.
#[derive(Clone, Debug)]
pub struct Drawn {
    pub laid: std::sync::Arc<Laid<Glyphs>>,
    pub icons: Vec<Icon>,
    /// Texts at or past this index show only while the pointer is over the block's turn.
    pub hover_from: usize,
    /// A stand-in for what is not drawn natively yet.
    pub placeholder: Option<Rect>,
    /// The collapsed margins of an answer's piece: its first block's top, its last's bottom.
    pub margins: (f32, f32),
    /// What it was laid out from: laid out again when this changes.
    pub signature: u64,
    pub hover_always: bool,
    /// The work log's own drawing of the piece (painted by worklog::paint), its row's clock's
    /// start, whether it moves now (laid out again each frame) and whether it keeps moving
    /// when nothing changes (a shimmer, a spinner: frames while in view).
    pub out: Option<std::sync::Arc<worklog::Out>>,
    /// A person's attachments and attached chats.
    pub attachments: Vec<Attachment>,
    pub mentions: Vec<Mention>,
    pub born: f64,
    pub animating: bool,
    pub endless: bool,
    /// When it is laid out again by itself (epoch ms): what changes on its own clock
    /// (`worklog::Out::ambient`), at that clock's beat rather than every frame.
    pub relay_at: Option<f64>,
    /// The beat (ms) of what moves on its own clock only as it is painted (a live mark, a
    /// shimmer, a spinner: `worklog::Out::paint_beat`): the window drawn again then, the block
    /// not laid out again for it (native.rs `beat_of`, `needs_layout`).
    pub paint_beat: Option<f64>,
    /// Actual label bounds come from the final (shifted and clipped) text boxes.
    pub clocks: Vec<(usize, f64)>,
    pub laid_at: f64,
    /// The width, column and look it was laid out for (native.rs `ChatView::laid_for`).
    pub laid_for: (i32, u64),
    /// A page an agent showed: its frame, where its island goes (islands.rs).
    pub visual: Option<Rect>,
    /// A person's message edited in place: the editor's frame, where its island goes.
    pub edit: Option<Rect>,
}

impl Drawn {
    pub fn next_label_in(&self, top: f32, bottom: f32, hover: bool) -> Option<f64> {
        self.clocks.iter().filter_map(|&(index, at)| {
            if index >= self.hover_from && !hover { return None; }
            let text = self.laid.texts.get(index)?;
            let (a, b) = text.clip.map_or((top, bottom), |r| (top.max(r.y), bottom.min(r.y + r.h)));
            (a.max(text.y) < b.min(text.y + text.para.height)).then_some(at)
        }).chain(self.out.as_ref().and_then(|o| o.header_at).filter(|_| top <= 0. && bottom > 0.)).reduce(f64::min)
    }
}

impl Default for Drawn {
    fn default() -> Self {
        Drawn { laid: Default::default(), icons: Vec::new(), hover_from: usize::MAX, placeholder: None, margins: (0., 0.), signature: 0, hover_always: false, out: None, attachments: Vec::new(), mentions: Vec::new(), born: 0., animating: false, endless: false, relay_at: None, paint_beat: None, clocks: Vec::new(), laid_at: 0., laid_for: (0, 0), visual: None, edit: None }
    }
}

impl Drawn {
    pub fn bytes(&self) -> usize {
        self.out.as_ref().map_or(0, |o| o.ops.len() * 96 + o.hits.len() * 64) + self.laid.texts.iter().map(|t| t.para.text.len() * 3 + t.para.items.iter().map(|i| i.shaped.as_ref().map_or(0, |s| s.glyphs.0.len() * 32 + s.carets.len() * 16)).sum::<usize>() + 256).sum::<usize>() + 256
    }
}

/// The local time of a moment, as `toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" })`.
pub fn turn_time(at: f64) -> String {
    let (hour, minute) = local_hm(at);
    format!("{hour:02}:{minute:02}")
}

fn local_hm(at: f64) -> (i32, i32) {
    let secs = (at / 1000.).floor() as libc::time_t;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    // SAFETY: localtime_r writes the broken-down time into `tm`, which outlives the call.
    let ok = unsafe { !libc::localtime_r(&secs, &mut tm).is_null() };
    if ok { (tm.tm_hour, tm.tm_min) } else { (0, 0) }
}

/// "Ora", "3 minuti fa", "2 ore fa", "Ieri": `receiptTime` (UserMessageActions.tsx), as
/// `Intl.RelativeTimeFormat("it", { numeric: "auto" })` says it, the first letter capital.
pub fn receipt_time(at: f64, now: f64) -> String {
    let seconds = ((now - at) / 1000.).max(0.);
    let text = if seconds < 60. {
        cadrega_i18n::t("shell.panel.now").to_string()
    } else if seconds < 3600. {
        let n = (seconds / 60.).floor() as i64;
        if n == 1 { cadrega_i18n::t("shell.timeline.1MinuteAgo").into() } else { cadrega_i18n::tf("shell.timeline.minutesAgo", &[("n", &(n).to_string())]) }
    } else if seconds < 86_400. {
        let n = (seconds / 3600.).floor() as i64;
        if n == 1 { cadrega_i18n::t("shell.timeline.1HourAgo").into() } else { cadrega_i18n::tf("shell.timeline.hoursAgo", &[("n", &(n).to_string())]) }
    } else {
        match (seconds / 86_400.).floor() as i64 {
            1 => cadrega_i18n::t("shell.timeline.yesterday").into(),
            2 => cadrega_i18n::t("shell.timeline.theDayBeforeYesterday").into(),
            n => cadrega_i18n::tf("shell.timeline.daysAgo", &[("n", &(n).to_string())]),
        }
    };
    let mut chars = text.chars();
    chars.next().map(|c| c.to_uppercase().collect::<String>() + chars.as_str()).unwrap_or_default()
}

/// An answer's Markdown in pieces: `streamingBlocks`' cuts (never inside a list, a quote or a
/// fence); settled, gathered to about `CHUNK` bytes; while it streams, a block each, so only
/// the last piece is laid out again (a cut never changes once the text after it grows). A
/// settled text whose meaning crosses the cuts (a reference definition, a footnote) stays one
/// piece here (`push_entry` parses it whole, as the web parses a settled answer).
pub fn prose_chunks(text: &str, streaming: bool) -> Vec<(String, bool)> {
    let blocks = streaming_blocks(text);
    if (!streaming && crosses(text)) || blocks.len() <= 1 {
        let open = blocks.last().is_some_and(|b| b.open_fence.is_some());
        return vec![(text.to_string(), open)];
    }
    let last = blocks.len() - 1;
    // While it streams, each block is a piece of its own, as StreamingMarkdown keeps each
    // block apart: only the one at the writing edge is laid out again.
    if streaming {
        return blocks.into_iter().enumerate().map(|(i, b)| (b.text, i == last && b.open_fence.is_some())).collect();
    }
    let mut chunks: Vec<(String, bool)> = Vec::new();
    let mut current = String::new();
    for (i, block) in blocks.iter().enumerate() {
        // Blocks keep their own line's end; the blank line between them is put back.
        if !current.is_empty() {
            current.push_str(if current.ends_with('\n') { "\n" } else { "\n\n" });
        }
        current.push_str(&block.text);
        if current.len() >= CHUNK || i == last {
            chunks.push((std::mem::take(&mut current), i == last && block.open_fence.is_some()));
        }
    }
    chunks
}

/// A piece of an answer: its Markdown (shared), whether a fence is still open in it, its hash.
#[derive(Clone, Debug, PartialEq)]
pub struct Cut {
    pub src: Arc<str>,
    pub open: bool,
    pub hash: u64,
}

fn cut(src: &str, open: bool) -> Cut {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    src.hash(&mut h);
    Cut { src: Arc::from(src), open, hash: h.finish() }
}

/// An answer's pieces as last cut, by its record: its sequence and shown length then, whether
/// it streamed, where each streaming block began in the text, the hash of the text before its
/// next to last block (`head_of`), and the pieces.
#[derive(Clone, Debug, Default)]
pub struct Cuts {
    seq: u64,
    len: usize,
    streaming: bool,
    starts: Vec<usize>,
    head: u64,
    pub cuts: std::rc::Rc<Vec<Cut>>,
}

pub type Chunks = HashMap<String, Cuts>;

/// The hash of the text before its next to last block, the part the next cut keeps without
/// reading it (0 with fewer than three blocks: nothing is kept).
fn head_of(text: &str, starts: &[usize]) -> u64 {
    use std::hash::{Hash, Hasher};
    if starts.len() < 3 {
        return 0;
    }
    let mut h = std::collections::hash_map::DefaultHasher::new();
    text.as_bytes()[..starts[starts.len() - 2]].hash(&mut h);
    h.finish()
}

/// `streamingBlocks` again from where its next to last block began, the blocks before kept:
/// text mostly grows at its end while it streams, and a scan begun at a block's start reads as
/// one begun at the text's (each block starts where the scanner holds nothing open). Not
/// always: a part can replace the text, and a long one is only its last 32,768 units, sliding.
/// So the blocks before are kept only while the text before them is what it was (its hash);
/// anything else is read again whole. One block checked to be where it was let pieces of the
/// text before stand, and a start that fell inside a character of the new text did not slice.
fn streaming_cuts(text: &str, before: Option<&Cuts>) -> (Vec<usize>, Vec<Cut>) {
    let (mut starts, mut cuts, from) = match before {
        Some(b) if b.streaming && b.starts.len() >= 3 && text.len() >= b.len => {
            let keep = b.starts.len() - 2;
            let from = b.starts[keep];
            if text.is_char_boundary(from) && head_of(text, &b.starts) == b.head {
                (b.starts[..keep].to_vec(), b.cuts[..keep].to_vec(), from)
            } else {
                (Vec::new(), Vec::new(), 0)
            }
        }
        _ => (Vec::new(), Vec::new(), 0),
    };
    let tail = &text[from..];
    let mut pos = 0;
    for block in streaming_blocks(tail) {
        // A block is lines of the text: it starts where it is found from the end of the last.
        let at = tail[pos..].find(block.text.as_str()).map_or(pos, |i| pos + i);
        pos = at + block.text.len();
        starts.push(from + at);
        cuts.push(cut(&block.text, block.open_fence.is_some()));
    }
    // Only the last block can be an open fence.
    let n = cuts.len();
    for c in cuts.iter_mut().take(n.saturating_sub(1)) {
        c.open = false;
    }
    (starts, cuts)
}

fn chunks_of(cache: &mut Chunks, item: &cadrega_core_client::Item, shown: &str, streaming: bool) -> std::rc::Rc<Vec<Cut>> {
    if let Some(c) = cache.get(&item.id)
        && c.seq == item.seq
        && c.len == shown.len()
        && c.streaming == streaming
    {
        return c.cuts.clone();
    }
    let entry = if streaming && !crosses_safe(shown) {
        let (starts, cuts) = streaming_cuts(shown, cache.get(&item.id));
        Cuts { seq: item.seq, len: shown.len(), streaming, head: head_of(shown, &starts), starts, cuts: std::rc::Rc::new(cuts) }
    } else {
        let cuts = prose_chunks(shown, streaming).into_iter().map(|(src, open)| cut(&src, open)).collect();
        Cuts { seq: item.seq, len: shown.len(), streaming, starts: Vec::new(), head: 0, cuts: std::rc::Rc::new(cuts) }
    };
    let cuts = entry.cuts.clone();
    cache.insert(item.id.clone(), entry);
    cuts
}

/// One streaming block of fewer than two: cut whole, as `prose_chunks` cuts it.
fn crosses_safe(text: &str) -> bool {
    text.len() < 2
}

/// A settled answer parsed whole is gathered in pieces of this many top-level blocks.
const PARSED_BLOCKS: usize = 6;

/// Whether the text has what makes its meaning cross blocks: a reference definition or a
/// footnote's (`[x]: …`, `[^x]`), which only a whole parse resolves.
fn crosses(text: &str) -> bool {
    text.lines().any(|l| {
        let t = l.trim_start();
        l.len() - t.len() <= 3 && t.starts_with('[') && (t.starts_with("[^") || t.split_once("]:").is_some_and(|(head, _)| !head.contains(']')))
    })
}

/// The Markdown of a piece: a fence still open is its code so far, as StreamingMarkdown shows it.
fn chunk_docs(src: &str, open_fence: bool, streaming: bool) -> Vec<Doc> {
    if !streaming {
        return vec![parse(src)];
    }
    let blocks = streaming_blocks(src);
    let last = blocks.len().saturating_sub(1);
    blocks
        .iter()
        .enumerate()
        .map(|(i, b)| match &b.open_fence {
            Some(code) if i == last && open_fence => {
                let info = b.text.lines().next().unwrap_or_default().trim_start_matches(['`', '~']);
                let lang = info.split_whitespace().next().map(str::to_string);
                Doc { blocks: vec![Block::Code { lang, text: code.clone() }] }
            }
            _ => parse(&b.text),
        })
        .collect()
}

/// The text shown of an item: its smoothed text while it streams.
pub fn shown_text<'a>(text: &'a str, smooth: Option<&SmoothDriver>) -> &'a str {
    match smooth {
        Some(s) => s.text.shown(text),
        None => text,
    }
}

fn estimate_text(len: usize, width: f32, line: f32) -> f32 {
    let per_line = (width / 9.4).max(10.);
    ((len as f32 / per_line).ceil().max(1.)) * line
}

/// What the work log will draw for an entry, as tall as it may be: one line for a row or a
/// group; a thought's lines; a card when Dettagliata opens it.
fn work_estimate(feed: &Feed, entry: &WorkEntry, view: TranscriptView, live: bool, width: f32) -> f32 {
    match entry_shape(entry, view) {
        EntryShape::Agents | EntryShape::Group => 28.,
        EntryShape::Items => entry.ids.len() as f32 * (28. + 140. + ROW_GAP) - ROW_GAP,
        EntryShape::Item => {
            let Some(item) = feed.item(&entry.id) else { return 28. };
            let shape = work_item_shape(item, live, view, view == TranscriptView::Detailed);
            if shape.flow_thought {
                if shape.silent { 0. } else { estimate_text(shape.thought.len(), width, 28.) }
            } else if item.call.is_some() {
                // A call's line (worklog/rows.rs `call_row`), folded as it first comes.
                crate::timeline::worklog::rows::CALL_ROW_H
            } else if item.kind == ItemKind::Notice {
                80.
            } else if shape.details && view == TranscriptView::Detailed {
                28. + 140.
            } else {
                28.
            }
        }
    }
}

/// An entry that is one answer (or a commentary): drawn as prose.
fn prose_item<'a>(feed: &'a Feed, entry: &WorkEntry) -> Option<&'a cadrega_core_client::Item> {
    if entry.kind.is_some() || entry.ids.len() != 1 {
        return None;
    }
    let item = feed.item(&entry.id)?;
    (item.kind == ItemKind::Assistant && item.questionnaire.is_none()).then_some(item)
}

/// An answer's pieces as `push_entry` makes them, for updating them in place while only its
/// text moves: (text, fence open, streaming) each; None when it is parsed whole.
pub fn pieces_of(item: &cadrega_core_client::Item, smooth: &HashMap<String, SmoothDriver>, cache: &mut Chunks) -> Option<(std::rc::Rc<Vec<Cut>>, bool)> {
    let shown = shown_text(&item.text, smooth.get(&item.id));
    let streaming = prose_shape(item, shown).streaming;
    if cadrega_transcript::js::blank(shown) {
        return Some((std::rc::Rc::new(vec![cut("", false)]), streaming));
    }
    if !streaming && crosses(shown) {
        return None;
    }
    Some((chunks_of(cache, item, shown, streaming), streaming))
}

/// An answer of a work row as its pieces of prose.
fn push_prose(out: &mut Vec<Spec>, item: &cadrega_core_client::Item, gap: f32, (r, row_id): (usize, &str), prose_width: f32, smooth: &HashMap<String, SmoothDriver>, cache: &mut Chunks) {
    let shown = shown_text(&item.text, smooth.get(&item.id));
    let streaming = prose_shape(item, shown).streaming;
    if cadrega_transcript::js::blank(shown) {
        // An empty answer still takes its place in the grid.
        out.push(Spec { key: format!("prose:{}:0", item.id), row: r, row_id: row_id.to_owned(), kind: Kind::Prose { item: item.id.clone(), chunk: 0, last: true, src: Arc::from(""), hash: 0, open_fence: false, streaming, parsed: None }, gap, estimate: 0. });
        return;
    }
    // A settled answer whose meaning crosses streamingBlocks' cuts (a reference, a footnote) is
    // parsed whole, as the web parses it, and its blocks gathered into pieces.
    if !streaming && crosses(shown) {
        let doc = parse(shown);
        let pieces: Vec<Vec<Block>> = doc.blocks.chunks(PARSED_BLOCKS).map(|c| c.to_vec()).collect();
        let per = shown.len() / pieces.len().max(1);
        let count = pieces.len();
        for (n, piece) in pieces.into_iter().enumerate() {
            out.push(Spec {
                key: format!("prose:{}:{n}", item.id),
                row: r,
                row_id: row_id.to_owned(),
                kind: Kind::Prose { item: item.id.clone(), chunk: n, last: n + 1 == count, src: Arc::from(format!("{}#{n}", item.seq)), hash: item.seq ^ (n as u64).rotate_left(32), open_fence: false, streaming, parsed: Some(std::sync::Arc::new(piece)) },
                gap: if n == 0 { gap } else { 20. },
                estimate: estimate_text(per, prose_width, 30.),
            });
        }
        return;
    }
    let chunks = chunks_of(cache, item, shown, streaming);
    let count = chunks.len();
    for (n, Cut { src, open, hash }) in chunks.iter().cloned().enumerate() {
        let estimate = estimate_text(src.len(), prose_width, 30.);
        out.push(Spec {
            key: format!("prose:{}:{n}", item.id),
            row: r,
            row_id: row_id.to_owned(),
            kind: Kind::Prose { item: item.id.clone(), chunk: n, last: n + 1 == count, src, hash, open_fence: open, streaming, parsed: None },
            // Between pieces the margins collapse: known once both are laid out.
            gap: if n == 0 { gap } else { 20. },
            estimate,
        });
    }
}

/// The blocks of a chat's rows in a view. `smooth` holds the drivers of the answers rolling in.
pub fn specs(feed: &Feed, view: TranscriptView, row_width: f32, smooth: &HashMap<String, SmoothDriver>, cache: &mut Chunks, now: f64) -> Vec<Spec> {
    let mut out: Vec<Spec> = Vec::new();
    let prose_width = row_width - 2. * INSET;
    // Space owed to the next block: a work row's end.
    let mut carry = 0.;
    for (r, row) in feed.rows.iter().enumerate() {
        match row {
            TranscriptRow::User { id } => {
                let Some(item) = feed.item(id) else { continue };
                // Taken back before the agent read it: it went back to the composer.
                let withdrawn = item.user_input.as_ref().is_some_and(|u| u.get("delivery").and_then(|d| d.as_str()) == Some("withdrawn") && u.get("seenAt").is_none_or(|s| s.is_null()));
                if withdrawn {
                    continue;
                }
                // A questionnaire answered (QuestionSummary) and a Bot's message (BotMessageLine)
                // are the work log's whole rows.
                if item.questionnaire.is_some() || item.rest.get("botMessage").is_some_and(|v| !v.is_null()) {
                    out.push(Spec { key: format!("user:{id}"), row: r, row_id: id.clone(), kind: Kind::Log { row: id.clone(), piece: None }, gap: carry, estimate: 150. });
                    carry = 0.;
                    continue;
                }
                out.push(Spec { key: format!("user:{id}"), row: r, row_id: id.clone(), kind: Kind::User { item: id.clone() }, gap: carry, estimate: 106. });
                carry = 0.;
            }
            // A band of messages between chats (worklog/cards.rs): its height from its count while
            // its cards are closed, no text laid out to know it.
            TranscriptRow::Messages(band) => {
                out.push(Spec { key: format!("log:{}", band.id), row: r, row_id: band.id.clone(), kind: Kind::Log { row: band.id.clone(), piece: None }, gap: carry, estimate: worklog::cards::closed_height(band.ids.len(), row_width) });
                carry = 0.;
            }
            TranscriptRow::Work(w) => {
                let place = feed.places.get(r).copied().flatten();
                let (last_segment, latest, edge) = place.map_or((true, true, true), |p| (p.last_segment, p.latest, p.edge));
                let turn: Option<&Turn> = feed.turn(&w.run_id);
                let live = turn.is_some_and(|t| t.status == TurnStatus::Running);
                let shape = work_log_shape_at(w, turn, view, work_fallback(w, turn), now, edge);
                let before = out.len();
                let log = |piece: Piece| Kind::Log { row: w.id.clone(), piece: Some(piece) };
                // The gap above the row's next block: the row before's end comes first.
                let gap = |out: &Vec<Spec>, own: f32| if out.len() == before { carry } else { own };
                if shape.flow {
                    // Ragionamento, Dettagliata: the work and the answer in one grid, 19 px apart;
                    // the answers are the list's pieces, what runs between them the work log's.
                    let mut run: Vec<&WorkEntry> = Vec::new();
                    let mut first = true;
                    let flush = |out: &mut Vec<Spec>, run: &mut Vec<&WorkEntry>, first: &mut bool| {
                        if run.is_empty() {
                            return;
                        }
                        let estimate: f32 = run.iter().map(|e| work_estimate(feed, e, view, live, prose_width)).sum::<f32>() + ROW_GAP * (run.len() - 1) as f32;
                        let g = gap(out, ROW_GAP);
                        let ids: Vec<String> = run.iter().map(|e| e.id.clone()).collect();
                        out.push(Spec { key: format!("log:{}", ids[0]), row: r, row_id: w.id.clone(), kind: log(Piece::Entries { ids, first: *first }), gap: g, estimate });
                        *first = false;
                        run.clear();
                    };
                    for entry in w.entries.iter().chain(&w.tail) {
                        match prose_item(feed, entry) {
                            Some(item) => {
                                flush(&mut out, &mut run, &mut first);
                                let g = gap(&out, ROW_GAP);
                                push_prose(&mut out, item, g, (r, &w.id), prose_width, smooth, cache);
                                first = false;
                            }
                            None => run.push(entry),
                        }
                        // Each entry's pages after it (`<Visuals entries={[entry]}>`), grid items too.
                        let pages = visuals(feed, std::slice::from_ref(entry));
                        if !pages.is_empty() {
                            flush(&mut out, &mut run, &mut first);
                            for item in pages {
                                let g = gap(&out, ROW_GAP);
                                out.push(Spec { key: format!("visual:{item}"), row: r, row_id: w.id.clone(), kind: Kind::Visual { item: item.clone() }, gap: g, estimate: visual_estimate(feed, &item, prose_width) });
                            }
                        }
                    }
                    flush(&mut out, &mut run, &mut first);
                    // The live row only at the run's true end (§7 r).
                    if edge && live && turn.is_some() {
                        let g = gap(&out, 0.);
                        out.push(Spec { key: format!("footer:{}", w.run_id), row: r, row_id: w.id.clone(), kind: log(Piece::Footer), gap: g, estimate: ROW_GAP + 24. });
                    }
                    if last_segment && turn.is_some_and(|t| t.status != TurnStatus::Running) {
                        // After a trailing band the run's last row names the answer (`answer`).
                        let answer: Vec<String> = if w.tail.is_empty() { w.answer.clone().unwrap_or_default() } else { w.tail.iter().flat_map(|e| e.ids.iter().cloned()).collect() };
                        let g = gap(&out, 0.);
                        out.push(Spec { key: format!("actions:{}", w.run_id), row: r, row_id: w.id.clone(), kind: log(Piece::Actions { answer, latest }), gap: g, estimate: ACTIONS_TOP + ACTION });
                    }
                } else {
                    // Compatta: the run's work folded under its clock, then the answer 19 px under
                    // it (`.work-final-answer`), then the actions; the live row while it waits.
                    let mut estimate = if shape.eligible { 38. } else { 0. };
                    if shape.body {
                        estimate += if shape.thinking { 28. + ROW_GAP } else { w.entries.len() as f32 * (28. + ROW_GAP) };
                    }
                    let g = gap(&out, 0.);
                    out.push(Spec { key: format!("log:{}", w.id), row: r, row_id: w.id.clone(), kind: log(Piece::Section), gap: g, estimate });
                    // The run's pages under its folded work (`<Visuals entries={row.entries}>`).
                    for item in visuals(feed, &w.entries) {
                        let g = gap(&out, ROW_GAP);
                        out.push(Spec { key: format!("visual:{item}"), row: r, row_id: w.id.clone(), kind: Kind::Visual { item: item.clone() }, gap: g, estimate: visual_estimate(feed, &item, prose_width) });
                    }
                    for entry in &w.tail {
                        let g = gap(&out, ROW_GAP);
                        match prose_item(feed, entry) {
                            Some(item) => push_prose(&mut out, item, g, (r, &w.id), prose_width, smooth, cache),
                            None => {
                                let estimate = work_estimate(feed, entry, TranscriptView::Compact, live, prose_width);
                                out.push(Spec { key: format!("log:{}", entry.id), row: r, row_id: w.id.clone(), kind: log(Piece::Tail(entry.id.clone())), gap: g, estimate });
                            }
                        }
                    }
                    if last_segment && turn.is_some_and(|t| t.status != TurnStatus::Running) {
                        // After a trailing band the run's last row names the answer (`answer`).
                        let answer: Vec<String> = if w.tail.is_empty() { w.answer.clone().unwrap_or_default() } else { w.tail.iter().flat_map(|e| e.ids.iter().cloned()).collect() };
                        let g = gap(&out, 0.);
                        out.push(Spec { key: format!("actions:{}", w.run_id), row: r, row_id: w.id.clone(), kind: log(Piece::Actions { answer, latest }), gap: g, estimate: ACTIONS_TOP + ACTION });
                    }
                    if edge && latest && shape.waiting {
                        let g = gap(&out, 0.);
                        out.push(Spec { key: format!("footer:{}", w.run_id), row: r, row_id: w.id.clone(), kind: log(Piece::Footer), gap: g, estimate: ROW_GAP + 24. });
                    }
                }
                carry = if out.len() == before { carry + WORK_END } else { WORK_END };
            }
        }
    }
    out.push(Spec { key: "end".into(), row: usize::MAX, row_id: String::new(), kind: Kind::End, gap: carry, estimate: 0. });
    out
}

/// The records whose copy still shows (`ChatView::copied`: by record, until when), read at the
/// frame's moment: a person's message draws a check where its copy was, a turn's actions their
/// «Copiato». Each block reads only its own records' here: a copy laid the whole chat out again
/// (a count of the copies showing was in every signature), once when it was made and once when
/// its check went.
#[derive(Clone, Copy, Debug)]
pub struct Copies<'a> {
    pub until: &'a HashMap<String, f64>,
    pub now: f64,
}

impl Copies<'_> {
    /// Whether the copy of `id` shows now.
    pub fn shows(&self, id: &str) -> bool {
        !self.until.is_empty() && self.until.get(id).is_some_and(|until| *until > self.now)
    }
}

/// What `receipt_time` says at `now`, as a key (its unit, how many of them: "Ora" is none of
/// a minute), and the moment it says something else. The words are the same exactly when the
/// key is; nothing is written to know it. The moment is a millisecond early, so a float's last
/// bit never keeps a key past its change.
fn receipt_key(at: f64, now: f64) -> ((u8, i64), f64) {
    let seconds = ((now - at) / 1000.).max(0.);
    let (unit, ms) = if seconds < 3600. { (1, 60_000.) } else if seconds < 86_400. { (2, 3_600_000.) } else { (3, 86_400_000.) };
    let n = (seconds / (ms / 1000.)).floor();
    ((unit, n as i64), at + (n + 1.) * ms - 1.)
}

/// A clock read by the `ms` (the run's by the second, the live row's by the half second): its
/// beat, and the moment it beats next (a millisecond early, as `receipt_key`).
fn beat(now: f64, ms: f64) -> (i64, f64) {
    let n = (now / ms).floor();
    (n as i64, (n + 1.) * ms - 1.)
}

/// The signature a block's layout depends on, besides the width and the look.
pub fn signature(feed: &Feed, spec: &Spec, now: f64, copies: Copies) -> u64 {
    signature_until(feed, spec, now, copies).0
}

/// A block's signature at `now`, and until when the clock leaves it as it is: it reads one only
/// where its block shows a time that moves (a person's receipt, a running run's clock, the live
/// row's), else never (`f64::INFINITY`). Nothing is allocated: whenever its window changes, every
/// block of a long chat is asked for it.
pub fn signature_until(feed: &Feed, spec: &Spec, now: f64, copies: Copies) -> (u64, f64) {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    let mut until = f64::INFINITY;
    match &spec.kind {
        Kind::User { item } => {
            let i = feed.item(item);
            // The receipt's words change with the minute; a picture read changes its box; a
            // copy shows a check for a moment.
            let receipt = i.and_then(|i| i.created_at).map(|at| {
                let (key, next) = receipt_key(at, now);
                until = next;
                key
            });
            (0u8, i.map_or(0, |i| i.seq), i.map_or(0, |i| i.text.len()), receipt, copies.shows(item)).hash(&mut h);
        }
        Kind::Prose { item, hash, open_fence, streaming, last, chunk, .. } => {
            (streaming, open_fence, hash, last, *chunk == 0).hash(&mut h);
            // The core can bind the answer's pictures after completing its text.
            if !streaming && let Some(row) = feed.item(item).filter(|i| i.media.is_some()) {
                row.seq.hash(&mut h);
            }
        }
        Kind::Log { row, piece } => {
            until = log_signature(feed, row, spec.row, piece.as_ref(), now, copies, &mut h);
        }
        Kind::Stand { estimate } => (1u8, estimate.to_bits()).hash(&mut h),
        // Its page's height is the island's to tell: the list lays the block out again then.
        Kind::Visual { item } => (2u8, feed.item(item).map_or(0, |i| i.seq)).hash(&mut h),
        Kind::End => 3u8.hash(&mut h),
    }
    (h.finish(), until)
}

/// Where the row `row_id` is among the feed's rows: at `hint` while the rows are those its block
/// was made from, else found by its id (rows made again since: a page of history before it, a
/// row gone). The rows' ids are unique (`work_log`'s build makes them so), so the row at the
/// hint, when it has the id, is the one a search finds: every frame asked each block in the
/// list for its row among all the rows, where one look says it.
fn row_at(feed: &Feed, row_id: &str, hint: usize) -> Option<usize> {
    match feed.rows.get(hint) {
        Some(row) if row.id() == row_id => Some(hint),
        _ => feed.rows.iter().position(|r| r.id() == row_id),
    }
}

/// The ids of a piece's entries, sorted, for each entry of its row to be looked for among them:
/// a binary search, where `contains` read them all for every entry of the row (a run of a
/// hundred entries, asked a hundred times a hundred). Held on the stack up to 32 of them.
struct Among<'a>(smallvec::SmallVec<[&'a str; 32]>);

impl<'a> Among<'a> {
    fn new(ids: &'a [String]) -> Self {
        let mut sorted: smallvec::SmallVec<[&'a str; 32]> = ids.iter().map(String::as_str).collect();
        sorted.sort_unstable();
        Among(sorted)
    }

    fn has(&self, id: &str) -> bool {
        self.0.binary_search(&id).is_ok()
    }
}

/// Whether a record of a running run's work shows a time that moves by itself: still at work,
/// or a notice (when its limit resets, «Resets at …» then «The limit reset at …»). A settled
/// tool, thought, plan or answer shows none, and its piece is not laid out again each second.
fn reads_clock(item: Option<&cadrega_core_client::Item>) -> bool {
    item.is_some_and(|i| i.status == ItemStatus::Running || i.kind == ItemKind::Notice)
}

/// What a piece of the work log is laid out from: its records (by their sequence and state),
/// the run's turn, the row's place, the agents, the copy its actions show, and the clock where
/// it shows one (the header's seconds while the run runs, the seconds of its entries that show a
/// time then, the live row's half seconds). The chat's disclosures and a piece's own state are
/// the dirty set's (native.rs). `hint`: where the row was when its block was made (`Spec::row`).
/// Answers until when the clock leaves it as it is.
fn log_signature(feed: &Feed, row_id: &str, hint: usize, piece: Option<&Piece>, now: f64, copies: Copies, h: &mut impl std::hash::Hasher) -> f64 {
    use std::hash::Hash;
    (row_id, feed.timeline.executions.len()).hash(h);
    let r = row_at(feed, row_id, hint);
    let Some(row) = r.map(|r| &feed.rows[r]) else { return f64::INFINITY };
    feed.places.get(r.unwrap_or(0)).copied().flatten().map(|p| (p.last_segment, p.latest, p.partial, p.edge)).hash(h);
    let item = |id: &str, h: &mut _| {
        if let Some(i) = feed.item(id) {
            (i.seq, i.status as u8, i.text.len()).hash(h);
        }
    };
    match row {
        TranscriptRow::User { id } => item(id, h),
        TranscriptRow::Messages(band) => {
            for id in &band.ids {
                item(id, h);
            }
        }
        TranscriptRow::Work(w) => {
            let turn = feed.turn(&w.run_id);
            turn.map(|t| (t.status as u8, t.phase.map(|p| p as u8), t.ended_at.map(f64::to_bits), t.end_seq, t.checkpoint.is_some())).hash(h);
            let running = turn.is_some_and(|t| t.status == TurnStatus::Running);
            // Its records, in the row's order, read where they are.
            let mut clocked = false;
            match piece {
                Some(Piece::Entries { ids, .. }) => {
                    let among = Among::new(ids);
                    for e in w.entries.iter().chain(&w.tail).filter(|e| among.has(&e.id)) {
                        // The agents' line says since when they wait, how long a chat stalled.
                        clocked |= running && e.kind.is_some();
                        for id in &e.ids {
                            item(id, h);
                            clocked |= running && reads_clock(feed.item(id));
                        }
                    }
                }
                Some(Piece::Section) => {
                    for id in w.entries.iter().flat_map(|e| e.ids.iter()) {
                        item(id, h);
                    }
                }
                Some(Piece::Tail(tail)) => {
                    for id in w.tail.iter().filter(|e| e.id == *tail).flat_map(|e| e.ids.iter()) {
                        item(id, h);
                    }
                }
                Some(Piece::Actions { answer, latest }) => {
                    latest.hash(h);
                    for id in answer {
                        item(id, h);
                    }
                    // «Copiato» after the turn's time while its answer's copy shows.
                    answer.iter().any(|id| copies.shows(id)).hash(h);
                }
                Some(Piece::Footer) | None => {}
            }
            match piece {
                // The run's clock, by the second, while it runs; its entries' only where they
                // show a time.
                Some(Piece::Section) if running => {
                    let (second, next) = beat(now, 1000.);
                    second.hash(h);
                    return next;
                }
                Some(Piece::Entries { .. }) if clocked => {
                    let (second, next) = beat(now, 1000.);
                    second.hash(h);
                    return next;
                }
                // The live row: its time and its tokens, twice a second, as RunFooter reads them.
                Some(Piece::Footer) => {
                    let (half, next) = beat(now, 500.);
                    half.hash(h);
                    feed.timeline.items.values().filter(|i| i.run_id == w.run_id).map(|i| i.seq).max().hash(h);
                    return next;
                }
                _ => {}
            }
        }
    }
    f64::INFINITY
}

/// What the work log's pieces are laid out with: its look, the window's records, its settings,
/// the chat's disclosures and each piece's own state (by the block's key).
pub struct LogCx<'a> {
    pub references: &'a crate::references::NativeLabels,
    pub look: &'a worklog::WorkLook,
    pub data: worklog::Data<'a>,
    pub settings: worklog::Settings,
    pub disclosures: &'a mut cadrega_transcript::disclosure::Disclosures,
    pub states: &'a mut HashMap<String, worklog::RowState>,
    /// The pictures read so far, by attachment, at their natural size; those still wanted
    /// (id, type); what was copied a moment ago (by record, until when).
    pub pictures: &'a HashMap<String, (f32, f32)>,
    pub wanted: &'a mut Vec<(String, String)>,
    pub copied: &'a HashMap<String, f64>,
    /// The heights the islands' pages told, by record (islands.rs).
    pub islands: &'a HashMap<String, f32>,
    /// The message edited in place, and the height its page told (islands.rs `Edit`).
    pub editing: Option<(&'a str, Option<f32>)>,
    /// Artefatti v3: a message's artifacts drawn as tiles (this Mac's chat, its core to ask),
    /// with what the core said of each so far, by key; none: as their labels in the text.
    pub artifact_tiles: Option<&'a crate::artifact_thumbs::Tiles>,
}

/// Lays a block out at the row's width (`row_width`, from the row's left), in a window
/// `window_h` tall (CSS px): a person's pictures are a share of it.
pub fn lay_out(shaper: &mut GpuiShaper, look: &Look, log: &mut LogCx, feed: &Feed, spec: &Spec, row_width: f32, window_h: f32, now: f64) -> Drawn {
    let signature = signature(feed, spec, now, Copies { until: log.copied, now });
    let mut drawn = match &spec.kind {
        // Edited in place: the editor's island where the bubble was (`.user-turn.is-editing`,
        // its 12 px above in the page's height, the turn's 22 below), once its page has told
        // its height; until then the bubble stays, under the page opening.
        Kind::User { item } if log.editing.is_some_and(|(e, h)| e == item && h.is_some()) => {
            let h = log.editing.and_then(|(_, h)| h).unwrap_or(1.).max(1.);
            Drawn { laid: std::sync::Arc::new(Laid { width: row_width, height: h + 22., ..Default::default() }), edit: Some(Rect { x: 0., y: 0., w: row_width, h }), ..Default::default() }
        }
        Kind::User { item } => lay_user(shaper, look, log, feed, item, row_width, window_h, now),
        Kind::Prose { item, src, open_fence, streaming, parsed, chunk, last, .. } => {
            let mut docs = match parsed {
                Some(blocks) => vec![Doc { blocks: blocks.to_vec() }],
                None => chunk_docs(src, *open_fence, *streaming),
            };
            let mut attachments = if !streaming && log.settings.serves.media()
                && let Some(media) = feed.item(item).and_then(|i| i.media.as_deref())
            {
                super::reply_images::bind(&mut docs, media, log.pictures, &log.data.extra.failed_pictures, *last)
            } else {
                Vec::new()
            };
            // A list's items' margins escape `> :first-child` and `> :last-child`; a grid item
            // keeps them (the work log's `markdown_at`): the answer's first piece above its
            // text, its last one below.
            let (laid, escape) = if docs.iter().all(|d| d.blocks.is_empty()) { (Laid { width: row_width - 2. * INSET, ..Default::default() }, (0., 0.)) } else { answer_at(shaper, look, &docs, row_width - 2. * INSET) };
            let margins = laid.margins;
            let mut laid = laid;
            let (above, below) = (if *chunk == 0 { escape.0 } else { 0. }, if *last { escape.1 } else { 0. });
            shift(&mut laid, INSET, above);
            laid.height += above + below;
            let mut relay_at = None;
            let icons = code_buttons(shaper, look, &mut laid, &spec.key, *streaming && *open_fence, |key| {
                let Some(&until) = log.copied.get(key).filter(|&&u| u > now + 0.5) else { return false };
                relay_at = Some(relay_at.map_or(until, |first: f64| first.min(until)));
                true
            });
            for (picture, b) in attachments.iter_mut().zip(laid.boxes.iter().filter(|b| b.role == "md.picture")) {
                picture.rect = b.rect;
            }
            Drawn { margins, icons, relay_at, attachments, laid: std::sync::Arc::new(laid), ..Default::default() }
        }
        Kind::Log { row, piece } => lay_log(shaper, log, feed, &spec.key, row, spec.row, piece.as_ref(), row_width, now),
        Kind::Visual { item } => {
            let (w, h) = visual_frame(feed, item, row_width - 2. * INSET, log.islands.get(item).copied());
            let mut drawn = Drawn { laid: std::sync::Arc::new(Laid { width: row_width, height: VISUAL_MARGIN_TOP + h + VISUAL_MARGIN_BOTTOM, ..Default::default() }), ..Default::default() };
            drawn.visual = Some(Rect { x: INSET, y: VISUAL_MARGIN_TOP, w, h });
            drawn
        }
        Kind::Stand { estimate } => Drawn { laid: std::sync::Arc::new(Laid { width: row_width, height: *estimate, ..Default::default() }), placeholder: Some(Rect { x: INSET, y: 0., w: row_width - 2. * INSET, h: *estimate }), ..Default::default() },
        Kind::End => Drawn::default(),
    };
    if matches!(spec.kind, Kind::Prose { .. }) && !log.settings.serves.reading() {
        for text in drawn.laid.texts.iter().filter(|t| !t.para.links.is_empty()) {
            for line in &text.para.lines {
                for frag in &line.frags {
                    let item = &text.para.items[frag.item];
                    if let Some(name) = item.link_icon {
                        let before = item.leading(frag.range.start);
                        let after = item.trailing(frag.range.end);
                        if before + after == 0. { continue; }
                        let x = text.x + line.x + frag.x + if after > 0. { frag.width + 1. } else { -before };
                        let source = name == super::citations::ICON;
                        let size = if source { 13. } else if after > 0. { 18. } else { 17. };
                        let y = text.y + line.top + line.baseline - if source { 13. } else { 15. };
                        drawn.icons.push(Icon { name, rect: Rect { x, y, w: size, h: size }, color: look.quote, hover: false, button: None });
                    }
                }
            }
        }
    }
    drawn.signature = signature;
    drawn.laid_at = now;
    drawn
}

/// A piece of the work log, laid out by it (worklog/): its drawing, its text for the
/// selection (`as_laid`), its height, and whether it moves.
#[allow(clippy::too_many_arguments)]
fn lay_log(shaper: &mut GpuiShaper, log: &mut LogCx, feed: &Feed, key: &str, row_id: &str, hint: usize, piece: Option<&Piece>, row_width: f32, now: f64) -> Drawn {
    let Some(r) = row_at(feed, row_id, hint) else { return Drawn::default() };
    let row = &feed.rows[r];
    let place = feed.places.get(r).copied().flatten();
    let state = log.states.entry(key.to_string()).or_default();
    let mut out = match (row, piece) {
        (TranscriptRow::Work(w), Some(piece)) => {
            let place = place.unwrap_or(cadrega_transcript::disclosure::RowPlace { last_segment: true, latest: false, partial: false, edge: true });
            worklog::lay_out_piece(w, place, piece, &log.data, log.settings, log.look, log.disclosures, state, shaper, row_width, now)
        }
        _ => worklog::lay_out(row, place, &log.data, log.settings, log.look, log.disclosures, state, shaper, row_width, now),
    };
    // The pictures the row draws and has not: read, then the row laid out again.
    for w in &out.wanted {
        if !log.wanted.contains(w) {
            log.wanted.push(w.clone());
        }
    }
    let born = state.born.unwrap_or(now);
    let laid = std::sync::Arc::new(worklog::as_laid(&out));
    let endless = worklog::endless(&out);
    // A resting owner lays out again when its text changes. A child’s moving marks
    // paint on their own clock without laying the parent’s footer out again.
    let ambient = out.ambient.filter(|_| log.settings.activity_at.is_none());
    let relay_at = ambient.map(|ms| now + ms).into_iter().chain(out.header_at).reduce(f64::min);
    // What only moves as it is painted: drawn again at its beat, the row not laid out again.
    let paint_beat = out.paint_beat.filter(|_| log.settings.activity_at.is_none());
    Drawn { laid, animating: out.animating, endless, relay_at, paint_beat, born, clocks: std::mem::take(&mut out.clocks), out: Some(std::sync::Arc::new(out)), ..Default::default() }
}

/// A fence owns the newline just before its closing delimiter. Everything else, including
/// indentation, tabs, trailing spaces and deliberate blank lines, belongs to the person.
pub fn code_text<G>(laid: &Laid<G>, index: usize) -> Option<&str> {
    let text = &laid.texts.get(index).filter(|t| t.tag == "pre")?.para.text;
    let body = text.strip_suffix('\n').unwrap_or(text);
    (!body.is_empty()).then_some(body)
}

pub fn code_key(block: &str, index: usize) -> String {
    format!("{block}/code#{index}")
}

/// One action per code box, including those inside lists and quotes. The left label is
/// part of the layout, so the button can appear as soon as the fence closes without a jump.
fn code_buttons<S: super::text::Shaper>(shaper: &mut S, look: &Look, laid: &mut Laid<S::Glyphs>, block: &str, open: bool, mut copied: impl FnMut(&str) -> bool) -> Vec<Icon> {
    let mut icons = Vec::new();
    if open { return icons; }
    for b in &laid.boxes {
        if b.role != "md.code-block" || b.rect.w < ACTION + 8. { continue; }
        let Some(index) = b.text.filter(|&t| code_text(laid, t).is_some()) else { continue };
        let done = copied(&code_key(block, index));
        let color = if done { look.ink } else { look.muted };
        let (right, mid) = (b.rect.x + b.rect.w - 8., b.rect.y + CODE_HEADER / 2.);
        let para = label(shaper, look, if done { cadrega_i18n::t("shell.timeline.copied") } else { cadrega_i18n::t("shell.menu.copy") }, 13., 18., 500, color, false);
        let caption = para.max_width + 5.;
        let w = if b.rect.w >= caption + ACTION + 16. {
            laid.texts.push(TextBox {
                x: right - 8. - para.max_width, y: mid - para.height / 2., width: para.max_width, para,
                role: Role::Marker, tag: "code-copy", path: String::new(), clip: None,
            });
            ACTION + caption
        } else {
            ACTION
        };
        let hit = Rect { x: right - w, y: mid - ACTION / 2., w, h: ACTION };
        let rect = centred(Rect { w: ACTION, ..hit }, 15.);
        let action = Action::CopyCode { block: block.to_string(), index };
        icons.push(Icon { name: if done { "check" } else { "copy" }, color, rect, hover: false, button: Some((hit, action)) });
    }
    icons
}

fn shift(laid: &mut Laid<Glyphs>, dx: f32, dy: f32) {
    for t in &mut laid.texts {
        t.x += dx;
        t.y += dy;
        if let Some(c) = &mut t.clip {
            c.x += dx;
            c.y += dy;
        }
    }
    for d in &mut laid.decos {
        let r = match d {
            Deco::Fill { rect, .. } | Deco::Rule { rect, .. } | Deco::Check { rect, .. } | Deco::Surface { rect, .. } => rect,
        };
        r.x += dx;
        r.y += dy;
    }
    for b in &mut laid.boxes {
        b.rect.x += dx;
        b.rect.y += dy;
    }
    if let Some(b) = &mut laid.bubble {
        b.x += dx;
        b.y += dy;
    }
}

/// A label as a text box of its own: drawn, never selected, with its block's role.
fn push_label(laid: &mut Laid<Glyphs>, para: super::text::Paragraph<Glyphs>, x: f32, y: f32, role: &'static str) {
    let w = para.max_width;
    let h = para.height;
    let look = BoxLook { size: para.base.map_or(0., |s| s.size), line: para.base.map_or(0., |s| s.line_height), weight: para.base.map_or(400, |s| s.weight), color: para.base.map(|s| s.color), ..Default::default() };
    let t = laid.texts.len();
    laid.texts.push(TextBox { x, y, width: w, para, role: Role::Marker, tag: "span", path: String::new(), clip: None });
    laid.boxes.push(BlockBox { role, rect: Rect { x, y, w, h }, parent: None, text: Some(t), marker: None, look });
}

/// A picture's or a file's place in a person's row (`Attachments`): a picture's box (its
/// frame 1 px around it) or a file's card, and what the card says.
#[derive(Clone, Debug)]
pub struct Attachment {
    pub id: String,
    pub rect: Rect,
    /// The alternative text and surrounding link of an answer's embedded image.
    pub alt: String,
    pub href: Option<String>,
    /// A picture (`.attachment-preview`), else a file's card (`.attachment-file`).
    pub picture: bool,
    /// The card's text boxes: its name and its kind and size.
    pub texts: Vec<usize>,
    /// The card's icon (in `icons`).
    pub icon: Option<usize>,
    /// An attached artifact's tile (Artefatti v3) rather than a file: drawn as its cards.
    pub artifact: Option<Tile>,
}

/// An attached artifact drawn as the thing it points to (artifact_thumbs.rs): its reference, how
/// many cards (a whole canvas's deck), each card's file (back to front), and whether its front
/// card is a sketch (no picture: a page, or one being made).
#[derive(Clone, Debug)]
pub struct Tile {
    pub reference: cadrega_core_client::ArtifactRef,
    pub deck: usize,
    pub paths: Vec<Option<String>>,
    pub sketch: bool,
}

/// An attached chat in a message's line (`ChatMention`): where its mark and title are. An
/// artifact attached (Artefatti v3, `ArtifactMention`) is drawn the same way, after the chats,
/// and opens nothing here.
#[derive(Clone, Debug)]
pub struct Mention {
    pub icon: usize,
    pub title: usize,
    /// An artifact's pill rather than a chat's.
    pub artifact: bool,
}

/// An attached artifact's tile in a person's row (Artefatti v3): its cards (painted from the
/// window's tiles, native.rs), its kind's glyph on a chip in the front card's corner, whose button
/// is the whole tile (it opens what it points to), and its title on the front card while it has
/// no picture.
fn lay_tile(shaper: &mut GpuiShaper, look: &Look, log: &LogCx, drawn: &mut Drawn, laid: &mut Laid<Glyphs>, r: &cadrega_core_client::ArtifactRef, rect: Rect) -> Attachment {
    use crate::artifact_thumbs as thumbs;
    let thumb = log.artifact_tiles.and_then(|tiles| tiles.known.get(&r.key()));
    let deck = thumbs::deck(r, thumb);
    let paths = thumbs::card_paths(r, thumb);
    // Its title on the front card whenever its picture is not read: none, not read yet, one that
    // would not read (as the composer's tile).
    let sketch = log.artifact_tiles.is_none_or(|tiles| tiles.sketch(&paths));
    let (fx, fy, fw, fh) = *thumbs::cards(deck, (rect.x, rect.y, rect.w, rect.h)).last().unwrap();
    let icon = drawn.icons.len();
    drawn.icons.push(Icon { name: r.glyph(), rect: Rect { x: fx + 9., y: fy + fh - 21., w: 12., h: 12. }, color: look.ink, hover: false, button: Some((rect, Action::OpenArtifact(r.clone()))) });
    let mut texts = Vec::new();
    if sketch {
        let title = label(shaper, look, &crate::artifact_thumbs::label(r), 12., 16., 500, look.muted, false);
        let (tx, ty, tw) = (fx + 9., fy + 8., (fw - 18.).max(1.));
        texts.push(laid.texts.len());
        push_label(laid, title, tx, ty, "artifact-title");
        if let Some(t) = laid.texts.last_mut() {
            t.clip = Some(Rect { x: tx, y: ty, w: tw, h: 16. });
            t.width = t.width.min(tw);
        }
        if let Some(b) = laid.boxes.last_mut() {
            b.rect.w = b.rect.w.min(tw);
        }
    }
    Attachment { id: format!("artifact:{}", r.key()), rect, picture: false, texts, icon: Some(icon), alt: String::new(), href: None, artifact: Some(Tile { reference: r.clone(), deck, paths, sketch }) }
}

/// What opens a person's message's line: an attached chat, or an artifact (Artefatti v3).
enum Pill {
    Chat(crate::references::Chip),
    Artifact(cadrega_core_client::ArtifactRef),
}

/// `fileSize`: "1 KB", "2.4 MB".
fn file_size(size: f64) -> String {
    if size >= 1_048_576. { format!("{} MB", cadrega_transcript::js::to_fixed(size / 1_048_576., 1)) } else { format!("{} KB", (size / 1024.).round().max(1.)) }
}

/// `.user-turn`: padding 12 above; attachments, the bubble and the actions 8 apart; the
/// actions row 30 tall with margins of -4 above and -8 below; a margin of 22 under it all.
#[allow(clippy::too_many_arguments)]
fn lay_user(shaper: &mut GpuiShaper, look: &Look, log: &mut LogCx, feed: &Feed, id: &str, row: f32, window_h: f32, now: f64) -> Drawn {
    let mut drawn = Drawn::default();
    let Some(item) = feed.item(id) else { return drawn };
    let mut y = 12.;
    let mut laid = Laid { width: row, ..Default::default() };
    // Attachments: pictures share a row height (`clamp(116px, 16vh, 168px)`, the window's
    // `vh` as the shell's pages have it) at their own proportions, files are 220 × 44 cards;
    // right-aligned, 8 apart, wrapping. A picture not read yet is asked for and stands at 4:3
    // until it is.
    let files: Vec<&serde_json::Value> = item.attachments.iter().flatten().collect();
    // Artefatti v3: this Mac's chat draws its artifacts as tiles among the pictures, at their
    // height in the things' own proportions; another Computer's, as labels in its text.
    let artifacts = cadrega_core_client::artifacts::artifacts_of(item.rest.get("artifacts").unwrap_or(&serde_json::Value::Null));
    let (tiled, labelled) = match log.artifact_tiles {
        Some(_) => (artifacts, Vec::new()),
        None => (Vec::new(), artifacts),
    };
    if !files.is_empty() || !tiled.is_empty() {
        let picture_h = (window_h * 0.16).clamp(116., 168.);
        let null = serde_json::Value::Null;
        let mut boxes: Vec<(f32, f32, bool, &serde_json::Value)> = Vec::new();
        for f in &files {
            let kind = f.get("type").and_then(|t| t.as_str()).unwrap_or_default();
            let viewable = matches!(kind, "image/png" | "image/jpeg" | "image/gif" | "image/webp");
            let fid = f.get("id").and_then(|v| v.as_str()).unwrap_or_default();
            if viewable {
                let natural = log.pictures.get(fid).copied();
                if natural.is_none() && !log.wanted.iter().any(|(w, _)| w == fid) {
                    log.wanted.push((fid.to_string(), kind.to_string()));
                }
                let (iw, ih) = natural.unwrap_or((4., 3.));
                let inner = picture_h - 2.;
                boxes.push(((inner * iw / ih.max(1.) + 2.).min(row), picture_h, true, f));
            } else {
                boxes.push((220f32.min(row), 44., false, f));
            }
        }
        // The tiles after the files, each standing for its artifact by its place among them.
        let first_tile = boxes.len();
        for r in &tiled {
            let thumb = log.artifact_tiles.and_then(|tiles| tiles.known.get(&r.key()));
            boxes.push((crate::artifact_thumbs::tile_size(r, thumb, picture_h).0.min(row), picture_h, false, &null));
        }
        let mut placed_boxes = 0usize;
        // Rows of what fits, from the right.
        let mut lines: Vec<Vec<(f32, f32, bool, &serde_json::Value)>> = vec![Vec::new()];
        let mut used = 0.;
        for b in boxes {
            if !lines.last().unwrap().is_empty() && used + 8. + b.0 > row {
                lines.push(Vec::new());
                used = 0.;
            }
            used += if lines.last().unwrap().is_empty() { b.0 } else { b.0 + 8. };
            lines.last_mut().unwrap().push(b);
        }
        for line in lines {
            let height = line.iter().map(|b| b.1).fold(0., f32::max);
            let total: f32 = line.iter().map(|b| b.0).sum::<f32>() + 8. * (line.len().saturating_sub(1)) as f32;
            let mut x = row - total;
            for (w, h, picture, f) in line {
                let rect = Rect { x, y: y + height - h, w, h };
                let index = placed_boxes;
                placed_boxes += 1;
                if index >= first_tile {
                    let r = &tiled[index - first_tile];
                    let tile = lay_tile(shaper, look, log, &mut drawn, &mut laid, r, rect);
                    drawn.attachments.push(tile);
                    x += w + 8.;
                    continue;
                }
                let fid = f.get("id").and_then(|v| v.as_str()).unwrap_or_default().to_string();
                let mut a = Attachment { id: fid, rect, picture, texts: Vec::new(), icon: None, alt: String::new(), href: None, artifact: None };
                if !picture {
                    // `.attachment-file`: its icon 24 px, its name 13 px and its kind and size
                    // 11 px on 20 px lines, 12 px in and 10 px from its icon.
                    let name = f.get("name").and_then(|v| v.as_str()).unwrap_or_default();
                    let size = f.get("size").and_then(|v| v.as_f64()).unwrap_or(0.);
                    let ext = name.rsplit('.').next().unwrap_or_default().to_uppercase();
                    a.icon = Some(drawn.icons.len());
                    drawn.icons.push(Icon { name: "file", rect: Rect { x: x + 13., y: rect.y + 10., w: 24., h: 24. }, color: look.file_icon, hover: false, button: None });
                    let text_w = w - 2. - 24. - 24. - 10.;
                    for (text, size_px, color, role, dy) in [(name.to_string(), 13., look.ink, "span", 2.), (format!("{ext} · {}", file_size(size)), 11., look.file_meta, "small", 22.)] {
                        let p = label(shaper, look, &text, size_px, 20., 400, color, false);
                        a.texts.push(laid.texts.len());
                        push_label(&mut laid, p, x + 47., rect.y + dy, role);
                        // Ellipsis at the card's width (`text-overflow: ellipsis`): cut, here.
                        if let Some(t) = laid.texts.last_mut() {
                            t.clip = Some(Rect { x: x + 47., y: rect.y + dy, w: text_w, h: 20. });
                            t.width = t.width.min(text_w);
                        }
                    }
                    // The name and the kind share their column (`.file-meta`, a flex column):
                    // as wide as the wider, within the card.
                    let n = laid.boxes.len();
                    let column = laid.boxes[n - 2].rect.w.max(laid.boxes[n - 1].rect.w).min(text_w);
                    for b in &mut laid.boxes[n - 2..] {
                        b.rect.w = column;
                    }
                }
                drawn.attachments.push(a);
                x += w + 8.;
            }
            y += height + 8.;
        }
    }
    // Attached chats open the message's text: a mark and a title each, in the message's type
    // (its mark 1em), inline boxes that wrap as its words do (`.chat-mention`, layout.rs).
    let chats: Vec<_> = crate::references::Chip::in_item(item, log.references.visit).collect();
    // Then the artifacts it carries (Artefatti v3), each its kind's glyph and its words.
    let pills: Vec<Pill> = chats.into_iter().map(Pill::Chat).chain(labelled.into_iter().map(Pill::Artifact)).collect();
    let em = if look.narrow { super::style::USER_NARROW_SIZE } else { super::style::PROSE_SIZE };
    let titles: Vec<super::text::Paragraph<Glyphs>> = pills
        .iter()
        .map(|pill| {
            let words = match pill { Pill::Chat(chip) => log.references.label(chip), Pill::Artifact(a) => crate::artifact_thumbs::label(a) };
            label(shaper, look, &words, em, super::style::USER_LINE, 400, look.mention, false)
        })
        .collect();
    let atoms: Vec<f32> = titles.iter().map(|p| em + super::layout::MENTION_GAP + p.max_width).collect();
    if !cadrega_transcript::js::blank(&item.text) || !pills.is_empty() {
        let bubble = super::layout::user_with(shaper, look, &item.text, row, &atoms);
        let h = bubble.height;
        let mut bubble = bubble;
        shift(&mut bubble, 0., y);
        let base = laid.texts.len();
        laid.texts.extend(bubble.texts);
        laid.decos.extend(bubble.decos);
        let b0 = laid.boxes.len();
        laid.boxes.extend(bubble.boxes.into_iter().map(|mut b| {
            b.text = b.text.map(|t| t + base);
            b.parent = b.parent.map(|p| p + b0);
            b
        }));
        laid.bubble = bubble.bubble;
        // Each chat where its atom is, on whichever line that is: its mark, its title cut to
        // its box (`text-overflow: ellipsis`), its button. One under the line the bubble is
        // cut at is neither drawn nor pressed.
        let places = laid.texts.get(base).map(|t| super::layout::mention_boxes(t, em)).unwrap_or_default();
        for ((pill, mut title), place) in pills.iter().zip(titles).zip(places) {
            let Some(place) = place else { continue };
            // In a message cut at its fourth line the last lines dissolve, and their chats so.
            let color = look.mention.opacity(place.fade);
            if place.fade < 1. {
                for style in &mut title.styles {
                    style.color = color;
                }
            }
            let icon = drawn.icons.len();
            let (glyph, button) = match pill {
                Pill::Chat(chat) => ("chatBubble", Some((place.rect, Action::OpenChatReference(chat.clone())))),
                Pill::Artifact(a) => (a.glyph(), None),
            };
            drawn.icons.push(Icon { name: glyph, rect: place.icon, color, hover: false, button });
            let dots = (title.max_width > place.title.w + 0.01).then(|| label(shaper, look, "…", em, super::style::USER_LINE, 400, color, false));
            let cut = dots.as_ref().and_then(|d| super::layout::ellipsis_cut(&title, place.title.w, d.max_width).map(|(_, x)| x));
            let title_index = laid.texts.len();
            push_label(&mut laid, title, place.title.x, place.title.y, "chat-mention-title");
            // The title's box is what its chat leaves it; its text stays whole, for who reads
            // it out, and is drawn up to the ellipsis.
            let shown = cut.unwrap_or(place.title.w);
            if let Some(tb) = laid.texts.last_mut() {
                tb.clip = Some(Rect { w: shown, ..place.title });
                tb.width = tb.width.min(place.title.w);
            }
            if let Some(b) = laid.boxes.last_mut() {
                b.rect.w = b.rect.w.min(place.title.w);
            }
            if let Some(dots) = dots.filter(|d| shown + d.max_width <= place.title.w + 0.01) {
                laid.texts.push(TextBox { x: place.title.x + shown, y: place.title.y, width: dots.max_width, para: dots, role: Role::Marker, tag: "span", path: String::new(), clip: Some(place.title) });
            }
            drawn.mentions.push(Mention { icon, title: title_index, artifact: matches!(pill, Pill::Artifact(_)) });
        }
        y += h + 8.;
    }
    if item.modes.contains(&cadrega_core_client::composer::TurnMode::Goal) {
        let caption = label(shaper, look, cadrega_i18n::t("composer.goal.sent"), 14., 20., 400, look.muted, false);
        let left = (row - caption.max_width - 4.).max(21.);
        drawn.icons.push(Icon { name: "inline/command-goal", rect: Rect { x: left - 21., y: y + 2.5, w: 15., h: 15. }, color: look.muted, hover: false, button: None });
        push_label(&mut laid, caption, left, y, "span");
        y += 24.;
    }
    // The actions: the receipt ("✓✓ 3 ore fa ·"), copy, fork; from the right, 4 px past the row.
    let top = y - 4.;
    drawn.hover_from = laid.texts.len();
    let mut right = row + 4.;
    let fork = Rect { x: right - ACTION, y: top, w: ACTION, h: ACTION };
    // Sent while the agent worked: the middle of a turn, which no provider forks yet (disabled,
    // `.turn-action:disabled { opacity: .38 }`).
    let steer = item.user_input.is_some();
    let fork_color = if steer { gpui::Hsla { a: look.muted.a * 0.38, ..look.muted } } else { look.muted };
    drawn.icons.push(Icon { name: "forkChat", rect: centred(fork, 17.), color: fork_color, hover: true, button: (!steer).then(|| (fork, Action::Fork(id.to_string()))) });
    right -= ACTION + 2.;
    if !cadrega_transcript::js::blank(&item.text) {
        let copy = Rect { x: right - ACTION, y: top, w: ACTION, h: ACTION };
        // Copied: a check for a moment (`copied ? "check" : "copy"`).
        let copied = log.copied.get(id).is_some_and(|until| *until > now);
        drawn.icons.push(Icon { name: if copied { "check" } else { "copy" }, rect: centred(copy, 17.), color: look.muted, hover: true, button: Some((copy, Action::CopyMessage(id.to_string()))) });
        right -= ACTION + 2.;
    }
    let seen = match &item.user_input {
        Some(input) => input.get("seenAt").and_then(|v| v.as_f64()).or_else(|| (input.get("delivery").and_then(|d| d.as_str()) == Some("new_turn")).then_some(item.created_at).flatten()),
        None => item.created_at,
    };
    if let Some(at) = seen {
        right -= 6.;
        let dot = label(shaper, look, "·", 15., 21., 400, look.muted, true);
        let words = label(shaper, look, &receipt_time(at, now), 15., 21., 400, look.muted, true);
        let dot_w = dot.max_width;
        let words_w = words.max_width;
        let dot_x = right - dot_w;
        let words_x = dot_x - 4. - 5. - words_w;
        let icon_x = words_x - 5. - 17.;
        let text_y = top + (ACTION - 21.) / 2.;
        if log.settings.activity_at.is_some() && !log.settings.frozen {
            let age = now - at;
            let unit = if age < 3_600_000. { 60_000. } else if age < 86_400_000. { 3_600_000. } else { 86_400_000. };
            drawn.clocks.push((laid.texts.len(), worklog::out::next_label_change(at, now, unit)));
        }
        push_label(&mut laid, words, words_x, text_y, "span");
        laid.texts.push(TextBox { x: dot_x, y: text_y, width: dot_w, para: dot, role: Role::Marker, tag: "span", path: String::new(), clip: None });
        drawn.icons.push(Icon { name: "checkDouble", rect: Rect { x: icon_x, y: top + 6.5, w: 17., h: 17. }, color: look.muted, hover: true, button: None });
    }
    y = top + ACTION - 8. + 22.;
    laid.height = y;
    drawn.laid = std::sync::Arc::new(laid);
    drawn
}

fn centred(r: Rect, size: f32) -> Rect {
    Rect { x: r.x + (r.w - size) / 2., y: r.y + (r.h - size) / 2., w: size, h: size }
}

/// Whether an item is an answer still rolling in (its smoothed text behind its text).
pub fn rolling(item: &cadrega_core_client::Item) -> bool {
    item.kind == ItemKind::Assistant && item.status == ItemStatus::Running
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kit::{Mode, style::StyleDoc};
    use crate::timeline::{access, layout::copy_text, text::tests::Fixed};

    #[test]
    fn reply_code_copies_only_its_source_and_header_is_never_selected() {
        let look = Look::new(Mode::Dark, StyleDoc::flat(), None);
        let src = "Prima.\n\n```rust file.rs\n  fn main() {\n\tprintln!(\"ciao, città!\");  \n}\n\n```\n\n> ~~~text\n> Testo con **asterischi**\n> ~~~\n\nFine.";
        let (mut laid, _) = answer_at(&mut Fixed, &look, &[parse(src)], 230.);
        let buttons = code_buttons(&mut Fixed, &look, &mut laid, "prose:1:0", false, |key| key == "prose:1:0/code#1");
        assert_eq!(buttons.len(), 2);
        assert_eq!((buttons[0].name, buttons[1].name), ("check", "copy"));
        let mut copied = Vec::new();
        for icon in &buttons {
            let Some((hit, Action::CopyCode { block, index })) = &icon.button else { panic!("no copy control") };
            assert_eq!(block, "prose:1:0");
            assert!(hit.y + hit.h <= laid.texts[*index].y && hit.x + hit.w <= laid.width);
            assert!(laid.texts[*index].para.max_width <= laid.texts[*index].width + 0.1);
            copied.push(code_text(&laid, *index).unwrap());
        }
        assert_eq!(copied, ["  fn main() {\n\tprintln!(\"ciao, città!\");  \n}\n", "Testo con **asterischi**"]);
        assert_eq!(laid.texts.iter().filter(|t| t.role == Role::Marker).map(|t| t.para.text.as_str()).collect::<Vec<_>>(), ["rust", cadrega_i18n::t("shell.timeline.plainText"), cadrega_i18n::t("shell.timeline.copied"), cadrega_i18n::t("shell.menu.copy")]);
        let all = copy_text(&laid.texts, (0, 0), (laid.texts.len(), 0));
        assert_eq!(all, format!("Prima.\n\n{}\n{}\nFine.", copied[0], copied[1]));
        let mut ax = Vec::new();
        for node in &access::prose_nodes("prose:1:0", &laid, &buttons) {
            node.walk(&mut |n, _| if let Some(access::Press::Button(action)) = &n.press {
                assert_eq!(n.label, cadrega_i18n::t("shell.timeline.copyBlock"));
                ax.push((n.frame, action.clone()));
            });
        }
        assert_eq!(ax, buttons.iter().filter_map(|b| b.button.clone()).collect::<Vec<_>>());
    }

    #[test]
    fn reply_code_waits_for_the_fence_and_works_in_a_narrow_chat() {
        let look = Look::new(Mode::Light, StyleDoc::flat(), None);
        let mut heights = Vec::new();
        for (src, open) in [("~~~html\n<p>ok</p>", true), ("~~~html\n<p>ok</p>\n~~~", false)] {
            let (mut laid, _) = answer_at(&mut Fixed, &look, &chunk_docs(src, open, true), 260.);
            heights.push(laid.height);
            assert_eq!(laid.texts[1].para.text, "html");
            assert_eq!(code_buttons(&mut Fixed, &look, &mut laid, "prose:1:0", open, |_| false).len(), usize::from(!open));
        }
        assert_eq!(heights[0], heights[1]);
        let (mut laid, _) = answer_at(&mut Fixed, &look, &[parse("~~~\nabc\n~~~\n\n~~~\n~~~")], 70.);
        let icons = code_buttons(&mut Fixed, &look, &mut laid, "prose:1:0", false, |_| false);
        assert_eq!(icons.len(), 1);
        assert_eq!(icons[0].button.as_ref().unwrap().0.w, ACTION);
        assert!(laid.texts.iter().all(|t| t.role != Role::Marker));
    }

    /// A chat of `runs` turns as `Feed::frame` leaves it: each a person's message, a band of
    /// messages between chats and the run's work (an entry, a tail), with their records, their
    /// turn (the last one running) and the work row's place.
    fn feed_of(runs: usize) -> Feed {
        use cadrega_transcript::disclosure::RowPlace;
        use cadrega_transcript::{Direction, MessagesRow, WorkRow};
        let mut feed = Feed::new("chat", "reader");
        for n in 0..runs {
            let run = format!("run-{n}");
            let last = n + 1 == runs;
            let mut record = |id: String, kind: &str| {
                let seq = feed.timeline.items.len() as u64 + 1;
                let item = serde_json::json!({ "id": id, "conversationId": "chat", "runId": run, "kind": kind, "status": "completed", "text": format!("the text of {id}"), "seq": seq, "order": seq });
                feed.timeline.items.insert(id, serde_json::from_value(item).unwrap());
            };
            for (id, kind) in [("user", "user"), ("card", "user"), ("tool", "tool"), ("answer", "assistant")] {
                record(format!("{id}-{n}"), kind);
            }
            let turn = serde_json::json!({ "id": run, "status": if last { "running" } else { "completed" } });
            feed.timeline.turns.insert(run.clone(), serde_json::from_value(turn).unwrap());
            let entry = |id: String| WorkEntry { id: format!("entry:{id}"), ids: vec![id], approvals: Default::default(), kind: None };
            feed.rows.push(TranscriptRow::User { id: format!("user-{n}") });
            feed.rows.push(TranscriptRow::Messages(MessagesRow { id: format!("messages:card-{n}"), run_id: run.clone(), direction: Direction::Out, ids: vec![format!("card-{n}")] }));
            feed.rows.push(TranscriptRow::Work(WorkRow {
                id: format!("work:{run}"),
                run_id: run,
                continuation: false,
                has_run_work: true,
                entries: vec![entry(format!("tool-{n}"))],
                tail: vec![entry(format!("answer-{n}"))],
                voice: None,
                fold: None,
                answer: None,
            }));
            feed.places.extend([None, None, Some(RowPlace { last_segment: true, latest: last, partial: n == 0, edge: last })]);
        }
        feed
    }

    /// Every piece of the work log a feed's rows give, each with its row's place among them.
    fn log_specs(feed: &Feed) -> Vec<Spec> {
        let mut out = Vec::new();
        for (r, row) in feed.rows.iter().enumerate() {
            let pieces: Vec<Option<Piece>> = match row {
                TranscriptRow::User { .. } | TranscriptRow::Messages(_) => vec![None],
                TranscriptRow::Work(w) => vec![
                    Some(Piece::Section),
                    Some(Piece::Entries { ids: w.entries.iter().map(|e| e.id.clone()).collect(), first: true }),
                    Some(Piece::Tail(w.tail[0].id.clone())),
                    Some(Piece::Actions { answer: w.tail[0].ids.clone(), latest: false }),
                    Some(Piece::Footer),
                ],
            };
            for (n, piece) in pieces.into_iter().enumerate() {
                out.push(Spec { key: format!("log:{}:{n}", row.id()), row: r, row_id: row.id().to_string(), kind: Kind::Log { row: row.id().to_string(), piece }, gap: 0., estimate: 0. });
            }
        }
        out
    }

    #[test]
    fn a_log_piece_s_signature_is_the_same_wherever_its_row_is_looked_for() {
        let now = 1_793_626_200_250.;
        let copied = HashMap::new();
        let copies = Copies { until: &copied, now };
        let mut feed = feed_of(5);
        let specs = log_specs(&feed);
        let at = |spec: &Spec, row: usize| Spec { row, ..spec.clone() };
        // Past the rows no hint holds: the row is found by its id among them all, as every
        // signature was before a block's place was read.
        let searched = |feed: &Feed, spec: &Spec| signature(feed, &at(spec, usize::MAX), now, copies);
        let rows = feed.rows.len();
        for spec in &specs {
            let exact = signature(&feed, spec, now, copies);
            assert_eq!(exact, searched(&feed, spec), "{}: at its row", spec.key);
            // A hint on another row, on the last, past them.
            for wrong in [0, spec.row.saturating_sub(1), spec.row + 1, rows - 1, rows] {
                assert_eq!(signature(&feed, &at(spec, wrong), now, copies), exact, "{}: hinted at {wrong}", spec.key);
            }
        }
        // The signature is of the row's own place and records: a hint read without its id would
        // show here.
        let sections: Vec<u64> = specs.iter().filter(|s| matches!(s.kind, Kind::Log { piece: Some(Piece::Section), .. })).map(|s| signature(&feed, s, now, copies)).collect();
        assert_eq!(sections.iter().collect::<std::collections::HashSet<_>>().len(), sections.len());
        // The rows made again with a page of history before them: every block's place is stale
        // by its three rows until the blocks are made again, and says the same.
        let earlier = feed_of(1);
        feed.rows.splice(0..0, earlier.rows.iter().cloned().map(|row| match row {
            TranscriptRow::User { id } => TranscriptRow::User { id: format!("earlier-{id}") },
            TranscriptRow::Messages(band) => TranscriptRow::Messages(cadrega_transcript::MessagesRow { id: format!("earlier-{}", band.id), ..band }),
            TranscriptRow::Work(work) => TranscriptRow::Work(cadrega_transcript::WorkRow { id: format!("earlier-{}", work.id), ..work }),
        }));
        feed.places.splice(0..0, earlier.places.iter().copied());
        for spec in &specs {
            let stale = signature(&feed, spec, now, copies);
            assert_eq!(stale, signature(&feed, &at(spec, spec.row + 3), now, copies), "{}: its place moved", spec.key);
            assert_eq!(stale, searched(&feed, spec), "{}: its place moved, found by its id", spec.key);
        }
        // Its place among the rows is in it: read at the row's own index, not at the hint's.
        let section = specs.iter().find(|s| s.row == 2 && matches!(s.kind, Kind::Log { piece: Some(Piece::Section), .. })).unwrap();
        let before = signature(&feed, section, now, copies);
        feed.places[5] = feed.places[5].map(|p| cadrega_transcript::disclosure::RowPlace { latest: !p.latest, ..p });
        let moved = signature(&feed, section, now, copies);
        assert_ne!(moved, before, "the place of the row where it is now");
        feed.places[2] = feed.places[2].map(|p| cadrega_transcript::disclosure::RowPlace { latest: !p.latest, ..p });
        assert_eq!(signature(&feed, section, now, copies), moved, "not the place of the row now at its hint");
        // Their rows gone from the rows: none found, whatever each block's place.
        feed.rows.truncate(3);
        feed.places.truncate(3);
        for spec in &specs {
            assert_eq!(signature(&feed, spec, now, copies), searched(&feed, spec), "{}: its row gone", spec.key);
        }
    }

    /// The blocks `specs` makes of a feed in a view, a column 700 px wide.
    fn blocks_of(feed: &Feed, view: TranscriptView, now: f64) -> Vec<Spec> {
        specs(feed, view, 700., &HashMap::new(), &mut Chunks::new(), now)
    }

    #[test]
    fn goal_badges_are_drawn_on_the_user_and_the_completed_answer() {
        struct Host;
        impl gpui::Render for Host {
            fn render(&mut self, _: &mut gpui::Window, _: &mut gpui::Context<Self>) -> impl gpui::IntoElement { gpui::div() }
        }
        let mut app = gpui::TestAppContext::single();
        app.update(crate::timeline::fonts::register);
        let (_, cx) = app.add_window_view(|_, _| Host);
        let mut feed = feed_of(3);
        feed.timeline.items["user-1"].modes.push(cadrega_core_client::composer::TurnMode::Goal);
        feed.timeline.items["user-0"].modes.push(cadrega_core_client::composer::TurnMode::Plan);
        feed.timeline.items["answer-1"].goal_completed = serde_json::from_value(serde_json::json!({"elapsedSeconds":9})).unwrap();
        let style = crate::kit::style::StyleDoc::certified_one("fume").unwrap();
        let look = Look::new(crate::kit::Mode::Dark, &style, None);
        let work = worklog::WorkLook::new(crate::kit::Mode::Dark, &style, None, false);
        cx.update(|window, _| {
            let mut shaper = GpuiShaper::new(window.text_system().clone());
            for view in [TranscriptView::Reasoning, TranscriptView::Compact] {
                let mut log = LogCx {
                    references: &Default::default(), look: &work,
                    data: worklog::Data { items: &feed.timeline.items, turns: &feed.timeline.turns, summaries: &HashMap::new(), executions: &[], extra: &Default::default(), tint: None, latest: None },
                    settings: worklog::Settings { view, serves: Default::default(), viewport: 1000., reduced_motion: false, frozen: true, activity_at: None, plan_docked: false },
                    disclosures: &mut Default::default(), states: &mut HashMap::new(), pictures: &HashMap::new(), wanted: &mut vec![], copied: &HashMap::new(), islands: &HashMap::new(), editing: None, artifact_tiles: None,
                };
                let specs = blocks_of(&feed, view, 5000.);
                let mut draw = |id: &str| lay_out(&mut shaper, &look, &mut log, &feed, specs.iter().find(|s| s.key == id).unwrap(), 700., 900., 5000.);
                let user = draw("user:user-1");
                assert!(user.icons.iter().any(|i| i.name == "inline/command-goal" && !i.hover));
                assert!(user.laid.texts[..user.hover_from].iter().any(|t| t.para.text.as_str() == cadrega_i18n::t("composer.goal.sent")));
                assert!(!draw("user:user-0").icons.iter().any(|i| i.name == "inline/command-goal"));
                let out = draw("actions:run-1").out.unwrap();
                let block = out.blocks.iter().find(|b| b.role == "goal-completed").unwrap();
                assert_eq!(out.texts[block.text.unwrap()].para.text.to_string(), cadrega_i18n::tf("composer.goal.achieved", &[("duration", "9s")]));
            }
        });
    }

    #[test]
    fn a_copy_changes_the_signature_of_the_copied_block_alone() {
        let now = 1_793_626_200_250.;
        let mut feed = feed_of(4);
        for (n, item) in feed.timeline.items.values_mut().enumerate() {
            item.created_at = Some(now - 90_000. + n as f64);
        }
        let none = HashMap::new();
        for view in [TranscriptView::Reasoning, TranscriptView::Compact] {
            let blocks = blocks_of(&feed, view, now);
            let quiet: Vec<u64> = blocks.iter().map(|b| signature(&feed, b, now, Copies { until: &none, now })).collect();
            // A person's message copied: its check; an answer copied: its turn's «Copiato».
            for (record, copied_block) in [("user-2", "user:user-2"), ("answer-1", "actions:run-1")] {
                assert!(blocks.iter().any(|b| b.key == copied_block), "{view:?}: {copied_block}");
                let copied = HashMap::from([(record.to_string(), now + 1400.)]);
                for (b, quiet) in blocks.iter().zip(&quiet) {
                    let showing = signature(&feed, b, now, Copies { until: &copied, now });
                    assert_eq!(showing != *quiet, b.key == copied_block, "{view:?}, {record} copied: {}", b.key);
                    // Its check gone, the block is as it was: the chat is not laid out again.
                    assert_eq!(signature(&feed, b, now + 1400., Copies { until: &copied, now: now + 1400. }), signature(&feed, b, now + 1400., Copies { until: &none, now: now + 1400. }), "{}", b.key);
                }
            }
        }
    }

    #[test]
    fn a_running_run_s_entries_read_the_clock_only_where_they_show_a_time() {
        let now = 1_793_626_200_250.;
        let none = HashMap::new();
        let copies = |now| Copies { until: &none, now };
        let mut feed = feed_of(2);
        let entries = |feed: &Feed| blocks_of(feed, TranscriptView::Reasoning, now).into_iter().find(|b| b.key == "log:entry:tool-1").unwrap();
        let section = blocks_of(&feed, TranscriptView::Compact, now).into_iter().find(|b| b.key == "log:work:run-1").unwrap();
        // The run runs; its settled tool shows no time: the piece holds whatever the clock says.
        let piece = entries(&feed);
        assert_eq!(signature_until(&feed, &piece, now, copies(now)).1, f64::INFINITY);
        assert_eq!(signature(&feed, &piece, now + 5_000., copies(now + 5_000.)), signature(&feed, &piece, now, copies(now)));
        // The run's header shows its clock: by the second, until the next.
        let (header, until) = signature_until(&feed, &section, now, copies(now));
        assert_eq!(until, now.div_euclid(1000.) * 1000. + 999.);
        assert_eq!(signature(&feed, &section, until - 1., copies(until - 1.)), header);
        assert_ne!(signature(&feed, &section, until + 2., copies(until + 2.)), header);
        // Still at work, or a notice: the piece reads the second.
        for (status, kind) in [("running", "tool"), ("completed", "notice")] {
            let item = feed.timeline.items.get_mut("tool-1").unwrap();
            *item = serde_json::from_value(serde_json::json!({ "id": "tool-1", "conversationId": "chat", "runId": "run-1", "kind": kind, "status": status, "text": "", "seq": 99, "order": 99 })).unwrap();
            let piece = entries(&feed);
            let (at_now, until) = signature_until(&feed, &piece, now, copies(now));
            assert_eq!(until, now.div_euclid(1000.) * 1000. + 999., "{status} {kind}");
            assert_ne!(signature(&feed, &piece, now + 1_000., copies(now + 1_000.)), at_now, "{status} {kind}");
        }
        // The run ended: no clock at all.
        feed.timeline.turns.get_mut("run-1").unwrap().status = TurnStatus::Completed;
        assert_eq!(signature_until(&feed, &entries(&feed), now, copies(now)).1, f64::INFINITY);
    }

    /// Smart Continuity: the session bridge's receipt comes on a «Modello» notice already drawn,
    /// as an `item.update` that leaves its text (and so its length) as it was. The pieces that
    /// draw the notice are laid out again for it, and nothing else of the chat.
    #[test]
    fn a_bridge_receipt_pushed_on_a_notice_lays_its_piece_out_again() {
        let now = 1_793_626_200_250.;
        let none = HashMap::new();
        let copies = Copies { until: &none, now };
        let notice = serde_json::json!({ "id": "tool-0", "conversationId": "chat", "runId": "run-0", "kind": "notice", "title": "Modello", "text": "Claude · Fable 5.2", "status": "completed", "provider": "claude", "seq": 3, "order": 3 });
        let update = serde_json::json!({ "type": "item.update", "seq": 90, "conversationId": "chat", "itemId": "tool-0",
            "patch": { "bridge": { "mode": "short_bridge", "missed": 3, "fromOrdinal": 1, "toOrdinal": 3, "afterSeq": 0, "throughSeq": 2, "providers": ["codex"], "chars": 500, "truncated": false, "masked": 0 } } });
        let event = cadrega_core_client::SavedEvent::from_value(update).unwrap();
        for view in [TranscriptView::Reasoning, TranscriptView::Compact] {
            // The first turn's tool is its «Modello» notice; that turn has ended (no clock in its pieces).
            let mut feed = feed_of(2);
            feed.timeline.items.insert("tool-0".into(), serde_json::from_value(notice.clone()).unwrap());
            let blocks = blocks_of(&feed, view, now);
            let quiet: Vec<u64> = blocks.iter().map(|b| signature(&feed, b, now, copies)).collect();
            let cadrega_transcript::Merged::Item(said) = cadrega_transcript::merge_item_event(feed.item("tool-0"), &event) else { panic!("not merged") };
            assert_eq!((said.text.as_str(), said.bridge.as_ref().map(|b| b.missed)), ("Claude · Fable 5.2", Some(3)));
            assert_eq!(cadrega_transcript::disclosure::notice_text(&said), "Claude · Fable 5.2 · il nuovo modello ha ricevuto in breve i 3 turni che non aveva visto");
            feed.timeline.items.insert("tool-0".into(), *said);
            let after = blocks_of(&feed, view, now);
            assert_eq!(after.iter().map(|b| &b.key).collect::<Vec<_>>(), blocks.iter().map(|b| &b.key).collect::<Vec<_>>(), "{view:?}: the same blocks");
            let changed: Vec<&Spec> = after.iter().zip(&quiet).filter(|(b, quiet)| signature(&feed, b, now, copies) != **quiet).map(|(b, _)| b).collect();
            assert!(!changed.is_empty(), "{view:?}: its piece is laid out again");
            assert!(changed.iter().all(|b| b.row_id == "work:run-0"), "{view:?}: {:?}", changed.iter().map(|b| &b.key).collect::<Vec<_>>());
            if view == TranscriptView::Reasoning {
                assert!(changed.iter().any(|b| b.key == "log:entry:tool-0"), "{:?}", changed.iter().map(|b| &b.key).collect::<Vec<_>>());
            }
        }
    }

    #[test]
    fn a_receipt_s_key_changes_exactly_when_its_words_do() {
        let at = 1_793_626_200_123.;
        let mut offsets: Vec<f64> = vec![-5_000., 0., 59_999., 60_000., 61_000., 3_599_999., 3_600_000., 7_200_000., 86_399_999., 86_400_000., 172_800_000., 950_400_000.];
        offsets.extend((0..2_000).map(|n| n as f64 * 61_237.7));
        for a in &offsets {
            let (key, until) = receipt_key(at, at + a);
            // Until its next change the words hold; just past it they do not.
            assert_eq!(receipt_time(at, until), receipt_time(at, at + a), "{a}");
            assert_ne!(receipt_time(at, until + 2.), receipt_time(at, at + a), "{a}");
            for b in offsets.iter().step_by(37) {
                assert_eq!(receipt_key(at, at + b).0 == key, receipt_time(at, at + b) == receipt_time(at, at + a), "{a} {b}");
            }
        }
    }

    #[test]
    fn a_piece_s_entries_are_found_among_its_ids_as_contains_finds_them() {
        let ids: Vec<String> = (0..80).rev().map(|n| format!("entry:{}", n * 7 % 83)).collect();
        for k in [0, 1, 5, 32, 33, 80] {
            let some = &ids[..k];
            let among = Among::new(some);
            for n in 0..100 {
                let id = format!("entry:{n}");
                assert_eq!(among.has(&id), some.contains(&id), "{k}: {id}");
            }
        }
    }

    #[test]
    fn receipts_say_it_as_the_web_does() {
        let now = 1_793_626_200_000.;
        assert_eq!(receipt_time(now - 10_000., now), "Ora");
        assert_eq!(receipt_time(now - 60_000., now), "1 minuto fa");
        assert_eq!(receipt_time(now - 21. * 60_000., now), "21 minuti fa");
        assert_eq!(receipt_time(now - 3. * 3_600_000., now), "3 ore fa");
        assert_eq!(receipt_time(now - 26. * 3_600_000., now), "Ieri");
    }

    #[test]
    fn streaming_cuts_read_from_the_tail_are_those_read_whole() {
        let mut text = String::new();
        for i in 0..6 {
            text.push_str(&format!("## Parte {i}\n\nUna riga di **prosa** e `codice`.\nE un'altra.\n\n- uno\n- due\n  - tre\n\n1. a\n\n2. b\n\n```rust\nfn f() {{}}\n\n```\n\n> citato\n> ancora\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n"));
        }
        let mut before: Option<Cuts> = None;
        let mut end = 0;
        while end < text.len() {
            end = (end + 7).min(text.len());
            while !text.is_char_boundary(end) {
                end += 1;
            }
            let prefix = &text[..end];
            let (starts, cuts) = streaming_cuts(prefix, before.as_ref());
            let (whole_starts, whole) = streaming_cuts(prefix, None);
            assert_eq!(cuts, whole, "at {end}");
            assert_eq!(starts, whole_starts, "at {end}");
            let full: Vec<String> = streaming_blocks(prefix).into_iter().map(|b| b.text).collect();
            assert_eq!(cuts.iter().map(|c| c.src.to_string()).collect::<Vec<_>>(), full, "at {end}");
            before = Some(Cuts { seq: 0, len: prefix.len(), streaming: true, head: head_of(prefix, &starts), starts, cuts: std::rc::Rc::new(cuts) });
        }
    }

    #[test]
    fn streaming_cuts_of_a_text_replaced_are_read_whole() {
        let cuts_of = |text: &str, before: Option<&Cuts>| {
            let (starts, cuts) = streaming_cuts(text, before);
            Cuts { seq: 0, len: text.len(), streaming: true, head: head_of(text, &starts), starts, cuts: std::rc::Rc::new(cuts) }
        };
        let old = "uno\n\ndue\n\ntre\n\nquattro";
        let before = cuts_of(old, None);
        assert_eq!(before.starts, [0, 5, 10, 15]);
        // Grown at its end: the blocks before the next to last are kept as they were.
        let grown = format!("{old} e cinque");
        assert_eq!(streaming_cuts(&grown, Some(&before)), streaming_cuts(&grown, None));
        // Another text as long, where the next to last block began inside a character: read whole.
        let other = "uno\n\ndue\n\u{e8}\u{e8}\u{e8}\u{e8}\u{e8}\u{e8}\u{e8}";
        assert!(other.len() >= old.len() && !other.is_char_boundary(10));
        assert_eq!(streaming_cuts(other, Some(&before)), streaming_cuts(other, None));
        // Its first block another's, the one before the next to last still where it was: the
        // pieces of the text before are not kept.
        let changed = "UNO\n\ndue\n\ntre\n\nquattro e cinque";
        let (_, cuts) = streaming_cuts(changed, Some(&before));
        assert_eq!(&*cuts[0].src, "UNO\n");
        assert_eq!(streaming_cuts(changed, Some(&before)), streaming_cuts(changed, None));
    }

    #[test]
    fn answers_are_cut_where_streaming_cuts_them_and_never_move() {
        let para = "word ".repeat(80);
        let text: String = (0..12).map(|i| format!("{i} {para}")).collect::<Vec<_>>().join("\n\n");
        let chunks = prose_chunks(&text, false);
        assert!(chunks.len() >= 3, "{}", chunks.len());
        // Each piece keeps its last line's end: the text is the pieces with the blank lines between.
        assert_eq!(chunks.iter().map(|c| c.0.clone()).collect::<Vec<_>>().join("\n"), text);
        // Growing the text changes only the last piece.
        let longer = format!("{text} more words");
        let again = prose_chunks(&longer, false);
        assert_eq!(chunks[..chunks.len() - 1], again[..chunks.len() - 1]);
        // A reference definition keeps the answer whole.
        assert_eq!(prose_chunks(&format!("{text}\n\n[a]: https://example.com"), false).len(), 1);
        // Streaming, every block on its own; the last alone grows.
        let streamed = prose_chunks(&text, true);
        assert_eq!(streamed.len(), 12);
        assert_eq!(prose_chunks(&longer, true)[..11], streamed[..11]);
    }
}

// ── Pages an agent showed (VisualSlot), the native list's islands ─────────────────────────

/// `.visual-block { margin: 6px 16px 14px }`.
pub const VISUAL_MARGIN_TOP: f32 = 6.;
pub const VISUAL_MARGIN_BOTTOM: f32 = 14.;
/// The box of a page nothing measured, and of one being written (VisualBlock's UNMEASURED,
/// STREAMING), until its page tells its height.
const VISUAL_UNMEASURED: f32 = 320.;
const VISUAL_STREAMING: f32 = 96.;

/// The pages these entries showed, as `Visuals` picks them: a show_widget or canvas_show call of
/// the run itself (no agent's), not one that drew nothing, finished with its page or still
/// writing it. (An app's page for a wallet tool is not an island yet.)
pub fn visuals(feed: &Feed, entries: &[WorkEntry]) -> Vec<String> {
    let mut out = Vec::new();
    for entry in entries {
        for id in &entry.ids {
            let Some(item) = feed.item(id) else { continue };
            if !is_visual(item) {
                continue;
            }
            let visual = item.rest.get("visual").filter(|v| !v.is_null());
            if visual.is_some_and(|v| v.get("empty").and_then(serde_json::Value::as_bool) == Some(true)) {
                continue;
            }
            if visual.is_none() && item.status != cadrega_core_client::ItemStatus::Running {
                continue;
            }
            out.push(id.clone());
        }
    }
    out
}

/// contracts' `isVisualTool`, and not an agent's record.
fn is_visual(item: &cadrega_core_client::Item) -> bool {
    let Some(activity) = &item.activity else { return false };
    let tool = activity.rest.get("tool").and_then(serde_json::Value::as_str).unwrap_or("");
    let server = activity.rest.get("server").and_then(serde_json::Value::as_str).unwrap_or("");
    // `/(^|__|\.|^cadrega_canvas_)(canvas_show|show_widget)$/` and the server named.
    let name = ["canvas_show", "show_widget"].iter().find_map(|n| tool.strip_suffix(n));
    let visual = name.is_some_and(|head| head.is_empty() || head.ends_with("__") || head.ends_with('.') || head == "cadrega_canvas_") && format!("{server} {tool}").contains("cadrega_canvas");
    activity.kind == "mcp" && visual && item.agent.is_none() && item.parent_item_id.is_none()
}

/// A page's frame in a text `room` wide: as wide as the page was laid out (no wider than the
/// text), at its ratio; the height its page told once it has.
pub fn visual_frame(feed: &Feed, item: &str, room: f32, told: Option<f32>) -> (f32, f32) {
    let visual = feed.item(item).and_then(|i| i.rest.get("visual").filter(|v| !v.is_null()).cloned());
    let width = visual.as_ref().and_then(|v| v.get("width")).and_then(serde_json::Value::as_f64).map_or(room, |w| w as f32);
    let height = visual.as_ref().and_then(|v| v.get("height")).and_then(serde_json::Value::as_f64).map(|h| h as f32).unwrap_or(if visual.is_some() { VISUAL_UNMEASURED } else { VISUAL_STREAMING });
    let w = width.min(room).max(1.);
    (w, told.unwrap_or(w * height / width.max(1.)))
}

/// Whether a page's record names a still for the list to draw in its place (VisualBlock's
/// `still`: a poster of either theme). A page the agent is still writing names none, nor does
/// one nothing could measure: such a page has nothing to show but itself (islands.rs).
pub fn names_still(feed: &Feed, item: &str) -> bool {
    let posters = feed.item(item).and_then(|i| i.rest.get("visual")).and_then(|v| v.get("posters"));
    posters.is_some_and(|p| ["dark", "light"].iter().any(|theme| p.get(theme).and_then(serde_json::Value::as_str).is_some_and(|file| !file.is_empty())))
}

fn visual_estimate(feed: &Feed, item: &str, prose_width: f32) -> f32 {
    VISUAL_MARGIN_TOP + visual_frame(feed, item, prose_width, None).1 + VISUAL_MARGIN_BOTTOM
}
