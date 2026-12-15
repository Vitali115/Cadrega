//! The addresses and immutable origin the native window reads from a job's owning Computer.
use crate::computer::{ChatKey, Computer, Pin, chat_id};
use serde_json::Value;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChatAddress {
    pub computer_pin: Pin,
    chat_id: String,
}

impl ChatAddress {
    pub fn new(pin: &str, id: &str) -> Option<Self> {
        let computer_pin = Pin::new(pin)?;
        chat_id(id).then(|| Self { computer_pin, chat_id: id.into() })
    }

    pub fn matches(&self, key: &ChatKey, self_pin: Option<&Pin>) -> bool {
        let pin = match key.computer() {
            Computer::Here => self_pin,
            Computer::Paired(pin) => Some(pin),
        };
        pin == Some(&self.computer_pin) && key.id() == self.chat_id
    }

    pub fn in_window(&self, self_pin: Option<&Pin>) -> Option<ChatKey> {
        let computer = if &self.computer_pin == self_pin? { Computer::Here } else { Computer::Paired(self.computer_pin.clone()) };
        ChatKey::new(computer, &self.chat_id)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct DelegationId(String);

impl DelegationId {
    pub fn new(id: &str) -> Option<Self> {
        ((8..=64).contains(&id.len()) && chat_id(id)).then(|| Self(id.to_owned()))
    }
    pub fn as_str(&self) -> &str { &self.0 }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct JobOrigin {
    pub asker: ChatAddress,
    pub delegation_id: DelegationId,
    pub asking_name: String,
    pub asking_title: String,
}

impl JobOrigin {
    /// The catalog projects five fields. A malformed mark has no bearing on the rest of its row.
    pub fn from_catalog(value: &Value) -> Option<Self> {
        (value.as_object()?.len() == 5).then_some(())?;
        Self::fields(value)
    }

    /// A core's own chat also records when the job was created. This time is never an identity.
    pub(crate) fn from_record(value: &Value) -> Option<Self> {
        let at = value.get("at")?.as_f64()?;
        if value.as_object()?.len() != 6 || !at.is_finite() || at < 0. { return None; }
        Self::fields(value)
    }

    fn fields(value: &Value) -> Option<Self> {
        let text = |key| value.get(key).and_then(Value::as_str);
        let name = text("askingName")?;
        let title = text("askingTitle")?;
        if name.encode_utf16().count() > 64 || title.encode_utf16().count() > 200 { return None; }
        Some(Self {
            asker: ChatAddress::new(text("askingPin")?, text("askingChatId")?)?,
            delegation_id: DelegationId::new(text("delegationId")?)?,
            asking_name: name.into(),
            asking_title: title.into(),
        })
    }
}
