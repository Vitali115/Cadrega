//! A chat named with its Computer, as `packages/contracts/src/projects.ts` names it (`ChatKey`):
//! one window shows the chats of this Mac's core and of every paired Computer
//! (`.test-data/connect/guscio-centrale.md`, §6), so a chat is never a bare id there.
//!
//! - `Computer::Here` is this Mac's own core; `Computer::Paired` a Computer by its pinned key (43
//!   base64url characters). Never a name, a folder or what is in front.
//! - As text, where a string is needed (a surface's id, the shell's messages, what is saved): the
//!   bare id for this Mac's chats, `<pin>/chat/<id>` for a paired Computer's. A core's own ids never
//!   hold `/`, so every id saved before is already the text of its own chat.
//! - Parsing knows exactly those two forms; a qualified text that is not one is no chat, never read
//!   as this Mac's. The tests share their vectors with the contracts' (`chat-keys.json`).
//! - What talks to this Mac's core takes the id `ChatKey::here_id` gives, which a paired
//!   Computer's chat does not have: such a chat cannot reach the local core's commands.
use std::fmt;

/// A Computer's pinned key: 43 base64url characters.
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Pin(String);

impl Pin {
    pub fn new(text: &str) -> Option<Pin> {
        (text.len() == 43 && text.bytes().all(base64url)).then(|| Pin(text.to_owned()))
    }
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for Pin {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// Where a chat runs.
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Computer {
    Here,
    Paired(Pin),
}

impl Computer {
    pub fn is_here(&self) -> bool {
        matches!(self, Computer::Here)
    }
    pub fn pin(&self) -> Option<&Pin> {
        match self {
            Computer::Here => None,
            Computer::Paired(pin) => Some(pin),
        }
    }
}

/// A chat with its Computer.
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ChatKey {
    computer: Computer,
    id: String,
}

/// A chat's id letters: letters, digits, `-` and `_`, 1 to 128 (the contracts' `CHAT_ID`).
pub fn chat_id(id: &str) -> bool {
    (1..=128).contains(&id.len()) && id.bytes().all(base64url)
}

fn base64url(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'
}

impl ChatKey {
    pub fn new(computer: Computer, id: &str) -> Option<ChatKey> {
        chat_id(id).then(|| ChatKey { computer, id: id.to_owned() })
    }

    /// A chat of this Mac's own core.
    pub fn here(id: &str) -> Option<ChatKey> {
        ChatKey::new(Computer::Here, id)
    }

    pub fn computer(&self) -> &Computer {
        &self.computer
    }

    /// The id on its own Computer: meaningful only with `computer()`.
    pub fn id(&self) -> &str {
        &self.id
    }

    /// The id to give this Mac's core, for a chat of this Mac only.
    pub fn here_id(&self) -> Option<&str> {
        self.computer.is_here().then_some(self.id.as_str())
    }

    /// The text of a chat: its bare id here, `<pin>/chat/<id>` for a paired Computer's.
    pub fn text(&self) -> String {
        match &self.computer {
            Computer::Here => self.id.clone(),
            Computer::Paired(pin) => format!("{pin}/chat/{}", self.id),
        }
    }

    /// The chat a text names, or none: exactly a bare id or `<pin>/chat/<id>`.
    pub fn parse(text: &str) -> Option<ChatKey> {
        if !text.contains('/') {
            return ChatKey::here(text);
        }
        let mut parts = text.split('/');
        let (pin, kind, id) = (parts.next()?, parts.next()?, parts.next()?);
        if parts.next().is_some() || kind != "chat" {
            return None;
        }
        ChatKey::new(Computer::Paired(Pin::new(pin)?), id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_vectors_of_the_contracts() {
        let doc: serde_json::Value = serde_json::from_str(include_str!("../../../packages/contracts/src/fixtures/chat-keys.json")).unwrap();
        let vectors = doc["vectors"].as_array().unwrap();
        assert!(vectors.len() >= 20);
        for vector in vectors {
            let why = vector["why"].as_str().unwrap();
            let text = vector["text"].as_str().unwrap();
            let key = ChatKey::parse(text);
            match vector["key"].as_object() {
                None => assert!(key.is_none(), "{why}: {text:?} should name no chat"),
                Some(expected) => {
                    let key = key.unwrap_or_else(|| panic!("{why}: {text:?} should name a chat"));
                    assert_eq!(key.id(), expected["id"].as_str().unwrap(), "{why}");
                    let computer = match key.computer() {
                        Computer::Here => "here".to_owned(),
                        Computer::Paired(pin) => pin.to_string(),
                    };
                    assert_eq!(computer, expected["computer"].as_str().unwrap(), "{why}");
                    assert_eq!(key.text(), text, "{why}: a text read is its own canonical text");
                }
            }
        }
    }

    #[test]
    fn a_paired_computers_chat_has_no_id_for_this_macs_core() {
        let here = ChatKey::here("x").unwrap();
        let there = ChatKey::new(Computer::Paired(Pin::new(&"A".repeat(43)).unwrap()), "x").unwrap();
        assert_eq!(here.here_id(), Some("x"));
        assert_eq!(there.here_id(), None);
        assert_ne!(here, there);
        assert_ne!(there, ChatKey::new(Computer::Paired(Pin::new(&"B".repeat(43)).unwrap()), "x").unwrap());
    }

    #[test]
    fn here_is_never_a_pin() {
        assert!(Pin::new("here").is_none());
        assert!(ChatKey::parse("here/chat/x").is_none());
    }
}
