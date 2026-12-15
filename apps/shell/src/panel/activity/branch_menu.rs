//! The branch row's menu in the native Riepilogo: the folder's branches as its core reads them
//! (`git.branches`), filtered as the person types, the current one checked; a choice switches
//! to it (`git.checkout`), and a name no branch has is offered as «Crea branch «…»» (`git.checkout`
//! with `create`). The same calls as the composer's «Rami» (composer/host/events.rs).
//!
//! It opens inside the card, under the branch row: the card is a window that never takes the
//! keyboard (popover.rs), so while the menu is open its keys are read before the shell's window
//! dispatches them (`intercept_keystrokes`, card.rs), only while the card is the one pressed
//! last; a press anywhere else in the window gives them back. What Git refuses (changes that a
//! switch would overwrite) is said inside it, and the menu stays.
use serde_json::Value;

/// The branches as read: the current one and every one in the core's order (local first).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Branches {
    pub current: Option<String>,
    pub all: Vec<String>,
}

impl Branches {
    /// `git.branches`' answer (`GitBranches`, as the composer's «Rami» reads it).
    pub fn from_answer(value: &Value) -> Self {
        let current = value["current"].as_str().filter(|c| !c.is_empty()).map(str::to_owned);
        let all = value["branches"].as_array().map(|list| list.iter().filter_map(|b| b.as_str().map(str::to_owned)).collect()).unwrap_or_default();
        Self { current, all }
    }
}

/// A line of the menu.
#[derive(Clone, Debug, PartialEq)]
pub enum Entry {
    /// A branch, and whether it is the current one.
    Branch { name: String, current: bool },
    /// «Crea branch «name»».
    Create(String),
}

impl Entry {
    pub fn label(&self) -> String {
        match self {
            Entry::Branch { name, .. } => name.clone(),
            Entry::Create(name) => cadrega_i18n::tf("shell.panel.createBranch", &[("name", &(name).to_string())]),
        }
    }
}

/// The lines shown for what is typed: the branches whose name holds it (any case), the current
/// first, then the core's order; after them «Crea branch» for a valid name no branch has.
pub fn entries(branches: &Branches, query: &str) -> Vec<Entry> {
    let typed = query.trim();
    let needle = typed.to_lowercase();
    let current = branches.current.as_deref();
    let mut out: Vec<Entry> = branches
        .all
        .iter()
        .filter(|name| needle.is_empty() || name.to_lowercase().contains(&needle))
        .map(|name| Entry::Branch { name: name.clone(), current: Some(name.as_str()) == current })
        .collect();
    out.sort_by_key(|e| !matches!(e, Entry::Branch { current: true, .. }));
    if !typed.is_empty() && valid_name(typed) && !branches.all.iter().any(|name| name == typed) {
        out.push(Entry::Create(typed.to_string()));
    }
    out
}

/// A name Git takes for a new branch (git-check-ref-format, the rules a typed name can break).
pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name != "@"
        && !name.starts_with(['-', '/', '.'])
        && !name.ends_with(['/', '.'])
        && !name.ends_with(".lock")
        && !name.contains("..")
        && !name.contains("//")
        && !name.contains("@{")
        && !name.contains("/.")
        && !name.chars().any(|c| c.is_control() || c.is_whitespace() || matches!(c, '~' | '^' | ':' | '?' | '*' | '[' | '\\'))
}

/// What Git refused, as the menu says it: without the transport's «Error:», on its first lines,
/// short enough to read in the card.
pub fn refusal(error: &str) -> String {
    let text = error.trim().trim_start_matches("Error: ").trim_start_matches("error: ").trim();
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).take(2).collect();
    let joined = lines.join(" ");
    let words = if joined.is_empty() { cadrega_i18n::t("shell.panel.gitDeclinedTheBranchSwitch").to_string() } else { joined };
    if words.chars().count() > 160 { format!("{}…", words.chars().take(159).collect::<String>()) } else { words }
}

/// The menu while it is open: what is typed, the branches once read, the line under the
/// keyboard, a switch on its way, and what Git refused last.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct BranchMenu {
    pub query: String,
    pub branches: Option<Branches>,
    pub highlight: usize,
    pub busy: bool,
    pub error: Option<String>,
}

/// What a key did to the menu.
#[derive(Clone, Debug, PartialEq)]
pub enum Key {
    /// Taken (typed, moved): drawn again.
    Taken,
    /// Enter on a line.
    Choose(Entry),
    /// Escape: the menu closes, the card stays.
    Close,
    /// Not the menu's (a shortcut with ⌘ or ⌃): left to the window.
    Pass,
}

/// The most lines the menu shows at once.
pub const SHOWN: usize = 8;

impl BranchMenu {
    pub fn entries(&self) -> Vec<Entry> {
        self.branches.as_ref().map(|b| entries(b, &self.query)).unwrap_or_default()
    }

    /// A key of the shell's window while the menu is open: `key` as GPUI names it, `typed` the
    /// text it types, `command` with ⌘ or ⌃ held.
    pub fn key(&mut self, key: &str, typed: Option<&str>, command: bool) -> Key {
        let count = self.entries().len().min(SHOWN);
        match key {
            "escape" => return Key::Close,
            _ if command => return Key::Pass,
            "down" if count > 0 => self.highlight = (self.highlight + 1) % count,
            "up" if count > 0 => self.highlight = (self.highlight + count - 1) % count,
            "enter" => {
                return match self.entries().into_iter().nth(self.highlight) {
                    Some(entry) if !self.busy => Key::Choose(entry),
                    _ => Key::Taken,
                };
            }
            "backspace" => {
                self.query.pop();
                self.typed();
            }
            "tab" | "left" | "right" | "home" | "end" | "up" | "down" => {}
            _ => match typed.filter(|t| !t.is_empty() && t.chars().all(|c| !c.is_control())) {
                Some(text) => {
                    self.query.push_str(text);
                    self.typed();
                }
                None => return Key::Pass,
            },
        }
        Key::Taken
    }

    fn typed(&mut self) {
        self.highlight = 0;
        self.error = None;
    }
}
