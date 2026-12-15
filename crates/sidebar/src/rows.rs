//! What each row and each group shows (`threadRow` in Sidebar.tsx, SidebarGroups.tsx):
//! decided here, so the view only draws.
use crate::format::{basename, relative_time};
use crate::held::Holds;
use crate::orchestra::{Indicator, Orchestras};
use crate::pull_requests::{PullRequest, PullRequests, current_pull_request};
use crate::status::{RowStatus, own_status, row_status};
use crate::view::{Group, family_of};
use cadrega_core_client::{Conversation, Provider, RunState, SidebarGroupBy, SidebarState};
use std::collections::HashSet;

/// Where a chat's row sits, which decides its shape.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Variant {
    /// In Pinned: no status column unless it has a state, the project's name at its end.
    Pinned,
    /// In a project: the status column always there, so titles line up under the folder's name.
    Nested,
    /// In Recents.
    Recent,
    /// In a status, date or provider group: with metadata, two lines.
    Grouped,
}

/// What the rows of one sidebar have in common.
pub struct RowContext<'a, H: Holds + ?Sized = dyn Holds> {
    pub state: &'a SidebarState,
    pub attention: &'a HashSet<&'a str>,
    /// The chats held among Completate (`Held`), as `Inputs::held`.
    pub held: &'a H,
    /// The chat in front ("" for the new chat's page).
    pub selected: &'a str,
    pub pull_requests: &'a PullRequests,
    pub now: f64,
    /// The chats agents started, under their starters (docs/orchestra.md).
    pub orchestra: &'a Orchestras<'a>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Row<'a> {
    pub chat: &'a Conversation,
    pub variant: Variant,
    pub status: Option<RowStatus>,
    /// The status column is drawn (empty when there is no state).
    pub leading: bool,
    pub active: bool,
    pub pinned: bool,
    /// The chat's pull request: a badge at the row's end.
    pub pull_request: Option<&'a PullRequest>,
    /// Its project: the folder's name, or "Chat" for one without a project.
    pub project: &'a str,
    /// Its provider: the one running the turn, else the chat's.
    pub provider: Provider,
    pub age: String,
    /// Waiting for an approval: "Pending" at the title's end.
    pub pending: bool,
    /// In Pinned, with metadata on: the project's name at the row's end.
    pub suffix: Option<&'a str>,
    /// A fork family's original: how many forks it has, and whether they show under it.
    pub family: Option<Family>,
    /// Chats its agent started: the Orchestra mark and their count at its end.
    pub orchestra: Option<Indicator>,
}

/// A fork family's original, folded over its forks or open on them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Family {
    pub forks: usize,
    pub open: bool,
}

pub fn row<'a, H: Holds + ?Sized>(c: &'a Conversation, variant: Variant, cx: &RowContext<'a, H>) -> Row<'a> {
    // The lead tells what the chat itself does (docs/sidebar.md): what its started chats ask
    // is the Orchestra mark's to say, at the row's end.
    let status = row_status(c, own_status(c, cx.attention, cx.held));
    Row {
        chat: c,
        variant,
        leading: status.is_some() || variant != Variant::Pinned,
        status,
        active: c.id == cx.selected,
        pinned: cx.state.pinned.contains(&c.id),
        pull_request: current_pull_request(cx.pull_requests.get(&c.id).map(Vec::as_slice)).map(|c| &c.pull_request),
        project: if c.projectless { cadrega_i18n::t("shell.menu.chat") } else { basename(c.project_folder()) },
        provider: c.running_provider.unwrap_or(c.provider),
        age: relative_time(c.updated_at, cx.now),
        pending: c.state == RunState::Approval,
        suffix: (variant == Variant::Pinned && !c.projectless && cx.state.view.metadata).then(|| basename(c.project_folder())),
        family: None,
        orchestra: cx.orchestra.indicator(&c.id),
    }
}

/// Whether a family's forks show under its original (`openFamilies`).
pub fn family_open(state: &SidebarState, head: &Conversation) -> bool {
    state.open_families.iter().any(|f| f == family_of(head))
}

/// How a group is drawn this time (SidebarGroups.tsx).
#[derive(Debug, Clone, PartialEq)]
pub struct GroupShape<'a> {
    pub expanded: bool,
    /// The rows shown: five, five more per "Show more", and the chat in front wherever it is.
    pub shown: Vec<&'a Conversation>,
    pub show_more: bool,
    pub show_less: bool,
    /// A run inside a closed group: its indicator on the group's row.
    pub running: Option<(&'a str, bool)>,
    /// A closed Inattivo, while other chats are active, rests at the foot of the list.
    pub docked: bool,
    /// The rows' variant inside it.
    pub variant: Variant,
    /// How many chats it holds (a family counts as one row): its header's number.
    pub count: usize,
}

/// `page`: how many times "Show more" was pressed; `show_all`: "Visualizza tutto".
pub fn group_shape<'a>(group: &Group<'a>, state: &SidebarState, selected: &str, page: usize, show_all: bool, has_active: bool) -> GroupShape<'a> {
    let folder = group.cwd.as_deref();
    let expanded = match folder {
        Some(cwd) => !state.collapsed.iter().any(|c| c == cwd),
        None => !state.collapsed_groups.contains(&group.id),
    };
    let limit = if show_all { usize::MAX } else { 5 + page * 5 };
    // A family counts as one row; the chat in front shows wherever it is, a fork with its original.
    let in_front = |c: &Conversation| c.id == selected || group.forks.get(&c.id).is_some_and(|forks| forks.iter().any(|f| f.id == selected));
    let shown = group.chats.iter().enumerate().filter(|(i, c)| *i < limit || in_front(c)).map(|(_, c)| *c).collect();
    let by_project = state.view.group_by == SidebarGroupBy::Project;
    let variant = if folder.is_some() {
        Variant::Nested
    } else if by_project {
        Variant::Recent
    } else {
        Variant::Grouped
    };
    GroupShape {
        expanded,
        shown,
        show_more: !show_all && group.chats.len() > limit,
        show_less: !show_all && page > 0,
        running: crate::group_run(group.members()),
        docked: state.view.group_by == SidebarGroupBy::Status && has_active && group.id == "status:inactive" && !expanded,
        variant,
        count: group.chats.len(),
    }
}

/// Every group is closed: the header's button opens them all.
pub fn all_collapsed(groups: &[Group], state: &SidebarState) -> bool {
    !groups.is_empty()
        && groups.iter().all(|g| match &g.cwd {
            Some(cwd) => state.collapsed.contains(cwd),
            None => state.collapsed_groups.contains(&g.id),
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use cadrega_core_client::SidebarState;
    use serde_json::json;

    fn chat(id: &str, patch: serde_json::Value) -> Conversation {
        let mut value = json!({ "id": id, "title": id, "cwd": "/w/app", "provider": "codex", "state": "idle", "updatedAt": 0.0 });
        value.as_object_mut().unwrap().extend(patch.as_object().unwrap().clone());
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn five_rows_then_five_more_and_the_chat_in_front_always() {
        let chats: Vec<Conversation> = (0..13).map(|i| chat(&format!("c{i}"), json!({}))).collect();
        let group = Group { id: "/w/app".into(), label: "app".into(), chats: chats.iter().collect(), cwd: Some("/w/app".into()), forks: Default::default() };
        let state = SidebarState::default();
        let shape = group_shape(&group, &state, "c11", 0, false, false);
        assert_eq!(shape.shown.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["c0", "c1", "c2", "c3", "c4", "c11"]);
        assert!(shape.show_more && !shape.show_less && shape.expanded);
        assert_eq!(shape.count, 13);
        assert_eq!(shape.variant, Variant::Nested);
        let shape = group_shape(&group, &state, "", 2, false, false);
        assert_eq!(shape.shown.len(), 13);
        assert!(!shape.show_more && shape.show_less);
        assert_eq!(group_shape(&group, &state, "", 0, true, false).shown.len(), 13);
    }

    #[test]
    fn a_closed_inattivo_docks_while_others_are_active() {
        let mut state = SidebarState::default();
        state.view.group_by = SidebarGroupBy::Status;
        state.collapsed_groups = vec!["status:inactive".into()];
        let group = Group { id: "status:inactive".into(), label: "Inattivo".into(), chats: vec![], cwd: None, forks: Default::default() };
        let shape = group_shape(&group, &state, "", 0, false, true);
        assert!(shape.docked && !shape.expanded);
        assert_eq!(shape.variant, Variant::Grouped);
        assert!(all_collapsed(&[group], &state));
    }

    #[test]
    fn a_family_is_one_row_that_tells_what_its_forks_do() {
        let mut chats: Vec<Conversation> = (0..7).map(|i| chat(&format!("c{i}"), json!({}))).collect();
        chats.push(chat("f1", json!({ "forkOf": "c5", "forkRoot": "c5", "runId": "run-f1" })));
        chats.push(chat("f2", json!({ "forkOf": "f1", "forkRoot": "c5", "cwd": "/w/worktrees/f2", "turnEndedAt": 5.0 })));
        let refs: Vec<&Conversation> = chats.iter().collect();
        let (heads, forks) = crate::view::families(&refs);
        assert_eq!(heads.len(), 7);
        assert_eq!(forks["c5"].iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["f1", "f2"]);
        let group = Group { id: "/w/app".into(), label: "app".into(), chats: heads, cwd: Some("/w/app".into()), forks };
        let state = SidebarState::default();
        // The family's original is past the first five: a fork in front brings it along.
        let shape = group_shape(&group, &state, "f2", 0, false, false);
        assert_eq!(shape.shown.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["c0", "c1", "c2", "c3", "c4", "c5"]);
        assert_eq!(shape.running, Some(("run-f1", false)));
        // What the family shows of its forks, folded or open, is its deck's (deck.rs).
    }

    #[test]
    fn rows_say_what_they_show() {
        let state = SidebarState { pinned: vec!["a".into()], ..Default::default() };
        let none = HashSet::new();
        let prs = PullRequests::new();
        let orchestra = Orchestras::default();
        let cx = RowContext { state: &state, attention: &none, held: &crate::Held::default(), selected: "a", pull_requests: &prs, now: 120_000., orchestra: &orchestra };
        let a = chat("a", json!({ "state": "approval", "runningProvider": "claude", "updatedAt": 0.0 }));
        let r = row(&a, Variant::Grouped, &cx);
        assert!(r.active && r.pinned && r.pending && r.leading);
        assert_eq!((r.project, r.provider, r.age.as_str()), ("app", Provider::Claude, "2m"));
        assert_eq!(r.status.unwrap().label, "Richiede input");
        let b = chat("b", json!({ "projectless": true }));
        let r = row(&b, Variant::Pinned, &cx);
        assert!(!r.leading && r.suffix.is_none() && r.status.is_none());
        assert_eq!(r.project, "Chat");
        let c = chat("c", json!({}));
        assert_eq!(row(&c, Variant::Pinned, &cx).suffix, Some("app"));
    }
}
