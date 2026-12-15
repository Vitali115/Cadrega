use crate::front::{Computer, Pin};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub(crate) fn key(computer: &Computer) -> &str {
    computer.pin().map_or("here",Pin::as_str)
}

pub(crate) fn computer(id: &str) -> Option<Computer> {
    if id == "here" { Some(Computer::Here) } else { Pin::new(id).map(Computer::Paired) }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(untagged, deny_unknown_fields)]
pub(crate) enum Folder {
    Path { cwd: String },
    Projectless { projectless: bool },
}

impl Folder {
    pub(super) fn valid(&self) -> bool {
        match self {
            Self::Path {cwd} => cadrega_core_client::project_path(cwd),
            Self::Projectless {projectless} => *projectless,
        }
    }

    pub(crate) fn directory(&self) -> &str {
        match self { Self::Path {cwd} => cwd, Self::Projectless {..} => cadrega_sidebar::NO_PROJECT }
    }
}

/// A choice still to be made among the checkouts of a repository. Its source can change its origin.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub(crate) struct MatchFrom {
    pub computer: String,
    pub cwd: String,
    pub incarnation: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
pub(crate) struct Entry {
    pub incarnation: Option<String>,
    pub folder: Option<Folder>,
    pub open: bool,
    #[serde(default, skip_serializing_if="Option::is_none")]
    pub matching: Option<MatchFrom>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all="camelCase")]
pub(crate) struct Record {
    pub last: Option<String>,
    pub was_in_launcher: bool,
    pub entries: BTreeMap<String,Entry>,
}

impl Record {
    pub fn get(&self, target: &Computer, incarnation: Option<&str>) -> Option<&Entry> {
        self.entries.get(key(target)).filter(|s| s.incarnation.as_deref() == incarnation)
    }

    pub fn read(value: &serde_json::Value) -> Self {
        let Ok(mut r) = serde_json::from_value::<Self>(value.clone()) else { return Self::default() };
        if r.entries.len() > crate::broker::protocol::COMPUTERS_MAX + usize::from(r.entries.contains_key("here")) { return Self::default(); }
        r.entries.retain(|name,e| {
            let identity = match computer(name) {
                Some(Computer::Here) => e.incarnation.is_none(),
                Some(Computer::Paired(_)) => e.incarnation.as_deref().is_some_and(crate::broker::protocol::is_incarnation),
                None => false,
            };
            identity && e.folder.as_ref().is_none_or(Folder::valid) && e.matching.as_ref().is_none_or(|m| computer(&m.computer).is_some() && cadrega_core_client::project_path(&m.cwd))
        });
        if r.last.as_ref().is_none_or(|k| !r.entries.contains_key(k)) { r.last=None; r.was_in_launcher=false; }
        r
    }

    pub fn forget(&mut self,pin:&Pin) {
        self.entries.remove(pin.as_str());
        if self.last.as_deref() == Some(pin.as_str()) { self.last=None; self.was_in_launcher=false; }
        for e in self.entries.values_mut() {
            if e.matching.as_ref().is_some_and(|m| m.computer == pin.as_str()) { e.matching=None; }
        }
    }
}
