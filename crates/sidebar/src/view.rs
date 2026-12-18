//! The sidebar's list: which chats it shows, in which groups and in what order
//! (`buildSidebarView` in sidebarView.ts). Summaries only: nothing here reads a timeline,
//! the disk, or a clock of its own.
use crate::activity::{Asked, activity_at};
use crate::calendar::{DateBucket, Days};
use crate::held::Holds;
use crate::collate::{compare_ids, compare_titles};
use crate::format::basename;
use crate::pull_requests::{PullRequests, current_pull_request};
use crate::status::{SidebarStatus, sidebar_status};
use cadrega_core_client::{Conversation, Provider, SidebarFilter, SidebarGroupBy, SidebarSortBy, SidebarState, SidebarView, SortDirection};
use std::collections::{HashMap, HashSet};

/// The new chat page's "Lavora senza progetto": its chat goes to Recents. Not a path.
pub const NO_PROJECT: &str = "cadrega:no-project";

/// The view menu's words, in its order.
pub fn group_labels() -> [(SidebarGroupBy, &'static str); 5] {
    [
        (SidebarGroupBy::Project, cadrega_i18n::t("shell.sidebar.project")),
        (SidebarGroupBy::Status, cadrega_i18n::t("shell.sidebar.status")),
        (SidebarGroupBy::Date, cadrega_i18n::t("shell.sidebar.date")),
        (SidebarGroupBy::Provider, "Provider"),
        (SidebarGroupBy::None, cadrega_i18n::t("shell.sidebar.none")),
    ]
}
pub fn sort_labels() -> [(SidebarSortBy, &'static str); 3] {
    [(SidebarSortBy::Updated, cadrega_i18n::t("shell.sidebar.lastUpdated")), (SidebarSortBy::Created, cadrega_i18n::t("shell.sidebar.dateCreated")), (SidebarSortBy::Title, cadrega_i18n::t("shell.sidebar.name"))]
}
pub fn direction_labels() -> [(SortDirection, &'static str); 2] {
    [(SortDirection::Desc, cadrega_i18n::t("shell.sidebar.descending")), (SortDirection::Asc, cadrega_i18n::t("shell.sidebar.ascending"))]
}
pub fn filter_labels() -> [(SidebarFilter, &'static str); 6] {
    [
        (SidebarFilter::All, cadrega_i18n::t("shell.sidebar.allChats")),
        (SidebarFilter::Attention, cadrega_i18n::t("shell.sidebar.needsInput")),
        (SidebarFilter::Running, cadrega_i18n::t("shell.sidebar.running")),
        (SidebarFilter::Done, cadrega_i18n::t("shell.sidebar.completed")),
        (SidebarFilter::Inactive, cadrega_i18n::t("shell.sidebar.inactive")),
        (SidebarFilter::PullRequest, cadrega_i18n::t("shell.sidebar.withPullRequest")),
    ]
}
/// The provider groups, in their order; also the metadata's names.
pub const PROVIDER_LABELS: [(Provider, &str); 8] = [
    (Provider::Codex, "Codex"),
    (Provider::Claude, "Claude"),
    (Provider::Grok, "Grok"),
    (Provider::Meta, "Muse Code"),
    (Provider::Antigravity, "Antigravity"),
    (Provider::Opencode, "OpenCode"),
    (Provider::Mistral, "Mistral Vibe"),
    (Provider::Demo, "Diagnostic stream"),
];

fn label<T: PartialEq>(labels: &[(T, &'static str)], key: T) -> &'static str {
    labels.iter().find(|(k, _)| *k == key).map_or("", |(_, label)| label)
}
pub fn group_label(group_by: SidebarGroupBy) -> &'static str {
    label(&group_labels(), group_by)
}
pub fn sort_label(sort_by: SidebarSortBy) -> &'static str {
    label(&sort_labels(), sort_by)
}
pub fn filter_label(filter: SidebarFilter) -> &'static str {
    label(&filter_labels(), filter)
}

/// What the list is made from.
pub struct Inputs<'a, H: Holds + ?Sized = dyn Holds> {
    /// Every chat, Bots and archived ones included.
    pub conversations: &'a [Conversation],
    pub state: &'a SidebarState,
    /// The new chat's folder: shown as a project before it has chats, or `NO_PROJECT`.
    pub directory: &'a str,
    /// The chats a question or a permission waits on (`attention`).
    pub attention: &'a HashSet<&'a str>,
    pub pull_requests: &'a PullRequests,
    /// Milliseconds since the epoch: the date groups' "today".
    pub now: f64,
    /// The chats held among Completate (`Held`, `NothingHeld`, `HeldWithFront`).
    pub held: &'a H,
    /// Each chat's own open approvals, said by the oldest (`asked`): Richiede input's order.
    pub asked: &'a HashMap<&'a str, Asked>,
}

/// A project, Recents, or a status, date or provider.
#[derive(Debug, Clone, PartialEq)]
pub struct Group<'a> {
    /// The folder for a project; "recent", "status:…", "date:…", "provider:…" or "all".
    pub id: String,
    pub label: String,
    pub chats: Vec<&'a Conversation>,
    /// Only real projects have one: they have folder actions and can be reordered.
    pub cwd: Option<String>,
    /// A fork family's other chats under its original (in `chats`), by the original's id.
    pub forks: HashMap<String, Vec<&'a Conversation>>,
}

impl<'a> Group<'a> {
    /// Every chat in it: each row's, and the forks under them.
    pub fn members(&self) -> impl Iterator<Item = &'a Conversation> + '_ {
        self.chats.iter().flat_map(|c| std::iter::once(*c).chain(self.forks.get(&c.id).into_iter().flatten().copied()))
    }
}

/// A chat's fork family: the family's first chat, which is itself when it is no fork.
pub fn family_of(c: &Conversation) -> &str {
    c.fork_root.as_deref().unwrap_or(&c.id)
}

fn created(c: &Conversation) -> f64 {
    c.created_at.unwrap_or(c.updated_at)
}

/// A project shows a fork family as one row, its original, with the other chats under it:
/// forks of forks too, one level deep, the newest first. The family stands where its first
/// chat in the list's order would. Its original is the family's first chat, or the oldest
/// listed when that one is not (archived, pinned, or in a hidden project). `chats` come in
/// the list's order (`sidebarFamilies`).
pub fn families<'a>(chats: &[&'a Conversation]) -> (Vec<&'a Conversation>, HashMap<String, Vec<&'a Conversation>>) {
    let mut members: Vec<(&str, Vec<&'a Conversation>)> = Vec::new();
    let mut index: HashMap<&str, usize> = HashMap::new();
    for c in chats {
        let at = *index.entry(family_of(c)).or_insert_with(|| {
            members.push((family_of(c), Vec::new()));
            members.len() - 1
        });
        members[at].1.push(c);
    }
    let mut heads = Vec::with_capacity(members.len());
    let mut forks = HashMap::new();
    for (root, family) in members {
        let oldest = || family.iter().copied().min_by(|a, b| created(a).total_cmp(&created(b)).then_with(|| compare_ids(&a.id, &b.id)));
        let head = family.iter().copied().find(|c| c.id == root).or_else(oldest).expect("a family has a chat");
        heads.push(head);
        if family.len() > 1 {
            let mut rest: Vec<&Conversation> = family.into_iter().filter(|c| c.id != head.id).collect();
            rest.sort_by(|a, b| created(b).total_cmp(&created(a)).then_with(|| compare_ids(&a.id, &b.id)));
            forks.insert(head.id.clone(), rest);
        }
    }
    (heads, forks)
}

#[derive(Debug, Clone, PartialEq)]
pub struct List<'a> {
    /// The Pinned section, in the order the chats were pinned (newest first).
    pub pinned: Vec<&'a Conversation>,
    /// Some shown chat is not Inattivo: a closed Inattivo docks at the list's foot.
    pub has_active: bool,
    pub groups: Vec<Group<'a>>,
}

fn name_of(cwd: &str) -> String {
    basename(cwd).to_string()
}

/// The chats in the view's order; chats that sort alike go by id.
pub fn sort_chats(chats: &mut [&Conversation], view: &SidebarView) {
    chats.sort_by(|a, b| compare_chats(a, b, view));
}

/// Which of two chats comes first in the view's order (`sort_chats`): the one rule a list made of
/// several Computers' chats is merged by too.
pub fn compare_chats(a: &Conversation, b: &Conversation, view: &SidebarView) -> std::cmp::Ordering {
    let created = |c: &Conversation| c.created_at.unwrap_or(c.updated_at);
    let order = match view.sort_by {
        SidebarSortBy::Title => compare_titles(&a.title, &b.title),
        SidebarSortBy::Created => created(a).total_cmp(&created(b)),
        SidebarSortBy::Updated => a.updated_at.total_cmp(&b.updated_at),
    };
    let order = if view.direction == SortDirection::Asc { order } else { order.reverse() };
    order.then_with(|| compare_ids(&a.id, &b.id))
}

/// Which of two chats of one Activity group comes first when the view goes by last update: the
/// group's own moment (`activity_at`), the most recent first unless the direction says otherwise,
/// ties by id. The one rule a group made of several Computers' chats is merged by too.
pub fn compare_activity(a: (&Conversation, Option<Asked>), b: (&Conversation, Option<Asked>), status: SidebarStatus, direction: SortDirection) -> std::cmp::Ordering {
    let order = activity_at(a.0, status, a.1.as_ref()).total_cmp(&activity_at(b.0, status, b.1.as_ref()));
    let order = if direction == SortDirection::Asc { order } else { order.reverse() };
    order.then_with(|| compare_ids(&a.0.id, &b.0.id))
}

/// Which of two chats of one Activity group comes first (`compareInGroup`): by last update the
/// group's own moment (`compare_activity`), by another sort the person's (`compare_chats`).
pub fn compare_in_group(a: (&Conversation, Option<Asked>), b: (&Conversation, Option<Asked>), status: SidebarStatus, view: &SidebarView) -> std::cmp::Ordering {
    if view.sort_by == SidebarSortBy::Updated { compare_activity(a, b, status, view.direction) } else { compare_chats(a.0, b.0, view) }
}

/// The chats the moveset walks when it goes through the active ones (`movesetActive`): Richiede
/// input, In corso, Completate, each in the order Activity shows it (`compare_in_group`); never an
/// archived or softly deleted chat, nor one an agent started that is no row; a Bot only while it
/// works. `held`: see `sidebar_status`.
pub fn moveset_active<'a>(conversations: &'a [Conversation], state: &SidebarState, attention: &HashSet<&str>, asked: &HashMap<&str, Asked>, held: &(impl Holds + ?Sized)) -> Vec<&'a Conversation> {
    let archived: HashSet<&str> = state.archived.iter().map(String::as_str).collect();
    let mut active: Vec<(SidebarStatus, &Conversation)> = conversations
        .iter()
        .filter(|c| c.bot_deleted_at.is_none() && !c.is_hidden_started() && !archived.contains(c.id.as_str()))
        .map(|c| (sidebar_status(c, attention, held), c))
        .filter(|(status, c)| *status != SidebarStatus::Inactive && (c.bot.is_none() || *status == SidebarStatus::Running))
        .collect();
    let rank = |s: SidebarStatus| SidebarStatus::ALL.iter().position(|x| *x == s);
    active.sort_by(|(sa, a), (sb, b)| rank(*sa).cmp(&rank(*sb)).then_with(|| compare_in_group((a, asked.get(a.id.as_str()).copied()), (b, asked.get(b.id.as_str()).copied()), *sa, &state.view)));
    active.into_iter().map(|(_, c)| c).collect()
}

/// Groups by id, in the order they were first named.
struct Groups<'a> {
    list: Vec<Group<'a>>,
    index: HashMap<String, usize>,
}

impl<'a> Groups<'a> {
    fn new() -> Self {
        Groups { list: Vec::new(), index: HashMap::new() }
    }

    fn add(&mut self, id: &str, label: &str, cwd: Option<&str>) -> &mut Group<'a> {
        let at = *self.index.entry(id.to_string()).or_insert_with(|| {
            self.list.push(Group {
                id: id.to_string(),
                label: label.to_string(),
                chats: Vec::new(),
                cwd: cwd.filter(|cwd| !cwd.is_empty()).map(str::to_string),
                forks: HashMap::new(),
            });
            self.list.len() - 1
        });
        &mut self.list[at]
    }

    fn folder(&mut self, cwd: &str) -> &mut Group<'a> {
        self.add(cwd, &name_of(cwd), Some(cwd))
    }

    fn get(&mut self, id: &str) -> Option<&mut Group<'a>> {
        self.index.get(id).map(|&at| &mut self.list[at])
    }
}

/// The chats the sidebar lists at all (`eligibleChats`): Bots and their groups have their own
/// section; archived chats and hidden projects none; chats an agent started live under their
/// starter, unless they were made rows.
fn eligible<'a>(conversations: &'a [Conversation], state: &SidebarState) -> Vec<&'a Conversation> {
    let archived: HashSet<&str> = state.archived.iter().map(String::as_str).collect();
    let hidden: HashSet<&str> = state.hidden_projects.iter().map(String::as_str).collect();
    conversations
        .iter()
        .filter(|c| {
            c.bot.is_none() && c.group.is_none() && !c.is_hidden_started() && !archived.contains(c.id.as_str()) && (c.projectless || !hidden.contains(c.project_folder()))
        })
        .collect()
}

/// Whether a chat passes the view's filter (`passesFilter`).
pub(crate) fn passes<H: Holds + ?Sized>(c: &Conversation, inputs: &Inputs<'_, H>) -> bool {
    let status = || sidebar_status(c, inputs.attention, inputs.held);
    match inputs.state.view.filter {
        SidebarFilter::All => true,
        SidebarFilter::PullRequest => current_pull_request(inputs.pull_requests.get(&c.id).map(Vec::as_slice)).is_some(),
        SidebarFilter::Attention => status() == SidebarStatus::Attention,
        SidebarFilter::Running => status() == SidebarStatus::Running,
        SidebarFilter::Done => status() == SidebarStatus::Done,
        SidebarFilter::Inactive => status() == SidebarStatus::Inactive,
    }
}

pub fn build<'a, H: Holds + ?Sized>(inputs: &Inputs<'a, H>) -> List<'a> {
    let state = inputs.state;
    let view = &state.view;
    let status = |c: &Conversation| sidebar_status(c, inputs.attention, inputs.held);
    let hidden: HashSet<&str> = state.hidden_projects.iter().map(String::as_str).collect();
    let pins: HashSet<&str> = state.pinned.iter().map(String::as_str).collect();

    let eligible = eligible(inputs.conversations, state);
    let visible: Vec<&Conversation> = eligible.iter().copied().filter(|c| passes(c, inputs)).collect();
    let by_id: HashMap<&str, &Conversation> = visible.iter().map(|c| (c.id.as_str(), *c)).collect();
    let has_active = visible.iter().any(|c| status(c) != SidebarStatus::Inactive);
    let pinned: Vec<&Conversation> = state.pinned.iter().filter_map(|id| by_id.get(id.as_str()).copied()).collect();
    let mut chats: Vec<&Conversation> = visible.iter().copied().filter(|c| !pins.contains(c.id.as_str())).collect();
    sort_chats(&mut chats, view);

    let mut groups = Groups::new();
    match view.group_by {
        SidebarGroupBy::Project => {
            // Empty known projects stay only when asked for; the folder just chosen stays usable.
            // A fork's own folder (a worktree) is its family's, not a project.
            if view.empty_groups {
                for cwd in state.project_order.iter().filter(|cwd| !hidden.contains(cwd.as_str())) {
                    groups.folder(cwd);
                }
                for c in eligible.iter().filter(|c| !c.projectless && c.fork_root.is_none()) {
                    groups.folder(c.project_folder());
                }
            }
            // Families only in the whole list: a filter shows each chat for itself.
            let (heads, mut forks) = if view.filter == SidebarFilter::All { families(&chats) } else { (chats, HashMap::new()) };
            for c in heads {
                let group = if c.projectless { groups.add("recent", cadrega_i18n::t("shell.sidebar.recents"), None) } else { groups.folder(c.project_folder()) };
                group.chats.push(c);
                if let Some(family) = forks.remove(&c.id) {
                    group.forks.insert(c.id.clone(), family);
                }
            }
            // The folder just chosen stays in sight while still empty; «Nessun progetto» (a new
            // chat's default) adds no empty Recents: Recents shows only with a projectless chat in
            // it, so with no project and no chat the view is empty and says «Nessun progetto».
            if !inputs.directory.is_empty() && view.filter == SidebarFilter::All {
                let directory = inputs.conversations.iter()
                    .find(|c| c.project_cwd.is_some() && c.cwd == inputs.directory)
                    .map_or(inputs.directory, Conversation::project_folder);
                if directory != NO_PROJECT && !hidden.contains(directory) {
                    groups.folder(directory);
                }
            }
            // Pinned projects first, then those never placed, then the order the person made.
            let (mut folders, rest): (Vec<Group>, Vec<Group>) = groups.list.into_iter().partition(|g| g.cwd.is_some());
            let mut rank: HashMap<&str, usize> = HashMap::new();
            let unplaced = folders.iter().map(|g| g.id.as_str()).filter(|id| !state.project_order.iter().any(|p| p == id));
            let order: Vec<&str> =
                state.pinned_projects.iter().map(String::as_str).chain(unplaced).chain(state.project_order.iter().map(String::as_str)).collect();
            for id in order {
                let next = rank.len();
                rank.entry(id).or_insert(next);
            }
            let ranks: Vec<usize> = folders.iter().map(|g| rank.get(g.id.as_str()).copied().unwrap_or(usize::MAX)).collect();
            let mut ranked: Vec<(usize, Group)> = ranks.into_iter().zip(folders.drain(..)).collect();
            ranked.sort_by_key(|(rank, _)| *rank);
            let groups = ranked.into_iter().map(|(_, g)| g).chain(rest).collect();
            return List { pinned, has_active, groups };
        }
        SidebarGroupBy::Status => {
            for status in SidebarStatus::ALL {
                groups.add(&format!("status:{}", status.id()), status.label(), None);
            }
            for c in chats {
                let id = format!("status:{}", status(c).id());
                groups.get(&id).expect("every status has its group").chats.push(c);
            }
            // By last update, each group goes by its own moment (`activity_at`): a chat that
            // enters a group stands where its time puts it, not at the top.
            if view.sort_by == SidebarSortBy::Updated {
                for status in SidebarStatus::ALL {
                    let group = groups.get(&format!("status:{}", status.id())).expect("every status has its group");
                    let asked = |c: &Conversation| inputs.asked.get(c.id.as_str()).copied();
                    group.chats.sort_by(|a, b| compare_in_group((a, asked(a)), (b, asked(b)), status, view));
                }
            }
        }
        SidebarGroupBy::Date => {
            for bucket in DateBucket::ALL {
                groups.add(&format!("date:{}", bucket.id()), bucket.label(), None);
            }
            let days = Days::seen_from(inputs.now);
            for c in chats {
                let at = if view.sort_by == SidebarSortBy::Created { c.created_at.unwrap_or(c.updated_at) } else { c.updated_at };
                let id = format!("date:{}", days.bucket(at).id());
                groups.get(&id).expect("every date has its group").chats.push(c);
            }
        }
        SidebarGroupBy::Provider => {
            for (provider, label) in PROVIDER_LABELS {
                groups.add(&provider_group(provider), label, None);
            }
            // A provider newer than this crate has no group: its chats wait for one.
            for c in chats {
                if let Some(group) = groups.get(&provider_group(c.provider)) {
                    group.chats.push(c);
                }
            }
        }
        SidebarGroupBy::None => groups.add("all", cadrega_i18n::t("shell.sidebar.allChats"), None).chats = chats,
    }
    let groups = groups.list.into_iter().filter(|g| !g.chats.is_empty() || view.empty_groups).collect();
    List { pinned, has_active, groups }
}

fn provider_group(provider: Provider) -> String {
    let id = match provider {
        Provider::Codex => "codex",
        Provider::Claude => "claude",
        Provider::Grok => "grok",
        Provider::Meta => "meta",
        Provider::Antigravity => "antigravity",
        Provider::Opencode => "opencode",
        Provider::Mistral => "mistral",
        Provider::Demo => "demo",
        Provider::Unknown => "",
    };
    format!("provider:{id}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_managed_worktree_shares_its_project_and_its_visibility() {
        let chat = |id: &str, cwd: &str, project: &str| -> Conversation {
            serde_json::from_value(json!({ "id": id, "title": id, "cwd": cwd, "projectCwd": project,
                "provider": "codex", "state": "idle", "updatedAt": 1.0 })).unwrap()
        };
        let chats = vec![chat("a", "/app", ""), chat("b", "/worktrees/cadrega-app", "/app")];
        let mut state = SidebarState::default();
        state.view.group_by = SidebarGroupBy::Project;
        state.view.empty_groups = true;
        let none = HashSet::new();
        let prs = PullRequests::new();
        let asked = HashMap::new();
        for hidden in [false, true] {
            if hidden { state.hidden_projects.push("/app".into()); }
            let list = build(&Inputs { conversations: &chats, state: &state, directory: &chats[1].cwd, attention: &none, pull_requests: &prs, now: 0., held: &crate::NothingHeld, asked: &asked });
            if hidden {
                assert!(list.groups.is_empty());
            } else {
                assert_eq!(list.groups.len(), 1);
                assert_eq!(list.groups[0].cwd.as_deref(), Some("/app"));
                assert_eq!(list.groups[0].chats.len(), 2);
                assert_eq!(chats[1].cwd, "/worktrees/cadrega-app");
            }
        }
    }

    #[test]
    fn recents_shows_only_with_a_projectless_chat_and_a_chosen_folder_stays_while_empty() {
        // sidebarView.test.ts «shows Recents only with a projectless chat…»: the same answers.
        let mut state = SidebarState::default();
        state.view.group_by = SidebarGroupBy::Project;
        let none = HashSet::new();
        let prs = PullRequests::new();
        let asked = HashMap::new();
        let groups = |chats: &[Conversation], state: &SidebarState, directory: &str| -> Vec<(String, Vec<String>)> {
            build(&Inputs { conversations: chats, state, directory, attention: &none, pull_requests: &prs, now: 0., held: &crate::NothingHeld, asked: &asked })
                .groups
                .iter()
                .map(|g| (g.id.clone(), g.chats.iter().map(|c| c.id.clone()).collect()))
                .collect()
        };
        // «Nessun progetto», a new chat's default, with no chat: no empty Recents, so the view says «Nessun progetto».
        assert!(groups(&[], &state, NO_PROJECT).is_empty());
        let loose: Conversation = serde_json::from_value(json!({ "id": "loose", "title": "loose", "cwd": NO_PROJECT, "projectless": true,
            "provider": "codex", "state": "idle", "updatedAt": 1.0 })).unwrap();
        assert_eq!(groups(std::slice::from_ref(&loose), &state, NO_PROJECT), [("recent".to_string(), vec!["loose".to_string()])]);
        // A real folder just added from «+» stays in sight while empty, unless hidden.
        assert_eq!(groups(&[], &state, "/workspace/new"), [("/workspace/new".to_string(), Vec::<String>::new())]);
        state.hidden_projects.push("/workspace/new".into());
        assert!(groups(&[], &state, "/workspace/new").is_empty());
    }

    #[test]
    fn a_started_chat_is_a_row_only_once_shown() {
        let chat = |id: &str, orchestra: serde_json::Value| -> Conversation {
            serde_json::from_value(json!({ "id": id, "title": id, "cwd": "/w/app", "provider": "codex", "state": "idle", "updatedAt": 1.0, "orchestra": orchestra })).unwrap()
        };
        let chats = vec![chat("p", json!(null)), chat("hidden", json!({ "parent": "p" })), chat("shown", json!({ "parent": "p", "shown": true }))];
        let state = SidebarState::default();
        let none = HashSet::new();
        let prs = PullRequests::new();
        let asked = HashMap::new();
        let inputs = Inputs { conversations: &chats, state: &state, directory: "", attention: &none, pull_requests: &prs, now: 0., held: &crate::NothingHeld, asked: &asked };
        let list = build(&inputs);
        let ids: Vec<&str> = list.groups.iter().flat_map(|g| g.members()).map(|c| c.id.as_str()).collect();
        assert_eq!(ids, ["p", "shown"]);
    }

    #[test]
    fn activity_has_one_kind_of_row_a_fork_stands_by_itself_at_its_time() {
        let chat = |id: &str, extra: serde_json::Value| -> Conversation {
            let mut v = json!({ "id": id, "title": id, "cwd": "/w/app", "provider": "codex", "state": "running", "updatedAt": 1.0 });
            v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            serde_json::from_value(v).unwrap()
        };
        let chats = vec![
            chat("o", json!({ "runId": "r1", "turnStartedAt": 100.0 })),
            chat("f", json!({ "runId": "r2", "turnStartedAt": 300.0, "forkOf": "o", "forkRoot": "o" })),
            chat("g", json!({ "runId": "r3", "turnStartedAt": 200.0, "forkOf": "o", "forkRoot": "o" })),
        ];
        let mut state = SidebarState::default();
        state.view.group_by = SidebarGroupBy::Status;
        let none = HashSet::new();
        let prs = PullRequests::new();
        let asked = HashMap::new();
        let list = build(&Inputs { conversations: &chats, state: &state, directory: "", attention: &none, pull_requests: &prs, now: 0., held: &crate::NothingHeld, asked: &asked });
        let running = list.groups.iter().find(|g| g.id == "status:running").unwrap();
        // No family in Activity: each fork is a row of its own, where its turn's start puts it.
        assert!(running.forks.is_empty());
        assert_eq!(running.chats.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["f", "g", "o"]);
    }

    #[test]
    fn a_fork_the_person_makes_of_a_started_chat_is_their_own_row() {
        // The core makes it the person's own (14 November 2026): no link, where it came from
        // kept, forked from the started chat. It is an ordinary row, with no Orchestra mark.
        let row = |id: &str, extra: serde_json::Value| -> Conversation {
            let mut v = json!({ "id": id, "title": id, "cwd": "/w/app", "provider": "codex", "state": "idle", "updatedAt": 1.0 });
            v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            serde_json::from_value(v).unwrap()
        };
        let chats = vec![
            row("p", json!({})),
            row("k", json!({ "orchestra": { "parent": "p", "root": "p" } })),
            row("f", json!({ "forkOf": "k", "forkRoot": "k", "orchestraWas": { "parent": "p", "key": "review", "at": 2 } })),
        ];
        let state = SidebarState::default();
        let none = HashSet::new();
        let prs = PullRequests::new();
        let asked = HashMap::new();
        let inputs = Inputs { conversations: &chats, state: &state, directory: "", attention: &none, pull_requests: &prs, now: 0., held: &crate::NothingHeld, asked: &asked };
        let list = build(&inputs);
        let ids: Vec<&str> = list.groups.iter().flat_map(|g| g.members()).map(|c| c.id.as_str()).collect();
        assert!(ids.contains(&"f") && !ids.contains(&"k"), "{ids:?}");
        assert_eq!(crate::Orchestras::new(&chats).indicator("f"), None);
    }
}
