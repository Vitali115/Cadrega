//! Changes to the sidebar's arrangement, as operations: what the core applies to its one
//! copy and pushes to every window (docs/shell.md, "State"). They mirror `sidebarOpSchema`
//! and `applySidebarOp` (packages/contracts/src/sidebar-state.ts): toggles travel as what
//! they set, so two windows pinning the same chat at once leave it pinned.
use cadrega_core_client::{BotsPlace, Later, SidebarFilter, SidebarGroupBy, SidebarSortBy, SidebarState, SidebarView, SortDirection};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum SidebarOp {
    #[serde(rename = "chat.pin")]
    PinChat { id: String, pinned: bool },
    /// "Archivia": out of the sidebar and of the pins; the search still finds it.
    #[serde(rename = "chat.archive")]
    ArchiveChat { id: String, archived: bool },
    /// «Per dopo» and «Togli da Per dopo»: `at`, the moment of the save.
    #[serde(rename = "chat.later")]
    LaterChat { id: String, later: bool, at: f64 },
    /// «Ricordamelo»: the reminder at `until`, the chat saved at `at` if it is not; `None` takes
    /// the time away and leaves the chat saved (it travels as `null`).
    #[serde(rename = "chat.remind")]
    RemindChat { id: String, until: Option<f64>, at: f64 },
    /// «Nota…»: a saved chat's one line (`later_note`); empty takes it away. A chat not saved
    /// stays as it is.
    #[serde(rename = "chat.later.note")]
    NoteLater { id: String, note: String },
    /// A reminder taken («Apri», «Fatto», or the chat taken up): the chat leaves «Per dopo» if
    /// its reminder has come by `at`; one put off meanwhile stays.
    #[serde(rename = "chat.later.take")]
    TakeLater { id: String, at: f64 },
    /// A fork family's forks shown under its original, or folded into it; `id` is the
    /// family's first chat.
    #[serde(rename = "family.open")]
    OpenFamily { id: String, open: bool },
    #[serde(rename = "folder.collapse")]
    CollapseFolder { cwd: String, collapsed: bool },
    #[serde(rename = "group.collapse")]
    CollapseGroup { id: String, collapsed: bool },
    /// Every folder's or group's disclosure at once; a list not given stays as it is.
    #[serde(rename = "collapsed.set", rename_all = "camelCase")]
    SetCollapsed {
        #[serde(skip_serializing_if = "Option::is_none")]
        collapsed: Option<Vec<String>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        collapsed_groups: Option<Vec<String>>,
    },
    /// "Visualizza tutto": every folder and group open, and no filter.
    #[serde(rename = "groups.expand")]
    ExpandGroups,
    #[serde(rename = "projects.order")]
    OrderProjects { order: Vec<String> },
    /// "Fissa progetto": the folder heads the list until it is unpinned.
    #[serde(rename = "project.pin")]
    PinProject { cwd: String, pinned: bool },
    /// "Rimuovi progetto", and the folder back with a chat opened or started in it.
    #[serde(rename = "project.hide")]
    HideProject { cwd: String, hidden: bool },
    /// The fields of the view given; the others stay.
    #[serde(rename = "view.set")]
    SetView { view: ViewPatch },
    /// The view as it starts, every group open; pins, archive and Bots stay.
    #[serde(rename = "view.reset")]
    ResetView,
    #[serde(rename = "bots.set")]
    SetBots { bots: BotsPlace },
    /// The width the sidebar was dragged to, once the pointer lets go.
    #[serde(rename = "width.set")]
    SetWidth { width: f64 },
    /// The sidebar put away (⌘B), or shown again.
    #[serde(rename = "hidden.set")]
    SetHidden { hidden: bool },
}

/// How narrow and how wide the sidebar may be dragged (`SIDEBAR_WIDTH`).
pub const SIDEBAR_WIDTH: (u32, u32) = (240, 460);

/// Two operations waiting to leave as one: a width or a visibility set twice keeps the last
/// (`mergeSidebarOps`).
pub fn merge(a: &SidebarOp, b: &SidebarOp) -> Option<SidebarOp> {
    match (a, b) {
        (SidebarOp::SetWidth { .. }, SidebarOp::SetWidth { .. }) | (SidebarOp::SetHidden { .. }, SidebarOp::SetHidden { .. }) => Some(b.clone()),
        _ => None,
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewPatch {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_by: Option<SidebarGroupBy>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sort_by: Option<SidebarSortBy>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub direction: Option<SortDirection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filter: Option<SidebarFilter>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub empty_groups: Option<bool>,
    /// «Per computer» on or off (the native shell's window).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub by_computer: Option<bool>,
    /// «Per dopo» on or off; a grouping given without it turns it off (`apply`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub later: Option<bool>,
}

fn toggle(list: &mut Vec<String>, item: &str, on: bool, first: bool) -> bool {
    if list.iter().any(|x| x == item) == on {
        return false;
    }
    if !on {
        list.retain(|x| x != item);
    } else if first {
        list.insert(0, item.to_string());
    } else {
        list.push(item.to_string());
    }
    true
}

/// The most chats pinned, archived and saved «Per dopo» (packages/contracts/src/sidebar-state.ts).
pub const PINS: usize = 500;
pub const ARCHIVED: usize = 5000;
pub const LATER: usize = cadrega_core_client::SIDEBAR_LATER;
/// The longest note a saved chat carries, in UTF-16 units, on one line (`later_note`).
pub const LATER_NOTE: usize = cadrega_core_client::SIDEBAR_LATER_NOTE;

/// The chat's entry in «Per dopo», if it is saved (`laterOf`).
pub fn later_of<'a>(s: &'a SidebarState, id: &str) -> Option<&'a Later> {
    s.later.iter().find(|l| l.id == id)
}

/// Why the core refuses an op on this arrangement (wire 4, `sidebarOpRefusal`): a pin of an
/// archived chat, a pin past `PINS`, an archive past `ARCHIVED`, a save of an archived chat or
/// past `LATER`. A value already there is never refused. The same words as the core's 409
/// (`Error::refusal`).
pub fn refusal(s: &SidebarState, op: &SidebarOp) -> Option<&'static str> {
    match op {
        SidebarOp::PinChat { id, pinned: true } if !s.pinned.contains(id) => {
            if s.archived.contains(id) {
                Some("pin_archived")
            } else if s.pinned.len() >= PINS {
                Some("pins_full")
            } else {
                None
            }
        }
        SidebarOp::ArchiveChat { id, archived: true } if !s.archived.contains(id) && s.archived.len() >= ARCHIVED => Some("archived_full"),
        SidebarOp::LaterChat { id, later: true, .. } | SidebarOp::RemindChat { id, .. } if later_of(s, id).is_none() => {
            if s.archived.contains(id) {
                Some("later_archived")
            } else if s.later.len() >= LATER {
                Some("later_full")
            } else {
                None
            }
        }
        _ => None,
    }
}

/// What separates words in a note, and what a note may not hold (`NOTE_BREAKS`): control
/// characters, spaces, line and paragraph breaks, the BOM.
fn breaks(c: char) -> bool {
    c.is_control() || c.is_whitespace() || c == '\u{feff}'
}

/// A note as the arrangement keeps it (`laterNote`): one line, its breaks and runs of spaces one
/// space, trimmed, at most `LATER_NOTE` UTF-16 units, cut between characters. Empty means none.
pub fn later_note(text: &str) -> String {
    let mut line = String::with_capacity(text.len());
    for c in text.chars() {
        let c = if breaks(c) { ' ' } else { c };
        if !(c == ' ' && line.ends_with(' ')) {
            line.push(c);
        }
    }
    let mut out = String::new();
    let mut units = 0;
    for c in line.trim_matches(' ').chars() {
        units += c.len_utf16();
        if units > LATER_NOTE {
            break;
        }
        out.push(c);
    }
    out.trim_end_matches(' ').to_string()
}

/// Applies one operation; false when it changed nothing. A refused op (`refusal`) changes
/// nothing, as the core's reducer does: both flags stay as they were.
pub fn apply(s: &mut SidebarState, op: &SidebarOp) -> bool {
    if refusal(s, op).is_some() {
        return false;
    }
    match op {
        SidebarOp::PinChat { id, pinned } => toggle(&mut s.pinned, id, *pinned, true),
        SidebarOp::ArchiveChat { id, archived } => {
            let changed = toggle(&mut s.archived, id, *archived, true);
            if changed && *archived {
                s.pinned.retain(|p| p != id);
                s.later.retain(|l| l.id != *id);
            }
            changed
        }
        SidebarOp::LaterChat { id, later, at } => match (later_of(s, id).is_some(), *later) {
            (false, true) => {
                s.later.insert(0, Later { id: id.clone(), at: *at, until: None, note: None });
                true
            }
            (true, false) => {
                s.later.retain(|l| l.id != *id);
                true
            }
            _ => false,
        },
        SidebarOp::RemindChat { id, until, at } => match s.later.iter_mut().find(|l| l.id == *id) {
            None => {
                s.later.insert(0, Later { id: id.clone(), at: *at, until: *until, note: None });
                true
            }
            Some(saved) => {
                let changed = saved.until != *until;
                saved.until = *until;
                changed
            }
        },
        SidebarOp::NoteLater { id, note } => {
            let note = later_note(note);
            let Some(saved) = s.later.iter_mut().find(|l| l.id == *id) else { return false };
            let note = (!note.is_empty()).then_some(note);
            let changed = saved.note != note;
            saved.note = note;
            changed
        }
        SidebarOp::TakeLater { id, at } => {
            let come = later_of(s, id).and_then(|l| l.until).is_some_and(|until| until <= *at);
            if come {
                s.later.retain(|l| l.id != *id);
            }
            come
        }
        SidebarOp::OpenFamily { id, open } => toggle(&mut s.open_families, id, *open, false),
        SidebarOp::CollapseFolder { cwd, collapsed } => toggle(&mut s.collapsed, cwd, *collapsed, false),
        SidebarOp::CollapseGroup { id, collapsed } => toggle(&mut s.collapsed_groups, id, *collapsed, false),
        SidebarOp::SetCollapsed { collapsed, collapsed_groups } => {
            let mut changed = false;
            if let Some(list) = collapsed.as_ref().filter(|list| **list != s.collapsed) {
                s.collapsed = list.clone();
                changed = true;
            }
            if let Some(list) = collapsed_groups.as_ref().filter(|list| **list != s.collapsed_groups) {
                s.collapsed_groups = list.clone();
                changed = true;
            }
            changed
        }
        SidebarOp::ExpandGroups => {
            let changed = !s.collapsed.is_empty() || !s.collapsed_groups.is_empty() || s.view.filter != SidebarFilter::All;
            s.collapsed.clear();
            s.collapsed_groups.clear();
            s.view.filter = SidebarFilter::All;
            changed
        }
        SidebarOp::OrderProjects { order } => {
            let changed = *order != s.project_order;
            s.project_order = order.clone();
            changed
        }
        SidebarOp::PinProject { cwd, pinned } => toggle(&mut s.pinned_projects, cwd, *pinned, true),
        SidebarOp::HideProject { cwd, hidden } => {
            if !hidden {
                return toggle(&mut s.hidden_projects, cwd, false, true);
            }
            // Hidden again, it moves to the front; a hidden project is no longer pinned.
            s.hidden_projects.retain(|p| p != cwd);
            s.hidden_projects.insert(0, cwd.clone());
            s.pinned_projects.retain(|p| p != cwd);
            true
        }
        SidebarOp::SetView { view } => {
            let before = s.view.clone();
            let v = &mut s.view;
            v.group_by = view.group_by.unwrap_or(v.group_by);
            v.sort_by = view.sort_by.unwrap_or(v.sort_by);
            v.direction = view.direction.unwrap_or(v.direction);
            v.filter = view.filter.unwrap_or(v.filter);
            v.metadata = view.metadata.unwrap_or(v.metadata);
            v.empty_groups = view.empty_groups.unwrap_or(v.empty_groups);
            v.by_computer = view.by_computer.unwrap_or(v.by_computer);
            // One of Projects, Activity, «Per dopo» or the menu's other groupings is shown: a
            // grouping given without the third view's flag leaves the third view.
            v.later = view.later.unwrap_or(v.later && view.group_by.is_none());
            s.view != before
        }
        SidebarOp::ResetView => {
            let changed = s.view != SidebarView::default() || !s.collapsed_groups.is_empty();
            s.view = SidebarView::default();
            s.collapsed_groups.clear();
            changed
        }
        SidebarOp::SetBots { bots } => {
            let changed = s.bots != *bots;
            s.bots = *bots;
            changed
        }
        SidebarOp::SetWidth { width } => {
            let width = (width.round() as i64).clamp(SIDEBAR_WIDTH.0 as i64, SIDEBAR_WIDTH.1 as i64) as u32;
            let changed = s.width != Some(width);
            s.width = Some(width);
            changed
        }
        SidebarOp::SetHidden { hidden } => {
            let changed = s.hidden != Some(*hidden);
            s.hidden = Some(*hidden);
            changed
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// The cases of packages/contracts/src/fixtures/continuity.json for pin and archive, as the
    /// TypeScript reducer answers them (continuity.test.ts).
    #[test]
    fn pin_and_archive_refuse_as_the_core_does() {
        let state = |pinned: Vec<String>, archived: Vec<String>| SidebarState { pinned, archived, ..Default::default() };
        let pin = SidebarOp::PinChat { id: "chat".into(), pinned: true };
        let archive = SidebarOp::ArchiveChat { id: "chat".into(), archived: true };
        let others = |n: usize| (0..n).map(|i| format!("other-{i}")).collect::<Vec<_>>();
        // A pin on an archived chat: refused, nothing changes; restored, it is not pinned again.
        let mut s = state(vec![], vec!["chat".into()]);
        assert_eq!(refusal(&s, &pin), Some("pin_archived"));
        assert!(!apply(&mut s, &pin));
        assert!(apply(&mut s, &SidebarOp::ArchiveChat { id: "chat".into(), archived: false }));
        assert_eq!((s.pinned.len(), s.archived.len()), (0, 0));
        // At the limits the addition is refused and both flags stay.
        let mut s = state(others(PINS), vec![]);
        assert_eq!(refusal(&s, &pin), Some("pins_full"));
        assert!(!apply(&mut s, &pin));
        let mut s = state(vec!["chat".into()], others(ARCHIVED));
        assert_eq!(refusal(&s, &archive), Some("archived_full"));
        assert!(!apply(&mut s, &archive));
        assert_eq!(s.pinned, vec!["chat".to_string()]);
        // A value already there, or taking one away: never refused.
        let mut s = state(vec!["chat".into()], vec![]);
        assert_eq!(refusal(&s, &pin), None);
        assert!(!apply(&mut s, &pin));
        assert!(apply(&mut s, &archive));
        assert_eq!((s.pinned.len(), s.archived.len()), (0, 1));
        assert_eq!(refusal(&state(vec![], others(ARCHIVED)), &SidebarOp::PinChat { id: "chat".into(), pinned: false }), None);
    }

    #[test]
    fn ops_travel_as_the_contracts_write_them() {
        let op = SidebarOp::SetView { view: ViewPatch { group_by: Some(SidebarGroupBy::Status), ..Default::default() } };
        assert_eq!(serde_json::to_value(&op).unwrap(), json!({ "type": "view.set", "view": { "groupBy": "status" } }));
        let op = SidebarOp::SetCollapsed { collapsed: None, collapsed_groups: Some(vec!["status:done".into()]) };
        assert_eq!(serde_json::to_value(&op).unwrap(), json!({ "type": "collapsed.set", "collapsedGroups": ["status:done"] }));
        assert_eq!(serde_json::to_value(SidebarOp::ExpandGroups).unwrap(), json!({ "type": "groups.expand" }));
        let op = SidebarOp::OpenFamily { id: "f01".into(), open: true };
        assert_eq!(serde_json::to_value(&op).unwrap(), json!({ "type": "family.open", "id": "f01", "open": true }));
        let op = SidebarOp::SetView { view: ViewPatch { by_computer: Some(true), ..Default::default() } };
        assert_eq!(serde_json::to_value(&op).unwrap(), json!({ "type": "view.set", "view": { "byComputer": true } }));
    }

    #[test]
    fn later_ops_travel_as_the_contracts_write_them() {
        let op = SidebarOp::RemindChat { id: "a".into(), until: None, at: 1. };
        assert_eq!(serde_json::to_value(&op).unwrap(), json!({ "type": "chat.remind", "id": "a", "until": null, "at": 1.0 }));
        let op = SidebarOp::LaterChat { id: "a".into(), later: true, at: 2. };
        assert_eq!(serde_json::to_value(&op).unwrap(), json!({ "type": "chat.later", "id": "a", "later": true, "at": 2.0 }));
        let op = SidebarOp::NoteLater { id: "a".into(), note: "n".into() };
        assert_eq!(serde_json::to_value(&op).unwrap(), json!({ "type": "chat.later.note", "id": "a", "note": "n" }));
        let op = SidebarOp::TakeLater { id: "a".into(), at: 3. };
        assert_eq!(serde_json::to_value(&op).unwrap(), json!({ "type": "chat.later.take", "id": "a", "at": 3.0 }));
        let op = SidebarOp::SetView { view: ViewPatch { later: Some(true), ..Default::default() } };
        assert_eq!(serde_json::to_value(&op).unwrap(), json!({ "type": "view.set", "view": { "later": true } }));
        // And read back, as the shared fixtures replay the web build's ops.
        let back: SidebarOp = serde_json::from_value(json!({ "type": "chat.remind", "id": "a", "until": 5, "at": 1 })).unwrap();
        assert_eq!(back, SidebarOp::RemindChat { id: "a".into(), until: Some(5.), at: 1. });
    }

    #[test]
    fn a_grouping_leaves_the_third_view_and_the_reset_too() {
        let mut s = SidebarState::default();
        assert!(apply(&mut s, &SidebarOp::SetView { view: ViewPatch { later: Some(true), ..Default::default() } }));
        assert!(s.view.later && s.view.group_by == SidebarGroupBy::Project);
        assert!(!apply(&mut s, &SidebarOp::SetView { view: ViewPatch { filter: Some(SidebarFilter::All), ..Default::default() } }));
        assert!(apply(&mut s, &SidebarOp::SetView { view: ViewPatch { group_by: Some(SidebarGroupBy::Project), ..Default::default() } }));
        assert!(!s.view.later);
        assert!(apply(&mut s, &SidebarOp::SetView { view: ViewPatch { group_by: Some(SidebarGroupBy::Status), later: Some(true), ..Default::default() } }));
        assert!(s.view.later && s.view.group_by == SidebarGroupBy::Status);
        assert!(apply(&mut s, &SidebarOp::ResetView));
        assert!(!s.view.later);
    }

    #[test]
    fn per_computer_is_a_switch_of_the_view_that_the_reset_turns_off() {
        let mut s = SidebarState::default();
        assert!(apply(&mut s, &SidebarOp::SetView { view: ViewPatch { by_computer: Some(true), ..Default::default() } }));
        assert!(s.view.by_computer && s.view.group_by == SidebarGroupBy::Project);
        // Another grouping leaves it on: it is an outer grouping over whichever is shown.
        assert!(apply(&mut s, &SidebarOp::SetView { view: ViewPatch { group_by: Some(SidebarGroupBy::Status), ..Default::default() } }));
        assert!(s.view.by_computer);
        assert_eq!(serde_json::to_value(&s.view).unwrap()["byComputer"], json!(true));
        assert!(apply(&mut s, &SidebarOp::ResetView));
        assert!(!s.view.by_computer);
        // Off, the document says nothing of it, as zod leaves an optional field absent.
        assert!(serde_json::to_value(&s.view).unwrap().get("byComputer").is_none());
    }

    #[test]
    fn toggles_set_what_they_say() {
        let mut s = SidebarState::default();
        assert!(apply(&mut s, &SidebarOp::PinChat { id: "a".into(), pinned: true }));
        assert!(apply(&mut s, &SidebarOp::PinChat { id: "b".into(), pinned: true }));
        // Pinning what is pinned changes nothing: two windows agree.
        assert!(!apply(&mut s, &SidebarOp::PinChat { id: "a".into(), pinned: true }));
        assert_eq!(s.pinned, ["b", "a"]);
        assert!(apply(&mut s, &SidebarOp::OpenFamily { id: "f".into(), open: true }));
        assert!(!apply(&mut s, &SidebarOp::OpenFamily { id: "f".into(), open: true }));
        assert!(apply(&mut s, &SidebarOp::OpenFamily { id: "f".into(), open: false }));
        assert!(s.open_families.is_empty());
        assert!(apply(&mut s, &SidebarOp::ArchiveChat { id: "a".into(), archived: true }));
        assert_eq!((s.pinned.as_slice(), s.archived.as_slice()), (&["b".to_string()][..], &["a".to_string()][..]));
        assert!(apply(&mut s, &SidebarOp::CollapseFolder { cwd: "/w".into(), collapsed: true }));
        assert!(apply(&mut s, &SidebarOp::PinProject { cwd: "/w".into(), pinned: true }));
        assert!(apply(&mut s, &SidebarOp::HideProject { cwd: "/w".into(), hidden: true }));
        assert!(s.pinned_projects.is_empty() && s.hidden_projects == ["/w"]);
        assert!(apply(&mut s, &SidebarOp::SetView { view: ViewPatch { filter: Some(SidebarFilter::Done), ..Default::default() } }));
        assert!(apply(&mut s, &SidebarOp::ExpandGroups));
        assert!(s.collapsed.is_empty() && s.view.filter == SidebarFilter::All);
        assert!(!apply(&mut s, &SidebarOp::ResetView));
        assert!(apply(&mut s, &SidebarOp::SetWidth { width: 1000.4 }));
        assert_eq!(s.width, Some(460));
        assert!(!apply(&mut s, &SidebarOp::SetWidth { width: 459.6 }));
        let (a, b) = (SidebarOp::SetHidden { hidden: true }, SidebarOp::SetHidden { hidden: false });
        assert_eq!(merge(&a, &b), Some(b));
        assert_eq!(merge(&a, &SidebarOp::ExpandGroups), None);
    }
}
