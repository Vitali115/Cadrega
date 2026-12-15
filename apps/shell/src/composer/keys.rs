//! The keys the composer's popovers answer. A popover is a window that never takes the key
//! (popover.rs): the window under it keeps the keyboard and hands each keystroke to the
//! popover in front through `handle_key`, which answers with what happened.
use gpui::Keystroke;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PickerKey {
    Up,
    Down,
    Left,
    Right,
    AltLeft,
    AltRight,
    Home,
    End,
    PageUp,
    PageDown,
    Enter,
    Escape,
    Tab,
    BackTab,
    Backspace,
    Delete,
    SelectAll,
    /// ⌥↑ / ⌥↓: move the highlighted row (the Stash's order).
    MoveUp,
    MoveDown,
    /// ⌫ with ⌘: remove the highlighted row.
    Remove,
    /// A character typed into the popover's search.
    Text(String),
    /// A key with no meaning in a popover that would still move or edit the field behind it
    /// (⌘←, ⌘→, ⌘⌦): taken by the popovers that hold the keyboard.
    Other,
}

impl PickerKey {
    /// The key a window heard, as a popover reads it. ⌘ and ⌃ chords are the window's own
    /// (shortcuts), except ⌘⌫; `None` lets the window handle the keystroke.
    pub fn from_keystroke(k: &Keystroke) -> Option<Self> {
        let m = &k.modifiers;
        let key = k.key.as_str();
        if m.platform {
            return match key {
                "backspace" => Some(PickerKey::Remove),
                "up" => Some(PickerKey::Home),
                "down" => Some(PickerKey::End),
                "left" | "right" | "delete" => Some(PickerKey::Other),
                _ => None,
            };
        }
        if m.control || m.function {
            return None;
        }
        Some(match key {
            "up" if m.alt => PickerKey::MoveUp,
            "down" if m.alt => PickerKey::MoveDown,
            "up" => PickerKey::Up,
            "down" => PickerKey::Down,
            "left" => PickerKey::Left,
            "right" => PickerKey::Right,
            "home" => PickerKey::Home,
            "end" => PickerKey::End,
            "pageup" => PickerKey::PageUp,
            "pagedown" => PickerKey::PageDown,
            "enter" => PickerKey::Enter,
            "escape" => PickerKey::Escape,
            "tab" if m.shift => PickerKey::BackTab,
            "tab" => PickerKey::Tab,
            "backspace" => PickerKey::Backspace,
            "space" => PickerKey::Text(" ".into()),
            _ => {
                let typed = k.key_char.clone().filter(|c| !c.is_empty() && !c.chars().any(char::is_control))?;
                PickerKey::Text(typed)
            }
        })
    }
}

/// What a popover did with a key.
#[derive(Clone, Debug, PartialEq)]
pub enum KeyOutcome<C> {
    /// Not the popover's: the window handles it (the editor types it, a shortcut runs).
    Ignored,
    /// Handled inside the popover: its highlight, its search, a confirmation step.
    Handled,
    /// The popover closes with nothing chosen.
    Close,
    /// A choice: the popover's owner applies it (and closes the popover unless it stays).
    Commit(C),
}

impl<C> KeyOutcome<C> {
    pub fn map<D>(self, f: impl FnOnce(C) -> D) -> KeyOutcome<D> {
        match self {
            KeyOutcome::Ignored => KeyOutcome::Ignored,
            KeyOutcome::Handled => KeyOutcome::Handled,
            KeyOutcome::Close => KeyOutcome::Close,
            KeyOutcome::Commit(c) => KeyOutcome::Commit(f(c)),
        }
    }
    pub fn consumed(&self) -> bool {
        !matches!(self, KeyOutcome::Ignored)
    }
}

/// The next row the highlight goes to from `from`, `dir` rows on (±1), over the rows that can
/// take it (`enabled`): wrapping round the ends, or held at them.
pub fn step(enabled: &[bool], from: Option<usize>, dir: i32, wrap: bool) -> Option<usize> {
    let n = enabled.len();
    if n == 0 || !enabled.iter().any(|e| *e) {
        return None;
    }
    let Some(from) = from.filter(|i| *i < n) else {
        return if dir >= 0 { first(enabled) } else { last(enabled) };
    };
    let mut i = from as i64;
    for _ in 0..n {
        i += dir.signum() as i64;
        if i < 0 || i >= n as i64 {
            if !wrap {
                return Some(from).filter(|f| enabled[*f]).or_else(|| if dir >= 0 { last(enabled) } else { first(enabled) });
            }
            i = i.rem_euclid(n as i64);
        }
        if enabled[i as usize] {
            return Some(i as usize);
        }
    }
    Some(from)
}

pub fn first(enabled: &[bool]) -> Option<usize> {
    enabled.iter().position(|e| *e)
}

pub fn last(enabled: &[bool]) -> Option<usize> {
    enabled.iter().rposition(|e| *e)
}
