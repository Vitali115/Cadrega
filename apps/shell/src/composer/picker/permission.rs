//! The permission's menu (PermissionPicker.tsx): the provider's modes, the one in use checked,
//! «prossimo turno» while a run keeps the old one, and an explicit confirmation before
//! «Accesso completo». The confirmation is the store's (`confirm_full_access`): choosing full
//! access asks it, and only `ConfirmFullAccess(true)` applies it.
use super::super::keys::{KeyOutcome, PickerKey, step};
use super::super::labels::{PermissionOption, picker_permission_modes, provider_label};
use super::super::models::PermissionMode;
use super::super::state::ComposerSnapshot;
use cadrega_core_client::Provider;

#[derive(Clone, Debug, PartialEq)]
pub enum PermissionCommit {
    /// A mode; full access first asks for its confirmation (the store's).
    Choose(PermissionMode),
    /// The answer to the confirmation: «Abilita accesso completo», or «Annulla» (back to the list).
    Confirm(bool),
    /// Esc during the confirmation: no, and the menu closes (PermissionPicker.tsx).
    Dismiss,
}

/// The two buttons of the confirmation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConfirmButton {
    Cancel,
    Enable,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PermissionPickerState {
    pub provider: Provider,
    pub rows: Vec<PermissionOption>,
    /// The mode the chat (or the new chat's draft) has chosen.
    pub mode: PermissionMode,
    /// The mode the running turn still uses, while it differs: «Prossimo turno · attivo: …».
    pub active: Option<PermissionMode>,
    pub running: bool,
    pub highlight: Option<usize>,
    /// The store asks to confirm full access.
    pub confirming: bool,
    pub confirm_focus: ConfirmButton,
    pub notice: Option<String>,
}

impl PermissionPickerState {
    pub fn new(snapshot: &ComposerSnapshot, provider: Provider) -> Self {
        let rows = picker_permission_modes(provider, snapshot.catalog.as_ref());
        let mut s = PermissionPickerState {
            provider,
            rows,
            mode: PermissionMode::Ask,
            active: None,
            running: false,
            highlight: None,
            confirming: false,
            confirm_focus: ConfirmButton::Cancel,
            notice: None,
        };
        s.sync(snapshot);
        // Popover.tsx focuses the first row on open, not the mode in use.
        s.highlight = (!s.rows.is_empty()).then_some(0);
        s
    }

    /// Follows the store: the mode chosen, the run's, and the confirmation.
    pub fn sync(&mut self, snapshot: &ComposerSnapshot) {
        self.mode = mode_of(snapshot, self.provider);
        self.running = snapshot.footer.running;
        self.active = snapshot.footer.active_permission;
        let confirming = snapshot.confirm_full_access;
        if confirming && !self.confirming {
            self.confirm_focus = ConfirmButton::Cancel;
        }
        self.confirming = confirming;
        self.notice = snapshot.notice.clone();
    }

    /// A run that keeps another mode until its next turn.
    pub fn pending(&self) -> bool {
        self.running && self.active.is_some_and(|a| a != self.mode)
    }

    pub fn heading(&self) -> String {
        cadrega_i18n::tf("shell.composer.howShouldActionsBeApproved", &[("value", &(provider_label(self.provider)).to_string())])
    }

    /// The note under the rows while a run is under way.
    pub fn running_note(&self) -> Option<String> {
        self.running.then(|| {
            if self.provider != Provider::Claude {
                cadrega_i18n::tf("shell.composer.changesApplyNextTurnThey", &[("value", &(provider_label(self.provider)).to_string())])
            } else {
                cadrega_i18n::t("shell.composer.claudeAppliesSupportedChangesTo").into()
            }
        })
    }

    pub fn confirm_title(&self) -> String {
        let label = self.rows.iter().find(|r| r.mode == PermissionMode::FullAccess).map_or(cadrega_i18n::t("shell.composer.fullAccess"), |r| r.label);
        cadrega_i18n::tf("shell.composer.enable", &[("label", &(label).to_string())])
    }
    pub fn confirm_body_label() -> &'static str { cadrega_i18n::t("shell.composer.theProviderCanAccessThe") }
    pub fn confirm_running_label() -> &'static str { cadrega_i18n::t("shell.composer.ifTheProcessCantApply") }

    /// What choosing a row does: a mode is applied and the menu closes; full access from another
    /// mode goes through the confirmation (the store's), full access again changes nothing.
    pub fn choose(&self, i: usize) -> KeyOutcome<PermissionCommit> {
        match self.rows.get(i) {
            None => KeyOutcome::Handled,
            Some(row) if row.mode == PermissionMode::FullAccess && self.mode == PermissionMode::FullAccess => KeyOutcome::Close,
            Some(row) => KeyOutcome::Commit(PermissionCommit::Choose(row.mode)),
        }
    }

    pub fn handle_key(&mut self, key: &PickerKey) -> KeyOutcome<PermissionCommit> {
        if self.confirming {
            return match key {
                PickerKey::Escape => KeyOutcome::Commit(PermissionCommit::Dismiss),
                PickerKey::Tab | PickerKey::BackTab | PickerKey::Left | PickerKey::Right => {
                    self.confirm_focus = match self.confirm_focus {
                        ConfirmButton::Cancel => ConfirmButton::Enable,
                        ConfirmButton::Enable => ConfirmButton::Cancel,
                    };
                    KeyOutcome::Handled
                }
                PickerKey::Enter => KeyOutcome::Commit(PermissionCommit::Confirm(self.confirm_focus == ConfirmButton::Enable)),
                PickerKey::Text(t) if t == " " => KeyOutcome::Commit(PermissionCommit::Confirm(self.confirm_focus == ConfirmButton::Enable)),
                _ => KeyOutcome::Handled,
            };
        }
        let enabled = vec![true; self.rows.len()];
        match key {
            PickerKey::Escape => KeyOutcome::Close,
            PickerKey::Down | PickerKey::Tab => {
                self.highlight = step(&enabled, self.highlight, 1, true);
                KeyOutcome::Handled
            }
            PickerKey::Up | PickerKey::BackTab => {
                self.highlight = step(&enabled, self.highlight, -1, true);
                KeyOutcome::Handled
            }
            PickerKey::Home => {
                self.highlight = (!self.rows.is_empty()).then_some(0);
                KeyOutcome::Handled
            }
            PickerKey::End => {
                self.highlight = self.rows.len().checked_sub(1);
                KeyOutcome::Handled
            }
            PickerKey::Enter => self.highlight.map_or(KeyOutcome::Handled, |i| self.choose(i)),
            // Digits 1–4 still pick a row; the reference shows no numbers.
            PickerKey::Text(t) if t.len() == 1 && ("1"..="4").contains(&t.as_str()) => {
                let i = t.parse::<usize>().unwrap_or(1) - 1;
                if i < self.rows.len() {
                    self.highlight = Some(i);
                }
                self.choose(i)
            }
            PickerKey::Text(_) | PickerKey::Backspace => KeyOutcome::Handled,
            _ => KeyOutcome::Ignored,
        }
    }
}

/// The mode the chat has for its provider: the footer's (the chat's own, as its core says it)
/// or, on a new chat, which has no footer, the draft's for that provider; «ask» with neither.
/// What the control shows and what `conversation.create` is sent both come from here.
pub fn mode_of(snapshot: &ComposerSnapshot, provider: Provider) -> PermissionMode {
    snapshot
        .footer
        .next_permission
        .or_else(|| snapshot.draft.permissions.get(super::super::labels::provider_id(provider)).copied())
        .unwrap_or(PermissionMode::Ask)
}
