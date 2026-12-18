//! Window ownership of native editors and their authenticated per-computer transports.
use super::*;
use super::editor::ComposerEditor;
use crate::{column::ColumnPlace, front::Front, motion::Rect, shell::Shell};
use cadrega_core_client::{Client, Endpoint, EventStream, Push, StreamEvent};
use futures::StreamExt;
use gpui::{AnyElement, Context, Entity, Focusable, Subscription, Window, div, prelude::*, px};
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

mod connection;
mod deferred;
mod events;
mod pictures;
pub(crate) use deferred::SAVE_QUIET;
pub(crate) use connection::{Connection, NativeBindings};

struct Mounted {
    view: Entity<ComposerView>,
    _subscription: Subscription,
    _early_edits: Subscription,
    /// The field left: its typed draft is written at once (`DeferredSave::flush`).
    _blur: Subscription,
    connection: Option<Arc<Connection>>,
    stream: Option<EventStream>,
    feed: Option<gpui::Task<()>>,
    visible: bool,
    /// Shown this frame via its cached GPU picture (e.g. a side chat in Panoramica):
    /// keeps the slot resident without keeping background SSE streams alive.
    pictured: bool,
    closed: bool,
    last_used: std::time::Instant,
    arbiter: Option<gpui::Task<()>>,
    accounts_revision: Option<u64>,
    chat_revision: Option<(u64, usize)>,
    /// The chats' revision this composer's facts (above.rs `ChatFacts`) were read at.
    facts_revision: Option<(u64, usize)>,
    picture: pictures::FooterPicture,
    /// The height it was last laid out at in a chat's own column (not on the card, not beside):
    /// what the column's timeline leaves it, kept between frames (`Host::footer_height`).
    height: Option<f32>,
}
/// «Nuovo worktree» armed on a new chat's tray. Deferred: it is a mark on the draft and nothing
/// more until the first message is sent, when the core makes the worktree with the chat
/// (`conversation.create`'s `worktree`). No branch, no folder, no checkout before that.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct PendingWorktree {
    /// The project's folder it was armed for: with another project, it is armed no more.
    pub cwd: String,
    /// The local branch it starts from; none, the project's HEAD.
    pub base_branch: Option<String>,
}

#[derive(Default)]
pub struct Host {
    #[cfg(test)]
    held_model_reads: Option<Vec<ComposerEffect>>,
    store: ComposerStore,
    takes: HashMap<ComposerTarget, dictation::DictationTake>,
    mounted: HashMap<ComposerTarget, Mounted>,
    pub columns: Vec<(usize, Front, ColumnPlace)>,
    pub hits: Vec<(Rect, ComposerTarget)>,
    /// Off-screen composer captures hoisted to the root render tree (outside `in_main`)
    /// so sidebar clipping never truncates miniature textures.
    pub(crate) captures: Vec<AnyElement>,
    /// Single reusable passive view used to snapshot unmounted side chat composers
    /// in Panoramica (at most one capture per frame, zero SSE streams or RPCs).
    camera: Option<Entity<ComposerView>>,
    camera_busy: bool,
    side_pictures: HashMap<ComposerTarget, pictures::SideComposerPicture>,
    floating_layout: HashMap<ComposerTarget, ComposerLayout>,
    /// The floating card's title row, as open as it is under what floats above the card: the
    /// room each floating composer leaves for it (`LayoutConstraints::float_gap`).
    float_gap: HashMap<ComposerTarget, f32>,
    /// A branch this window switched a project to (the tray's «Rami»), shown until its
    /// Computer's catalogue says it too: project folder → branch.
    switched_branch: HashMap<String, String>,
    /// The worktree armed for each new chat's draft (`PendingWorktree`), until it is sent, its
    /// project or its Computer changes, or it is switched off.
    pending_worktree: HashMap<ComposerTarget, PendingWorktree>,
    paste_files: HashMap<std::path::PathBuf, tempfile::TempDir>,
    /// Each composer's writes to its drafts store, in the order the store emitted them
    /// (`DraftOrder`), per connection.
    draft_order: DraftOrder,
    /// Each composer's typed draft waiting for the pause in its typing to be written
    /// (deferred.rs): one write per burst of keystrokes.
    deferred: HashMap<ComposerTarget, Arc<deferred::DeferredSave>>,
    typing: Option<Front>,
    /// This Mac's chats for «@», built once per change of the chats and shared by every editor.
    mentions: Option<((u64, usize), std::rc::Rc<Vec<picker::mention::MentionCandidate>>)>,
    /// This Mac's voice as its core last said (voice.rs), shared by every composer; the read
    /// under way, and the connection it was last read on.
    voice: std::rc::Rc<voice::VoiceFacts>,
    voice_rev: u64,
    voice_read: Option<gpui::Task<()>>,
    voice_read_for: Option<u64>,
    /// Settings was open at the last frame: closed, the voice is read again.
    settings_open: bool,
}

impl Host {
    pub fn dictation(&mut self, target: &ComposerTarget) -> &dictation::DictationTake {
        self.takes.entry(target.clone()).or_default()
    }

    /// The composer whose editor has the window's focus, if one has (find.rs: whose ⌘F it is).
    pub(crate) fn focused_target(&self, window: &Window, cx: &gpui::App) -> Option<&ComposerTarget> {
        self.mounted.iter().find(|(_, slot)| slot.view.read(cx).focus_handle(cx).is_focused(window)).map(|(target, _)| target)
    }

    pub fn view(&self, target: &ComposerTarget) -> Option<&Entity<ComposerView>> {
        self.mounted.get(target).map(|s| &s.view)
    }

    pub fn core_client(&self, target: &ComposerTarget) -> Option<Client> {
        self.mounted.get(target)?.connection.as_ref()
            .filter(|connection| connection.active())
            .map(|connection| connection.port.client())
    }
    pub(crate) fn retain_fronts(&mut self, fronts: &std::collections::HashSet<Front>) {
        if self.mounted.is_empty() && self.takes.is_empty() && self.side_pictures.is_empty() && self.pending_worktree.is_empty() { return; }
        let targets: std::collections::HashSet<_> = fronts.iter().map(target).collect();
        // A «+» space closed takes the worktree armed for it away.
        self.pending_worktree.retain(|t, _| targets.contains(t) || matches!(&t.place, ComposerPlace::Launcher(id) if id == "new"));
        self.takes.retain(|t, take| {
            let keep = targets.contains(t) || matches!(&t.place, ComposerPlace::Launcher(id) if id == "new");
            if !keep && take.busy() {
                take.cancel();
            }
            keep
        });
        for (t, slot) in &mut self.mounted {
            slot.closed = !targets.contains(t) && !matches!(&t.place, ComposerPlace::Launcher(id) if id == "new");
        }
        for (t, pic) in &mut self.side_pictures {
            pic.closed = !targets.contains(t);
        }
    }

    pub fn voice(&self) -> &std::rc::Rc<voice::VoiceFacts> {
        &self.voice
    }

    #[cfg(test)]
    pub(crate) fn set_voice_for_test(&mut self, facts: voice::VoiceFacts) {
        self.voice = std::rc::Rc::new(facts);
        self.voice_rev += 1;
    }

    pub(crate) fn measured(&self, front: &Front) -> bool {
        self.mounted.get(&target(front)).is_some_and(|s| s.visible)
    }

    /// The height a chat's composer last had in its own column, visible this frame or not: what
    /// its timeline's picture is taken without (`column_timeline_size`). None before it is laid out.
    pub(crate) fn footer_height(&self, front: &Front) -> Option<f32> {
        self.mounted.get(&target(front))?.height
    }
}

/// Where the composer stands in its column: its left from the column's, and its width
/// (design.css). In a chat `.followup-wrap`: the timeline's rows (`row_width`, the column less
/// both gutters up to 1040, or less 24 px in a narrow column), moved left up to 24 px with the
/// rows while the column has the room (`.only-pane`, timeline/native.rs `place`). On the new
/// chat's page `.new-agent-wrap`: 100 px less than the column up to 754 (32 less in a narrow
/// window), centred. The floating card's composer is the card's width.
pub fn footer_span(placement: Placement, launcher: bool, column_w: f32, window_w: f32) -> (f32, f32) {
    use crate::timeline::style::{NARROW_COLUMN, row_center, row_width};
    match placement {
        Placement::Floating => (0., column_w),
        _ if launcher => {
            let w = if window_w <= 760. { column_w - 32. } else { (column_w - 100.).min(754.) }.max(90f32.min(column_w));
            ((column_w - w) / 2., w)
        }
        _ => {
            // The chapter gutter appears at 501 pt. Grow it out of the extra room
            // instead of jumping 64 pt wider as the column shrinks past 500.
            let narrow = row_width(column_w.min(NARROW_COLUMN));
            let w = row_width(column_w).max(narrow).max(1.).min(column_w);
            (row_center(column_w) - w / 2., w)
        }
    }
}

/// A chat's composer beside its Riepilogo (poses.rs `summary_dock`): moved and narrowed with
/// its rows, centred where they stand. Only a chat's own column (`Main`, not the new chat's page).
pub fn docked_span(span: (f32, f32), dock: Option<crate::poses::Dock>) -> (f32, f32) {
    match dock {
        Some(d) if d.shift != 0. || d.narrow != 0. => (span.0 + d.shift + d.narrow / 2., (span.1 - d.narrow).max(1.)),
        _ => span,
    }
}

/// The new chat's page centres its composer in the column (`.new-chat-body`, its 26 px under
/// the card being the layout's own), 11 px lower in a window wide and tall enough
/// (`.only-pane .new-agent-wrap`).
pub fn launcher_top(column_h: f32, height: f32, window: (f32, f32)) -> f32 {
    let lower = if window.0 > 760. && window.1 > 650. { 11. } else { 0. };
    (((column_h - height) / 2.).max(0.) + lower).min((column_h - height).max(0.))
}

pub fn enabled() -> bool {
    crate::switches::native_composer() == Some("1")
}

/// These fixtures populate a helper's web composer. Run them with that composer
/// selected, even when the developer's shell exports the native feature flag.
#[cfg(test)]
pub(crate) fn ran_with_web_composer() -> bool {
    if !enabled() { return false; }
    let thread = std::thread::current();
    let test = thread.name().expect("named test");
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", test, "--nocapture"])
        .env("CADREGA_NATIVE_COMPOSER", "0")
        .output().unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(output.status.success() && stdout.contains("1 passed"), "{stdout} {}", String::from_utf8_lossy(&output.stderr));
    true
}

pub fn target(front: &Front) -> ComposerTarget {
    ComposerTarget {
        computer: front
            .paired()
            .cloned()
            .map_or(ComposerComputer::Local, ComposerComputer::Paired),
        place: match front {
            Front::Draft(_, key) => ComposerPlace::Launcher(key.clone()),
            Front::Chat(key) => ComposerPlace::Chat(key.id().into()),
        },
    }
}

impl Shell {
    pub(crate) fn native_footer(&self, front: &Front) -> bool {
        enabled() && self.native_transcript(front) && !self.unconfirmed_bot(front)
    }

    pub(crate) fn composer_identity_changed(
        &self,
        pin: &crate::front::Pin,
        identity: Option<&crate::broker::model::Identity>,
    ) -> bool {
        self.composer
            .mounted
            .values()
            .filter_map(|s| s.connection.as_ref())
            .any(|b| {
                matches!(b.port.computer(), ComposerComputer::Paired(p) if p == pin) && b.identity.as_ref() != identity
            })
    }

    pub(crate) fn retire_native_writer(&mut self, pin: &crate::front::Pin) {
        self.composer.takes.retain(|t, _| !matches!(&t.computer, ComposerComputer::Paired(p) if p == pin));
        for (target, slot) in &mut self.composer.mounted {
            if matches!(&target.computer, ComposerComputer::Paired(p) if p == pin) {
                if let Some(connection) = &slot.connection {
                    connection.retire();
                }
                slot.stream = None;
                slot.feed.take();
            }
        }
    }

    pub(crate) fn composer_generation(&self, target: &ComposerTarget) -> Option<u64> {
        self.composer_binding(target).map(|bound| bound.generation)
    }

    fn composer_binding(&self, target: &ComposerTarget) -> Option<Arc<Connection>> {
        let helper = match &target.computer {
            ComposerComputer::Local => &self.helper,
            ComposerComputer::Paired(pin) => &self.computers.live.get(pin)?.helper,
        };
        let identity = match &target.computer {
            ComposerComputer::Local => None,
            ComposerComputer::Paired(pin) => Some(crate::paired::readable(self.paired_entry(pin)?)?),
        };
        helper.native_composer_connection(&target.computer, identity)
    }

    /// The folder a new chat of `dest` starts in: the launcher's choice for its Computer, or
    /// the one a «+» space was made with.
    pub(super) fn launch_directory(&self, dest: &ComposerTarget) -> Option<String> {
        if !matches!(dest.place, ComposerPlace::Launcher(_)) {
            return None;
        }
        if dest.key() == "new" {
            let on = match &dest.computer {
                ComposerComputer::Local => crate::front::Computer::Here,
                ComposerComputer::Paired(pin) => crate::front::Computer::Paired(pin.clone()),
            };
            self.selected_folder(&on).map(|f| f.directory().to_owned())
        } else {
            self.drafts.iter().find(|d| d.id == dest.key()).map(|d| d.directory.clone())
        }
    }

    /// The worktree armed for `dest`'s draft, while the chat would still start in the project
    /// it was armed for (a project of this Mac's).
    pub(crate) fn pending_worktree(&self, dest: &ComposerTarget) -> Option<&PendingWorktree> {
        let pending = self.composer.pending_worktree.get(dest)?;
        let directory = self.launch_directory(dest)?;
        (!dest.paired() && directory != cadrega_sidebar::NO_PROJECT && directory == pending.cwd).then_some(pending)
    }

    /// The draft's worktree is armed no more: its project or its Computer changed, it went
    /// without a project, it was switched off, or its message left.
    pub(crate) fn disarm_worktree(&mut self, dest: &ComposerTarget) {
        self.composer.pending_worktree.remove(dest);
    }

    pub(super) fn conversation_for_target(
        &self,
        target: &ComposerTarget,
    ) -> Option<&cadrega_core_client::Conversation> {
        let ComposerPlace::Chat(id) = &target.place else { return None };
        match &target.computer {
            ComposerComputer::Local => self.model.as_ref()?.state.conversation(id),
            ComposerComputer::Paired(pin) => self.paired_entry(pin)?.rows.iter().find(|c| c.id == *id),
        }
    }

    pub(crate) fn composer_dispatch(&mut self, target: ComposerTarget, intent: ComposerIntent, cx: &mut Context<Self>) {
        let binding = self.composer_binding(&target);
        if let ComposerIntent::Complete(op, _) = &intent
            && binding.as_ref().map(|b| b.generation) != Some(op.generation)
        {
            self.composer.store.retired_completion(op);
            return;
        }
        if binding.is_none() && !matches!(intent, ComposerIntent::Notice(_) | ComposerIntent::Visit(_)) {
            return;
        }
        // A keystroke: its save waits for the pause in the typing (deferred.rs), and the
        // composer's picture is taken once it pauses too (pictures.rs `live_picture`).
        let typing = matches!(intent, ComposerIntent::Text(_));
        // A save's answer that changes nothing shown (written, or older than one already written):
        // no new snapshot for the view, no picture taken again, no frame.
        let quiet = match &intent {
            ComposerIntent::Complete(op, Ok(v)) => {
                self.composer.store.persisting(op) && (!drafts::save_refused(v) || drafts::superseded(v))
            }
            _ => false,
        };
        let marks = quiet.then(|| self.composer.store.shown_marks(&target));
        // A new connection reads the draft again: a typed draft still waiting for its write on the
        // old one is not lost under that read, it is kept and written on the new one.
        let mut carried = false;
        if let ComposerIntent::Connect(g) = &intent
            && let Some(waiting) = self.composer.deferred.get(&target)
            && waiting.generation < *g
        {
            carried = waiting.cancel().is_some();
            self.composer.deferred.remove(&target);
        }
        let stamp = self.composer.store.catalog_stamp(&target.computer);
        let mut effects = self.composer.store.dispatch(target.clone(), intent);
        if stamp != self.composer.store.catalog_stamp(&target.computer) {
            // A side chat may have the picker open when another chat finishes the read.
            let peers: Vec<_> = self.composer.mounted.keys()
                .filter(|t| t.computer == target.computer && **t != target).cloned().collect();
            for peer in peers {
                let snapshot = self.composer.store.snapshot_seeded(&peer, self.conversation_for_target(&peer), false);
                let slot = self.composer.mounted.get_mut(&peer).unwrap();
                slot.picture.dirty = true;
                slot.view.update(cx, |v, cx| v.set_snapshot(snapshot, cx));
            }
        }
        if carried {
            self.composer.store.touch(&target);
        }
        // The message left with its worktree asked (the attempt keeps it, a retry too): the
        // next new chat of this draft starts with none armed.
        if effects.iter().any(|e| matches!(e.action, Effect::Begin { .. })) {
            self.disarm_worktree(&target);
        }
        if let Some(before) = marks
            && !before.1
            && effects.is_empty()
            && before == self.composer.store.shown_marks(&target)
        {
            return;
        }
        let conversation = self.conversation_for_target(&target).cloned();
        let mut snapshot = self.composer.store.snapshot_seeded(&target, conversation.as_ref(), false);
        let now = cx.background_executor().now();
        if let Some(slot) = self.composer.mounted.get_mut(&target) {
            slot.picture.dirty = true;
            if typing {
                slot.picture.typed = Some(now);
            }
            if snapshot.store_ready && let Some(early) = slot.view.update(cx, |v, cx| v.take_early_input(cx)) {
                let mut text = snapshot.draft.text;
                text.push_str(&early);
                effects.extend(self.composer.store.dispatch(target.clone(), ComposerIntent::Text(text)));
                snapshot = self.composer.store.snapshot_seeded(&target, conversation.as_ref(), false);
            }
            slot.view.update(cx, |v, cx| v.set_snapshot(snapshot.clone(), cx));
        }
        let Some(binding) = binding else { return };
        // The draft's stored pictures with nothing read for them yet (a draft restored, a
        // note taken back, a queued message being edited): read from this composer's Computer.
        self.read_wanted_previews(&target, cx);
        for effect in effects {
            #[cfg(test)]
            if let Some(reads) = &mut self.composer.held_model_reads
                && matches!(effect.action, Effect::Rpc { method: "models.list", .. })
            {
                reads.push(effect);
                continue;
            }
            let dest = effect.operation.target.clone();
            let effect = match self.defer_save(effect, typing, &binding, cx) {
                Some(effect) => effect,
                None => continue,
            };
            let b = binding.clone();
            // A pasted picture's file lives until its upload and its tile's read are both done.
            let temp = match &effect.action {
                Effect::Upload(src) => self.composer.paste_files.remove(&src.path).map(Arc::new),
                _ => None,
            };
            if let Effect::Upload(src) = &effect.action
                && src.mime.starts_with("image/")
                && src.size <= previews::MAX_BYTES
            {
                // Its tile now, from the file itself: the picture is there while it uploads.
                self.read_preview(&dest, previews::PreviewKey::Local(src.fingerprint.clone()), previews::PreviewSource::File(src.path.clone()), temp.clone(), cx);
            }
            let receipt = matches!(effect.action, Effect::Persist { .. }).then(||
                self.helper.pending_edit(dest.clone()));
            let turn = self.composer.draft_order.turn(&effect);
            let answer = cx.background_executor().spawn(async move {
                let _keep_file = temp;
                let turn = match turn {
                    Some(turn) => Some(turn.wait().await),
                    None => None,
                };
                let result = b.worker.execute(&b.port, &*b.drafts, &effect);
                // The next write of this composer goes to the store now, and only now.
                drop(turn);
                if let Some(done) = receipt {
                    // Superseded: a newer save's receipt is the one quit waits for.
                    done.report(matches!(&result, ComposerIntent::Complete(_, Ok(value))
                        if !drafts::save_refused(value) || drafts::superseded(value)));
                }
                result
            });
            cx.spawn(async move |this, cx| {
                let intent = answer.await;
                let _ = this.update(cx, |s, cx| s.composer_dispatch(dest, intent, cx));
            })
            .detach();
        }
        if let Some((visit, id)) = snapshot.created_chat
            && visit == self.launch.n
            && target == self::target(&self.typing_front())
        {
            self.composer
                .store
                .dispatch(target.clone(), ComposerIntent::Visit(visit));
            let front = match &target.computer {
                ComposerComputer::Local => {
                    self.created(id, Some(target.key().into()), cx);
                    None
                }
                ComposerComputer::Paired(pin) => {
                    crate::front::ChatKey::new(crate::front::Computer::Paired(pin.clone()), &id).map(Front::Chat)
                }
            };
            if let Some(front) = front {
                self.go_to(front, 1., 0., cx);
            }
        }
        cx.notify();
    }

    /// A save of a composer's draft: a keystroke's waits for the pause in the typing (deferred.rs),
    /// in the place of the one already waiting; any other save takes that place and is written at
    /// once; any other write of the draft (a send, a note taken back, a draft given back) first
    /// writes the one waiting, which keeps its place before it (`DraftOrder`). Gives back what is
    /// to run now, as it came.
    fn defer_save(
        &mut self,
        effect: ComposerEffect,
        typing: bool,
        binding: &Arc<Connection>,
        cx: &mut Context<Self>,
    ) -> Option<ComposerEffect> {
        let dest = effect.operation.target.clone();
        if !matches!(effect.action, Effect::Persist { .. }) {
            if DraftOrder::ordered(&effect.action) {
                self.flush_deferred(&dest);
            }
            return Some(effect);
        }
        let now = cx.background_executor().now();
        let generation = effect.operation.generation;
        let mut effect = effect;
        if let Some(waiting) = self.composer.deferred.get(&dest).filter(|w| w.generation == generation).cloned() {
            let receipt = Some(self.helper.pending_edit(dest.clone()));
            match waiting.replace(effect, receipt, !typing, now) {
                Ok(older) => {
                    // Never written: the newer draft is, in its place (it would have answered
                    // for an older revision, which changes nothing).
                    self.composer.store.retired_completion(&older.operation);
                    return None;
                }
                // Its write has begun: this save needs a place of its own (its receipt is
                // superseded by the one registered for it below or in the caller).
                Err((back, _)) => effect = back,
            }
        }
        if !typing {
            return Some(effect);
        }
        let receipt = Some(self.helper.pending_edit(dest.clone()));
        let turn = self.composer.draft_order.turn(&effect);
        let composing = self
            .composer
            .mounted
            .get(&dest)
            .map(|slot| slot.view.read(cx).editor().read(cx).composing_flag())
            .unwrap_or_default();
        let (save, woken) = deferred::DeferredSave::new(effect, receipt, composing, now);
        self.composer.deferred.insert(dest.clone(), save.clone());
        let b = binding.clone();
        let executor = cx.background_executor().clone();
        let answer = cx.background_executor().spawn(async move {
            let waiting = save.wait(&executor, woken).await?;
            let turn = match turn {
                Some(turn) => Some(turn.wait().await),
                None => None,
            };
            let result = b.worker.execute(&b.port, &*b.drafts, &waiting.effect);
            drop(turn);
            if let Some(done) = waiting.receipt {
                done.report(matches!(&result, ComposerIntent::Complete(_, Ok(value))
                    if !drafts::save_refused(value) || drafts::superseded(value)));
            }
            Some(result)
        });
        cx.spawn(async move |this, cx| {
            if let Some(intent) = answer.await {
                let _ = this.update(cx, |s, cx| s.composer_dispatch(dest, intent, cx));
            }
        })
        .detach();
        None
    }

    /// The typed draft of `target` waiting for its pause is written now: the field left, the
    /// chat changed, a send or another write of the draft on its way.
    pub(crate) fn flush_deferred(&self, target: &ComposerTarget) {
        if let Some(waiting) = self.composer.deferred.get(target) {
            waiting.flush();
        }
    }

    /// Every typed draft waiting for its pause is written now.
    pub(crate) fn flush_all_deferred(&self) {
        for waiting in self.composer.deferred.values() {
            waiting.flush();
        }
    }

    /// Reads the stored pictures a composer's strip wants (`ComposerView::take_wanted_previews`)
    /// through that composer's own connection: this Mac's core, or its paired Computer's.
    pub(crate) fn read_wanted_previews(&mut self, dest: &ComposerTarget, cx: &mut Context<Self>) {
        let Some(slot) = self.composer.mounted.get(dest) else { return };
        if !slot.view.read(cx).previews_pending() || !slot.connection.as_ref().is_some_and(|c| c.active()) {
            return;
        }
        let wanted = slot.view.update(cx, |v, _| v.take_wanted_previews());
        for (key, source) in wanted {
            self.read_preview(dest, key, source, None, cx);
        }
    }

    /// One picture read off the frame, and its tile told when it is there. `keep` holds a
    /// pasted picture's temporary file until the read is done. The answer goes only to the
    /// view that asked: a composer remounted meanwhile asks again for itself.
    fn read_preview(
        &mut self,
        dest: &ComposerTarget,
        key: previews::PreviewKey,
        source: previews::PreviewSource,
        keep: Option<Arc<tempfile::TempDir>>,
        cx: &mut Context<Self>,
    ) {
        let Some(slot) = self.composer.mounted.get(dest) else { return };
        let client = slot.connection.as_ref().filter(|c| c.active()).map(|c| c.port.client());
        let id = slot.view.entity_id();
        slot.view.update(cx, |v, _| v.begin_preview(key.clone()));
        // What the bytes become is the key's: the strip's tile, or a note's square thumbnail.
        let wanted = key.clone();
        let read = cx.background_executor().spawn(async move {
            let _keep = keep;
            let bytes = match source {
                previews::PreviewSource::File(path) => std::fs::read(path),
                previews::PreviewSource::Stored(attachment) => match client {
                    Some(client) => client.attachment_bytes(&attachment).map(|(bytes, _)| bytes).map_err(std::io::Error::other),
                    None => Err(std::io::Error::other("no connection")),
                },
            };
            previews::Read::for_key(&wanted, bytes)
        });
        let dest = dest.clone();
        cx.spawn(async move |this, cx| {
            let read = read.await;
            let _ = this.update(cx, |s, cx| {
                let Some(slot) = s.composer.mounted.get_mut(&dest).filter(|slot| slot.view.entity_id() == id) else { return };
                // The footer's kept picture (Panoramica's miniature) is taken again with it.
                slot.picture.dirty = true;
                slot.view.update(cx, |v, cx| v.finish_preview(key, read, cx));
                s.read_wanted_previews(&dest, cx);
                cx.notify();
            });
        })
        .detach();
    }

    fn composer_connect(&mut self, dest: &ComposerTarget, binding: Arc<Connection>, cx: &mut Context<Self>) {
        let generation = binding.generation;
        let (tx, mut rx) = futures::channel::mpsc::unbounded();
        {
            let mut updates = binding.updates.lock().unwrap();
            updates.retain(|tx| !tx.is_closed());
            updates.push(tx);
        }
        let target = dest.clone();
        self.composer.mounted.get_mut(dest).unwrap().arbiter = Some(cx.spawn(async move |this, cx| {
            while let Some(snapshot) = rx.next().await {
                let keep = this.update(cx, |s, cx| {
                    if s.composer_binding(&target).is_none_or(|b| b.generation != generation) {
                        return false;
                    }
                    s.composer_dispatch(target.clone(), ComposerIntent::Arbiter { generation, snapshot }, cx);
                    true
                });
                if keep.ok() != Some(true) {
                    break;
                }
            }
        }));
        if let ComposerPlace::Chat(chat) = &dest.place {
            let (stream, mut events) = binding.port.subscribe(chat);
            self.composer.mounted.get_mut(dest).unwrap().stream = Some(stream);
            let target = dest.clone();
            let offset = self.composer.store.snapshot(dest).footer_seq.unwrap_or_default();
            let chat = chat.clone();
            self.composer.mounted.get_mut(dest).unwrap().feed = Some(cx.spawn(async move |this, cx| {
                let mut feed = state::footer::FooterFeed::new(chat.clone());
                while let Some(event) = events.next().await {
                    // The client decodes needs-only account notices as Push::Other.
                    let reread = target.paired() && matches!(&event,
                        StreamEvent::Push(Push::Accounts { .. } | Push::Reset));
                    match event {
                        StreamEvent::Opened { .. } => {
                            let b = binding.clone();
                            let c = chat.clone();
                            let ticket = feed.ticket();
                            let (bootstrap, page, executions) = cx
                                .background_executor()
                                .spawn(
                                    async move { (b.port.bootstrap(), b.port.footer_page(&c), b.port.executions(&c)) },
                                )
                                .await;
                            if let Ok(value) = bootstrap {
                                feed.bootstrap(ticket, &value);
                            }
                            if let Ok(value) = page {
                                feed.page(&value);
                            }
                            if let Ok(value) = executions {
                                feed.executions(ticket, value);
                            }
                        }
                        StreamEvent::Push(p) => feed.push(&p),
                        StreamEvent::Lost(_) => continue,
                    }
                    let (sequence, snapshot) = feed.snapshot();
                    if this
                        .update(cx, |s, cx| {
                            if s.composer_binding(&target).is_none_or(|b| b.generation != generation) {
                                return false;
                            }
                            if reread {
                                s.composer_dispatch(target.clone(), ComposerIntent::ReadModels { refresh: false }, cx);
                            }
                            s.composer_dispatch(
                                target.clone(),
                                ComposerIntent::Footer {
                                    generation,
                                    sequence: sequence + offset,
                                    snapshot,
                                },
                                cx,
                            );
                            true
                        })
                        .ok()
                        != Some(true)
                    {
                        break;
                    }
                }
            }));
        }
        for intent in [
            ComposerIntent::Connect(generation),
            ComposerIntent::ReadModels { refresh: false },
            ComposerIntent::ReadLoadout,
        ] {
            self.composer_dispatch(dest.clone(), intent, cx);
        }
        if !dest.paired() {
            self.composer_dispatch(dest.clone(), ComposerIntent::ReadStash, cx);
            if self.composer.voice_read_for != Some(generation) {
                self.read_voice_facts(cx);
            }
        }
    }

    fn native_footer_layout(
        &mut self,
        front: &Front,
        placement: Placement,
        column: Rect,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> (Entity<ComposerView>, ComposerLayout) {
        let dest = target(front);
        if !self.composer.mounted.contains_key(&dest) {
            let snapshot = self.composer.store.snapshot_seeded(&dest, self.conversation_row(front), false);
            let view =
                cx.new(|cx| ComposerView::new(dest.clone(), placement, snapshot, self.theme.clone(), window, cx));
            if !view.read(cx).snapshot().store_ready {
                view.update(cx, |v, cx| v.begin_loading(cx));
            }
            let subscription = cx.subscribe_in(&view, window, |s, v, e, window, cx| {
                s.composer_event(&v.read(cx).target.clone(), e, window, cx)
            });
            // The editor can take input before the initial archive read. Quit must
            // see it even though there is no persistence worker for this revision yet.
            let buffered_view = view.clone();
            let editor = view.read(cx).editor().clone();
            let mut buffered_receipt: Option<crate::helper::EditReceipt> = None;
            let early_edits = cx.subscribe_in(&editor, window, move |s, _, event, _, cx| {
                if !matches!(event, super::editor::EditorEvent::Changed { .. }) { return; }
                if let Some(previous) = buffered_receipt.take() { previous.report(true); }
                let view = buffered_view.read(cx);
                if view.has_buffered_input(cx) {
                    let receipt = s.helper.pending_edit(view.target.clone());
                    receipt.report(false);
                    buffered_receipt = Some(receipt);
                }
            });
            // The field left: what was typed is written now, not at the end of its pause.
            let focus = editor.read(cx).focus_handle(cx);
            let left = dest.clone();
            let blur = cx.on_blur(&focus, window, move |s, _, _| s.flush_deferred(&left));
            self.composer.mounted.insert(
                dest.clone(),
                Mounted {
                    view,
                    _subscription: subscription,
                    _early_edits: early_edits,
                    _blur: blur,
                    connection: None,
                    stream: None,
                    feed: None,
                    visible: true,
                    pictured: false,
                    closed: false,
                    last_used: std::time::Instant::now(),
                    arbiter: None,
                    accounts_revision: None,
                    chat_revision: None,
                    facts_revision: None,
                    picture: Default::default(),
                    height: None,
                },
            );
        }
        let binding = self.composer_binding(&dest);
        let accounts_revision = self.model.as_ref().map(|m| m.state.accounts_revision());
        let slot = self.composer.mounted.get_mut(&dest).unwrap();
        let view = slot.view.clone();
        slot.visible = true;
        slot.last_used = std::time::Instant::now();
        if slot.arbiter.is_none()
            || slot.connection.as_ref().map(|b| b.generation) != binding.as_ref().map(|b| b.generation)
        {
            slot.stream = None;
            slot.feed.take();
            slot.arbiter.take();
            slot.connection = binding.clone();
            slot.accounts_revision = accounts_revision;
            if let Some(binding) = binding {
                if !view.read(cx).snapshot().store_ready {
                    view.update(cx, |v, cx| v.begin_loading(cx));
                }
                self.composer_connect(&dest, binding, cx);
            } else if view.read(cx).snapshot().store_ready {
                view.update(cx, |v, cx| {
                    let mut snap = v.snapshot().clone();
                    snap.store_ready = false;
                    v.set_snapshot(snap, cx);
                });
            }
        } else if !dest.paired() && accounts_revision.is_some() && slot.accounts_revision != accounts_revision {
            slot.accounts_revision = accounts_revision;
            self.composer_dispatch(dest.clone(), ComposerIntent::ReadModels { refresh: false }, cx);
        }
        let revision = self.model.as_ref().map(|m| m.chats_rev());
        // The chat's facts also follow what the call layer knows of its calls (call.rs).
        let facts_revision = revision.map(|(r, n)| (r.wrapping_add(self.call.rev().wrapping_mul(1 << 40)), n));
        if !dest.paired() && revision != self.composer.mounted[&dest].chat_revision {
            // Built once per change of the chats, whatever the number of editors.
            let mentions = match (&self.composer.mentions, revision) {
                (Some((r, list)), Some(now)) if *r == now => list.clone(),
                _ => {
                    let list: std::rc::Rc<Vec<_>> = std::rc::Rc::new(
                        self.model
                            .iter()
                            .flat_map(|m| &m.state.conversations)
                            .map(|row| picker::mention::MentionCandidate {
                                reference: ChatReference {
                                    id: row.id.clone(),
                                    title: row.title.clone(),
                                    computer: None,
                                },
                                detail: Some(row.cwd.clone()),
                            })
                            .collect(),
                    );
                    if let Some(now) = revision {
                        self.composer.mentions = Some((now, list.clone()));
                    }
                    list
                }
            };
            self.composer.mounted.get_mut(&dest).unwrap().chat_revision = revision;
            view.update(cx, |v, _| v.mentions = mentions);
        }
        let on = front
            .paired()
            .cloned()
            .map_or(crate::front::Computer::Here, crate::front::Computer::Paired);
        let machine = front
            .paired()
            .and_then(|pin| self.paired_entry(pin))
            .map(|e| e.name.clone());
        // A worktree armed for a project the draft has no more (another chosen in the sidebar,
        // its Computer changed) is armed no more: it never comes back with the project.
        if self.composer.pending_worktree.contains_key(&dest) && self.pending_worktree(&dest).is_none() {
            self.disarm_worktree(&dest);
        }
        let tray = front.is_draft().then(|| {
            let folder = self.selected_folder(&on);
            // The project's folder; none while the chat has no project.
            let directory = folder.as_ref().map(|p| p.directory().to_owned()).filter(|d| d != cadrega_sidebar::NO_PROJECT);
            let worktree = self.pending_worktree(&dest).filter(|p| directory.as_deref() == Some(p.cwd.as_str()));
            TraySpec {
                projectless: folder.as_ref().is_some_and(|p| p.directory() == cadrega_sidebar::NO_PROJECT),
                project: directory.as_deref().map(|d| std::path::Path::new(d).file_name().map_or_else(|| d.into(), |n| n.to_string_lossy().to_string())),
                // «Locale» for this Mac, the Computer's name for another.
                machine: self.launcher_on().then(|| machine.clone().unwrap_or_else(|| cadrega_i18n::t("shell.composer.local").into())),
                // The repository's branch, where the Computer published it for the project (or
                // the one just switched to here, until the catalogue says it).
                branch: directory.as_deref().and_then(|d| {
                    let published = self.project_catalog(&on).and_then(|c| c.find(d)?.branch.clone()).filter(|b| !b.is_empty());
                    match self.composer.switched_branch.get(d) {
                        Some(switched) if published.as_ref() != Some(switched) => Some(switched.clone()),
                        _ => published,
                    }
                }),
                // «•••»: a project of this Mac's, the one the chat will start in. Another
                // Computer's page refuses `git.checkout`, and its core may not make worktrees yet.
                more: !dest.paired() && directory.is_some() && directory == self.launch_directory(&dest),
                worktree: worktree.map(|p| layout::TrayWorktree { base: p.base_branch.clone() }),
            }
        });
        let viewport = window.viewport_size();
        let launcher = matches!(dest.place, ComposerPlace::Launcher(_));
        let dock = (placement == Placement::Main && !launcher).then(|| self.column.docks.get(front).copied()).flatten();
        let (_, width) = docked_span(footer_span(placement, launcher, column.w, f32::from(viewport.width)), dock);
        let prefs = (!dest.paired()).then(|| self.model.as_ref().and_then(|m| m.appearance.as_ref()).map(|a| a.providers.clone())).flatten();
        // The chat as its row says it (a Bot, a call, the chats that ask, a turn being
        // stopped): this Mac's read once per change of its chats, another Computer's each frame
        // (one row). A new chat has only its folder, for a dictation.
        let facts = if launcher {
            let folder = self.selected_folder(&on).map(|f| f.directory().to_owned()).filter(|d| d != cadrega_sidebar::NO_PROJECT);
            Some(above::ChatFacts { cwd: folder.unwrap_or_default(), ..Default::default() })
        } else if dest.paired() {
            Some(self.conversation_row(front).map(|row| above::ChatFacts::of(row, &[], false)).unwrap_or_default())
        } else if facts_revision != self.composer.mounted[&dest].facts_revision {
            self.composer.mounted.get_mut(&dest).unwrap().facts_revision = facts_revision;
            let all = self.model.as_ref().map(|m| m.state.conversations.as_slice()).unwrap_or_default();
            let mut facts = self.conversation_row(front).map(|row| above::ChatFacts::of(row, all, true)).unwrap_or_default();
            // Voce & Chiamate 3.5: a call the call layer holds on this chat shows as the row's would.
            if facts.voice.is_none() && front.local().is_some_and(|id| self.call.calling(id)) {
                facts.voice = Some("active".into());
            }
            Some(facts)
        } else {
            None
        };
        // This Mac's voice, its dictation of this composer, and whether a page here can hold a
        // call (the island's): another Computer's page has none of the three.
        let local = !dest.paired();
        let voice = self.composer.voice.clone();
        let watch = local.then(|| self.composer.dictation(&dest).watch());
        let voice_host = local && self.call_voice_host();
        let gap = self.composer.float_gap.get(&dest).copied().unwrap_or(0.);
        let command_client = self.composer.core_client(&dest);
        let (layout, visual_changed) = view.update(cx, |v, cx| {
            let mut changed = false;
            if let Some(facts) = facts {
                changed |= v.chat != facts;
                v.set_chat(facts, cx);
            }
            if let Some(client) = command_client { v.load_commands(client, window, cx); }
            changed |= v.voice != local || v.voice_host != voice_host || v.tray != tray;
            v.voice = local;
            v.voice_host = voice_host;
            v.set_voice_facts(&voice, cx);
            if let Some(watch) = watch {
                v.set_dictation(watch, cx);
            }
            v.tray = tray;
            if local {
                changed |= v.set_cli_hints(&self.cli_versions, cx);
            }
            v.set_other_computer(machine, cx);
            v.set_provider_prefs(prefs.as_ref(), cx);
            v.set_theme(self.theme.clone(), cx);
            v.set_frame(
                FooterFrame {
                    width,
                    container_width: column.w,
                    column_height: column.h,
                },
                cx,
            );
            v.set_placement(placement, cx);
            v.set_float_gap(if placement == Placement::Floating { gap } else { 0. }, cx);
            (v.prepare_layout(window, cx), changed)
        });
        if visual_changed {
            self.composer.mounted.get_mut(&dest).unwrap().picture.dirty = true;
        }
        // A dictation's text that came while the frames were someone else's goes into the
        // field now; the layout drawn next has it.
        if local
            && let Some(take) = self.composer.takes.get(&dest)
            && take.phase() != dictation::Phase::Recording
            && view.update(cx, |v, cx| v.receive_dictation(take, cx))
        {
            self.composer.mounted.get_mut(&dest).unwrap().picture.dirty = true;
            let layout = view.update(cx, |v, cx| v.prepare_layout(window, cx));
            return (view, layout);
        }
        (view, layout)
    }

    /// This Mac's voice read again from its core: Settings › Voce (who transcribes, the
    /// cleanup, who speaks) and which engines can work now. One read at a time; the composers
    /// follow at the next frame.
    pub(crate) fn read_voice_facts(&mut self, cx: &mut Context<Self>) {
        if self.composer.voice_read.is_some() {
            return;
        }
        let local = ComposerTarget { computer: ComposerComputer::Local, place: ComposerPlace::Launcher("new".into()) };
        let Some(binding) = self.composer_binding(&local) else { return };
        self.composer.voice_read_for = Some(binding.generation);
        let client = binding.port.client();
        let read = cx.background_executor().spawn(async move {
            let ask = |method: &str| client.call_blocking(method, serde_json::json!({}));
            (ask("voice.settings.get"), ask("dictation.engines"), ask("voice.engines"))
        });
        self.composer.voice_read = Some(cx.spawn(async move |this, cx| {
            let (settings, dictation, realtime) = read.await;
            let _ = this.update(cx, |s, cx| {
                s.composer.voice_read = None;
                let mut facts = (*s.composer.voice).clone();
                if let Ok(v) = &settings {
                    facts.settings(v);
                }
                if let Ok(v) = &dictation {
                    facts.dictation(v);
                }
                if let Ok(v) = &realtime {
                    facts.realtime(v);
                }
                if facts != *s.composer.voice {
                    s.composer.voice = std::rc::Rc::new(facts);
                    s.composer.voice_rev += 1;
                    for slot in s.composer.mounted.values_mut() {
                        slot.picture.dirty = true;
                    }
                    cx.notify();
                }
            });
        }));
    }

    /// The floating card's composer laid out at the card's width, `gap` of its title row open
    /// under what floats above the card: its whole height, and where the card's ground begins
    /// in it (`ComposerLayout::ground_top`, the gap included).
    pub(crate) fn measure_floating_footer(
        &mut self,
        front: &Front,
        width: f32,
        height: f32,
        gap: f32,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> (f32, f32) {
        self.composer.float_gap.insert(target(front), gap);
        let (_, layout) = self.native_footer_layout(
            front,
            Placement::Floating,
            Rect {
                w: width,
                h: height,
                ..Default::default()
            },
            window,
            cx,
        );
        let (foot, ground) = (layout.height, layout.ground_top().min(layout.height));
        self.composer.floating_layout.insert(target(front), layout);
        (foot, ground)
    }

    /// Exact cutout rectangles (in window points) for whatever this frame's measured floating
    /// native composer draws above the card's top (`card_top`). Returns `None` when no layout was
    /// measured this frame (so the caller can fall back to the bounding box).
    pub(crate) fn floating_above_holes(
        &self,
        front: &Front,
        footer_x: f32,
        footer_y: f32,
        card_top: f32,
    ) -> Option<Vec<crate::surfaces::ExtraHole>> {
        let layout = self.composer.floating_layout.get(&target(front))?;
        let ink = &self.theme.composer;
        Some(layout_above_holes(
            layout,
            ink.tray.radius,
            ink.band.radius,
            ink.chip.radius,
            footer_x,
            footer_y,
            card_top,
        ))
    }

    pub(crate) fn native_footer_element(
        &mut self,
        front: &Front,
        placement: Placement,
        column: Rect,
        clip: Option<Rect>,
        opacity: f32,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> (f32, AnyElement) {
        let dest = target(front);
        let (view, layout) = if placement == Placement::Floating
            && let Some(layout) = self.composer.floating_layout.remove(&dest)
        {
            let slot = self.composer.mounted.get_mut(&dest).unwrap();
            slot.visible = true;
            slot.last_used = std::time::Instant::now();
            (slot.view.clone(), layout)
        } else {
            self.native_footer_layout(front, placement, column, window, cx)
        };
        let height = layout.height.min(column.h);
        if !matches!(placement, Placement::Floating | Placement::Side)
            && let Some(slot) = self.composer.mounted.get_mut(&dest)
        {
            slot.height = Some(height);
        }
        let viewport = window.viewport_size();
        let window_size = (f32::from(viewport.width), f32::from(viewport.height));
        let launcher = matches!(dest.place, ComposerPlace::Launcher(_)) && placement != Placement::Floating;
        let dock = (placement == Placement::Main && !launcher).then(|| self.column.docks.get(front).copied()).flatten();
        let (dx, width) = docked_span(footer_span(placement, launcher, column.w, window_size.0), dock);
        let top = if launcher { launcher_top(column.h, height, window_size) } else { column.h - height };
        let footer = Rect {
            x: column.x + dx,
            y: column.y + top,
            w: width,
            h: height,
        };
        let shown = clip.map_or(footer, |clip| crate::column::intersect(footer, clip));
        let interactive = opacity > 0. && !self.pano_showing();
        if interactive && self.accessibility.wanted() && !self.modal() {
            use crate::accessibility::{Node, Role};
            if let Some(invitation) = &layout.invitation {
                let viewport = crate::column::intersect(Rect { h: invitation.height, ..footer }, shown);
                let scroll = f32::from(view.read(cx).invitation_scroll.offset().y);
                let rect = invitation.connect;
                let bounds = crate::column::intersect(Rect {
                    x: footer.x + rect.x, y: footer.y + scroll + rect.y, ..rect
                }, viewport);
                if bounds.w > 0. && bounds.h > 0. {
                    let node = Node::new(format!("composer:{}:invite:Connect", front.text()), Role::Button, cadrega_i18n::t("shell.composer.zeroConnect"));
                    let view = view.clone();
                    self.accessibility.node(node.frame(bounds).on_press(move |_, _, cx| {
                        view.update(cx, |v, cx| v.invite(cx));
                    }));
                }
            }
            for (control, bounds) in std::iter::once((Control::Field, layout.editor))
                .chain(layout.controls.iter().copied().filter(|(c, _)| *c != Control::Field))
            {
                let r = crate::column::intersect(
                    Rect {
                        x: footer.x + bounds.x,
                        y: footer.y + bounds.y,
                        w: bounds.w,
                        h: bounds.h,
                    },
                    shown,
                );
                if r.w <= 0. || r.h <= 0. {
                    continue;
                }
                // What each control says now (Composer.tsx's labels): the round button's action,
                // the model and the mode in use, the field's text and whether it has the keys.
                let v = view.read(cx);
                let name: String = match control {
                    Control::Field => cadrega_i18n::t("shell.composer.message").into(),
                    Control::Plan | Control::Goal => picker::commands::label(control.mode().unwrap()).into(),
                    Control::Attach => cadrega_i18n::t("shell.composer.addContext").into(),
                    Control::Send => v.round_words(layout.send).0,
                    Control::Model => cadrega_i18n::t("shell.composer.selectModel").into(),
                    Control::Permission => cadrega_i18n::t("shell.composer.permissions").into(),
                    Control::Ring => cadrega_i18n::t("shell.composer.contextTitle").into(),
                    Control::Mic => cadrega_i18n::t("shell.composer.dictate").into(),
                    Control::Capsule => cadrega_i18n::t("shell.composer.dictation").into(),
                    Control::Call => cadrega_i18n::t("shell.composer.voiceChat").into(),
                    Control::Stash => cadrega_i18n::t("shell.composer.notes").into(),
                };
                let mut node = Node::new(
                    format!("composer:{}:{control:?}", front.text()),
                    if control == Control::Field {
                        Role::TextArea
                    } else {
                        Role::Button
                    },
                    name,
                )
                .frame(r);
                let value = match control {
                    // Read only while a reader asks (this block runs only then): the draft is
                    // not copied frame by frame otherwise.
                    Control::Field => Some(v.editor().read(cx).text().to_owned()),
                    Control::Model => Some(layout.tip.clone()),
                    Control::Permission => v.permission_words().map(str::to_owned),
                    Control::Ring => Some(super::context::ContextView::of(v.snapshot().footer.context.as_ref()).label),
                    Control::Stash => Some(v.snapshot().stash.as_ref().map_or(0, |s| s.entries.len()).to_string()),
                    Control::Send if !v.send_enabled(layout.send) => Some(cadrega_i18n::t("shell.composer.unavailable").into()),
                    Control::Mic if !v.dictation_ready() => Some(v.dictation_title()),
                    _ => None,
                };
                if let Some(value) = value {
                    node = node.value(value);
                }
                if control == Control::Field {
                    node = node.selected(v.focus_handle(cx).is_focused(window));
                } else {
                    let open = match control {
                        Control::Model => v.popover() == Some(PopoverKind::Model),
                        Control::Permission => v.popover() == Some(PopoverKind::Permission),
                        Control::Ring => v.popover() == Some(PopoverKind::Context),
                        Control::Stash => v.popover() == Some(PopoverKind::Stash),
                        _ => false,
                    };
                    node = node.selected(open);
                }
                let view = view.clone();
                self.accessibility.node(node.on_press(move |_, window, cx| {
                    if control == Control::Field {
                        window.focus(&view.read(cx).focus_handle(cx));
                    } else {
                        view.update(cx, |v, cx| v.click(control, window, cx));
                    }
                }));
            }
        }
        if interactive && shown.w > 0. && shown.h > 0. {
            self.composer.hits.push((shown, dest.clone()));
        }
        let main = self.main_clip();
        let unclipped = clip.is_none()
            && opacity == 1.
            && height > 0.
            && footer.w > 0.
            && footer.x >= main.x - 0.5
            && footer.x + footer.w <= main.x + main.w + 0.5
            && footer.y >= main.y - 0.5
            && footer.y + footer.h <= main.y + main.h + 0.5
            && footer.x >= -0.5
            && footer.y >= -0.5
            && footer.x + footer.w <= window_size.0 + 0.5
            && footer.y + footer.h <= window_size.1 + 0.5;
        // Draw the editor directly during a drag. A Panoramica capture at an
        // intermediate width would already be stale on the next pointer move.
        let content = if unclipped && !self.resizing_columns() {
            self.live_picture(dest, view, footer, window, cx)
        } else {
            view.into_any_element()
        };
        let element = div()
            .absolute()
            .left(px(shown.x))
            .top(px(shown.y))
            .w(px(shown.w))
            .h(px(shown.h))
            .opacity(opacity)
            .overflow_hidden()
            .child(
                div()
                    .absolute()
                    .left(px(footer.x - shown.x))
                    .top(px(footer.y - shown.y))
                    .child(content),
            );
        (height, element.into_any_element())
    }

    #[cfg(test)]
    pub(crate) fn native_column_footers(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        crate::shell::layers::untagged(self.native_column_footers_by_chat(window, cx))
    }

    /// `native_column_footers`, each composer with the chat it is of (none: the chat a switch waits
    /// for, laid out out of sight): a crossing draws each chat whole (shell/layers.rs).
    pub(crate) fn native_column_footers_by_chat(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Vec<(Option<Front>, AnyElement)> {
        // Settings closed: what it may have changed of the voice is read again (the composers
        // hear nothing of a save made in its page).
        let settings = self.settings.is_some();
        if std::mem::replace(&mut self.composer.settings_open, settings) && !settings {
            self.read_voice_facts(cx);
        }
        self.composer.hits.clear();
        self.composer.captures.clear();
        self.composer.camera_busy = false;
        for slot in self.composer.mounted.values_mut() {
            slot.visible = false;
            slot.pictured = false;
        }
        let mut elements = Vec::new();
        for (index, front, p) in std::mem::take(&mut self.composer.columns) {
            let column = Rect {
                x: p.at.0,
                y: p.at.1,
                w: p.size.0,
                h: p.size.1,
            };
            let placement = if p.card {
                Placement::Floating
            } else if front.paired().is_some() {
                Placement::Paired
            } else {
                Placement::Main
            };
            // Until the full-size card slides out, keep its live footer. The grid picture
            // has a different layout and may still be waiting for its first capture.
            let pictured = p.scale < 0.999 || (self.pano_showing() && !p.card);
            let (height, element) = if pictured {
                self.pictured_footer(&front, placement, p, window, cx)
            } else {
                self.native_footer_element(&front, placement, column, p.within, p.opacity, window, cx)
            };
            if p.card {
                self.floating.foot.insert(format!("chat:{}", front.text()), height);
            }
            let reserve = if p.card || p.floating { Default::default() } else { self.summary_space(&front, column.w, column.h - height) };
            let area = &mut self.column.areas[index];
            area.timeline.h = (column.h - height).max(0.) * p.scale;
            area.home_timeline.h = (area.home_column.h - height).max(0.);
            area.clip = crate::column::intersect(area.clip, area.timeline);
            area.reserve_summary(reserve);
            if area.ground && p.within.is_none() {
                area.footer_under = height * p.scale;
            }
            elements.push((Some(front), element));
        }
        if let Some(pending) = self
            .pending_chat()
            .filter(|front| self.native_footer(front) && self.composer_meant(front))
            && !self.composer.hits.iter().any(|(_, t)| *t == target(&pending))
        {
            let r = self.frame_for(&pending).0.regions().workspace;
            let (_, element) = self.native_footer_element(
                &pending,
                Placement::Main,
                Rect { x: -r.w - 1., ..r },
                None,
                0.,
                window,
                cx,
            );
            elements.push((None, element));
        }
        elements
    }

    pub(crate) fn route_native_navigation(&self, front: Option<&Front>, cx: &mut Context<Self>) {
        for (t, slot) in &self.composer.mounted {
            let navigation = front.filter(|f| target(f) != *t).cloned();
            let editor = slot.view.read(cx).editor().clone();
            editor.update(cx, |e, _| e.navigation = navigation);
        }
    }

    pub(crate) fn end_composer_frame(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        // A composer out of sight this frame (another chat in front, Panoramica, the chat closed):
        // what was typed in it is written now, not at the end of its pause.
        if !self.composer.deferred.is_empty() {
            for (t, slot) in &self.composer.mounted {
                if !slot.visible {
                    self.flush_deferred(t);
                }
            }
            self.composer.deferred.retain(|_, w| w.waiting());
        }
        let mut hidden: Vec<_> = self.composer.mounted.iter().filter(|(_, s)| !s.visible && !s.pictured)
            .map(|(t, s)| (s.last_used, t.clone())).collect();
        // Swiping or switching to another chat keeps an active dictation alive (mirroring
        // ComposerPool.pin on the Web); only a closed chat finishes its recording here.
        for (_, target) in &hidden {
            if self.composer.mounted[target].closed
                && let Some(take) = self.composer.takes.get(target)
                && take.phase() == dictation::Phase::Recording
            {
                take.finish(dictation::Intent::Insert);
            }
        }
        hidden.sort_by_key(|(used, _)| std::cmp::Reverse(*used));
        for (index, (_, t)) in hidden.into_iter().enumerate() {
            let slot = &self.composer.mounted[&t];
            let dictating = self.composer.takes.get(&t).is_some_and(|take| take.busy());
            if (slot.closed || (index >= crate::residency::KEPT && !dictating))
                && !slot.view.read(cx).has_buffered_input(cx) && self.composer.store.evict(&t) {
                self.composer.draft_order.forget(&t);
                if let Some(mut slot) = self.composer.mounted.remove(&t) {
                    slot.picture.clear(window);
                    // Its strip's pictures leave the GPU with it.
                    slot.view.update(cx, |v, cx| v.release_previews(window, cx));
                }
                self.composer.floating_layout.remove(&t);
                self.composer.float_gap.remove(&t);
            }
        }
        // The Notes' thumbnails wanted since the last frame (the list opened or scrolled, the
        // pointer came onto a row): no snapshot of the store says it, so they are asked here,
        // each composer's through its own connection.
        let wanting: Vec<ComposerTarget> = self.composer.mounted.iter().filter(|(_, s)| s.visible && s.view.read(cx).thumbs_pending()).map(|(t, _)| t.clone()).collect();
        for target in wanting {
            self.read_wanted_previews(&target, cx);
        }
        for slot in self.composer.mounted.values_mut().filter(|s| !s.visible) {
            slot.stream.take();
            slot.feed.take();
            slot.arbiter.take();
            if slot.view.read(cx).popover().is_some() {
                slot.view.update(cx, |v, cx| v.close_popover(cx));
            }
        }
        // Release passive side composer textures that are closed, shadowed by a mounted slot,
        // or past the LRU cap.
        let mut excess: Vec<_> = self
            .composer
            .side_pictures
            .iter()
            .filter(|(t, p)| !p.closed && !self.composer.mounted.contains_key(*t))
            .map(|(t, p)| (p.used, t.clone()))
            .collect();
        let mut drop_targets: Vec<ComposerTarget> = self
            .composer
            .side_pictures
            .iter()
            .filter(|(t, p)| p.closed || self.composer.mounted.contains_key(*t))
            .map(|(t, _)| t.clone())
            .collect();
        if excess.len() > pictures::SIDE_PICTURES_KEPT {
            excess.sort_by_key(|(used, _)| std::cmp::Reverse(*used));
            drop_targets.extend(excess.into_iter().skip(pictures::SIDE_PICTURES_KEPT).map(|(_, t)| t));
        }
        for t in drop_targets {
            if let Some(mut entry) = self.composer.side_pictures.remove(&t) {
                entry.clear(window);
            }
        }
        if !self.pano_showing() && !self.composer.camera_busy {
            self.composer.camera = None;
        }
    }

    pub(crate) fn native_target_at(&self, (x, y): (f32, f32)) -> Option<ComposerTarget> {
        if self.modal() || self.pano_showing() || self.pending_chat().is_some() || self.switch.is_some() {
            return None;
        }
        self.visible_composer_at(x, y)
    }

    fn visible_composer_at(&self, x: f32, y: f32) -> Option<ComposerTarget> {
        self.composer
            .hits
            .iter()
            .rev()
            .find(|(r, _)| x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h)
            .map(|(_, t)| t.clone())
    }
    pub(crate) fn native_picker_key(
        &mut self,
        key: &gpui::Keystroke,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        if self.modal() || self.edit_island.is_some() {
            return false;
        }
        let Some(slot) = self
            .keyboard_follow
            .composer
            .as_ref()
            .and_then(|t| self.composer.mounted.get(t))
        else {
            return false;
        };
        slot.view.read(cx).popover().is_some()
            && slot.view.update(cx, |v, cx| v.capture_picker_key(key, window, cx))
    }
    pub(crate) fn composer_press_target(&self, x: f32, y: f32, cx: &Context<Self>) -> Option<ComposerTarget> {
        if self.modal() || self.pano_showing() || self.surfaces.takes(crate::notch::NOTCH, x, y) { return None; }
        self.composer.mounted.iter().filter(|(_, s)| s.visible).find_map(|(target, slot)| {
            slot.view.read(cx).popover_holds(x, y).then(|| target.clone())
        }).or_else(|| self.visible_composer_at(x, y))
    }

    pub(crate) fn native_input_editor(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Option<Entity<ComposerEditor>> {
        let target = self.follow_native_composer(window, cx)?;
        self.focus_editor(&target, window, cx);
        Some(self.composer.mounted.get(&target)?.view.read(cx).editor().clone())
    }

    pub(crate) fn composer_outside_press(&mut self, x: f32, y: f32, window: &mut Window, cx: &mut Context<Self>) {
        let target = self.composer_press_target(x, y, cx);
        for (t, s) in &self.composer.mounted {
            if Some(t) != target.as_ref() && s.view.read(cx).popover().is_some() {
                s.view.update(cx, |v, cx| v.close_popover(cx));
            }
        }
        if let Some(target) = target {
            self.pointer_surface = None;
            if self.edit_island.is_some() { self.native_edit_closed(false, cx); }
            self.keyboard.composer_pressed(self.keyboard_names.press_scope());
            self.settle_keyboard();
            self.focus_editor(&target, window, cx);
            self.keyboard_follow.again();
        }
    }

    pub(crate) fn follow_native_composer(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<ComposerTarget> {
        if !enabled() {
            return None;
        }
        let front = self.typing_front();
        let side = match self.panel_of(&front).place_for(&front) {
            crate::model::ChatPlace::Side { conversation, .. } => Front::here(conversation),
            _ => None,
        };
        let dest = target(side.as_ref().unwrap_or(&front));
        let changed = self.composer.typing.as_ref() != Some(&front);
        self.composer.typing = Some(front.clone());
        let allowed =
            !self.modal() && !self.pano_showing() && self.edit_island.is_none() && self.surfaces.focused.is_none();
        // A field of the shell's own with the keys (the search's: find.rs) keeps them, as a
        // press on what the shell draws does.
        let pressed = self.keyboard.native_pressed(self.keyboard_names.press_scope())
            || self.keyboard.at_root(self.keyboard_names.press_scope())
            || self.keyboard.at_field(self.keyboard_names.press_scope());
        let next = allowed
            .then(|| {
                let visible = |t: &ComposerTarget| self.composer.hits.iter().any(|(_, v)| v == t);
                let focused = self
                    .composer
                    .mounted
                    .iter()
                    .find(|(t, s)| visible(t) && s.view.read(cx).focus_handle(cx).is_focused(window))
                    .map(|(t, _)| t.clone());
                if self.pending_chat().as_ref() == Some(&front)
                    && self.composer.mounted.get(&dest).is_some_and(|s| s.visible)
                {
                    return Some(dest);
                }
                if changed {
                    return visible(&dest).then_some(dest);
                }
                if pressed { return None; }
                focused
                    .filter(|t| t != &dest || side.is_some() || self.composer_meant(&front))
                    .or_else(|| {
                        (visible(&dest) && (side.is_some() || self.composer_meant(&front))).then_some(dest)
                    })
            })
            .flatten();
        if self.keyboard_follow.composer != next {
            if let Some(old) = self
                .keyboard_follow
                .composer
                .take()
                .and_then(|t| self.composer.mounted.get(&t))
            {
                old.view.update(cx, |v, cx| v.close_popover(cx));
                if next.is_none() && old.view.read(cx).focus_handle(cx).is_focused(window) {
                    window.focus(&self.focus);
                }
            }
            self.keyboard_follow.again();
            self.keyboard_follow.composer = next;
        }
        self.route_native_navigation(None, cx);
        self.keyboard_follow.composer.clone()
    }

    /// The model a chat's composer shows (its draft's), for a message sent from elsewhere in the
    /// window: one edited in place and queued while the chat works (shell/native_islands.rs).
    pub(crate) fn composer_selection(&self, front: &Front) -> Option<Value> {
        let target = target(front);
        let snapshot = self.composer.store.snapshot_seeded(&target, self.conversation_for_target(&target), false);
        snapshot.draft.selection.and_then(|s| serde_json::to_value(s).ok())
    }

    pub(crate) fn focus_editor(&self, target: &ComposerTarget, window: &mut Window, cx: &Context<Self>) {
        if let Some(slot) = self.composer.mounted.get(target) {
            window.focus(&slot.view.read(cx).focus_handle(cx));
        }
    }
}

/// The writes one composer makes to its drafts store (a save of its text, the send that takes it,
/// a stash restore, an attempt forgotten) reach the store one after the other, in the order the
/// composer emitted them. Their workers run on the background executor, which starts them in any
/// order: a keystroke's save could otherwise land after the send emitted right after it, find the
/// clear number the send raised, and be refused as `stale`; or a save land after a newer one and
/// be `superseded`. Reads and the steps that only follow a grant (claim, the held send) are not
/// ordered: they neither write the text nor move its clear number.
#[derive(Default)]
pub(crate) struct DraftOrder {
    /// The last ordered write of each composer, per connection generation: done when it is.
    last: HashMap<(ComposerTarget, u64), futures::channel::oneshot::Receiver<()>>,
}

/// One ordered write's place: it waits for the write before it, and lets the next one go when
/// it is dropped (done, failed, or its task cancelled).
pub(crate) struct DraftTurn {
    after: Option<futures::channel::oneshot::Receiver<()>>,
    done: futures::channel::oneshot::Sender<()>,
}

impl DraftTurn {
    /// Waits for the write before this one (or for its task to be gone), and holds this place.
    pub async fn wait(mut self) -> DraftTurn {
        if let Some(after) = self.after.take() {
            let _ = after.await;
        }
        self
    }
}

impl DraftOrder {
    pub fn ordered(action: &Effect) -> bool {
        matches!(action, Effect::Persist { .. } | Effect::TakeStash { .. } | Effect::Begin { .. } | Effect::Forget { .. })
    }

    /// The place of `effect` among its composer's writes, on the UI thread at emission: none for
    /// what needs no order.
    pub fn turn(&mut self, effect: &ComposerEffect) -> Option<DraftTurn> {
        if !Self::ordered(&effect.action) {
            return None;
        }
        let op = &effect.operation;
        // A composer's writes on an older connection end on their own ("Connessione cambiata"):
        // none of its new writes waits for them.
        self.last.retain(|(target, generation), _| target != &op.target || *generation == op.generation);
        let (done, next) = futures::channel::oneshot::channel();
        let after = self.last.insert((op.target.clone(), op.generation), next);
        Some(DraftTurn { after, done })
    }

    /// A composer gone from the window (its store state evicted, nothing pending) keeps no place.
    pub fn forget(&mut self, target: &ComposerTarget) {
        self.last.retain(|(t, _), _| t != target);
    }
}

/// Convert the tray and bands drawn above a floating native composer's ground into exact window
/// cutout shapes, leaving web tabs transparent beside the inset context tray and the centred
/// live-diff pill.
pub(crate) fn layout_above_holes(
    layout: &ComposerLayout,
    tray_radius: f32,
    band_radius: f32,
    chip_radius: f32,
    footer_x: f32,
    footer_y: f32,
    card_top: f32,
) -> Vec<crate::surfaces::ExtraHole> {
    const RING: f32 = 2.;
    let ground = layout.ground_top();
    let mut holes = Vec::new();
    if let Some((r, _)) = layout.tray.as_ref() {
        let y = footer_y + r.y;
        if y < card_top {
            // Match the tray's exact 1 px outer ring (`--s-frame-ringed`) so the cutout shows
            // the full rounded top border without carving an extra dark moat above it.
            const TRAY_RING: f32 = 1.;
            let bottom = footer_y + r.y + r.h;
            let h = (bottom - (y - TRAY_RING)).max(0.);
            let w = r.w + 2. * TRAY_RING;
            let top_r = (tray_radius.max(0.) + TRAY_RING).min(w / 2.).min(h);
            holes.push(crate::surfaces::ExtraHole {
                rect: [footer_x + r.x - TRAY_RING, y - TRAY_RING, w, h],
                top_r,
                bottom_r: 0.,
            });
        }
    }
    let ask_radius = if band_radius == 16. { 14. } else { band_radius };
    for (band, r) in &layout.bands {
        if r.y >= ground {
            continue;
        }
        let y = footer_y + r.y;
        if y >= card_top {
            continue;
        }
        use super::layout::Band;
        let (pad, radius) = match band {
            Band::LiveDiff => (RING, chip_radius.max(0.).min(r.h / 2.) + RING),
            Band::Asks | Band::OrchestraBanner | Band::Goal => (RING, ask_radius.max(0.) + RING),
            Band::Approval(_) => (RING, 12. + RING),
            Band::Working => (4., 12.),
            Band::Queue | Band::Attempt | Band::Notice => (RING, band_radius.max(0.) + RING),
        };
        holes.push(crate::surfaces::ExtraHole {
            rect: [footer_x + r.x - pad, y - pad, r.w + 2. * pad, r.h + 2. * pad],
            top_r: radius,
            bottom_r: radius,
        });
    }
    holes
}

#[cfg(test)]
mod tests;
