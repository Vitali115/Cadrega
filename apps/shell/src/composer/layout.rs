//! The composer's one geometry: `measure` lays the footer out from the snapshot, the place it
//! is drawn in and the widths of its words, synchronously and with no loop. Every number is the
//! stylesheet's of `f4a3fe7d0` (design.css `.chat-composer`, runtime.css, the joined run of
//! styles/shapes.css, permissions.css, stash.css, floating-chat.css `.fc-tray`,
//! steering-queue.css), named where it is used. The model button's step is modelFit.ts's
//! (fit.rs): tried from the widest down on the row, reading the room its elastic part keeps.
//!
//! Coordinates are CSS pixels from the footer's top left; the window's zoom is the caller's.
use super::fit::{self, FitStep, MIC_ROOM, ModelFit, ModelParts, PermissionFit, ROW_BREATH, ReserveBounds};
use super::labels;
use super::state::ComposerSnapshot;
use super::text::{TextMetrics, TextSpec};
use crate::motion::Rect;

/// Where the composer is drawn.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Placement {
    /// The chat's column, or the new chat's page.
    Main,
    /// A side chat beside the main one.
    Side,
    /// The floating chat's card (`.fc-card`), whose surface is the card's own.
    Floating,
    /// Another Computer's chat in this window: the column's geometry, its Computer's rules
    /// (no microphone, no stash, a new chat's permissions are that Computer's).
    Paired,
}

/// One line, or the field over its own row of controls.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum FrameMode {
    Compact,
    Expanded,
}

/// What the layout keeps while a picker is open (modelFit.ts `frozen`): the step, the
/// placeholder's reading and the model button's width, so the picker's anchor never moves.
#[derive(Clone, Debug, PartialEq)]
pub struct Frozen {
    pub step: FitStep,
    pub placeholder: String,
    pub model_width: f32,
}

/// What `measure` needs besides the snapshot: the place, the room and the window around it.
#[derive(Clone, Debug, PartialEq)]
pub struct LayoutConstraints {
    pub placement: Placement,
    /// The composer's own width: its card's (`.chat-composer`'s border box).
    pub width: f32,
    /// The inline size of the container its queries read (`.leaf`, `.side-chat`, `.fc-card`).
    pub container_width: f32,
    /// The window's size, for the viewport's media queries.
    pub viewport: (f32, f32),
    /// The height the expanded field's maximum is a share of (the column's, or the surface's).
    pub column_height: f32,
    /// A started chat (`is-followup`); false on the new chat's page and launcher.
    pub started: bool,
    /// A Bot's chat (`simple`): its name, which the placeholder says.
    pub bot: Option<String>,
    /// The style joins the run's controls into one pill (`--s-run: joined`).
    pub joined: bool,
    /// The field's text height at the width this layout gave it last (`ComposerEditor`'s rows ×
    /// line height, without padding); 0 when empty.
    pub field_height: f32,
    /// The picker is open: its step, placeholder and the model's width stay.
    pub frozen: Option<Frozen>,
    /// This Mac's page: it has the microphone (the secondary one comes with the first letter),
    /// whether or not a dictation can start now (Composer.tsx draws it disabled, and says why).
    /// Another Computer's page has none: its voice would be that Computer's.
    pub voice: bool,
    /// A realtime voice can start on this chat (Composer.tsx `realtime`): the empty composer's
    /// round button starts it, and the microphone stands beside it.
    pub realtime: bool,
    /// The dictation capsule shows where the microphone was (dictation_ui.rs): its width.
    pub capsule: Option<f32>,
    /// A dictation records, or its text is on its way: the round button sends it once it is in.
    pub dictating: bool,
    /// The chat's history is still being imported: the field says so (`importPlaceholder`).
    pub importing: bool,
    /// A realtime voice is on this chat (`Conversation.voice`), its call another page's: the
    /// speaker and the microphone of the call stand where the dictation's was, and the round
    /// button ends it.
    pub call: bool,
    /// The chats this chat's agent started still work while its own turn has ended
    /// (`Conversation::chats_at_work`): the round button stops them.
    pub chats_at_work: bool,
    /// What stands above the card besides the snapshot's own bands (ChatColumn.tsx `ChatFooter`).
    pub above: Above,
    /// The chat's model is no longer in its account's catalog («… · non disponibile»).
    pub gone: bool,
    /// The steering queue is folded to its header.
    pub queue_folded: bool,
    /// The new chat's tray: its project's label and where it runs («Locale», a Computer).
    pub tray: Option<TraySpec>,
    /// The account's colour for the model's mark (Settings › Provider), if it has one.
    pub account_preset: Option<String>,
    pub cli_dot: bool,
    pub local_launcher: bool,
    /// Each approval card's height, in the snapshot's order (cards.rs: a questionnaire or a
    /// permission, as tall as what it shows); 119 for one not measured.
    pub approval_heights: Vec<f32>,
    /// On the floating card, the room its title row takes as it opens under what floats above
    /// the card (FloatingChat.tsx: the approvals stand over `.fc-card-wrap`, the row inside the
    /// card, so they go up as it opens): left between those bands and the card's ground.
    pub float_gap: f32,
    /// Artefatti v3: the attached artifacts are drawn as tiles of the things they point to (this
    /// Mac's chat, with its core to ask), with what the core said of each so far, by key; else
    /// (another Computer's chat) as their labels.
    pub artifact_tiles: bool,
    pub artifact_thumbs: std::collections::HashMap<String, cadrega_core_client::artifacts::ArtifactThumb>,
}

/// The lines over the composer that the chat's own row gives: a Bot at work, the chats that ask
/// the person something (one line each), the running turn's changes (their pill's width).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Above {
    pub working: bool,
    pub asks: usize,
    /// Post-Stop paused strip or held unread Orchestra answers (`OrchestraBanner.tsx`).
    pub orchestra_banner: bool,
    pub goal: bool,
    pub editing_goal: bool,
    pub diff: Option<f32>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct TraySpec {
    /// A named folder, a projectless chat, or a choice still pending.
    pub project: Option<String>,
    pub projectless: bool,
    pub machine: Option<String>,
    /// The project's branch where it is known: «•••» says it under the pointer.
    pub branch: Option<String>,
    /// «•••» («Impostazioni aggiuntive») stands after the project: a project of this Mac's.
    /// Without a project there is nothing to set; another Computer's page refuses
    /// `git.checkout` and may not know worktrees yet.
    pub more: bool,
    /// «Nuovo worktree» is armed: «•••» becomes a pill that says so before the message is sent.
    pub worktree: Option<TrayWorktree>,
}

/// The worktree the new chat will be made in, as the tray says it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct TrayWorktree {
    /// The branch it starts from, once one is chosen (else the project's own).
    pub base: Option<String>,
}

impl TraySpec {
    /// The project chip's words.
    pub fn project_label(&self) -> String {
        if self.projectless { return cadrega_i18n::t("shell.panel.noProject").into(); }
        self.project.clone().unwrap_or_else(|| no_project_label().into())
    }

    /// «•••»'s words once a worktree is armed: «Worktree», and the branch it starts from when
    /// one was chosen and `full` (the row has the room).
    pub fn more_label(&self, full: bool) -> Option<String> {
        let worktree = self.worktree.as_ref()?;
        Some(match worktree.base.as_deref().filter(|_| full) {
            Some(base) => format!("{WORKTREE_LABEL} · {base}"),
            None => WORKTREE_LABEL.into(),
        })
    }
}

/// The project chip while no project is chosen, and «•••» with a worktree armed.
pub fn no_project_label() -> &'static str { cadrega_i18n::t("shell.composer.chooseProject") }
pub const WORKTREE_LABEL: &str = "Worktree";

impl Default for LayoutConstraints {
    fn default() -> Self {
        LayoutConstraints {
            placement: Placement::Main,
            width: 760.,
            container_width: 848.,
            viewport: (1440., 900.),
            column_height: 800.,
            started: true,
            bot: None,
            joined: false,
            field_height: 0.,
            frozen: None,
            voice: true,
            realtime: false,
            capsule: None,
            dictating: false,
            importing: false,
            call: false,
            chats_at_work: false,
            above: Above::default(),
            gone: false,
            queue_folded: false,
            tray: None,
            account_preset: None,
            cli_dot: false,
            local_launcher: false,
            approval_heights: Vec::new(),
            float_gap: 0.,
            artifact_tiles: false,
            artifact_thumbs: Default::default(),
        }
    }
}

/// The footer's controls, each a target of its own.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Control {
    Plan,
    Goal,
    Attach,
    Field,
    Ring,
    Model,
    Permission,
    Stash,
    Mic,
    /// The dictation capsule, where the microphone was.
    Capsule,
    /// A call's speaker and microphone (`.voice-controls`), where the dictation's was.
    Call,
    Send,
}

/// What the round button does now (Composer.tsx's `action`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SendAction {
    Send,
    Stop,
    Resume,
    Dictate,
    /// Editing a queued message emptied: ↵ deletes it.
    Delete,
    /// «Avvia chat vocale»: a realtime voice on this chat.
    Voice,
    /// «Ferma e invia»: the dictation ends and its text is sent as soon as it is written.
    Dictating,
    /// «Interrompi chat vocale»: the realtime voice on this chat ends.
    VoiceEnd,
}

/// The bands above the card, in the order ChatColumn.tsx's footer stacks them: a Bot at work,
/// the chats that ask, approvals and questionnaires, the running turn's changes, then the
/// composer's own (the queue, a held send, a notice).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Band {
    Working,
    Asks,
    OrchestraBanner,
    Goal,
    Approval(usize),
    LiveDiff,
    Queue,
    Attempt,
    Notice,
}

/// A chip of the strip over the field: an attached chat, or a file.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Chip {
    Chat(usize),
    /// An artifact attached as a pointer (Artefatti v3), drawn as an attached chat is (another
    /// Computer's chat)…
    Artifact(usize),
    /// …or as a tile of the thing it points to, at the pictures' height (this Mac's).
    ArtifactTile(usize),
    File(usize),
}

/// The tray's chips, in the order they stand: where the chat runs, its project, «•••» (the
/// project's further settings) and, at the right end, the Notes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum TrayItem {
    Machine,
    Project,
    More,
    Stash,
}

impl TrayItem {
    /// The popover a chip opens.
    pub fn popover(self) -> PopoverKind {
        match self {
            TrayItem::Machine => PopoverKind::Machine,
            TrayItem::Project => PopoverKind::Project,
            TrayItem::More => PopoverKind::More,
            TrayItem::Stash => PopoverKind::Stash,
        }
    }
}

/// The popovers the footer anchors.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum PopoverKind {
    Commands,
    Model,
    Permission,
    Context,
    Stash,
    Mention,
    /// The tray's: «Lavora in», «Cerca progetti», «Impostazioni aggiuntive».
    Machine,
    Project,
    More,
    /// The project's branches, beside «Impostazioni aggiuntive» (it hangs from that card, not
    /// from the footer).
    Branches,
}

impl PopoverKind {
    /// The tray chip a popover hangs from.
    pub fn tray_item(self) -> Option<TrayItem> {
        match self {
            PopoverKind::Machine => Some(TrayItem::Machine),
            PopoverKind::Project => Some(TrayItem::Project),
            PopoverKind::More | PopoverKind::Branches => Some(TrayItem::More),
            PopoverKind::Stash => Some(TrayItem::Stash),
            _ => None,
        }
    }
}

/// How a popover stands over its anchor.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Align {
    /// Centred on the anchor (the model picker; the permission's menu over its icon).
    Center,
    /// From the anchor's left edge (the permission's menu from its label).
    Start,
    /// The composer's width from its left edge (Context Usage).
    FitLeft,
    /// The composer's right edge, at most `max` wide (the stash).
    FitRight,
    /// Its right edge on the anchor's, never left of what it fits («Impostazioni aggiuntive»
    /// over the chips before «•••»).
    End,
    /// Over its anchor and held inside what it fits, clear of its top: a confirmation over the
    /// control that asked for it, its edges never past the composer's, never over its rim.
    Within,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Anchor {
    pub kind: PopoverKind,
    /// The control it hangs from.
    pub target: Rect,
    /// The composer (or the tray) its width fits.
    pub fit: Rect,
    pub align: Align,
    /// The popover's own width, before the bounds clamp it.
    pub width: f32,
    /// The gap between the popover and what it stands above.
    pub gap: f32,
    /// Its tallest.
    pub max_height: f32,
}

/// The font sizes this width uses (the container and viewport queries).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Type {
    pub field: f32,
    pub model: f32,
    /// The model's padding sides and gap: `0 6px` and 7, under 760 px of window `0 4px` and 5.
    pub model_pad: f32,
    pub model_gap: f32,
    /// The row's gap (`--cx-gap`).
    pub gap: f32,
    pub line: f32,
}

/// The joined pill: its whole and its segments in order, each with the groove on its left.
#[derive(Clone, Debug, PartialEq)]
pub struct Pill {
    pub rect: Rect,
    pub segments: Vec<(Control, Rect)>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ComposerLayout {
    pub mode: FrameMode,
    pub step: FitStep,
    /// The placeholder's reading the field shows (whole clauses).
    pub placeholder: String,
    pub parts: ModelParts,
    pub tip: String,
    pub send: SendAction,
    pub type_: Type,
    /// The footer's whole height, wrapper's padding included.
    pub height: f32,
    pub width: f32,
    /// The card, and its corners.
    pub card: Rect,
    pub radius: f32,
    /// The card draws its own surface (not in the floating chat's card).
    pub surface: bool,
    pub invitation: Option<Invitation>,
    pub tray: Option<(Rect, Vec<(TrayItem, Rect)>)>,
    pub bands: Vec<(Band, Rect)>,
    pub strip: Option<Rect>,
    pub chips: Vec<(Chip, Rect)>,
    /// The field's box (the textarea's) and its text's box within it (the editor's).
    pub field: Rect,
    pub editor: Rect,
    pub controls: Vec<(Control, Rect)>,
    pub pill: Option<Pill>,
    /// The row of controls of the expanded card, and its spacer (what gives way to the model).
    pub row: Option<Rect>,
    pub spacer: Option<Rect>,
    /// The room the elastic part kept at this step, and what it had to keep.
    pub room: f32,
    pub reserve: f32,
}

// ── The stylesheet's numbers ─────────────────────────────────────────────────────────────

/// `.chat-composer` border (1px) and the compact card's padding (`8px 10px`), its least height.
const BORDER: f32 = 1.;
const COMPACT_PAD_Y: f32 = 8.;
const PAD_X: f32 = 10.;
const COMPACT_MIN: f32 = 52.;
/// The floating card's composer: no border, 51 px.
const FLOATING_MIN: f32 = 51.;
/// Every control of the run is 30 px tall; the ring is 28 on one line.
const CONTROL: f32 = 30.;
const RING_COMPACT: f32 = 28.;
/// The ring stands 4 px before the pill on one line, 2 px before the model on the separate row.
const RING_TO_PILL: f32 = 4.;
const RING_TO_MODEL: f32 = 2.;
/// A segment's least width on the joined row (the ring's, the icons').
const SEGMENT: f32 = 34.;
/// The secondary microphone (`.dictation-button`): 22 × 28.
const MIC_W: f32 = 22.;
/// The field: `padding: 13px 16px 3px`, 12 px on top with attachments; on one line `2px 0`.
const FIELD_TOP: f32 = 13.;
const FIELD_TOP_FILES: f32 = 12.;
const FIELD_BOTTOM: f32 = 3.;
const FIELD_X: f32 = 16.;
const FIELD_MIN: f32 = 78.;
const FIELD_MIN_FILES: f32 = 46.;
const FIELD_CAP: f32 = 288.;
/// The controls' own row.
const ROW_H: f32 = 51.;
/// The model button: its mark, chevron and bolt.
const MARK: f32 = 15.;
const CHEVRON: f32 = 13.;
const BOLT: f32 = 13.;
/// The permission's button: `0 11px 0 9px`, gap 7, an 18 px icon, a 13 px chevron.
const PERM_ICON: f32 = 18.;
/// The stash's pill: `0 11px 0 9px`, gap 6, a 16 px icon and its count.
const STASH_ICON: f32 = 16.;
/// The attachments' strip: `15px 16px 0`, gap 10, at most 192 tall.
const STRIP_TOP: f32 = 15.;
const STRIP_GAP: f32 = 10.;
const STRIP_MAX: f32 = 192.;
/// The tray: 43 px showing, tucked 24 px behind the card, 15 px in from each side.
const TRAY_H: f32 = 43.;
/// Room reserved above the tray when it stands at the top of the footer so its 1 px outer
/// ring (`--s-frame-ringed`, drawn at `rect.y - 1`) stays inside the footer's clip and capture.
const TRAY_TOP_RING: f32 = 2.;
const TRAY_TUCK: f32 = 24.;
const TRAY_INSET: f32 = 15.;
const TRAY_PAD: f32 = 6.;
const TRAY_GAP: f32 = 12.;
const TRAY_CHIP: f32 = 31.;
/// The steering queue: a card of 6 px padding, a 28 px header, rows of 40 five apart, 230 at most.
const QUEUE_PAD: f32 = 6.;
const QUEUE_HEAD: f32 = 28.;
const QUEUE_ROW: f32 = 40.;
const QUEUE_GAP: f32 = 5.;
const QUEUE_MAX: f32 = 230.;
const BAND_GAP: f32 = 10.;
/// `.bot-working { min-height: 76px }`.
pub const WORKING_H: f32 = 76.;
/// `.composer-asks`: a card of 4 px padding inside its 1 px edge, lines of 32 four apart, 8 px
/// under it.
pub const ASK_ROW: f32 = 32.;
const ASK_GAP: f32 = 4.;
const ASKS_PAD: f32 = 4.;
const ASKS_AFTER: f32 = 8.;
/// `.live-diff-pill { min-height: 36px }`, centred, 7 px over the composer.
pub const DIFF_H: f32 = 36.;
const DIFF_AFTER: f32 = 7.;
/// The dictation capsule is 34 px tall; what a line reserves for it (Composer.tsx `capsule ? 150`).
const CAPSULE_H: f32 = 34.;
const CAPSULE_ROOM: f32 = 150.;
/// `.voice-controls`: two 30 px buttons 2 px apart.
const CALL_W: f32 = 62.;
/// A popover's least room (Popover.tsx): under it above its anchor, it opens below.
const MIN_ROOM: f32 = 120.;
/// A confirmation over a composer narrower than itself: never a column too thin to read, while
/// the window has the room; and its tallest, a guard (its height is its words').
const WITHIN_MIN: f32 = 300.;
const CONFIRM_MAX: f32 = 560.;

// ── Widths of the controls ──────────────────────────────────────────────────────────────

/// Where the model button stands, for its padding.
#[derive(Clone, Copy, PartialEq)]
enum ModelSeat {
    /// Alone, or Flat: `0 6px`.
    Own,
    /// The joined pill's first segment on one line: `0 7px 0 9px`; its mark alone 34.
    FirstCompact,
    /// After the permission or the ring on the joined row: `0 9px 0 10px`; its mark alone 34,
    /// or 32 between two segments.
    AfterExpanded { stash_after: bool },
}

fn model_width(parts: &ModelParts, fit: ModelFit, fast: bool, dot: bool, seat: ModelSeat, t: &Type, m: &TextMetrics) -> f32 {
    if fit == ModelFit::Icon {
        return match seat {
            ModelSeat::Own => CONTROL,
            ModelSeat::FirstCompact => SEGMENT,
            ModelSeat::AfterExpanded { stash_after: true } => 32.,
            ModelSeat::AfterExpanded { stash_after: false } => SEGMENT,
        };
    }
    let spec = TextSpec::new(t.model, 400.);
    let em = 0.3 * t.model;
    let mut label = m.width(&parts.name, spec);
    if fit.shows_effort() && !parts.effort.is_empty() {
        label += em + m.width(&parts.effort, spec);
    }
    if fit.shows_account()
        && let Some(account) = parts.account.as_deref().filter(|a| !a.is_empty())
    {
        label += em + m.width("·", spec) + em + m.width(account, spec);
    }
    let (left, right) = match seat {
        ModelSeat::Own => (t.model_pad, t.model_pad),
        ModelSeat::FirstCompact => (9., 7.),
        ModelSeat::AfterExpanded { .. } => (10., 9.),
    };
    let bolt = if fast { t.model_gap + BOLT } else { 0. };
    let hint = if dot { t.model_gap + 6. } else { 0. };
    left + MARK + t.model_gap + label + hint + bolt + t.model_gap + CHEVRON + right
}

fn permission_width(label: &str, labelled: bool, compact: bool, joined: bool, m: &TextMetrics) -> f32 {
    if compact {
        return if joined { 32. } else { CONTROL };
    }
    if !labelled {
        return if joined { SEGMENT } else { CONTROL };
    }
    let right = if joined { 9. } else { 11. };
    9. + PERM_ICON + 7. + m.width(label, TextSpec::new(16., 400.)) + 7. + CHEVRON + right
}

fn stash_width(count: usize, joined: bool, shows_count: bool, m: &TextMetrics) -> f32 {
    let left = if joined { 10. } else { 9. };
    let count = if shows_count { 6. + m.width(&count.to_string(), TextSpec::new(16., 400.)) } else { 0. };
    left + STASH_ICON + count + 11.
}

/// `.cb-chip`: `padding: 0 10px 0 10.5px`, its icon, a 9.5 px gap and its label in 15 px, at
/// most 300 wide (`max-width: 300px`, the label cut with an ellipsis).
const CHIP_PAD: f32 = 10. + 10.5;
const CHIP_GAP: f32 = 9.5;
const CHIP_MAX: f32 = 300.;
/// `.cb-chip.stash-chip`: its 16 px icon, 8 px from its count.
const STASH_CHIP_ICON: f32 = 16.;
const STASH_CHIP_GAP: f32 = 8.;

/// «•••» at rest: a round button as tall as a chip, its three dots alone.
pub const TRAY_MORE: f32 = TRAY_CHIP;
/// The project chip's «×» (shown under the pointer, «Lavora senza progetto»): a 20 px button
/// 2 px after the name and 5 px inside the chip's end. Its room is the chip's own at rest too,
/// so nothing moves when it shows and it never lies over the chip after it.
pub const PROJECT_CLEAR: f32 = 20.;
const PROJECT_CLEAR_GAP: f32 = 2.;
const PROJECT_CLEAR_END: f32 = 5.;
/// What the «×» adds to a project chip's width: its gap and itself, in place of the chip's own
/// 10 px of padding at its end.
const PROJECT_CLEAR_ROOM: f32 = PROJECT_CLEAR_GAP + PROJECT_CLEAR + PROJECT_CLEAR_END - 10.;

/// A tray chip's icon size (contextGlyphs.tsx's boxes: the folder's and the Computer's 16, the
/// fork's 17).
pub fn tray_icon(item: TrayItem) -> f32 {
    match item {
        TrayItem::More => 17.,
        TrayItem::Stash => STASH_CHIP_ICON,
        TrayItem::Project | TrayItem::Machine => 16.,
    }
}

/// What a chip's content takes whole: its padding, its icon, the gap and its words.
pub fn tray_chip_content(item: TrayItem, label: &str, metrics: &TextMetrics) -> f32 {
    let gap = if item == TrayItem::Stash { STASH_CHIP_GAP } else { CHIP_GAP };
    CHIP_PAD + tray_icon(item) + gap + metrics.width(label, TextSpec::new(15., 400.))
}

/// A chip's own width, as its content asks it (before the row shrinks it): the stash's whole,
/// the others at most 300.
pub fn tray_chip_natural(item: TrayItem, label: &str, metrics: &TextMetrics) -> f32 {
    let content = tray_chip_content(item, label, metrics);
    if item == TrayItem::Stash { content } else { content.min(CHIP_MAX) }
}

/// CSS's `flex-shrink: 1` on a row too narrow: each item gives up room in proportion to its own
/// width (its flex base), one that reaches its least is held there and the others give the rest.
pub fn flex_shrink(bases: &[f32], floors: &[f32], room: f32) -> Vec<f32> {
    let mut sizes = bases.to_vec();
    let mut held = vec![false; bases.len()];
    for _ in 0..=bases.len() {
        let over = sizes.iter().sum::<f32>() - room;
        let weight: f32 = (0..sizes.len()).filter(|&i| !held[i]).map(|i| bases[i]).sum();
        if over <= 0.01 || weight <= 0. {
            break;
        }
        let mut clamped = false;
        for i in 0..sizes.len() {
            if held[i] {
                continue;
            }
            let next = sizes[i] - over * bases[i] / weight;
            if next <= floors[i] {
                sizes[i] = floors[i];
                held[i] = true;
                clamped = true;
            } else {
                sizes[i] = next;
            }
        }
        if !clamped {
            break;
        }
    }
    sizes
}

/// What the project chip's content takes whole: its words, and with a project chosen the room
/// of its «×».
pub fn tray_project_content(spec: &TraySpec, metrics: &TextMetrics) -> f32 {
    let clear = if spec.project.is_some() { PROJECT_CLEAR_ROOM } else { 0. };
    tray_chip_content(TrayItem::Project, &spec.project_label(), metrics) + clear
}

/// The project chip's own width (before the row shrinks it): its content, at most 300.
pub fn tray_project_natural(spec: &TraySpec, metrics: &TextMetrics) -> f32 {
    tray_project_content(spec, metrics).min(CHIP_MAX)
}

/// Where the project chip's «×» stands in a chip drawn at `chip`: at its end, while a project
/// is chosen and the chip still has the room for it beside some of its name (a chip shrunk to
/// its icon has none: «Lavora senza progetto» is in its menu).
pub fn tray_project_clear(spec: &TraySpec, chip: Rect) -> Option<Rect> {
    let least = CHIP_PAD + tray_icon(TrayItem::Project) + PROJECT_CLEAR_ROOM + 24.;
    (spec.project.is_some() && chip.w >= least).then(|| Rect { x: chip.x + chip.w - PROJECT_CLEAR_END - PROJECT_CLEAR, y: chip.y + (chip.h - PROJECT_CLEAR) / 2., w: PROJECT_CLEAR, h: PROJECT_CLEAR })
}

/// The tray's chips (`.fc-tray`, a flex row of gap 12 inside 6 px of padding): where the chat
/// runs, its project, then «•••» for a project of this Mac's, each as wide as its words up to
/// 300, then `.fc-tray-end` (`flex: none; margin-left: auto`) with the stash's chip at the
/// right end. «•••» is a round button; with a worktree armed it is a pill that says so, with
/// the branch it starts from while the row has the room for it whole.
/// Too narrow, the chips shrink as CSS shrinks them (their labels cut with an ellipsis), down to
/// their icon; one that would still reach the stash's chip is left out, «•••» first, then where
/// it runs, so nothing is ever drawn over another (a split column, the narrow floating card)
/// and the project is always there.
fn tray_chips(spec: &TraySpec, stash: usize, rect: Rect, metrics: &TextMetrics) -> Vec<(TrayItem, Rect)> {
    let chip_y = rect.y + (TRAY_H - TRAY_CHIP) / 2.;
    let floor = |item| CHIP_PAD + tray_icon(item);
    let mut chips: Vec<(TrayItem, f32, f32)> = Vec::new();
    if let Some(machine) = &spec.machine {
        chips.push((TrayItem::Machine, tray_chip_natural(TrayItem::Machine, machine, metrics), floor(TrayItem::Machine)));
    }
    chips.push((TrayItem::Project, tray_project_natural(spec, metrics), floor(TrayItem::Project)));
    let end = if stash > 0 { tray_chip_natural(TrayItem::Stash, &stash.to_string(), metrics) } else { 0. };
    // The room the chips share: the row less its padding, the end and one gap per chip (the
    // last one's before `.fc-tray-end`, which is always there, empty without a stash).
    let room = |n: usize| rect.w - 2. * TRAY_PAD - end - n as f32 * TRAY_GAP;
    if spec.more {
        let base = match (spec.more_label(true), spec.more_label(false)) {
            (Some(full), Some(short)) => {
                let full = tray_chip_natural(TrayItem::More, &full, metrics);
                // With its branch only while every chip keeps its own width.
                if chips.iter().map(|c| c.1).sum::<f32>() + full <= room(chips.len() + 1) { full } else { tray_chip_natural(TrayItem::More, &short, metrics) }
            }
            _ => TRAY_MORE,
        };
        chips.push((TrayItem::More, base, if spec.worktree.is_some() { floor(TrayItem::More) } else { TRAY_MORE }));
    }
    let mut items = Vec::new();
    for leaves in [TrayItem::More, TrayItem::Machine] {
        if chips.len() > 1 && chips.iter().map(|c| c.2).sum::<f32>() > room(chips.len()) {
            chips.retain(|c| c.0 != leaves);
        }
    }
    let bases: Vec<f32> = chips.iter().map(|c| c.1).collect();
    let floors: Vec<f32> = chips.iter().map(|c| c.2).collect();
    let widths = flex_shrink(&bases, &floors, room(chips.len()).max(0.));
    let mut x = rect.x + TRAY_PAD;
    for ((item, ..), w) in chips.into_iter().zip(widths) {
        items.push((item, Rect { x, y: chip_y, w, h: TRAY_CHIP }));
        x += w + TRAY_GAP;
    }
    if stash > 0 {
        items.push((TrayItem::Stash, Rect { x: rect.x + rect.w - TRAY_PAD - end, y: chip_y, w: end, h: TRAY_CHIP }));
    }
    items
}

/// The room the secondary microphone takes on a row: its width and the row's gap; MIC_ROOM
/// (32) at the 10 px gap modelFit.ts was written for.
pub fn mic_room(t: &Type) -> f32 {
    let room = MIC_W + t.gap;
    debug_assert!(t.gap != 10. || room == MIC_ROOM);
    room
}

/// The words the field shows when empty (Composer.tsx `fieldPlaceholder`).
pub fn placeholder_text(snapshot: &ComposerSnapshot, c: &LayoutConstraints) -> String {
    if snapshot.editing.is_some() && snapshot.draft.text.is_empty() {
        cadrega_i18n::t("shell.composer.emptyDeletesTheQueuedMessage").into()
    } else if c.importing {
        // An imported chat still being written takes no turn yet: said before a send is refused.
        cadrega_i18n::t("shell.composer.importingFromCodex").into()
    } else if let Some(bot) = &c.bot {
        cadrega_i18n::tf("shell.composer.messageBot", &[("value", &(if bot.is_empty() { cadrega_i18n::t("shell.sidebar.newBot") } else { bot }).to_string())])
    } else if snapshot.draft.modes.contains(&cadrega_core_client::composer::TurnMode::Goal)
        && !snapshot.draft.modes.contains(&cadrega_core_client::composer::TurnMode::Plan) {
        cadrega_i18n::t("composer.goal.placeholder").into()
    } else if c.started {
        cadrega_i18n::t("shell.composer.sendFollowUp").into()
    } else {
        cadrega_i18n::t("shell.composer.planBuildForSkillsFor").into()
    }
}

/// The font sizes and gaps at this width.
pub fn type_for(c: &LayoutConstraints, compact: bool) -> Type {
    let narrow_window = c.viewport.0 <= 760.;
    let floating = c.placement == Placement::Floating;
    let mut t = Type { field: 18., model: 16., model_pad: 6., model_gap: 7., gap: if compact { 10. } else { 12. }, line: 26. };
    if c.container_width <= 720. {
        t.model = 14.;
        if compact {
            t.gap = 7.;
        }
    }
    if c.container_width <= 500. {
        t.field = 16.;
        t.model = 13.;
        if !compact {
            t.gap = 8.;
        }
    }
    if narrow_window {
        t.field = 16.;
        t.model = 13.;
        t.model_pad = 4.;
        t.model_gap = 5.;
    }
    // The floating card's one line keeps its 10 px whatever the width.
    if floating && compact {
        t.gap = 10.;
    }
    t
}

/// The draft's files still there (one taken away is `Removed` until its upload is let go).
pub fn live_files(s: &ComposerSnapshot) -> usize {
    s.draft.files.iter().filter(|f| f.state != super::attach::AttachmentState::Removed).count()
}

/// What the footer shows, read once from the snapshot.
struct Facts {
    modes: Vec<cadrega_core_client::composer::TurnMode>,
    parts: ModelParts,
    fast: bool,
    has_model: bool,
    ringed: bool,
    permissioned: bool,
    permission_label: String,
    stash: usize,
    stash_in_row: bool,
    content: bool,
    running: bool,
    resumable: bool,
    mic_may_appear: bool,
    secondary_mic: bool,
    /// Voce & Chiamate 3.5: beside the voice the microphone is a round of its own, as large as the
    /// voice's (Grok's two separate buttons): dictation on the left, the call on the right.
    round_mic: bool,
    /// The capsule's width, where it shows.
    capsule: Option<f32>,
    /// A call is on this chat: its controls stand where the microphone was.
    call: bool,
    send: SendAction,
    paired: bool,
}

fn facts(s: &ComposerSnapshot, c: &LayoutConstraints) -> Facts {
    let paired = c.placement == Placement::Paired;
    let selection = s.selection();
    let model = selection.as_ref().and_then(|sel| labels::model_for(s.catalog.as_ref(), sel));
    let no_real_providers = s.catalog.as_ref().is_some_and(|cat| !labels::has_real_models(cat));
    let parts = if no_real_providers && model.is_none() {
        ModelParts { name: cadrega_i18n::t("shell.composer.zeroConnect").into(), effort: String::new(), account: None }
    } else {
        selection.as_ref().map(|sel| labels::model_label_parts(sel, model, c.gone)).unwrap_or_default()
    };
    let has_model = c.bot.is_none() && selection.is_some();
    let provider = selection.as_ref().map(|s| s.provider);
    let permissioned = c.bot.is_none() && s.editing.is_none() && provider.is_some_and(|p| labels::permissioned(p, s.catalog.as_ref()));
    let mode = provider.map(|p| super::picker::permission::mode_of(s, p));
    let permission_label = match (provider, mode) {
        (Some(p), Some(m)) => labels::permission_label(p, s.catalog.as_ref(), m).to_string(),
        _ => String::new(),
    };
    // A file taken away is no content: it stays in the draft only until its upload is let go.
    let content = !s.draft.text.trim().is_empty() || live_files(s) > 0 || !s.draft.chats.is_empty() || !s.draft.artifacts.is_empty();
    // Composer.tsx: `running` is the chat's turn; with none, the chats it started that still
    // work are stopped by the same button (`stoppingChats`), while nothing is typed.
    let running = s.footer.running;
    let stopping_chats = !running && c.chats_at_work && !content && s.footer.last_turn.is_some();
    let stoppable = running || stopping_chats;
    let resumable = !running && !content && s.footer.resume_turn.is_some();
    let stashable = c.bot.is_none() && s.editing.is_none() && !paired;
    let stash = if stashable { s.stash.as_ref().map_or(0, |st| st.entries.len()) } else { 0 };
    // Another Computer's page has no voice of that Computer's (inWindow.ts): the round button
    // stays the send, idle.
    let local = c.voice && !paired;
    let call = local && c.call;
    let capsule = c.capsule.filter(|_| local && !call);
    // Voce & Chiamate 3.5: a Bot's chat can be called as any other (its engine permitting).
    let realtime = local && c.realtime && s.editing.is_none();
    // Composer.tsx `action`, in its order: a dictation under way sends once written; a queued
    // message edited is saved or, emptied, deleted; a turn (or its chats) at work is stopped,
    // whatever is typed (↵ submits the follow-up), then the draft is sent, a turn resumed, a voice started,
    // or the dictation begun.
    let send = if call {
        SendAction::VoiceEnd
    } else if local && c.dictating {
        SendAction::Dictating
    } else if s.editing.is_some() {
        if content { SendAction::Send } else { SendAction::Delete }
    } else if stoppable {
        SendAction::Stop
    } else if content {
        SendAction::Send
    } else if resumable {
        SendAction::Resume
    } else if realtime {
        SendAction::Voice
    } else if local {
        SendAction::Dictate
    } else {
        SendAction::Send
    };
    // `.dictation-button[hidden]`: shown with something to send, stop or resume, or beside the
    // voice; the capsule takes its place.
    let beside = content || stoppable || resumable || send == SendAction::Voice;
    let secondary_mic = local && !call && capsule.is_none() && beside;
    let mic_may_appear = local && !call && capsule.is_none() && !beside;
    let round_mic = secondary_mic && send == SendAction::Voice;
    Facts {
        modes: s.draft.modes.clone(),
        parts,
        fast: selection.as_ref().is_some_and(|s| s.fast),
        has_model,
        ringed: c.started && c.bot.is_none() && s.editing.is_none(),
        permissioned,
        permission_label,
        stash,
        stash_in_row: stash > 0 && c.tray.is_none(),
        content,
        running,
        resumable,
        mic_may_appear,
        secondary_mic,
        round_mic,
        capsule,
        call,
        send,
        paired,
    }
}

impl Control {
    pub fn mode(self) -> Option<cadrega_core_client::composer::TurnMode> {
        use cadrega_core_client::composer::TurnMode;
        match self { Self::Plan => Some(TurnMode::Plan), Self::Goal => Some(TurnMode::Goal), _ => None }
    }
}

fn add_modes(widths: &mut Vec<(Control, f32, f32)>, f: &Facts, c: &LayoutConstraints, m: &TextMetrics) {
    for (i, mode) in f.modes.iter().enumerate() {
        let control = if *mode == cadrega_core_client::composer::TurnMode::Plan { Control::Plan } else { Control::Goal };
        let label = m.width(super::picker::commands::label(*mode), TextSpec::new(14., 500.));
        widths.push((control, fit::mode_width(c.width, label), if i == 0 { 9. } else { 5. }));
    }
}

/// One line laid out at a step: every control's x and width, and the field's room.
struct Line {
    items: Vec<(Control, f32, f32)>,
    room: f32,
}

fn line_at(f: &Facts, c: &LayoutConstraints, t: &Type, step: FitStep, model_w: Option<f32>, inner_x: f32, inner_w: f32, m: &TextMetrics) -> Line {
    let joined = c.joined;
    let has_perm = f.permissioned;
    let has_stash = f.stash_in_row;
    let seat = if joined && (has_perm || has_stash) { ModelSeat::FirstCompact } else { ModelSeat::Own };
    // In order: +, field, ring, model, permission, stash, mic, send.
    let mut widths: Vec<(Control, f32, f32)> = Vec::new(); // (control, width, gap before)
    widths.push((Control::Attach, CONTROL, 0.));
    widths.push((Control::Field, 0., t.gap));
    if f.ringed {
        widths.push((Control::Ring, RING_COMPACT, t.gap));
    }
    if f.has_model {
        let w = model_w.unwrap_or_else(|| model_width(&f.parts, step.fit, f.fast, c.cli_dot, seat, t, m));
        // The ring's margin leaves 4 px before the pill, whatever the gap.
        let before = if f.ringed { RING_TO_PILL } else { t.gap };
        widths.push((Control::Model, w, before));
    }
    if has_perm {
        let before = if joined && f.has_model { 0. } else { t.gap };
        widths.push((Control::Permission, permission_width(&f.permission_label, false, true, joined, m), before));
    }
    if has_stash {
        let before = if joined && (f.has_model || has_perm) { 0. } else { t.gap };
        widths.push((Control::Stash, stash_width(f.stash, joined, c.container_width > 520., m), before));
    }
    add_modes(&mut widths, f, c, m);
    // Where the microphone was: the capsule while a dictation shows, else the microphone.
    if f.call {
        widths.push((Control::Call, CALL_W, t.gap));
    } else if let Some(w) = f.capsule {
        widths.push((Control::Capsule, w, t.gap));
    } else if f.secondary_mic {
        widths.push((Control::Mic, if f.round_mic { CONTROL } else { MIC_W }, t.gap));
    }
    widths.push((Control::Send, CONTROL, t.gap));
    let fixed: f32 = widths.iter().map(|(_, w, g)| w + g).sum();
    let room = (inner_w - fixed).max(0.);
    let mut x = inner_x;
    let mut items = Vec::new();
    for (control, w, gap) in widths {
        x += gap;
        let w = if control == Control::Field { room } else { w };
        items.push((control, x, w));
        x += w;
    }
    Line { items, room }
}

/// The controls' own row at a step: the left group, the spacer, the microphone and send.
fn row_at(f: &Facts, c: &LayoutConstraints, t: &Type, step: FitStep, model_w: Option<f32>, inner_x: f32, inner_w: f32, m: &TextMetrics) -> Line {
    let joined = c.joined;
    let mut widths: Vec<(Control, f32, f32)> = vec![(Control::Attach, CONTROL, 0.)];
    let mut segments = 0;
    if f.permissioned {
        let labelled = step.permission == PermissionFit::Label;
        widths.push((Control::Permission, permission_width(&f.permission_label, labelled, false, joined, m), t.gap));
        segments += 1;
    }
    if f.ringed {
        let (w, before) = if joined { (SEGMENT, if segments > 0 { 0. } else { t.gap }) } else { (CONTROL, t.gap) };
        widths.push((Control::Ring, w, before));
        segments += 1;
    }
    if f.has_model {
        let seat = if joined && segments > 0 { ModelSeat::AfterExpanded { stash_after: f.stash_in_row } } else { ModelSeat::Own };
        let w = model_w.unwrap_or_else(|| model_width(&f.parts, step.fit, f.fast, c.cli_dot, seat, t, m));
        let before = if joined && segments > 0 {
            0.
        } else if f.ringed {
            RING_TO_MODEL
        } else {
            t.gap
        };
        widths.push((Control::Model, w, before));
        segments += 1;
    }
    if f.stash_in_row {
        let before = if joined && segments > 0 { 0. } else { t.gap };
        widths.push((Control::Stash, stash_width(f.stash, joined, c.container_width > 520., m), before));
    }
    add_modes(&mut widths, f, c, m);
    // The spacer, then what stands at the end.
    widths.push((Control::Field, 0., t.gap));
    // Where the microphone was: the capsule while a dictation shows, else the microphone.
    if f.call {
        widths.push((Control::Call, CALL_W, t.gap));
    } else if let Some(w) = f.capsule {
        widths.push((Control::Capsule, w, t.gap));
    } else if f.secondary_mic {
        widths.push((Control::Mic, if f.round_mic { CONTROL } else { MIC_W }, t.gap));
    }
    widths.push((Control::Send, CONTROL, t.gap));
    let fixed: f32 = widths.iter().map(|(_, w, g)| w + g).sum();
    let room = (inner_w - fixed).max(0.);
    let mut x = inner_x;
    let mut items = Vec::new();
    for (control, w, gap) in widths {
        x += gap;
        let w = if control == Control::Field { room } else { w };
        items.push((control, x, w));
        x += w;
    }
    Line { items, room }
}

/// The step from the widest down that leaves `reserve`, and the room it leaves.
fn choose(f: &Facts, labelled: bool, mut room: impl FnMut(FitStep) -> f32, reserve: f32, disabled: bool) -> FitStep {
    if disabled || !f.has_model {
        return FitStep { fit: ModelFit::Full, permission: if labelled { PermissionFit::Label } else { PermissionFit::Icon } };
    }
    let steps = fit::row_steps(&fit::fits_for(&f.parts), labelled);
    fit::choose_step(&steps, &mut room, reserve)
}

/// Positions within the scrollable invitation. Keep the editor and its tray
/// below it even when a short window or a tall draft leaves very little room.
#[derive(Clone, Debug, PartialEq)]
pub struct Invitation {
    pub height: f32,
    pub content_height: f32,
    pub illustration: Rect,
    pub title: Rect,
    pub subtitle: Rect,
    pub connect: Rect,
}

impl Invitation {
    fn new(width: f32, metrics: &TextMetrics) -> Self {
        let room = (width - 24.).max(1.);
        let centered = |y, w, h| Rect { x: (width - w) / 2., y, w, h };
        let w = room.min(300.);
        let illustration = centered(0., w, w * 164. / 300.);
        let title_lines = super::cards::wrap_lines(cadrega_i18n::t("shell.composer.zeroTitle"), room, TextSpec::new(22., 400.), metrics);
        // Keep the text and the footer on whole points even when the image scales.
        let title = centered(illustration.h.ceil() + 14., room, title_lines as f32 * 28.);
        let subtitle = centered(title.y + title.h + 10., room.min(390.), 2. * 21.);
        let label = metrics.width(cadrega_i18n::t("shell.composer.zeroConnect"), TextSpec::new(14., 500.)).ceil();
        let connect = centered(subtitle.y + subtitle.h + 20., (label + 2. * 18. + 10. + 16.).min(room), 36.);
        let content_height = connect.y + connect.h + 44.;
        Self { height: content_height, content_height, illustration, title, subtitle, connect }
    }
}

/// Lays the footer out. Deterministic: the same snapshot, constraints and widths give the same
/// layout; the step depends only on the width and the other controls, never on the step shown.
pub fn measure(snapshot: &ComposerSnapshot, c: &LayoutConstraints, metrics: &TextMetrics) -> ComposerLayout {
    let invitation = (c.local_launcher && !matches!(c.placement, Placement::Floating | Placement::Paired)
        && snapshot.catalog.as_ref().is_some_and(|catalog| !labels::has_real_models(catalog)))
        .then(|| Invitation::new(c.width, metrics));
    let mut layout = measure_footer(snapshot, c, metrics, invitation);
    if layout.height > c.column_height && let Some(mut invitation) = layout.invitation.take() {
        invitation.height = (invitation.height - (layout.height - c.column_height)).max(0.);
        return measure_footer(snapshot, c, metrics, Some(invitation));
    }
    layout
}

fn measure_footer(snapshot: &ComposerSnapshot, c: &LayoutConstraints, metrics: &TextMetrics, invitation: Option<Invitation>) -> ComposerLayout {
    let f = facts(snapshot, c);
    let floating = c.placement == Placement::Floating;
    let border = if floating { 0. } else { BORDER };
    let full_placeholder = placeholder_text(snapshot, c);
    let readings = fit::placeholder_steps(&full_placeholder);
    let simple = c.bot.is_some();

    // ── One line first: its step, and the model's width there, which the decision to grow reads.
    let tc = type_for(c, true);
    let field_spec = TextSpec::new(tc.field, 400.);
    let inner_x = border + PAD_X;
    let inner_w = c.width - 2. * (border + PAD_X);
    let mut reserve_line = fit::placeholder_reserve(&readings, |s| metrics.width(s, field_spec), ReserveBounds::default());
    // The microphone that comes with the first letter: what it takes on this row (MIC_ROOM is
    // its 22 px and the 10 px gap; under 720 px of container the gap is 7), so typing never
    // changes the step at any width.
    if f.mic_may_appear {
        reserve_line += mic_room(&tc);
    }
    let frozen = c.frozen.clone();
    let line_step = match &frozen {
        Some(z) => z.step,
        None => choose(&f, false, |s| line_at(&f, c, &tc, s, None, inner_x, inner_w, metrics).room, reserve_line, simple),
    };
    let line_model = frozen.as_ref().map(|z| z.model_width);
    let line = line_at(&f, c, &tc, line_step, line_model, inner_x, inner_w, metrics);
    let model_on_line = line.items.iter().filter(|i| i.0 == Control::Model || i.0.mode().is_some()).map(|i| i.2).sum::<f32>();

    // ── Grow (Composer.tsx `grow`): the new chat's page, files, chats, a newline, or text wider
    // than what one line would hold.
    let client_w = c.width - 2. * border;
    // The capsule is wider than the microphone it replaces: a line keeps 150 px for it.
    let inline = (client_w - 20. - 30. - 30. - if simple { 0. } else { model_on_line } - if f.content || f.running { 32. } else { 0. } - if f.capsule.is_some() { CAPSULE_ROOM } else { 0. } - if f.permissioned { 40. } else { 0. } - 30.).max(24.);
    let text = &snapshot.draft.text;
    let grow = (!c.started && !floating)
        || (!f.modes.is_empty() && line.room < 40.)
        || live_files(snapshot) > 0
        || !snapshot.draft.chats.is_empty()
        || !snapshot.draft.artifacts.is_empty()
        || text.contains('\n')
        || snapshot.editing.is_some()
        || metrics.width(text, field_spec) > inline - 4.;
    let mode = if grow { FrameMode::Expanded } else { FrameMode::Compact };

    // ── The bands above, top down.
    let mut y = invitation.as_ref().map_or(if floating || !c.started { 0. } else { 8. }, |v| v.height);
    let mut bands = Vec::new();
    // A Bot at work, then the chats that ask the person something, one line each.
    if c.above.working {
        bands.push((Band::Working, Rect { x: 0., y, w: c.width, h: WORKING_H }));
        y += WORKING_H;
    }
    if c.above.asks > 0 {
        let n = c.above.asks as f32;
        let h = 2. + 2. * ASKS_PAD + n * ASK_ROW + (n - 1.) * ASK_GAP;
        bands.push((Band::Asks, Rect { x: 0., y, w: c.width, h }));
        y += h + ASKS_AFTER;
    }
    if c.above.orchestra_banner {
        let h = 2. + 2. * ASKS_PAD + ASK_ROW;
        bands.push((Band::OrchestraBanner, Rect { x: 0., y, w: c.width, h }));
        y += h + ASKS_AFTER;
    }
    for (i, _) in snapshot.footer.approvals.iter().enumerate() {
        let h = c.approval_heights.get(i).copied().unwrap_or(18. + 21. + 6. + 18. + 12. + 30. + 14.);
        bands.push((Band::Approval(i), Rect { x: 0., y, w: c.width, h }));
        y += h + BAND_GAP;
    }
    // The running turn's changes: a pill centred over the composer.
    if let Some(w) = c.above.diff {
        let w = w.min(c.width);
        bands.push((Band::LiveDiff, Rect { x: (c.width - w) / 2., y, w, h: DIFF_H }));
        y += DIFF_H + DIFF_AFTER;
    }
    // On the floating card what is above floats over it, and its title row opens between those
    // bands and the composer (a new chat's card has no title row).
    if floating && c.tray.is_none() {
        y += c.float_gap.max(0.);
    }
    let queued = snapshot.visible_queue().count();
    if queued > 0 {
        let rows = if c.queue_folded { 0. } else { (queued as f32 * QUEUE_ROW + (queued as f32 - 1.) * QUEUE_GAP).min(QUEUE_MAX) };
        let h = 2. + 2. * QUEUE_PAD + QUEUE_HEAD + rows;
        bands.push((Band::Queue, Rect { x: 0., y, w: c.width, h }));
        y += h + BAND_GAP;
    }
    if snapshot.held.is_some() && snapshot.steering_id().is_none() {
        let h = 2. + 10. + 17. + 20. + 18. + 10.;
        bands.push((Band::Attempt, Rect { x: 0., y, w: c.width, h }));
        y += h + BAND_GAP;
    }
    if snapshot.notice.is_some() {
        let h = 9. + 17. + 9.;
        bands.push((Band::Notice, Rect { x: 0., y, w: c.width, h }));
        y += h + BAND_GAP;
    }

    if c.above.goal {
        let h = if c.above.editing_goal { 86. } else { 40. };
        bands.push((Band::Goal, Rect { x: TRAY_INSET, y, w: (c.width - 2. * TRAY_INSET).max(0.), h }));
        y += h;
    }

    // ── The tray, tucked behind the card's top edge (the floating card's stops at it).
    if c.tray.is_some() && y < TRAY_TOP_RING {
        y = TRAY_TOP_RING;
    }
    let tray_top = y;
    if c.tray.is_some() {
        y += TRAY_H;
    }
    let card_y = y;

    let (step, placeholder, t, card_h, field, editor, controls, row, spacer, room, reserve, strip, chips) = match mode {
        FrameMode::Compact => {
            let item_y = card_y + border + if floating { (FLOATING_MIN - CONTROL) / 2. } else { (COMPACT_MIN - 2. * border - CONTROL) / 2. };
            let card_h = if floating { FLOATING_MIN } else { COMPACT_MIN };
            let mut controls = Vec::new();
            let mut field = Rect::default();
            for (control, x, w) in &line.items {
                let h = match control {
                    Control::Ring => RING_COMPACT,
                    Control::Mic if f.round_mic => CONTROL,
                    Control::Mic => 28.,
                    Control::Capsule => CAPSULE_H,
                    _ => CONTROL,
                };
                let r = Rect { x: *x, y: item_y + (CONTROL - h) / 2., w: *w, h };
                if *control == Control::Field {
                    field = r;
                }
                controls.push((*control, r));
            }
            let editor = Rect { x: field.x, y: field.y + 2., w: field.w, h: tc.line };
            // The longest reading the field holds, a hair left for the caret.
            let shown = match &frozen {
                Some(z) => z.placeholder.clone(),
                None if simple => full_placeholder.clone(),
                None => fit::placeholder_for(&readings, field.w - 2., |s| metrics.width(s, field_spec)).to_string(),
            };
            (line_step, shown, tc, card_h, field, editor, controls, None, None, line.room, reserve_line, None, Vec::new())
        }
        FrameMode::Expanded => {
            let te = type_for(c, false);
            let labelled = f.permissioned;
            let mut reserve = ROW_BREATH;
            if f.mic_may_appear {
                reserve += mic_room(&te);
            }
            let step = match &frozen {
                Some(z) => z.step,
                None => choose(&f, labelled, |s| row_at(&f, c, &te, s, None, inner_x, inner_w, metrics).room, reserve, simple),
            };
            let model_w = frozen.as_ref().map(|z| z.model_width);
            let row_line = row_at(&f, c, &te, step, model_w, inner_x, inner_w, metrics);
            // The strip: chats first, then artifacts, then files, wrapping.
            let mut chips = Vec::new();
            let mut strip = None;
            let mut top = card_y + border;
            let files = live_files(snapshot);
            let n_chats = snapshot.draft.chats.len() + snapshot.draft.artifacts.len();
            if files + n_chats > 0 {
                let small = c.container_width <= 500.;
                let (img, file_w) = if small { ((124., 72.), 190.) } else { ((144., 82.), 236.) };
                let x0 = border + FIELD_X;
                let max_x = c.width - border - FIELD_X;
                let (mut x, mut ly, mut line_h) = (x0, top + STRIP_TOP, 0f32);
                let mut place = |chip: Chip, w: f32, h: f32, chips: &mut Vec<(Chip, Rect)>| {
                    if x > x0 && x + w > max_x {
                        x = x0;
                        ly += line_h + STRIP_GAP;
                        line_h = 0.;
                    }
                    chips.push((chip, Rect { x, y: ly, w, h }));
                    x += w + STRIP_GAP;
                    line_h = line_h.max(h);
                };
                for (i, chat) in snapshot.draft.chats.iter().enumerate() {
                    let label = super::picker::mention::label(chat);
                    let w = (16. + 5. + metrics.width(&label, TextSpec::new(15., 400.)) + 10.).min((max_x - x0) * 0.72).min(460.);
                    place(Chip::Chat(i), w, 30., &mut chips);
                }
                for (i, artifact) in snapshot.draft.artifacts.iter().enumerate() {
                    if c.artifact_tiles {
                        let (w, h) = crate::artifact_thumbs::tile_size(artifact, c.artifact_thumbs.get(&artifact.key()), img.1);
                        place(Chip::ArtifactTile(i), w.min(max_x - x0), h, &mut chips);
                    } else {
                        let w = (16. + 5. + metrics.width(&crate::artifact_thumbs::label(artifact), TextSpec::new(15., 400.)) + 10.).min((max_x - x0) * 0.72).min(460.);
                        place(Chip::Artifact(i), w, 30., &mut chips);
                    }
                }
                for (i, file) in snapshot.draft.files.iter().enumerate().filter(|(_, f)| f.state != super::attach::AttachmentState::Removed) {
                    // A picture has its tile from the moment it is chosen, its upload under way.
                    let (w, h) = if file.pictured() { img } else { (file_w, 60.) };
                    place(Chip::File(i), w, h, &mut chips);
                }
                let content = (ly + line_h - (top + STRIP_TOP)).min(STRIP_MAX - STRIP_TOP);
                let h = STRIP_TOP + content;
                strip = Some(Rect { x: border, y: top, w: c.width - 2. * border, h });
                top += h;
            }
            // The field: its natural height between its least and its most.
            // Tiles stand in the strip as pictures do.
            let pictured = files > 0 || (c.artifact_tiles && !snapshot.draft.artifacts.is_empty());
            let pad_top = if pictured { FIELD_TOP_FILES } else { FIELD_TOP };
            let least = if pictured { FIELD_MIN_FILES } else { FIELD_MIN };
            let attachments = strip.map_or(0., |s| s.h);
            let most = least.max(FIELD_CAP.min(fit::js_round(c.column_height * 0.43) - attachments - 100.));
            let natural = pad_top + FIELD_BOTTOM + c.field_height.max(te.line);
            let h = natural.clamp(least, most);
            let field = Rect { x: border, y: top, w: c.width - 2. * border, h };
            let editor = Rect { x: field.x + FIELD_X, y: field.y + pad_top, w: field.w - 2. * FIELD_X, h: h - pad_top - FIELD_BOTTOM };
            let row_y = top + h;
            let row = Rect { x: border, y: row_y, w: c.width - 2. * border, h: ROW_H };
            let item_y = row_y + (ROW_H - CONTROL) / 2.;
            let mut controls = Vec::new();
            let mut spacer = None;
            for (control, x, w) in &row_line.items {
                if *control == Control::Field {
                    spacer = Some(Rect { x: *x, y: item_y, w: *w, h: CONTROL });
                    continue;
                }
                let hh = match control {
                    Control::Mic if f.round_mic => CONTROL,
                    Control::Mic => 28.,
                    Control::Capsule => CAPSULE_H,
                    _ => CONTROL,
                };
                controls.push((*control, Rect { x: *x, y: item_y + (CONTROL - hh) / 2., w: *w, h: hh }));
            }
            controls.push((Control::Field, field));
            let card_h = 2. * border + attachments + h + ROW_H;
            // On the controls' own row the field is the card's width and wraps: the whole placeholder.
            let shown = frozen.as_ref().map_or_else(|| full_placeholder.clone(), |z| z.placeholder.clone());
            (step, shown, te, card_h, field, editor, controls, Some(row), spacer, row_line.room, reserve, strip, chips)
        }
    };
    let card = Rect { x: 0., y: card_y, w: c.width, h: card_h };

    // ── The joined pill: its segments in order, touching.
    let order: &[Control] = match mode {
        FrameMode::Compact => &[Control::Model, Control::Permission, Control::Stash],
        FrameMode::Expanded => &[Control::Permission, Control::Ring, Control::Model, Control::Stash],
    };
    let segments: Vec<(Control, Rect)> = order.iter().filter_map(|k| controls.iter().find(|(c, _)| c == k).copied()).collect();
    let pill = (c.joined && segments.len() > 1).then(|| {
        let x0 = segments[0].1.x;
        let last = segments.last().unwrap().1;
        Pill { rect: Rect { x: x0, y: last.y, w: last.x + last.w - x0, h: CONTROL }, segments: segments.clone() }
    });

    // ── The tray's chips.
    let tray = c.tray.as_ref().map(|spec| {
        // `.fc-tray { margin: 0 15px -24px }`: 15 px in from the card's sides wherever it is; on
        // the floating card it stops at the card's edge (surfaces.css `.cs-box.is-floating
        // .fc-tray`: no tuck, the ring cut there), on the page it runs 24 px on behind the card.
        let (x, w) = (TRAY_INSET, (c.width - 2. * TRAY_INSET).max(0.));
        let h = if floating { TRAY_H } else { TRAY_H + TRAY_TUCK };
        let rect = Rect { x, y: tray_top, w, h };
        (rect, tray_chips(spec, f.stash, rect, metrics))
    });

    // ── The wrapper's padding under the card.
    let bottom = match c.placement {
        Placement::Floating => 0.,
        _ if !c.started => 26.,
        Placement::Main | Placement::Paired | Placement::Side if c.bot.is_none() => 18.,
        _ => 9.,
    };
    let height = card.y + card.h + bottom;
    let radius = match mode {
        FrameMode::Compact => 28.,
        FrameMode::Expanded => 23.,
    };
    let tip = snapshot
        .selection()
        .map(|s| labels::trigger_tip(&f.parts, &s, labels::account_name(snapshot.catalog.as_ref(), &s).as_deref()))
        .unwrap_or_default();
    ComposerLayout {
        mode,
        step,
        placeholder,
        parts: f.parts.clone(),
        tip,
        send: f.send,
        type_: t,
        height,
        width: c.width,
        card,
        radius,
        surface: !floating,
        invitation,
        tray,
        bands,
        strip,
        chips,
        field,
        editor,
        controls,
        pill,
        row,
        spacer,
        room,
        reserve,
    }
}

impl ComposerLayout {
    pub fn rect(&self, control: Control) -> Option<Rect> {
        self.controls.iter().find(|(c, _)| *c == control).map(|(_, r)| *r)
    }

    /// The control under a point, the field last (the controls lie over its row on one line).
    pub fn hit(&self, x: f32, y: f32) -> Option<Control> {
        let inside = |r: &Rect| x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
        self.controls.iter().filter(|(c, _)| *c != Control::Field).find(|(_, r)| inside(r)).map(|(c, _)| *c).or_else(|| self.rect(Control::Field).filter(inside).map(|_| Control::Field))
    }

    /// Where the card's ground begins, from the footer's top: on the floating card what stands
    /// above it floats over it, transparent round it (FloatingChat.tsx: the tray and the
    /// approvals are outside `.fc-card`; ChatColumn.tsx's footer bands are the chat's, not the
    /// composer's). The composer's own bands (its queue, a held send, a notice) are in the card,
    /// as in `.fc-foot`; a new chat's are above its tray, which stands over the card.
    pub fn ground_top(&self) -> f32 {
        if self.tray.is_some() {
            return self.card.y;
        }
        self.bands.iter().find(|(b, _)| matches!(b, Band::Queue | Band::Attempt | Band::Notice)).map_or(self.card.y, |(_, r)| r.y)
    }

    /// A tray chip's place.
    pub fn tray_chip(&self, item: TrayItem) -> Option<Rect> {
        self.tray.as_ref().and_then(|(_, items)| items.iter().find(|(i, _)| *i == item).map(|(_, r)| *r))
    }

    /// What a picker opened now keeps (`Frozen`).
    pub fn freeze(&self) -> Frozen {
        Frozen { step: self.step, placeholder: self.placeholder.clone(), model_width: self.rect(Control::Model).map_or(0., |r| r.w) }
    }

    /// Where each popover hangs from.
    pub fn anchor(&self, kind: PopoverKind) -> Option<Anchor> {
        let card = self.card;
        let tray_or_card = self.tray.as_ref().map(|(r, _)| *r).unwrap_or(card);
        Some(match kind {
            PopoverKind::Model => {
                let button = self.rect(Control::Model)?;
                // In a chat the range belongs to its button, even on a wide
                // composer. The launcher's tray is part of the composer too.
                let horizontal = if self.tray.is_some() { card } else { button };
                let top = tray_or_card.y.min(self.ground_top());
                let target = Rect { y: top, h: card.y + card.h - top, ..horizontal };
                Anchor { kind, target, fit: card, align: Align::Center, width: 422., gap: 8., max_height: 560. }
            }
            PopoverKind::Permission => Anchor {
                kind,
                target: self.rect(Control::Permission)?,
                fit: card,
                align: if self.mode == FrameMode::Compact { Align::Center } else { Align::Start },
                width: 600.,
                gap: 8.,
                max_height: 420.,
            },
            PopoverKind::Context => Anchor { kind, target: self.rect(Control::Ring)?, fit: card, align: Align::FitLeft, width: card.w.max(220.), gap: 10., max_height: 520. },
            PopoverKind::Stash => {
                let target = self.rect(Control::Stash).or_else(|| self.tray.as_ref().and_then(|(_, items)| items.iter().find(|i| i.0 == TrayItem::Stash).map(|i| i.1)))?;
                Anchor { kind, target, fit: tray_or_card, align: Align::FitRight, width: card.w.clamp(220., 440.), gap: 10., max_height: 366. }
            }
            PopoverKind::Commands => Anchor { kind, target: card, fit: card, align: Align::FitLeft, width: card.w, gap: 6., max_height: 390. },
            PopoverKind::Mention => Anchor { kind, target: self.editor, fit: card, align: Align::FitLeft, width: card.w.clamp(220., 360.), gap: 10., max_height: 8. * 38. + 12. },
            // The tray's own: each from its chip, over the tray. «Lavora in» and the projects
            // start at their chip's left edge; «Impostazioni aggiuntive» ends at «•••»'s right
            // edge, its list of branches beside it.
            PopoverKind::Machine => Anchor { kind, target: self.tray_chip(TrayItem::Machine)?, fit: tray_or_card, align: Align::Start, width: 264., gap: 8., max_height: 320. },
            PopoverKind::Project => Anchor { kind, target: self.tray_chip(TrayItem::Project)?, fit: tray_or_card, align: Align::Start, width: 340., gap: 8., max_height: 420. },
            PopoverKind::More => {
                // From where «•••» stands at rest: armed, its pill grows to the right and the
                // card stays where it is, the switch under the pointer that pressed it.
                let chip = self.tray_chip(TrayItem::More)?;
                Anchor { kind, target: Rect { w: chip.w.min(TRAY_MORE), ..chip }, fit: tray_or_card, align: Align::End, width: 304., gap: 8., max_height: 240. }
            }
            PopoverKind::Branches => return None,
        })
    }

    /// Where «Abilitare Accesso completo?» stands, once the permission's menu asks for it
    /// (kit/confirm.rs): the system's sheet, 440 wide or the composer's width where that is
    /// less, over the control that asked and inside the composer's own edges, 8 clear of the
    /// composer's top (its bands and a new chat's tray with it), never over its rim.
    pub fn confirm_anchor(&self) -> Option<Anchor> {
        let card = self.card;
        let top = self.tray.as_ref().map_or(card.y, |(tray, _)| tray.y).min(self.ground_top());
        Some(Anchor {
            kind: PopoverKind::Permission,
            target: self.rect(Control::Permission)?,
            fit: Rect { y: top, h: card.y + card.h - top, ..card },
            align: Align::Within,
            width: crate::kit::confirm::WIDTH,
            gap: 8.,
            max_height: CONFIRM_MAX,
        })
    }
}

impl Anchor {
    /// The popover's rect for a content height, above what it hangs from, held `margin` inside
    /// `bounds` (the window, in the footer's coordinates).
    pub fn place(&self, height: f32, bounds: Rect) -> Rect {
        let margin = if self.kind == PopoverKind::Model { 12. } else { 8. };
        let room = (bounds.w - 2. * margin).max(0.);
        let width = match self.align {
            Align::FitLeft => self.width.min(self.fit.w).max(220.).min(bounds.w - 16.),
            Align::FitRight => self.width.min(self.fit.w).max(220.).min(bounds.w - 16.),
            // The composer's width where that is less than its own, but a column its words can
            // be read in while the window has the room.
            Align::Within => self.width.min(self.fit.w.max(WITHIN_MIN)).min(room),
            _ => self.width.min(room),
        };
        let x = match self.align {
            Align::Center => self.target.x + self.target.w / 2. - width / 2.,
            Align::Start => self.target.x,
            Align::FitLeft => self.fit.x,
            Align::FitRight => self.fit.x + self.fit.w - width,
            Align::End => (self.target.x + self.target.w - width).max(self.fit.x),
            // Centred on its control, between the composer's edges; centred on the composer
            // where it is the wider of the two.
            Align::Within if width <= self.fit.w => (self.target.x + self.target.w / 2. - width / 2.).clamp(self.fit.x, self.fit.x + self.fit.w - width),
            Align::Within => self.fit.x + (self.fit.w - width) / 2.,
        };
        let x = x.clamp(bounds.x + margin, (bounds.x + bounds.w - margin - width).max(bounds.x + margin));
        let (top_of, bottom_of) = match self.align {
            Align::FitLeft | Align::FitRight | Align::Within => (self.fit.y, self.fit.y + self.fit.h),
            _ => (self.target.y, self.target.y + self.target.h),
        };
        // Popover.tsx: above while it fits there, or while there is more room above than below;
        // under its anchor when the room above is short (a composer high in its window).
        let wanted = height.min(self.max_height);
        let above_room = top_of - self.gap - (bounds.y + margin);
        let below_room = bounds.y + bounds.h - margin - (bottom_of + self.gap);
        if self.kind == PopoverKind::Model {
            // Choose the side once for the largest header plus one account.
            // Typing, toggling the catalog or clearing a filter cannot flip it.
            let above = above_room >= super::picker::MODEL_MIN_CATALOG || above_room >= below_room;
            let space = if above { above_room } else { below_room };
            let h = wanted.min(space.max(super::picker::MODEL_BASE)).min((bounds.h - 2. * margin).max(0.));
            let y = if above { top_of - self.gap - h } else { bottom_of + self.gap };
            return Rect { x, y: y.clamp(bounds.y + margin, (bounds.y + bounds.h - margin - h).max(bounds.y + margin)), w: width, h };
        }
        let above = above_room >= wanted || above_room >= below_room;
        if above {
            let h = wanted.min(above_room.max(MIN_ROOM));
            Rect { x, y: top_of - self.gap - h, w: width, h }
        } else {
            let h = wanted.min(below_room.max(MIN_ROOM));
            Rect { x, y: bottom_of + self.gap, w: width, h }
        }
    }

    /// The popover opens under its anchor.
    pub fn below(&self, height: f32, bounds: Rect) -> bool {
        let r = self.place(height, bounds);
        let top_of = match self.align {
            Align::FitLeft | Align::FitRight | Align::Within => self.fit.y,
            _ => self.target.y,
        };
        r.y >= top_of
    }
}
