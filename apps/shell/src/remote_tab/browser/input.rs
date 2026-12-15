//! The shell's socket labels each browser input before it is written. A release,
//! an inertial wheel sample and an IME commit keep the start of their own gesture.
use super::Envelope;
use serde_json::Value;

pub(crate) fn modifier_names(m: &gpui::Modifiers) -> Vec<&'static str> {
    [(m.shift, "shift"), (m.control, "control"), (m.alt, "alt"), (m.platform, "meta")]
        .into_iter().filter_map(|(on, name)| on.then_some(name)).collect()
}

pub(crate) fn mouse_modifiers(modifiers: &gpui::Modifiers, held: Option<gpui::MouseButton>) -> Vec<&'static str> {
    let mut names = modifier_names(modifiers);
    match held {
        Some(gpui::MouseButton::Left) => names.push("leftButtonDown"),
        Some(gpui::MouseButton::Right) => names.push("rightButtonDown"),
        Some(gpui::MouseButton::Middle) => names.push("middleButtonDown"),
        _ => {}
    }
    names
}

/// A viewer's own HTML field can report on the same socket as the mini's field.
pub(crate) fn accepts_field_report(
    message: &crate::protocol::FromHelper,
    current: impl FnOnce(&str) -> Option<Envelope>,
) -> bool {
    use crate::protocol::FromHelper::{Caret, Field};
    let (id, reported) = match message {
        Caret { id, browser_target, .. } | Field { id, browser_target, .. } => (id, browser_target),
        _ => return true,
    };
    !crate::remote_tab::is_browser(id)
        || reported.as_ref().is_some_and(|target| current(id).as_ref() == Some(target))
}

// Clipboard operations have a dedicated route to the Computer whose window the person is using.
fn clipboard_edit(key: &Value) -> Option<&'static str> {
    match (key["code"].as_str(), key["modifiers"].as_u64()) {
        (Some("KeyC"), Some(4)) => return Some("copy"),
        (Some("KeyX"), Some(4)) => return Some("cut"),
        (Some("KeyV"), Some(4 | 12 | 13)) => return Some("paste"), // ⌘V, ⇧⌘V, ⌥⇧⌘V
        _ => {}
    }
    key["commands"].as_array()?.iter().filter_map(Value::as_str).find_map(|command| {
        if command.eq_ignore_ascii_case("pasteAndMatchStyle") {
            return Some("paste");
        }
        ["cut", "copy", "paste"].into_iter().find(|name| command.eq_ignore_ascii_case(name))
    })
}

#[derive(Default)]
pub(crate) struct Input {
    current: Option<Envelope>,
    binding: u64,
    press: Option<u64>,
    scroll: Option<u64>,
    composition: Option<u64>,
}

impl Input {
    /// True when a gesture the person actually began was interrupted.
    pub fn bind(&mut self, target: Option<Envelope>) -> bool {
        if self.current == target { return false; }
        let interrupted = self.current.is_some() && [self.press,self.scroll,self.composition].contains(&Some(self.binding));
        self.binding += 1;
        self.current = target;
        interrupted
    }

    pub fn stamp(&mut self, value: &mut Value) -> Result<(), &'static str> {
        let kind = value["type"].as_str().unwrap_or_default();
        let event = value.pointer("/event/type").and_then(Value::as_str).unwrap_or_default();
        let current = self.current.as_ref().map(|_| self.binding);
        let start = match (kind, event) {
            ("surface.input", "mouseDown") => { self.press = current; self.press }
            ("surface.input", "mouseUp") => self.press.take(),
            ("surface.input", "mouseMove") if self.press.is_some() => self.press,
            ("surface.scroll", _) => {
                if value["phase"] == 1 { self.scroll = current; }
                if value["momentum"] == 3 { self.scroll.take() } else { self.scroll }
            }
            ("surface.compose", _) => {
                if self.composition.is_none() { self.composition = current; }
                self.composition
            }
            ("surface.commit", _) => self.composition.take().or(current),
            ("surface.input" | "surface.key" | "surface.edit", _) => current,
            _ => return Ok(()),
        };
        if current.is_none() || start != current { return Err("browser-input"); }
        if kind == "surface.key" {
            if value["commands"].as_array().is_some_and(|commands| commands.iter().any(|c| c == "yank")) {
                return Err("browser-yank");
            }
            if let Some(action) = clipboard_edit(value) {
                *value = serde_json::json!({"type": "surface.edit", "id": value["id"], "action": action});
            }
        }
        value["browserTarget"] = serde_json::to_value(&self.current).expect("browser target");
        Ok(())
    }
}
