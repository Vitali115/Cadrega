//! Who answers a key (docs/shell.md, "Keys"). In this order, and nothing else decides:
//!
//! 1. The shell's own bindings (main.rs: ⌘Q, ⌃⌘ and an arrow, Escape in the Panoramica)
//!    and ⌘ pressed twice. GPUI matches bindings before any element hears the key, so no
//!    page and no field ever sees these.
//! 2. A native field with the keyboard (the browser's address): its own bindings, then
//!    text through its input handler.
//! 3. The surface with the keyboard: every other key. Text and compositions go through the
//!    window's input handler (an input method first); ⌘ and ⌃ chords go as key events
//!    through the DevTools protocol with the editing commands macOS binds to them
//!    (`chord`), so the page has them first and Chromium runs the command when the page
//!    leaves it, as in Chrome; other keys go as Electron's input events.
//! 4. What the page leaves of a ⌘ or ⌃ chord comes back as `shortcut` (the renderer's
//!    surfaces/protocol.ts says which), and the shell runs its bindings for it (⌘N, ⌘K,
//!    ⌘,, ⌘B). With no surface holding the keyboard, chords go to them at once.
//!
//! A page may take any key but those of (1).

/// A key as the DevTools protocol's `Input.dispatchKeyEvent` has it.
#[derive(Clone, Debug, PartialEq)]
pub struct Chord {
    pub key: String,
    pub code: String,
    pub key_code: u32,
    /// Alt 1, Ctrl 2, Meta 4, Shift 8.
    pub modifiers: u32,
    /// What Chromium runs if the page does not prevent the key.
    pub commands: Vec<&'static str>,
}

/// A ⌘ or ⌃ chord for the page, with the commands of macOS's standard key bindings
/// (StandardKeyBinding.dict) that Chromium runs in a field. None for other keys.
pub fn chord(key: &str, shift: bool, alt: bool, ctrl: bool, meta: bool) -> Option<Chord> {
    if !meta && !ctrl {
        return None;
    }
    let (dom, code, key_code) = dom_key(key)?;
    let modifiers = alt as u32 | (ctrl as u32) << 1 | (meta as u32) << 2 | (shift as u32) << 3;
    let commands: &[&'static str] = match (key, shift, alt, ctrl, meta) {
        ("a", false, false, false, true) => &["selectAll"],
        ("c", false, false, false, true) => &["copy"],
        ("x", false, false, false, true) => &["cut"],
        ("v", false, false, false, true) => &["paste"],
        ("v", true, true, false, true) => &["pasteAndMatchStyle"],
        ("z", false, false, false, true) => &["undo"],
        ("z", true, false, false, true) => &["redo"],
        ("left", false, false, false, true) => &["moveToLeftEndOfLine"],
        ("left", true, false, false, true) => &["moveToLeftEndOfLineAndModifySelection"],
        ("right", false, false, false, true) => &["moveToRightEndOfLine"],
        ("right", true, false, false, true) => &["moveToRightEndOfLineAndModifySelection"],
        ("up", false, false, false, true) => &["moveToBeginningOfDocument"],
        ("up", true, false, false, true) => &["moveToBeginningOfDocumentAndModifySelection"],
        ("down", false, false, false, true) => &["moveToEndOfDocument"],
        ("down", true, false, false, true) => &["moveToEndOfDocumentAndModifySelection"],
        ("backspace", false, false, false, true) => &["deleteToBeginningOfLine"],
        ("delete", false, false, false, true) => &["deleteToEndOfLine"],
        ("a", false, false, true, false) => &["moveToBeginningOfParagraph"],
        ("a", true, false, true, false) => &["moveToBeginningOfParagraphAndModifySelection"],
        ("e", false, false, true, false) => &["moveToEndOfParagraph"],
        ("e", true, false, true, false) => &["moveToEndOfParagraphAndModifySelection"],
        ("b", false, false, true, false) => &["moveBackward"],
        ("b", true, false, true, false) => &["moveBackwardAndModifySelection"],
        ("f", false, false, true, false) => &["moveForward"],
        ("f", true, false, true, false) => &["moveForwardAndModifySelection"],
        ("p", false, false, true, false) => &["moveUp"],
        ("p", true, false, true, false) => &["moveUpAndModifySelection"],
        ("n", false, false, true, false) => &["moveDown"],
        ("n", true, false, true, false) => &["moveDownAndModifySelection"],
        ("d", false, false, true, false) => &["deleteForward"],
        ("h", false, false, true, false) => &["deleteBackward"],
        ("k", false, false, true, false) => &["deleteToEndOfParagraph"],
        ("o", false, false, true, false) => &["insertNewlineIgnoringFieldEditor", "moveBackward"],
        ("t", false, false, true, false) => &["transpose"],
        ("y", false, false, true, false) => &["yank"],
        ("v", false, false, true, false) => &["pageDown"],
        _ => &[],
    };
    Some(Chord { key: dom, code, key_code, modifiers, commands: commands.to_vec() })
}

/// GPUI's name for a key as the DOM's `key` and `code` and Windows' virtual key code, which
/// Chromium reads `keyCode` from. None for what has no fixed place (another layout's
/// letters), which goes to the page as Electron's input event instead.
fn dom_key(key: &str) -> Option<(String, String, u32)> {
    let named = |dom: &str, code: &str, vk: u32| Some((dom.to_string(), code.to_string(), vk));
    let mut chars = key.chars();
    if let (Some(c), None) = (chars.next(), chars.next()) {
        if c.is_ascii_lowercase() {
            let upper = c.to_ascii_uppercase();
            return Some((c.to_string(), format!("Key{upper}"), upper as u32));
        }
        if c.is_ascii_digit() {
            return Some((c.to_string(), format!("Digit{c}"), c as u32));
        }
        let (code, vk) = match c {
            ',' => ("Comma", 188),
            '.' => ("Period", 190),
            '/' => ("Slash", 191),
            ';' => ("Semicolon", 186),
            '\'' => ("Quote", 222),
            '[' => ("BracketLeft", 219),
            ']' => ("BracketRight", 221),
            '\\' => ("Backslash", 220),
            '`' => ("Backquote", 192),
            '-' => ("Minus", 189),
            '=' => ("Equal", 187),
            _ => return None,
        };
        return named(&c.to_string(), code, vk);
    }
    match key {
        "enter" => named("Enter", "Enter", 13),
        "tab" => named("Tab", "Tab", 9),
        "backspace" => named("Backspace", "Backspace", 8),
        "delete" => named("Delete", "Delete", 46),
        "escape" => named("Escape", "Escape", 27),
        "space" => named(" ", "Space", 32),
        "left" => named("ArrowLeft", "ArrowLeft", 37),
        "up" => named("ArrowUp", "ArrowUp", 38),
        "right" => named("ArrowRight", "ArrowRight", 39),
        "down" => named("ArrowDown", "ArrowDown", 40),
        "home" => named("Home", "Home", 36),
        "end" => named("End", "End", 35),
        "pageup" => named("PageUp", "PageUp", 33),
        "pagedown" => named("PageDown", "PageDown", 34),
        f if f.len() <= 3 && f.starts_with('f') => {
            let n: u32 = f[1..].parse().ok().filter(|n| (1..=24).contains(n))?;
            Some((format!("F{n}"), format!("F{n}"), 111 + n))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chords_carry_macos_editing_commands() {
        let copy = chord("c", false, false, false, true).unwrap();
        assert_eq!((copy.key.as_str(), copy.code.as_str(), copy.key_code, copy.modifiers), ("c", "KeyC", 67, 4));
        assert_eq!(copy.commands, ["copy"]);
        assert_eq!(chord("z", true, false, false, true).unwrap().commands, ["redo"]);
        assert_eq!(chord("z", true, false, false, true).unwrap().modifiers, 12);
        assert_eq!(chord("left", true, false, false, true).unwrap().commands, ["moveToLeftEndOfLineAndModifySelection"]);
        assert_eq!(chord("k", false, false, true, false).unwrap().commands, ["deleteToEndOfParagraph"]);
        // A window's shortcut has no command: the page has it, and passes it on if it leaves it.
        let k = chord("k", false, false, false, true).unwrap();
        assert!(k.commands.is_empty());
        assert_eq!(chord(",", false, false, false, true).unwrap().code, "Comma");
        assert_eq!(chord("f5", false, false, true, false).unwrap().key_code, 116);
    }

    #[test]
    fn only_chords() {
        assert_eq!(chord("a", false, false, false, false), None);
        assert_eq!(chord("a", true, true, false, false), None);
        // A letter of another layout has no fixed place.
        assert_eq!(chord("é", false, false, false, true), None);
    }
}
