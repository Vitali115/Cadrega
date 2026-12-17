//! The composer drawn natively: `ComposerView` is driven by the store's `ComposerSnapshot`
//! and by its `ComposerEditor`, lays itself out with `layout::measure` and draws every part at
//! the place the layout gave it, in the theme's composer ink (kit/composer_ink.rs). What the
//! person does comes out as `ComposerViewEvent`s: most are the store's intents as they are; the
//! rest need what only the window knows (the Computer's name, a file dialog, Settings).
//!
//! Keyboard: while a popover is open the view takes the keys it wants before the editor
//! (`capture_key_down`), and `handle_key` does the same for a window that routes keys itself.
//! An approval's card that appeared over an empty field holds the keyboard as the web card
//! takes the focus (1/2/3/Esc, ⌘↵, the questions' letters) until a press in the field or a key
//! that is none of its own gives it back; on another Computer's page the keyboard never decides.
use super::above::{self, ChatFacts};
use super::cards::{self, Advance, PermissionAction, PermissionLook, QuestionCard};
use super::dictation::{DictationWatch, Phase};
use super::dictation_ui::{self, Bars, Capsule, CapsuleAction, CapsuleDraw};
use super::voice::VoiceFacts;
use super::context::ContextView;
use super::editor::{ComposerEditor, EditorConstraints, EditorEvent, EditorPaste, EditorStyle};
use super::fit::ModelFit;
use super::labels;
use super::layout::{Above, Band, Chip, ComposerLayout, Control, FrameMode, Frozen, LayoutConstraints, Placement, PopoverKind, SendAction, TrayItem, TraySpec, measure};
use super::models::PermissionMode;
use super::picker::commands::{self, Commands, Choice};
use cadrega_core_client::composer::{SlashCommand, TurnMode};
use super::picker::mention::{MentionCandidate, MentionState};
use super::picker::model::{CatalogPage, CliVersionHint, ModelCommit, ModelPickerState, PickerContext};
use super::picker::permission::{PermissionCommit, PermissionPickerState};
use super::picker::stash::{self, StashCommit, StashPanelState};
use super::picker::tray::{self, BranchMenuState, GitFacts, TrayCommit};
use super::picker::{CardEvent, CardStamp, ComposerPopovers, KeyRoute, OpenCard, OpenPicker, PickerCommit, PickerEvent, PickerState, PickerView, StashPreviewView, permission_glyph, ring_colour};
use super::previews::{Preview, PreviewKey, PreviewSource, Previews, Read, SharedThumbs};
use super::state::{ComposerIntent, ComposerSnapshot, ComposerTarget};
use super::text::TextMetrics;
use crate::kit::Theme;
use crate::kit::assets::icon;
use crate::kit::css::Paint;
use crate::kit::elements::{paint_surface, surface, tip};
use crate::kit::fonts::Tracking;
use crate::kit::text::{Type, Typeset};
use crate::kit::theme::Surface;
use crate::motion::Rect;
use cadrega_core_client::Approval;
use cadrega_core_client::composer::{ApprovalResolution, ChatReference, SendMode};
use gpui::{
    AnyElement, AnyView, App, AppContext as _, Bounds, Context, CursorStyle, Div, Entity, EventEmitter, FocusHandle, Focusable, FontWeight, Hsla, InteractiveElement, IntoElement, KeyDownEvent,
    Keystroke, MouseButton, MouseDownEvent, ParentElement, PathBuilder, Pixels, Render, SharedString, Stateful, StatefulInteractiveElement, Styled, StyledImage as _, Subscription,
    Window, canvas, div, font, point, prelude::FluentBuilder, px,
};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;
use std::time::Instant;

/// What the composer asks of the window it is in.
#[derive(Clone, Debug)]
pub enum ComposerViewEvent {
    NavigateInput(crate::front::Front, super::editor::NavigationInput),
    /// For the store, as it is (`ComposerStore::dispatch`).
    Intent(ComposerIntent),
    /// Send: the store's `Submit` needs the mode and the Computer's name, the window's.
    Submit { from_keyboard: bool },
    /// The «+»: a file dialog.
    Attach,
    /// The microphone: a dictation starts, or the one recording ends into the text.
    Dictate,
    /// A press in the dictation capsule (dictation_ui.rs).
    Dictation(CapsuleAction),
    /// The round button while a dictation is under way: it ends, and its text is sent.
    DictationSend,
    /// «Avvia chat vocale»: a realtime voice on this chat.
    Voice,
    /// «Interrompi chat vocale».
    VoiceEnd,
    /// «Apri» on a chat that asks the person something: beside its starter.
    OpenAsk { chat: String, title: String },
    /// The live diff pill: Revisione on the running turn.
    OpenReview { run: String },
    /// A paste the field did not take as text (a long text, images, files).
    Paste(EditorPaste),
    /// «@»: the «@query» already out of the field (an edit of its own); attach `reference`.
    Mention { reference: ChatReference },
    /// A note put away.
    ArchiveStash(String),
    /// Settings, in place of the model picker.
    OpenSettings(CatalogPage),
    OpenOnboarding { provider: Option<String> },
    CliUpdate { provider: String },
    CliUseBinary { provider: String, path: String },
    /// A chip of the new chat's tray pressed: the window gathers what its popover lists (the
    /// Computers, the projects, the project's branches) and opens it (`open_tray`).
    Tray(TrayItem),
    /// A choice made on the tray or in one of its popovers: where the chat runs, its project,
    /// the worktree armed for it, a branch switched to. The window applies it.
    TrayChoice(TrayCommit),
    /// Dragging the tray ear of a floating new chat moves the floating card.
    FloatingDrag { x: f32, y: f32 },
    /// An approval answered from its card: a permission with the option chosen, or a
    /// questionnaire with its answers and the questions skipped, its ids those it was shown with.
    Resolve(ApprovalResolution),
    /// The notice's ×.
    DismissNotice,
    /// A picture of the strip pressed: the image viewer on the draft's pictures, at this one
    /// (Attachments.tsx `openImage`), each as the viewer reads an attachment.
    OpenImages { images: Vec<serde_json::Value>, index: usize },
    /// The footer's height changed: the column places the timeline over it.
    Height(f32),
}

/// Where the composer stands, from the column that holds it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FooterFrame {
    pub width: f32,
    pub container_width: f32,
    pub column_height: f32,
}

/// What the person did on one approval's card that the store does not keep.
#[derive(Clone, Debug, Default)]
struct CardUi {
    look: PermissionLook,
    question: Option<QuestionCard>,
}

/// The Notes' hover card (StashPanel.tsx's timers): where the pointer is, and the wait under
/// way. The card is due 380 ms after the pointer came onto a row, changes at once while it is
/// open, and goes 120 ms after the pointer left the rows and the card.
#[derive(Default)]
struct CardWatch {
    /// The note whose row the pointer is on.
    row: Option<String>,
    /// The pointer is on the card: it stays, to be read and scrolled.
    on_card: bool,
    /// The open or the close waited for: dropped, it is called off.
    timer: Option<gpui::Task<()>>,
    /// The list's first row in sight, for the thumbnails.
    sight: usize,
}

/// The native composer of one target.
pub struct ComposerView {
    pub target: ComposerTarget,
    pub placement: Placement,
    snapshot: ComposerSnapshot,
    editor: Entity<ComposerEditor>,
    theme: Theme,
    frame: FooterFrame,
    /// What the place says beyond the snapshot.
    pub started: bool,
    pub bot: Option<String>,
    /// This page has the microphone (this Mac's; another Computer's page never has it).
    pub voice: bool,
    /// A page of this window can hold a realtime call (the island's): «Avvia chat vocale» shows.
    pub voice_host: bool,
    /// The chat as its row says it (above.rs): a Bot, a call, the chats that ask.
    pub(super) chat: ChatFacts,
    /// What this Mac's voice can do, as the core last said (voice.rs).
    voice_facts: Rc<VoiceFacts>,
    /// This composer's dictation, as its capsule reads it, and the capsule's bars.
    dictation: Option<DictationWatch>,
    bars: Rc<RefCell<Bars>>,
    /// A dictation's text just went in: when, and its seconds (the capsule closes on the total).
    closing: Option<(Instant, f32)>,
    /// The run whose Stop was asked here and has no answer yet (Composer.tsx `stopAsked`).
    stop_asked: Option<String>,
    /// A slow redraw is out (a Bot's line, a file uploading: their pass of light), one at a time.
    working_tick: bool,
    pub gone: bool,
    pub tray: Option<TraySpec>,
    /// On the floating card, the room its title row takes under what floats above it
    /// (`LayoutConstraints::float_gap`).
    float_gap: f32,
    pub picker_context: PickerContext,
    cli_hints: Rc<Vec<CliVersionHint>>,
    pub(super) invitation_scroll: gpui::ScrollHandle,
    /// Settings › Provider: the accounts' order, colours and those hidden (this Mac's).
    provider_prefs: cadrega_core_client::ProviderOrder,
    command_key: Option<(super::models::ModelSelection, String, u64)>,
    pub(super) command_rows: Rc<Vec<SlashCommand>>,
    command_load: Option<gpui::Task<()>>,
    pub mentions: Rc<Vec<MentionCandidate>>,
    queue_folded: bool,
    frozen: Option<Frozen>,
    layout: Option<ComposerLayout>,
    hover: Option<Control>,
    /// The pointer is on the tray's project chip: its «×» shows.
    project_hover: bool,
    popovers: ComposerPopovers,
    /// Where the footer was painted in its window, for the popovers.
    origin: Rc<Cell<(f32, f32)>>,
    #[cfg(test)]
    pub(crate) painted_bounds: Rc<Cell<(Bounds<Pixels>, Bounds<Pixels>)>>,
    last_height: f32,
    prepared: Option<ComposerLayout>,
    locale_gen: u64,
    cached_measurement: Option<(LayoutConstraints, ComposerLayout)>,
    buffering: bool,
    confirm_restore: Option<String>,
    /// Each approval's card, by its id.
    cards: HashMap<String, CardUi>,
    /// The card that holds the keyboard, and the first approval seen (a new one may take it).
    card_keys: Option<String>,
    first_approval: Option<String>,
    /// «Other…» of a questionnaire: its own field, and the card it serves.
    goal_editor: Option<(Entity<ComposerEditor>, Subscription)>,
    other: Option<Entity<ComposerEditor>>,
    other_for: Option<String>,
    other_revision: u64,
    /// The strip's pictures (previews.rs), and whether the draft may want one read.
    previews: Previews,
    previews_dirty: bool,
    /// The Notes' thumbnails (previews.rs `Thumbs`), shared with their list and its hover card;
    /// whether some may want reading; and the card's watch.
    thumbs: SharedThumbs,
    thumbs_dirty: bool,
    card_watch: CardWatch,
    /// Passive off-screen capture camera (Panoramica side miniatures): emits nothing and spawns
    /// no animation frames or timers.
    passive: bool,
    _subscriptions: Vec<Subscription>,
}

impl EventEmitter<ComposerViewEvent> for ComposerView {}

impl Focusable for ComposerView {
    fn focus_handle(&self, cx: &App) -> FocusHandle {
        self.editor.read(cx).focus_handle(cx)
    }
}

/// The editor's style in this theme at this field size: no padding of its own (the layout's
/// field box carries the textarea's), its rows unbounded (the layout bounds the field and the
/// editor's constraints the box it shows, taller text scrolling inside it).
pub fn editor_style(theme: &Theme, field: f32, line: f32) -> EditorStyle {
    let ink = &theme.composer;
    let mut f = font(theme.font.family(Tracking::Body));
    f.fallbacks = theme.font.fallbacks();
    EditorStyle {
        font: f,
        font_size: px(field),
        line_height: px(line),
        max_lines: 256,
        max_height: px(100_000.),
        padding: px(0.),
        text: ink.text,
        placeholder: ink.placeholder,
        caret: ink.caret,
        selection: ink.selection,
        marked_underline: ink.text,
    }
}

/// «Other…»'s field: 16 px on 23.2 (questions.css), four rows at most.
fn other_style(theme: &Theme) -> EditorStyle {
    let mut s = editor_style(theme, 16., cards::question_css::OPTION_LINE);
    s.max_lines = 4;
    s.max_height = px(4. * cards::question_css::OPTION_LINE);
    s.placeholder = theme.muted;
    s
}

/// The round button's words, as its tooltip and VoiceOver say them (Composer.tsx `round`).
pub fn send_words(action: SendAction, editing: bool, sending: bool) -> (&'static str, &'static str) {
    if sending && matches!(action, SendAction::Send) {
        return (cadrega_i18n::t("shell.composer.sending"), cadrega_i18n::t("shell.composer.sending"));
    }
    match action {
        SendAction::Send if editing => (cadrega_i18n::t("shell.composer.updateQueuedMessage"), cadrega_i18n::t("shell.composer.updateTheQueuedMessageIn")),
        SendAction::Send => (cadrega_i18n::t("shell.composer.sendMessage"), cadrega_i18n::t("shell.composer.sendWithReturn")),
        SendAction::Delete => (cadrega_i18n::t("shell.composer.deleteQueuedMessage"), cadrega_i18n::t("shell.composer.deleteTheQueuedMessageEsc")),
        SendAction::Stop => (cadrega_i18n::t("shell.composer.stopResponse"), cadrega_i18n::t("shell.composer.stopResponse")),
        SendAction::Resume => (cadrega_i18n::t("shell.composer.resumeRun"), cadrega_i18n::t("shell.composer.resumeInThePreviousProvider")),
        SendAction::Dictate => (cadrega_i18n::t("shell.composer.startDictation"), cadrega_i18n::t("shell.composer.dictate")),
        SendAction::Dictating => (cadrega_i18n::t("shell.composer.stopAndSend"), cadrega_i18n::t("shell.composer.stopDictationAndSendAs")),
        SendAction::Voice => (cadrega_i18n::t("shell.composer.startVoiceChat"), cadrega_i18n::t("shell.composer.startVoiceChat")),
        SendAction::VoiceEnd => (cadrega_i18n::t("shell.composer.endVoiceChat"), cadrega_i18n::t("shell.composer.endVoiceChat")),
    }
}

/// Said beside a Stop not armed: what it waits for (stopSubject.ts `STOP_WAITS`).
#[cfg(test)]
pub const STOP_WAITS: &str = "Lo stop si arma quando si sa di quale turno è il lavoro ancora in corso.";
pub fn stop_waits() -> &'static str { cadrega_i18n::t("shell.composer.stopBecomesAvailableOnceThe") }

impl ComposerView {
    pub fn new(target: ComposerTarget, placement: Placement, snapshot: ComposerSnapshot, theme: Theme, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let frame = FooterFrame { width: 760., container_width: 848., column_height: 800. };
        let style = editor_style(&theme, 18., 26.);
        let constraints = EditorConstraints { width: px(400.), zoom: 1., max_height: px(26.) };
        let editor = cx.new(|cx| ComposerEditor::new(SharedString::default(), style, constraints, window, cx));
        editor.update(cx, |e, cx| e.sync_external(&snapshot.draft.text, snapshot.revision, !snapshot.store_ready || snapshot.sending, cx));
        let started = matches!(target.place, super::state::ComposerPlace::Chat(_));
        let subscription = cx.subscribe_in(&editor, window, |this, _, event: &EditorEvent, window, cx| this.on_editor(event, window, cx));
        let mut view = ComposerView {
            target,
            placement,
            snapshot: ComposerSnapshot::default(),
            editor,
            theme,
            frame,
            started,
            bot: None,
            voice: true,
            voice_host: false,
            chat: ChatFacts::default(),
            voice_facts: Rc::new(VoiceFacts::default()),
            dictation: None,
            bars: Rc::new(RefCell::new(Bars::default())),
            closing: None,
            stop_asked: None,
            working_tick: false,
            gone: false,
            tray: None,
            float_gap: 0.,
            picker_context: PickerContext::default(),
            cli_hints: Rc::default(),
            invitation_scroll: gpui::ScrollHandle::new(),
            provider_prefs: Default::default(),
            command_key: None, command_rows: Rc::default(), command_load: None,
            mentions: Rc::new(Vec::new()),
            queue_folded: false,
            frozen: None,
            layout: None,
            hover: None,
            project_hover: false,
            popovers: ComposerPopovers::default(),
            origin: Rc::new(Cell::new((0., 0.))),
            #[cfg(test)]
            painted_bounds: Default::default(),
            last_height: 0.,
            prepared: None,
            locale_gen: cadrega_i18n::locale_gen(),
            cached_measurement: None,
            buffering: false,
            confirm_restore: None,
            cards: HashMap::new(),
            card_keys: None,
            first_approval: None,
            goal_editor: None,
            other: None,
            other_for: None,
            other_revision: 0,
            previews: Previews::default(),
            previews_dirty: true,
            thumbs: SharedThumbs::default(),
            thumbs_dirty: false,
            card_watch: CardWatch::default(),
            passive: false,
            _subscriptions: vec![subscription],
        };
        view.snapshot = snapshot;
        view.follow_cards(cx);
        view.refresh_entries(cx);
        view
    }

    pub fn set_passive(&mut self, passive: bool) {
        self.passive = passive;
    }

    pub fn set_target(&mut self, target: ComposerTarget) {
        if self.target != target {
            self.target = target;
            self.started = matches!(self.target.place, super::state::ComposerPlace::Chat(_));
            self.stop_asked = None;
            self.cached_measurement = None;
        }
    }

    pub(crate) fn has_buffered_input(&self, cx: &App) -> bool {
        self.buffering && !self.editor.read(cx).text().is_empty()
    }

    pub(crate) fn take_early_input(&mut self, cx: &App) -> Option<String> {
        if !std::mem::take(&mut self.buffering) { return None; }
        let text = self.editor.read(cx).text();
        (!text.is_empty()).then(|| text.to_owned())
    }

    pub fn begin_loading(&mut self, cx: &mut Context<Self>) {
        if !self.buffering && self.snapshot.revision == 0 && self.snapshot.draft.text.is_empty() {
            self.buffering = true;
            self.editor.update(cx, |e, cx| e.sync_external("", 0, false, cx));
        }
    }

    pub fn editor(&self) -> &Entity<ComposerEditor> {
        &self.editor
    }

    pub fn snapshot(&self) -> &ComposerSnapshot {
        &self.snapshot
    }

    /// The layout last drawn.
    pub fn layout(&self) -> Option<&ComposerLayout> {
        self.layout.as_ref()
    }

    pub fn popover(&self) -> Option<PopoverKind> {
        self.popovers.kind()
    }

    /// Deliver once to this editor. Send is deferred so the editor's draft update arrives first.
    pub fn receive_dictation(&mut self, take: &super::dictation::DictationTake, cx: &mut Context<Self>) -> bool {
        if !self.snapshot.store_ready || self.snapshot.sending {
            return false;
        }
        let delivered = take.receive(|text, intent| {
            let at = self.editor.update(cx, |ed, cx| ed.insert_dictation(text, cx))?;
            if intent == super::dictation::Intent::Send {
                let view = cx.weak_entity();
                cx.defer(move |cx| {
                    let _ = view.update(cx, |_, cx| cx.emit(ComposerViewEvent::Submit { from_keyboard: false }));
                });
                None
            } else {
                Some(at)
            }
        });
        if delivered {
            // With nothing to review the capsule closes on the total for a beat, then folds
            // into the microphone (voiceRecorder.ts `closing`).
            let status = take.status();
            self.closing = (status.phase == Phase::Idle).then(|| (Instant::now(), status.seconds));
            self.cached_measurement = None;
            cx.notify();
        }
        delivered
    }

    /// The chat as its row says it now; the Bot's name is the field's «Scrivi a …».
    pub fn set_chat(&mut self, chat: ChatFacts, cx: &mut Context<Self>) {
        if self.chat != chat {
            self.bot = chat.bot.as_ref().map(|b| b.name.clone());
            if self.chat.goal.as_ref().map(|g| g.created_at) != chat.goal.as_ref().map(|g| g.created_at) {
                self.goal_editor = None;
            }
            self.chat = chat;
            self.cached_measurement = None;
            cx.notify();
        }
    }

    pub fn chat(&self) -> &ChatFacts {
        &self.chat
    }

    /// What this Mac's voice can do (the window read Settings › Voce again).
    pub fn set_voice_facts(&mut self, facts: &Rc<VoiceFacts>, cx: &mut Context<Self>) {
        if !Rc::ptr_eq(&self.voice_facts, facts) {
            let changed = *self.voice_facts != **facts;
            self.voice_facts = facts.clone();
            if changed {
                self.cached_measurement = None;
                cx.notify();
            }
        }
    }

    /// This composer's dictation (the window keeps it: it outlives the view).
    pub fn set_dictation(&mut self, watch: DictationWatch, cx: &mut Context<Self>) {
        if !self.dictation.as_ref().is_some_and(|w| w.same(&watch)) {
            self.dictation = Some(watch);
            self.closing = None;
            self.cached_measurement = None;
            cx.notify();
        }
    }

    /// A dictation can start here now (Composer.tsx `dictation`): never on another Computer's page.
    pub fn dictation_ready(&self) -> bool {
        self.voice && !self.paired() && self.voice_facts.dictation_ready(self.snapshot.selection().as_ref(), self.snapshot.catalog.as_ref())
    }

    /// What the microphone says under the pointer (`dictationTitle`).
    pub fn dictation_title(&self) -> String {
        self.voice_facts.dictation_title(self.snapshot.selection().as_ref(), self.snapshot.catalog.as_ref())
    }

    /// A realtime voice can start on this chat (Composer.tsx `realtime`), a page here to hold it.
    pub fn realtime(&self) -> bool {
        self.voice
            && self.voice_host
            && !self.paired()
            && self.voice_facts.realtime_ready(self.snapshot.selection().as_ref(), self.snapshot.catalog.as_ref(), self.chat.bot.is_some(), self.chat.group)
    }

    /// What the dictation's capsule shows now, if it shows (dictation_ui.rs).
    pub fn capsule(&self) -> Option<Capsule> {
        if !self.voice || self.paired() {
            return None;
        }
        let status = self.dictation.as_ref()?.status();
        let closing = self.closing.and_then(|(at, seconds)| {
            let t = at.elapsed();
            (t < dictation_ui::CLOSING).then(|| (t.as_secs_f32() / dictation_ui::CLOSING.as_secs_f32(), seconds))
        });
        Capsule::of(&status, closing, Some(&self.voice_facts.dictation_engine), self.voice_facts.chatgpt_ready())
    }

    /// The review of a cleaned dictation ends by itself once the person has moved on: its text
    /// sent, rewritten or deleted (voiceRecorder.ts: no timer, it waits for them).
    fn settle_review(&mut self, cx: &mut Context<Self>) {
        let Some(status) = self.dictation.as_ref().map(|w| w.status()).filter(|s| s.phase == Phase::Review) else { return };
        let Some(review) = status.review else { return };
        let intact = self.editor.read(cx).text().get(review.at..review.at.saturating_add(review.len)) == Some(review.text.as_str());
        if !intact {
            cx.emit(ComposerViewEvent::Dictation(CapsuleAction::Keep));
        }
    }

    /// The chats this chat started still work with its own turn over and nothing typed: the
    /// round button stops them (Composer.tsx `stoppingChats`).
    fn stopping_chats(&self) -> bool {
        let d = &self.snapshot.draft;
        let content = !d.text.trim().is_empty() || super::layout::live_files(&self.snapshot) > 0 || !d.chats.is_empty() || !d.artifacts.is_empty();
        !self.snapshot.footer.running && self.chat.chats_at_work && !content && self.snapshot.footer.last_turn.is_some()
    }

    /// A Stop is under way: the turn is being stopped, or this composer asked and has no
    /// answer yet. It says so and sends no second one (Composer.tsx `stopping`).
    pub fn stopping(&self) -> bool {
        let f = &self.snapshot.footer;
        f.running && (f.cancelling || self.chat.cancelling || (self.stop_asked.is_some() && self.stop_asked == f.run))
    }

    /// The running turn's changes, where their pill shows: this Mac's chat, no Bot's.
    fn live_diff(&self) -> Option<&super::state::LiveDiff> {
        self.snapshot.footer.diff.as_ref().filter(|d| !self.paired() && self.chat.bot.is_none() && self.snapshot.footer.running && self.snapshot.footer.run.as_deref() == Some(d.run.as_str()))
    }

    /// The round button's words now, as its tooltip and VoiceOver say them (Composer.tsx `round`).
    pub fn round_words(&self, action: SendAction) -> (String, String) {
        let own = |(a, b): (&str, &str)| (a.to_string(), b.to_string());
        match action {
            SendAction::Stop if self.stopping() => own((cadrega_i18n::t("shell.composer.stoppingTurn"), cadrega_i18n::t("shell.composer.stoppingTurn"))),
            SendAction::Stop => {
                let chats = self.stopping_chats();
                let armed = self.snapshot.footer.stop.is_some() || chats;
                match (chats, armed) {
                    (true, _) => own((cadrega_i18n::t("shell.composer.stopStartedChats"), cadrega_i18n::t("shell.composer.stopChatsStartedByThe"))),
                    (false, false) => own((cadrega_i18n::t("shell.composer.stopResponse"), stop_waits())),
                    (false, true) => own((cadrega_i18n::t("shell.composer.stopResponse"), cadrega_i18n::t("shell.composer.stopResponse"))),
                }
            }
            SendAction::Dictate => (cadrega_i18n::t("shell.composer.startDictation").into(), self.dictation_title()),
            SendAction::VoiceEnd if self.chat.voice.as_deref() == Some("starting") => own((cadrega_i18n::t("shell.composer.cancelVoiceChat"), cadrega_i18n::t("shell.composer.cancelVoiceChat"))),
            _ => own(send_words(action, self.snapshot.editing.is_some(), self.snapshot.sending)),
        }
    }

    pub fn restore_original(&mut self, take: &super::dictation::DictationTake, cx: &mut Context<Self>) -> bool {
        let Some(review) = take.dismiss_review() else { return false };
        self.editor.update(cx, |ed, cx| ed.restore_dictation(&review, cx))
    }

    /// The stored pictures the strip still wants read, each marked as being read: the window
    /// reads them off the frame from this composer's own Computer and answers `finish_preview`.
    /// Nothing while the draft has not changed since last asked.
    ///
    /// With them, while the Notes are open, their thumbnails (`PreviewKey::Thumb`): a few at a
    /// time, the note under the pointer first, then the rows in sight, then the first notes.
    pub fn take_wanted_previews(&mut self) -> Vec<(PreviewKey, PreviewSource)> {
        let mut wanted = if std::mem::take(&mut self.previews_dirty) { self.previews.wanted(&self.snapshot.draft.files) } else { Vec::new() };
        if std::mem::take(&mut self.thumbs_dirty)
            && self.notes_open()
            && let Some(notes) = &self.snapshot.stash
        {
            let shown = self.popovers.card.as_ref().map(|c| c.id.as_str()).or(self.card_watch.row.as_deref());
            // What still waits its turn is asked as each read ends (`finish_preview`).
            let (thumbs, _) = self.thumbs.borrow_mut().wanted(stash::thumbs_wanted(&notes.entries, shown, self.card_watch.sight));
            wanted.extend(thumbs);
        }
        wanted
    }

    /// Whether a picture may still want reading (the window has no connection to ask yet).
    pub fn previews_pending(&self) -> bool {
        self.previews_dirty || self.thumbs_dirty
    }

    /// Whether the Notes' thumbnails may want reading: the list opened or scrolled, the pointer
    /// came onto a row. The window asks at its next frame (no snapshot of the store says it).
    pub fn thumbs_pending(&self) -> bool {
        self.thumbs_dirty
    }

    /// The Notes are open on this Mac's notes (another Computer's chat lists none).
    fn notes_open(&self) -> bool {
        self.popovers.is_open(PopoverKind::Stash) && !self.paired()
    }

    /// The Notes' list and its card drawn again: a thumbnail came, or went.
    fn redraw_notes(&self, cx: &mut Context<Self>) {
        if let Some(open) = self.popovers.open.as_ref().filter(|o| o.kind == PopoverKind::Stash) {
            open.view.update(cx, |_, cx| cx.notify());
        }
        if let Some(card) = &self.popovers.card {
            card.view.update(cx, |_, cx| cx.notify());
        }
    }

    /// The file chosen is being read for its tile, its upload under way beside it. A note's
    /// thumbnail was marked as it was asked for.
    pub fn begin_preview(&mut self, key: PreviewKey) {
        if !matches!(key, PreviewKey::Thumb(_)) {
            self.previews.begin(key);
        }
    }

    /// A picture read (or not): its tile shows it from the next frame.
    pub fn finish_preview(&mut self, key: PreviewKey, read: Read, cx: &mut Context<Self>) {
        if let PreviewKey::Thumb(id) = &key {
            if self.thumbs.borrow_mut().finish(id, read) {
                self.redraw_notes(cx);
            }
            // The next of those that waited their turn.
            self.thumbs_dirty = self.notes_open();
            cx.notify();
            return;
        }
        if self.previews.finish(key, read) {
            // A file here that could not be opened leaves its stored attachment to be asked.
            self.previews_dirty = true;
            cx.notify();
        }
    }

    /// What a file's tile shows now (None: not asked for yet).
    pub fn preview(&self, token: u64) -> Option<&Preview> {
        self.snapshot.draft.files.iter().find(|f| f.token == token).and_then(|f| self.previews.state(f))
    }

    /// How many pictures the strip keeps, and how many it let go and has not freed yet.
    #[cfg(test)]
    pub(crate) fn previews_kept(&mut self) -> (usize, usize) {
        let dropped = self.previews.take_dropped();
        let n = dropped.len();
        self.previews.give_back(dropped);
        (self.previews.len(), n)
    }

    /// How many thumbnails the Notes keep, and how many they let go and have not freed yet.
    #[cfg(test)]
    pub(crate) fn thumbs_kept(&mut self) -> (usize, usize) {
        let mut thumbs = self.thumbs.borrow_mut();
        let dropped = thumbs.take_dropped();
        let n = dropped.len();
        thumbs.give_back(dropped);
        (thumbs.len(), n)
    }

    /// The composer leaves its window: its pictures' textures go with it.
    pub fn release_previews(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.previews.clear();
        self.thumbs.borrow_mut().clear();
        self.free_pictures(window, cx);
    }

    /// What the strip and the Notes let go, freed in this window and in every other (GPUI
    /// keeps a picture's texture until told).
    fn free_pictures(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let dropped: Vec<_> = self.previews.take_dropped().into_iter().chain(self.thumbs.borrow_mut().take_dropped()).collect();
        for image in dropped {
            cx.drop_image(image, Some(&mut *window));
        }
    }

    /// The image viewer on the draft's pictures at the one pressed. Not for another Computer's
    /// chat: the viewer reads this Mac's attachments (as that chat's timeline opens none).
    fn open_image(&mut self, token: u64, cx: &mut Context<Self>) {
        if self.paired() {
            return;
        }
        let viewable: Vec<_> = self.snapshot.draft.files.iter().filter_map(|f| f.viewable().map(|a| (f.token, a))).collect();
        let Some(index) = viewable.iter().position(|(t, _)| *t == token) else { return };
        let images = viewable.iter().map(|(_, a)| serde_json::json!(a)).collect();
        cx.emit(ComposerViewEvent::OpenImages { images, index });
    }

    /// The popover open now, in window coordinates.
    pub fn popover_rect(&self) -> Option<Rect> {
        self.popovers.open.as_ref().map(|o| o.rect)
    }

    /// The list open beside the popover (the project's branches), in window coordinates.
    pub fn side_rect(&self) -> Option<Rect> {
        self.popovers.side.as_ref().map(|o| o.rect)
    }

    /// Whether a point of the window is on one of this composer's popovers.
    pub fn popover_holds(&self, x: f32, y: f32) -> bool {
        self.popover_rect().into_iter().chain(self.side_rect()).any(|r| x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h)
    }

    pub fn paired(&self) -> bool {
        self.placement == Placement::Paired || self.target.paired()
    }

    /// The card holding the keyboard, if one does.
    pub fn card_keys(&self) -> Option<&str> {
        self.card_keys.as_deref()
    }

    /// «Other…»'s field, once a questionnaire asked for it.
    pub fn other_editor(&self) -> Option<&Entity<ComposerEditor>> {
        self.other.as_ref()
    }

    /// The store's new snapshot: the field follows it (keeping its caret when the text is the
    /// same), and so does the popover in front.
    pub fn set_snapshot(&mut self, snapshot: ComposerSnapshot, cx: &mut Context<Self>) {
        self.cached_measurement = None;
        if self.snapshot.held != snapshot.held || snapshot.sending { self.confirm_restore = None; }
        let catalog_changed = self.snapshot.catalog != snapshot.catalog;
        self.snapshot = snapshot;
        // A file gone from the draft takes its picture with it; one new to it may want one read.
        self.previews.retain(&self.snapshot.draft.files);
        self.previews_dirty = true;
        // A Stop asked is over once its turn is: the next turn's Stop is its own.
        if self.stop_asked.is_some() && self.stop_asked != self.snapshot.footer.run {
            self.stop_asked = None;
        }
        if catalog_changed {
            self.refresh_entries(cx);
        }
        let s = &self.snapshot;
        if !self.buffering {
            self.editor.update(cx, |e, cx| e.sync_external(&s.draft.text, s.revision, !s.store_ready || s.sending, cx));
        }
        self.follow_cards(cx);
        let (snapshot, paired, ctx) = (self.snapshot.clone(), self.paired(), self.picker_context.clone());
        let selection = snapshot.selection();
        let mut stash_emptied = false;
        self.popovers.update(cx, |state| match state {
            PickerState::Model(m) => {
                if let Some(sel) = &selection {
                    m.sync(snapshot.catalog.as_ref(), snapshot.usage.as_ref(), sel, &ctx)
                }
            }
            PickerState::Permission(p) => p.sync(&snapshot),
            PickerState::Stash(st) => {
                let had = st.count();
                st.sync(&snapshot, paired);
                // The last note archived: nothing left to show.
                stash_emptied = had > 0 && st.count() == 0 && st.unavailable.is_none();
            }
            PickerState::Context(v) => *v = ContextView::of(snapshot.footer.context.as_ref()),
            // The tray's follow the window (`open_tray`, `tray_git`), not the draft.
            PickerState::Commands(s) => {
                s.context = ContextView::of(snapshot.footer.context.as_ref());
                s.modes = snapshot.draft.modes.clone();
            }
            PickerState::Mention(_) | PickerState::Machine(_) | PickerState::Project(_) | PickerState::More(_) | PickerState::Branches(_) => {}
        });
        if stash_emptied {
            self.close_popover(cx);
        } else if self.notes_open() {
            // A note gone takes its thumbnails with it; a new one may want its own read. The
            // card follows at the next frame (`follow_card`).
            let kept: std::collections::HashSet<&str> = self.snapshot.stash.iter().flat_map(|s| &s.entries).flat_map(|e| &e.attachments).map(|a| a.id.as_str()).collect();
            self.thumbs.borrow_mut().retain(&kept);
            self.thumbs_dirty = true;
        }
        self.settle_review(cx);
        cx.notify();
    }

    /// The approvals' cards follow the snapshot: a new questionnaire gets its state, a card gone
    /// takes its state away, and a new first card over an empty field takes the keyboard.
    fn follow_cards(&mut self, cx: &mut Context<Self>) {
        let approvals = self.snapshot.footer.approvals.clone();
        let deferred = self.snapshot.footer.deferred_id.as_ref();
        self.cards.retain(|id, _| deferred == Some(id) || approvals.iter().any(|a| &a.id == id));
        for a in &approvals {
            let ui = self.cards.entry(a.id.clone()).or_default();
            if ui.question.is_none() {
                ui.question = QuestionCard::new(a);
            }
        }
        if self.other_for.as_ref().is_some_and(|id| !approvals.iter().any(|a| a.id == *id && a.questions.is_some())) {
            self.other_for = None;
        }
        if self.other_for.is_none() {
            self.other_for = approvals.iter().find(|a| self.cards.get(&a.id).is_some_and(|c| c.question.is_some())).map(|a| a.id.clone());
            self.sync_other(cx);
        }
        let first = approvals.first().filter(|a| a.deferred_count == 0).map(|a| a.id.clone());
        if first != self.first_approval {
            self.first_approval = first.clone();
            let empty = self.editor.read(cx).text().is_empty();
            self.card_keys = first.filter(|_| !self.paired() && empty && self.snapshot.editing.is_none());
        }
        if self.card_keys.as_ref().is_some_and(|id| !approvals.iter().any(|a| &a.id == id)) {
            self.card_keys = None;
        }
    }

    pub fn set_theme(&mut self, theme: Theme, cx: &mut Context<Self>) {
        let generation = cadrega_i18n::locale_gen();
        if self.theme != theme || generation != self.locale_gen {
            if generation != self.locale_gen {
                self.locale_gen = generation;
                self.prepared = None;
                if let Some(other) = &self.other {
                    other.update(cx, |field, cx| {
                        field.set_placeholder(cadrega_i18n::t("shell.composer.other").into());
                        cx.notify();
                    });
                }
                // Rebuild only the displayed words. Keep typed text, confirmation and selection.
                let snapshot = &self.snapshot;
                let paired = self.paired();
                self.popovers.update(cx, |state| match state {
                    PickerState::Permission(p) => {
                        p.rows = labels::picker_permission_modes(p.provider, snapshot.catalog.as_ref());
                    }
                    PickerState::Model(m) => {
                        if let Some(selection) = snapshot.selection() {
                            m.sync(snapshot.catalog.as_ref(), snapshot.usage.as_ref(), &selection, &self.picker_context);
                        }
                    }
                    PickerState::Context(v) => *v = ContextView::of(snapshot.footer.context.as_ref()),
                    PickerState::Stash(st) => st.sync(snapshot, paired),
                    PickerState::Machine(m) => {
                        if let Some(local) = m.all.iter_mut().find(|row| row.pin.is_none()) {
                            local.name = cadrega_i18n::t("shell.composer.local").into();
                        }
                    }
                    _ => {}
                });
            }
            self.cached_measurement = None;
            self.theme = theme.clone();
            self.popovers.update(cx, |_| {});
            if let Some(card) = &self.popovers.card {
                card.view.update(cx, |v, cx| {
                    v.theme = theme.clone();
                    cx.notify();
                });
            }
            for open in self.popovers.open.iter().chain(&self.popovers.side) {
                if open.kind == PopoverKind::Model && let Some(handle) = open.handle {
                    crate::popover::restyle_vetro(handle, theme.glass.menus.map(|m| m.blur), theme.composer.light, cx);
                }
                open.view.update(cx, |v, cx| {
                    v.theme = theme.clone();
                    cx.notify();
                });
            }
            cx.notify();
        }
    }

    pub fn set_frame(&mut self, frame: FooterFrame, cx: &mut Context<Self>) {
        if self.frame != frame {
            self.frame = frame;
            cx.notify();
        }
    }

    pub fn set_placement(&mut self, placement: Placement, cx: &mut Context<Self>) {
        if self.placement != placement {
            self.placement = placement;
            cx.notify();
        }
    }

    /// The floating card's title row, `gap` of it open under what floats above the card.
    pub fn set_float_gap(&mut self, gap: f32, cx: &mut Context<Self>) {
        let gap = if gap.is_finite() { gap.max(0.) } else { 0. };
        if self.float_gap != gap {
            self.float_gap = gap;
            cx.notify();
        }
    }

    pub(super) fn set_cli_hints(&mut self, hints: &Rc<Vec<CliVersionHint>>, cx: &mut Context<Self>) -> bool {
        if self.paired() || self.passive || Rc::ptr_eq(hints, &self.cli_hints) { return false; }
        self.cli_hints = hints.clone();
        self.cached_measurement = None;
        self.popovers.update(cx, |state| {
            if let PickerState::Model(m) = state {
                m.cli_hints = hints.clone();
                m.rebuild();
            }
        });
        cx.notify();
        true
    }

    fn cli_dot(&self) -> bool {
        !self.paired() && !self.passive && !self.cli_hints.is_empty()
            && self.snapshot.selection().is_some_and(|s| self.cli_hints.iter().any(|hint| hint.dot(s.provider)))
    }

    /// Settings › Provider's accounts for the picker and the trigger's colour; the popover in
    /// front follows them.
    pub fn set_picker_context(&mut self, ctx: PickerContext, cx: &mut Context<Self>) {
        if self.picker_context != ctx {
            self.picker_context = ctx;
            self.cached_measurement = None;
            let (snapshot, ctx) = (self.snapshot.clone(), self.picker_context.clone());
            if let Some(sel) = snapshot.selection() {
                self.popovers.update(cx, |state| {
                    if let PickerState::Model(m) = state {
                        m.sync(snapshot.catalog.as_ref(), snapshot.usage.as_ref(), &sel, &ctx)
                    }
                });
            }
            cx.notify();
        }
    }

    /// Settings › Provider's order, colours and hidden accounts; the picker's entries follow.
    pub fn set_provider_prefs(&mut self, prefs: Option<&cadrega_core_client::ProviderOrder>, cx: &mut Context<Self>) {
        let prefs = prefs.cloned().unwrap_or_default();
        if self.provider_prefs != prefs {
            self.provider_prefs = prefs;
            self.refresh_entries(cx);
        }
    }

    /// The other Computer whose page this is (its signed-out accounts sign in there).
    pub fn set_other_computer(&mut self, name: Option<String>, cx: &mut Context<Self>) {
        if self.picker_context.other_computer != name {
            let mut ctx = self.picker_context.clone();
            ctx.other_computer = name;
            self.set_picker_context(ctx, cx);
        }
    }

    fn refresh_entries(&mut self, cx: &mut Context<Self>) {
        let entries = self.snapshot.catalog.as_ref().map(|c| super::picker::model::provider_entries(c, &self.provider_prefs)).unwrap_or_default();
        if entries != self.picker_context.entries {
            let mut ctx = self.picker_context.clone();
            ctx.entries = entries;
            self.set_picker_context(ctx, cx);
        }
    }

    /// The account's own colour (Settings › Provider) for the selection's account.
    pub fn account_preset(&self) -> Option<String> {
        let sel = self.snapshot.selection()?;
        let id = labels::instance_id(sel.provider, sel.provider_instance_id.as_deref());
        self.picker_context.entries.iter().find(|e| e.id == id).and_then(|e| e.preset.clone())
    }

    /// Each approval card's height at this width (cards.rs).
    fn card_heights(&self, window: &Window, cx: &App) -> Vec<f32> {
        let approvals = &self.snapshot.footer.approvals;
        if approvals.is_empty() {
            return Vec::new();
        }
        let metrics = TextMetrics::from_window(window, self.theme.font);
        let vh = f32::from(window.viewport_size().height);
        approvals.iter().map(|a| self.card_height(a, self.frame.width, vh, &metrics, cx)).collect()
    }

    fn card_height(&self, a: &Approval, width: f32, vh: f32, m: &TextMetrics, cx: &App) -> f32 {
        let ui = self.cards.get(&a.id);
        match ui.and_then(|c| c.question.as_ref()) {
            Some(q) => cards::question_geometry(q, self.other_height(&a.id, cx), width, vh, m).height,
            None => cards::permission_geometry(a, &ui.map(|c| c.look.clone()).unwrap_or_default(), self.snapshot.approval_error(&a.id), !self.paired(), self.paired(), width, vh, m).height,
        }
    }

    fn other_height(&self, id: &str, cx: &App) -> f32 {
        match (&self.other, self.other_for.as_deref()) {
            (Some(e), Some(f)) if f == id => f32::from(e.read(cx).measured_height()),
            _ => cards::question_css::OPTION_LINE,
        }
    }

    /// The constraints this frame lays the composer out with.
    pub fn constraints(&self, window: &Window, cx: &App) -> LayoutConstraints {
        let viewport = window.viewport_size();
        // The text's whole height, not the box it is shown in: the layout bounds the field.
        let field_height = f32::from(self.editor.read(cx).content_height());
        let capsule = self.capsule();
        let metrics = TextMetrics::from_window(window, self.theme.font);
        LayoutConstraints {
            placement: self.placement,
            width: self.frame.width,
            container_width: self.frame.container_width,
            viewport: (f32::from(viewport.width), f32::from(viewport.height)),
            column_height: self.frame.column_height,
            started: self.started,
            bot: self.bot.clone(),
            joined: self.theme.composer.joined,
            field_height: if self.snapshot.draft.text.is_empty() { 0. } else { field_height },
            frozen: self.frozen.clone(),
            voice: self.voice,
            realtime: self.realtime(),
            capsule: capsule.as_ref().map(|c| dictation_ui::geometry(c, &metrics).width),
            dictating: capsule.as_ref().is_some_and(Capsule::busy),
            importing: self.chat.importing,
            call: self.chat.voice.is_some(),
            chats_at_work: self.chat.chats_at_work,
            above: Above {
                working: self.chat.working().is_some(),
                asks: self.chat.asks.len(),
                orchestra_banner: self.chat.orchestra_banner.is_some(),
                goal: self.chat.goal.is_some(),
                editing_goal: self.goal_editor.is_some(),
                diff: self.live_diff().map(|d| above::diff_width(d, &metrics)),
            },
            gone: self.gone,
            queue_folded: self.queue_folded,
            tray: self.tray.clone(),
            account_preset: self.account_preset(),
            cli_dot: self.cli_dot(),
            local_launcher: !self.passive && !self.paired() && matches!(self.target.place, super::state::ComposerPlace::Launcher(_)),
            approval_heights: self.card_heights(window, cx),
            float_gap: if self.placement == Placement::Floating { self.float_gap } else { 0. },
            artifact_tiles: self.artifact_tiles(cx),
            artifact_thumbs: self.snapshot.draft.artifacts.iter().filter_map(|a| Some((a.key(), crate::artifact_thumbs::known(cx, a, self.appearance())?))).collect(),
        }
    }

    /// Artefatti v3: the attached artifacts drawn as tiles: this Mac's chat, its core to ask.
    fn artifact_tiles(&self, cx: &App) -> bool {
        !self.paired() && crate::artifact_thumbs::serves(cx)
    }

    /// The look the tiles are asked for in: the window's (a widget's still is made for it).
    fn appearance(&self) -> crate::artifact_thumbs::Appearance {
        crate::artifact_thumbs::Appearance::of(self.theme.mode)
    }

    /// The editor at the layout's field: its width, its font, and the box it shows (the
    /// field's text box: taller text scrolls inside it). Whether the text's height changed.
    fn fit_editor(&mut self, layout: &ComposerLayout, cx: &mut Context<Self>) -> bool {
        let style = editor_style(&self.theme, layout.type_.field, layout.type_.line);
        let editor_w = px(layout.editor.w.max(1.));
        let max_height = px(layout.editor.h.max(layout.type_.line));
        self.editor.update(cx, |e, _| {
            let before = e.content_height();
            e.set_style(style);
            e.set_placeholder(SharedString::from(layout.placeholder.clone()));
            e.set_constraints(EditorConstraints { width: editor_w, zoom: 1., max_height });
            e.content_height() != before
        })
    }

    /// Lays the footer out now: once, and once more when the field's width changed its rows.
    pub fn measure_now(&mut self, window: &mut Window, cx: &mut Context<Self>) -> ComposerLayout {
        self.ensure_other(window, cx);
        let mut c = self.constraints(window, cx);
        if let Some((previous, layout)) = &self.cached_measurement && previous == &c {
            return layout.clone();
        }
        let metrics = TextMetrics::from_window(window, self.theme.font);
        let mut layout = measure(&self.snapshot, &c, &metrics);
        let changed = self.fit_editor(&layout, cx);
        if changed {
            c = self.constraints(window, cx);
            layout = measure(&self.snapshot, &c, &metrics);
            self.fit_editor(&layout, cx);
        }
        self.cached_measurement = Some((c, layout.clone()));
        layout
    }

    /// The shell and renderer consume the same measurement for this frame.
    pub fn prepare_layout(&mut self, window:&mut Window,cx:&mut Context<Self>) -> ComposerLayout {
        let layout = self.measure_now(window,cx);
        self.prepared = Some(layout.clone());
        layout
    }

    /// «Other…»'s field, made the first time a questionnaire allows free text, sized to the
    /// option's words.
    fn ensure_other(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let wanted = self.cards.values().any(|c| c.question.as_ref().is_some_and(|q| q.questions.iter().any(|q| q.custom)));
        if !wanted {
            return;
        }
        let width = px(cards::option_text_width(self.frame.width));
        let style = other_style(&self.theme);
        let max_height = px(4. * cards::question_css::OPTION_LINE);
        let deferred = self.other_for.is_some() && self.other_for == self.snapshot.footer.deferred_id;
        let placeholder = if deferred { cadrega_i18n::t("shell.composer.write") } else { cadrega_i18n::t("shell.composer.other") };
        if let Some(other) = &self.other {
            other.update(cx, |e, _| {
                e.set_placeholder(placeholder.into());
                e.set_style(style);
                e.set_constraints(EditorConstraints { width, zoom: 1., max_height });
            });
            return;
        }
        let editor = cx.new(|cx| ComposerEditor::new(placeholder.into(), style, EditorConstraints { width, zoom: 1., max_height }, window, cx));
        let subscription = cx.subscribe_in(&editor, window, |this, _, event: &EditorEvent, window, cx| this.on_other(event, window, cx));
        self._subscriptions.push(subscription);
        self.other = Some(editor);
        self.sync_other(cx);
    }

    /// «Other…» shows the words of the question in front of its card.
    fn sync_other(&mut self, cx: &mut Context<Self>) {
        let Some(other) = self.other.clone() else { return };
        let (text, locked) = match self.other_for.as_ref().and_then(|id| self.cards.get(id).and_then(|c| c.question.as_ref()).map(|q| (q, id))) {
            Some((q, id)) => (q.custom_text().to_owned(), self.snapshot.approval_locked(id)),
            None => (String::new(), true),
        };
        self.other_revision += 1;
        let revision = self.other_revision;
        other.update(cx, |e, cx| e.sync_external(&text, revision, locked, cx));
    }

    fn on_other(&mut self, event: &EditorEvent, window: &mut Window, cx: &mut Context<Self>) {
        let Some(id) = self.other_for.clone() else { return };
        match event {
            EditorEvent::Changed { text, .. } => {
                if let Some(q) = self.cards.get_mut(&id).and_then(|c| c.question.as_mut()) {
                    q.set_custom(text);
                }
                self.cached_measurement = None;
            }
            EditorEvent::Submit => self.advance_question(&id, false, cx),
            EditorEvent::Cancel => window.focus(&self.editor.read(cx).focus_handle(cx)),
            _ => return,
        }
        cx.notify();
    }

    pub(super) fn load_commands(&mut self, client: cadrega_core_client::Client, window: &mut Window, cx: &mut Context<Self>) {
        let Some(selection) = self.snapshot.selection() else { return };
        let key = (selection, self.chat.cwd.clone(), self.snapshot.generation);
        if self.bot.is_some() || self.command_key.as_ref() == Some(&key) { return; }
        let chat = match &self.target.place { super::state::ComposerPlace::Chat(id) => Some(id.as_str()), _ => None };
        let request = client.composer_commands(Some(key.0.provider), (!key.1.is_empty()).then_some(key.1.as_str()), chat);
        self.command_key = Some(key);
        self.command_rows = Rc::default();
        self.command_load = Some(cx.spawn_in(window, async move |this, cx| {
            let result = request.await;
            let _ = this.update_in(cx, |this, window, cx| {
                this.command_load = None;
                match result {
                    Ok(answer) => this.command_rows = Rc::new(answer.commands),
                    Err(error) => eprintln!("composer.commands: {error}"),
                }
                this.refresh_commands(window, cx);
            });
        }));
        self.refresh_commands(window, cx);
    }

    fn refresh_commands(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(PickerState::Commands(s)) = self.popovers.state(cx) {
            self.show_commands(s.query.clone(), s.slash, window, cx);
        }
    }

    fn show_commands(&mut self, query: String, slash: bool, window: &mut Window, cx: &mut Context<Self>) {
        let state = Commands {
            all: self.command_rows.clone(), modes: self.snapshot.draft.modes.clone(),
            context: ContextView::of(self.snapshot.footer.context.as_ref()),
            query, slash, highlight: 0, loading: self.command_load.is_some(),
            provider: self.snapshot.selection().map(|sel| labels::provider_label(sel.provider).into()).unwrap_or_default(),
        };
        if slash && state.empty() && !state.loading {
            if self.popovers.is_open(PopoverKind::Commands) { self.close_popover(cx); }
        } else if self.popovers.is_open(PopoverKind::Commands) {
            self.popovers.update(cx, |s| *s = PickerState::Commands(state));
            self.place_open(window, cx);
        } else {
            self.open(PickerState::Commands(state), window, cx);
        }
    }

    fn on_editor(&mut self, event: &EditorEvent, window: &mut Window, cx: &mut Context<Self>) {
        match event {
            EditorEvent::NavigateInput(front, input) => cx.emit(ComposerViewEvent::NavigateInput(front.clone(), input.clone())),
            EditorEvent::Changed { text, .. } if self.buffering || self.editor.read(cx).text() != text => {}
            EditorEvent::Changed { text, .. } => {
                cx.emit(ComposerViewEvent::Intent(ComposerIntent::Text(text.clone())));
                self.settle_review(cx);
            }
            EditorEvent::Submit => {
                // ↵ while it records ends the dictation into the text; only the round button
                // sends it, and nothing leaves while a transcript is on its way (Composer.tsx).
                if let Some(capsule) = self.capsule().filter(Capsule::busy) {
                    if matches!(capsule, Capsule::Live { starting: false, .. }) {
                        cx.emit(ComposerViewEvent::Dictation(CapsuleAction::Stop));
                    }
                } else if self.snapshot.editing.is_some() || !self.snapshot.draft.text.trim().is_empty() || super::layout::live_files(&self.snapshot) > 0 || !self.snapshot.draft.chats.is_empty() || !self.snapshot.draft.artifacts.is_empty() {
                    cx.emit(ComposerViewEvent::Submit { from_keyboard: true })
                }
            }
            EditorEvent::Cancel => {
                if self.popovers.open.is_some() {
                    self.close_popover(cx);
                } else if matches!(self.capsule(), Some(Capsule::Live { .. })) {
                    // Esc lets a recording go, as its cross does: nothing said is transcribed.
                    cx.emit(ComposerViewEvent::Dictation(CapsuleAction::Cancel));
                } else if self.snapshot.editing.is_some() {
                    cx.emit(ComposerViewEvent::Intent(ComposerIntent::CancelEdit));
                }
            }
            EditorEvent::StashShortcut => self.stash_shortcut(window, cx),
            EditorEvent::ModelPickerShortcut => self.toggle(PopoverKind::Model, window, cx),
            EditorEvent::PastePayload(EditorPaste::Text(_)) => {}
            EditorEvent::PastePayload(p) => cx.emit(ComposerViewEvent::Paste(p.clone())),
            EditorEvent::SlashQuery(query) => {
                if self.bot.is_none() && !self.buffering && !self.snapshot.sending {
                    if let Some(q) = query {
                        self.show_commands(q.clone(), true, window, cx);
                    } else if matches!(self.popovers.state(cx), Some(PickerState::Commands(s)) if s.slash) {
                        self.close_popover(cx);
                    }
                }
            }
            EditorEvent::MentionQuery(Some(span)) => {
                let own = match &self.target.place {
                    super::state::ComposerPlace::Chat(id) => Some(id.clone()),
                    _ => None,
                };
                let state = MentionState::new(span.clone(), &self.mentions, &self.snapshot.draft.chats, own.as_deref());
                if self.popovers.is_open(PopoverKind::Mention) {
                    self.popovers.update(cx, |s| *s = PickerState::Mention(state));
                    self.place_open(window, cx);
                } else {
                    self.open(PickerState::Mention(state), window, cx);
                }
            }
            EditorEvent::MentionQuery(None) => {
                if self.popovers.is_open(PopoverKind::Mention) {
                    self.close_popover(cx);
                }
            }
            EditorEvent::Newline | EditorEvent::Undo | EditorEvent::Redo => {}
        }
        cx.notify();
    }

    /// ⌘S (Composer.tsx `stashDraft`): an empty draft shows the Notes, a draft goes into them.
    fn stash_shortcut(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.bot.is_some() || self.snapshot.editing.is_some() || self.paired() {
            return;
        }
        let d = &self.snapshot.draft;
        if d.text.trim().is_empty() && d.files.is_empty() {
            self.toggle(PopoverKind::Stash, window, cx);
        } else {
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
            cx.emit(ComposerViewEvent::Intent(ComposerIntent::Park { id: uuid::Uuid::new_v4().to_string(), now }));
        }
    }

    /// Opens a popover, or closes it when it is the one open.
    pub fn toggle(&mut self, kind: PopoverKind, window: &mut Window, cx: &mut Context<Self>) {
        if self.popovers.is_open(kind) {
            self.close_popover(cx);
            return;
        }
        let s = &self.snapshot;
        let selection = s.selection();
        let state = match kind {
            PopoverKind::Model => {
                let Some(sel) = selection else { return };
                if self.bot.is_some() {
                    return;
                }
                cx.emit(ComposerViewEvent::Intent(ComposerIntent::RefreshUsage { account: sel.provider_instance_id.clone() }));
                if labels::model_for(s.catalog.as_ref(), &sel).is_none() {
                    cx.emit(ComposerViewEvent::Intent(ComposerIntent::ReadModels { refresh: false }));
                }
                let mut model = ModelPickerState::new(s.catalog.as_ref(), s.usage.as_ref(), &sel, &self.picker_context);
                model.local = !self.paired() && !self.passive;
                if model.local { model.cli_hints = self.cli_hints.clone(); }
                PickerState::Model(model)
            }
            PopoverKind::Permission => {
                let Some(sel) = selection else { return };
                // A new chat on another Computer takes that Computer's permissions.
                if self.paired() && !self.started {
                    return;
                }
                PickerState::Permission(PermissionPickerState::new(s, sel.provider))
            }
            PopoverKind::Context => PickerState::Context(ContextView::of(s.footer.context.as_ref())),
            PopoverKind::Stash => {
                cx.emit(ComposerViewEvent::Intent(ComposerIntent::ReadStash));
                PickerState::Stash(StashPanelState::new(s, self.paired()))
            }
            // «@» follows the field; the tray's are opened by the window, with what they list.
            PopoverKind::Commands | PopoverKind::Mention | PopoverKind::Machine | PopoverKind::Project | PopoverKind::More | PopoverKind::Branches => return,
        };
        self.open(state, window, cx);
    }

    /// One of the tray's popovers, with what the window gathered for it: the Computers offered,
    /// the projects, or the project's «Impostazioni aggiuntive» (its branches come as Git
    /// answers, `tray_git`).
    pub fn open_tray(&mut self, state: PickerState, window: &mut Window, cx: &mut Context<Self>) {
        if matches!(state, PickerState::Machine(_) | PickerState::Project(_) | PickerState::More(_)) {
            self.open(state, window, cx);
        }
    }

    /// What Git says of the folder «Impostazioni aggiuntive» is open on: its branches, or that
    /// it is no repository. Nothing for another project's (the answer of a card since closed).
    pub fn tray_git(&mut self, cwd: &str, git: GitFacts, window: &mut Window, cx: &mut Context<Self>) {
        let Some(open) = self.popovers.open.as_ref().filter(|o| o.kind == PopoverKind::More) else { return };
        let more = open.view.update(cx, |v, cx| {
            let PickerState::More(more) = &mut v.state else { return None };
            if more.cwd != cwd {
                return None;
            }
            // A worktree armed on a folder that is no repository after all: not armed.
            if git == GitFacts::NotGit {
                more.worktree = false;
                more.base = None;
            }
            more.git = git;
            cx.notify();
            Some(more.clone())
        });
        let Some(more) = more else { return };
        if more.usable() {
            if let Some(side) = &self.popovers.side {
                side.view.update(cx, |v, cx| {
                    if let PickerState::Branches(b) = &mut v.state {
                        b.sync(&more);
                    }
                    cx.notify();
                });
            }
        } else {
            self.close_side(cx);
        }
        self.place_open(window, cx);
        self.place_side(window, cx);
        cx.notify();
    }

    /// The project of the open «Impostazioni aggiuntive» was switched to another branch: the
    /// card and its list go, the tray says the branch. Nothing for another project's card.
    pub fn tray_switched(&mut self, cwd: &str, cx: &mut Context<Self>) {
        if self.tray_more(cx).is_some_and(|more| more.cwd == cwd) {
            self.close_popover(cx);
        }
    }

    /// Git refused the switch asked in the branches' list: said there, and the list stays.
    /// Whether it was said (the list still open on that project).
    pub fn tray_checkout_refused(&mut self, cwd: &str, error: &str, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let Some(side) = &self.popovers.side else { return false };
        let told = side.view.update(cx, |v, cx| {
            let PickerState::Branches(b) = &mut v.state else { return false };
            if b.cwd != cwd {
                return false;
            }
            b.refused(error);
            cx.notify();
            true
        });
        if told {
            self.place_side(window, cx);
            cx.notify();
        }
        told
    }

    /// The tray popover open on `cwd`'s project, if one is: «Impostazioni aggiuntive» and, when
    /// open, its branches.
    pub fn tray_more(&self, cx: &App) -> Option<tray::MoreMenuState> {
        match self.popovers.state(cx)? {
            PickerState::More(more) => Some(more.clone()),
            _ => None,
        }
    }

    /// The popover in front and the list beside it, as they are, for the checks.
    #[cfg(test)]
    pub(crate) fn picker(&self, cx: &App) -> Option<PickerState> {
        self.popovers.state(cx).cloned()
    }

    #[cfg(test)]
    pub(crate) fn side_picker(&self, cx: &App) -> Option<PickerState> {
        self.popovers.side_state(cx).cloned()
    }

    #[cfg(test)]
    pub(crate) fn picker_view(&self) -> Option<Entity<PickerView>> {
        self.popovers.open.as_ref().map(|o| o.view.clone())
    }

    #[cfg(test)]
    pub(crate) fn side_view(&self) -> Option<Entity<PickerView>> {
        self.popovers.side.as_ref().map(|o| o.view.clone())
    }

    /// The project's branches beside «Impostazioni aggiuntive»: opened, or put away when open.
    fn toggle_branches(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.popovers.side.is_some() {
            self.close_side(cx);
            return;
        }
        let Some(open) = self.popovers.open.as_ref().filter(|o| o.kind == PopoverKind::More) else { return };
        let card = open.rect;
        let state = match &open.view.read(cx).state {
            PickerState::More(more) => BranchMenuState::new(more),
            _ => None,
        };
        let Some(state) = state.map(PickerState::Branches) else { return };
        let viewport = window.viewport_size();
        let (rect, left) = tray::branches_place(card, state.preferred_height(tray::BRANCHES_WIDTH), (f32::from(viewport.width), f32::from(viewport.height)));
        let theme = self.theme.clone();
        let glass = theme.glass.menus.map(|m| m.blur);
        let place = crate::popover::Place { at: (rect.x, rect.y), size: (rect.w, rect.h), interactive: true, glass };
        let squircle = theme.corners == crate::kit::style::Corners::Squircle;
        let radius = state.surface_radius(&theme);
        let mut made: Option<Entity<PickerView>> = None;
        let for_window = (state.clone(), theme.clone());
        let handle = crate::popover::open_card(window, place, tray::branches_pad(left), radius, squircle, cx, |_, cx| {
            let v = cx.new(|_| PickerView::new(for_window.0, for_window.1));
            made = Some(v.clone());
            v
        });
        let view = made.unwrap_or_else(|| cx.new(|_| PickerView::new(state, theme)));
        let subscription = cx.subscribe_in(&view, window, |this, _, event: &PickerEvent, window, cx| match event {
            PickerEvent::Close => this.close_side(cx),
            PickerEvent::Resized => {
                this.place_side(window, cx);
                cx.notify();
            }
            PickerEvent::Commit(c) => {
                let c = c.clone();
                this.apply(c.clone(), window, cx);
                if c.closes() {
                    this.close_side(cx);
                } else {
                    this.place_side(window, cx);
                }
            }
            PickerEvent::StashRow(_) | PickerEvent::StashSight(_) => {}
        });
        self.popovers.side = Some(OpenPicker { kind: PopoverKind::Branches, handle, view, rect, _subscription: Some(subscription) });
        self.popovers.side_left = left;
        self.popovers.update(cx, |state| {
            if let PickerState::More(more) = state {
                more.branches_open = true;
            }
        });
        cx.notify();
    }

    /// The branches' list goes; «Impostazioni aggiuntive» stays, with the keyboard.
    fn close_side(&mut self, cx: &mut Context<Self>) {
        if self.popovers.side.is_some() {
            self.popovers.close_side(cx);
            cx.notify();
        }
    }

    /// The branches' list follows «Impostazioni aggiuntive» and its own content: placed again
    /// when either moved or changed size (a filter that leaves three rows, Git's refusal said
    /// under them), on the same side; opened again on the other when the window's room changed.
    fn place_side(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(card) = self.popovers.open.as_ref().filter(|o| o.kind == PopoverKind::More).map(|o| o.rect) else {
            self.close_side(cx);
            return;
        };
        let Some(side) = &self.popovers.side else { return };
        let state = side.view.read(cx).state.clone();
        let viewport = window.viewport_size();
        let (rect, left) = tray::branches_place(card, state.preferred_height(tray::BRANCHES_WIDTH), (f32::from(viewport.width), f32::from(viewport.height)));
        if rect == side.rect {
            return;
        }
        if left != self.popovers.side_left && side.handle.is_some() {
            // Its window's shadow room is cut on the side that faces the card: another window.
            self.popovers.close_side(cx);
            self.toggle_branches(window, cx);
            if let Some(side) = &self.popovers.side {
                side.view.update(cx, |v, cx| {
                    v.state = state;
                    cx.notify();
                });
            }
            return;
        }
        if let Some(handle) = side.handle {
            crate::popover::place(handle, window, crate::popover::Place { at: (rect.x, rect.y), size: (rect.w, rect.h), interactive: true, glass: self.theme.glass.menus.map(|m| m.blur) }, cx);
        }
        if let Some(side) = &mut self.popovers.side {
            side.rect = rect;
        }
    }

    fn open(&mut self, state: PickerState, window: &mut Window, cx: &mut Context<Self>) {
        self.close_popover(cx);
        let kind = state.kind();
        let layout = self.measure_now(window, cx);
        // An anchor that is not there (the control hidden at this width): nothing opens.
        let Some(rect) = self.popover_place(&layout, &state, window) else { return };
        if kind == PopoverKind::Model {
            self.frozen = Some(layout.freeze());
        }
        let theme = self.theme.clone();
        let mut made: Option<Entity<PickerView>> = None;
        let glass = theme.glass.menus.map(|m| m.blur);
        let radius = state.surface_radius(&theme);
        let squircle = theme.corners == crate::kit::style::Corners::Squircle;
        let place = crate::popover::Place { at: (rect.x, rect.y), size: (rect.w, rect.h), interactive: true, glass };
        let state_for_window = state.clone();
        let thumbs = self.thumbs.clone();
        // A flat card: borderless, without the system's shadow and the bright rim the
        // WindowServer draws round it; the surface draws its own shadow and ring in the clear
        // room `CARD_PAD` leaves round `place`, which stays the card's rectangle.
        let light = theme.composer.light;
        let build = |_: &mut Window, cx: &mut gpui::App| {
            let v = cx.new(|_| PickerView::new(state_for_window, theme).with_thumbs(thumbs));
            made = Some(v.clone());
            v
        };
        let handle = if kind == PopoverKind::Model {
            let below = rect.y >= self.origin.get().1 + layout.card.y + layout.card.h;
            crate::popover::open_vetro(window, place, light, below, cx, build)
        } else {
            crate::popover::open_card(window, place, crate::popover::CARD_PAD, radius, squircle, cx, build)
        };
        // Without a window (a Collaudo in the background) the popover still exists for the keys.
        let view = made.unwrap_or_else(|| cx.new(|_| PickerView::new(state, self.theme.clone()).with_thumbs(self.thumbs.clone())));
        let subscription = cx.subscribe_in(&view, window, |this, _, event: &PickerEvent, window, cx| match event {
            PickerEvent::Close => this.close_popover(cx),
            PickerEvent::StashRow(id) => this.card_row(id.clone(), window, cx),
            PickerEvent::StashSight(first) => {
                this.card_watch.sight = *first;
                this.thumbs_dirty = true;
                cx.notify();
            }
            PickerEvent::Resized => {
                this.place_open(window, cx);
                cx.notify();
            }
            PickerEvent::Commit(c) => {
                let c = c.clone();
                this.apply(c.clone(), window, cx);
                if c.closes() {
                    this.close_popover(cx);
                } else {
                    this.place_open(window, cx);
                    // The list beside it follows what the choice changed (a worktree armed).
                    this.place_side(window, cx);
                }
            }
        });
        if matches!(kind, PopoverKind::Model | PopoverKind::Commands) {
            // The popover is non-key. The editor keeps focus and its bindings run
            // before capture_key_down (including backspace, arrows and submit).
            let parent = window.window_handle();
            let owner = cx.entity().downgrade();
            let picker = view.entity_id();
            self.popovers.model_keys = Some(cx.intercept_keystrokes(move |event, window, cx| {
                if window.window_handle() != parent { return }
                let Some(owner) = owner.upgrade() else { return };
                if owner.update(cx, |this, cx| {
                    this.popovers.open.as_ref().is_some_and(|o| o.view.entity_id() == picker)
                        && this.handle_key(&event.keystroke, window, cx) != KeyRoute::Ignored
                }) {
                    cx.stop_propagation();
                }
            }));
        }
        self.popovers.open = Some(OpenPicker { kind, handle, view, rect, _subscription: Some(subscription) });
        // The Notes' thumbnails: asked for at the window's next frame.
        self.thumbs_dirty = kind == PopoverKind::Stash;
        cx.notify();
    }

    pub fn close_popover(&mut self, cx: &mut Context<Self>) {
        if self.popovers.open.is_some() {
            self.popovers.close(cx);
            self.popover_gone();
            cx.notify();
        }
    }

    /// The popover closed (here, or by a key it took): what was held for it is let go. The
    /// Notes' card went with them (`ComposerPopovers::close`); their thumbnails go now, their
    /// textures at the next frame.
    fn popover_gone(&mut self) {
        self.frozen = None;
        self.card_watch = CardWatch::default();
        self.thumbs_dirty = false;
        self.thumbs.borrow_mut().clear();
    }

    // ── The Notes' hover card ────────────────────────────────────────────────────────────

    /// The pointer came onto a note's row (`id`), or left the rows.
    pub(crate) fn card_row(&mut self, id: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        self.card_watch.row = id.clone();
        let Some(id) = id else {
            self.card_idle(window, cx);
            return;
        };
        // Its pictures first, whether or not the card comes.
        self.thumbs_dirty = true;
        cx.notify();
        if self.popovers.card.is_some() {
            // A card is open: the next note in it at once.
            self.card_watch.timer = None;
            self.show_card(&id, window, cx);
            return;
        }
        self.card_watch.timer = Some(cx.spawn_in(window, async move |this, cx| {
            cx.background_executor().timer(std::time::Duration::from_millis(stash::PREVIEW_OPEN_MS)).await;
            let _ = this.update_in(cx, |this, window, cx| {
                this.card_watch.timer = None;
                // Still on that row: a pointer only passing over opens nothing.
                if this.card_watch.row.as_deref() == Some(id.as_str()) {
                    this.show_card(&id, window, cx);
                }
            });
        }));
    }

    /// The pointer came onto the card, or left it.
    pub(crate) fn card_hover(&mut self, on: bool, window: &mut Window, cx: &mut Context<Self>) {
        self.card_watch.on_card = on;
        if on {
            // Read at leisure: the close that was due is called off.
            self.card_watch.timer = None;
        } else {
            self.card_idle(window, cx);
        }
    }

    /// The pointer is on no row and not on the card: an open not yet due is called off, and a
    /// card open goes in 120 ms unless the pointer comes back to a row or onto it. Whichever
    /// of a row's leave and the card's enter comes first, the card stays while either holds.
    fn card_idle(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.card_watch.row.is_some() || self.card_watch.on_card {
            return;
        }
        self.card_watch.timer = None;
        if self.popovers.card.is_none() {
            return;
        }
        self.card_watch.timer = Some(cx.spawn_in(window, async move |this, cx| {
            cx.background_executor().timer(std::time::Duration::from_millis(stash::PREVIEW_CLOSE_MS)).await;
            let _ = this.update(cx, |this, cx| {
                this.card_watch.timer = None;
                if this.card_watch.row.is_none() && !this.card_watch.on_card {
                    this.close_card(cx);
                }
            });
        }));
    }

    fn close_card(&mut self, cx: &mut Context<Self>) {
        if self.popovers.card.is_some() {
            self.popovers.close_card(cx);
            self.card_watch.on_card = false;
            cx.notify();
        }
    }

    /// The note the hover card shows, if one is open.
    pub fn card_note(&self) -> Option<&str> {
        self.popovers.card.as_ref().map(|c| c.id.as_str())
    }

    /// The hover card's view, for the checks.
    #[cfg(test)]
    pub(crate) fn card_view(&self) -> Option<Entity<StashPreviewView>> {
        self.popovers.card.as_ref().map(|c| c.view.clone())
    }

    /// The hover card's place in the window, if one is open.
    pub fn card_rect(&self) -> Option<Rect> {
        self.popovers.card.as_ref().map(|c| c.rect)
    }

    /// How many lines `text` takes in the card's 18 px type at `width`, its own breaks kept.
    fn card_lines(&self, text: &str, width: f32, window: &Window) -> usize {
        self.text_lines(text, 18., width, window)
    }

    /// How many lines `text` takes at `size` in the interface font, wrapped at `width`.
    fn text_lines(&self, text: &str, size: f32, width: f32, window: &Window) -> usize {
        super::picker::shaped_lines(text, size, width, self.theme.font, window)
    }

    /// The card of note `id` beside the Notes: opened, or the one open showing it now, at the
    /// size its text and tiles take (StashPanel.tsx `positionPreview`).
    fn show_card(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(open) = self.popovers.open.as_ref().filter(|o| o.kind == PopoverKind::Stash) else { return };
        let notes = open.rect;
        let entry = match &open.view.read(cx).state {
            PickerState::Stash(st) => st.entries.iter().find(|e| e.id == id).cloned(),
            _ => None,
        };
        let Some(entry) = entry else {
            self.close_card(cx);
            return;
        };
        let viewport = window.viewport_size();
        let viewport = (f32::from(viewport.width), f32::from(viewport.height));
        let stamp = CardStamp { text: entry.text.clone(), attachments: entry.attachments.iter().map(|a| a.id.clone()).collect(), notes, viewport };
        if self.popovers.card.as_ref().is_some_and(|c| c.id == id && c.stamp == stamp) {
            return;
        }
        let theme = self.theme.clone();
        let inset = theme.menu_sheet.inset();
        let width = stash::preview_width(viewport.0);
        let lines = self.card_lines(entry.text.trim(), width - 2. * (stash::PREVIEW_PAD.0 + inset), window);
        let height = stash::preview_height(lines, entry.attachments.len(), width, inset);
        let (rect, left) = stash::preview_place(notes, height, viewport);
        let glass = theme.glass.menus.map(|m| m.blur);
        let place = crate::popover::Place { at: (rect.x, rect.y), size: (rect.w, rect.h), interactive: true, glass };
        // The card open on the same side: the same window, moved and sized, the note changed.
        if let Some(card) = self.popovers.card.as_mut().filter(|c| c.left == left) {
            card.view.update(cx, |v, cx| v.show(entry, cx));
            if let Some(handle) = card.handle.filter(|_| card.rect != rect) {
                crate::popover::place(handle, window, place, cx);
            }
            card.id = id.to_string();
            card.rect = rect;
            card.stamp = stamp;
            self.thumbs_dirty = true;
            cx.notify();
            return;
        }
        self.popovers.close_card(cx);
        let squircle = theme.corners == crate::kit::style::Corners::Squircle;
        let thumbs = self.thumbs.clone();
        let mut made: Option<Entity<StashPreviewView>> = None;
        let for_window = (entry.clone(), theme.clone(), thumbs.clone());
        let handle = crate::popover::open_card(window, place, stash::preview_pad(left), 14., squircle, cx, |_, cx| {
            let v = cx.new(|_| StashPreviewView::new(for_window.0, for_window.1, for_window.2));
            made = Some(v.clone());
            v
        });
        let view = made.unwrap_or_else(|| cx.new(|_| StashPreviewView::new(entry, theme, thumbs)));
        let subscription = cx.subscribe_in(&view, window, |this, _, event: &CardEvent, window, cx| match event {
            CardEvent::Hover(on) => this.card_hover(*on, window, cx),
        });
        self.popovers.card = Some(OpenCard { id: id.to_string(), handle, view, rect, left, stamp, _subscription: Some(subscription) });
        // Every picture of the note it shows, not only its row's two.
        self.thumbs_dirty = true;
        cx.notify();
    }

    /// The card follows the Notes: its note gone (archived, taken back by another composer),
    /// the note under the pointer takes its place or the card goes; its note changed, the list
    /// moved or the window resized, it is measured and placed again.
    fn follow_card(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(open) = self.popovers.open.as_ref().filter(|o| o.kind == PopoverKind::Stash) else {
            self.close_card(cx);
            return;
        };
        let picker = open.view.read(cx);
        let hovered = picker.hovered_note().map(str::to_owned);
        let listed = |id: &str| matches!(&picker.state, PickerState::Stash(st) if st.entries.iter().any(|e| e.id == id));
        let Some(shown) = self.popovers.card.as_ref().map(|c| c.id.clone()) else { return };
        let listed = listed(&shown);
        // The rows moved under a pointer that stayed: the note it is on now, or none.
        if self.card_watch.row.is_some() && self.card_watch.row != hovered {
            self.card_watch.row = hovered.clone();
            self.card_idle(window, cx);
        }
        match (listed, hovered) {
            (true, _) => self.show_card(&shown, window, cx),
            (false, Some(next)) => self.show_card(&next, window, cx),
            (false, None) => self.close_card(cx),
        }
    }

    /// Where a popover goes now, in the window's coordinates: from its anchor in the footer and
    /// where the footer was painted, above it or under it as the room says (layout.rs).
    fn popover_place(&self, layout: &ComposerLayout, state: &PickerState, window: &Window) -> Option<Rect> {
        let mut anchor = match state {
            // The permission's menu turned into its confirmation: the system's sheet, over the
            // composer and inside its edges (layout.rs `confirm_anchor`).
            PickerState::Permission(p) if p.confirming => layout.confirm_anchor()?,
            _ => layout.anchor(state.kind())?,
        };
        if let PickerState::Model(model) = state {
            anchor.width = model.width();
        }
        let viewport = window.viewport_size();
        let (ox, oy) = self.origin.get();
        let bounds = Rect { x: -ox, y: -oy, w: f32::from(viewport.width), h: f32::from(viewport.height) };
        // Its height at the width it will have (a narrow window's is less than the anchor's:
        // words that wrap there take more lines).
        let width = anchor.place(0., bounds).w;
        // …with the words that wrap measured as the window draws them (the permission's
        // descriptions: 14 px).
        let lines = |text: &str, column: f32| self.text_lines(text, 14., column, window);
        // …and a confirmation's, each in its own type: the sheet is as tall as its words.
        let words = crate::kit::confirm::Shaped { window, font: self.theme.font };
        let r = anchor.place(state.height_measured(width, &lines, &words), bounds);
        let mut x = ox + r.x;
        if matches!(state, PickerState::Model(_)) {
            // Keep the side falloff inside the window where possible.
            let room = (bounds.w - r.w).max(0.);
            let margin = crate::popover::VETRO_PAD[0].min(room * 0.5);
            x = x.clamp(margin, (room - margin).max(margin));
        }
        Some(Rect { x, y: oy + r.y, ..r })
    }

    /// Follows the open popover's content and anchor: re-placed when either moved (a band above,
    /// the window's size, the floating card dragged), closed when its anchor is gone.
    fn place_open(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(layout) = self.layout.clone() else { return };
        let Some(open) = &self.popovers.open else { return };
        let Some(rect) = self.popover_place(&layout, &open.view.read(cx).state, window) else {
            self.close_popover(cx);
            return;
        };
        let moved = rect != open.rect;
        if let Some(handle) = open.handle {
            let glass = self.theme.glass.menus.map(|m| m.blur);
            let place = crate::popover::Place { at: (rect.x, rect.y), size: (rect.w, rect.h), interactive: true, glass };
            if open.kind == PopoverKind::Model {
                let below = rect.y >= self.origin.get().1 + layout.card.y + layout.card.h;
                crate::popover::place_vetro(handle, window, place, below, moved, cx);
            } else if moved {
                crate::popover::place(handle, window, place, cx);
                // The permission's menu and its confirmation are two sheets with corners of
                // their own (20 and 16): the window's backdrop follows the one shown.
                if open.kind == PopoverKind::Permission {
                    let radius = open.view.read(cx).state.surface_radius(&self.theme);
                    crate::popover::restyle(handle, glass, radius, self.theme.corners == crate::kit::style::Corners::Squircle, cx);
                }
            }
        }
        if !moved { return }
        if let Some(open) = &mut self.popovers.open {
            open.rect = rect;
        }
        // The list beside it goes where it went.
        self.place_side(window, cx);
    }

    /// GPUI can still visit a capture listener after a keystroke interceptor.
    /// Vetro already had its turn before the editor's bindings.
    pub(super) fn capture_picker_key(&mut self, key: &Keystroke, window: &mut Window, cx: &mut Context<Self>) -> bool {
        self.popovers.open.is_some() && self.popovers.model_keys.is_none()
            && self.handle_key(key, window, cx) != KeyRoute::Ignored
    }

    /// A keystroke the window heard, for the popover in front first. `Ignored` lets the
    /// window go on with it (the editor types it, a shortcut runs).
    pub fn handle_key(&mut self, keystroke: &Keystroke, window: &mut Window, cx: &mut Context<Self>) -> KeyRoute {
        let route = self.popovers.handle_key(keystroke, cx);
        match &route {
            KeyRoute::Commit(c) => {
                self.apply(c.clone(), window, cx);
                // A choice in the list beside the popover closes that list alone.
                if c.closes() && self.popovers.open.is_none() {
                    self.popover_gone();
                }
                self.place_open(window, cx);
                self.place_side(window, cx);
            }
            KeyRoute::Closed => self.popover_gone(),
            KeyRoute::Handled => {
                self.place_open(window, cx);
                self.place_side(window, cx);
            }
            KeyRoute::Ignored => {}
        }
        // ↑/↓ walk the Notes showing each one's card at once (StashPanel.tsx `activate`); a
        // note moved with ⌥↑/⌥↓ keeps its card.
        let walks = matches!(super::keys::PickerKey::from_keystroke(keystroke), Some(super::keys::PickerKey::Up | super::keys::PickerKey::Down | super::keys::PickerKey::Home | super::keys::PickerKey::End | super::keys::PickerKey::MoveUp | super::keys::PickerKey::MoveDown));
        if walks
            && matches!(route, KeyRoute::Handled | KeyRoute::Commit(_))
            && let Some(note) = self.popovers.open.as_ref().filter(|o| o.kind == PopoverKind::Stash).and_then(|o| o.view.read(cx).keyboard_note().map(str::to_owned))
        {
            self.card_watch.timer = None;
            self.show_card(&note, window, cx);
        }
        if route != KeyRoute::Ignored {
            cx.notify();
        }
        route
    }

    /// A key for the card holding the keyboard (PermissionCard's and QuestionCard's
    /// `onKeyDown`): whether it took it. Any other key gives the keyboard back to the field.
    pub fn card_key(&mut self, key: &Keystroke, held: bool, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let Some(id) = self.card_keys.clone() else { return false };
        let Some(a) = self.snapshot.footer.approvals.iter().find(|a| a.id == id).cloned() else {
            self.card_keys = None;
            return false;
        };
        if self.paired() || self.popovers.open.is_some() {
            return false;
        }
        let plain = !(key.modifiers.platform || key.modifiers.control || key.modifiers.alt || key.modifiers.shift || key.modifiers.function);
        if let Some(q) = self.cards.get_mut(&id).and_then(|c| c.question.as_mut()) {
            if let Some(i) = QuestionCard::letter(key).filter(|i| *i < q.current().options.len()) {
                if !held && !self.snapshot.approval_locked(&id) {
                    q.choose(i);
                    self.cached_measurement = None;
                    cx.notify();
                }
                return true;
            }
            if plain && key.key == "enter" {
                if !held {
                    self.advance_question(&id, false, cx);
                }
                return true;
            }
            self.card_keys = None;
            cx.notify();
            return false;
        }
        match cards::shortcut(key, held) {
            Some(action) => {
                self.permission_action(&a, action, cx);
                true
            }
            // A held shortcut is the card's still, deciding nothing.
            None if held && matches!(key.key.as_str(), "1" | "2" | "3" | "escape" | "enter") => true,
            None => {
                self.card_keys = None;
                let _ = window;
                cx.notify();
                false
            }
        }
    }

    /// A permission's shortcut or button: Remember asks its confirmation first (a second,
    /// deliberate click), Deny during it goes back, Deny and Allow answer.
    fn permission_action(&mut self, a: &Approval, action: PermissionAction, cx: &mut Context<Self>) {
        if self.snapshot.approval_locked(&a.id) {
            return;
        }
        let c = cards::choices(&cards::options_of(a));
        let confirm = self.cards.get(&a.id).is_some_and(|ui| ui.look.confirm);
        match action {
            PermissionAction::Remember => {
                if c.remember.is_some() {
                    self.cards.entry(a.id.clone()).or_default().look.confirm = true;
                }
            }
            PermissionAction::Deny if confirm => self.cards.entry(a.id.clone()).or_default().look.confirm = false,
            PermissionAction::Deny => {
                if let Some(o) = &c.deny {
                    self.resolve(cards::resolution(a, o), cx);
                }
            }
            PermissionAction::Allow => {
                if let Some(o) = &c.primary {
                    self.resolve(cards::resolution(a, o), cx);
                }
            }
        }
        self.cached_measurement = None;
        cx.notify();
    }

    /// An answer leaves once: the store locks the card until the core takes it away.
    fn resolve(&mut self, resolution: ApprovalResolution, cx: &mut Context<Self>) {
        if self.snapshot.approval_locked(&resolution.id) {
            return;
        }
        if self.card_keys.as_deref() == Some(resolution.id.as_str()) {
            self.card_keys = None;
        }
        cx.emit(ComposerViewEvent::Resolve(resolution));
    }

    /// Next, Continue or Skip on a questionnaire.
    fn advance_question(&mut self, id: &str, skip: bool, cx: &mut Context<Self>) {
        if self.snapshot.approval_locked(id) {
            return;
        }
        let Some(q) = self.cards.get_mut(id).and_then(|c| c.question.as_mut()) else { return };
        if !skip && !q.can_continue() {
            return;
        }
        if let Advance::Finish(resolution) = q.advance(skip) {
            self.resolve(resolution, cx);
        }
        self.sync_other(cx);
        self.cached_measurement = None;
        cx.notify();
    }

    /// A choice made in a popover, sent where it goes.
    fn apply(&mut self, commit: PickerCommit, _window: &mut Window, cx: &mut Context<Self>) {
        let intent = |i| ComposerViewEvent::Intent(i);
        match commit {
            PickerCommit::Model(ModelCommit::Select(sel)) => cx.emit(intent(ComposerIntent::Pick(sel))),
            PickerCommit::Model(ModelCommit::CliUpdate { provider }) => cx.emit(ComposerViewEvent::CliUpdate { provider }),
            PickerCommit::Model(ModelCommit::CliUseBinary { provider, path }) => cx.emit(ComposerViewEvent::CliUseBinary { provider, path }),
            PickerCommit::Model(ModelCommit::Settings(page)) => cx.emit(ComposerViewEvent::OpenSettings(page)),
            PickerCommit::Permission(PermissionCommit::Choose(mode)) => cx.emit(intent(ComposerIntent::Permission(mode))),
            PickerCommit::Permission(PermissionCommit::Confirm(yes)) => cx.emit(intent(ComposerIntent::ConfirmFullAccess(yes))),
            PickerCommit::Permission(PermissionCommit::Dismiss) => cx.emit(intent(ComposerIntent::ConfirmFullAccess(false))),
            PickerCommit::Stash(StashCommit::Restore { id, missing }) => cx.emit(intent(ComposerIntent::RestoreStash { id, missing })),
            PickerCommit::Stash(StashCommit::Move { from, to }) => cx.emit(intent(ComposerIntent::ReorderStash { from, to })),
            PickerCommit::Stash(StashCommit::Archive(id)) => {
                // The last one put away: the panel has nothing left to show.
                let last = matches!(self.popovers.state(cx), Some(PickerState::Stash(st)) if st.entries.len() <= 1 && st.entries.iter().all(|e| e.id == id));
                cx.emit(ComposerViewEvent::ArchiveStash(id));
                if last {
                    self.close_popover(cx);
                }
            }
            // «@query» leaves the field as an edit of the field's own (caret and ⌘Z kept), then
            // the chat is attached.
            PickerCommit::Command(Choice::Attach) => cx.emit(ComposerViewEvent::Attach),
            PickerCommit::Command(Choice::Command(cmd, query)) => {
                if (query.is_some() || cmd.mode.is_none()) && !self.editor.update(cx, |editor, cx| {
                    editor.apply_command(query.as_deref(), cmd.mode.is_none().then_some(cmd.command.as_str()), cx)
                }) { return; }
                if let Some(mode) = cmd.mode
                    && (query.is_none() || !self.snapshot.draft.modes.contains(&mode)) {
                    cx.emit(ComposerViewEvent::Intent(ComposerIntent::ToggleMode(mode)));
                }
                _window.focus(&self.editor.read(cx).focus_handle(cx));
            }
            PickerCommit::Mention(m) => {
                if self.editor.update(cx, |e, cx| e.take_mention(&m.span, cx)) {
                    cx.emit(ComposerViewEvent::Mention { reference: m.reference });
                }
            }
            // «Branch»: its list beside the card, the card's own doing.
            PickerCommit::Tray(TrayCommit::Branches) => self.toggle_branches(_window, cx),
            PickerCommit::Tray(choice) => {
                match &choice {
                    // The switch: the list beside it follows (its foot, what a choice means).
                    TrayCommit::Worktree(_) => {
                        if let Some(more) = self.tray_more(cx)
                            && let Some(side) = &self.popovers.side
                        {
                            side.view.update(cx, |v, cx| {
                                if let PickerState::Branches(b) = &mut v.state {
                                    b.sync(&more);
                                }
                                cx.notify();
                            });
                        }
                    }
                    // The branch the worktree starts from: «Branch» names it.
                    TrayCommit::Base(branch) => self.popovers.update(cx, |state| {
                        if let PickerState::More(more) = state {
                            more.base = Some(branch.clone());
                        }
                    }),
                    _ => {}
                }
                cx.emit(ComposerViewEvent::TrayChoice(choice));
            }
        }
    }

    /// The round button can be pressed (Composer.tsx `disabled`): nothing to send is no send,
    /// nothing leaves while a file uploads, one Stop per turn, a microphone only where a
    /// dictation can start, and a dictation's send once it is asked cannot be asked twice.
    pub fn send_enabled(&self, send: SendAction) -> bool {
        use super::attach::AttachmentState;
        let d = &self.snapshot.draft;
        let content = !d.text.trim().is_empty() || d.files.iter().any(|f| f.state != AttachmentState::Removed) || !d.chats.is_empty() || !d.artifacts.is_empty();
        let uploading = d.files.iter().any(|f| f.state == AttachmentState::Uploading);
        let busy = self.snapshot.sending;
        self.snapshot.store_ready
            && match send {
                SendAction::Send => !busy && content && !uploading,
                SendAction::Delete | SendAction::Resume | SendAction::Voice | SendAction::VoiceEnd => !busy,
                SendAction::Stop => !self.stopping() && (self.snapshot.footer.stop.is_some() || self.stopping_chats()),
                SendAction::Dictate => !busy && self.dictation_ready(),
                SendAction::Dictating => !busy && !matches!(self.capsule(), Some(Capsule::Live { starting: true, .. } | Capsule::Transcribing { send: true, .. } | Capsule::Cleaning { send: true })),
            }
    }

    pub(crate) fn click(&mut self, control: Control, window: &mut Window, cx: &mut Context<Self>) {
        match control {
            Control::Attach if self.bot.is_some() => cx.emit(ComposerViewEvent::Attach),
            Control::Attach => {
                if matches!(self.popovers.state(cx), Some(PickerState::Commands(s)) if !s.slash) {
                    self.close_popover(cx);
                } else {
                    self.show_commands(String::new(), false, window, cx);
                }
            }
            Control::Plan | Control::Goal => cx.emit(ComposerViewEvent::Intent(ComposerIntent::ToggleMode(control.mode().unwrap()))),
            Control::Ring => self.toggle(PopoverKind::Context, window, cx),
            Control::Model => self.toggle(PopoverKind::Model, window, cx),
            Control::Permission => self.toggle(PopoverKind::Permission, window, cx),
            Control::Stash => self.toggle(PopoverKind::Stash, window, cx),
            // `.dictation-button:disabled`: where no dictation can start it does nothing.
            Control::Mic => {
                if self.dictation_ready() && !self.snapshot.sending {
                    cx.emit(ComposerViewEvent::Dictate)
                }
            }
            // The capsule's parts are their own targets; a call's controls are its page's.
            Control::Capsule | Control::Call => {}
            Control::Send => {
                let send = self.layout.as_ref().map_or(SendAction::Send, |l| l.send);
                if !self.send_enabled(send) {
                    return;
                }
                match send {
                    SendAction::Send | SendAction::Delete => cx.emit(ComposerViewEvent::Submit { from_keyboard: false }),
                    SendAction::Stop => {
                        // One press stops what it names (stopSubject.ts): the chats this chat
                        // started, by the turn drawn, and the run shown or a turn's residual work.
                        if self.stopping_chats()
                            && let Some(turn) = self.snapshot.footer.last_turn.clone()
                        {
                            cx.emit(ComposerViewEvent::Intent(ComposerIntent::StopStarted(turn)));
                        }
                        if let Some(stop) = self.snapshot.footer.stop.clone() {
                            self.stop_asked = self.snapshot.footer.run.clone();
                            cx.emit(ComposerViewEvent::Intent(ComposerIntent::Stop(stop)));
                            cx.notify();
                        }
                    }
                    SendAction::Resume => cx.emit(ComposerViewEvent::Intent(ComposerIntent::Resume)),
                    SendAction::Dictate => cx.emit(ComposerViewEvent::Dictate),
                    SendAction::Dictating => cx.emit(ComposerViewEvent::DictationSend),
                    SendAction::Voice => cx.emit(ComposerViewEvent::Voice),
                    SendAction::VoiceEnd => cx.emit(ComposerViewEvent::VoiceEnd),
                }
            }
            Control::Field => {
                self.card_keys = None;
                window.focus(&self.editor.read(cx).focus_handle(cx))
            }
        }
    }

    /// A press anywhere on the composer (its capture phase): a press in the field gives the
    /// keyboard back to it, and closes the popover open unless it lands on what opened it
    /// (whose click toggles it), so typing after a click in the field is never the picker's.
    pub(crate) fn press_inside(&mut self, x: f32, y: f32, cx: &mut Context<Self>) {
        let Some(layout) = self.layout.as_ref() else { return };
        let hit = layout.hit(x, y);
        if hit == Some(Control::Field) && self.card_keys.take().is_some() {
            cx.notify();
        }
        let Some(kind) = self.popovers.kind() else { return };
        let anchor = match kind {
            PopoverKind::Commands => Some(Control::Attach),
            PopoverKind::Model => Some(Control::Model),
            PopoverKind::Permission => Some(Control::Permission),
            PopoverKind::Context => Some(Control::Ring),
            PopoverKind::Stash => Some(Control::Stash),
            PopoverKind::Mention | PopoverKind::Machine | PopoverKind::Project | PopoverKind::More | PopoverKind::Branches => None,
        };
        let inside = |r: &Rect| x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
        // The tray's chip that opened it: its own click puts it away.
        let on_chip = kind.tray_item().and_then(|item| layout.tray_chip(item)).is_some_and(|r| inside(&r));
        if (anchor.is_none() || hit != anchor) && !on_chip {
            self.close_popover(cx);
        }
    }
}

// ── Drawing ───────────────────────────────────────────────────────────────────────────────

pub(super) fn invitation_image(theme: &Theme) -> &'static str {
    if theme.composer.light || theme.bg.l > 0.5 { "brands/no-provider-light.png" } else { "brands/no-provider-dark.png" }
}

fn at(r: Rect) -> Div {
    div().absolute().left(px(r.x)).top(px(r.y)).w(px(r.w)).h(px(r.h))
}

fn words(theme: &Theme, size: f32, line: f32, weight: f32, color: Hsla) -> Div {
    let mut d = div().font_family(theme.font.family(Tracking::Body)).text_size(px(size)).line_height(px(line)).font_weight(FontWeight(weight)).text_color(color).whitespace_nowrap();
    d.text_style().get_or_insert_with(Default::default).font_fallbacks = theme.font.fallbacks();
    d
}

/// Words that wrap in their box (the cards' titles, prompts and resources).
fn prose(theme: &Theme, size: f32, line: f32, weight: f32, color: Hsla) -> Div {
    words(theme, size, line, weight, color).whitespace_normal()
}

fn fill_of(p: &Paint) -> Hsla {
    p.solid()
}

/// A vertical paint laid over `whole` of a box that shows `shown` of it from its top: its stops
/// where CSS puts them over what shows, its last colour on beyond (a surface drawn longer than
/// its box to hide its lower corners under a cut).
fn stretched(paint: &Paint, shown: f32, whole: f32) -> Paint {
    match paint {
        Paint::Vertical(stops) if whole > shown && shown > 0. => {
            let k = shown / whole;
            let mut out: Vec<_> = stops.iter().map(|(c, at)| (*c, at * k)).collect();
            if let Some(&(last, _)) = stops.last() {
                out.push((last, 1.));
            }
            Paint::Vertical(out)
        }
        _ => paint.clone(),
    }
}

/// A surface painted in a box of the given corners (a segment of the pill).
fn painted(s: Surface, corners: crate::kit::style::Corners) -> impl IntoElement {
    canvas(|_, _, _| (), move |b: Bounds<Pixels>, _, window, _| paint_surface(b, &s, corners, window)).absolute().inset_0()
}

/// A tooltip with its shortcut in a chip (cx.css `.tip kbd`): the model's ⌃⇧M.
struct KeyTip {
    text: SharedString,
    keys: SharedString,
    theme: Theme,
}

impl Render for KeyTip {
    fn render(&mut self, window: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let theme = &self.theme;
        let light = theme.composer.light;
        let border = theme.tip.inset();
        // GPUI lays out tooltips with `AvailableSpace::min_size()`, which crushes flex children
        // down to their min-content width unless the box declares its measured width.
        let text_w = crate::sidebar::style::text_width(window, &self.text, Type::MENU, theme.font).ceil();
        let keys_w = crate::sidebar::style::text_width(window, &self.keys, Type::MENU, theme.font).ceil();
        let chip_w = keys_w + 16.;
        let gap = 10.5;
        let pad_x = 14. * 2. - 8. + 2. * border;
        let slack = 6.;
        let max_w = 363.;
        let single_line = text_w + slack + gap + chip_w + pad_x <= max_w;
        let width = (text_w + slack + gap + chip_w + pad_x).min(max_w);
        surface(&theme.tip, theme.corners)
            .w(px(width))
            .flex()
            .items_center()
            .gap(px(gap))
            .min_h(px(34.))
            .px(px(14.))
            .py(px(6.))
            .typeset(Type::MENU, theme.font)
            .text_color(theme.menu.text)
            .child(div().flex_1().min_w(px(0.)).when(single_line, |d| d.whitespace_nowrap()).child(self.text.clone()))
            .child(
                div()
                    .flex_none()
                    .h(px(20.))
                    .mr(px(-8.))
                    .px(px(8.))
                    .rounded(px(6.))
                    .bg(if light { Hsla::from(gpui::rgb(0xaeaeae)) } else { Hsla::from(gpui::rgb(0x575757)) })
                    .text_color(if light { Hsla::from(gpui::rgb(0x040504)) } else { Hsla::from(gpui::rgb(0xfafbfa)) })
                    .line_height(px(20.))
                    .whitespace_nowrap()
                    .child(self.keys.clone()),
            )
    }
}

pub(crate) fn key_tip(text: SharedString, keys: &'static str, theme: &Theme, cx: &mut App) -> AnyView {
    cx.new(|_| KeyTip { text, keys: keys.into(), theme: theme.clone() }).into()
}

/// A key cap on a card's button (permissions.css `kbd`).
fn kbd(theme: &Theme, key: &str, color: Hsla) -> Div {
    words(theme, 13., 16.25, 400., color).min_w(px(18.)).px(px(3.)).py(px(1.)).rounded(px(5.)).border_1().border_color(color.opacity(0.25)).flex().justify_center().child(SharedString::from(key.to_string()))
}

/// The context ring: a 16 px circle of radius 5.6 and a 2.16 px stroke from twelve o'clock.
pub(super) fn ring(track: Hsla, fill: Hsla, ratio: f32) -> impl IntoElement {
    canvas(
        |_, _, _| (),
        move |b: Bounds<Pixels>, _, window, _| {
            let c = b.center();
            let r = 5.6;
            let stroke = 2.16;
            let arc = |from: f32, to: f32| {
                let mut path = PathBuilder::stroke(px(stroke));
                let steps = ((to - from) / 0.08).ceil().max(1.) as usize;
                for i in 0..=steps {
                    let a = from + (to - from) * i as f32 / steps as f32 - std::f32::consts::FRAC_PI_2;
                    let p = point(c.x + px(r * a.cos()), c.y + px(r * a.sin()));
                    if i == 0 { path.move_to(p) } else { path.line_to(p) }
                }
                path.build().ok()
            };
            if let Some(p) = arc(0., std::f32::consts::TAU) {
                window.paint_path(p, track);
            }
            if ratio > 0.
                && let Some(p) = arc(0., std::f32::consts::TAU * ratio.min(1.))
            {
                window.paint_path(p, fill);
            }
        },
    )
    .size(px(16.))
}

/// `.attachment-card.is-loading::after`: a band of light crossing what uploads, every 1.5 s
/// (`shimmer-pass`: a ground 220 % wide, its light at 45 %, moved from 130 % to −110 %).
fn shimmer(light: bool, radius: f32) -> impl IntoElement {
    canvas(
        |_, _, _| (),
        move |b: Bounds<Pixels>, _, window, _| {
            let w = f32::from(b.size.width);
            let t = (shimmer_clock().elapsed().as_millis() % 1500) as f32 / 1500.;
            let (peak, half) = (w * (-0.57 + 2.88 * t), 0.55 * w);
            let glow = if light { gpui::black().opacity(0.063) } else { gpui::white().opacity(0.063) };
            let clear = glow.opacity(0.);
            let inset = radius.min(1.);
            let inside = Bounds::new(point(b.origin.x + px(inset), b.origin.y + px(inset)), gpui::size(b.size.width - px(2. * inset), b.size.height - px(2. * inset)));
            window.with_content_mask(Some(gpui::ContentMask { bounds: inside }), |window| {
                let mut band = |from: f32, rising: bool| {
                    let r = Bounds::new(point(b.origin.x + px(from), b.origin.y), gpui::size(px(half), b.size.height));
                    let (a, z) = if rising { (clear, glow) } else { (glow, clear) };
                    window.paint_quad(gpui::fill(r, gpui::linear_gradient(90., gpui::linear_color_stop(a, 0.), gpui::linear_color_stop(z, 1.))));
                };
                band(peak - half, true);
                band(peak, false);
            });
        },
    )
    .absolute()
    .inset_0()
}

/// The clock of what moves slowly by itself (a Bot's line, the light over an upload) while its
/// window is not the one in front.
const BACKGROUND_TICK_MS: u64 = 250;

fn shimmer_clock() -> std::time::Instant {
    static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    *START.get_or_init(std::time::Instant::now)
}

impl ComposerView {
    fn lit(&self, control: Control) -> bool {
        self.hover == Some(control)
            || match control {
                Control::Model => self.popovers.is_open(PopoverKind::Model),
                Control::Permission => self.popovers.is_open(PopoverKind::Permission),
                Control::Ring => self.popovers.is_open(PopoverKind::Context),
                Control::Stash => self.popovers.is_open(PopoverKind::Stash),
                _ => false,
            }
    }

    /// A control's target: hover, click, tooltip (with its shortcut in a chip).
    fn target(&self, id: &'static str, control: Control, r: Rect, tooltip: Option<String>, keys: Option<&'static str>, cx: &mut Context<Self>) -> Stateful<Div> {
        let theme = self.theme.clone();
        // Never show a trigger tooltip while a composer popover is open over the footer.
        let tooltip = if self.popovers.open.is_some() { None } else { tooltip };
        at(r).id(id)
            .on_hover(cx.listener(move |this, hovered: &bool, _, cx| {
                let next = if *hovered { Some(control) } else if this.hover == Some(control) { None } else { this.hover };
                if next != this.hover {
                    this.hover = next;
                    cx.notify();
                }
            }))
            .on_click(cx.listener(move |this, _, window, cx| this.click(control, window, cx)))
            .when_some(tooltip, move |d, text| {
                d.tooltip(move |window, cx| match keys {
                    Some(keys) => key_tip(SharedString::from(text.clone()), keys, &theme, cx),
                    None => tip(SharedString::from(text.clone()), &theme, window, cx),
                })
            })
    }

    fn draw_model(&self, layout: &ComposerLayout, r: Rect, joined_seat: bool, cx: &mut Context<Self>) -> AnyElement {
        let theme = &self.theme;
        let ink = &theme.composer;
        let lit = self.lit(Control::Model);
        let Some(sel) = self.snapshot.selection() else { return div().into_any_element() };
        let preset = self.account_preset();
        let hue = labels::trigger_hue(&sel, preset.as_deref());
        // The mark in the label's grey at rest; the account's colour under the pointer, focused or open.
        let mark = if lit { hue.map_or(ink.model_ink_hover, |h| h.in_mode(ink.light)) } else { ink.model_ink };
        let color = if lit { ink.model_ink_hover } else { ink.model_ink };
        let t = layout.type_;
        let fit = layout.step.fit;
        let parts = &layout.parts;
        let sub = if lit { 0.86 } else { 0.74 };
        let acc = if lit { 0.86 } else { 0.56 };
        let mut el = self.target("cmp-model", Control::Model, r, Some(layout.tip.clone()), Some(labels::PICKER_KEYS), cx).flex().items_center().justify_center().overflow_hidden();
        if !joined_seat {
            el = el.child(painted(ink.model_ground.clone(), theme.corners));
            if lit {
                let mut s = ink.model_ground.clone();
                s.fill = ink.model_hover.clone();
                s.shadows.clear();
                el = el.child(painted(s, theme.corners));
            }
        }
        let dot = self.cli_dot().then(|| div().debug_selector(|| "cmp-cli-dot".into()).flex_none().size(px(6.)).rounded_full()
            .bg(gpui::rgb(if ink.light { 0xb36f00 } else { 0xf0a23b })));
        let mut row = div().flex().items_center().gap(px(t.model_gap)).child(crate::sidebar::marks::mark(labels::provider_id(sel.provider), mark, 15.));
        if fit != ModelFit::Icon {
            let em = 0.3 * t.model;
            let mut label = div().flex().items_baseline().gap(px(em)).child(words(theme, t.model, 30., 400., color).child(SharedString::from(parts.name.clone())));
            if fit.shows_effort() && !parts.effort.is_empty() {
                let c = if self.gone { gpui::rgb(0xc18e82).into() } else { color.opacity(sub) };
                label = label.child(words(theme, t.model, 30., 400., c).child(SharedString::from(parts.effort.clone())));
            }
            if fit.shows_account()
                && let Some(a) = &parts.account
            {
                // `.model-account::before { content: "·"; margin-right: .3em }`: the width the layout measured.
                label = label.child(div().flex().items_baseline().gap(px(em)).child(words(theme, t.model, 30., 400., color.opacity(acc)).child("·")).child(words(theme, t.model, 30., 400., color.opacity(acc)).child(SharedString::from(a.clone()))));
            }
            row = row.child(label).children(dot);
            if sel.fast {
                row = row.child(icon("bolt").size(px(13.)).color(color));
            }
            row = row.child(icon(if self.popovers.is_open(PopoverKind::Model) { "up" } else { "down" }).size(px(13.)).color(ink.chevron));
        } else if let Some(dot) = dot {
            el = el.child(dot.absolute().right(px(2.)).top(px(4.)));
        }
        el.child(row).into_any_element()
    }

    /// The permission's words for its button and VoiceOver.
    pub fn permission_words(&self) -> Option<&'static str> {
        let s = &self.snapshot;
        let sel = s.selection()?;
        Some(labels::permission_label(sel.provider, s.catalog.as_ref(), super::picker::permission::mode_of(s, sel.provider)))
    }

    fn draw_permission(&self, layout: &ComposerLayout, r: Rect, joined_seat: bool, cx: &mut Context<Self>) -> AnyElement {
        let theme = &self.theme;
        let ink = &theme.composer;
        let lit = self.lit(Control::Permission);
        let s = &self.snapshot;
        let Some(sel) = s.selection() else { return div().into_any_element() };
        let mode = super::picker::permission::mode_of(s, sel.provider);
        let label = labels::permission_label(sel.provider, s.catalog.as_ref(), mode);
        let full = mode == PermissionMode::FullAccess;
        let color = if full { ink.full_access } else if lit { ink.run_ink_hover } else { ink.run_ink };
        let pending = s.footer.running && s.footer.active_permission.is_some_and(|a| a != mode);
        let tip_text = if pending {
            let active = s.footer.active_permission.map(|a| labels::permission_label(sel.provider, s.catalog.as_ref(), a)).unwrap_or(cadrega_i18n::t("shell.composer.starting"));
            cadrega_i18n::tf("shell.composer.selectedForNextTurnActive", &[("active", &(active).to_string())])
        } else {
            labels::picker_permission_modes(sel.provider, s.catalog.as_ref()).iter().find(|o| o.mode == mode).map_or(cadrega_i18n::t("shell.composer.chooseAModeSupportedBy").into(), |o| o.description.to_string())
        };
        let labelled = layout.mode == FrameMode::Expanded && layout.step.permission == super::fit::PermissionFit::Label;
        let disabled = self.paired() && !self.started;
        let mut el = self.target("cmp-permission", Control::Permission, r, Some(tip_text), None, cx).flex().items_center().justify_center().opacity(if disabled { 0.55 } else { 1. });
        if !joined_seat {
            let mut ground = ink.run.clone();
            if lit {
                ground.fill = ink.run_hover.clone();
            }
            el = el.child(painted(ground, theme.corners));
        }
        let mut row = div().flex().items_center().gap(px(7.)).child(icon(permission_glyph(mode)).size(px(18.)).color(color));
        if labelled {
            row = row.child(words(theme, 16., 16., 400., color).child(label)).child(icon("down").size(px(13.)).color(ink.run_chevron));
        }
        el = el.child(row);
        if pending {
            el = el.child(div().absolute().top(px(1.)).right(px(1.)).size(px(7.)).rounded(px(4.)).bg(ink.pending));
        }
        el.into_any_element()
    }

    fn draw_stash(&self, r: Rect, joined_seat: bool, count: usize, cx: &mut Context<Self>) -> AnyElement {
        let theme = &self.theme;
        let ink = &theme.composer;
        let lit = self.lit(Control::Stash);
        let color = if lit { ink.run_ink_hover } else { ink.run_ink };
        let mut el = self.target("cmp-stash", Control::Stash, r, Some(stash::count_words(count)), None, cx).flex().items_center().justify_center();
        if !joined_seat {
            let mut ground = ink.run.clone();
            if lit {
                ground.fill = ink.run_hover.clone();
            }
            el = el.child(painted(ground, theme.corners));
        }
        let shows_count = self.frame.container_width > 520.;
        el.child(div().flex().items_center().gap(px(6.)).child(icon("stash").size(px(16.)).color(color)).when(shows_count, |d| d.child(words(theme, 16., 16., 400., color).child(SharedString::from(count.to_string())))))
            .into_any_element()
    }

    fn draw_ring(&self, r: Rect, joined_seat: bool, cx: &mut Context<Self>) -> AnyElement {
        let theme = &self.theme;
        let ink = &theme.composer;
        let lit = self.lit(Control::Ring);
        let view = ContextView::of(self.snapshot.footer.context.as_ref());
        let mut el = self.target("cmp-ring", Control::Ring, r, Some(view.label.clone()), None, cx).flex().items_center().justify_center();
        if lit && !joined_seat {
            el = el.child(div().absolute().inset_0().rounded(px(r.h / 2.)).bg(ink.ring_ground));
        }
        el.child(ring(ink.ring_track, ring_colour(theme, view.level), (view.ratio / 100.) as f32)).into_any_element()
    }

    fn draw_send(&self, layout: &ComposerLayout, r: Rect, cx: &mut Context<Self>) -> AnyElement {
        let theme = &self.theme;
        let ink = &theme.composer;
        let enabled = self.send_enabled(layout.send);
        let lit = enabled && self.hover == Some(Control::Send);
        let glyph = match layout.send {
            SendAction::Send | SendAction::Dictating => "send",
            SendAction::Stop => "stop",
            SendAction::Resume => "play",
            SendAction::Dictate => "mic",
            SendAction::Delete => "cxTrash",
            SendAction::Voice => "wave",
            SendAction::VoiceEnd => "close",
        };
        let (_, tip_text) = self.round_words(layout.send);
        // A Stop under way turns (`.voice-spinner`) and takes no second press.
        let stopping = layout.send == SendAction::Stop && self.stopping();
        let mut ground = ink.primary.clone();
        let mut glyph_ink = ink.primary_ink;
        if lit {
            ground.fill = ink.primary_hover.clone();
        }
        // Voce & Chiamate 3.5 (Grok's two buttons): on a Bot's chat the call's round is filled
        // with the Bot's own colour, its waveform white (dark on a pale Bot).
        if layout.send == SendAction::Voice && let Some(bot) = &self.chat.bot {
            let accent = crate::kit::faces::accent(&bot.shape, &bot.color, theme.mode);
            ground.fill = crate::kit::css::Paint::Solid(if lit { accent.opacity(0.86) } else { accent });
            ground.rim = None;
            ground.border = None;
            glyph_ink = crate::kit::faces::ink_over(accent);
        }
        self.target("cmp-send", Control::Send, r, Some(tip_text), None, cx)
            .debug_selector(|| "cmp-send".into())
            .flex()
            .items_center()
            .justify_center()
            // `button:disabled { opacity: .4 }`: an empty draft has nothing to send.
            .opacity(if enabled { 1. } else { 0.4 })
            .child(painted(ground, theme.corners))
            .child(if stopping { dictation_ui::spinner(ink.primary_ink, 14.).into_any_element() } else { icon(glyph).size(px(20.)).strokes(1.8).color(glyph_ink).into_any_element() })
            .into_any_element()
    }

    /// `.voice-controls`: a call's speaker and microphone where the dictation's was. The call is
    /// its own page's (the one that started it), so here they are its state, not its switches
    /// (Composer.tsx: `disabled={!inCall || …}`).
    fn draw_call(&self, r: Rect) -> AnyElement {
        let theme = &self.theme;
        let ink = &theme.composer;
        let button = |id: &'static str, glyph: &'static str, title: &'static str| {
            let tip_theme = theme.clone();
            div().id(id).debug_selector(move || id.to_string()).size(px(30.)).rounded(px(15.)).flex().items_center().justify_center().opacity(0.4).child(icon(glyph).size(px(18.)).color(ink.mic)).tooltip(move |window, cx| tip(title.into(), &tip_theme, window, cx))
        };
        at(r).flex().items_center().gap(px(2.)).child(button("call-speaker", "speaker", cadrega_i18n::t("shell.composer.muteSpeakers"))).child(button("call-mic", "mic", cadrega_i18n::t("shell.composer.muteMicrophone"))).into_any_element()
    }

    /// A card's button (permissions.css `button`): its words, its keys, its state.
    fn card_button(&self, id: impl Into<gpui::ElementId>, label: String, keys: &[&str], primary: bool, enabled: bool) -> Stateful<Div> {
        let theme = &self.theme;
        let ink = &theme.composer;
        let (bg, fg) = if primary { (ink.primary.fill.solid(), ink.primary_ink) } else { (ink.button.fill.solid(), ink.text) };
        let key_ink = if primary { fg.opacity(0.7) } else { theme.muted };
        let mut b = div()
            .id(id)
            .flex()
            .flex_none()
            .items_center()
            .gap(px(5.))
            .min_h(px(29.))
            .px(px(9.))
            .py(px(4.))
            .rounded(px(7.))
            .border_1()
            .border_color(gpui::transparent_black())
            .bg(bg)
            .opacity(if enabled { 1. } else { 0.4 })
            .child(words(theme, 15., 18.75, 400., fg).child(SharedString::from(label)));
        if let Some((first, chord)) = keys.split_first() {
            b = b.child(kbd(theme, first, key_ink));
            if !chord.is_empty() {
                b = b.child(div().flex().gap(px(3.)).ml(px(4.)).children(chord.iter().map(|k| kbd(theme, k, key_ink))));
            }
        }
        b
    }

    /// PermissionCard: the title, the resource and the command one click from whole, the
    /// reason, the scope, the confirmation of a remembered grant, the error, the buttons.
    fn draw_permission_card(&self, index: usize, a: &Approval, r: Rect, m: &TextMetrics, vh: f32, cx: &mut Context<Self>) -> AnyElement {
        use cards::permission_css::*;
        let theme = &self.theme;
        let ink = &theme.composer;
        let look = self.cards.get(&a.id).map(|c| c.look.clone()).unwrap_or_default();
        let error = self.snapshot.approval_error(&a.id).map(str::to_owned);
        let locked = self.snapshot.approval_locked(&a.id);
        let keyboard = !self.paired();
        let g = cards::permission_geometry(a, &look, error.as_deref(), keyboard, self.paired(), r.w, vh, m);
        let c = cards::choices(&cards::options_of(a));
        let held = self.card_keys.as_deref() == Some(a.id.as_str());
        let muted = theme.muted;
        let code_ground = ink.button.fill.solid();
        let edge = if held { ink.text.opacity(0.26) } else { theme.divider.color };
        let more = |id: (&'static str, usize), open: bool, text: &str, which: u8| {
            let label = if open { cadrega_i18n::t("shell.composer.showLess").to_string() } else { cards::more_label(text) };
            let id_s = a.id.clone();
            words(theme, 13., 17., 400., muted)
                .id(id)
                .mt(px(MORE_GAP))
                .py(px(2.))
                .h(px(MORE))
                .hover(|d| d.text_color(ink.text))
                .child(SharedString::from(label))
                .on_click(cx.listener(move |this, _, _, cx| {
                    let ui = this.cards.entry(id_s.clone()).or_default();
                    if which == 0 { ui.look.resource_open = !ui.look.resource_open } else { ui.look.detail_open = !ui.look.detail_open }
                    this.cached_measurement = None;
                    cx.notify();
                }))
        };
        let mut card = at(r)
            .id(("ap-card", index))
            .flex()
            .flex_col()
            .pt(px(PAD_TOP))
            .px(px(PAD_X))
            .pb(px(PAD_BOTTOM))
            .rounded(px(12.))
            .border_1()
            .border_color(edge)
            .bg(ink.approval_ground)
            .overflow_hidden()
            .child(prose(theme, 16., TITLE, 600., ink.text).h(px(g.title)).overflow_hidden().child(SharedString::from(a.title.clone())));
        if let Some(h) = g.note {
            card = card.child(prose(theme, 13., SMALL, 400., muted).mt(px(6.)).h(px(h)).child(cards::paired_note()));
        }
        if let (Some((h, cut)), Some(resource)) = (g.resource, a.resource.as_deref()) {
            let body = prose(theme, 16., BODY, 400., muted).child(SharedString::from(resource.to_string()));
            card = card.child(if look.resource_open { div().id(("ap-resource", index)).mt(px(BODY_GAP)).h(px(h)).overflow_y_scroll().child(body).into_any_element() } else { div().mt(px(BODY_GAP)).h(px(h)).overflow_hidden().child(body).into_any_element() });
            if cut {
                card = card.child(more(("ap-resource-more", index), look.resource_open, resource, 0));
            }
        }
        if let (Some(h), Some(reason)) = (g.reason, a.reason.as_deref()) {
            card = card.child(prose(theme, 16., BODY, 400., muted).mt(px(BODY_GAP)).h(px(h)).overflow_hidden().child(SharedString::from(reason.to_string())));
        }
        if let Some((h, cut)) = g.detail {
            let mono = div().font_family("Menlo").text_size(px(15.)).line_height(px(CODE_LINE)).text_color(muted).whitespace_normal().child(SharedString::from(a.detail.clone()));
            let boxed = div().mt(px(CODE_GAP)).h(px(h)).px(px(CODE_PAD_X)).py(px(CODE_PAD_Y)).rounded(px(6.)).bg(code_ground);
            card = card.child(if look.detail_open { boxed.id(("ap-detail", index)).overflow_y_scroll().child(mono).into_any_element() } else { boxed.overflow_hidden().child(mono).into_any_element() });
            if cut {
                card = card.child(more(("ap-detail-more", index), look.detail_open, &a.detail, 1));
            }
            card = card.child(div().h(px(CODE_AFTER)));
        } else {
            card = card.child(div().h(px(BODY_GAP)));
        }
        if let (Some(h), Some(p)) = (g.scope, c.primary.as_ref()) {
            card = card.child(prose(theme, 13., SMALL, 400., muted).h(px(h)).when(g.detail.is_some(), |d| d.mt(px(-16.)).mb(px(16.))).when(g.detail.is_none(), |d| d.mb(px(2.))).child(SharedString::from(p.description.clone().unwrap_or_default())));
        }
        if let (Some(h), Some(remember)) = (g.confirm, c.remember.clone()) {
            let (back, sure) = (a.id.clone(), a.clone());
            let words_ = remember.description.clone().unwrap_or_else(|| cards::remember_note().to_string());
            let what = if remember.scope == "persistent" { cadrega_i18n::t("shell.composer.rule") } else { cadrega_i18n::t("shell.composer.session") };
            card = card.child(
                div()
                    .h(px(h))
                    .mb(px(16.))
                    .p(px(12.))
                    .rounded(px(7.))
                    .border_1()
                    .border_color(theme.divider.color)
                    .bg(code_ground)
                    .flex()
                    .flex_col()
                    .child(prose(theme, 13., SMALL, 400., ink.text).mb(px(10.)).child(SharedString::from(words_)))
                    .child(
                        div()
                            .flex()
                            .justify_end()
                            .gap(px(8.))
                            .child(self.card_button(("ap-back", index), cadrega_i18n::t("common.back").into(), &[], false, !locked).on_click(cx.listener(move |this, _, _, cx| {
                                this.cards.entry(back.clone()).or_default().look.confirm = false;
                                this.cached_measurement = None;
                                cx.notify();
                            })))
                            .child(self.card_button(("ap-sure", index), cadrega_i18n::tf("shell.composer.confirm", &[("what", &(what).to_string())]), &[], false, !locked).debug_selector(move || format!("ap-sure-{index}")).on_click(cx.listener(move |this, _, _, cx| {
                                this.resolve(cards::resolution(&sure, &remember), cx);
                                cx.notify();
                            }))),
                    ),
            );
        }
        if let (Some(h), Some(e)) = (g.error, error) {
            card = card.child(prose(theme, 13., ERROR, 400., gpui::rgb(0xffb4a5).into()).my(px(10.)).h(px(h)).child(SharedString::from(e)));
        }
        let [deny, remember, primary] = cards::permission_buttons(&c, keyboard);
        let a_deny = a.clone();
        let a_remember = a.clone();
        let a_allow = a.clone();
        let deny_b = self.card_button(("ap-deny", index), deny.0, &deny.1, false, !locked && c.deny.is_some()).debug_selector(move || format!("ap-deny-{index}")).on_click(cx.listener(move |this, _, _, cx| this.permission_action(&a_deny, PermissionAction::Deny, cx)));
        let remember_tip = c.remember.as_ref().and_then(|o| o.description.clone()).unwrap_or_else(|| cadrega_i18n::t("shell.composer.theProviderOffersNoRule").into());
        let theme_tip = theme.clone();
        let remember_b = self
            .card_button(("ap-remember", index), remember.0, &remember.1, false, !locked && c.remember.is_some())
            .debug_selector(move || format!("ap-remember-{index}"))
            .tooltip(move |window, cx| tip(SharedString::from(remember_tip.clone()), &theme_tip, window, cx))
            .on_click(cx.listener(move |this, _, _, cx| this.permission_action(&a_remember, PermissionAction::Remember, cx)));
        let allow_b = self.card_button(("ap-allow", index), primary.0, &primary.1, true, !locked && c.primary.is_some()).debug_selector(move || format!("ap-allow-{index}")).on_click(cx.listener(move |this, _, _, cx| this.permission_action(&a_allow, PermissionAction::Allow, cx)));
        let grants = div().flex().justify_end().gap(px(BUTTON_GAP)).child(remember_b).child(allow_b);
        card = card.child(if g.wrapped {
            div().flex().flex_col().gap(px(ROW_GAP)).child(div().flex().child(deny_b)).child(grants).into_any_element()
        } else {
            div().flex().items_center().justify_between().gap(px(ROW_GAP)).child(deny_b).child(grants).into_any_element()
        });
        card.into_any_element()
    }

    /// QuestionCard: the question in front, its options (letters A, B, C…), «Other…» where free
    /// text is allowed, the pages, Skip and Next or Continue.
    fn draw_question_card(&self, index: usize, a: &Approval, r: Rect, m: &TextMetrics, vh: f32, cx: &mut Context<Self>) -> AnyElement {
        use cards::question_css::*;
        let theme = &self.theme;
        let ink = &theme.composer;
        let Some(card) = self.cards.get(&a.id).and_then(|c| c.question.clone()).or_else(|| QuestionCard::new(a)) else { return div().into_any_element() };
        let other_h = self.other_height(&a.id, cx);
        let g = cards::question_geometry(&card, other_h, r.w, vh, m);
        let q = card.current().clone();
        let selected = card.selected();
        let locked = self.snapshot.approval_locked(&a.id);
        let light = ink.light;
        let rgb = |h: u32| Hsla::from(gpui::rgb(h));
        let (chip, chip_ink, chip_on, chip_on_ink, row_on, amber, amber_ink) = if light {
            (rgb(0xe8e8e8), rgb(0x666666), rgb(0xf6e7cd), rgb(0x9a5b00), rgb(0xefefef), rgb(0xd99a3a), rgb(0x1b1b1b))
        } else {
            (rgb(0x2b2b2b), rgb(0xa4a4a4), rgb(0x3a342a), rgb(0xf1b764), rgb(0x232323), rgb(0xf1b764), rgb(0x1b1b1b))
        };
        let held = self.card_keys.as_deref() == Some(a.id.as_str());
        let n = card.questions.len();
        let deferred = a.deferred_count > 0;
        let title = if deferred {
            let count = cadrega_i18n::t_plural("shell.composer.pending", a.deferred_count as i64, &[]);
            if card.collapsed { format!("{count} · {}", q.question.replace(['\r', '\n'], " ")) } else { format!("{count} · {}", cadrega_i18n::t("shell.composer.later")) }
        } else if n > 1 { cadrega_i18n::t("shell.composer.questions").into() } else { cadrega_i18n::t("shell.composer.question").into() };
        let id = a.id.clone();
        let fold = id.clone();
        let mut el = at(r)
            .id(("q-card", index))
            .flex()
            .flex_col()
            .pt(px(PAD_TOP))
            .px(px(PAD_X))
            .pb(px(PAD_BOTTOM))
            .rounded(px(16.))
            .border_1()
            .border_color(if held { ink.text.opacity(0.26) } else { theme.divider.color })
            .bg(ink.approval_ground)
            .overflow_hidden()
            .child(
                div()
                    .flex()
                    .flex_none()
                    .items_center()
                    .justify_between()
                    .h(px(HEAD))
                    .px(px(INSET))
                    .child(words(theme, if deferred { 14. } else { 16. }, 23.2, 400., theme.muted)
                        .flex_1().min_w(px(0.)).truncate().child(SharedString::from(title))
                        .when(deferred, |el| {
                            let card_id = id.clone();
                            el.cursor_pointer().on_mouse_down(MouseButton::Left, cx.listener(move |this, _, _, cx| {
                                if let Some(q) = this.cards.get_mut(&card_id).and_then(|c| c.question.as_mut()) {
                                    q.collapsed = !q.collapsed;
                                }
                                this.cached_measurement = None;
                                cx.notify();
                            }))
                        }))
                    .child(words(theme, 21., 25., 400., theme.muted).id(("q-fold", index)).debug_selector(move || format!("q-fold-{index}")).cursor_pointer().w(px(28.)).h(px(25.)).flex().justify_center().child(if card.collapsed { "+" } else { "−" }).on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(q) = this.cards.get_mut(&fold).and_then(|c| c.question.as_mut()) {
                            q.collapsed = !q.collapsed;
                        }
                        this.cached_measurement = None;
                        cx.notify();
                    }))),
            );
        if card.collapsed {
            return el.into_any_element();
        }
        el = el.child(div().h(px(HEAD_AFTER)).flex_none());
        if g.recovery {
            let h = (cards::wrap_lines(cards::recovery(), r.w - 2. * (BORDER + PAD_X + INSET) - 4., super::text::TextSpec::new(12., 400.), m) as f32) * HINT;
            el = el.child(prose(theme, 12., HINT, 400., theme.muted).mx(px(INSET)).mt(px(-5.)).mb(px(10.)).h(px(h)).flex_none().child(cards::recovery()));
        }
        el = el.child(prose(theme, 18., PROMPT, 400., ink.text).id(("q-prompt", index)).px(px(INSET)).h(px(g.prompt)).flex_none().overflow_y_scroll().child(SharedString::from(q.question.clone()))).child(div().h(px(PROMPT_AFTER)).flex_none());
        if g.hint {
            el = el.child(words(theme, 12., HINT, 400., theme.muted).mx(px(INSET)).mt(px(-5.)).mb(px(10.)).flex_none().child(cadrega_i18n::t("shell.composer.selectAllThatApply")));
        }
        let letter = |i: usize, on: bool| words(theme, 14., 24., 400., if on { chip_on_ink } else { chip_ink }).size(px(LETTER)).flex_none().flex().justify_center().rounded(px(5.)).bg(if on { chip_on } else { chip }).child(SharedString::from(((b'A' + (i % 26) as u8) as char).to_string()));
        let mut list = div().id(("q-options", index)).h(px(g.list)).flex_none().overflow_y_scroll().flex().flex_col().gap(px(OPTION_GAP));
        for (j, option) in q.options.iter().enumerate() {
            let on = selected.contains(option);
            let pick = id.clone();
            let mut copy = div().flex().flex_col().min_w(px(0.)).flex_1().child(prose(theme, 16., OPTION_LINE, 400., if on { ink.text } else { theme.muted }).child(SharedString::from(option.clone())));
            if let Some(d) = q.descriptions.get(option) {
                copy = copy.child(prose(theme, 12., SMALL, 400., theme.muted.opacity(0.8)).mt(px(3.)).child(SharedString::from(d.clone())));
            }
            list = list.child(
                div()
                    .id(("q-opt", j))
                    .debug_selector(move || format!("q-opt-{index}-{j}"))
                    .flex()
                    .flex_none()
                    .items_center()
                    .gap(px(10.))
                    .h(px(g.options.get(j).copied().unwrap_or(OPTION_MIN)))
                    .p(px(OPTION_PAD))
                    .rounded(px(10.))
                    .when(on, |d| d.bg(row_on))
                    .when(!locked, |d| d.hover(|d| d.bg(row_on)))
                    .opacity(if locked { 0.4 } else { 1. })
                    .child(letter(j, on))
                    .child(copy)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if this.snapshot.approval_locked(&pick) {
                            return;
                        }
                        if let Some(q) = this.cards.get_mut(&pick).and_then(|c| c.question.as_mut()) {
                            q.choose(j);
                        }
                        this.cached_measurement = None;
                        cx.notify();
                    })),
            );
        }
        if let Some(h) = g.other {
            let on = card.other.contains(&q.id);
            let focus_id = id.clone();
            let field: AnyElement = match (&self.other, self.other_for.as_deref()) {
                (Some(editor), Some(f)) if f == a.id => div().flex_1().min_w(px(0.)).child(editor.clone()).into_any_element(),
                _ => words(theme, 16., OPTION_LINE, 400., theme.muted).flex_1().child(SharedString::from(if !card.custom_text().is_empty() { card.custom_text().to_string() } else if deferred { cadrega_i18n::t("shell.composer.write").into() } else { cadrega_i18n::t("shell.composer.other").into() })).into_any_element(),
            };
            list = list.child(
                div()
                    .id(("q-other", index))
                    .flex()
                    .flex_none()
                    .items_center()
                    .gap(px(10.))
                    .h(px(h))
                    .p(px(OPTION_PAD))
                    .rounded(px(10.))
                    .when(on, |d| d.bg(row_on))
                    .child(letter(q.options.len(), on))
                    .child(field)
                    .on_mouse_down(MouseButton::Left, cx.listener(move |this, _: &MouseDownEvent, window, cx| {
                        if this.snapshot.approval_locked(&focus_id) {
                            return;
                        }
                        if this.other_for.as_deref() != Some(focus_id.as_str()) {
                            this.other_for = Some(focus_id.clone());
                            this.sync_other(cx);
                        }
                        if let Some(q) = this.cards.get_mut(&focus_id).and_then(|c| c.question.as_mut()) {
                            q.focus_other();
                        }
                        this.card_keys = None;
                        if let Some(editor) = &this.other {
                            window.focus(&editor.read(cx).focus_handle(cx));
                        }
                        this.cached_measurement = None;
                        cx.notify();
                    })),
            );
        }
        el = el.child(list);
        let can = card.can_continue() && !locked;
        let last = card.index + 1 >= n;
        let (skip_id, next_id, prev_id, fwd_id) = (id.clone(), id.clone(), id.clone(), id.clone());
        let mut foot = div().flex().flex_none().items_center().gap(px(20.)).mt(px(FOOT_TOP)).h(px(FOOT)).px(px(INSET));
        if n > 1 {
            let page = |pid: (&'static str, usize), glyph: &'static str, enabled: bool| div().id(pid).w(px(18.)).flex().justify_center().opacity(if enabled { 1. } else { 0.4 }).child(icon(glyph).size(px(15.)).color(theme.muted));
            foot = foot.child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(4.))
                    .child(page(("q-prev", index), "left", card.index > 0 && !locked).on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(q) = this.cards.get_mut(&prev_id).and_then(|c| c.question.as_mut()) {
                            q.previous();
                        }
                        this.sync_other(cx);
                        this.cached_measurement = None;
                        cx.notify();
                    })))
                    .child(words(theme, 16., 23.2, 400., theme.muted).child(SharedString::from(cadrega_i18n::tf("shell.composer.of", &[("value", &(card.index + 1).to_string()), ("n", &(n).to_string())]))))
                    .child(page(("q-fwd", index), "right", !last && !locked).on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(q) = this.cards.get_mut(&fwd_id).and_then(|c| c.question.as_mut()) {
                            q.forward();
                        }
                        this.sync_other(cx);
                        this.cached_measurement = None;
                        cx.notify();
                    }))),
            );
        }
        foot = foot
            .child(words(theme, 16., 23.2, 400., theme.muted).id(("q-skip", index)).debug_selector(move || format!("q-skip-{index}")).ml_auto().py(px(3.)).opacity(if locked { 0.4 } else { 1. }).child(if deferred { cadrega_i18n::t("shell.composer.dismiss") } else { cadrega_i18n::t("shell.composer.skip") }).on_click(cx.listener(move |this, _, _, cx| this.advance_question(&skip_id, true, cx))))
            .child(
                div()
                    .id(("q-next", index))
                    .debug_selector(move || format!("q-next-{index}"))
                    .flex()
                    .items_center()
                    .gap(px(7.))
                    .min_h(px(29.))
                    .px(px(14.))
                    .py(px(4.))
                    .rounded(px(999.))
                    .bg(amber)
                    .opacity(if can { 1. } else { 0.4 })
                    .child(words(theme, 16., 21., 400., amber_ink).child(if deferred {
                        if locked { cadrega_i18n::t("shell.composer.sending") } else if self.snapshot.footer.running && !self.snapshot.footer.can_steer { cadrega_i18n::t("shell.composer.queue") } else { cadrega_i18n::t("shell.composer.reply") }
                    } else if locked { cadrega_i18n::t("shell.composer.sending") } else if last { cadrega_i18n::t("shell.composer.continue") } else { cadrega_i18n::t("shell.composer.next") }))
                    .child(words(theme, 13., 16., 400., amber_ink.opacity(0.65)).child("↵"))
                    .on_click(cx.listener(move |this, _, _, cx| this.advance_question(&next_id, false, cx))),
            );
        if let Some(e) = self.snapshot.approval_error(&a.id) {
            foot = foot.child(words(theme, 12., 16., 400., gpui::rgb(0xffb4a5).into()).child(SharedString::from(e.to_string())));
        }
        el.child(foot).into_any_element()
    }

    fn edit_goal(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(goal) = &self.chat.goal else { return };
        let editor = cx.new(|cx| {
            let mut field = ComposerEditor::new(cadrega_i18n::t("composer.goal.edit").into(), editor_style(&self.theme, 15., 21.),
                EditorConstraints { width: px(300.), zoom: 1., max_height: px(42.) }, window, cx);
            field.sync_external(&goal.objective, 1, false, cx);
            field
        });
        let subscription = cx.subscribe_in(&editor, window, |this, _, event: &EditorEvent, window, cx| match event {
            EditorEvent::Cancel => this.close_goal(false, window, cx),
            EditorEvent::Submit => this.close_goal(true, window, cx),
            EditorEvent::Changed { .. } => cx.notify(),
            _ => {}
        });
        window.focus(&editor.read(cx).focus_handle(cx));
        self.goal_editor = Some((editor, subscription));
        self.cached_measurement = None;
        cx.notify();
    }

    fn close_goal(&mut self, save: bool, window: &mut Window, cx: &mut Context<Self>) {
        if save {
            let Some((editor, _)) = &self.goal_editor else { return };
            let objective = editor.read(cx).text().trim();
            if objective.is_empty() || editor.read(cx).composing() { return; }
            cx.emit(ComposerViewEvent::Intent(ComposerIntent::GoalEdit(objective.to_owned())));
        }
        self.goal_editor = None;
        self.cached_measurement = None;
        window.focus(&self.editor.read(cx).focus_handle(cx));
        cx.notify();
    }

    fn goal_band(&self, r: Rect, goal: &cadrega_core_client::ConversationGoal, cx: &mut Context<Self>) -> AnyElement {
        let theme = &self.theme;
        let ink = &theme.composer;
        let mut surface = ink.band.clone();
        surface.radius = 16.;
        let root = at(r).id("goal-band").debug_selector(|| "goal-band".into())
            .child(div().absolute().left_0().right_0().top_0().h(px(r.h + 16.)).child(painted(surface, theme.corners)))
            .flex().px(px(12.)).gap(px(7.)).items_center();
        let text = |weight, color| words(theme, 14., 20., weight, color);
        if let Some((editor, _)) = &self.goal_editor {
            editor.update(cx, |field, _| {
                field.set_style(editor_style(theme, 15., 21.));
                field.set_constraints(EditorConstraints { width: px((r.w - 24.).max(1.)), zoom: 1., max_height: px(42.) });
            });
            let valid = !editor.read(cx).text().trim().is_empty();
            return root.flex_col().justify_center()
                .child(div().flex().items_center().w_full().gap(px(6.))
                    .child(text(550., ink.text).flex_1().min_w_0().truncate().child(cadrega_i18n::t("composer.goal.edit")))
                    .child(self.card_button("goal-cancel", cadrega_i18n::t("composer.goal.cancel").into(), &[], false, true)
                        .debug_selector(|| "goal-cancel".into()).on_click(cx.listener(|this, _, w, cx| this.close_goal(false, w, cx))))
                    .child(self.card_button("goal-save", cadrega_i18n::t("composer.goal.save").into(), &[], true, valid)
                        .debug_selector(|| "goal-save".into()).on_click(cx.listener(|this, _, w, cx| this.close_goal(true, w, cx)))))
                .child(div().w_full().h(px(42.)).overflow_hidden().child(editor.clone())).into_any_element();
        }
        let active = goal.status == cadrega_core_client::ConversationGoalStatus::Active;
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as f64;
        let (elapsed, _) = crate::goal::clock(goal, now);
        let button = |id: &'static str, glyph: &'static str, title: &'static str| {
            let t = theme.clone();
            div().id(id).debug_selector(move || id.into()).flex_none().size(px(27.)).rounded(px(9.))
                .flex().items_center().justify_center().cursor_pointer().text_color(theme.muted)
                .hover(|d| d.bg(ink.text.opacity(0.09)).text_color(ink.text))
                .tooltip(move |window, cx| tip(title.into(), &t, window, cx)).child(icon(glyph).size(px(16.)))
        };
        root.child(icon("inline/command-goal").size(px(16.)).color(theme.muted))
            .child(text(550., ink.text).flex_none().max_w(px((r.w - 235.).clamp(54., 220.))).truncate().child(crate::goal::label(goal.status)))
            .child(text(400., theme.muted).flex_initial().min_w_0().truncate().child(goal.objective.chars().take(512).collect::<String>().replace(['\n', '\r'], " ")))
            .child(text(400., theme.muted).flex_none().child(format!("· {elapsed}")))
            .child(div().flex_1())
            .child(div().flex().flex_none().items_center().gap(px(3.))
                .child(button("goal-delete", "trash", cadrega_i18n::t("composer.goal.delete"))
                    .on_click(cx.listener(|_, _, _, cx| cx.emit(ComposerViewEvent::Intent(ComposerIntent::GoalClear)))))
                .child(if active { button("goal-pause", "inline/goal-pause", cadrega_i18n::t("composer.goal.pause")) }
                    else { button("goal-resume", "inline/goal-play", cadrega_i18n::t("composer.goal.resume")) }
                    .on_click(cx.listener(move |_, _, _, cx| cx.emit(ComposerViewEvent::Intent(ComposerIntent::GoalPause(active))))))
                .child(button("goal-edit", "edit", cadrega_i18n::t("composer.goal.edit"))
                    .on_click(cx.listener(|this, _, w, cx| this.edit_goal(w, cx))))).into_any_element()
    }

    fn draw_bands(&self, layout: &ComposerLayout, window: &Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let theme = &self.theme;
        let ink = &theme.composer;
        let mut out = Vec::new();
        let metrics = TextMetrics::from_window(window, theme.font);
        let vh = f32::from(window.viewport_size().height);
        for (band, r) in &layout.bands {
            match band {
                Band::Working => {
                    let Some(bot) = self.chat.working() else { continue };
                    // Wire 4: its Stop is drawn only while it waits for the person and there is
                    // a run, or a turn's residual work, to name.
                    let stop = (self.chat.waiting && self.snapshot.footer.stop.is_some()).then(|| {
                        let view = cx.weak_entity();
                        Rc::new(move |_: &mut Window, cx: &mut App| {
                            let _ = view.update(cx, |this, cx| {
                                if let Some(stop) = this.snapshot.footer.stop.clone() {
                                    cx.emit(ComposerViewEvent::Intent(ComposerIntent::Stop(stop)))
                                }
                            });
                        }) as above::Press
                    });
                    out.push(above::working(*r, bot, self.chat.working_words(), self.chat.waiting, stop, theme));
                }
                Band::Asks => {
                    let view = cx.weak_entity();
                    let open = Rc::new(move |i: usize, _: &mut Window, cx: &mut App| {
                        let _ = view.update(cx, |this, cx| {
                            if let Some(ask) = this.chat.asks.get(i) {
                                cx.emit(ComposerViewEvent::OpenAsk { chat: ask.chat.clone(), title: ask.title.clone() })
                            }
                        });
                    });
                    out.push(above::asks(*r, &self.chat.asks, open, theme));
                }
                Band::OrchestraBanner => {
                    let Some(banner) = self.chat.orchestra_banner.as_ref() else { continue };
                    let deliver_view = cx.weak_entity();
                    let deliver_turn = banner.last_turn_id.clone();
                    let deliver = Rc::new(move |_: &mut Window, cx: &mut App| {
                        let _ = deliver_view.update(cx, |_, cx| {
                            cx.emit(ComposerViewEvent::Intent(ComposerIntent::OrchestraDeliver {
                                turn_id: deliver_turn.clone(),
                            }))
                        });
                    }) as above::Press;
                    let resume_view = cx.weak_entity();
                    let resume = Rc::new(move |_: &mut Window, cx: &mut App| {
                        let _ = resume_view.update(cx, |_, cx| {
                            cx.emit(ComposerViewEvent::Intent(ComposerIntent::OrchestraResume))
                        });
                    }) as above::Press;
                    let stop_view = cx.weak_entity();
                    let stop_turn = banner.last_turn_id.clone();
                    let stop_started = Rc::new(move |_: &mut Window, cx: &mut App| {
                        let Some(turn) = stop_turn.clone() else { return };
                        let _ = stop_view.update(cx, |_, cx| {
                            cx.emit(ComposerViewEvent::Intent(ComposerIntent::StopStarted(turn)))
                        });
                    }) as above::Press;
                    out.push(above::orchestra_banner(*r, banner, deliver, resume, stop_started, theme));
                }
                Band::Goal => {
                    if let Some(goal) = &self.chat.goal {
                        out.push(self.goal_band(*r, goal, cx));
                    }
                }
                Band::LiveDiff => {
                    let Some(diff) = self.live_diff().cloned() else { continue };
                    let (view, run) = (cx.weak_entity(), diff.run.clone());
                    let open = Rc::new(move |_: &mut Window, cx: &mut App| {
                        let _ = view.update(cx, |_, cx| cx.emit(ComposerViewEvent::OpenReview { run: run.clone() }));
                    });
                    out.push(above::live_diff(*r, &diff, open, theme));
                }
                Band::Approval(i) => {
                    let Some(a) = self.snapshot.footer.approvals.get(*i).cloned() else { continue };
                    let question = self.cards.get(&a.id).is_some_and(|c| c.question.is_some()) || !cards::questions_of(&a).is_empty();
                    out.push(if question { self.draw_question_card(*i, &a, *r, &metrics, vh, cx) } else { self.draw_permission_card(*i, &a, *r, &metrics, vh, cx) });
                }
                Band::Queue => out.push(self.draw_queue(*r, cx)),
                Band::Attempt => {
                    // The arbiter's record (drafts-store.ts `AttemptRecord`): its id, what is sent, its state.
                    let held = self.snapshot.held.clone().unwrap_or_default();
                    let id = held["attemptId"].as_str().unwrap_or_default().to_string();
                    let text = held["content"]["text"].as_str().unwrap_or_default().split_whitespace().collect::<Vec<_>>().join(" ");
                    let computer = held["content"]["computer"].as_str().unwrap_or_default().to_string();
                    let kind = held["state"]["kind"].as_str();
                    let unsent = definitely_unsent(&held);
                    let confirming = self.confirm_restore.as_ref() == Some(&id);
                    let state = if confirming { cadrega_i18n::t("shell.composer.thePreviousMessageMayHave") } else if self.snapshot.held_sending { cadrega_i18n::t("shell.composer.sendingStatus") } else if unsent { cadrega_i18n::t("shell.composer.notSentYet") } else { match kind {
                        Some("queued") => cadrega_i18n::t("shell.orchestra.queued"),
                        Some("sending") => cadrega_i18n::t("shell.composer.sendingStatus"),
                        Some("refused") => cadrega_i18n::t("shell.composer.rejected"),
                        _ => cadrega_i18n::t("shell.composer.deliveryUncertain"),
                    }};
                    let recoverable = !self.snapshot.sending && !self.snapshot.held_sending;
                    let (retry, forget) = (id.clone(), id);
                    out.push(
                        surface(&ink.band, theme.corners)
                            .absolute()
                            .left(px(r.x))
                            .top(px(r.y))
                            .w(px(r.w))
                            .h(px(r.h))
                            .flex()
                            .items_center()
                            .gap(px(14.))
                            .pl(px(14.))
                            .pr(px(10.))
                            .child(
                                div()
                                    .flex_1()
                                    .flex()
                                    .flex_col()
                                    .overflow_hidden()
                                    .child(words(theme, 12., 17., 400., theme.muted).child(SharedString::from(if computer.is_empty() { cadrega_i18n::t("shell.composer.pendingSend").to_string() } else { cadrega_i18n::tf("shell.composer.pendingOnComputer", &[("computer", &(computer).to_string())]) })))
                                    .child(words(theme, 14., 20., 400., ink.text).overflow_hidden().child(SharedString::from(text)))
                                    .child(words(theme, 13., 18., 400., ink.text.opacity(0.78)).child(state)),
                            )
                            .child(div().id("at-forget").h(px(28.)).px(px(11.)).flex().items_center().rounded(px(8.)).bg(ink.button.fill.solid()).child(words(theme, 13., 18., 400., ink.text).child(if confirming { cadrega_i18n::t("shell.composer.confirmRestore") } else { cadrega_i18n::t("shell.composer.putBackInComposer") })).on_click(cx.listener(move |view, _, _, cx| {
                                if view.snapshot.sending || view.snapshot.held_sending { return; }
                                if confirm_restore(&mut view.confirm_restore, &forget, unsent, confirming) {
                                    cx.emit(ComposerViewEvent::Intent(ComposerIntent::Forget { id: forget.clone(), restore: true }));
                                }
                                cx.notify();
                            })))
                            .when(recoverable, |d| {
                                d.child(div().id("at-retry").h(px(28.)).px(px(11.)).flex().items_center().rounded(px(8.)).bg(ink.primary.fill.solid()).child(words(theme, 13., 18., 500., ink.primary_ink).child(cadrega_i18n::t("shell.composer.reviewAndSend"))).on_click(cx.listener(move |_, _, _, cx| cx.emit(ComposerViewEvent::Intent(ComposerIntent::Recover(retry.clone()))))))
                            })
                            .into_any_element(),
                    );
                }
                Band::Notice => {
                    let notice = self.snapshot.notice.clone().unwrap_or_default();
                    out.push(
                        at(*r)
                            .flex()
                            .items_center()
                            .gap(px(12.))
                            .px(px(18.))
                            .rounded(px(if self.placement == Placement::Floating { 19. } else { 12. }))
                            .bg(ink.notice_ground)
                            .child(words(theme, 12., 17., 400., ink.notice_ink).flex_1().overflow_hidden().child(SharedString::from(notice)))
                            .when(!self.snapshot.store_ready, |d| d.child(div().id("retry-draft").child(cadrega_i18n::t("common.retry")).on_click(cx.listener(|view, _, _, cx| {
                                cx.emit(ComposerViewEvent::Intent(ComposerIntent::Connect(view.snapshot.generation)));
                            }))))
                            .child(div().id("nt-close").size(px(18.)).flex().items_center().justify_center().child(icon("close").size(px(12.)).color(ink.notice_ink)).on_click(cx.listener(|_, _, _, cx| cx.emit(ComposerViewEvent::DismissNotice))))
                            .into_any_element(),
                    );
                }
            }
        }
        out
    }

    fn draw_queue(&self, r: Rect, cx: &mut Context<Self>) -> AnyElement {
        let theme = &self.theme;
        let ink = &theme.composer;
        let rows: Vec<_> = self.snapshot.visible_queue().collect();
        let steer = self.snapshot.footer.running;
        let chip = |id: (&'static str, usize), label: String, glyph: Option<&'static str>| {
            div().id(id).h(px(30.)).px(px(10.)).flex().items_center().gap(px(6.)).rounded(px(8.)).bg(ink.queue_chip).hover(|d| d.bg(ink.queue_chip_hover)).children(glyph.map(|g| icon(g).size(px(16.)).color(ink.queue_text))).child(words(theme, 14., 19.6, 400., ink.queue_text).child(SharedString::from(label)))
        };
        let mut list = div().flex().flex_col().gap(px(5.));
        if !self.queue_folded {
            let editing = self.snapshot.editing.is_some();
            for (i, q) in rows.iter().enumerate() {
                let (edit, send, remove) = (q.id.clone(), (q.id.clone(), q.revision), (q.id.clone(), q.revision));
                let uncertain = q.state == "uncertain";
                let sending = q.state == "sending";
                let same_target = q.selection.as_ref().is_none_or(|sel| self.snapshot.footer.same_target(sel));
                let can_interrupt_send = steer
                    && !self.snapshot.footer.can_steer
                    && self.snapshot.footer.can_interrupt_and_send
                    && same_target;
                let send_label = if sending {
                    cadrega_i18n::t("shell.composer.sending").to_string()
                } else if uncertain {
                    cadrega_i18n::t("common.retry").into()
                } else if can_interrupt_send {
                    cadrega_i18n::t("shell.composer.interruptAndSend").into()
                } else if steer {
                    cadrega_i18n::t("shell.composer.steer").into()
                } else {
                    cadrega_i18n::t("shell.composer.send").into()
                };
                let mode = if can_interrupt_send {
                    SendMode::InterruptAndSend
                } else if steer {
                    SendMode::Steer
                } else {
                    SendMode::NextTurn
                };
                // SteeringQueue.tsx `blocked`: being sent, or a turn runs that takes no message
                // now (cannot steer or interrupt-and-send, or runs on another provider/account).
                let blocked = sending
                    || (steer && !can_interrupt_send && (!self.snapshot.footer.can_steer || !same_target));
                let expected_run_id = steer
                    .then(|| self.snapshot.footer.run.clone())
                    .flatten();
                let theme_send_tip = theme.clone();
                // A row being sent stops THAT admission, as it was drawn (stopSubject.ts
                // `admissionTarget`): only while the footer's Stop names it.
                let admission = self.snapshot.footer.stop.clone().filter(|stop| sending && serde_json::json!(stop)["queueId"].as_str() == Some(q.id.as_str()));
                // What it says: its words, or its first file's name.
                let words_ = if q.text.trim().is_empty() { q.attachments.first().map(|a| a.name.clone()).unwrap_or_default() } else { q.text.split_whitespace().collect::<Vec<_>>().join(" ") };
                // Edited in the composer: not while it is sent, unconfirmed, or another is edited.
                let editable = !sending && !uncertain && !editing;
                list = list.child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(4.))
                        .min_h(px(40.))
                        .py(px(5.))
                        .pl(px(10.))
                        .pr(px(5.))
                        .rounded(px(8.))
                        .bg(ink.queue_row)
                        .child(words(theme, 15., 21., 400., ink.queue_text).flex_1().overflow_hidden().child(SharedString::from(words_)))
                        .children((!q.attachments.is_empty()).then(|| div().flex().items_center().gap(px(3.)).child(icon("file").size(px(13.)).color(ink.band_ink)).child(words(theme, 12., 16., 400., ink.band_ink).child(SharedString::from(q.attachments.len().to_string())))))
                        .children(q.error.clone().map(|e| words(theme, 12., 16., 400., ink.queue_error).child(SharedString::from(e))))
                        .child(
                            chip(("q-send", i), send_label, None)
                                .debug_selector(move || format!("q-send-{i}"))
                                .ml(px(6.))
                                .opacity(if blocked { 0.45 } else { 1. })
                                .when(can_interrupt_send && !blocked, |d| {
                                    d.tooltip(move |window, cx| {
                                        tip(
                                            cadrega_i18n::t("shell.composer.interruptTheCurrentTurnAnd").into(),
                                            &theme_send_tip,
                                            window,
                                            cx,
                                        )
                                    })
                                })
                                .when(!blocked, |d| {
                                    d.cursor_pointer().on_click(cx.listener(move |_, _, _, cx| {
                                        cx.emit(ComposerViewEvent::Intent(ComposerIntent::SendRow {
                                            id: send.0.clone(),
                                            revision: send.1,
                                            mode,
                                            expected_run_id: expected_run_id.clone(),
                                        }))
                                    }))
                                }),
                        )
                        .children(admission.map(|stop| {
                            let theme_tip = theme.clone();
                            chip(("q-stop", i), cadrega_i18n::t("shell.orchestra.stop").into(), None)
                                .debug_selector(move || format!("q-stop-{i}"))
                                .cursor_pointer()
                                .tooltip(move |window, cx| tip(cadrega_i18n::t("shell.composer.stopSendingThisMessage").into(), &theme_tip, window, cx))
                                .on_click(cx.listener(move |_, _, _, cx| cx.emit(ComposerViewEvent::Intent(ComposerIntent::Stop(stop.clone())))))
                        }))
                        .child(chip(("q-edit", i), cadrega_i18n::t("common.edit").into(), Some("cxPencilSolid")).debug_selector(move || format!("q-edit-{i}")).opacity(if editable { 1. } else { 0.45 }).when(editable, |d| {
                            d.cursor_pointer().on_click(cx.listener(move |_, _, _, cx| cx.emit(ComposerViewEvent::Intent(ComposerIntent::EditRow(edit.clone())))))
                        }))
                        .child(
                            div()
                                .id(("q-remove", i))
                                .debug_selector(move || format!("q-remove-{i}"))
                                .size(px(30.))
                                .flex()
                                .items_center()
                                .justify_center()
                                .rounded(px(8.))
                                .opacity(if sending { 0.45 } else { 1. })
                                .child(icon("cxTrash").size(px(18.)).color(ink.band_ink))
                                .when(!sending, |d| d.cursor_pointer().hover(|d| d.bg(ink.queue_icon_hover)).on_click(cx.listener(move |_, _, _, cx| cx.emit(ComposerViewEvent::Intent(ComposerIntent::RemoveRow { id: remove.0.clone(), revision: remove.1 }))))),
                        ),
                );
            }
        }
        surface(&ink.band, theme.corners)
            .absolute()
            .left(px(r.x))
            .top(px(r.y))
            .w(px(r.w))
            .h(px(r.h))
            .p(px(6.))
            .flex()
            .flex_col()
            .overflow_hidden()
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(12.))
                    .h(px(28.))
                    .pl(px(6.))
                    .pr(px(5.))
                    .pb(px(4.))
                    .child(words(theme, 14., 19.6, 400., ink.band_ink).flex_1().child(SharedString::from(cadrega_i18n::tf("shell.composer.queued", &[("value", &(rows.len()).to_string())]))))
                    .child(div().id("q-fold").size(px(30.)).flex().items_center().justify_center().rounded(px(8.)).hover(|d| d.bg(ink.queue_icon_hover)).child(icon(if self.queue_folded { "down" } else { "close" }).size(px(18.)).color(ink.band_ink)).on_click(cx.listener(|this, _, _, cx| {
                        this.queue_folded = !this.queue_folded;
                        cx.notify();
                    }))),
            )
            .child(list)
            .into_any_element()
    }

    /// Artefatti v3: an attached artifact as a tile of the thing it points to: its cards (a whole
    /// canvas's deck, one card else), each its picture when there is one, the front one a quiet
    /// sketch with the title when there is none (shimmering while it is made), its kind's glyph
    /// in a corner so that it never reads as a plain image, and its × as a file's.
    fn artifact_tile(&self, a: &cadrega_core_client::ArtifactRef, i: usize, r: Rect, narrow: bool, cx: &mut Context<Self>) -> AnyElement {
        use crate::artifact_thumbs as thumbs;
        let theme = &self.theme;
        let ink = &theme.composer;
        let thumb = thumbs::known(cx, a, self.appearance());
        let n = thumbs::deck(a, thumb.as_ref());
        let paths = thumbs::card_paths(a, thumb.as_ref());
        let boxes = thumbs::cards(n, (0., 0., r.w, r.h));
        // Shimmering only while more is to come: after the last ask, the quiet sketch.
        let making = thumbs::making(cx, a, self.appearance());
        let key = a.key();
        let mut tile = at(r).id(("artifact-tile", i)).debug_selector(move || format!("artifact-tile-{key}")).group("artifact-tile");
        let front = boxes.len() - 1;
        for (k, ((x, y, w, h), path)) in boxes.into_iter().zip(paths).enumerate() {
            let picture = path.as_deref().and_then(|p| thumbs::picture(cx, p));
            let card = div().absolute().left(px(x)).top(px(y)).w(px(w)).h(px(h)).rounded(px(8.)).border_1().border_color(ink.preview_edge).bg(ink.preview_ground).overflow_hidden();
            let card = match picture {
                Some(p) => card.child(gpui::img(gpui::ImageSource::Render(p)).size_full().rounded(px(7.)).object_fit(gpui::ObjectFit::Cover)),
                // The front card's sketch: the title, a sheet's for a page.
                None if k == front => card
                    .flex()
                    .flex_col()
                    .justify_end()
                    .px(px(8.))
                    .pb(px(7.))
                    .when(matches!(a, cadrega_core_client::ArtifactRef::Page(_)), |d| d.justify_start().pt(px(8.)))
                    .child(words(theme, 11., 14., 500., ink.file_meta).whitespace_normal().line_clamp(3).child(SharedString::from(crate::artifact_thumbs::label(a))))
                    .when(making && !matches!(a, cadrega_core_client::ArtifactRef::Page(_)), |d| d.child(shimmer(ink.light, 8.))),
                None => card,
            };
            tile = tile.child(card);
        }
        // The kind's glyph, on a chip of its own in the front card's corner.
        let (fx, fy, _, fh) = thumbs::cards(n, (0., 0., r.w, r.h))[front];
        tile = tile.child(
            div()
                .absolute()
                .left(px(fx + 5.))
                .top(px(fy + fh - 25.))
                .size(px(20.))
                .rounded(px(6.))
                .border_1()
                .border_color(ink.remove_edge)
                .bg(ink.remove_ground)
                .flex()
                .items_center()
                .justify_center()
                .child(icon(a.glyph()).size(px(12.)).color(ink.text)),
        );
        let always = narrow;
        tile.child(
            div()
                .id(("artifact-x", i))
                .absolute()
                .top(px(-6.))
                .right(px(-6.))
                .size(px(20.))
                .rounded(px(10.))
                .border_1()
                .border_color(ink.remove_edge)
                .bg(ink.remove_ground)
                .flex()
                .items_center()
                .justify_center()
                .occlude()
                .cursor_pointer()
                .opacity(if always { 1. } else { 0. })
                .group_hover("artifact-tile", |d| d.opacity(1.))
                .child(icon("close").size(px(11.)).color(ink.text))
                .on_click(cx.listener(move |_, _, _, cx| cx.emit(ComposerViewEvent::Intent(ComposerIntent::RemoveArtifact(i))))),
        )
        .into_any_element()
    }

    /// The picture each image of the strip draws now, cut to its tile, by its file's token.
    fn strip_tiles(&mut self, layout: &ComposerLayout) -> HashMap<u64, std::sync::Arc<gpui::RenderImage>> {
        let mut tiles = HashMap::new();
        for (chip, r) in &layout.chips {
            let Chip::File(i) = chip else { continue };
            let Some(f) = self.snapshot.draft.files.get(*i).filter(|f| f.pictured()) else { continue };
            // The frame's inside: its box less the 1 px edge all round.
            if let Some(picture) = self.previews.tile(f, r.w - 2., r.h - 2.) {
                tiles.insert(f.token, picture);
            }
        }
        tiles
    }

    fn draw_strip(&self, layout: &ComposerLayout, tiles: &HashMap<u64, std::sync::Arc<gpui::RenderImage>>, narrow: bool, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let theme = &self.theme;
        let ink = &theme.composer;
        let mut out = Vec::new();
        for (chip, r) in &layout.chips {
            match chip {
                Chip::Chat(i) => {
                    let Some(c) = self.snapshot.draft.chats.get(*i) else { continue };
                    let index = *i;
                    out.push(
                        at(*r)
                            .id(("chat-chip", *i))
                            .group("chat-chip")
                            .flex()
                            .items_center()
                            .gap(px(5.))
                            .child(
                                div()
                                    .id(("chat-chip-x", *i))
                                    .size(px(16.))
                                    .child(div().group_hover("chat-chip", |d| d.opacity(0.)).child(icon("chatBubble").size(px(16.)).color(ink.mention)))
                                    .child(div().absolute().inset_0().opacity(0.).group_hover("chat-chip", |d| d.opacity(1.)).child(icon("close").size(px(16.)).color(ink.mention)))
                                    .on_click(cx.listener(move |_, _, _, cx| cx.emit(ComposerViewEvent::Intent(ComposerIntent::RemoveReference(index))))),
                            )
                            .child(words(theme, 15., 30., 400., ink.mention).overflow_hidden().child(SharedString::from(super::picker::mention::label(c))))
                            .into_any_element(),
                    );
                }
                Chip::ArtifactTile(i) => {
                    let Some(a) = self.snapshot.draft.artifacts.get(*i) else { continue };
                    out.push(self.artifact_tile(a, *i, *r, narrow, cx));
                }
                // An artifact (Artefatti v3), as an attached chat: its kind's glyph turning into ×
                // under the pointer, its words cut to the chip (ArtifactMention.tsx).
                Chip::Artifact(i) => {
                    let Some(a) = self.snapshot.draft.artifacts.get(*i) else { continue };
                    let index = *i;
                    let key = a.key();
                    out.push(
                        at(*r)
                            .id(("artifact-chip", *i))
                            .debug_selector(move || format!("artifact-chip-{key}"))
                            .group("artifact-chip")
                            .flex()
                            .items_center()
                            .gap(px(5.))
                            .child(
                                div()
                                    .id(("artifact-chip-x", *i))
                                    .flex_none()
                                    .size(px(16.))
                                    .child(div().group_hover("artifact-chip", |d| d.opacity(0.)).child(icon(a.glyph()).size(px(16.)).color(ink.mention)))
                                    .child(div().absolute().inset_0().opacity(0.).group_hover("artifact-chip", |d| d.opacity(1.)).child(icon("close").size(px(16.)).color(ink.mention)))
                                    .on_click(cx.listener(move |_, _, _, cx| cx.emit(ComposerViewEvent::Intent(ComposerIntent::RemoveArtifact(index))))),
                            )
                            .child(words(theme, 15., 30., 400., ink.mention).min_w_0().overflow_hidden().text_ellipsis().child(SharedString::from(crate::artifact_thumbs::label(a))))
                            .into_any_element(),
                    );
                }
                Chip::File(i) => {
                    let Some(f) = self.snapshot.draft.files.get(*i) else { continue };
                    let token = f.token;
                    use super::attach::AttachmentState::*;
                    let (meta, loading, error) = match &f.state {
                        Uploading => (cadrega_i18n::t("shell.composer.adding").to_string(), true, None),
                        Ready(a) => (format!("{} · {}", a.name.rsplit_once('.').map_or("FILE".into(), |(_, e)| e.to_ascii_uppercase()), size_words(a.size)), false, None),
                        Error(e) => (e.clone(), false, Some(e.clone())),
                        Removed => continue,
                    };
                    let body: AnyElement = if f.pictured() {
                        // `.attachment-preview`: the picture covering its frame inside the 1 px
                        // edge; its icon only while it is read, or when it is no picture.
                        let frame = div().size_full().rounded(px(8.)).border_1().border_color(ink.preview_edge).bg(ink.preview_ground).overflow_hidden();
                        let frame = match tiles.get(&token) {
                            Some(picture) => frame.child(gpui::img(gpui::ImageSource::Render(picture.clone())).size_full().rounded(px(7.)).object_fit(gpui::ObjectFit::Cover)),
                            None => frame.flex().items_center().justify_center().child(icon("image").size(px(24.)).color(ink.file_icon)),
                        };
                        // Stored: a press opens the viewer among the draft's pictures.
                        let opens = f.viewable().is_some() && !self.paired();
                        div()
                            .id(("file-tile", *i))
                            .debug_selector(move || format!("file-tile-{token}"))
                            .size_full()
                            .when(opens, |d| d.cursor_pointer().on_click(cx.listener(move |this, _, _, cx| this.open_image(token, cx))))
                            .child(frame)
                            // Its upload under way: a veil in the frame's ground and the pass of
                            // light of `.attachment-card.is-loading`, the picture readable under.
                            .when(loading, |d| d.child(div().absolute().inset_0().rounded(px(8.)).bg(ink.preview_ground.opacity(0.42))).child(shimmer(ink.light, 8.)))
                            .into_any_element()
                    } else {
                        surface(&ink.file, theme.corners)
                            .size_full()
                            .flex()
                            .items_center()
                            .gap(px(10.))
                            .px(px(12.))
                            .py(px(10.))
                            .child(icon("file").size(px(24.)).color(if error.is_some() { ink.ring_full } else { ink.file_icon }))
                            .child(div().flex().flex_col().overflow_hidden().child(words(theme, 14., 20., 400., ink.text).overflow_hidden().child(SharedString::from(f.name.clone()))).child(words(theme, 12., 16., 400., if error.is_some() { ink.ring_full } else { ink.file_meta }).child(SharedString::from(meta))))
                            .when(loading, |d| d.child(shimmer(ink.light, 8.)))
                            .into_any_element()
                    };
                    // `@media (max-width: 760px) { .attachment-remove { opacity: 1 } }`.
                    let always = narrow;
                    out.push(
                        at(*r)
                            .id(("file-chip", *i))
                            .group("file-chip")
                            .child(body)
                            .child(
                                div()
                                    .id(("file-x", *i))
                                    .debug_selector(move || format!("file-x-{token}"))
                                    .absolute()
                                    .top(px(-6.))
                                    .right(px(-6.))
                                    .size(px(20.))
                                    .rounded(px(10.))
                                    .border_1()
                                    .border_color(ink.remove_edge)
                                    .bg(ink.remove_ground)
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    // Over the picture's corner: the press is its own, never the viewer's.
                                    .occlude()
                                    .cursor_pointer()
                                    .opacity(if always { 1. } else { 0. })
                                    .group_hover("file-chip", |d| d.opacity(1.))
                                    .child(icon("close").size(px(11.)).color(ink.text))
                                    .on_click(cx.listener(move |_, _, _, cx| cx.emit(ComposerViewEvent::Intent(ComposerIntent::RemoveFile(token))))),
                            )
                            .into_any_element(),
                    );
                }
            }
        }
        out
    }

    pub(super) fn invite(&self, cx: &mut Context<Self>) {
        if self.paired() || self.passive || self.placement == Placement::Floating { return; }
        cx.emit(ComposerViewEvent::OpenOnboarding { provider: None });
    }

    fn draw_invitation(&self, invitation: &super::layout::Invitation, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let theme = &self.theme;
        let ink = &theme.composer;
        let mut pearl = ink.primary.clone();
        pearl.radius = invitation.connect.h / 2.;
        let content = div().relative().w_full().h(px(invitation.content_height))
            .child(at(invitation.illustration).debug_selector(|| "invite-illustration".into())
                .child(gpui::img(invitation_image(theme)).size_full().object_fit(gpui::ObjectFit::Contain)))
            .child(at(invitation.title).child(prose(theme, 22., 28., 400., theme.text).text_center().child(cadrega_i18n::t("shell.composer.zeroTitle"))))
            .child(at(invitation.subtitle).child(prose(theme, 14.5, 21., 400., theme.muted).text_center().line_clamp(2).child(cadrega_i18n::t("shell.composer.zeroSubtitle"))))
            .child(at(invitation.connect).id("connect").debug_selector(|| "invite-connect".into())
                .flex().items_center().justify_center().gap(px(10.)).cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| this.invite(cx)))
                .hover(|d| d.opacity(0.86)).child(painted(pearl, theme.corners))
                .child(words(theme, 14., 20., 500., ink.primary_ink).truncate().child(cadrega_i18n::t("shell.composer.zeroConnect")))
                .child(icon("forward").size(px(16.)).color(ink.primary_ink)));
        div().id("invite").absolute().top_0().w_full().h(px(invitation.height))
            .overflow_y_scroll().track_scroll(&self.invitation_scroll).child(content)
    }

    fn draw_tray(&self, layout: &ComposerLayout, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (rect, items) = layout.tray.as_ref()?;
        let theme = &self.theme;
        let ink = &theme.composer;
        let spec = self.tray.clone()?;
        let floating = self.placement == Placement::Floating;
        // `border-radius: 19px 19px 0 0` and its ring (`--s-frame-ringed`, outside the box): cut
        // only at its foot (surfaces.css: `clip-path: inset(-2px -2px 0 -2px)`), never at its
        // sides and top, where a cut ring left only its arcs at the corners, a smear. On the
        // page its foot runs on behind the card, which hides its lower corners: drawn at its own
        // height, its gradient spans what CSS spans. On the floating card it stops square at the
        // card's edge: drawn 19 px longer under the cut, its gradient laid over what shows.
        const RING: f32 = 2.;
        let clip = Rect { x: rect.x - RING, y: rect.y - RING, w: rect.w + 2. * RING, h: rect.h + RING };
        let mut surface = ink.tray.clone();
        let longer = if floating { surface.radius.max(0.) } else { 0. };
        surface.fill = stretched(&surface.fill, rect.h, rect.h + longer);
        let mut el = at(clip)
            .id("tray-drag")
            .overflow_hidden()
            .when(floating, |d| {
                d.cursor(CursorStyle::OpenHand).on_mouse_down(
                    MouseButton::Left,
                    cx.listener(|_, e: &MouseDownEvent, _, cx| {
                        cx.stop_propagation();
                        cx.emit(ComposerViewEvent::FloatingDrag { x: f32::from(e.position.x), y: f32::from(e.position.y) });
                    }),
                )
            })
            .child(div().absolute().left(px(RING)).top(px(RING)).w(px(rect.w)).h(px(rect.h + longer)).child(painted(surface, theme.corners)));
        let metrics = TextMetrics::from_window(window, theme.font);
        // A chip says what it is for under the pointer; never while a popover is open over the footer.
        let quiet = self.popovers.open.is_some();
        for (item, r) in items {
            let item = *item;
            let local = Rect { x: r.x - clip.x, y: r.y - clip.y, ..*r };
            let open = self.popovers.is_open(item.popover());
            let tip_theme = theme.clone();
            let said = |d: Stateful<Div>, says: Option<String>| d.when_some(says.filter(|_| !quiet), move |d, says| d.tooltip(move |window, cx| tip(SharedString::from(says.clone()), &tip_theme, window, cx)));
            let press = cx.listener(move |this: &mut ComposerView, _: &gpui::ClickEvent, window, cx| this.tray_press(item, window, cx));
            let chip = at(local).id(("tray", item as usize)).debug_selector(move || format!("tray-{item:?}")).flex().items_center().overflow_hidden().rounded(px(15.5)).cursor_pointer();
            // «•••» at rest: a round button, its three dots alone.
            if item == TrayItem::More && spec.worktree.is_none() {
                let says = match &spec.branch {
                    Some(branch) => format!("{} · {branch}", tray::MoreMenuState::heading_label()),
                    None => tray::MoreMenuState::heading_label().to_string(),
                };
                el = el.child(
                    said(chip.justify_center().when(open, |d| d.bg(ink.tray_hover)).hover(|d| d.bg(ink.tray_hover)), Some(says))
                        .child(icon("more").size(px(18.)).color(ink.tray_ink))
                        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                        .on_click(press),
                );
                continue;
            }
            // The sidebar's own folder for the project, Codex's glyph for where the chat runs,
            // the fork for a worktree armed, each in the box that gives it the folder's ink (16,
            // 16, 17); the stash's is the chip's own icon at 16.
            let (glyph, label, content, says) = match item {
                TrayItem::Machine => {
                    let label = spec.machine.clone().unwrap_or_default();
                    let content = super::layout::tray_chip_content(item, &label, &metrics);
                    ("inline/ctx/local", label, content, None)
                }
                TrayItem::Project => {
                    let says = spec.project.is_none().then(|| cadrega_i18n::t("shell.composer.selectAProjectForThis").to_string());
                    ("sidebar/folderClosed", spec.project_label(), super::layout::tray_project_content(&spec, &metrics), says)
                }
                TrayItem::More => {
                    // With the branch it starts from while the row gave it the room for it whole.
                    let full = spec.more_label(true).unwrap_or_default();
                    let label = if r.w + 0.5 >= super::layout::tray_chip_natural(item, &full, &metrics) { full } else { spec.more_label(false).unwrap_or_default() };
                    let content = super::layout::tray_chip_content(item, &label, &metrics);
                    let from = spec.worktree.as_ref().and_then(|w| w.base.clone()).or(spec.branch.clone());
                    let says = match from {
                        Some(branch) => cadrega_i18n::tf("shell.composer.newWorktreeFromBranch", &[("branch", &(branch).to_string())]),
                        None => cadrega_i18n::t("shell.composer.aNewWorktreeWillBe").to_string(),
                    };
                    ("fork", label, content, Some(says))
                }
                // The Notes' chip says how many (StashPanel.tsx `StashPill`), as the pill's segment does in a chat.
                TrayItem::Stash => {
                    let count = self.snapshot.stash.as_ref().map_or(0, |s| s.entries.len());
                    let label = count.to_string();
                    let content = super::layout::tray_chip_content(item, &label, &metrics);
                    ("stash", label, content, Some(stash::count_words(count)))
                }
            };
            let size = super::layout::tray_icon(item);
            // `.cb-label { min-width: 0; text-overflow: ellipsis }`: cut only where the row
            // shrank the chip (or its 300 px), never where it has its own width.
            let shrunk = r.w + 0.5 < content;
            // No project yet: said dimmer than a project's name, as something still to choose.
            let color = if item == TrayItem::Project && spec.project.is_none() { ink.tray_ink.opacity(0.55) } else { ink.tray_ink };
            let label_el = words(theme, 15., 31., 400., color).min_w_0().overflow_hidden().child(SharedString::from(label));
            // The project's «×»: in its own room at the chip's end, under the pointer.
            let clear = if item == TrayItem::Project { super::layout::tray_project_clear(&spec, *r) } else { None };
            let armed = item == TrayItem::More;
            let mut chip = said(chip, says)
                .gap(px(if item == TrayItem::Stash { 8. } else { 9.5 }))
                .pl(px(10.5))
                .pr(px(match clear {
                    Some(c) => r.x + r.w - c.x + 2.,
                    None => 10.,
                }))
                .when(open || armed, |d| d.bg(ink.tray_hover))
                // A worktree armed: said by a pill that stays lit, ringed, until it is put away.
                .when(armed, |d| d.border_1().border_color(ink.tray_ink.opacity(0.16)))
                .hover(|d| d.bg(ink.tray_hover))
                .child(div().flex_none().child(icon(glyph).size(px(size)).color(color)))
                .child(if shrunk { label_el.truncate() } else { label_el })
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .on_click(press);
            if item == TrayItem::Project {
                chip = chip.on_hover(cx.listener(|this, hovered: &bool, _, cx| {
                    if this.project_hover != *hovered {
                        this.project_hover = *hovered;
                        cx.notify();
                    }
                }));
            }
            if let Some(c) = clear.filter(|_| self.project_hover) {
                let tip_theme = theme.clone();
                chip = chip.child(
                    div()
                        .id("tray-project-clear")
                        .debug_selector(|| "tray-Project-clear".into())
                        .absolute()
                        .left(px(c.x - r.x))
                        .top(px(c.y - r.y))
                        .size(px(c.w))
                        .flex()
                        .items_center()
                        .justify_center()
                        .rounded(px(c.w / 2.))
                        .cursor_pointer()
                        .hover(|d| d.bg(ink.tray_ink.opacity(0.14)))
                        .tooltip(move |window, cx| tip(SharedString::from(tray::ProjectMenuState::projectless_label()), &tip_theme, window, cx))
                        .child(icon("close").size(px(11.)).color(ink.tray_ink.opacity(0.82)))
                        // Its own press: the chip under it opens nothing.
                        .on_click(cx.listener(|this, _, _, cx| {
                            cx.stop_propagation();
                            this.clear_project(cx);
                        })),
                );
            }
            el = el.child(chip);
        }
        Some(el.into_any_element())
    }

    /// A chip of the tray pressed: the Notes are the composer's own; the others ask the window
    /// for their popover, or put away the one they opened.
    pub(crate) fn tray_press(&mut self, item: TrayItem, window: &mut Window, cx: &mut Context<Self>) {
        if item == TrayItem::Stash {
            self.toggle(PopoverKind::Stash, window, cx);
        } else if self.popovers.is_open(item.popover()) {
            self.close_popover(cx);
        } else {
            cx.emit(ComposerViewEvent::Tray(item));
        }
    }

    /// The project chip's «×»: the chat goes on without a project, at once and with no menu.
    pub(crate) fn clear_project(&mut self, cx: &mut Context<Self>) {
        if self.tray.as_ref().is_some_and(|t| t.project.is_some()) {
            self.close_popover(cx);
            self.project_hover = false;
            cx.emit(ComposerViewEvent::TrayChoice(TrayCommit::Projectless));
            cx.notify();
        }
    }
}

/// A file's size as the strip writes it.
pub fn size_words(bytes: u64) -> String {
    let b = bytes as f64;
    if b < 1024. {
        format!("{bytes} B")
    } else if b < 1024. * 1024. {
        format!("{:.0} KB", b / 1024.)
    } else if b < 1024. * 1024. * 1024. {
        format!("{:.1} MB", b / 1024. / 1024.)
    } else {
        format!("{:.1} GB", b / 1024. / 1024. / 1024.)
    }
}

impl Render for ComposerView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let layout = self.prepared.take().unwrap_or_else(||self.measure_now(window,cx));
        self.layout = Some(layout.clone());
        let mut capsule = None;
        if !self.passive {
            if layout.height != self.last_height {
                self.last_height = layout.height;
                let h = layout.height;
                cx.defer_in(window, move |_, _, cx| cx.emit(ComposerViewEvent::Height(h)));
            }
            if self.popovers.open.is_some() {
                self.place_open(window, cx);
            }
            if self.popovers.card.is_some() {
                self.follow_card(window, cx);
            }
            // The capsule's closing beat is over: the microphone is back where it was.
            if self.closing.is_some_and(|(at, _)| at.elapsed() >= dictation_ui::CLOSING) {
                self.closing = None;
                self.cached_measurement = None;
                cx.notify();
            }
            capsule = self.capsule();
            // What moves by itself keeps the frames coming: the capsule's bars and spinner, a Stop
            // under way. A call connecting moves nothing here (its pill is the call layer's).
            let stopping = layout.send == SendAction::Stop && self.stopping();
            if capsule.as_ref().is_some_and(Capsule::animated) || stopping {
                window.request_animation_frame();
            }
            // What moves slowly, and may for minutes, is redrawn on a clock of its own, never at
            // the window's rate: a Bot's line (its pass of light, a dozen times a second) and the
            // pass of light over a file that uploads (thirty).
            let working = self.chat.working().is_some() && !self.chat.waiting;
            let uploading = !layout.chips.is_empty() && self.snapshot.draft.files.iter().any(|f| f.state == super::attach::AttachmentState::Uploading);
            let ticking = self.chat.goal.as_ref().is_some_and(|g| g.status == cadrega_core_client::ConversationGoalStatus::Active);
            if (working || uploading || ticking) && !self.working_tick {
                self.working_tick = true;
                // A window at the back keeps them moving, slowly (a few frames a second, not the
                // whole window at 30 Hz behind the person's back); in front again, its first frame
                // is back at their own rate.
                let wait = std::time::Duration::from_millis(if !working && !uploading {
                    1000
                } else if !window.is_window_active() {
                    BACKGROUND_TICK_MS
                } else if uploading {
                    33
                } else {
                    80
                });
                cx.spawn(async move |this, cx| {
                    cx.background_executor().timer(wait).await;
                    let _ = this.update(cx, |this, cx| {
                        this.working_tick = false;
                        cx.notify();
                    });
                })
                .detach();
            }
        }
        let theme = self.theme.clone();
        let ink = &theme.composer;
        let compact = layout.mode == FrameMode::Compact;
        let focused = !self.passive && self.editor.read(cx).focus_handle(cx).contains_focused(window, cx);
        let origin = self.origin.clone();
        // Where the footer is painted: when it moved under an open popover (a band above it,
        // the window resized, the floating card dragged), the next frame places it again.
        let me = cx.entity_id();
        let following = self.popovers.open.is_some();
        #[cfg(test)]
        let painted_bounds = self.painted_bounds.clone();

        let mut root = div()
            .id("composer")
            .relative()
            .w(px(layout.width))
            .h(px(layout.height))
            .child(
                canvas(
                    move |b: Bounds<Pixels>, _, cx| {
                        let at = (f32::from(b.origin.x), f32::from(b.origin.y));
                        if origin.get() != at {
                            origin.set(at);
                            // A notification while the window draws schedules no frame: after it.
                            if following {
                                cx.defer(move |cx| cx.notify(me));
                            }
                        }
                    },
                    move |_bounds, _, _window, _| {
                        #[cfg(test)]
                        painted_bounds.set((_bounds, _window.content_mask().bounds));
                    },
                )
                .absolute()
                .inset_0(),
            )
            .capture_any_mouse_down(cx.listener(|this, e: &MouseDownEvent, _, cx| {
                let (ox, oy) = this.origin.get();
                this.press_inside(f32::from(e.position.x) - ox, f32::from(e.position.y) - oy, cx);
            }))
            .capture_key_down(cx.listener(|this, e: &KeyDownEvent, window, cx| {
                if this.goal_editor.as_ref().is_some_and(|(field, _)| field.read(cx).focus_handle(cx).is_focused(window)) {
                    if e.keystroke.key == "enter" && e.keystroke.modifiers.platform {
                        this.close_goal(true, window, cx);
                        cx.stop_propagation();
                    }
                    return;
                }
                if this.capture_picker_key(&e.keystroke, window, cx) {
                    cx.stop_propagation();
                    return;
                }
                if this.card_key(&e.keystroke, e.is_held, window, cx) {
                    cx.stop_propagation();
                }
            }));
        if let Some(invitation) = &layout.invitation {
            root = root.child(self.draw_invitation(invitation, cx));
        }
        root = root.children(self.draw_bands(&layout, window, cx));
        if let Some(tray) = self.draw_tray(&layout, window, cx) {
            root = root.child(tray);
        }
        // The card: its surface (the floating chat's card draws its own), the focus on its edge.
        if layout.surface {
            let mut card = ink.card.clone();
            card.radius = ink.radius(compact);
            if focused && let Some((w, _)) = card.border {
                card.border = Some((w, ink.card_focus));
            }
            root = root.child(at(layout.card).child(painted(card, theme.corners)));
        }
        // The strip: its pictures cut to their tiles, and what the draft let go freed in this
        // window (GPUI keeps a picture's texture until told).
        let tiles = self.strip_tiles(&layout);
        self.free_pictures(window, cx);
        let narrow = f32::from(window.viewport_size().width) <= 760.;
        // The tiles in sight: asked once each, their pictures read once known.
        if self.artifact_tiles(cx) && !self.snapshot.draft.artifacts.is_empty() {
            crate::artifact_thumbs::want(cx, self.snapshot.draft.artifacts.clone(), self.appearance());
        }
        root = root.children(self.draw_strip(&layout, &tiles, narrow, cx));
        // The field: a press on its padding brings the keyboard and the caret to the text; the
        // text's box is clipped to the field, a draft taller than it scrolling inside.
        root = root.child(at(layout.field).id("cmp-field").cursor(gpui::CursorStyle::IBeam).on_mouse_down(MouseButton::Left, cx.listener(|this, e: &MouseDownEvent, window, cx| {
            this.card_keys = None;
            this.editor.update(cx, |ed, cx| ed.press(e.position, window, cx));
        })));
        root = root.child(at(layout.editor).overflow_hidden().child(self.editor.clone()));
        // The joined pill: one surface, a groove before every segment after the first, each
        // segment's light under the pointer in its own shape.
        let joined: Vec<Control> = layout.pill.as_ref().map(|p| p.segments.iter().map(|s| s.0).collect()).unwrap_or_default();
        if let Some(pill) = &layout.pill {
            root = root.child(at(pill.rect).child(painted(ink.run.clone(), theme.corners)));
            let n = pill.segments.len();
            for (i, (control, r)) in pill.segments.iter().enumerate() {
                if self.lit(*control) {
                    let seg = at(*r).bg(fill_of(&ink.run_hover));
                    // A capsule's end is half its height (`R = h / 2`), whatever the segment's.
                    let end = px(r.h / 2.);
                    let seg = if n == 1 { seg.rounded(end) } else if i == 0 { seg.rounded_l(end) } else if i + 1 == n { seg.rounded_r(end) } else { seg };
                    root = root.child(seg);
                }
                if i > 0 {
                    root = root.child(div().absolute().left(px(r.x)).top(px(r.y)).w(px(1.)).h(px(r.h)).bg(ink.divider)).child(div().absolute().left(px(r.x + 1.)).top(px(r.y)).w(px(1.)).h(px(r.h)).bg(ink.divider_light));
                }
            }
        }
        for (control, r) in layout.controls.clone() {
            let seat = joined.contains(&control);
            let el = match control {
                Control::Field => continue,
                Control::Attach => {
                    let mut ground = ink.button.clone();
                    if self.hover == Some(Control::Attach) {
                        ground.fill = ink.button_hover.clone();
                    }
                    self.target("cmp-attach", Control::Attach, r, Some(cadrega_i18n::t("shell.composer.addContext").into()), None, cx)
                        .flex()
                        .items_center()
                        .justify_center()
                        .child(painted(ground, theme.corners))
                        .child(icon("plus").size(px(20.)).color(ink.button_ink))
                        .into_any_element()
                }
                Control::Plan | Control::Goal => {
                    let mode = control.mode().unwrap();
                    let color = ink.button_ink;
                    let id = if mode == TurnMode::Plan { "cmp-plan" } else { "cmp-goal" };
                    let tip = if mode == TurnMode::Plan { cadrega_i18n::t("composer.commands.planTip") } else { cadrega_i18n::t("composer.commands.goalTip") };
                    self.target(id, control, r, Some(tip.into()), None, cx)
                        // «Piano», «Obiettivo»: a capsule, its ends half its height (`R = h / 2`).
                        .flex().items_center().justify_center().gap(px(5.)).rounded(px(r.h / 2.))
                        .bg(color.opacity(if self.lit(control) { 0.14 } else { 0.065 }))
                        .border_1().border_color(color.opacity(0.08))
                        .child(icon(commands::glyph(mode)).size(px(16.)).color(color))
                        .when(r.w > 30., |d| d.child(words(&theme,14.,19.,500.,color).child(commands::label(mode))))
                        .into_any_element()
                }
                Control::Ring => self.draw_ring(r, seat, cx),
                Control::Model => self.draw_model(&layout, r, seat, cx),
                Control::Permission => self.draw_permission(&layout, r, seat, cx),
                Control::Stash => self.draw_stash(r, seat, self.snapshot.stash.as_ref().map_or(0, |s| s.entries.len()), cx),
                Control::Mic => {
                    // `.dictation-button`: live where a dictation can start; where it cannot,
                    // dimmed (`:disabled { opacity: .4 }`) and saying why under the pointer.
                    let ready = self.dictation_ready() && !self.snapshot.sending;
                    let lit = ready && self.hover == Some(Control::Mic);
                    // Voce & Chiamate 3.5: beside the call's round, the dictation is a round of its
                    // own, neutral, as the «+» is (Grok's two separate buttons).
                    let round = layout.send == SendAction::Voice;
                    let el = self.target("cmp-mic", Control::Mic, r, Some(self.dictation_title()), None, cx)
                        .debug_selector(|| "cmp-mic".into())
                        .flex()
                        .items_center()
                        .justify_center()
                        .opacity(if ready { 1. } else { 0.4 });
                    if round {
                        let mut ground = ink.button.clone();
                        if lit {
                            ground.fill = ink.button_hover.clone();
                        }
                        el.child(painted(ground, theme.corners)).child(icon("mic").size(px(18.)).color(ink.button_ink)).into_any_element()
                    } else {
                        el.rounded(px(6.))
                            .when(lit, |d| d.bg(ink.mic_ground))
                            .child(icon("mic").size(px(18.)).color(if lit { ink.mic_hover } else { ink.mic }))
                            .into_any_element()
                    }
                }
                Control::Capsule => {
                    let Some(capsule) = &capsule else { continue };
                    let view = cx.weak_entity();
                    let act = Rc::new(move |action: CapsuleAction, _: &mut Window, cx: &mut App| {
                        let _ = view.update(cx, |_, cx| cx.emit(ComposerViewEvent::Dictation(action)));
                    });
                    let metrics = TextMetrics::from_window(window, theme.font);
                    dictation_ui::element(capsule, r, CapsuleDraw { theme: &theme, metrics: &metrics, bars: self.bars.clone(), watch: self.dictation.clone(), act })
                }
                Control::Call => self.draw_call(r),
                Control::Send => self.draw_send(&layout, r, cx),
            };
            root = root.child(el);
        }
        root
    }
}

fn definitely_unsent(held: &serde_json::Value) -> bool {
    let state = &held["state"];
    state["kind"] == "notStarted" || (state["kind"] == "unknown" && state["received"] == "no")
}

fn confirm_restore(pending: &mut Option<String>, id: &str, unsent: bool, warning_visible: bool) -> bool {
    if unsent || (warning_visible && pending.as_deref() == Some(id)) {
        *pending = None;
        true
    } else {
        *pending = Some(id.to_owned());
        false
    }
}

#[test]
fn uncertain_restore_requires_two_gestures_for_the_same_attempt() {
    use serde_json::json;
    for state in [json!(null), json!({"kind":"sending"}), json!({"kind":"unknown","received":"unknown"}), json!({"kind":"uncertain"})] {
        assert!(!definitely_unsent(&json!({"state":state})));
    }
    assert!(definitely_unsent(&json!({"state":{"kind":"unknown","received":"no"}})));
    let mut pending = None;
    assert!(!confirm_restore(&mut pending, "first", false, false));
    assert!(!confirm_restore(&mut pending, "second", false, false));
    assert!(!confirm_restore(&mut pending, "second", false, false));
    assert!(confirm_restore(&mut pending, "second", false, true));
    assert!(pending.is_none());
}
