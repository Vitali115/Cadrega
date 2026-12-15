//! Artefatti v3: an attached artifact drawn as the thing it points to, in the native composer's
//! strip and on a sent message (the person's ask: «deve avere più o meno la forma del media»).
//! A tile at the height of the image attachments beside it, in the thing's own proportions
//! (clamped), its picture when there is one, a quiet sketch with its title when there is none
//! (a page, or while the picture is made), its kind's glyph in a corner so that it never reads as
//! a plain image; a whole canvas a small deck of up to three of its boards.
//!
//! The shape and the picture come from this Mac's core, one road for every kind
//! (`artifacts.thumb`, in the window's look): asked once per reference key and look and kept
//! (`Thumbs`); again after a moment while the picture is being made or when a call got no answer,
//! a bounded number of times each; at once when the canvas says a board's preview is made; when
//! next in sight after its canvas changed, the client connected again, or a picture it named would
//! not read. Pictures are read off the window's thread and kept within `PICTURES`, by last use,
//! never one in sight. Another Computer's chat asks nothing: its core refuses the command from
//! here, and its rows keep their plain label.
use cadrega_core_client::{ArtifactRef, artifacts::ArtifactThumb};
use gpui::{App, BorrowAppContext, RenderImage};
use serde_json::{Value, json};
use std::{collections::HashMap, sync::Arc, time::Duration};

/// Shared by the chip, the transcript tile and VoiceOver. The reference itself stays
/// unchanged, including any title the person supplied in a different language.
pub fn label(r: &ArtifactRef) -> String {
    match r {
        ArtifactRef::Page(p) if p.title.trim().is_empty() => cadrega_i18n::t("shell.panel.untitledPage").into(),
        ArtifactRef::Canvas(c) if c.board_id.as_deref().is_some_and(|id| !id.is_empty())
            && c.board_title.as_deref().is_none_or(|t| t.trim().is_empty()) => {
            let title = c.title.split_whitespace().collect::<Vec<_>>().join(" ");
            format!("{} · {}", cadrega_i18n::t("shell.panel.boardTitle"), if title.is_empty() { "Canvas" } else { &title })
        }
        _ => r.label(),
    }
}

pub fn kind_label(r: &ArtifactRef) -> &'static str {
    match r.kind_label() {
        "Pagina" => cadrega_i18n::t("shell.panel.pageTitle"),
        "Tavola" => cadrega_i18n::t("shell.panel.boardTitle"),
        kind => kind,
    }
}

/// The narrowest and the widest a tile is, as width over height: a long strip or a tall page
/// still reads as a tile beside the pictures.
pub const ASPECT_MIN: f32 = 0.6;
pub const ASPECT_MAX: f32 = 2.2;
/// How far each card of a deck stands off the one in front of it, and the most a deck shows.
pub const DECK_STEP: f32 = 4.;
pub const DECK_MAX: usize = 3;
/// The most times one reference is asked for while its picture is being made (the first ask
/// included), and the wait before each new ask: 1 s, 2 s, 4 s… at most 16 s.
pub const TRIES: u8 = 6;
/// A picture is kept no larger than this on its longest side (a tile is at most ~180 points
/// wide, at twice its points), and no file larger than this is read.
const PICTURE_SIDE: u32 = 480;
const MAX_BYTES: u64 = 32 << 20;
/// The most pictures kept read at once, the least recently read let go first (a tile in sight
/// again reads its file again).
pub const PICTURES: usize = 96;

/// The wait before the next ask of a picture still being made, after `tries` asks.
pub fn retry_delay(tries: u8) -> Duration {
    Duration::from_secs(1u64 << tries.saturating_sub(1).min(4))
}

/// A kind's proportions before its core has said any: a page is a sheet, a canvas a screen.
pub fn default_aspect(r: &ArtifactRef) -> f32 {
    match r {
        ArtifactRef::Page(_) => 0.75,
        ArtifactRef::Canvas(_) => 1.6,
        ArtifactRef::Widget(_) | ArtifactRef::Media(_) => 4. / 3.,
    }
}

/// A whole canvas, not one of its boards.
fn whole_canvas(r: &ArtifactRef) -> bool {
    matches!(r, ArtifactRef::Canvas(c) if c.board_id.as_deref().is_none_or(str::is_empty))
}

/// The proportions a tile's front card takes: the thing's own (its first cover board's, for a
/// whole canvas), clamped; its kind's until the core has said.
pub fn aspect(r: &ArtifactRef, thumb: Option<&ArtifactThumb>) -> f32 {
    let natural = thumb.and_then(|t| if whole_canvas(r) { t.stack.first().and_then(|c| size_of(c.w, c.h)).or_else(|| t.size()) } else { t.size() });
    natural.map_or(default_aspect(r), |(w, h)| (w / h) as f32).clamp(ASPECT_MIN, ASPECT_MAX)
}

fn size_of(w: f64, h: f64) -> Option<(f64, f64)> {
    (w.is_finite() && h.is_finite() && w > 0. && h > 0.).then_some((w, h))
}

/// How many cards the tile draws: a whole canvas its cover boards, at most three (two while its
/// core has not said, so that it reads as a canvas at once); anything else one.
pub fn deck(r: &ArtifactRef, thumb: Option<&ArtifactThumb>) -> usize {
    if !whole_canvas(r) {
        return 1;
    }
    match thumb {
        Some(t) => t.stack.len().clamp(1, DECK_MAX),
        None => 2,
    }
}

/// The tile's size at `height` (the image attachments' beside it): its front card's width at the
/// card's height, and the deck's steps.
pub fn tile_size(r: &ArtifactRef, thumb: Option<&ArtifactThumb>, height: f32) -> (f32, f32) {
    let steps = (deck(r, thumb) - 1) as f32 * DECK_STEP;
    let card = (height - steps).max(1.);
    ((card * aspect(r, thumb)).round() + steps, height)
}

/// Each card's box in a tile at `(x, y, w, h)`, from the one at the back to the one in front: the
/// front card at the bottom left, those behind it up and to the right.
pub fn cards(n: usize, (x, y, w, h): (f32, f32, f32, f32)) -> Vec<(f32, f32, f32, f32)> {
    let n = n.max(1);
    let steps = (n - 1) as f32 * DECK_STEP;
    (0..n).map(|i| (x + (n - 1 - i) as f32 * DECK_STEP, y + i as f32 * DECK_STEP, w - steps, h - steps)).collect()
}

/// The file each card draws, in `cards`' order (back to front): a whole canvas's cover boards
/// (the first in front), anything else its one picture. A page draws none: its sketch.
pub fn card_paths(r: &ArtifactRef, thumb: Option<&ArtifactThumb>) -> Vec<Option<String>> {
    let n = deck(r, thumb);
    let Some(t) = thumb else { return vec![None; n] };
    let local = |p: &Option<String>| p.clone().filter(|p| std::path::Path::new(p).is_absolute());
    if whole_canvas(r) {
        let mut front_first: Vec<Option<String>> = t.stack.iter().take(n).map(|c| local(&c.path)).collect();
        if front_first.is_empty() {
            front_first.push(local(&t.path));
        }
        front_first.resize(n, None);
        front_first.reverse();
        front_first
    } else {
        vec![local(&t.path)]
    }
}

/// What opening a tile does (the web timeline's pills, openArtifact.ts): a canvas, at its board's
/// page, and a Spazio page in a tab of the chat's panel (`owner`); a widget in the window's
/// viewer; a picture in the image viewer, only when the core said it is an image the window shows
/// (`image`); without its answer, only a file whose type says so. A video, a PDF, a file that says
/// nothing: nothing opens.
#[derive(Clone, Debug, PartialEq)]
pub enum Opens {
    /// An operation of the workspace, as the core takes it (`canvas.show`, `spazio.show`).
    Workspace(Value),
    /// A layer of the overlay (`widget`, `image`).
    Overlay(Value),
}

pub fn opens(owner: &str, r: &ArtifactRef, id: String, thumb: Option<&ArtifactThumb>) -> Option<Opens> {
    match r {
        ArtifactRef::Canvas(c) => {
            let mut op = json!({ "type": "canvas.show", "owner": owner, "artifactId": c.id, "id": id });
            if let Some(page) = c.page_id.as_deref().filter(|p| !p.is_empty()) {
                op["page"] = json!(page);
            }
            Some(Opens::Workspace(op))
        }
        ArtifactRef::Page(p) => {
            let title = if p.title.trim().is_empty() { cadrega_i18n::t("shell.remote.untitled") } else { p.title.as_str() };
            Some(Opens::Workspace(json!({ "type": "spazio.show", "owner": owner, "pageId": p.id, "title": title, "id": id })))
        }
        ArtifactRef::Widget(w) => Some(Opens::Overlay(json!({ "kind": "widget", "args": { "conversationId": w.conversation_id, "itemId": w.item_id, "list": { "conversationId": w.conversation_id }, "owner": owner } }))),
        ArtifactRef::Media(m) => {
            let image = |t: &str| matches!(t, "image/png" | "image/jpeg" | "image/gif" | "image/webp");
            let picture = match thumb {
                Some(t) => t.image,
                None => m.mime_type.as_deref().is_some_and(image),
            };
            picture.then(|| Opens::Overlay(json!({ "kind": "image", "args": { "images": [{ "id": m.id, "name": m.name, "size": 0, "type": m.mime_type.clone().unwrap_or_default() }], "index": 0 } })))
        }
    }
}

/// The window's look a tile is asked for in: a widget's still is made for it (`appearance`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Appearance {
    #[default]
    Dark,
    Light,
}

impl Appearance {
    pub fn of(mode: crate::kit::Mode) -> Appearance {
        if mode == crate::kit::Mode::Dark { Appearance::Dark } else { Appearance::Light }
    }
    pub fn name(self) -> &'static str {
        match self {
            Appearance::Dark => "dark",
            Appearance::Light => "light",
        }
    }
}

/// The most calls in a row that get no answer (the core restarting, a timeout) before a
/// reference waits for the client's next connection: asked again after 1, 2, 4 s.
pub const FAILURES: u8 = 4;

/// An answer's key: the reference's, in a look.
fn key_of(r: &ArtifactRef, appearance: Appearance) -> String {
    format!("{}|{}", appearance.name(), r.key())
}

/// What is known of each reference asked for, by its key and look: asked once, kept until it
/// changes (its canvas edited) or could not be had (no answer, a picture that would not read).
#[derive(Default)]
pub struct Thumbs {
    entries: HashMap<String, Entry>,
    /// Each canvas's revision as its last push said it: a push at the same revision (a pin,
    /// which no longer advances it) changes none of its pictures.
    revisions: HashMap<String, u64>,
}

struct Entry {
    reference: ArtifactRef,
    appearance: Appearance,
    thumb: Option<ArtifactThumb>,
    /// Asks made while its picture is being made, the first included.
    tries: u8,
    /// Calls in a row that got no answer.
    failures: u8,
    /// An ask on its way: no other starts.
    asking: bool,
    /// To ask again the next time it is in sight: its canvas changed, the client connected again,
    /// a picture it gave would not read.
    due: bool,
    /// Asked again once already for a picture that would not read: not again for that.
    reread: bool,
}

impl Entry {
    /// Every file its answer names.
    fn paths(&self) -> Vec<String> {
        let Some(t) = &self.thumb else { return Vec::new() };
        t.path.iter().chain(t.stack.iter().filter_map(|c| c.path.as_ref())).cloned().collect()
    }
}

impl Thumbs {
    /// What the core said of a reference in a look.
    pub fn known(&self, r: &ArtifactRef, appearance: Appearance) -> Option<&ArtifactThumb> {
        self.entries.get(&key_of(r, appearance))?.thumb.as_ref()
    }

    /// Whether more is to come for it: an ask on its way, or its picture being made with asks
    /// left. Once they are spent, the tile settles on its quiet sketch.
    pub fn making(&self, r: &ArtifactRef, appearance: Appearance) -> bool {
        self.entries.get(&key_of(r, appearance)).is_some_and(|e| e.asking || e.due || (e.thumb.as_ref().is_some_and(|t| t.pending) && e.tries < TRIES))
    }

    /// Whether `r` is to be asked for now: the first time it is wanted in this look, or again when
    /// it is due and no ask is on its way.
    pub fn want(&mut self, r: &ArtifactRef, appearance: Appearance) -> bool {
        let key = key_of(r, appearance);
        match self.entries.get_mut(&key) {
            Some(e) if e.due && !e.asking => {
                e.due = false;
                e.asking = true;
                e.tries = 1;
                true
            }
            Some(_) => false,
            None => {
                self.entries.insert(key, Entry { reference: r.clone(), appearance, thumb: None, tries: 1, failures: 0, asking: true, due: false, reread: false });
                true
            }
        }
    }

    /// The core's answer for `key` (Err: no answer): kept. How long to wait before asking again,
    /// when it is to be (`again`): its picture still being made, or no answer yet within
    /// `FAILURES` calls. A failure keeps what was known before (its shape stays).
    pub fn answered(&mut self, key: &str, answer: Result<ArtifactThumb, ()>) -> Option<Duration> {
        let entry = self.entries.get_mut(key)?;
        entry.asking = false;
        match answer {
            Ok(thumb) => {
                entry.failures = 0;
                let pending = thumb.pending;
                entry.thumb = Some(thumb);
                (pending && entry.tries < TRIES).then(|| retry_delay(entry.tries))
            }
            Err(()) => {
                entry.failures = entry.failures.saturating_add(1);
                (entry.failures < FAILURES).then(|| retry_delay(entry.failures))
            }
        }
    }

    /// The wait is over: the reference to ask for again, if no ask is on its way and either its
    /// last call got no answer (within `FAILURES`) or its picture is still being made (within
    /// `TRIES`).
    pub fn again(&mut self, key: &str) -> Option<ArtifactRef> {
        let entry = self.entries.get_mut(key)?;
        if entry.asking {
            return None;
        }
        let failed = entry.failures > 0 && entry.failures < FAILURES;
        let pending = entry.failures == 0 && entry.thumb.as_ref().is_some_and(|t| t.pending) && entry.tries < TRIES;
        if !failed && !pending {
            return None;
        }
        entry.asking = true;
        if pending {
            entry.tries += 1;
        }
        Some(entry.reference.clone())
    }

    /// The look `key` was asked in.
    pub fn appearance(&self, key: &str) -> Option<Appearance> {
        self.entries.get(key).map(|e| e.appearance)
    }

    /// Whether `key`'s last ask was for a picture that would not read.
    pub fn rereading(&self, key: &str) -> bool {
        self.entries.get(key).is_some_and(|e| e.reread)
    }

    /// A board of canvas `id` has its preview now: its references whose picture is being made, to
    /// ask for at once (within the same bound).
    pub fn canvas_previewed(&mut self, id: &str) -> Vec<(ArtifactRef, Appearance)> {
        let keys: Vec<String> = self.entries.iter().filter(|(_, e)| of_canvas(&e.reference, id)).map(|(k, _)| k.clone()).collect();
        keys.iter().filter_map(|k| Some((self.again(k)?, self.entries[k].appearance))).collect()
    }

    /// Canvas `id` was announced at `revision` (created): a later push at the same one is no change.
    pub fn canvas_seen(&mut self, id: &str, revision: u64) {
        self.revisions.insert(id.to_string(), revision);
    }

    /// Canvas `id` changed (edited at a new `revision`, deleted: none): every answer of it (the
    /// whole canvas, its boards, the widgets that are boards of it) is asked again when next in
    /// sight, its shape kept meanwhile. The files they named, whose pictures are to be let go (a
    /// board's old preview is pruned, or written again in place). None: a push at the revision
    /// already known (a pin), which changes no picture. A canvas never announced before cannot be
    /// told apart: its first push counts as a change.
    pub fn canvas_changed(&mut self, id: &str, revision: Option<u64>) -> Option<Vec<String>> {
        match revision {
            Some(r) if self.revisions.get(id) == Some(&r) => return None,
            Some(r) => {
                self.revisions.insert(id.to_string(), r);
            }
            None => {
                self.revisions.remove(id);
            }
        }
        let mut paths = Vec::new();
        for e in self.entries.values_mut().filter(|e| of_canvas(&e.reference, id)) {
            paths.extend(e.paths());
            e.due = true;
            e.failures = 0;
            e.reread = false;
        }
        Some(paths)
    }

    /// The client connected again: what had no answer is asked again when next in sight, its
    /// calls counted afresh.
    pub fn reconnected(&mut self) {
        for e in self.entries.values_mut().filter(|e| e.failures > 0 || e.thumb.is_none()) {
            e.failures = 0;
            e.due = !e.asking;
        }
    }

    /// A file an answer named would not read (pruned since, over the cap, not a picture): its
    /// references are asked again once when next in sight, not for good a blank card.
    pub fn unreadable(&mut self, path: &str) -> bool {
        let mut any = false;
        for e in self.entries.values_mut().filter(|e| !e.reread && e.paths().iter().any(|p| p == path)) {
            e.reread = true;
            e.due = true;
            any = true;
        }
        any
    }
}

/// A reference that shows canvas `id`: the canvas, one of its boards, a widget that is a board
/// of it (canvas_show).
fn of_canvas(r: &ArtifactRef, id: &str) -> bool {
    match r {
        ArtifactRef::Canvas(c) => c.id == id,
        ArtifactRef::Widget(w) => w.artifact_id.as_deref() == Some(id),
        _ => false,
    }
}

/// How long a picture counts as in sight after the frame that last wanted it.
pub const SIGHT: Duration = Duration::from_millis(500);

/// The pictures read, each with when it was last wanted (in sight), and those being read or that
/// would not read, which take no place in the budget: at most `PICTURES` read or being read; past
/// it the least recently wanted that is not in sight goes, and none is read while every one is.
#[derive(Default)]
struct Pictures {
    ready: HashMap<String, (Arc<RenderImage>, std::time::Instant)>,
    reading: std::collections::HashSet<String>,
    failed: std::collections::HashSet<String>,
}

/// What wanting a file does.
#[derive(Debug)]
enum Admit {
    /// Read: drawn (and in sight now).
    Ready,
    /// Being read, or it would not read.
    Busy,
    /// To read now; the pictures let go for it, to drop.
    Read(Vec<Arc<RenderImage>>),
    /// Every picture kept is in sight: this one is drawn as its sketch (those let go on the way,
    /// to drop all the same).
    Full(Vec<Arc<RenderImage>>),
}

impl Pictures {
    fn get(&self, path: &str) -> Option<Arc<RenderImage>> {
        self.ready.get(path).map(|(image, _)| image.clone())
    }

    fn admit(&mut self, path: &str, now: std::time::Instant) -> Admit {
        if let Some((_, used)) = self.ready.get_mut(path) {
            *used = now;
            return Admit::Ready;
        }
        if self.reading.contains(path) || self.failed.contains(path) {
            return Admit::Busy;
        }
        let mut gone = Vec::new();
        while self.ready.len() + self.reading.len() >= PICTURES {
            let oldest = self.ready.iter().filter(|(_, (_, used))| now.duration_since(*used) > SIGHT).min_by_key(|(_, (_, used))| *used).map(|(p, _)| p.clone());
            match oldest.and_then(|p| self.ready.remove(&p)) {
                Some((image, _)) => gone.push(image),
                None => return Admit::Full(gone),
            }
        }
        self.reading.insert(path.to_string());
        Admit::Read(gone)
    }

    fn done(&mut self, path: &str, read: Option<Arc<RenderImage>>, now: std::time::Instant) {
        if !self.reading.remove(path) {
            return;
        }
        match read {
            Some(image) => {
                self.ready.insert(path.to_string(), (image, now));
            }
            None => {
                self.failed.insert(path.to_string());
            }
        }
    }

    /// These files' pictures let go (their canvas changed): read again when next wanted.
    fn forget(&mut self, paths: &[String]) -> Vec<Arc<RenderImage>> {
        let mut gone = Vec::new();
        for p in paths {
            self.failed.remove(p);
            if let Some((image, _)) = self.ready.remove(p) {
                gone.push(image);
            }
        }
        gone
    }
}

/// The window's tiles: what the core said, the pictures read, and the core to ask (this Mac's,
/// none in a window on another Computer). `answers` moves with every answer (the timeline lays
/// its people's messages out again), `pictures` with every picture read or let go (it lays out
/// again only the messages whose tiles change).
#[derive(Default)]
pub struct ArtifactThumbs {
    thumbs: Thumbs,
    pictures: Pictures,
    /// Each picture's own size as read (turned as its camera said), by its file: kept when the
    /// picture is let go, so a tile keeps its shape.
    sizes: HashMap<String, (f64, f64)>,
    client: Option<cadrega_core_client::Client>,
    answers: u64,
    pictures_rev: u64,
}

/// What the core said of a media file, in the shape of its picture once read: the core answers a
/// square (512 × 512) for a file whose pixel size it does not know, with its picture. Anything
/// else keeps the shape the core said (a board's, a widget's still, a page's sheet).
pub fn with_picture_size(thumb: &ArtifactThumb, read: Option<(f64, f64)>) -> ArtifactThumb {
    let mut thumb = thumb.clone();
    if thumb.kind == "media" && let Some((w, h)) = read.filter(|(w, h)| *w > 0. && *h > 0.) {
        thumb.w = w;
        thumb.h = h;
    }
    thumb
}

impl ArtifactThumbs {
    fn shaped(&self, thumb: &ArtifactThumb) -> ArtifactThumb {
        with_picture_size(thumb, thumb.path.as_ref().and_then(|p| self.sizes.get(p)).copied())
    }
}

impl gpui::Global for ArtifactThumbs {}

/// The core tiles are asked of: this Mac's, set when the window connects to it. A new connection
/// asks again what had no answer.
pub fn set_client(cx: &mut App, client: Option<cadrega_core_client::Client>) {
    let t = cx.default_global::<ArtifactThumbs>();
    if client.is_some() {
        t.thumbs.reconnected();
    }
    t.client = client;
}

/// The core's stream (re)opened (a bootstrap): what had no answer is asked again when in sight.
pub fn reconnected(cx: &mut App) {
    if serves(cx) {
        cx.update_global::<ArtifactThumbs, _>(|t, _| t.thumbs.reconnected());
    }
}

/// Whether tiles are drawn here at all: a core of this Mac's to ask.
pub fn serves(cx: &App) -> bool {
    cx.try_global::<ArtifactThumbs>().is_some_and(|t| t.client.is_some())
}

/// Moves with every answer.
pub fn answers_revision(cx: &App) -> u64 {
    cx.try_global::<ArtifactThumbs>().map_or(0, |t| t.answers)
}

/// Moves with every picture read or let go.
pub fn pictures_revision(cx: &App) -> u64 {
    cx.try_global::<ArtifactThumbs>().map_or(0, |t| t.pictures_rev)
}

/// What the core said of a reference in a look.
pub fn known(cx: &App, r: &ArtifactRef, appearance: Appearance) -> Option<ArtifactThumb> {
    let t = cx.try_global::<ArtifactThumbs>()?;
    Some(t.shaped(t.thumbs.known(r, appearance)?))
}

/// What the core said of a reference in either look (what does not depend on it: whether a media
/// file has a picture).
pub fn known_any(cx: &App, r: &ArtifactRef) -> Option<ArtifactThumb> {
    known(cx, r, Appearance::Dark).or_else(|| known(cx, r, Appearance::Light))
}

/// Every answer so far in a look, by the reference's key: what a timeline lays its tiles out with.
pub fn known_all(cx: &App, appearance: Appearance) -> HashMap<String, ArtifactThumb> {
    cx.try_global::<ArtifactThumbs>()
        .map(|t| t.thumbs.entries.values().filter(|e| e.appearance == appearance).filter_map(|e| Some((e.reference.key(), t.shaped(e.thumb.as_ref()?)))).collect())
        .unwrap_or_default()
}

/// Whether more is to come for a tile (`Thumbs::making`): it shimmers only then.
pub fn making(cx: &App, r: &ArtifactRef, appearance: Appearance) -> bool {
    cx.try_global::<ArtifactThumbs>().is_some_and(|t| t.thumbs.making(r, appearance))
}

/// For the checks: what the core said of `r` in either look, as if it had answered, unasked.
#[cfg(test)]
pub fn remember(cx: &mut App, r: &ArtifactRef, thumb: ArtifactThumb) {
    cx.update_global::<ArtifactThumbs, _>(|t, _| {
        for look in [Appearance::Dark, Appearance::Light] {
            t.thumbs.want(r, look);
            t.thumbs.answered(&key_of(r, look), Ok(thumb.clone()));
        }
        t.answers += 1;
    });
}

/// For the checks: `path`'s picture as if it had just been read.
#[cfg(test)]
pub fn picture_read(cx: &mut App, path: &str, image: Arc<RenderImage>) {
    cx.update_global::<ArtifactThumbs, _>(|t, _| {
        t.pictures.ready.insert(path.to_string(), (image, std::time::Instant::now()));
        t.pictures_rev += 1;
    });
}

/// What a timeline lays its tiles out with, in its look: what the core said of each reference so
/// far (by its key), and the files whose pictures are read now (a tile whose front picture is not
/// is its sketch).
#[derive(Default)]
pub struct Tiles {
    pub known: HashMap<String, ArtifactThumb>,
    pub ready: std::collections::HashSet<String>,
}

impl Tiles {
    pub fn of(cx: &App, appearance: Appearance) -> Tiles {
        Tiles { known: known_all(cx, appearance), ready: ready_paths(cx) }
    }

    /// Whether a tile with these cards' files draws its front card as a sketch here.
    pub fn sketch(&self, paths: &[Option<String>]) -> bool {
        paths.last().cloned().flatten().is_none_or(|p| !self.ready.contains(&p))
    }
}

/// A tile's picture, read, by its file.
pub fn picture(cx: &App, path: &str) -> Option<Arc<RenderImage>> {
    cx.try_global::<ArtifactThumbs>()?.pictures.get(path)
}

/// The files whose pictures are read now.
pub fn ready_paths(cx: &App) -> std::collections::HashSet<String> {
    cx.try_global::<ArtifactThumbs>().map(|t| t.pictures.ready.keys().cloned().collect()).unwrap_or_default()
}

/// The tiles of these references are in sight, in this look: each asked for the first time it is
/// (or again when due), its pictures read once their files are known, within the budget.
pub fn want(cx: &mut App, refs: impl IntoIterator<Item = ArtifactRef>, appearance: Appearance) {
    if !serves(cx) {
        return;
    }
    let now = std::time::Instant::now();
    for r in refs {
        let ask = cx.update_global::<ArtifactThumbs, _>(|t, _| t.thumbs.want(&r, appearance));
        if ask {
            ask_for(cx, r, appearance);
            continue;
        }
        let (reads, gone) = cx.update_global::<ArtifactThumbs, _>(|t, _| {
            let thumb = t.thumbs.known(&r, appearance).cloned();
            let mut reads = Vec::new();
            let mut gone = Vec::new();
            for path in card_paths(&r, thumb.as_ref()).into_iter().flatten() {
                match t.pictures.admit(&path, now) {
                    Admit::Read(dropped) => {
                        gone.extend(dropped);
                        reads.push(path);
                    }
                    Admit::Full(dropped) => gone.extend(dropped),
                    Admit::Ready | Admit::Busy => {}
                }
            }
            if !gone.is_empty() {
                t.pictures_rev += 1;
            }
            (reads, gone)
        });
        for image in gone {
            cx.drop_image(image, None);
        }
        for path in reads {
            read_picture(cx, path);
        }
    }
}

/// Canvas `id`'s board has its preview (the `canvas` push, kind `preview`): its tiles whose
/// picture was being made are asked for again now.
pub fn canvas_previewed(cx: &mut App, id: &str) {
    if !serves(cx) {
        return;
    }
    let again = cx.update_global::<ArtifactThumbs, _>(|t, _| t.thumbs.canvas_previewed(id));
    for (r, appearance) in again {
        ask_for(cx, r, appearance);
    }
}

/// Canvas `id` was created at `revision` (the `canvas` push, kind `created`).
pub fn canvas_seen(cx: &mut App, id: &str, revision: u64) {
    cx.default_global::<ArtifactThumbs>().thumbs.canvas_seen(id, revision);
}

/// Canvas `id` changed (the `canvas` push, kind `updated` at `revision`, or `deleted`): its tiles'
/// answers and pictures are let go and asked for again when next in sight; a push at the revision
/// already known (a pin) changes nothing.
pub fn canvas_changed(cx: &mut App, id: &str, revision: Option<u64>) {
    let (changed, mine) = cx.update_global::<ArtifactThumbs, _>(|t, _| {
        let mine = t.thumbs.entries.values().any(|e| of_canvas(&e.reference, id));
        (t.thumbs.canvas_changed(id, revision), mine)
    });
    let (Some(paths), true) = (changed, mine) else { return };
    let gone = cx.update_global::<ArtifactThumbs, _>(|t, _| {
        t.answers += 1;
        t.pictures_rev += 1;
        t.pictures.forget(&paths)
    });
    for image in gone {
        cx.drop_image(image, None);
    }
    cx.refresh_windows();
}

fn ask_for(cx: &mut App, r: ArtifactRef, appearance: Appearance) {
    let Some(client) = cx.try_global::<ArtifactThumbs>().and_then(|t| t.client.clone()) else { return };
    let key = key_of(&r, appearance);
    let call = client.artifact_thumb(&r, appearance.name());
    cx.spawn(async move |cx| {
        let answer = call.await.map_err(|_| ());
        let wait = cx
            .update(|cx| {
                let wait = cx.update_global::<ArtifactThumbs, _>(|t, _| {
                    t.answers += 1;
                    let rereading = answer.is_ok() && t.thumbs.rereading(&key);
                    let wait = t.thumbs.answered(&key, answer);
                    // Asked again for a picture that would not read: its files are read once more.
                    if rereading && let Some(thumb) = t.thumbs.entries.get(&key).and_then(|e| e.thumb.clone()) {
                        for p in thumb.path.iter().chain(thumb.stack.iter().filter_map(|c| c.path.as_ref())) {
                            t.pictures.failed.remove(p);
                        }
                    }
                    wait
                });
                // Its files read now: the next frame that wants it finds them.
                want(cx, [r], appearance);
                cx.refresh_windows();
                wait
            })
            .ok()
            .flatten();
        if let Some(wait) = wait {
            cx.background_executor().timer(wait).await;
            let _ = cx.update(|cx| {
                let again = cx.update_global::<ArtifactThumbs, _>(|t, _| Some((t.thumbs.again(&key)?, t.thumbs.appearance(&key)?)));
                if let Some((r, appearance)) = again {
                    ask_for(cx, r, appearance);
                }
            });
        }
    })
    .detach();
}

fn read_picture(cx: &mut App, path: String) {
    cx.spawn(async move |cx| {
        let file = path.clone();
        let read = cx.background_executor().spawn(async move { decode_file(&file) }).await;
        let _ = cx.update(|cx| {
            cx.update_global::<ArtifactThumbs, _>(|t, _| {
                t.pictures_rev += 1;
                if let Some((_, (w, h))) = &read {
                    t.sizes.insert(path.clone(), (f64::from(*w), f64::from(*h)));
                    // A media file's shape is its picture's: its tiles take it.
                    if t.thumbs.entries.values().any(|e| e.thumb.as_ref().is_some_and(|th| th.kind == "media" && th.path.as_deref() == Some(path.as_str()))) {
                        t.answers += 1;
                    }
                }
                let failed = read.is_none();
                t.pictures.done(&path, read.map(|(image, _)| image), std::time::Instant::now());
                // A file the core named that would not read: its references asked again once.
                if failed && t.thumbs.unreadable(&path) {
                    t.answers += 1;
                }
            });
            cx.refresh_windows();
        });
    })
    .detach();
}


/// A tile's file as a picture GPUI draws: turned as its camera said, no larger than
/// `PICTURE_SIDE` on its longest side, in GPUI's BGRA; and its own size, turned.
fn decode_file(path: &str) -> Option<(Arc<RenderImage>, (u32, u32))> {
    use image::ImageDecoder;
    if std::fs::metadata(path).ok()?.len() > MAX_BYTES {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    let reader = image::ImageReader::new(std::io::Cursor::new(bytes)).with_guessed_format().ok()?;
    let mut decoder = reader.into_decoder().ok()?;
    let orientation = decoder.orientation().ok();
    let mut picture = image::DynamicImage::from_decoder(decoder).ok()?;
    if let Some(orientation) = orientation {
        picture.apply_orientation(orientation);
    }
    let size = (picture.width(), picture.height());
    let mut small = if picture.width().max(picture.height()) > PICTURE_SIDE { picture.thumbnail(PICTURE_SIDE, PICTURE_SIDE).into_rgba8() } else { picture.into_rgba8() };
    for pixel in small.chunks_exact_mut(4) {
        pixel.swap(0, 2);
    }
    Some((Arc::new(RenderImage::new(smallvec::smallvec![image::Frame::new(small)])), size))
}

#[cfg(test)]
mod tests {
    use super::*;

    const CANVAS: &str = "00000000-0000-4000-8000-000000000006";

    fn r(v: Value) -> ArtifactRef {
        ArtifactRef::read(&v).unwrap()
    }
    fn page() -> ArtifactRef {
        r(json!({ "kind": "page", "id": "p1", "title": "Note" }))
    }
    fn canvas() -> ArtifactRef {
        r(json!({ "kind": "canvas", "id": CANVAS, "title": "Tavole" }))
    }
    fn board() -> ArtifactRef {
        r(json!({ "kind": "canvas", "id": CANVAS, "title": "Tavole", "pageId": "p", "boardId": "b" }))
    }
    fn thumb(v: Value) -> ArtifactThumb {
        serde_json::from_value(v).unwrap()
    }

    /// A tile takes the thing's own proportions at the pictures' height, clamped; its kind's
    /// before its core has said.
    #[test]
    fn a_tiles_size_follows_its_shape_within_the_clamp() {
        let wide = thumb(json!({ "kind": "canvas", "w": 1600, "h": 900 }));
        assert_eq!(tile_size(&board(), Some(&wide), 82.), ((82. * 1600. / 900_f32).round(), 82.));
        let strip = thumb(json!({ "kind": "media", "w": 4000, "h": 100 }));
        let media = r(json!({ "kind": "media", "id": "m", "name": "a.png" }));
        assert_eq!(tile_size(&media, Some(&strip), 82.).0, (82. * ASPECT_MAX).round());
        let tall = thumb(json!({ "kind": "page", "w": 100, "h": 4000 }));
        assert_eq!(tile_size(&page(), Some(&tall), 82.).0, (82. * ASPECT_MIN).round());
        // Before an answer, and with a size the core could not say: the kind's.
        assert_eq!(tile_size(&page(), None, 80.).0, 60.);
        assert_eq!(tile_size(&page(), Some(&thumb(json!({ "kind": "page", "w": 0, "h": 0 }))), 80.).0, 60.);
    }

    /// A whole canvas is a small deck of up to three of its boards, the first in front; a board
    /// is one card. The deck keeps the tile's height, its cards stepping up and to the right.
    #[test]
    fn a_whole_canvas_is_a_deck_of_up_to_three_boards() {
        let four = thumb(json!({ "kind": "canvas", "w": 1000, "h": 1000, "stack": [
            { "w": 1600, "h": 1000, "path": "/f/1.png" }, { "w": 800, "h": 800, "path": "/f/2.png" }, { "w": 10, "h": 10 }, { "w": 10, "h": 10, "path": "/f/4.png" } ] }));
        assert_eq!(deck(&canvas(), Some(&four)), 3);
        assert_eq!(deck(&canvas(), None), 2, "a canvas at once");
        assert_eq!(deck(&board(), Some(&four)), 1);
        assert_eq!(deck(&canvas(), Some(&thumb(json!({ "kind": "canvas" })))), 1);
        // The front card in the first board's proportions, the deck's steps beside.
        let (w, h) = tile_size(&canvas(), Some(&four), 82.);
        assert_eq!((w, h), ((74. * 1.6_f32).round() + 8., 82.));
        // Back to front: the third board (no file), the second, the first.
        assert_eq!(card_paths(&canvas(), Some(&four)), [None, Some("/f/2.png".into()), Some("/f/1.png".into())]);
        let boxes = cards(3, (10., 20., 126., 82.));
        assert_eq!(boxes, [(18., 20., 118., 74.), (14., 24., 118., 74.), (10., 28., 118., 74.)]);
        // A board's own picture; a relative address is no file here.
        assert_eq!(card_paths(&board(), Some(&thumb(json!({ "kind": "canvas", "path": "/f/b.png" })))), [Some("/f/b.png".into())]);
        assert_eq!(card_paths(&board(), Some(&thumb(json!({ "kind": "canvas", "path": "previews/b.png" })))), [None]);
        assert_eq!(card_paths(&page(), None), [None]);
    }

    /// What the core really answers (engine.ts `artifactThumb`) draws as meant: a page its sheet
    /// (760 × 1013), a whole canvas its first board in front of up to three, a widget without its
    /// still a 16:10 card while it is made, an unknown canvas 800 × 600; a media file the core
    /// answers as a square takes its picture's own shape once read, clamped as the rest.
    #[test]
    fn the_cores_answers_draw_as_meant() {
        let sheet = thumb(json!({ "kind": "page", "w": 760, "h": 1013 }));
        assert_eq!(tile_size(&page(), Some(&sheet), 82.).0, (82. * 760. / 1013_f32).round());
        let whole = thumb(json!({ "kind": "canvas", "w": 1600, "h": 1000, "url": "/canvas/x/previews/a.png", "path": "/c/previews/a.png", "pending": true,
            "stack": [{ "w": 1600, "h": 1000, "url": "/canvas/x/previews/a.png", "path": "/c/previews/a.png" }, { "w": 800, "h": 800 }, { "w": 390, "h": 844, "url": "/canvas/x/previews/c.png", "path": "/c/previews/c.png" }] }));
        assert_eq!(deck(&canvas(), Some(&whole)), 3);
        assert_eq!(card_paths(&canvas(), Some(&whole)), [Some("/c/previews/c.png".into()), None, Some("/c/previews/a.png".into())]);
        assert_eq!(tile_size(&canvas(), Some(&whole), 82.).0, (74. * 1.6_f32).round() + 8.);
        let widget = r(json!({ "kind": "widget", "conversationId": "w", "itemId": "i", "title": "W", "sha256": "a".repeat(64), "width": 680 }));
        let making = thumb(json!({ "kind": "widget", "w": 680, "h": 425, "pending": true }));
        assert_eq!(tile_size(&widget, Some(&making), 80.).0, 128.);
        let mut t = Thumbs::default();
        t.want(&widget, Appearance::Light);
        assert_eq!(t.answered(&key_of(&widget, Appearance::Light), Ok(making)), Some(Duration::from_secs(1)), "no push for a still: asked again in a moment");
        assert_eq!(tile_size(&board(), Some(&thumb(json!({ "kind": "canvas", "w": 800, "h": 600 }))), 81.).0, 108.);
        // A media file whose size the core does not know: a square with its picture…
        let media = r(json!({ "kind": "media", "id": "00000000-0000-4000-8000-000000000009", "name": "a.jpg", "mimeType": "image/jpeg" }));
        let square = thumb(json!({ "kind": "media", "w": 512, "h": 512, "url": "/attachments/x", "path": "/data/attachments/x" }));
        assert_eq!(tile_size(&media, Some(&square), 82.).0, 82.);
        // …its picture's own shape once read; clamped as the rest; another kind keeps the core's.
        assert_eq!(tile_size(&media, Some(&with_picture_size(&square, Some((4032., 3024.)))), 82.).0, (82. * 4. / 3_f32).round());
        assert_eq!(tile_size(&media, Some(&with_picture_size(&square, Some((5000., 400.)))), 82.).0, (82. * ASPECT_MAX).round());
        assert_eq!(with_picture_size(&square, None), square);
        assert_eq!(with_picture_size(&whole, Some((10., 90.))), whole);
    }

    fn key(r: &ArtifactRef) -> String {
        key_of(r, Appearance::Dark)
    }
    fn pending() -> Result<ArtifactThumb, ()> {
        Ok(thumb(json!({ "kind": "canvas", "w": 10, "h": 10, "pending": true })))
    }

    /// Asked once per key, kept; asked again while the picture is made, after a growing wait, at
    /// most `TRIES` times; at once when the canvas says its preview is there.
    #[test]
    fn a_reference_is_asked_once_and_again_only_while_its_picture_is_made() {
        let dark = Appearance::Dark;
        let mut t = Thumbs::default();
        assert!(t.want(&board(), dark));
        assert!(!t.want(&board(), dark), "asked once per key");
        let renamed = r(json!({ "kind": "canvas", "id": CANVAS, "title": "Altro", "pageId": "p", "boardId": "b" }));
        assert!(!t.want(&renamed, dark), "the same artifact by its key, whatever its title");
        assert!(t.again(&key(&board())).is_none(), "the first ask is on its way");
        let mut waits = Vec::new();
        while let Some(wait) = t.answered(&key(&board()), pending()) {
            waits.push(wait);
            assert!(t.again(&key(&board())).is_some());
            assert!(t.again(&key(&board())).is_none(), "one ask at a time");
        }
        assert_eq!(waits, [1, 2, 4, 8, 16].map(Duration::from_secs), "bounded");
        assert!(t.again(&key(&board())).is_none(), "the asks are spent");
        // The canvas's preview push: its pending tiles at once, others not.
        let mut t = Thumbs::default();
        for x in [board(), canvas(), page()] {
            t.want(&x, dark);
        }
        t.answered(&key(&board()), pending());
        t.answered(&key(&canvas()), Ok(thumb(json!({ "kind": "canvas", "w": 10, "h": 10 }))));
        t.answered(&key(&page()), pending());
        assert_eq!(t.canvas_previewed(CANVAS).iter().map(|(r, _)| r.key()).collect::<Vec<_>>(), [board().key()]);
        assert!(t.canvas_previewed(CANVAS).is_empty(), "its ask is on its way");
    }

    /// A call that gets no answer (the core restarting, a timeout) is no answer: asked again after
    /// 1, 2, 4 s, keeping what was known; past `FAILURES` it waits for the client's next connection,
    /// and is asked again when next in sight.
    #[test]
    fn a_failed_call_is_asked_again_bounded_and_after_a_reconnection() {
        let dark = Appearance::Dark;
        let mut t = Thumbs::default();
        t.want(&page(), dark);
        let mut waits = Vec::new();
        while let Some(wait) = t.answered(&key(&page()), Err(())) {
            waits.push(wait);
            assert!(t.again(&key(&page())).is_some(), "asked again after the wait");
        }
        assert_eq!(waits, [1, 2, 4].map(Duration::from_secs));
        assert!(t.again(&key(&page())).is_none() && !t.want(&page(), dark), "spent until a new connection");
        assert!(!t.making(&page(), dark), "no shimmer meanwhile");
        t.reconnected();
        assert!(t.want(&page(), dark), "asked again once connected, when in sight");
        assert!(!t.want(&page(), dark));
        assert_eq!(t.answered(&key(&page()), Ok(thumb(json!({ "kind": "page", "w": 760, "h": 1013 })))), None);
        // A failure after an answer keeps the shape it gave.
        t.reconnected();
        assert!(!t.want(&page(), dark), "a reference answered is not asked again for a connection");
        assert_eq!(t.known(&page(), dark).and_then(ArtifactThumb::size), Some((760., 1013.)));
    }

    /// A canvas edited: its answers (the whole canvas, its boards, a widget that is a board of it)
    /// are asked again when next in sight, their files' pictures let go, their shapes kept; another
    /// canvas's are not. A file an answer named that would not read is a reason to ask again once.
    #[test]
    fn a_changed_canvas_and_an_unreadable_picture_are_asked_again() {
        let dark = Appearance::Dark;
        let widget = r(json!({ "kind": "widget", "conversationId": "c", "itemId": "i", "title": "W", "sha256": "a".repeat(64), "visualKind": "board", "artifactId": CANVAS, "board": "b" }));
        let other = r(json!({ "kind": "canvas", "id": "00000000-0000-4000-8000-000000000007", "title": "Altra" }));
        let mut t = Thumbs::default();
        for x in [board(), canvas(), widget.clone(), other.clone(), page()] {
            t.want(&x, dark);
        }
        t.answered(&key(&board()), Ok(thumb(json!({ "kind": "canvas", "w": 800, "h": 600, "path": "/c/previews/b-1.png" }))));
        t.answered(&key(&canvas()), Ok(thumb(json!({ "kind": "canvas", "w": 800, "h": 600, "path": "/c/previews/b-1.png", "stack": [{ "w": 800, "h": 600, "path": "/c/previews/b-1.png" }, { "w": 1, "h": 1, "path": "/c/previews/b-2.png" }] }))));
        t.answered(&key(&widget), Ok(thumb(json!({ "kind": "widget", "w": 600, "h": 400, "path": "/w/still.png" }))));
        t.answered(&key(&other), Ok(thumb(json!({ "kind": "canvas", "w": 800, "h": 600, "path": "/o/previews/x.png" }))));
        // A push at a revision already known (a pin): no change of pictures.
        t.canvas_seen(CANVAS, 4);
        assert_eq!(t.canvas_changed(CANVAS, Some(4)), None);
        assert!(!t.want(&board(), dark), "a pin-only push asks nothing again");
        let mut paths = t.canvas_changed(CANVAS, Some(5)).expect("a new revision: a change");
        assert_eq!(t.canvas_changed(CANVAS, Some(5)), None, "the same revision again: none");
        paths.sort();
        paths.dedup();
        assert_eq!(paths, ["/c/previews/b-1.png", "/c/previews/b-2.png", "/w/still.png"]);
        for x in [board(), canvas(), widget.clone()] {
            assert!(t.want(&x, dark), "{}: asked again when in sight", x.key());
            assert!(t.known(&x, dark).is_some(), "its shape kept meanwhile");
        }
        assert!(!t.want(&other, dark) && !t.want(&page(), dark), "another canvas's, a page's: as they were");
        // The board's new answer names a file that would not read: asked again, once.
        t.answered(&key(&board()), Ok(thumb(json!({ "kind": "canvas", "w": 800, "h": 600, "path": "/c/previews/b-3.png" }))));
        assert!(t.unreadable("/c/previews/b-3.png"));
        assert!(t.want(&board(), dark) && t.rereading(&key(&board())));
        t.answered(&key(&board()), Ok(thumb(json!({ "kind": "canvas", "w": 800, "h": 600, "path": "/c/previews/b-3.png" }))));
        assert!(!t.unreadable("/c/previews/b-3.png") && !t.want(&board(), dark), "not twice for the same reason");
    }

    /// A widget's still is made for the window's look: the look is part of the answer's key, so a
    /// change of look asks again, and each look keeps its own answer.
    #[test]
    fn the_look_is_part_of_the_answers_key() {
        let widget = r(json!({ "kind": "widget", "conversationId": "c", "itemId": "i", "title": "W", "sha256": "a".repeat(64) }));
        let mut t = Thumbs::default();
        assert!(t.want(&widget, Appearance::Dark));
        t.answered(&key_of(&widget, Appearance::Dark), Ok(thumb(json!({ "kind": "widget", "w": 600, "h": 400, "path": "/w/dark.png" }))));
        assert!(t.want(&widget, Appearance::Light), "the other look is asked for");
        t.answered(&key_of(&widget, Appearance::Light), Ok(thumb(json!({ "kind": "widget", "w": 600, "h": 400, "path": "/w/light.png" }))));
        assert_eq!(t.known(&widget, Appearance::Dark).and_then(|k| k.path.clone()).as_deref(), Some("/w/dark.png"));
        assert_eq!(t.known(&widget, Appearance::Light).and_then(|k| k.path.clone()).as_deref(), Some("/w/light.png"));
        assert_eq!((Appearance::of(crate::kit::Mode::Light), Appearance::Light.name()), (Appearance::Light, "light"));
    }

    /// A tile shimmers only while more is to come: its ask on its way, or its picture being made
    /// with asks left; once they are spent (a render that failed), it settles on its sketch.
    #[test]
    fn after_the_last_ask_a_tile_settles_on_its_sketch() {
        let dark = Appearance::Dark;
        let mut t = Thumbs::default();
        assert!(!t.making(&board(), dark), "never asked: nothing to wait for");
        t.want(&board(), dark);
        assert!(t.making(&board(), dark), "its first ask on its way");
        while t.answered(&key(&board()), pending()).is_some() {
            assert!(t.making(&board(), dark), "asks left");
            t.again(&key(&board()));
        }
        assert!(t.known(&board(), dark).is_some_and(|k| k.pending), "still said to be made…");
        assert!(!t.making(&board(), dark), "…but nothing more will come: the quiet sketch");
    }

    fn picture() -> Arc<RenderImage> {
        Arc::new(RenderImage::new(smallvec::smallvec![image::Frame::new(image::RgbaImage::new(1, 1))]))
    }

    /// At most `PICTURES` read or being read; past it the least recently wanted goes, never one in
    /// sight; what is being read or would not read takes no place; and while every one kept is in
    /// sight, a new one is drawn as its sketch instead of another being let go.
    #[test]
    fn pictures_go_by_last_use_never_in_sight_and_never_cycle() {
        let start = std::time::Instant::now();
        let mut p = Pictures::default();
        for i in 0..PICTURES {
            let path = format!("/f/{i}.png");
            assert!(matches!(p.admit(&path, start), Admit::Read(ref gone) if gone.is_empty()));
            p.done(&path, Some(picture()), start);
        }
        // Failed and being read cost nothing beyond their own reading.
        assert!(matches!(p.admit("/f/0.png", start), Admit::Ready));
        // All in sight: a new one waits as its sketch, nothing let go.
        assert!(matches!(p.admit("/f/new.png", start), Admit::Full(ref gone) if gone.is_empty()));
        assert_eq!(p.ready.len(), PICTURES);
        // Later, the one wanted most recently stays; the least recently wanted goes for the new one.
        let later = start + SIGHT * 3;
        assert!(matches!(p.admit("/f/0.png", later), Admit::Ready));
        assert!(matches!(p.admit("/f/new.png", later), Admit::Read(ref gone) if gone.len() == 1));
        assert!(p.get("/f/0.png").is_some(), "kept: wanted most recently");
        assert!(matches!(p.admit("/f/new.png", later), Admit::Busy), "being read: not read twice");
        p.done("/f/new.png", None, later);
        assert!(matches!(p.admit("/f/new.png", later), Admit::Busy), "would not read: not read again on its own");
        assert_eq!(p.ready.len(), PICTURES - 1, "a file that would not read takes no place");
        // Let go with its canvas: read again when next wanted.
        assert_eq!(p.forget(&["/f/0.png".into(), "/f/new.png".into()]).len(), 1);
        assert!(matches!(p.admit("/f/new.png", later), Admit::Read(_)));
    }

    /// A tile opens what it points to as the web timeline's pills do; a media file only when the
    /// core gave it a picture (it gives one only to an image), or, unanswered, when it says it is
    /// an image.
    #[test]
    fn a_tile_opens_its_canvas_its_page_its_widget_and_only_a_picture() {
        let id = || "t1".to_string();
        assert_eq!(opens("c", &board(), id(), None), Some(Opens::Workspace(json!({ "type": "canvas.show", "owner": "c", "artifactId": CANVAS, "id": "t1", "page": "p" }))));
        assert_eq!(opens("c", &canvas(), id(), None), Some(Opens::Workspace(json!({ "type": "canvas.show", "owner": "c", "artifactId": CANVAS, "id": "t1" }))));
        assert_eq!(opens("c", &page(), id(), None), Some(Opens::Workspace(json!({ "type": "spazio.show", "owner": "c", "pageId": "p1", "title": "Note", "id": "t1" }))));
        let widget = r(json!({ "kind": "widget", "conversationId": "w", "itemId": "i", "title": "W", "sha256": "a".repeat(64) }));
        assert_eq!(opens("c", &widget, id(), None), Some(Opens::Overlay(json!({ "kind": "widget", "args": { "conversationId": "w", "itemId": "i", "list": { "conversationId": "w" }, "owner": "c" } }))));
        let unnamed = r(json!({ "kind": "media", "id": "m1", "name": "file" }));
        let given = thumb(json!({ "kind": "media", "w": 512, "h": 512, "url": "/attachments/m1", "path": "/data/m1", "image": true }));
        let none = thumb(json!({ "kind": "media", "w": 512, "h": 512 }));
        let not_shown = thumb(json!({ "kind": "media", "w": 512, "h": 512, "url": "/attachments/m1", "path": "/data/m1" }));
        assert!(matches!(opens("c", &unnamed, id(), Some(&given)), Some(Opens::Overlay(ref o)) if o["kind"] == "image"), "an image the window shows");
        assert_eq!(opens("c", &unnamed, id(), Some(&none)), None, "a video or a PDF: no picture, no viewer");
        assert_eq!(opens("c", &unnamed, id(), Some(&not_shown)), None, "a file but not an image the viewer shows: the core's `image` decides");
        assert_eq!(opens("c", &unnamed, id(), None), None, "unanswered and saying nothing: nothing");
        let photo = r(json!({ "kind": "media", "id": "m2", "name": "a.png", "mimeType": "image/png" }));
        assert!(opens("c", &photo, id(), None).is_some(), "unanswered, an image by its type");
        assert_eq!(opens("c", &photo, id(), Some(&none)), None, "the core's word over the type");
    }
}
