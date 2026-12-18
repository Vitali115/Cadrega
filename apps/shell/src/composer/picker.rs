//! The composer's popovers: the model picker, the permission's menu, Context Usage, the Notes,
//! «@», and the new chat's tray (where it runs, its project, «Impostazioni aggiuntive» with the
//! project's branches). Each is a state machine of its own (picker/*.rs) drawn by `PickerView` in a native
//! popover (popover.rs): a window that never takes the key, outside the column's clip. The
//! window under it keeps the keyboard, and the composer hands each keystroke to the popover in
//! front through `ComposerPopovers::handle_key`, which says what became of it.
//!
//! Vetro floats over a masked backdrop. The others use a flat card (`popover::open_card`): a borderless window without the system's shadow
//! or its bright rim, with clear room round the card where the surface draws its own CSS
//! shadow and ring. The Notes have a second one beside them: the card of the note under the
//! pointer (`StashPreviewView`); «Impostazioni aggiuntive» has the project's branches beside it
//! (`ComposerPopovers::side`), a popover like the others that has the keyboard while it is open.
pub mod commands;
pub mod mention;
pub mod model;
pub mod permission;
pub mod stash;
pub mod tray;
mod tray_view;

use super::context::{ContextView, Level};
use super::keys::{KeyOutcome, PickerKey};
use super::layout::PopoverKind;
use super::previews::{Preview, SharedThumbs, Thumbs};
use crate::kit::Theme;
use crate::kit::assets::icon;
use crate::kit::confirm;
use crate::kit::elements::{surface, tip};
use crate::sidebar::marks;
use crate::kit::fonts::{Tracking, UiFont};
use cadrega_core_client::composer::{Attachment, StashEntry};
use gpui::{
    AnyWindowHandle, App, BorderStyle, Bounds, BoxShadow, ContentMask, Context, Corners as Radii, Edges, Entity, EventEmitter, FontFeatures, FontWeight, Hsla, ImageSource,
    InteractiveElement, IntoElement, Keystroke, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, ObjectFit, ParentElement, Pixels, Render, ScrollHandle, SharedString,
    StatefulInteractiveElement, Styled, StyledImage as _, Subscription, Window, canvas, div, img, linear_color_stop, linear_gradient, point, prelude::FluentBuilder, px, quad, size,
};
use gpui::AnimationExt as _;
use std::cell::Cell;
use std::time::{Duration, Instant};
use std::rc::Rc;
use mention::{MentionCommit, MentionState};
use model::{ModelCommit, ModelFocus, ModelPickerState, ModelRow, ModelStep};
use permission::{ConfirmButton, PermissionCommit, PermissionPickerState};
use stash::{StashCommit, StashPanelState};
use tray::{BranchMenuState, MachineMenuState, MoreMenuState, ProjectMenuState, TrayCommit};

/// One popover's state.
#[derive(Clone, Debug)]
pub enum PickerState {
    Model(ModelPickerState),
    Permission(PermissionPickerState),
    Context(ContextView),
    Stash(StashPanelState),
    Commands(commands::Commands),
    Mention(MentionState),
    /// The new chat's tray: «Lavora in», «Cerca progetti», «Impostazioni aggiuntive» and, beside
    /// it, the project's branches.
    Machine(MachineMenuState),
    Project(ProjectMenuState),
    More(MoreMenuState),
    Branches(BranchMenuState),
}

/// A choice made in a popover, for the composer to apply.
#[derive(Clone, Debug, PartialEq)]
pub enum PickerCommit {
    Model(ModelCommit),
    Permission(PermissionCommit),
    Stash(StashCommit),
    Command(commands::Choice),
    Mention(MentionCommit),
    Tray(TrayCommit),
}

impl PickerCommit {
    /// Whether the popover goes once the choice is applied. The model picker stays (its base
    /// shows the new choice); full access stays for its confirmation; «Annulla» goes back to
    /// the list; the stash stays while it is reordered or archived.
    pub fn closes(&self) -> bool {
        use super::models::PermissionMode::FullAccess;
        match self {
            PickerCommit::Model(ModelCommit::Select(_) | ModelCommit::CliUpdate { .. } | ModelCommit::CliUseBinary { .. }) => false,
            PickerCommit::Model(ModelCommit::Settings(_)) => true,
            PickerCommit::Permission(PermissionCommit::Choose(FullAccess)) => false,
            PickerCommit::Permission(PermissionCommit::Choose(_)) => true,
            PickerCommit::Permission(PermissionCommit::Confirm(yes)) => *yes,
            PickerCommit::Permission(PermissionCommit::Dismiss) => true,
            PickerCommit::Stash(StashCommit::Restore { .. }) => true,
            PickerCommit::Stash(_) => false,
            PickerCommit::Command(_) | PickerCommit::Mention(_) => true,
            PickerCommit::Tray(c) => c.closes(),
        }
    }
}

impl PickerState {
    pub fn kind(&self) -> PopoverKind {
        match self {
            PickerState::Model(_) => PopoverKind::Model,
            PickerState::Permission(_) => PopoverKind::Permission,
            PickerState::Context(_) => PopoverKind::Context,
            PickerState::Stash(_) => PopoverKind::Stash,
            PickerState::Commands(_) => PopoverKind::Commands,
            PickerState::Mention(_) => PopoverKind::Mention,
            PickerState::Machine(_) => PopoverKind::Machine,
            PickerState::Project(_) => PopoverKind::Project,
            PickerState::More(_) => PopoverKind::More,
            PickerState::Branches(_) => PopoverKind::Branches,
        }
    }

    pub fn handle_key(&mut self, key: &PickerKey) -> KeyOutcome<PickerCommit> {
        match self {
            PickerState::Model(s) => s.handle_key(key).map(PickerCommit::Model),
            PickerState::Permission(s) => s.handle_key(key).map(PickerCommit::Permission),
            PickerState::Stash(s) => s.handle_key(key).map(PickerCommit::Stash),
            PickerState::Commands(s) => s.handle(key).map(PickerCommit::Command),
            PickerState::Mention(s) => s.handle_key(key).map(PickerCommit::Mention),
            PickerState::Machine(s) => s.handle_key(key).map(PickerCommit::Tray),
            PickerState::Project(s) => s.handle_key(key).map(PickerCommit::Tray),
            PickerState::More(s) => s.handle_key(key).map(PickerCommit::Tray),
            PickerState::Branches(s) => s.handle_key(key).map(PickerCommit::Tray),
            // Context Usage has no rows: Esc closes it, Tab stays inside.
            PickerState::Context(_) => match key {
                PickerKey::Escape => KeyOutcome::Close,
                PickerKey::Tab | PickerKey::BackTab => KeyOutcome::Handled,
                _ => KeyOutcome::Ignored,
            },
        }
    }

    /// The height its content wants at `width`, before the window's room clamps it: words
    /// that wrap counted at their font's average advance (`estimated_lines`).
    pub fn preferred_height(&self, width: f32) -> f32 {
        self.height_with(width, &estimated_lines)
    }

    /// `height_with`, and a confirmation's words measured by `words` too (the window that draws
    /// them: its title, its text, its note and its capsules, each in its own type): the sheet is
    /// as tall as they come to (kit/confirm.rs `lay`).
    pub fn height_measured(&self, width: f32, lines: &dyn Fn(&str, f32) -> usize, words: &dyn confirm::Measure) -> f32 {
        match self {
            PickerState::Permission(s) if s.confirming => confirm_laid(s, width, words).height,
            _ => self.height_with(width, lines),
        }
    }

    /// `preferred_height` with the words that wrap measured as they are drawn: `lines` says how
    /// many lines a description takes in a column (14 px, the menus' second line).
    pub fn height_with(&self, width: f32, lines: &dyn Fn(&str, f32) -> usize) -> f32 {
        match self {
            PickerState::Model(s) => {
                let base = model_base(s);
                if s.step == ModelStep::Effort { return base }
                base + LIST_GAP + back_height(s) + list_height(s)
            }
            PickerState::Permission(s) => {
                if s.confirming {
                    // No window to shape its words: by the font's average advance.
                    confirm_laid(s, width, &confirm::Estimated).height
                } else {
                    8. * 2. + 32. + s.rows.iter().map(|row| permission_row_height(row.description, width, lines)).sum::<f32>() + if s.running { 44. } else { 0. }
                }
            }
            PickerState::Context(_) => 12. + 28. + 30. + 18. + 7. * 31. + 50. + 8.,
            PickerState::Stash(s) => {
                let n = s.entries.len() as f32;
                let body = if s.unavailable.is_some() || s.entries.is_empty() { 60. } else { n * STASH_ROW + (n - 1.) * STASH_GAP };
                (5. * 2. + 30. + STASH_GAP + body).min(366.)
            }
            PickerState::Commands(s) => s.height(),
            PickerState::Mention(s) => 6. * 2. + (s.rows.len().max(1)) as f32 * 38.,
            PickerState::Machine(s) => s.height(),
            PickerState::Project(s) => s.height(),
            PickerState::More(s) => s.height(),
            PickerState::Branches(s) => s.height(),
        }
    }

    /// Corner radius of this popover's card surface, shared between the GPUI surface and the
    /// borderless macOS popover window / glass backdrop mask.
    pub fn surface_radius(&self, theme: &Theme) -> f32 {
        match self {
            PickerState::Model(_) => theme.composer.picker.radius,
            // The confirmation is the system's sheet (kit/confirm.rs); the menu keeps its own.
            PickerState::Permission(s) if s.confirming => confirm::RADIUS,
            PickerState::Permission(_) => 20.,
            PickerState::Context(_) | PickerState::Stash(_) => 14.,
            PickerState::Commands(_) => 20.,
            PickerState::Mention(_) => theme.menu_sheet.radius,
            PickerState::Machine(_) | PickerState::Project(_) | PickerState::More(_) | PickerState::Branches(_) => tray::RADIUS,
        }
    }
}

/// «Abilitare Accesso completo?» as the confirmation sheet lays it (kit/confirm.rs): its title,
/// what full access means, the note that holds while a turn is under way, and its two capsules.
pub fn confirm_words<'a>(s: &PermissionPickerState, title: &'a str) -> confirm::Words<'a> {
    confirm::Words {
        title,
        body: Some(PermissionPickerState::confirm_body_label()),
        note: s.running.then(PermissionPickerState::confirm_running_label),
        cancel: Some(cadrega_i18n::t("common.cancel")),
        action: cadrega_i18n::t("shell.composer.enableFullAccess"),
    }
}

/// The confirmation laid out in a sheet `width` wide: its height is what its words come to.
pub fn confirm_laid(s: &PermissionPickerState, width: f32, words: &dyn confirm::Measure) -> confirm::Laid {
    let title = s.confirm_title();
    confirm::lay(&confirm_words(s, &title), width, true, words)
}

/// A row of the permission's menu (`.pm-row`): 55 px with its label over one line of
/// description, and 18.9 px more for each line the description wraps onto in a card `width`
/// wide. Its words have the card's width less its padding, the row's, its icon and its check;
/// a description that wraps (Antigravity's and OpenCode's «Accesso completo») makes its row,
/// and so the card, taller: nothing is cut at the card's foot.
pub fn permission_row_height(description: &str, width: f32, lines: &dyn Fn(&str, f32) -> usize) -> f32 {
    const LINE: f32 = 18.9;
    (6. + 20.8 + lines(description, permission_words_width(width)).max(1) as f32 * LINE + 6.).max(55.)
}

/// The room a permission's words have in a card `width` wide: less the card's padding, the
/// row's, its icon, its check and their gaps, and 4 px kept for a sheet whose rim sets its
/// content in (a description that just fits is never counted a line short).
pub fn permission_words_width(width: f32) -> f32 {
    (width - 2. * 8. - 2. * 11. - 18. - 12. - 12. - 16. - 4.).max(40.)
}

/// How many lines `text` takes at `size` in the interface font, wrapped at `width`, as the
/// window's text system breaks it (the one that draws it).
pub fn shaped_lines(text: &str, size: f32, width: f32, ui: UiFont, window: &Window) -> usize {
    if text.is_empty() {
        return 1;
    }
    let mut f = gpui::font(ui.family(Tracking::Body));
    f.fallbacks = ui.fallbacks();
    let run = gpui::TextRun { len: text.len(), font: f, color: Hsla::default(), background_color: None, underline: None, strikethrough: None };
    window
        .text_system()
        .shape_text(SharedString::from(text.to_string()), px(size), &[run], Some(px(width.max(1.))), None)
        .map_or(1, |lines| lines.iter().map(|line| line.wrap_boundaries.len() + 1).sum::<usize>().max(1))
}

/// How many lines `text` takes in a column `width` wide at 14 px, where no window is there to
/// measure it: wrapped word by word at Inter's average advance (half its size).
pub fn estimated_lines(text: &str, width: f32) -> usize {
    const ADVANCE: f32 = 14. * 0.5;
    let (mut lines, mut used) = (1, 0f32);
    for word in text.split_whitespace() {
        let w = word.chars().count() as f32 * ADVANCE;
        if used > 0. && used + ADVANCE + w > width {
            lines += 1;
            used = w;
        } else {
            used += if used > 0. { ADVANCE } else { 0. } + w;
        }
    }
    lines
}

/// Title, air and the glass range. Context variants, when present, add one row.
pub const MODEL_BASE: f32 = 44. + 10. + 56.;
pub const MODEL_ROW: f32 = 43.;
const LIST_GAP: f32 = 14.;
const LIST_HEIGHT: f32 = MODEL_ROW * 6.;
const LIST_WIDTH: f32 = 385.;
const BACK_HEIGHT: f32 = 37.;
pub(super) const MODEL_MIN_CATALOG: f32 = MODEL_BASE + 32. + LIST_GAP + BACK_HEIGHT + MODEL_ROW;

fn model_base(s: &ModelPickerState) -> f32 {
    if s.levels.is_empty() { 44. } else { MODEL_BASE + s.context_height() }
}

fn back_height(s: &ModelPickerState) -> f32 {
    if s.scope.is_some() { BACK_HEIGHT } else { 0. }
}

fn list_height(s: &ModelPickerState) -> f32 {
    (s.rows.len().max(1) as f32 * MODEL_ROW).min(LIST_HEIGHT)
}

fn list_room(s: &ModelPickerState, height: f32) -> f32 {
    height - model_base(s) - LIST_GAP - back_height(s)
}

/// A keyboard choice should be clear of either fade, even on a short panel.
fn list_offset(i: usize, n: usize, top: f32, height: f32) -> f32 {
    let extra = ((height - MODEL_ROW) * 0.5).clamp(0., MODEL_ROW);
    let start = i as f32 * MODEL_ROW;
    let end = start + MODEL_ROW;
    top.min(start - extra).max(end + extra - height).clamp(0., (n as f32 * MODEL_ROW - height).max(0.))
}

/// Fade the text itself at the scrolled edges. A painted gradient would leave a
/// visible rectangle over the native underlay.
fn row_opacity(i: usize, n: usize, top: f32, height: f32) -> f32 {
    let y = (i as f32 + 0.5) * MODEL_ROW - top;
    let above = if top > 0.5 { y } else { MODEL_ROW };
    let below = if top + height + 0.5 < n as f32 * MODEL_ROW { height - y } else { MODEL_ROW };
    // Keep every complete line at full contrast. Only fade clipped glyphs.
    (above.min(below) / (height.min(MODEL_ROW) * 0.5).max(1.)).clamp(0., 1.)
}

/// A note's row (`min-height: 33px`), and what parts two of them and the header from the
/// list (`gap: 1px`).
pub const STASH_ROW: f32 = 33.;
pub const STASH_GAP: f32 = 1.;

/// What the composer's window does with a keystroke while a popover is open.
#[derive(Clone, Debug, PartialEq)]
pub enum KeyRoute {
    /// Not the popover's: the editor or a shortcut takes it.
    Ignored,
    /// The popover used it.
    Handled,
    /// The popover closed with nothing chosen.
    Closed,
    /// A choice, already applied to the popover; it has closed if `commit.closes()`.
    Commit(PickerCommit),
}

/// What the view of a popover tells the composer: a choice by the pointer, a layout/height change
/// (e.g. toggling Models/Providers or opening a confirmation view), or that it goes.
#[derive(Clone, Debug, PartialEq)]
pub enum PickerEvent {
    Commit(PickerCommit),
    Resized,
    Close,
    /// The Notes: the note whose row the pointer is on now, or none once it left the rows.
    StashRow(Option<String>),
    /// The Notes: the first row in sight changed (the list scrolled): its thumbnails are wanted.
    StashSight(usize),
}

/// A popover open over the composer.
pub struct OpenPicker {
    pub kind: PopoverKind,
    pub handle: Option<AnyWindowHandle>,
    pub view: Entity<PickerView>,
    pub rect: crate::motion::Rect,
    pub _subscription: Option<Subscription>,
}

/// The Notes' hover card open beside them: the note it shows, as it was measured.
pub struct OpenCard {
    pub id: String,
    pub handle: Option<AnyWindowHandle>,
    pub view: Entity<StashPreviewView>,
    pub rect: crate::motion::Rect,
    /// On the list's left (its window's shadow room is cut on the side facing the list).
    pub left: bool,
    /// What it was placed for: the note's text and attachments, the list's place, the window's size.
    pub stamp: CardStamp,
    pub _subscription: Option<Subscription>,
}

/// What a hover card's size and place come from: the same, nothing moves.
#[derive(Clone, Debug, PartialEq)]
pub struct CardStamp {
    pub text: String,
    pub attachments: Vec<String>,
    pub notes: crate::motion::Rect,
    pub viewport: (f32, f32),
}

/// The composer's popovers: one at a time, the Notes' hover card beside them, and the list a
/// popover opens beside itself (the project's branches beside «Impostazioni aggiuntive»).
#[derive(Default)]
pub struct ComposerPopovers {
    pub open: Option<OpenPicker>,
    pub(super) model_keys: Option<Subscription>,
    pub card: Option<OpenCard>,
    /// A popover's own list beside it. While it is open the keyboard is its own.
    pub side: Option<OpenPicker>,
    /// That list stands on the popover's left (its window's shadow room is cut on the side that
    /// faces the popover).
    pub side_left: bool,
}

impl ComposerPopovers {
    pub fn kind(&self) -> Option<PopoverKind> {
        self.open.as_ref().map(|o| o.kind)
    }

    pub fn is_open(&self, kind: PopoverKind) -> bool {
        self.kind() == Some(kind)
    }

    pub fn state<'a>(&self, cx: &'a App) -> Option<&'a PickerState> {
        self.open.as_ref().map(|o| &o.view.read(cx).state)
    }

    /// Replaces the open popover's state (a fresh snapshot).
    pub fn update(&self, cx: &mut App, f: impl FnOnce(&mut PickerState)) {
        if let Some(o) = &self.open {
            o.view.update(cx, |v, cx| {
                f(&mut v.state);
                cx.notify();
            });
        }
    }

    /// Hands a keystroke heard by the window to the popover in front.
    pub fn handle_key(&mut self, keystroke: &Keystroke, cx: &mut App) -> KeyRoute {
        let m = &keystroke.modifiers;
        if let Some(PickerState::Model(model)) = self.state(cx) {
            let key = keystroke.key.as_str();
            if m.platform && !m.alt && !m.control && !m.shift && matches!(key, "c" | "x") {
                if model.selected_all {
                    cx.write_to_clipboard(gpui::ClipboardItem::new_string(model.query.clone()));
                    if key == "x" { return self.handle(&PickerKey::Remove, cx) }
                }
                return KeyRoute::Handled;
            }
            match key {
                "a" if m.platform && !m.shift && !m.alt => return self.handle(&PickerKey::SelectAll, cx),
                "delete" if m.platform => return self.handle(&PickerKey::Remove, cx),
                "delete" => return self.handle(&PickerKey::Delete, cx),
                "h" if m.control => return self.handle(&PickerKey::Backspace, cx),
                "d" if m.control => return self.handle(&PickerKey::Delete, cx),
                // Do not undo or kill part of the draft behind the search.
                "z" if m.platform && !m.alt => return KeyRoute::Handled,
                "k" if m.control && !m.platform => return KeyRoute::Handled,
                _ => {}
            }
        }
        // Paste only the first line into the active search.
        if (self.searches() || matches!(self.state(cx), Some(PickerState::Commands(s)) if !s.slash)) && keystroke.key == "v" && m.platform && !m.control && !m.alt && !m.shift {
            let pasted = cx.read_from_clipboard().and_then(|c| c.text()).and_then(|t| t.lines().map(str::trim).find(|l| !l.is_empty()).map(str::to_string));
            return match pasted {
                Some(text) => self.handle(&PickerKey::Text(text), cx),
                None => KeyRoute::Handled,
            };
        }
        let Some(mut key) = PickerKey::from_keystroke(keystroke) else { return KeyRoute::Ignored };
        if m.alt && self.kind() == Some(PopoverKind::Model) {
            key = match key {
                PickerKey::Left => PickerKey::AltLeft,
                PickerKey::Right => PickerKey::AltRight,
                k => k,
            };
        }
        self.handle(&key, cx)
    }

    /// The popover that has the keyboard filters a list by what is typed.
    fn searches(&self) -> bool {
        self.side.is_some() || matches!(self.kind(), Some(PopoverKind::Model | PopoverKind::Machine | PopoverKind::Project))
    }

    pub fn handle(&mut self, key: &PickerKey, cx: &mut App) -> KeyRoute {
        // The list beside the popover first: its keys are its own, and Esc closes it alone.
        if let Some(side) = &self.side {
            let outcome = side.view.update(cx, |v, cx| {
                let o = v.state.handle_key(key);
                v.keyboard_focus = true;
                cx.notify();
                o
            });
            return match outcome {
                KeyOutcome::Close => {
                    self.close_side(cx);
                    KeyRoute::Handled
                }
                KeyOutcome::Commit(c) => {
                    if c.closes() {
                        self.close_side(cx);
                    }
                    KeyRoute::Commit(c)
                }
                KeyOutcome::Ignored | KeyOutcome::Handled => KeyRoute::Handled,
            };
        }
        let Some(open) = &self.open else { return KeyRoute::Ignored };
        // The model picker, the permission's menu, the stash and the tray's have the keyboard
        // while they are open: what they do not use goes nowhere, never into the field behind
        // them (a ←, a ⇞, a letter, ⌘⌫). «@» leaves the field its typing; Context Usage has no rows.
        let owns_keys = matches!(open.kind, PopoverKind::Model | PopoverKind::Permission | PopoverKind::Stash | PopoverKind::Machine | PopoverKind::Project | PopoverKind::More);
        let outcome = open.view.update(cx, |v, cx| {
            let mut o = v.state.handle_key(key);
            if owns_keys && o == KeyOutcome::Ignored {
                o = KeyOutcome::Handled;
            }
            if o.consumed() {
                if matches!(v.state, PickerState::Model(_)) { v.shown = None; }
                v.keyboard_focus = true;
                cx.notify();
            }
            o
        });
        match outcome {
            KeyOutcome::Ignored => KeyRoute::Ignored,
            KeyOutcome::Handled => KeyRoute::Handled,
            KeyOutcome::Close => {
                self.close(cx);
                KeyRoute::Closed
            }
            KeyOutcome::Commit(c) => {
                if c.closes() {
                    self.close(cx);
                }
                KeyRoute::Commit(c)
            }
        }
    }

    pub fn close(&mut self, cx: &mut App) {
        if let Some(keys) = self.model_keys.take() {
            // Esc can close us from inside this very subscription.
            cx.defer(move |_| drop(keys));
        }
        // The hover card goes with the Notes, at once; a popover's own list goes with it.
        self.close_card(cx);
        if let Some(side) = self.side.take()
            && let Some(handle) = side.handle
        {
            crate::popover::withdraw(handle, cx);
        }
        if let Some(open) = self.open.take()
            && let Some(handle) = open.handle
        {
            if open.kind == PopoverKind::Model {
                crate::popover::close_vetro(handle, cx);
            } else {
                crate::popover::close(handle, cx);
            }
        }
    }

    /// The list beside the popover goes, and the popover has the keyboard again.
    pub fn close_side(&mut self, cx: &mut App) {
        let Some(side) = self.side.take() else { return };
        if let Some(handle) = side.handle {
            crate::popover::withdraw(handle, cx);
        }
        if let Some(open) = &self.open {
            open.view.update(cx, |v, cx| {
                if let PickerState::More(more) = &mut v.state {
                    more.branches_open = false;
                }
                cx.notify();
            });
        }
    }

    /// The side list's state, while it is open.
    pub fn side_state<'a>(&self, cx: &'a App) -> Option<&'a PickerState> {
        self.side.as_ref().map(|o| &o.view.read(cx).state)
    }

    /// The Notes' hover card off the screen now, without AppKit's fade: the next may come in
    /// the same moment, and a card left fading would stand over it.
    pub fn close_card(&mut self, cx: &mut App) {
        if let Some(card) = self.card.take()
            && let Some(handle) = card.handle
        {
            crate::popover::withdraw(handle, cx);
        }
    }
}

// ── The views ──────────────────────────────────────────────────────────────────────────

/// A popover's content, drawn in its own window.
pub struct PickerView {
    pub state: PickerState,
    pub theme: Theme,
    /// Its list's scroll, and the row last brought into sight.
    scroll: ScrollHandle,
    shown: Option<usize>,
    /// True only after keyboard navigation inside the popover (matches CSS `:focus-visible`).
    pub(crate) keyboard_focus: bool,
    /// True while dragging the effort slider thumb with the primary mouse button.
    pub(crate) dragging_effort: bool,
    /// Last painted bounds of the effort slider (`mp-range`), for pointer hit-testing and drag.
    slider_bounds: Rc<Cell<Bounds<Pixels>>>,
    drag_ratio: Option<f32>,
    thumb: Option<(Instant, f32, f32)>,
    /// The Notes' thumbnails, the composer's (previews.rs `Thumbs`): read here, never written.
    pub(crate) thumbs: SharedThumbs,
    /// The Notes' row under the pointer (`:hover`): its «Archive» shows, its card is due.
    pub(crate) hovered_row: Option<usize>,
    /// The Notes' first row in sight, as last told.
    sight: usize,
    /// Where the card was painted in its window, for a press in the clear room round it.
    card_bounds: Rc<Cell<Bounds<Pixels>>>,
    /// «Branch» under a resting pointer: its list opens when the wait ends (dropped, called off).
    dwell: Option<gpui::Task<()>>,
    /// The row to keep in sight was asked for before the list was ever painted.
    follow_again: bool,
}

impl EventEmitter<PickerEvent> for PickerView {}

impl PickerView {
    pub fn new(state: PickerState, theme: Theme) -> Self {
        PickerView {
            state,
            theme,
            scroll: ScrollHandle::new(),
            shown: None,
            keyboard_focus: false,
            dragging_effort: false,
            slider_bounds: Rc::new(Cell::new(Bounds::default())),
            drag_ratio: None,
            thumb: None,
            thumbs: SharedThumbs::default(),
            hovered_row: None,
            sight: 0,
            card_bounds: Rc::new(Cell::new(Bounds::default())),
            dwell: None,
            follow_again: false,
        }
    }

    /// With the composer's thumbnails for the Notes' tiles.
    pub fn with_thumbs(mut self, thumbs: SharedThumbs) -> Self {
        self.thumbs = thumbs;
        self
    }

    /// The pointer came onto a note's row, or left it. One row at a time: a leave that comes
    /// after the next row's enter (GPUI tells them in the rows' order) says nothing.
    pub(crate) fn stash_hover(&mut self, i: usize, hovered: bool, cx: &mut Context<Self>) {
        let PickerState::Stash(st) = &self.state else { return };
        if hovered {
            let id = st.entries.get(i).map(|e| e.id.clone());
            self.hover_row(i, cx);
            if self.hovered_row != Some(i) {
                self.hovered_row = Some(i);
                cx.emit(PickerEvent::StashRow(id));
                cx.notify();
            }
        } else if self.hovered_row == Some(i) {
            self.hovered_row = None;
            cx.emit(PickerEvent::StashRow(None));
            cx.notify();
        }
    }

    /// The note whose row the pointer is on, as the list is now (rows move under a pointer
    /// that stays when one is archived).
    pub fn hovered_note(&self) -> Option<&str> {
        let PickerState::Stash(st) = &self.state else { return None };
        st.entries.get(self.hovered_row?).map(|e| e.id.as_str())
    }

    /// The note the keyboard is on, while the keyboard is what moves the highlight.
    pub fn keyboard_note(&self) -> Option<&str> {
        let PickerState::Stash(st) = &self.state else { return None };
        if !self.keyboard_focus {
            return None;
        }
        st.entries.get(st.highlight?).map(|e| e.id.as_str())
    }

    /// Maps a pointer X coordinate inside `mp-range` to the nearest discrete effort level index.
    pub(crate) fn set_effort_at(&mut self, pointer_x: Pixels, cx: &mut Context<Self>) {
        let bounds = self.slider_bounds.get();
        let left = f32::from(bounds.origin.x);
        let width = f32::from(bounds.size.width);
        let PickerState::Model(m) = &mut self.state else { return };
        let levels = m.levels.len();
        if levels <= 1 || width <= 1. {
            return;
        }
        let target = effort_level_for_x(f32::from(pointer_x), left, width, levels);
        self.drag_ratio = Some(effort_ratio(f32::from(pointer_x), left, width));
        cx.notify();
        if target == m.effort {
            return;
        }
        self.keyboard_focus = false;
        let outcome = m.set_effort(target).map(PickerCommit::Model);
        self.emit(outcome, cx);
    }

    /// The highlighted row kept in sight in the scrolled list (the keyboard's; the pointer's is
    /// already where it points). A list knows its own place only once it is painted: a row asked
    /// for before that (the one lit as the popover opens, far down a long list) is asked for
    /// again at the next frame.
    fn follow(&mut self, row: Option<usize>, window: &Window, cx: &mut Context<Self>) {
        if row != self.shown || self.follow_again {
            self.shown = row;
            self.follow_again = false;
            if let Some(i) = row {
                if let PickerState::Model(s) = &self.state {
                    let height = list_room(s, crate::popover::vetro_layout(window).1).max(MODEL_ROW).min(list_height(s));
                    let top = list_offset(i, s.rows.len(), -f32::from(self.scroll.offset().y), height);
                    self.scroll.set_offset(point(px(0.), px(-top)));
                    return;
                }
                self.scroll.scroll_to_item(i);
                if f32::from(self.scroll.bounds().size.height) <= 0. {
                    self.follow_again = true;
                    // A notification while the window draws schedules no frame: after it.
                    let me = cx.entity_id();
                    cx.defer(move |cx| cx.notify(me));
                }
            }
        }
    }

    /// The pointer over a row moves the highlight there: one row lit at a time.
    pub(crate) fn hover_row(&mut self, i: usize, cx: &mut Context<Self>) {
        let changed = match &mut self.state {
            PickerState::Model(m) if m.rows.get(i).is_some_and(ModelRow::focusable) && (self.keyboard_focus || m.focus != ModelFocus::Row(i)) => {
                self.keyboard_focus = false;
                m.focus = ModelFocus::Row(i);
                true
            }
            PickerState::Permission(p) if p.highlight != Some(i) && !p.confirming => {
                p.highlight = Some(i);
                true
            }
            PickerState::Stash(st) if st.highlight != Some(i) && i < st.entries.len() => {
                st.highlight = Some(i);
                true
            }
            PickerState::Commands(s) if s.highlight != i => { s.highlight = i; true }
            PickerState::Mention(m) if m.highlight != Some(i) && i < m.rows.len() => {
                m.highlight = Some(i);
                true
            }
            PickerState::Machine(m) if m.highlight != Some(i) && i < m.rows().len() => {
                m.highlight = Some(i);
                true
            }
            PickerState::Project(p) if p.highlight != Some(i) && i < p.targets().len() => {
                p.highlight = Some(i);
                true
            }
            PickerState::Branches(b) if b.highlight != Some(i) && !b.busy && (i < b.rows().len() || Some(i) == b.foot_index()) => {
                b.highlight = Some(i);
                true
            }
            _ => false,
        };
        if changed {
            // The pointer's row is in sight already: no scroll to it.
            self.shown = Some(i);
            cx.notify();
        }
    }

    fn emit(&mut self, outcome: KeyOutcome<PickerCommit>, cx: &mut Context<Self>) {
        self.keyboard_focus = false;
        match outcome {
            KeyOutcome::Commit(c) => cx.emit(PickerEvent::Commit(c)),
            KeyOutcome::Close => cx.emit(PickerEvent::Close),
            KeyOutcome::Handled => cx.emit(PickerEvent::Resized),
            KeyOutcome::Ignored => {}
        }
        cx.notify();
    }
}

fn text(font: UiFont, size: f32, line: f32, weight: f32, color: Hsla) -> gpui::Div {
    let mut d = div().font_family(font.family(Tracking::Body)).text_size(px(size)).line_height(px(line)).font_weight(FontWeight(weight)).text_color(color);
    d.text_style().get_or_insert_with(Default::default).font_fallbacks = font.fallbacks();
    d
}

impl Render for PickerView {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = self.theme.clone();
        let ink = &theme.composer;
        let font = theme.font;
        let follow = match &self.state {
            PickerState::Commands(s) => Some(s.highlight),
            PickerState::Model(s) => s.focused_row(),
            PickerState::Stash(s) => s.highlight,
            PickerState::Machine(s) => s.highlight,
            PickerState::Project(s) => s.highlighted_row(),
            PickerState::Branches(s) => s.highlighted_row(),
            _ => None,
        };
        self.follow(follow, _window, cx);
        // The Notes' first row in sight, told when the list scrolled: its thumbnails are read.
        if matches!(self.state, PickerState::Stash(_)) {
            let first = (-f32::from(self.scroll.offset().y) / (STASH_ROW + STASH_GAP)).floor().max(0.) as usize;
            if first != self.sight {
                self.sight = first;
                cx.emit(PickerEvent::StashSight(first));
            }
        }
        let hover = |i: usize| cx.listener(move |this: &mut PickerView, hovered: &bool, _, cx| if *hovered { this.hover_row(i, cx) });
        let card = match &self.state {
            PickerState::Model(s) => {
                let goal = self.drag_ratio.unwrap_or_else(|| s.effort as f32 / s.levels.len().saturating_sub(1).max(1) as f32);
                let ratio = thumb_position(&mut self.thumb, goal, self.dragging_effort, _window);
                self.vetro(s, ratio, _window, cx).into_any_element()
            }
            // The confirmation is the system's sheet (kit/confirm.rs): the signal in amber beside
            // the title, the text at its own measure, «Annulla» raised and one pearl that
            // enables. As tall as `confirm_laid` said: the same words, the same numbers.
            PickerState::Permission(s) if s.confirming => {
                let s = s.clone();
                let sheet = popover_surface(theme.menu_sheet.clone(), Some(confirm::RADIUS));
                let look = &theme.overlay.confirm;
                let title = s.confirm_title();
                let texts = confirm_words(&s, &title);
                let measure = confirm::Shaped { window: &*_window, font };
                // The keyboard's ring, once the keyboard moved in here (`:focus-visible`).
                let ringed = |button: ConfirmButton| self.keyboard_focus && s.confirm_focus == button;
                let cancel = confirm::capsule("pm-cancel", cadrega_i18n::t("common.cancel"), confirm::Capsule::Cancel, ringed(ConfirmButton::Cancel), true, look, font, theme.corners, &measure)
                    .debug_selector(|| "pm-cancel".into())
                    .on_click(cx.listener(|this, _, _, cx| this.emit(KeyOutcome::Commit(PickerCommit::Permission(PermissionCommit::Confirm(false))), cx)));
                let enable = confirm::capsule("pm-enable", cadrega_i18n::t("shell.composer.enableFullAccess"), confirm::Capsule::Confirm, ringed(ConfirmButton::Enable), true, look, font, theme.corners, &measure)
                    .debug_selector(|| "pm-enable".into())
                    .on_click(cx.listener(|this, _, _, cx| this.emit(KeyOutcome::Commit(PickerCommit::Permission(PermissionCommit::Confirm(true))), cx)));
                let sign = (confirm::Tone::Caution, permission_glyph(super::models::PermissionMode::FullAccess));
                let body = confirm::content(&texts, Some(sign), look, font, theme.corners, vec![cancel, enable]);
                // Should the window be too short for it, its words scroll: the capsules are never cut off unseen.
                surface(&sheet, theme.corners).w_full().h_full().child(clipped(sheet.radius).child(div().id("pm-confirm").size_full().overflow_y_scroll().child(body))).into_any_element()
            }
            PickerState::Permission(s) => {
                let s = s.clone();
                let sheet = popover_surface(theme.menu_sheet.clone(), Some(20.));
                let mut body = div().flex().flex_col().p(px(8.));
                body = body.child(text(font, 14., 20., 400., ink.menu_heading).px(px(10.)).pt(px(4.)).pb(px(8.)).child(SharedString::from(s.heading())));
                for (i, row) in s.rows.iter().enumerate() {
                    let full = row.mode == super::models::PermissionMode::FullAccess;
                    let color = if full { ink.full_access } else { ink.menu_text };
                    body = body.child(
                        div()
                            .id(("pm-row", i))
                            .debug_selector(move || format!("pm-row-{i}"))
                            .flex()
                            .items_center()
                            .gap(px(12.))
                            .min_h(px(55.))
                            .px(px(11.))
                            .py(px(6.))
                            .rounded(px(12.))
                            .when(s.highlight == Some(i), |d| d.bg(ink.menu_row_hover))
                            .on_hover(hover(i))
                            .child(div().flex_none().child(icon(permission_glyph(row.mode)).size(px(18.)).color(color)))
                            .child(
                                // `min-width: 0`: the description wraps inside its column
                                // instead of running on under the check and past the card.
                                div()
                                    .debug_selector(move || format!("pm-words-{i}"))
                                    .flex_1()
                                    .min_w_0()
                                    .flex()
                                    .flex_col()
                                    .child(text(font, 16., 20.8, 400., color).child(row.label))
                                    .child(text(font, 14., 18.9, 400., if full { ink.full_access.opacity(0.8) } else { ink.menu_heading }).child(row.description)),
                            )
                            .child(div().w(px(16.)).flex_none().children((s.mode == row.mode).then(|| text(font, 15., 20., 400., ink.menu_text).child("✓"))))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                if let PickerState::Permission(p) = &mut this.state {
                                    p.highlight = Some(i);
                                    let o = p.choose(i).map(PickerCommit::Permission);
                                    this.emit(o, cx);
                                }
                            })),
                    );
                }
                if let Some(note) = s.running_note() {
                    body = body.child(div().mt(px(6.)).pt(px(8.)).px(px(10.)).border_t_1().border_color(theme.divider.color).child(text(font, 13., 18., 400., ink.menu_heading).child(SharedString::from(note))));
                }
                surface(&sheet, theme.corners).w_full().h_full().child(clipped(sheet.radius).child(body)).into_any_element()
            }
            PickerState::Context(v) => {
                let v = v.clone();
                let sheet = popover_surface(theme.menu_sheet.clone(), Some(14.));
                let value = if ink.light { gpui::rgb(0x777777).into() } else { gpui::rgb(0xb7b7b7).into() };
                let row_ink: Hsla = if ink.light { gpui::rgb(0x333333).into() } else { gpui::rgb(0xe3e3e3).into() };
                let colour = |hex: &str| crate::kit::css::color(hex).unwrap_or(gpui::transparent_black());
                surface(&sheet, theme.corners)
                    .w_full()
                    .h_full()
                    .child(
                        clipped(sheet.radius)
                            .flex()
                            .flex_col()
                            .px(px(14.))
                            .pt(px(12.))
                            .pb(px(8.))
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .h(px(28.))
                                    .child(text(font, 16., 22., 600., row_ink).flex_1().child(cadrega_i18n::t("shell.composer.contextTitle")))
                                    .child(div().id("cu-close").size(px(22.)).flex().items_center().justify_center().rounded(px(6.)).hover(|d| d.bg(ink.menu_row_hover)).child(icon("close").size(px(14.)).color(value)).on_click(cx.listener(|this, _, _, cx| this.emit(KeyOutcome::Close, cx)))),
                            )
                            .child(
                                div()
                                    .flex()
                                    .justify_between()
                                    .h(px(30.))
                                    .items_center()
                                    .child(text(font, 15., 22., 500., row_ink).child(SharedString::from(v.full.clone())))
                                    .child(text(font, 15., 22., 400., value).child(SharedString::from(v.tokens.clone()))),
                            )
                            .child(
                                div()
                                    .flex()
                                    .gap(px(1.))
                                    .h(px(6.))
                                    .my(px(6.))
                                    .rounded(px(4.))
                                    .overflow_hidden()
                                    .bg(if ink.light { gpui::rgb(0xdddddd).into() } else { Hsla::from(gpui::rgb(0x373737)) })
                                    .children(v.segments.iter().filter(|(w, _)| *w > 0.).map(|(w, c)| div().h_full().w(gpui::relative(*w as f32)).bg(colour(c)))),
                            )
                            .children(v.legend.iter().map(|(label, c, value_text)| {
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(9.))
                                    .h(px(31.))
                                    .child(div().size(px(15.)).rounded(px(3.)).bg(colour(c)))
                                    .child(text(font, 15.5, 22., 400., row_ink).flex_1().child(*label))
                                    .child(text(font, 15.5, 22., 400., value).child(SharedString::from(value_text.clone())))
                            }))
                            .child(
                                text(font, 13., 18., 400., value)
                                    .mt(px(6.))
                                    .children(v.percent.is_none().then_some(cadrega_i18n::t("shell.composer.contextUsageHasNotBeen")))
                                    .children(v.inconsistent.then_some(cadrega_i18n::t("shell.composer.categoryEstimatesDifferFromThe"))),
                            ),
                    )
                    .into_any_element()
            }
            PickerState::Stash(s) => {
                let s = s.clone();
                let sheet = popover_surface(theme.menu_sheet.clone(), Some(14.));
                let muted = theme.muted;
                let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
                let kbd = self.keyboard_focus;
                let hovered = self.hovered_row;
                let thumbs = self.thumbs.borrow();
                // `.stash-panel__header`: one row, the title and its count on the left, the
                // close button on the right.
                let header = div()
                    .flex()
                    .flex_none()
                    .items_center()
                    .justify_between()
                    .h(px(30.))
                    .pl(px(10.))
                    .pr(px(2.))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(7.))
                            .min_w_0()
                            .child(text(font, 13., 18., 500., muted).flex_none().whitespace_nowrap().child(stash::title()))
                            .child(tabular(text(font, 13., 18., 500., muted)).flex_none().opacity(0.75).child(SharedString::from(s.count().to_string()))),
                    )
                    .child(
                        div()
                            .id("st-close")
                            .debug_selector(|| "st-close".into())
                            .size(px(26.))
                            .flex()
                            .flex_none()
                            .items_center()
                            .justify_center()
                            .rounded(px(7.))
                            .cursor_pointer()
                            .hover(|d| d.bg(ink.menu_row_hover))
                            .child(icon("close").size(px(14.)).color(muted))
                            .on_click(cx.listener(|this, _, _, cx| this.emit(KeyOutcome::Close, cx))),
                    );
                let mut list = div().id("st-list").flex_1().min_h(px(0.)).overflow_y_scroll().track_scroll(&self.scroll).flex().flex_col().gap(px(STASH_GAP));
                if let Some(why) = &s.unavailable {
                    list = list.child(text(font, 13.5, 20.25, 400., muted).px(px(10.)).pt(px(4.)).pb(px(8.)).child(SharedString::from(why.clone())));
                } else if s.entries.is_empty() {
                    list = list.child(text(font, 13.5, 20.25, 400., muted).px(px(10.)).pt(px(4.)).pb(px(8.)).child(if s.loading { "…" } else { stash::empty_label() }));
                }
                for (i, e) in s.entries.iter().enumerate() {
                    let id = e.id.clone();
                    let lit = s.highlight == Some(i);
                    // `.stash-row__archive` has its column only under the pointer or the
                    // keyboard: at rest the age and the tiles reach the row's right edge.
                    let archive = hovered == Some(i) || (kbd && lit);
                    let more = e.attachments.len().saturating_sub(stash::ROW_TILES);
                    let words = match stash::preview(&e.text) {
                        Some(p) => text(font, 15., 20., 400., ink.menu_text).child(SharedString::from(p)),
                        None => text(font, 15., 20., 400., muted).child(stash::no_text()),
                    };
                    let mut row = div()
                        .id(("st-row", i))
                        .debug_selector(move || format!("st-row-{i}"))
                        .flex()
                        .flex_none()
                        .items_center()
                        .h(px(STASH_ROW))
                        .pl(px(10.))
                        .pr(px(if archive { 6. } else { 10. }))
                        .rounded(px(8.))
                        .cursor_pointer()
                        .when(lit, |d| d.bg(ink.menu_row_hover))
                        .on_hover(cx.listener(move |this, hovered: &bool, _, cx| this.stash_hover(i, *hovered, cx)))
                        // One line whatever the note's own breaks, cut with «…» where the row ends.
                        .child(words.flex_1().min_w_0().truncate())
                        .child(tabular(text(font, 12., 16., 400., muted)).flex_none().ml(px(10.)).whitespace_nowrap().child(SharedString::from(stash::age(e.saved_at, now))));
                    if !e.attachments.is_empty() {
                        row = row.child(
                            div()
                                .flex()
                                .flex_none()
                                .items_center()
                                .gap(px(4.))
                                .ml(px(8.))
                                .children(e.attachments.iter().take(stash::ROW_TILES).map(|a| stash_tile(a, false, &thumbs, &theme)))
                                .children((more > 0).then(|| tabular(text(font, 12., 16., 400., muted)).flex_none().child(SharedString::from(format!("+{more}"))))),
                        );
                    }
                    if archive {
                        row = row.child(
                            div()
                                .id(("st-archive", i))
                                .debug_selector(move || format!("st-archive-{i}"))
                                .size(px(24.))
                                .ml(px(6.))
                                .flex()
                                .flex_none()
                                .items_center()
                                .justify_center()
                                .rounded(px(7.))
                                .hover(|d| d.bg(ink.menu_row_hover))
                                .child(icon("archive").size(px(14.)).color(muted))
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    cx.stop_propagation();
                                    this.emit(KeyOutcome::Commit(PickerCommit::Stash(StashCommit::Archive(id.clone()))), cx)
                                })),
                        );
                    }
                    list = list.child(row.on_click(cx.listener(move |this, _, _, cx| {
                        if let PickerState::Stash(st) = &this.state {
                            let o = st.restore(i).map_or(KeyOutcome::Handled, |c| KeyOutcome::Commit(PickerCommit::Stash(c)));
                            this.emit(o, cx);
                        }
                    })));
                }
                surface(&sheet, theme.corners).w_full().h_full().child(clipped(sheet.radius).flex().flex_col().gap(px(STASH_GAP)).p(px(5.)).child(header).child(list)).into_any_element()
            }
            PickerState::Commands(s) => self.commands_card(s, _window, cx),
            PickerState::Mention(s) => {
                let s = s.clone();
                let mut list = div().flex().flex_col().p(px(6.));
                if let Some(n) = s.notice {
                    list = list.child(text(font, 14., 20., 400., theme.muted).px(px(10.)).py(px(9.)).child(n));
                } else if s.rows.is_empty() {
                    list = list.child(text(font, 14., 20., 400., theme.muted).px(px(10.)).py(px(9.)).child(mention::empty_label()));
                }
                for (i, row) in s.rows.iter().enumerate() {
                    list = list.child(
                        div()
                            .id(("mention", i))
                            .flex()
                            .items_center()
                            .gap(px(9.))
                            .h(px(38.))
                            .px(px(10.))
                            .rounded(px(9.))
                            .when(s.highlight == Some(i), |d| d.bg(theme.menu.hover))
                            .on_hover(hover(i))
                            .child(icon("chatBubble").size(px(16.)).color(ink.mention))
                            .child(text(font, 15., 20., 400., theme.menu.text).flex_1().overflow_hidden().child(SharedString::from(mention::label(&row.reference))))
                            .children(row.detail.clone().map(|d| text(font, 13., 18., 400., theme.muted).child(SharedString::from(d))))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                if let PickerState::Mention(m) = &this.state {
                                    let o = m.commit(i).map_or(KeyOutcome::Handled, |c| KeyOutcome::Commit(PickerCommit::Mention(c)));
                                    this.emit(o, cx);
                                }
                            })),
                    );
                }
                let sheet = popover_surface(theme.menu_sheet.clone(), None);
                surface(&sheet, theme.corners).w_full().h_full().child(clipped(sheet.radius).child(list)).into_any_element()
            }
            PickerState::Machine(s) => self.machine_card(s.clone(), cx),
            PickerState::Project(s) => self.project_card(s.clone(), cx),
            PickerState::More(s) => self.more_card(s.clone(), cx),
            PickerState::Branches(s) => self.branches_card(s.clone(), cx),
        };
        // A press in the clear room round the card (its shadow's) is a press outside it: the
        // popover goes, as it does for a press on the window under it.
        let bounds = self.card_bounds.clone();
        let painted = self.card_bounds.clone();
        let view = cx.entity().downgrade();
        div()
            .size_full()
            .relative()
            .child(
                canvas(
                    move |b: Bounds<Pixels>, _, _| bounds.set(b),
                    move |_, _, window, _| {
                        let (view, painted) = (view.clone(), painted.clone());
                        window.on_mouse_event(move |e: &MouseDownEvent, phase, _, cx| {
                            if phase == gpui::DispatchPhase::Capture && !painted.get().contains(&e.position) {
                                let _ = view.update(cx, |_, cx| cx.emit(PickerEvent::Close));
                            }
                        });
                    },
                )
                .absolute()
                .inset_0(),
            )
            .child(card)
    }
}

/// What a popover's surface holds, clipped to it: the surface's own `div` is never clipped,
/// its shadow is drawn outside it (kit/elements.rs `surface`).
fn clipped(radius: f32) -> gpui::Div {
    div().size_full().rounded(px(radius)).overflow_hidden()
}

/// `font-variant-numeric: tabular-nums`: an age or a count that changes moves nothing beside it.
fn tabular(mut d: gpui::Div) -> gpui::Div {
    d.text_style().get_or_insert_with(Default::default).font_features = Some(FontFeatures(std::sync::Arc::new(vec![("tnum".into(), 1)])));
    d
}

/// A note's attachment in miniature (`.stash-tile`): 22 px in its row, 115 px in the hover
/// card. An image is its thumbnail once read, the picture's glyph while it is and, on a dashed
/// edge, when it could not be; anything else is its extension.
fn stash_tile(file: &Attachment, large: bool, thumbs: &Thumbs, theme: &Theme) -> gpui::Div {
    let light = theme.composer.light;
    let muted = theme.muted;
    let (side, radius, glyph) = if large { (stash::PREVIEW_TILE, 14., 20.) } else { (22., 5., 12.) };
    let ground: Hsla = if light { gpui::black() } else { gpui::white() };
    let edge = if large { theme.divider.color } else { ground.opacity(0.08) };
    let tile = div().size(px(side)).flex_none().flex().items_center().justify_center().rounded(px(radius)).border_1().border_color(edge).bg(ground.opacity(0.05)).overflow_hidden();
    match stash::tile_word(&file.name, &file.mime) {
        Some(word) => {
            let (font_size, line) = if large { (11., 14.) } else { (8.5, 10.) };
            tile.child(text(theme.font, font_size, line, 600., muted).child(SharedString::from(word)))
        }
        None => match thumbs.state(&file.id) {
            Some(Preview::Ready(image)) => tile.child(img(ImageSource::Render(image.clone())).size_full().rounded(px(radius - 1.)).object_fit(ObjectFit::Cover)),
            Some(Preview::Failed) => tile.border_dashed().child(icon("image").size(px(glyph)).color(muted)),
            _ => tile.child(icon("image").size(px(glyph)).color(muted.opacity(0.6))),
        },
    }
}

/// What the Notes' hover card tells the composer: the pointer came onto it, or left it.
#[derive(Clone, Debug, PartialEq)]
pub enum CardEvent {
    Hover(bool),
}

/// The card beside the Notes (StashPanel.tsx `StashPreview`, stash.css `.stash-preview`): the
/// whole note as it was typed and every attachment, before it is taken back. In a window of
/// its own, a flat card like the Notes; taller than its room, it scrolls inside.
pub struct StashPreviewView {
    pub entry: StashEntry,
    pub theme: Theme,
    thumbs: SharedThumbs,
    scroll: ScrollHandle,
}

impl EventEmitter<CardEvent> for StashPreviewView {}

impl StashPreviewView {
    pub fn new(entry: StashEntry, theme: Theme, thumbs: SharedThumbs) -> Self {
        StashPreviewView { entry, theme, thumbs, scroll: ScrollHandle::new() }
    }

    /// Another note in the same card: read from its top.
    pub fn show(&mut self, entry: StashEntry, cx: &mut Context<Self>) {
        if self.entry.id != entry.id {
            self.scroll.set_offset(point(px(0.), px(0.)));
        }
        self.entry = entry;
        cx.notify();
    }

    /// How far what it holds runs past its window, and its window's height: none, it fits.
    #[cfg(test)]
    pub(crate) fn overflow(&self) -> (f32, f32) {
        (f32::from(self.scroll.max_offset().height), f32::from(self.scroll.bounds().size.height))
    }

    /// The text's ink (`.stash-preview__text`).
    pub fn ink(theme: &Theme) -> Hsla {
        if theme.composer.light { gpui::rgb(0x373737).into() } else { gpui::rgb(0xc8c8c8).into() }
    }
}

impl Render for StashPreviewView {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = &self.theme;
        let sheet = popover_surface(theme.menu_sheet.clone(), Some(14.));
        let words = self.entry.text.trim();
        let (pad_x, pad_top, pad_bottom) = stash::PREVIEW_PAD;
        let body = if words.is_empty() {
            text(theme.font, 18., stash::PREVIEW_LINE, 400., theme.muted).child(stash::no_text())
        } else {
            text(theme.font, 18., stash::PREVIEW_LINE, 400., Self::ink(theme)).child(SharedString::from(words.to_string()))
        };
        let thumbs = self.thumbs.borrow();
        let media = (!self.entry.attachments.is_empty()).then(|| {
            div()
                .mt(px(12.))
                .pt(px(12.))
                .border_t_1()
                .border_color(theme.divider.color)
                .flex()
                .flex_wrap()
                .gap(px(stash::PREVIEW_TILE_GAP))
                .children(self.entry.attachments.iter().map(|file| stash_tile(file, true, &thumbs, theme)))
        });
        surface(&sheet, theme.corners)
            .id("st-card")
            .debug_selector(|| "st-card".into())
            .size_full()
            .on_hover(cx.listener(|_, hovered: &bool, _, cx| cx.emit(CardEvent::Hover(*hovered))))
            .child(
                clipped(sheet.radius).child(
                    div()
                        .id("st-card-body")
                        .size_full()
                        .overflow_y_scroll()
                        .track_scroll(&self.scroll)
                        .flex()
                        .flex_col()
                        .px(px(pad_x + sheet.inset()))
                        .pt(px(pad_top + sheet.inset()))
                        .pb(px(pad_bottom + sheet.inset()))
                        .child(body.flex_none().w_full())
                        .children(media.map(|m| m.flex_none())),
                ),
            )
    }
}

/// PermissionIcon.tsx: a hand to ask, a shield with its sign for the others.
pub fn permission_glyph(mode: super::models::PermissionMode) -> &'static str {
    use super::models::PermissionMode::*;
    match mode {
        Ask | Unknown => "inline/permission/ask",
        Auto => "inline/permission/auto",
        AcceptEdits => "inline/permission/acceptEdits",
        FullAccess => "inline/permission/fullAccess",
    }
}

/// The ring's arc colour at its level.
pub fn ring_colour(theme: &Theme, level: Level) -> Hsla {
    match level {
        Level::Normal => theme.composer.ring_fill,
        Level::High => theme.composer.ring_high,
        Level::Full => theme.composer.ring_full,
    }
}


/// A popover's root surface at its own radius, as the stylesheet draws it: its drop shadow and
/// its outer ring too, in the clear room round the card. Its window is borderless and has no
/// system shadow (`popover::open_card`), so these are the only frame: no WindowServer rim.
fn popover_surface(mut s: crate::kit::theme::Surface, radius: Option<f32>) -> crate::kit::theme::Surface {
    if let Some(r) = radius {
        s.radius = r;
    }
    s
}


/// Keep contrast immediately under the words, leaving space around the
/// heading and the range transparent. Use the chat's ground in custom themes.
pub(super) fn vetro_paper(theme: &Theme) -> Hsla {
    let paper = theme.bg.blend(theme.composer.picker.fill.at(0.5));
    let a = if theme.glass.menus.is_none() { 1. } else if theme.composer.light { 0.84 } else { 0.76 };
    Hsla { a, ..paper }
}

/// The range keeps the menu's rim and shadow.
fn range_sheet(theme: &Theme) -> gpui::Div {
    let radius = 28.;
    let light = theme.composer.light;
    let mut sheet = theme.menu_sheet.clone();
    sheet.radius = radius;
    let (ground, alpha) = theme.glass.menus.map_or((sheet.fill.solid(), 1.), |m| (m.tint, m.fill));
    let shine = if light { gpui::black() } else { gpui::white() };
    let top = ground.blend(shine.opacity(0.06));
    let foot = ground;
    sheet.fill = crate::kit::css::Paint::Vertical(vec![(top.opacity(alpha), 0.), (foot.opacity(alpha), 1.)]);
    sheet.rim = None;
    sheet.edge = None;
    sheet.border = None;
    surface(&sheet, theme.corners).rounded(px(radius)).border_1()
        .border_color(shine.opacity(0.15))
}

fn tint(a: &model::Account, light: bool) -> Option<Hsla> {
    a.entry.preset.as_deref().and_then(|p| marks::preset_tint(p, light))
}

/// Meta's SVG has hard-coded fills. Render its alpha silhouette in the chosen ink
/// for neutral tiles and tinted accounts. Untinted Antigravity has its own spectrum.
pub(super) fn brand(provider: &str, color: Option<Hsla>, neutral: bool, side: f32, theme: &Theme) -> gpui::AnyElement {
    let light = theme.composer.light;
    let native = color.is_none() && !neutral;
    let ink = if neutral { gpui::hsla(0., 0., if light { 0.34 } else { 0.76 }, 1.) } else { color.unwrap_or_else(|| marks::tint(provider, theme.text, light)) };
    if (provider == "meta" && !native) || (provider == "antigravity" && native) {
        let image = masked_mark(provider, ink);
        if let Some(image) = image {
            return img(ImageSource::Render(image)).flex_none().size(px(side)).into_any_element();
        }
    }
    marks::mark(provider, ink, side)
}

fn masked_mark(provider: &str, ink: Hsla) -> Option<std::sync::Arc<gpui::RenderImage>> {
    thread_local! {
        static LOGOS: std::cell::RefCell<std::collections::HashMap<(&'static str, Hsla), std::sync::Arc<gpui::RenderImage>>> = Default::default();
    }
    let paths = marks::PATHS.iter().find(|(p, _)| *p == provider)?;
    LOGOS.with(|logos| {
        let key = (paths.0, ink);
        if let Some(img) = logos.borrow().get(&key) { return Some(img.clone()) }
        let rgba = gpui::Rgba::from(ink);
        let hex = format!("#{:02x}{:02x}{:02x}", (rgba.r * 255.) as u8, (rgba.g * 255.) as u8, (rgba.b * 255.) as u8);
        let source = paths.1.replace("__UID__", "v").replace("currentColor", "#fff");
        let fill = if provider == "antigravity" { "url(#spectrum)" } else { &hex };
        let svg = format!(r##"<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">
            <linearGradient id="spectrum" x2="95%" y2="50%"><stop stop-color="#27bb86"/><stop offset=".35" stop-color="#f8ca45"/><stop offset=".62" stop-color="#ff6260"/><stop offset=".88" stop-color="#3389fc"/></linearGradient>
            <mask id="logo" mask-type="alpha">{source}</mask><rect width="24" height="24" fill="{fill}" mask="url(#logo)"/></svg>"##);
        let image = crate::kit::faces::rasterize(&svg, 24., 4.)?;
        logos.borrow_mut().insert(key, image.clone());
        Some(image)
    })
}

fn badge(a: &model::Account, neutral: bool, side: f32, theme: &Theme) -> gpui::AnyElement {
    brand(super::labels::provider_id(a.entry.provider), tint(a, theme.composer.light), neutral, side, theme)
}

fn hint(d: gpui::Stateful<gpui::Div>, words: String, theme: &Theme) -> gpui::Stateful<gpui::Div> {
    let theme = theme.clone();
    d.tooltip(move |window, cx| tip(words.clone().into(), &theme, window, cx))
}

impl PickerView {
    fn model_action(&mut self, cx: &mut Context<Self>, f: impl FnOnce(&mut ModelPickerState) -> KeyOutcome<ModelCommit>) {
        if let PickerState::Model(m) = &mut self.state {
            let outcome = f(m).map(PickerCommit::Model);
            self.shown = None;
            self.emit(outcome, cx);
        }
    }

    fn vetro(&self, s: &ModelPickerState, ratio: f32, window: &Window, cx: &mut Context<Self>) -> gpui::Div {
        let (w, h, below) = crate::popover::vetro_layout(window);
        let width = s.width().min(w);
        let base = model_base(s);
        let room = list_room(s, h);
        let short = if s.step == ModelStep::Catalog { room < MODEL_ROW } else { h < base };
        let mut stack = div().id("mp-stack").relative().size_full().flex().flex_col().items_center()
            .when(!short, |d| d.overflow_hidden().when(!below, |d| d.justify_end()))
            .when(short, |d| d.overflow_y_scroll())
            .child(div().absolute().inset_0().on_mouse_down(MouseButton::Left, cx.listener(|_, _, _, cx| cx.emit(PickerEvent::Close))));
        if below {
            stack = stack.child(self.effort(s, width, ratio, cx));
        }
        if s.step == ModelStep::Catalog {
            let width = width.min(LIST_WIDTH);
            if below { stack = stack.child(div().flex_none().h(px(LIST_GAP))); }
            // One fixed surface for both the account header and the scrolling
            // rows. It follows the measured list, including a single result.
            let mut catalog = div().debug_selector(|| "mp-catalog".into()).flex().flex_none().flex_col().items_center()
                .w(px((width + 6.).min(w))).rounded(px(13.)).bg(vetro_paper(&self.theme));
            if let Some(scope) = &s.scope {
                catalog = catalog.child(div().id("mp-back").debug_selector(|| "mp-back".into()).occlude()
                    .flex().flex_none().items_center().gap(px(4.)).w(px(width)).h(px(back_height(s))).pb(px(5.))
                    .cursor_pointer().text_color(self.theme.muted).hover(|d| d.text_color(self.theme.text))
                    .child(icon("left").size(px(15.)))
                    .child(text(self.theme.font, 14., 20., 470., self.theme.text).min_w_0().truncate().child(scope.title.clone()))
                    .on_click(cx.listener(|this, _, _, cx| this.model_action(cx, |m| { m.back(); KeyOutcome::Handled }))));
            }
            let height = room.max(MODEL_ROW).min(list_height(s));
            stack = stack.child(catalog.child(self.model_list(s, width, height, cx)));
            if !below { stack = stack.child(div().flex_none().h(px(LIST_GAP))); }
        }
        if !below {
            stack = stack.child(self.effort(s, width, ratio, cx));
        }
        div().size_full().child(stack)
    }

    fn model_list(&self, s: &ModelPickerState, width: f32, height: f32, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let theme = &self.theme;
        let font = theme.font;
        let scope = s.scope.is_some();
        let tight = width < 310.;
        let small = width < 370.;
        let gap = if tight { 5. } else { 8. };
        let size = if tight { 14.5 } else if small { 16. } else { 17. };
        let meta = if tight { 12. } else { 13.5 };
        // GPUI clamps the offset during layout. Use that same offset for this
        // frame's edge fades when a filter or a resize shortens the list.
        let old = -f32::from(self.scroll.offset().y);
        let top = old.clamp(0., (s.rows.len() as f32 * MODEL_ROW - height).max(0.));
        if top != old { self.scroll.set_offset(point(px(0.), px(-top))); }
        let mut list = div().id("mp-list").debug_selector(|| "mp-list".into()).occlude()
            .on_scroll_wheel(cx.listener(|this, _, _, cx| {
                if this.keyboard_focus { this.keyboard_focus = false; cx.notify(); }
            }))
            .w(px(width)).max_w_full().h(px(height)).flex_none().overflow_y_scroll().track_scroll(&self.scroll).flex().flex_col();
        if s.rows.is_empty() {
            list = list.child(text(font, 15., MODEL_ROW, 420., theme.muted).text_center().truncate()
                .child(if s.loading { cadrega_i18n::t("shell.composer.loadingCatalog") } else { cadrega_i18n::t("shell.composer.noResults") }));
        }
        for (i, row) in s.rows.iter().enumerate() {
            let focused = self.keyboard_focus && s.focus == ModelFocus::Row(i);
            let checked = matches!(row, ModelRow::Model { checked: true, .. });
            let strong = focused || checked;
            let ink = theme.text.opacity(if strong { 1. } else { 0.80 });
            let muted = theme.text.opacity(if strong { 0.78 } else { 0.62 });
            let mut item = div().id(("mp-row", i)).debug_selector(move || format!("mp-row-{i}"))
                .flex().flex_none().items_center().gap(px(gap)).h(px(MODEL_ROW)).pr(px(if tight { 0. } else if small { 6. } else { 18. }))
                .opacity(row_opacity(i, s.rows.len(), top, height) * if row.focusable() { 1. } else { 0.56 })
                .rounded(px(9.)).overflow_hidden()
                .when(focused, |d| d.bg(theme.composer.picker_row_hover))
                .when(row.focusable(), |d| d.cursor_pointer()
                    .when(!self.keyboard_focus, |d| d.hover(|d| d.bg(theme.composer.picker_row_hover)))
                    .on_mouse_move(cx.listener(move |this, _, _, cx| this.hover_row(i, cx)))
                    .on_click(cx.listener(move |this, _, _, cx| this.model_action(cx, |m| m.activate(i)))));
            let pointer = div().flex().flex_none().justify_center().items_center().w(px(if tight { 16. } else { 22. }))
                .children(checked.then(|| icon("check").size(px(16.)).color(theme.accent)))
                .children((focused && !checked).then(|| text(font, 16., 20., 400., muted).child("↵")));
            if !matches!(row, ModelRow::CliUpdate { .. }) {
                item = item.child(pointer);
            }
            let caption = || text(font, size, 22., if checked { 500. } else { 430. }, ink)
                .flex_1().min_w_0().truncate();
            match row {
                ModelRow::Model { account, label, .. } => {
                    let a = &s.accounts[*account];
                    let quota = || tabular(text(font, meta - 1., 18., 400., muted)).flex_none()
                        .min_w(px(if tight { 0. } else { 31. })).text_right().child(a.quota());
                    if scope {
                        item = item.child(badge(a, false, 19., theme)).child(caption().child(a.entry.name.clone()))
                            .children(a.left.map(|_| quota()));
                    } else {
                        let multiple = s.multiple(a.entry.provider);
                        let account = div().id(("mp-account", i)).debug_selector(move || format!("mp-account-{i}"))
                            .flex().flex_none().items_center().gap(px(if tight { 4. } else { 7. })).h_full()
                            .max_w(px(width * if small { 0.49 } else { 0.56 })).min_w_0()
                            .child(text(font, meta, 18., 400., muted).min_w_0().truncate().child(a.entry.name.clone()))
                            .children(a.left.map(|_| quota()))
                            .when(multiple, |d| d.child(icon("right").size(px(13.)).color(muted))
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    cx.stop_propagation();
                                    this.model_action(cx, |m| { m.open_accounts(i); KeyOutcome::Handled });
                                })))
                            .when(!multiple, |d| d.pr(px(13. + gap)));
                        item = item.child(caption().child(label.clone())).child(account);
                    }
                }
                ModelRow::SignIn { account, .. } | ModelRow::Unavailable { account } => {
                    let a = &s.accounts[*account];
                    item = item
                        .child(badge(a, false, 19., theme)).child(caption().child(a.entry.name.clone()))
                        .child(text(font, meta, 18., 400., muted).truncate().child(a.note.clone().unwrap_or_else(|| cadrega_i18n::t("shell.composer.unavailable").into())));
                }
                ModelRow::CliUpdate { label, installed, latest, can_update, alt_newer_path, updating, updated, .. } => {
                    let first = i == 0 || !matches!(s.rows[i - 1], ModelRow::CliUpdate { .. });
                    let short = installed.strip_suffix(".0").unwrap_or(installed);
                    let versions = [("label", label.as_str()), ("installed", short), ("latest", latest.as_str())];
                    let message = if *updating {
                        cadrega_i18n::tf("shell.composer.cliUpdating", &[("label", label)])
                    } else if *updated {
                        cadrega_i18n::tf("shell.composer.cliUpdated", &[("label", label), ("installed", installed)])
                    } else if *can_update {
                        cadrega_i18n::tf("shell.composer.cliUpdate", &versions)
                    } else if alt_newer_path.is_some() {
                        cadrega_i18n::tf("shell.composer.cliUseCopy", &[("label", label), ("installed", short)])
                    } else {
                        cadrega_i18n::tf("shell.composer.cliAvailable", &versions)
                    };
                    let color = if focused { ink } else { muted };
                    let glyph = if *updated { "check" } else if *updating { "refresh" } else { "updateDownload" };
                    let tint = if *updated { theme.marks.pr_green } else { color };
                    item = item.relative().px(px(9.)).gap(px(8.)).opacity(row_opacity(i, s.rows.len(), top, height))
                        .when(first, |d| d.child(div().absolute().top_0().left(px(5.)).right(px(5.)).h(px(1.)).bg(theme.border)))
                        .child(icon(glyph).size(px(14.)).color(tint))
                        .child(tabular(text(font, 13., 18., 400., color)).flex_1().min_w_0().whitespace_normal().child(message));
                }
                action => {
                    let (glyph, words) = match action {
                        ModelRow::MoreModels => ("right", cadrega_i18n::t("shell.composer.moreModels")),
                        ModelRow::BackToModels => ("left", cadrega_i18n::t("shell.composer.models")),
                        ModelRow::ManageProviders => ("settings", cadrega_i18n::t("shell.composer.manageProviders")),
                        _ => ("settings", cadrega_i18n::t("shell.composer.defaultModel")),
                    };
                    item = item.child(icon(glyph).size(px(15.)).color(muted))
                        .child(text(font, 14., 20., 430., if focused { ink } else { muted }).truncate().child(words));
                }
            }
            list = list.child(item);
        }
        let id = if scope { "mp-accounts" } else if s.others { "mp-others" } else { "mp-models" };
        reveal(list, id)
    }

    /// The panel never takes key status. Draw the caret on the shaped query while the
    /// parent's keystroke route edits it. Scroll just enough to keep the caret in sight.
    fn query(&self, s: &ModelPickerState, size: f32, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let theme = &self.theme;
        let typed = !s.query.is_empty();
        let label = if typed { s.query.clone() } else if s.scope.is_some() { cadrega_i18n::t("shell.composer.searchAccounts").into() } else { cadrega_i18n::t("shell.composer.searchModels").into() };
        let mut f = gpui::font(theme.font.family(Tracking::Body));
        f.fallbacks = theme.font.fallbacks();
        f.weight = FontWeight(if typed { 500. } else { 440. });
        let selected = s.selected_all;
        let run = gpui::TextRun { len: label.len(), font: f, color: theme.text.opacity(if typed { 1. } else { 0.67 }),
            background_color: selected.then(|| theme.accent.opacity(0.32)), underline: None, strikethrough: None };
        let caret = theme.composer.caret;
        let cursor = s.cursor;
        let view = cx.entity().downgrade();
        let field = canvas(|_, _, _| (), move |bounds, _, window, cx| {
            let line = window.text_system().shape_line(label.into(), px(size), &[run], None);
            let x = line.x_for_index(cursor);
            let left = bounds.left() + px(2.) - (x + px(4.) - bounds.size.width).max(px(0.));
            window.with_content_mask(Some(ContentMask { bounds }), |window| {
                let origin = point(left, bounds.center().y - px(12.));
                if selected { let _ = line.paint_background(origin, px(24.), window, cx); }
                let _ = line.paint(origin, px(24.), window, cx);
                if !selected {
                    window.paint_quad(gpui::fill(Bounds::new(point(left + x - px(1.), bounds.center().y - px(10.)),
                        gpui::size(px(1.5), px(20.))), caret));
                }
            });
            if typed {
                window.on_mouse_event(move |e: &MouseDownEvent, phase, _, cx| {
                    if phase == gpui::DispatchPhase::Capture && e.button == MouseButton::Left && bounds.contains(&e.position) {
                        let at = line.closest_index_for_x(e.position.x - left);
                        let _ = view.update(cx, |this, cx| {
                            if let PickerState::Model(m) = &mut this.state && m.query.is_char_boundary(at) {
                                m.selected_all = false;
                                m.cursor = at;
                                cx.notify();
                            }
                        });
                    }
                });
            }
        }).size_full();
        div().id("mp-query").debug_selector(|| "mp-query".into()).relative().min_w_0().w(px(165.)).h_full().cursor_text().child(field)
            .child(div().absolute().bottom(px(5.)).w_full().h(px(1.)).bg(linear_gradient(90.,
                linear_color_stop(theme.text.opacity(0.39), 0.), linear_color_stop(theme.text.opacity(0.09), 1.))))
    }

    fn effort(&self, s: &ModelPickerState, width: f32, ratio: f32, cx: &mut Context<Self>) -> gpui::Div {
        let theme = &self.theme;
        let ink = &theme.composer;
        let light = ink.light;
        let active = s.active().map(|i| &s.accounts[i]);
        let color = active.and_then(|a| tint(a, light));
        let accent = color.unwrap_or_else(|| crate::kit::composer_ink::picker_accent(s.provider(), light));
        let trail = provider_trail(s.provider(), color);
        let levels = s.levels.len();
        let dragging = self.dragging_effort;
        let slider_focused = self.keyboard_focus && s.focus == ModelFocus::Range;
        let (effort, name) = s.heading();
        let expanded = s.step == ModelStep::Catalog;
        let size = if width < 380. { 15. } else { 19. };
        let typed = !s.query.is_empty();
        let mark = div().id("mp-brand").debug_selector(|| "mp-brand".into()).flex().flex_none()
            .w(px(32.)).h(px(36.)).items_center().justify_center().cursor_pointer()
            .child(brand(s.provider(), color, false, 24., theme))
            .on_click(cx.listener(|this, _, _, cx| this.model_action(cx, |m| { m.open_brand(); KeyOutcome::Handled })));
        let heading = div().id("mp-heading").debug_selector(|| "mp-heading".into()).flex().items_center().min_w_0().gap(px(7.)).h_full()
            .cursor_text().when(self.keyboard_focus && s.focus == ModelFocus::Heading, |d| d.border_b_1().border_color(accent))
            .child(text(theme.font, size, 24., 550., ink.picker_text).truncate().min_w_0().child(name))
            .child(text(theme.font, size, 24., 420., ink.picker_muted).flex_none().whitespace_nowrap().child(effort))
            .on_click(cx.listener(|this, _, _, cx| this.model_action(cx, |m| { m.toggle_models(); KeyOutcome::Handled })));
        // The right-hand button always closes search, including an empty
        // field or an account filter. Clearing the text keeps the list open.
        let toggle = div().id("mp-toggle").debug_selector(|| "mp-toggle".into())
            .flex().flex_none().size(px(36.)).items_center().justify_center().cursor_pointer()
            .rounded(px(12.)).hover(|d| d.bg(ink.picker_row_hover))
            .child(icon(if expanded { "close" } else { "up" }).size(px(if expanded { 19. } else { 16. })).color(ink.picker_muted))
            .on_click(cx.listener(|this, _, _, cx| this.model_action(cx, |m| {
                m.toggle_models();
                KeyOutcome::Handled
            })));
        let toggle = if expanded { hint(toggle, cadrega_i18n::t("shell.composer.closeSearch").into(), theme) } else { toggle };
        let head = div().flex().occlude().items_center().justify_center().h(px(44.)).flex_none().max_w_full().gap(px(4.))
            .px(px(4.)).rounded(px(22.)).bg(vetro_paper(theme))
            .when(!expanded, |d| d.child(mark).child(heading))
            .when(expanded, |d| {
                let lens = div().flex().flex_none().items_center().justify_center().w(px(32.)).h(px(36.));
                let d = if typed {
                    d.child(hint(lens.id("mp-clear").debug_selector(|| "mp-clear".into()).rounded(px(12.))
                        .cursor_pointer().hover(|d| d.bg(ink.picker_row_hover))
                        .child(icon("modelReset").size(px(16.)).color(ink.picker_muted))
                        .on_click(cx.listener(|this, _, _, cx| this.model_action(cx, |m| {
                            m.clear_query();
                            KeyOutcome::Handled
                        }))), cadrega_i18n::t("shell.composer.clearSearch").into(), theme))
                } else {
                    d.child(lens.id("mp-lens").debug_selector(|| "mp-lens".into()).child(icon("search").size(px(20.)).color(ink.picker_muted)))
                };
                d.child(self.query(s, size, cx))
            })
            .child(toggle)
            .children(s.supports_speed().then(|| hint(div().id("mp-speed").debug_selector(|| "mp-speed".into()).size(px(38.)).flex_none()
                .cursor_pointer().rounded(px(12.)).flex().justify_center().items_center()
                .when(s.speed(), |d| d.bg(accent.opacity(0.2)))
                .when(self.keyboard_focus && s.focus == ModelFocus::Speed, |d| d.border_1().border_color(accent))
                .hover(|d| d.bg(ink.picker_row_hover))
                .child(icon("bolt").size(px(19.)).color(if s.speed() { accent } else { ink.picker_muted }))
                .on_click(cx.listener(|this, _, _, cx| this.model_action(cx, ModelPickerState::toggle_speed))), s.speed_title(), theme)));
        let bounds_cell = self.slider_bounds.clone();
        let view_move = cx.entity().downgrade();
        let view_up = cx.entity().downgrade();
        let fast = s.speed();
        let max = s.levels.get(s.effort).is_some_and(|l| matches!(l.as_str(), "max" | "ultra"));
        let slider_canvas = canvas(
            move |bounds, _, _| {
                bounds_cell.set(bounds);
            },
            move |bounds: Bounds<Pixels>, _, window, _| {
                let pulse = if !(fast || max) { 0. } else if cfg!(test) || crate::motion::reduced_cached() { 0.75 } else {
                    static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
                    let t = START.get_or_init(std::time::Instant::now).elapsed().as_secs_f32();
                    window.request_animation_frame();
                    0.65 + 0.35 * (t * if fast { 2.73 } else { 1.9 }).sin()
                };
                paint_effort_slider(bounds, trail, levels, ratio, dragging, slider_focused, light, accent, pulse, window);
                let moved = view_move.clone();
                window.on_mouse_event(move |e: &MouseMoveEvent, phase, _, cx| {
                    if phase != gpui::DispatchPhase::Capture {
                        return;
                    }
                    let _ = moved.update(cx, |this, cx| {
                        if !this.dragging_effort {
                            return;
                        }
                        if e.pressed_button != Some(MouseButton::Left) {
                            this.dragging_effort = false;
                            this.drag_ratio = None;
                            cx.notify();
                            return;
                        }
                        this.set_effort_at(e.position.x, cx);
                    });
                });
                let released = view_up.clone();
                window.on_mouse_event(move |e: &MouseUpEvent, phase, _, cx| {
                    if phase != gpui::DispatchPhase::Capture || e.button != MouseButton::Left {
                        return;
                    }
                    let _ = released.update(cx, |this, cx| {
                        if this.dragging_effort {
                            this.dragging_effort = false;
                            this.drag_ratio = None;
                            cx.notify();
                        }
                    });
                });
            },
        )
        .absolute()
        .inset_0();

        let range = range_sheet(theme).occlude().id("mp-range").debug_selector(|| "mp-range".into())
            .relative().w_full().h(px(56.)).mt(px(10.)).flex_none()
            .when(dragging, |d| d.cursor_grabbing())
            .when(!dragging, |d| d.cursor_grab())
            .child(slider_canvas)
            .on_mouse_down(MouseButton::Left, cx.listener(|this, e: &MouseDownEvent, _, cx| {
                this.dragging_effort = true;
                this.keyboard_focus = false;
                this.set_effort_at(e.position.x, cx);
                cx.notify();
            }));
        div().flex().flex_none().flex_col().items_center().w(px(width)).max_w_full().h(px(model_base(s)))
            // The window already fades in. A second animation here can leave the
            // heading and its background translucent until the next input.
            .child(head)
            .when(!s.variants.is_empty(), |d| d.child(div().occlude().flex().mt(px(6.)).h(px(26.)).flex_none().items_center().max_w_full()
                .rounded(px(13.)).bg(vetro_paper(theme))
                .children(s.variants.iter().enumerate().map(|(i, (index, label))| {
                    let on = s.current() == s.models.get(*index);
                    text(theme.font, 13., 22., if on { 540. } else { 420. }, if on { theme.text } else { theme.muted }).id(("mp-context", i)).px(px(9.)).cursor_pointer()
                        .when(on || self.keyboard_focus && s.focus == ModelFocus::Context(i), |d| d.border_b_1().border_color(accent))
                        .child(label.clone()).on_click(cx.listener(move |this, _, _, cx| this.model_action(cx, |m| m.choose_variant(i))))
                }))))
            .when(levels > 0, |d| d.child(range))
    }
}

// Only the rows fade between lists. The background keeps its contrast
// through the transition, even when the popover gets no display ticks.
fn reveal<T: IntoElement + Styled + 'static>(item: T, id: &'static str) -> gpui::AnyElement {
    if cfg!(test) || crate::motion::reduced_cached() { return item.into_any_element() }
    let animation = gpui::Animation::new(Duration::from_millis(130)).with_easing(crate::motion::smooth);
    item.with_animation(id, animation, |d, k| d.opacity(0.35 + k * 0.65)).into_any_element()
}

fn thumb_position(motion: &mut Option<(Instant, f32, f32)>, goal: f32, dragging: bool, window: &Window) -> f32 {
    let now = Instant::now();
    if dragging || cfg!(test) || crate::motion::reduced_cached() {
        *motion = Some((now, goal, goal));
        return goal;
    }
    let (at, from, to) = *motion.get_or_insert((now, goal, goal));
    let t = now.duration_since(at).as_secs_f32() / 0.125;
    let value = from + (to - from) * crate::motion::smooth(t);
    if goal != to { *motion = Some((now, value, goal)); }
    if goal != to || (from != to && t < 1.) { window.request_animation_frame(); }
    value
}

const THUMB_INSET: f32 = 27.;

fn effort_ratio(x: f32, left: f32, width: f32) -> f32 {
    ((x - left - THUMB_INSET) / (width - 2. * THUMB_INSET).max(1.)).clamp(0., 1.)
}

pub(crate) fn effort_level_for_x(x: f32, left: f32, width: f32, levels: usize) -> usize {
    (effort_ratio(x, left, width) * levels.saturating_sub(1) as f32).round() as usize
}

fn provider_trail(provider: &str, tint: Option<Hsla>) -> [Hsla; 4] {
    if let Some(tint) = tint {
        return [tint.blend(Hsla::from(gpui::rgb(0x4253b3)).opacity(0.32)), tint, tint, tint.blend(gpui::white().opacity(0.54))];
    }
    let colors = match provider {
        "claude" => [0xb95636, 0xe47851, 0xef996b, 0xffca90],
        "codex" => [0x646ce9, 0x8983f1, 0xae8cf6, 0xdba8ff],
        "antigravity" => [0x3389fc, 0x27bb86, 0xf8ca45, 0xff6260],
        "grok" => [0x696f78, 0x8c929b, 0xa8aeb9, 0xdae0e6],
        "meta" => [0x175cd3, 0x2281ed, 0x49acff, 0x8ed8ff],
        // The stripes of Mistral's mark, bottom to top.
        "mistral" => [0xe10500, 0xfa500f, 0xff8205, 0xffaf00],
        _ => [0x727378, 0x94949b, 0xaeaeb7, 0xdad9de],
    };
    colors.map(|hex| gpui::rgb(hex).into())
}

#[allow(clippy::too_many_arguments)]
fn paint_effort_slider(bounds: Bounds<Pixels>, trail: [Hsla; 4], levels: usize, ratio: f32, dragging: bool,
    focused: bool, light: bool, accent: Hsla, pulse: f32, window: &mut Window) {
    let width = f32::from(bounds.size.width);
    let travel = width - THUMB_INSET * 2.;
    if travel < 1. { return }
    let start = f32::from(bounds.origin.x) + THUMB_INSET;
    let cy = bounds.center().y;
    let cx = start + travel * ratio;
    let pill = Bounds::new(point(px(start - 18.), cy - px(18.)), size(px(cx - start + 36.), px(36.)));
    let radii = Radii::all(px(18.));
    let clear = gpui::transparent_black();
    let glow = |color, blur| BoxShadow { color, offset: point(px(0.), px(0.)), blur_radius: px(blur), spread_radius: px(0.) };
    window.paint_shadows(pill, radii, &[glow(accent.opacity(0.36 + pulse * 0.31), 10. + 10. * pulse)]);
    // GPUI gradients take two stops. Mask consecutive bands of the same rounded
    // quad so the spectrum spans the current fill even on the first effort.
    let stops = [0., 0.37 - pulse * 0.14, 0.65 + pulse * 0.16, 1.];
    for i in 0..3 {
        let (a, b) = (stops[i], stops[i+1]);
        let band = Bounds::new(point(pill.origin.x + pill.size.width * a, pill.origin.y), size(pill.size.width * (b-a), pill.size.height));
        let gradient = linear_gradient(90., linear_color_stop(trail[i], a), linear_color_stop(trail[i+1], b));
        window.with_content_mask(Some(ContentMask { bounds: band }), |window| {
            window.paint_quad(quad(pill, radii, gradient, Edges::default(), clear, BorderStyle::Solid));
        });
    }
    let shine = linear_gradient(180., linear_color_stop(gpui::white().opacity(0.12), 0.), linear_color_stop(clear, 0.6));
    window.paint_quad(quad(pill, radii, shine, Edges::all(px(1.)), gpui::white().opacity(0.12), BorderStyle::Solid));
    for level in 0..levels {
        let x = start + travel * level as f32 / levels.saturating_sub(1).max(1) as f32;
        let dot = Bounds::new(point(px(x - 3.), cy - px(3.)), size(px(6.), px(6.)));
        let tick = if light && x > cx { gpui::black().opacity(0.36) } else { gpui::white().opacity(0.46) };
        window.paint_quad(quad(dot, Radii::all(px(3.)), tick, Edges::default(), clear, BorderStyle::Solid));
    }
    let r = if dragging { 17.5 } else { 16. };
    let thumb = Bounds::new(point(px(cx-r), cy-px(r)), size(px(2.*r), px(2.*r)));
    let circle = Radii::all(px(r));
    window.paint_shadows(thumb, circle, &[glow(accent.opacity(0.55 + pulse * 0.3), 6. + 5. * pulse), BoxShadow {
        offset: point(px(0.), px(2.)), ..glow(gpui::black().opacity(0.26), 3.)
    }]);
    let pearl = linear_gradient(165., linear_color_stop(gpui::white(), 0.), linear_color_stop(gpui::rgb(0xeeeeee), 1.));
    window.paint_quad(quad(thumb, circle, pearl, Edges::all(px(1.)), gpui::white().opacity(0.6), BorderStyle::Solid));
    if focused {
        window.paint_quad(quad(thumb.dilate(px(4.)), Radii::all(px(r + 4.)), clear, Edges::all(px(2.)), accent, BorderStyle::Solid));
    }
}

#[cfg(test)]
mod vetro_tests {
    use super::*;

    #[test]
    fn list_fades_only_at_overflow_and_keeps_keyboard_choices_fully_visible() {
        assert_eq!(row_opacity(0, 15, 0., LIST_HEIGHT), 1.);
        assert_eq!(row_opacity(5, 15, 0., LIST_HEIGHT), 1.);
        assert!((0.2..0.4).contains(&row_opacity(0, 15, 15., LIST_HEIGHT)));
        assert_eq!(row_opacity(4, 5, 0., 215.), 1.);
        for height in [MODEL_ROW, 90., 155., LIST_HEIGHT] {
            let mut top = 0.;
            for i in (0..15).chain((0..15).rev()) {
                top = list_offset(i, 15, top, height);
                assert_eq!(row_opacity(i, 15, top, height), 1., "row {i}, top {top}, height {height}");
            }
            assert_eq!(top, 0.);
        }
    }

    #[test]
    fn neutral_meta_pixels_and_native_antigravity_trail() {
        let gray = gpui::hsla(0., 0., 0.76, 1.);
        let image = masked_mark("meta", gray).unwrap();
        let pixels: Vec<_> = image.as_bytes(0).unwrap().chunks_exact(4).filter(|p| p[3] == 255).collect();
        assert!(pixels.len() > 200);
        assert!(pixels.iter().all(|p| p[0] == p[1] && p[1] == p[2]));
        let image = masked_mark("antigravity", gray).unwrap();
        let pixels: Vec<_> = image.as_bytes(0).unwrap().chunks_exact(4).filter(|p| p[3] == 255).collect();
        assert!(pixels.iter().any(|p| p[0] > p[2]));
        assert!(pixels.iter().any(|p| p[2] > p[0]));
        let native = provider_trail("antigravity", None);
        assert!(native.windows(2).all(|pair| pair[0] != pair[1]));
        assert_eq!(provider_trail("antigravity", Some(gray))[1], gray);
    }
}
