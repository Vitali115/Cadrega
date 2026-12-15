//! The sidebar's list over every Computer (`.test-data/connect/guscio-centrale.md`, §22, §23):
//! this Mac's chats and projects and those of every paired Computer the window shows, in today's
//! list by default, or one group per Computer («Per computer», `view.byComputer`). Pure: no
//! drawing, clock or file. The sidebar draws it (mod.rs, rows.rs) and the moveset walks it
//! (`walk`), from the same list.
//!
//! Each Computer is a `Source`: its chats, and its arrangement as this window applies it (this
//! Mac's: its core's; a paired Computer's: the local view over its own facts, pinned, archived
//! and hidden projects from its rows, with the folds and places this window gave its folders,
//! computers_view.rs). `cadrega_sidebar::build` makes each Computer's list, as the web build
//! would; `list` merges them.
//!
//! Identity is structural:
//! - every row is a chat of ONE Computer: `Item::on` is the source it came from, its key a
//!   `ChatKey` (`Source::key`), never a bare id: a local and a remote chat may share a raw id;
//! - a paired Computer's project folder is a group of its own (`Group::on`, its key
//!   `<pin>/project/<path>`), never a local folder with the same path;
//! - what changes this Mac's arrangement (`SidebarOp`) or reads its core is made from a local id
//!   only (`ChatKey::here_id`, `row_offers`, `group_offers`): a paired Computer's row or folder
//!   has none to give. Its folds and places go to this window's presentation instead.
use super::Event;
use crate::broker::model::ComputerEntry;
use crate::broker::protocol::{AccessState, Machine, OlderSide, ReachState, VersionState};
use crate::computers_view::{ComputersView, Filter, Present, Slot};
use crate::front::{ChatKey, Computer, Front, Pin};
use cadrega_core_client::{Conversation, SidebarGroupBy, SidebarState, SidebarView};
use cadrega_sidebar::{Asked, HeldWithFront, Holds, NothingHeld, Inputs, Orchestras, PullRequests, RowContext, SidebarOp, SidebarStatus, Variant, build, compare_chats, compare_in_group, sidebar_status};
use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

/// A paired Computer has no pull requests here in S1.
static NO_PULL_REQUESTS: PullRequests = BTreeMap::new();

/// One Computer's part of the list: its chats and its arrangement as this window applies it.
pub struct Source<'a> {
    pub computer: Computer,
    /// The paired Computer as the broker says it; none for this Mac.
    pub entry: Option<&'a ComputerEntry>,
    pub conversations: &'a [Conversation],
    pub state: Cow<'a, SidebarState>,
    /// The chats a question or a permission waits on: this Mac's approvals, a paired Computer's
    /// rows that say they wait.
    pub attention: HashSet<&'a str>,
    /// What each chat's open approvals say (since when it waits, for what): this Mac's from its
    /// approvals, a paired Computer's from its rows (`asked`).
    pub asked: HashMap<&'a str, Asked>,
    /// The chats held among Completate: this Mac's `Held`, or the paired Computer's (`there`;
    /// `NothingHeld` as `Source::there` makes it).
    pub held: &'a dyn Holds,
    /// The new chat's folder (this Mac's only).
    pub directory: &'a str,
    pub pull_requests: &'a PullRequests,
    /// The chat in front's id, when it is this Computer's; "" otherwise.
    pub selected: &'a str,
    /// Its rows may come in front: this Mac's always, a paired Computer's while it is readable
    /// (paired.rs `readable`). A row that may not is drawn muted, and is no button nor a step.
    pub open: bool,
    pub orchestra: Orchestras<'a>,
}

impl<'a> Source<'a> {
    /// This Mac's chats, with its core's arrangement.
    pub fn here(conversations: &'a [Conversation], state: &'a SidebarState, attention: HashSet<&'a str>, asked: HashMap<&'a str, Asked>, held: &'a dyn Holds, directory: &'a str, pull_requests: &'a PullRequests, selected: &'a str) -> Self {
        Source { computer: Computer::Here, entry: None, conversations, state: Cow::Borrowed(state), attention, asked, held, directory, pull_requests, selected, open: true, orchestra: Orchestras::new(conversations) }
    }

    /// A paired Computer's chats, under this Mac's view (`local`) and this window's presentation
    /// of it (`view`); `families`, its fork families shown open here.
    pub fn there(entry: &'a ComputerEntry, local: &SidebarState, view: &ComputersView, families: &[String], selected: &'a str) -> Self {
        Source {
            computer: Computer::Paired(entry.pin.clone()),
            entry: Some(entry),
            conversations: &entry.rows,
            state: Cow::Owned(there_state(entry, local, view, families)),
            attention: entry.waiting.iter().map(String::as_str).collect(),
            asked: entry.asked.iter().map(|(id, a)| (id.as_str(), *a)).collect(),
            held: &NothingHeld,
            directory: "",
            pull_requests: &NO_PULL_REQUESTS,
            selected,
            open: crate::paired::readable(entry).is_some(),
            orchestra: Orchestras::new(&entry.rows),
        }
    }

    /// A chat of this source, by its key.
    pub fn key(&self, c: &Conversation) -> Option<ChatKey> {
        ChatKey::new(self.computer.clone(), &c.id)
    }

    /// What its rows have in common, for `cadrega_sidebar::row`.
    pub fn rows(&self, now: f64) -> RowContext<'_, dyn Holds + '_> {
        RowContext { state: &self.state, attention: &self.attention, held: self.held, selected: self.selected, pull_requests: self.pull_requests, now, orchestra: &self.orchestra }
    }

    pub fn pin(&self) -> Option<&Pin> {
        self.computer.pin()
    }
}

/// Activity's order across the same Computer sources that supply the sidebar. Project
/// grouping and collapsed folders do not remove another active chat in the same project.
pub(crate) fn active_keys(sources: &[Source], view: &SidebarView) -> Vec<ChatKey> {
    let mut active = Vec::new();
    for source in sources {
        // Keep a resting local front in the walk, without manufacturing a Done state for
        // a running parent. Real holds and unread endings still take their usual priority.
        let selected = source.selected;
        let busy_parent = !selected.is_empty() && source.conversations.iter().any(|c| c.id == selected && c.chats_at_work);
        let with_front = HeldWithFront(source.held, if busy_parent { "" } else { selected });
        let held: &dyn Holds = if source.computer.is_here() { &with_front } else { source.held };
        // Which chats walk is the crate's (`moveset_active`); the order across Computers is made
        // here, each chat by its status and what its own Computer says of its approvals.
        for chat in cadrega_sidebar::moveset_active(source.conversations, &source.state, &source.attention, &source.asked, held) {
            let status = sidebar_status(chat, &source.attention, held);
            let rank = SidebarStatus::ALL.iter().position(|s| *s == status);
            active.push((rank, status, source, chat));
        }
    }
    // Each group in the order Activity shows it (`compare_in_group`), the moveset's walk with it.
    let asked = |source: &Source, chat: &Conversation| source.asked.get(chat.id.as_str()).copied();
    active.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| compare_in_group((a.3, asked(a.2, a.3)), (b.3, asked(b.2, b.3)), a.1, view)));
    active.into_iter().filter_map(|(_, _, source, chat)| source.key(chat)).collect()
}

pub(crate) fn spaces(active: &[ChatKey], current: Option<&Front>, drafts: impl Iterator<Item = Front>) -> Vec<Front> {
    let mut spaces: Vec<_> = active.iter().cloned().map(Front::Chat).collect();
    for draft in drafts {
        if !spaces.contains(&draft) {
            spaces.push(draft);
        }
    }
    if let Some(current) = current.filter(|front| !spaces.contains(front)) {
        if current.is_draft() { spaces.push(current.clone()); } else { spaces.insert(0, current.clone()); }
    }
    spaces
}

/// A paired Computer's arrangement as this window applies it: this Mac's view (its grouping,
/// sort, state filter, options), the Computer's own facts from its rows (pinned in its order of
/// rows, archived, its hidden projects), and this window's folds and places of its folders.
fn there_state(entry: &ComputerEntry, local: &SidebarState, view: &ComputersView, families: &[String]) -> SidebarState {
    let pin = &entry.pin;
    let mut hidden_projects: Vec<String> = Vec::new();
    for c in entry.rows.iter().filter(|c| entry.hidden.contains(&c.id)) {
        if !hidden_projects.iter().any(|folder| folder == c.project_folder()) {
            hidden_projects.push(c.project_folder().to_owned());
        }
    }
    if let Some(projects) = &entry.projects {
        hidden_projects.extend(projects.items.iter().filter(|p| p.hidden).map(|p| p.cwd.clone()));
    }
    SidebarState {
        pinned: entry.rows.iter().filter(|c| entry.pinned.contains(&c.id)).map(|c| c.id.clone()).collect(),
        archived: entry.archived.iter().cloned().collect(),
        hidden_projects,
        collapsed: view.collapsed.get(pin).cloned().unwrap_or_default(),
        project_order: view.positions.iter().filter_map(|slot| if let Slot::There(p, cwd) = slot { (p == pin).then(|| cwd.clone()) } else { None }).collect(),
        view: local.view.clone(),
        collapsed_groups: local.collapsed_groups.clone(),
        open_families: families.to_vec(),
        ..SidebarState::default()
    }
}

/// The paired Computers the sidebar and the rail list, in the order the «Per computer» view shows
/// them (`ComputersView::ordered`): neither the hidden ones nor those the filter leaves out.
pub fn shown_entries<'a>(entries: &'a [ComputerEntry], view: &ComputersView) -> Vec<&'a ComputerEntry> {
    let paired: Vec<Pin> = entries.iter().map(|e| e.pin.clone()).collect();
    let filter = view.filter_with(&paired);
    view.ordered(&paired)
        .into_iter()
        .filter(|pin| !view.is_hidden(pin) && filter.shows(&Computer::Paired((*pin).clone())))
        .filter_map(|pin| entries.iter().find(|e| e.pin == *pin))
        .collect()
}

/// The paired Computers the sidebar lists (`shown_entries`), as sources.
/// `front`, the chat in front, whichever Computer's.
/// `held`, each Computer's chats held among Completate (`Sidebar::held_there`).
pub fn there<'a>(entries: &'a [ComputerEntry], local: &SidebarState, view: &ComputersView, families: &HashMap<Pin, Vec<String>>, front: Option<&'a ChatKey>, held: &'a HashMap<Pin, cadrega_sidebar::Held>) -> Vec<Source<'a>> {
    shown_entries(entries, view)
        .into_iter()
        .map(|entry| {
            let selected = front.filter(|k| k.computer().pin() == Some(&entry.pin)).map_or("", ChatKey::id);
            let mut source = Source::there(entry, local, view, families.get(&entry.pin).map_or(&[][..], Vec::as_slice), selected);
            if let Some(held) = held.get(&entry.pin) {
                source.held = held;
            }
            source
        })
        .collect()
}

/// No paired Computer's chats held, for the tests.
#[cfg(test)]
pub(crate) static NONE_HELD_THERE: std::sync::LazyLock<HashMap<Pin, cadrega_sidebar::Held>> = std::sync::LazyLock::new(HashMap::new);

/// Whether this Mac's chats are listed, with these Computers paired.
pub fn here_shown(entries: &[ComputerEntry], view: &ComputersView) -> bool {
    let paired: Vec<Pin> = entries.iter().map(|e| e.pin.clone()).collect();
    view.filter_with(&paired).shows(&Computer::Here)
}

/// A row of the list: a chat, and the source (the Computer) it came from.
#[derive(Clone, Copy, Debug)]
pub struct Item<'a> {
    pub on: usize,
    pub chat: &'a Conversation,
}

impl PartialEq for Item<'_> {
    fn eq(&self, other: &Self) -> bool {
        self.on == other.on && self.chat.id == other.chat.id
    }
}

/// A group of the list: a project folder of one Computer, or a group of the view (Recents, a
/// state, a date, a provider) of every Computer in the one list, or of one in «Per computer».
#[derive(Clone, Debug)]
pub struct Group<'a> {
    /// Its identity in the window (where it was drawn, how it folds, its «Show more»): a folder of
    /// this Mac's by its path and a group of the view by its id, as the sidebar always named them;
    /// a paired Computer's folder `<pin>/project/<path>`, one of its view groups in «Per computer»
    /// `<pin>/group/<id>`.
    pub key: String,
    /// Its id in its arrangement: a folder's path, or a view group's id ("recent", "status:done").
    pub id: String,
    /// The Computer it is of: a folder's, or in «Per computer» its part's; none for a group of the
    /// view in the one list, whose chats are of every Computer.
    pub on: Option<usize>,
    pub label: String,
    /// A folder's path on its Computer.
    pub cwd: Option<String>,
    pub chats: Vec<Item<'a>>,
    /// A fork family's other chats under its original, by the original's source and id.
    pub forks: HashMap<(usize, String), Vec<Item<'a>>>,
}

impl<'a> Group<'a> {
    pub fn forks_of(&self, item: Item<'a>) -> Option<&Vec<Item<'a>>> {
        self.forks.get(&(item.on, item.chat.id.clone()))
    }

    /// Every chat in it: each row's, and the forks under them.
    pub fn members(&self) -> impl Iterator<Item = Item<'a>> + '_ {
        self.chats.iter().flat_map(move |i| std::iter::once(*i).chain(self.forks_of(*i).into_iter().flatten().copied()))
    }

}

/// The list the sidebar draws: its Pinned, its groups.
#[derive(Clone, Debug, Default)]
pub struct List<'a> {
    pub pinned: Vec<Item<'a>>,
    /// Some shown chat is not Inattivo: a closed Inattivo docks at the list's foot.
    pub has_active: bool,
    pub groups: Vec<Group<'a>>,
}

impl List<'_> {
    /// How many chats it shows, Pinned and forks in.
    pub fn count(&self) -> usize {
        self.pinned.len() + self.groups.iter().map(|g| g.members().count()).sum::<usize>()
    }
}

/// A paired Computer's folder's key in the window.
pub fn folder_key(computer: &Computer, cwd: &str) -> String {
    match computer.pin() {
        None => cwd.to_string(),
        Some(pin) => format!("{pin}/project/{cwd}"),
    }
}

/// A project folder as a drag carries it: its Computer and its path there, and its key.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Folder {
    pub computer: Computer,
    pub cwd: String,
    pub key: String,
}

impl List<'_> {
    /// Its project folders, in its order.
    pub fn folders(&self, sources: &[Source]) -> Vec<Folder> {
        self.groups
            .iter()
            .filter_map(|g| Some(Folder { computer: sources[g.on?].computer.clone(), cwd: g.cwd.clone()?, key: g.key.clone() }))
            .collect()
    }
}

/// `lists` merged into one, each kept in its own order: at each step the head that comes first
/// by `before`, of two alike the earlier list's (this Mac's first).
fn interleave<T>(lists: Vec<Vec<T>>, before: impl Fn(&T, &T) -> bool) -> Vec<T> {
    let mut lists: Vec<VecDeque<T>> = lists.into_iter().map(VecDeque::from).collect();
    let mut out = Vec::new();
    loop {
        let mut best: Option<usize> = None;
        for (i, list) in lists.iter().enumerate() {
            let Some(head) = list.front() else { continue };
            if best.is_none_or(|b| before(head, &lists[b][0])) {
                best = Some(i);
            }
        }
        let Some(b) = best else { return out };
        out.extend(lists[b].pop_front());
    }
}

/// The list of the sources `which` (indices into `sources`, this Mac's first): one Computer's
/// alone as `cadrega_sidebar::build` makes it, or several merged, each Computer's own order kept.
///
/// - Pinned: each Computer's pinned chats, in the sources' order.
/// - By project: this Mac's pinned folders first; then the folders not placed by hand, every
///   Computer's, by their first chat in the view's order; then those placed by hand, this Mac's
///   in its core's order with the paired Computers' among them where the person put them
///   (`positions`); then Recents, the projectless chats of every Computer in the view's order.
/// - Any other grouping: the view's groups in their order, each with the chats of every
///   Computer in the view's order.
pub fn list<'a>(sources: &'a [Source<'a>], which: &[usize], now: f64, positions: &[Slot]) -> List<'a> {
    let Some(&first) = which.first() else { return List::default() };
    let view = sources[first].state.view.clone();
    if view.by_computer && view.group_by == SidebarGroupBy::Project && which.len() == 1
        && let Some(entry) = sources[first].entry && let Some(projects) = &entry.projects {
        let list = build_one(&sources[first], now);
        let mut groups: Vec<_> = list.groups.iter().map(|g| group_of(sources, first, g, Some(first))).collect();
        let ranks: HashMap<_, _> = projects.items.iter().enumerate().map(|(rank,p)| (p.cwd.as_str(),rank)).collect();
        groups.extend(unlisted_folders(&sources[first], first, &list, &view, true));
        groups.sort_by_key(|g| match &g.cwd { Some(cwd) => ranks.get(cwd.as_str()).copied().unwrap_or(usize::MAX-1), None => usize::MAX });
        return List {pinned: list.pinned.into_iter().map(|chat| Item {on:first,chat}).collect(),has_active:list.has_active,groups};
    }
    let built: Vec<(usize, cadrega_sidebar::List<'a>)> = which.iter().map(|&i| (i, build_one(&sources[i], now))).collect();
    // A Computer's own part of «Per computer»: its view groups are its own.
    let alone = (which.len() == 1).then_some(first);
    let pinned = built.iter().flat_map(|(i, l)| l.pinned.iter().map(move |c| Item { on: *i, chat: c })).collect();
    let has_active = built.iter().any(|(_, l)| l.has_active);
    let groups = if view.group_by == SidebarGroupBy::Project { by_project(sources, &built, &view, positions, alone) } else { by_view(sources, &built, &view, now, alone) };
    List { pinned, has_active, groups }
}

/// A checkout may be present in the catalog even when none of its chats fits in the rows received.
fn unlisted_folders<'a>(source: &Source, on: usize, list: &cadrega_sidebar::List, view: &SidebarView, owner_order: bool) -> Vec<Group<'a>> {
    let Some(entry) = source.entry else { return Vec::new() };
    let Some(projects) = &entry.projects else { return Vec::new() };
    if !view.empty_groups && !owner_order { return Vec::new(); }
    let drawn: HashSet<&str> = list.groups.iter().filter_map(|g| g.cwd.as_deref()).collect();
    projects.visible().filter(|p| !drawn.contains(p.cwd.as_str()) && (view.empty_groups ||
        view.filter == cadrega_core_client::SidebarFilter::All && (p.pinned || p.chats > 0 && entry.total > entry.rows.len() as u64)))
        .map(|p| {
            let label = std::path::Path::new(&p.cwd).file_name().and_then(|n| n.to_str()).unwrap_or(&p.cwd);
            Group { key: folder_key(&source.computer, &p.cwd), id: p.cwd.clone(), on: Some(on),
                label: label.to_owned(), cwd: Some(p.cwd.clone()), chats: Vec::new(), forks: HashMap::new() }
        }).collect()
}

fn build_one<'a>(source: &'a Source<'a>, now: f64) -> cadrega_sidebar::List<'a> {
    build(&Inputs {
        conversations: source.conversations,
        state: &source.state,
        directory: source.directory,
        attention: &source.attention,
        pull_requests: source.pull_requests,
        now,
        held: source.held,
        asked: &source.asked,
    })
}

/// A Computer's group as the list's.
fn group_of<'a>(sources: &[Source], on: usize, g: &cadrega_sidebar::Group<'a>, alone: Option<usize>) -> Group<'a> {
    let item = |c: &&'a Conversation| Item { on, chat: c };
    let computer = &sources[on].computer;
    let (key, owner) = match (&g.cwd, alone) {
        (Some(cwd), _) => (folder_key(computer, cwd), Some(on)),
        (None, Some(_)) => (computer.pin().map_or_else(|| g.id.clone(), |pin| format!("{pin}/group/{}", g.id)), Some(on)),
        (None, None) => (g.id.clone(), None),
    };
    Group {
        key,
        id: g.id.clone(),
        on: owner,
        label: g.label.clone(),
        cwd: g.cwd.clone(),
        chats: g.chats.iter().map(item).collect(),
        forks: g.forks.iter().map(|(head, forks)| ((on, head.clone()), forks.iter().map(item).collect())).collect(),
    }
}

/// Groups of the view with one id, from several Computers, as one: their chats in the view's order.
fn joined<'a>(parts: Vec<Group<'a>>, sources: &[Source], view: &SidebarView) -> Option<Group<'a>> {
    let mut parts = parts.into_iter();
    let mut out = parts.next()?;
    let rest: Vec<Group<'a>> = parts.collect();
    if rest.is_empty() {
        return Some(out);
    }
    let mut lists = vec![std::mem::take(&mut out.chats)];
    for part in rest {
        lists.push(part.chats);
        out.forks.extend(part.forks);
    }
    // A group of Activity's: every Computer's chats in its one order (`compare_in_group`), by
    // the moment each counts from; any other group in the view's.
    let status = out.id.strip_prefix("status:").and_then(|id| SidebarStatus::ALL.iter().copied().find(|s| s.id() == id));
    let asked = |i: &Item| sources.get(i.on).and_then(|s| s.asked.get(i.chat.id.as_str()).copied());
    out.chats = interleave(lists, |a, b| match status {
        Some(status) => compare_in_group((a.chat, asked(a)), (b.chat, asked(b)), status, view).is_lt(),
        None => compare_chats(a.chat, b.chat, view).is_lt(),
    });
    Some(out)
}

fn by_project<'a>(sources: &[Source], built: &[(usize, cadrega_sidebar::List<'a>)], view: &SidebarView, positions: &[Slot], alone: Option<usize>) -> Vec<Group<'a>> {
    let mut pinned = Vec::new();
    let mut unplaced: Vec<Vec<Group<'a>>> = Vec::new();
    let mut placed_here = Vec::new();
    let mut placed_there: Vec<(Slot, Group<'a>)> = Vec::new();
    let mut rest: Vec<Group<'a>> = Vec::new();
    for (on, list) in built {
        let state = &sources[*on].state;
        // Membership by lookup, not a walk of the order for each group.
        let ordered: HashSet<&str> = state.project_order.iter().map(String::as_str).collect();
        let mut own = Vec::new();
        for g in &list.groups {
            let group = group_of(sources, *on, g, alone);
            match (&g.cwd, sources[*on].pin()) {
                (Some(cwd), None) if state.pinned_projects.contains(cwd) => pinned.push(group),
                (Some(cwd), None) if ordered.contains(cwd.as_str()) => placed_here.push(group),
                (Some(cwd), Some(pin)) if ordered.contains(cwd.as_str()) => placed_there.push((Slot::There(pin.clone(), cwd.clone()), group)),
                (Some(_), _) => own.push(group),
                (None, _) => rest.push(group),
            }
        }
        if view.empty_groups { own.extend(unlisted_folders(&sources[*on], *on, list, view, false)); }
        unplaced.push(own);
    }
    // A folder with a chat before one with none, by its first chat; one with none waits its turn.
    let unplaced = interleave(unplaced, |a, b| match (a.chats.first(), b.chats.first()) {
        (Some(a), Some(b)) => compare_chats(a.chat, b.chat, view).is_lt(),
        (Some(_), None) => true,
        _ => false,
    });
    let placed = place(positions, placed_here, placed_there);
    // Recents: one group of every Computer's projectless chats.
    let mut views: Vec<(String, Vec<Group<'a>>)> = Vec::new();
    for g in rest {
        match views.iter_mut().find(|(id, _)| *id == g.id) {
            Some((_, parts)) => parts.push(g),
            None => views.push((g.id.clone(), vec![g])),
        }
    }
    let rest = views.into_iter().filter_map(|(_, parts)| joined(parts, sources, view));
    pinned.into_iter().chain(unplaced).chain(placed).chain(rest).collect()
}

/// The ordered projects in the order's slots: each `Here` takes the next of this Mac's, each
/// `There` the first of that Computer's folder not yet placed; what no slot took follows, this
/// Mac's then the others', each in the order it came. Indexed by slot (once per group), not a
/// search and a removal for each slot, which cost O(P²) with P ordered projects.
fn place<T>(positions: &[Slot], here: Vec<T>, there: Vec<(Slot, T)>) -> Vec<T> {
    let mut by_slot: HashMap<&Slot, VecDeque<usize>> = HashMap::new();
    for (at, (slot, _)) in there.iter().enumerate() {
        by_slot.entry(slot).or_default().push_back(at);
    }
    let mut here = here.into_iter();
    let mut order: Vec<Result<T, usize>> = Vec::with_capacity(positions.len());
    for slot in positions {
        match slot {
            Slot::Here => order.extend(here.next().map(Ok)),
            there_slot => {
                if let Some(at) = by_slot.get_mut(there_slot).and_then(VecDeque::pop_front) {
                    order.push(Err(at));
                }
            }
        }
    }
    let mut there: Vec<Option<T>> = there.into_iter().map(|(_, g)| Some(g)).collect();
    let mut placed: Vec<T> = order.into_iter().map(|o| o.unwrap_or_else(|at| there[at].take().expect("taken once"))).collect();
    placed.extend(here);
    placed.extend(there.into_iter().flatten());
    placed
}

fn by_view<'a>(sources: &[Source], built: &[(usize, cadrega_sidebar::List<'a>)], view: &SidebarView, now: f64, alone: Option<usize>) -> Vec<Group<'a>> {
    // The view's groups in their order, as the builder makes them with nothing in them.
    let skeleton_state = SidebarState { view: SidebarView { empty_groups: true, ..view.clone() }, ..SidebarState::default() };
    let (nobody, none) = (HashSet::new(), HashMap::new());
    let skeleton: Vec<String> = build(&Inputs { conversations: &[], state: &skeleton_state, directory: "", attention: &nobody, pull_requests: &NO_PULL_REQUESTS, now, held: &NothingHeld as &dyn Holds, asked: &none }).groups.iter().map(|g| g.id.clone()).collect();
    skeleton
        .iter()
        .filter_map(|id| {
            let parts: Vec<Group<'a>> = built.iter().filter_map(|(on, list)| list.groups.iter().find(|g| g.id == *id).map(|g| group_of(sources, *on, g, alone))).collect();
            joined(parts, sources, view)
        })
        .filter(|g| !g.chats.is_empty() || view.empty_groups)
        .collect()
}

/// Whether `item` is the chat `key` names.
pub fn is_key(sources: &[Source], item: Item, key: &ChatKey) -> bool {
    sources[item.on].computer == *key.computer() && item.chat.id == key.id()
}

/// How a group is drawn this time: `cadrega_sidebar::group_shape`'s rule over the list's items,
/// the chat in front known by its key (a paired Computer's chat with the id of the one in front
/// is not it). A folder folds by its Computer's arrangement as this window applies it, a group
/// of the view by this Mac's.
#[derive(Clone, Debug, PartialEq)]
pub struct Shape<'a> {
    pub expanded: bool,
    pub shown: Vec<Item<'a>>,
    pub show_more: bool,
    pub show_less: bool,
    pub running: Option<(&'a str, bool)>,
    pub docked: bool,
    pub variant: Variant,
    /// How many chats it holds (a family counts as one): its header's number.
    pub count: usize,
}

#[allow(clippy::too_many_arguments)]
pub fn shape<'a>(group: &Group<'a>, sources: &[Source], local: &SidebarState, front: Option<&ChatKey>, page: usize, show_all: bool, has_active: bool) -> Shape<'a> {
    let expanded = match (&group.cwd, group.on) {
        (Some(cwd), Some(on)) => !sources[on].state.collapsed.iter().any(|c| c == cwd),
        _ => !local.collapsed_groups.iter().any(|g| *g == group.id),
    };
    // «Per dopo»'s groups are whole: no «Show more» (docs/sidebar.md «Per dopo»).
    let later = super::later::is_group(&group.key);
    let limit = if show_all || later { usize::MAX } else { 5 + page * 5 };
    let is_front = |i: &Item| front.is_some_and(|key| is_key(sources, *i, key));
    let in_front = |i: &Item| is_front(i) || group.forks_of(*i).is_some_and(|forks| forks.iter().any(is_front));
    let shown = group.chats.iter().enumerate().filter(|(n, i)| *n < limit || in_front(i)).map(|(_, i)| *i).collect();
    let by_project = super::later::by_project(&local.view);
    let variant = if group.cwd.is_some() {
        Variant::Nested
    } else if by_project {
        Variant::Recent
    } else {
        Variant::Grouped
    };
    Shape {
        expanded,
        shown,
        show_more: !show_all && group.chats.len() > limit,
        show_less: !show_all && page > 0,
        running: cadrega_sidebar::group_run(group.members().map(|i| i.chat)),
        docked: local.view.group_by == SidebarGroupBy::Status && has_active && group.id == "status:inactive" && !expanded,
        variant,
        count: group.chats.len(),
    }
}

/// Whether every group is closed: the header's button opens them all.
pub fn all_collapsed(groups: &[&Group], sources: &[Source], local: &SidebarState) -> bool {
    !groups.is_empty() && groups.iter().all(|g| !shape(g, sources, local, None, 0, false, false).expanded)
}

/// What a row lets the person do; rows.rs draws exactly this.
#[derive(Clone, Debug, PartialEq)]
pub struct RowOffers {
    /// A press: this Mac's chat by its local id (`select_chat`), a paired Computer's by its key
    /// (`Shell::go_to` alone), or while its Computer cannot be read, that Computer looked at now
    /// (the broker's `try`: only on the person's press).
    pub select: Option<Event>,
    /// Pin and archive on hover: this Mac's arrangement, by the local id.
    pub pin: Option<SidebarOp>,
    pub archive: Vec<SidebarOp>,
    /// Its id on this Mac's core, for what reads or writes it: its hover card, dragging it into a
    /// composer, its Orchestra menu. None for a paired Computer's chat.
    pub local: Option<String>,
    /// A family's toggle: this Mac's arrangement, or this window's memory for a paired Computer's.
    pub family: Option<Event>,
}

/// What a row of the chat `key` offers. `pinned`, as its arrangement says; `with`, the forks a
/// folded family archives with it; `family`, its family's first chat and whether it shows open.
pub fn row_offers(key: &ChatKey, open: bool, pinned: bool, with: &[&Conversation], family: Option<(&str, bool)>) -> RowOffers {
    match (key.here_id(), key.computer().pin()) {
        (Some(id), _) => RowOffers {
            select: Some(Event::Select(id.to_string())),
            pin: Some(SidebarOp::PinChat { id: id.to_string(), pinned: !pinned }),
            archive: std::iter::once(id).chain(with.iter().map(|f| f.id.as_str())).map(|id| SidebarOp::ArchiveChat { id: id.to_string(), archived: true }).collect(),
            local: Some(id.to_string()),
            family: family.map(|(root, open)| Event::Arrange(SidebarOp::OpenFamily { id: root.to_string(), open: !open })),
        },
        (None, Some(pin)) => RowOffers {
            // A row of a Computer that cannot be read now: the person's press looks at it now.
            select: Some(if open { Event::SelectPaired(key.clone()) } else { Event::Try(pin.clone()) }),
            pin: None,
            archive: Vec::new(),
            local: None,
            family: family.map(|(root, open)| Event::OpenThere { pin: pin.clone(), root: root.to_string(), open: !open }),
        },
        (None, None) => RowOffers { select: None, pin: None, archive: Vec::new(), local: None, family: None },
    }
}

/// What a group's header lets the person do; rows.rs draws exactly this.
#[derive(Clone, Debug, PartialEq)]
pub struct GroupOffers {
    /// A press on the header folds or opens it.
    pub fold: Event,
    /// «Nuova chat» in it: this Mac's folder, or Recents of the one list or of this Mac's part.
    pub new_chat: Option<Event>,
    /// The «⋯» and the hover card: this Mac's folder, by its path.
    pub local: Option<String>,
    /// The folder a drag of the header carries.
    pub drag: Option<Folder>,
}

pub fn group_offers(group: &Group, sources: &[Source], expanded: bool) -> GroupOffers {
    let computer = group.on.map(|on| &sources[on].computer);
    match (&group.cwd, computer.and_then(Computer::pin)) {
        (Some(cwd), None) => GroupOffers {
            fold: Event::Arrange(SidebarOp::CollapseFolder { cwd: cwd.clone(), collapsed: expanded }),
            new_chat: Some(Event::NewChat(Some(cwd.clone()))),
            local: Some(cwd.clone()),
            drag: Some(Folder { computer: Computer::Here, cwd: cwd.clone(), key: group.key.clone() }),
        },
        (Some(cwd), Some(pin)) => GroupOffers {
            fold: Event::Present(Present::Folder { pin: pin.clone(), cwd: cwd.clone(), collapsed: expanded }),
            new_chat: group.on.and_then(|i|sources[i].entry).filter(|e| e.projects.as_ref().and_then(|p|p.find(cwd)).is_some_and(|p|!p.hidden))
                .map(|e|Event::Launch {computer:Computer::Paired(pin.clone()),incarnation:Some(e.incarnation.clone()),intent:crate::launcher::Intent::Project(cwd.clone())}),
            local: None,
            drag: group.on.filter(|i| !sources[*i].state.view.by_computer || sources[*i].entry.is_none_or(|e|e.projects.is_none())).map(|_|Folder { computer: Computer::Paired(pin.clone()), cwd: cwd.clone(), key: group.key.clone() }),
        },
        // A group of the view folds by this Mac's arrangement, by its id, in every part.
        (None, pin) => GroupOffers {
            fold: Event::Arrange(SidebarOp::CollapseGroup { id: group.id.clone(), collapsed: expanded }),
            new_chat: (group.id == "recent" && pin.is_none()).then_some(Event::NewRecent),
            local: None,
            drag: None,
        },
    }
}

/// Every group folded (`fold`) or opened, as the header's button does: this Mac's arrangement for
/// its folders and the view's groups, this window's presentation for the paired Computers' folders.
pub fn fold_all(groups: &[&Group], sources: &[Source], fold: bool) -> (SidebarOp, Present) {
    let here = |g: &&&Group| g.on.is_none_or(|on| sources[on].computer.is_here());
    let op = if fold {
        let folders = groups.iter().filter(here).filter_map(|g| g.cwd.clone()).collect();
        let mut others: Vec<String> = Vec::new();
        for g in groups.iter().filter(|g| g.cwd.is_none()) {
            if !others.contains(&g.id) {
                others.push(g.id.clone());
            }
        }
        SidebarOp::SetCollapsed { collapsed: Some(folders), collapsed_groups: Some(others) }
    } else {
        SidebarOp::SetCollapsed { collapsed: Some(vec![]), collapsed_groups: Some(vec![]) }
    };
    let there = if fold { groups.iter().filter_map(|g| Some((sources[g.on?].pin()?.clone(), g.cwd.clone()?))).collect() } else { Vec::new() };
    (op, Present::Folders { collapsed: there })
}

/// The chats a swipe walks in `list` (docs/shell.md, «The moveset's order»): the rule of
/// `model::steps` over its Pinned and its groups, with only the chats that may come in front
/// (`Source::open`), as their keys. `seen`: when a chat was last in front.
pub fn walk(list: &List, sources: &[Source], by_project: bool, front: Option<&ChatKey>, seen: &dyn Fn(Item) -> f64) -> Vec<ChatKey> {
    let open = |i: &Item| sources[i.on].open;
    let groups = std::iter::once(list.pinned.clone()).chain(list.groups.iter().map(|g| g.members().collect())).map(|g: Vec<Item>| g.into_iter().filter(open).collect()).collect();
    let in_front = |i: Item| front.is_some_and(|key| is_key(sources, i, key));
    crate::model::steps(groups, by_project, in_front, seen).into_iter().filter_map(|i| sources[i.on].key(i.chat)).collect()
}

/// Where a paired Computer stands, as the sidebar says it (§23.4).
#[derive(Clone, Debug, PartialEq)]
pub enum Standing {
    /// It speaks another wire: «versione diversa».
    Other(Option<OlderSide>),
    /// It has not let this Mac in, as far as it knows: «accesso non confermato».
    Unconfirmed,
    /// Readable, and a chat of it waits for the person: «ti aspetta».
    Waiting,
    /// Readable, with chats at work: «N al lavoro».
    Working(usize),
    /// Readable, and nothing to say.
    Quiet,
    /// Not readable yet: «si collega…».
    Connecting,
    /// Not reached now: when it was last seen.
    Seen(Option<f64>),
}

/// The same reading of the directory supplies both the Computer heading and the launcher.
pub(crate) struct Environment {
    pub activity: Option<crate::broker::protocol::Activity>,
    pub state: &'static str,
    pub seen: Option<f64>,
    pub words: String,
    pub details: String,
}

pub(crate) fn readiness(entry: &ComputerEntry) -> (&'static str, &'static str) {
    let status = &entry.status;
    if status.version.state == VersionState::Other {
        ("version", cadrega_i18n::t("shell.sidebar.versionMismatch"))
    } else if matches!(status.access.state, AccessState::Removed | AccessState::Unconfirmed | AccessState::Unreadable) {
        ("withdrawn", cadrega_i18n::t("shell.sidebar.accessUnconfirmed"))
    } else if crate::paired::readable(entry).is_some() {
        ("reachable", cadrega_i18n::t("shell.sidebar.reachable"))
    } else {
        match status.reach.state {
            ReachState::Connecting | ReachState::Reachable => ("connecting", cadrega_i18n::t("shell.sidebar.connecting")),
            ReachState::Unreachable => ("unreachable", cadrega_i18n::t("shell.sidebar.unreachable")),
            ReachState::Unknown => ("unknown", cadrega_i18n::t("shell.sidebar.needsVerification")),
        }
    }
}

pub(crate) fn selectable(state: &str) -> bool { !matches!(state, "version" | "withdrawn") }

fn counted_activity<'a>(chats: impl Iterator<Item=&'a Conversation>, attention: &HashSet<&str>) -> crate::broker::protocol::Activity {
    let mut sum = crate::broker::protocol::Activity { working: 0, waiting: 0 };
    let chats = chats.filter(|c| c.bot_deleted_at.is_none() && !c.is_hidden_started());
    for chat in chats {
        match sidebar_status(chat, attention, &NothingHeld) {
            SidebarStatus::Attention => sum.waiting += 1,
            SidebarStatus::Running if chat.bot.is_none() && chat.group.is_none() => sum.working += 1,
            _ => {}
        }
    }
    sum
}

pub(crate) fn environment(entry: &ComputerEntry, when: &dyn Fn(f64) -> String) -> Environment {
    let status = &entry.status;
    let (state, label) = readiness(entry);
    let seen = status.reach.last_contact.or(entry.seen_at);
    // Another wire: which Mac to update, in the words its chat rows and folders say it with; the
    // heading's line starts with a capital, as its other states do.
    let label = match state {
        "version" => Standing::Other(status.version.older).words(&entry.name, &|_| String::new()).map(|said| {
            let mut rest = said.chars();
            rest.next().map(|first| first.to_uppercase().collect::<String>() + rest.as_str()).unwrap_or_default()
        }).unwrap_or_else(|| label.to_string()),
        _ => label.to_string(),
    };
    let mut words = vec![label];
    let activity = (state == "reachable").then(|| entry.activity.unwrap_or_else(|| {
        let attention = entry.waiting.iter().map(String::as_str).collect();
        counted_activity(entry.rows.iter().filter(|c| !entry.archived.contains(&c.id)), &attention)
    }));
    if let Some(activity) = activity {
        if let Some(road) = status.reach.road {
            words.push(match road { crate::broker::protocol::Road::Direct => cadrega_i18n::t("shell.sidebar.direct"), crate::broker::protocol::Road::Bridge => "relay" }.into());
        }
        if status.version.state == VersionState::Same { words.push(cadrega_i18n::t("shell.sidebar.compatible").into()); }
        words.push(cadrega_i18n::tf("shell.sidebar.workingWaiting", &[("value", &(activity.working).to_string()), ("second", &(activity.waiting).to_string()), ("third", &(if entry.activity.is_none() && entry.rows.len() < entry.total as usize { cadrega_i18n::t("shell.sidebar.inTheList") } else { "" }).to_string())]));
    } else if let Some(at) = seen {
        words.push(cadrega_i18n::tf("shell.sidebar.seen", &[("value", &(when(at)).to_string())]));
    }
    let words = words.join(" · ");
    let mut details = vec![words.clone()];
    if let Some(at) = status.reach.since { details.push(cadrega_i18n::tf("shell.sidebar.for", &[("value", &(when(at)).to_string())])); }
    else if let Some(at) = status.reach.checked_at { details.push(cadrega_i18n::tf("shell.sidebar.lastChecked", &[("value", &(when(at)).to_string())])); }
    if let Some(there) = &status.version.there { details.push(cadrega_i18n::tf("shell.sidebar.versions", &[("value", &(status.version.here).to_string()), ("second", &(there).to_string())])); }
    if state == "reachable" && let Some(at) = seen { details.push(cadrega_i18n::tf("shell.sidebar.seen", &[("value", &(when(at)).to_string())])); }
    if let Some(why) = &status.reach.why && state != "reachable" { details.push(why.clone()); }
    Environment {state, seen, activity, words, details:details.join(" · ")}
}

pub fn standing(entry: &ComputerEntry) -> Standing {
    if entry.status.version.state == VersionState::Other {
        return Standing::Other(entry.status.version.older);
    }
    if matches!(entry.status.access.state, AccessState::Unconfirmed | AccessState::Removed | AccessState::Unreadable) {
        return Standing::Unconfirmed;
    }
    if crate::paired::readable(entry).is_some() {
        let shown = |c: &&Conversation| !entry.archived.contains(&c.id);
        if entry.rows.iter().filter(shown).any(|c| entry.waiting.contains(&c.id)) {
            return Standing::Waiting;
        }
        let attention: HashSet<&str> = entry.waiting.iter().map(String::as_str).collect();
        let working = entry.rows.iter().filter(shown).filter(|c| c.bot.is_none() && sidebar_status(c, &attention, &NothingHeld) == SidebarStatus::Running).count();
        return if working > 0 { Standing::Working(working) } else { Standing::Quiet };
    }
    if entry.live || entry.status.reach.state == ReachState::Connecting {
        return Standing::Connecting;
    }
    Standing::Seen(entry.seen_at)
}

impl Standing {
    /// Its words (Italian: the person reads them); `seen` says when, as seen.rs does.
    pub fn words(&self, name: &str, seen: &dyn Fn(Option<f64>) -> String) -> Option<String> {
        match self {
            Standing::Other(Some(OlderSide::Here)) => Some(cadrega_i18n::t("shell.sidebar.updateHere").into()),
            Standing::Other(Some(OlderSide::There)) => Some(cadrega_i18n::tf("shell.sidebar.updateThere", &[("name", &(name).to_string())])),
            Standing::Other(None) => Some(cadrega_i18n::t("shell.sidebar.versionLower").into()),
            Standing::Unconfirmed => Some(cadrega_i18n::t("shell.sidebar.accessLower").into()),
            Standing::Waiting => Some(cadrega_i18n::t("shell.sidebar.waitingForYou").into()),
            Standing::Working(n) => Some(cadrega_i18n::tf("shell.sidebar.working", &[("n", &(n).to_string())])),
            Standing::Quiet => None,
            Standing::Connecting => Some(cadrega_i18n::t("shell.sidebar.connectingLower").into()),
            Standing::Seen(at) => Some(seen(*at)),
        }
    }
}

/// How a paired Computer's mark is drawn: muted while its rows are live, fainter when they are
/// not, amber when it speaks another wire.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tone {
    Live,
    Away,
    Other,
}

/// The catalog limit, independent of sidebar filters, folded groups and row pagination.
fn catalog_note(entry: &ComputerEntry) -> Option<String> {
    match entry.total.saturating_sub(entry.rows.len() as u64) {
        0 => None,
        1 => Some(cadrega_i18n::tf("shell.sidebar.hiddenOne", &[("value", &(entry.name).to_string())])),
        count => Some(cadrega_i18n::tf("shell.sidebar.hiddenMany", &[("value", &(entry.name).to_string()), ("count", &(count).to_string())])),
    }
}

/// The catalog notes at the foot of a list: all its visible Computers, or only this part's.
pub fn catalog_notes<'a>(sources: &'a [Source<'_>], part: Option<usize>) -> impl Iterator<Item = (String, String)> + 'a {
    sources.iter().enumerate().filter_map(move |(index, source)| {
        let entry = source.entry.filter(|_| part.is_none_or(|on| on == index))?;
        Some((format!("catalog-note:{}", entry.pin), catalog_note(entry)?))
    })
}

/// The mark a paired Computer's rows and folders carry (computer_mark.rs draws it).
#[derive(Clone, Debug, PartialEq)]
pub struct Mark {
    /// Its kind of Mac; a laptop when none was said.
    pub kind: Machine,
    /// Its name's initial, when another paired Computer is drawn the same.
    pub initial: Option<char>,
    pub tone: Tone,
    /// «Su «<nome>» · <stato>».
    pub tip: String,
    /// Pressed while its Computer cannot be read: that Computer looked at now (the broker's `try`).
    pub press: Option<Event>,
}

/// A Computer's kind as drawn: a laptop when none was said.
pub fn kind_of(machine: Option<Machine>) -> Machine {
    machine.unwrap_or(Machine::Laptop)
}

pub fn mark(entry: &ComputerEntry, entries: &[ComputerEntry], seen: &dyn Fn(Option<f64>) -> String) -> Mark {
    let kind = kind_of(entry.machine);
    let twin = entries.iter().any(|e| e.pin != entry.pin && kind_of(e.machine) == kind);
    let tone = if entry.status.version.state == VersionState::Other {
        Tone::Other
    } else if entry.live {
        Tone::Live
    } else {
        Tone::Away
    };
    // Not reached: why, as the broker says it (packages/connect/src/reach-words.ts), before when.
    let standing = standing(entry);
    let why = matches!(standing, Standing::Seen(_)).then(|| entry.status.reach.why.clone()).flatten();
    let tip = std::iter::once(cadrega_i18n::tf("shell.sidebar.onNamed", &[("value", &(entry.name).to_string())])).chain(why).chain(standing.words(&entry.name, seen)).chain(catalog_note(entry)).collect::<Vec<_>>().join(" · ");
    let press = crate::paired::readable(entry).is_none().then(|| Event::Try(entry.pin.clone()));
    Mark { kind, initial: twin.then(|| entry.name.chars().next().map(|c| c.to_uppercase().next().unwrap_or(c))).flatten(), tone, tip, press }
}

/// The marks of the sources, by index (none for this Mac's, and none at all in «Per computer»,
/// where the group's header says which Computer).
pub fn marks(sources: &[Source], entries: &[ComputerEntry], by_computer: bool, seen: &dyn Fn(Option<f64>) -> String) -> Vec<Option<Mark>> {
    sources.iter().map(|s| s.entry.filter(|_| !by_computer).map(|e| mark(e, entries, seen))).collect()
}

/// A group of the «Per computer» view: its header, and whether its rows are listed.
#[derive(Clone, Debug, PartialEq)]
pub struct Header {
    pub activity: Option<crate::broker::protocol::Activity>,
    pub computer: Computer,
    pub name: String,
    pub kind: Machine,
    /// At the right: where it stands (none for this Mac, or a readable Computer with nothing to say).
    pub words: Option<String>,
    pub standing: Option<Standing>,
    pub detail: Option<String>,
    pub tone: Tone,
    /// Its rows may come in front (this Mac's always).
    pub readable: bool,
    /// Its rows listed: a readable Computer (this Mac always) not folded by the person.
    pub open: bool,
    /// Folded, the one line under its header: how many chats, and as of when for a Computer not read.
    pub line: Option<String>,
    /// Pressing its header: folds or opens it, or for one that cannot be read looks at it now.
    pub press: Event,
}

/// The header of a part of «Per computer»: `name` this Mac's (from its settings) or the
/// Computer's; `count`, the chats its list shows.
pub fn header(source: &Source, this_mac: &str, this_kind: Option<Machine>, view: &ComputersView, count: usize, seen: &dyn Fn(Option<f64>) -> String, when: &dyn Fn(f64) -> String) -> Header {
    let chats = if count == 0 { cadrega_i18n::t("shell.sidebar.noChats").to_string() } else { cadrega_i18n::t_plural("shell.sidebar.chats", count as i64, &[]) };
    let folded = view.is_folded(&source.computer);
    let fold = Event::Present(Present::Fold { computer: source.computer.clone(), folded: !folded });
    let Some(entry) = source.entry else {
        let archived: HashSet<_> = source.state.archived.iter().map(String::as_str).collect();
        let activity = counted_activity(source.conversations.iter().filter(|c| !archived.contains(c.id.as_str())), &source.attention);
        let detail = cadrega_i18n::tf("shell.sidebar.reachableWorkingWaiting", &[("value", &(activity.working).to_string()), ("second", &(activity.waiting).to_string())]);
        return Header { activity: Some(activity), computer: Computer::Here, name: this_mac.to_string(), kind: kind_of(this_kind), words: Some(detail.clone()), detail: Some(detail), standing: None, tone: Tone::Live, readable: true, open: !folded, line: folded.then_some(chats), press: fold };
    };
    let standing = standing(entry);
    let description = environment(entry,when);
    let words = Some(description.words);
    let detail = Some(description.details);
    let tone = mark(entry, &[], seen).tone;
    if source.open {
        return Header { activity: description.activity, computer: source.computer.clone(), name: entry.name.clone(), kind: kind_of(entry.machine), words, detail, standing: Some(standing), tone, readable: true, open: !folded, line: folded.then_some(chats), press: fold };
    }
    // Not read now: folded into one line, as of when it was seen.
    let line = match (&standing, entry.seen_at) {
        (Standing::Seen(_), Some(at)) => cadrega_i18n::tf("shell.sidebar.asOf", &[("chats", &(chats).to_string()), ("value", &(when(at)).to_string())]),
        (Standing::Seen(_), None) => chats,
        (_, Some(at)) => cadrega_i18n::tf("shell.sidebar.chatsSeen", &[("chats", &(chats).to_string()), ("value", &(when(at)).to_string())]),
        (_, None) => chats,
    };
    Header { activity: description.activity, computer: source.computer.clone(), name: entry.name.clone(), kind: kind_of(entry.machine), words, detail, standing: Some(standing), tone, readable: false, open: !folded && view.saved.contains(&entry.pin), line: Some(line), press: Event::Try(entry.pin.clone()) }
}

/// A drop of a project folder in the one list (`order`: the folders as shown, in their new
/// order; `pinned_here`: this Mac's pinned folders, which head the list whatever their place;
/// `saved`: the places kept before): this Mac's folders' order for its core, and the places of
/// the paired Computers' among them for this window (none when no paired Computer's folder is
/// shown: nothing of them to keep). Only the places shown move, each into a place one of them
/// had in the saved sequence; a place not shown (a hidden Computer's, one the filter leaves out)
/// stays where it was. Places shown for the first time follow.
pub fn dropped(order: &[Folder], pinned_here: &[String], saved: &[Slot]) -> (Option<SidebarOp>, Option<Vec<Slot>>) {
    let here: Vec<String> = order.iter().filter(|f| f.computer.is_here()).map(|f| f.cwd.clone()).collect();
    let op = (!here.is_empty()).then_some(SidebarOp::OrderProjects { order: here });
    let any_there = order.iter().any(|f| !f.computer.is_here());
    let slots = any_there.then(|| {
        let shown: Vec<Slot> = order
            .iter()
            .filter(|f| !(f.computer.is_here() && pinned_here.contains(&f.cwd)))
            .map(|f| match f.computer.pin() {
                None => Slot::Here,
                Some(pin) => Slot::There(pin.clone(), f.cwd.clone()),
            })
            .collect();
        within_saved(&shown, saved)
    });
    (op, slots)
}

/// `shown`, in its new order, put back into `saved`: each saved place that is shown takes the next
/// shown one, every other saved place stays, and those shown never saved follow. This Mac's places
/// (`Slot::Here`) are counted, one shown for one saved.
fn within_saved(shown: &[Slot], saved: &[Slot]) -> Vec<Slot> {
    let mut left: Vec<Slot> = shown.to_vec();
    let mut next = shown.iter();
    let mut out = Vec::with_capacity(saved.len() + shown.len());
    for slot in saved {
        match left.iter().position(|s| s == slot) {
            Some(at) => {
                left.remove(at);
                out.extend(next.next().cloned());
            }
            None => out.push(slot.clone()),
        }
    }
    out.extend(next.cloned());
    out
}

/// A drop of a paired Computer's folder within its own part of «Per computer» (`order`: its
/// folders as shown, in their new order): its places among the others' as they were, its own in
/// the new order, those never placed after.
pub fn dropped_within(pin: &Pin, order: &[String], positions: &[Slot]) -> Vec<Slot> {
    let mut next = order.iter();
    let mut out: Vec<Slot> = positions
        .iter()
        .filter_map(|slot| match slot {
            Slot::There(p, cwd) if p == pin && order.contains(cwd) => next.next().map(|cwd| Slot::There(pin.clone(), cwd.clone())),
            Slot::There(p, _) if p == pin => None,
            other => Some(other.clone()),
        })
        .collect();
    out.extend(next.map(|cwd| Slot::There(pin.clone(), cwd.clone())));
    out
}

/// The filter's choices, «Filtra ▸ Computer» (offered only with a pairing): every Computer, this
/// Mac by its name, each paired Computer by its.
pub fn filters(this_mac: &str, entries: &[ComputerEntry]) -> Vec<(String, Filter)> {
    let mut out = vec![(cadrega_i18n::t("shell.sidebar.allComputers").to_string(), Filter::All), (this_mac.to_string(), Filter::Here)];
    out.extend(entries.iter().map(|e| (e.name.clone(), Filter::Only(e.pin.clone()))));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The slots' placement as it was (a search and a removal per slot), to compare `place` with.
    fn place_as_before<T>(positions: &[Slot], here: Vec<T>, mut there: Vec<(Slot, T)>) -> Vec<T> {
        let mut here = here.into_iter();
        let mut placed = Vec::new();
        for slot in positions {
            match slot {
                Slot::Here => placed.extend(here.next()),
                slot => {
                    if let Some(at) = there.iter().position(|(s, _)| s == slot) {
                        placed.push(there.remove(at).1);
                    }
                }
            }
        }
        placed.extend(here);
        placed.extend(there.into_iter().map(|(_, g)| g));
        placed
    }

    #[test]
    fn ordered_projects_take_their_slots_in_the_same_order_as_before_without_the_quadratic_walk() {
        let (k, l) = (pin('K'), pin('L'));
        let there = |p: &Pin, cwd: &str| Slot::There(p.clone(), cwd.to_string());
        // Slots for folders with no group, a folder held twice, a group no slot names, and more
        // of this Mac's than its slots: each placed as before, the residue in the order it came.
        let positions = vec![there(&k, "/b"), Slot::Here, there(&l, "/a"), there(&k, "/none"), there(&k, "/b"), Slot::Here, there(&k, "/a")];
        let here = vec!["h1", "h2", "h3"];
        let remote = vec![(there(&k, "/a"), "ka"), (there(&k, "/b"), "kb1"), (there(&l, "/z"), "lz"), (there(&k, "/b"), "kb2"), (there(&l, "/a"), "la"), (there(&k, "/b"), "kb3")];
        let placed = place(&positions, here.clone(), remote.clone());
        assert_eq!(placed, ["kb1", "h1", "la", "kb2", "h2", "ka", "h3", "lz", "kb3"]);
        assert_eq!(placed, place_as_before(&positions, here, remote));
        // P = 500 ordered projects on two Computers and this Mac, a third without a group.
        let (mut positions, mut here, mut remote) = (Vec::new(), Vec::new(), Vec::new());
        for i in 0..500usize {
            let p = if i % 2 == 0 { &k } else { &l };
            match i % 5 {
                0 => { positions.push(Slot::Here); here.push(format!("here {i}")); }
                1 => positions.push(there(p, &format!("/gone/{i}"))),
                _ => { positions.push(there(p, &format!("/p/{i}"))); remote.push((there(p, &format!("/p/{i}")), format!("{i}"))); }
            }
            if i % 7 == 0 { remote.push((there(&l, &format!("/unordered/{i}")), format!("rest {i}"))); }
        }
        // Remote groups do not come in the order's order.
        remote.reverse();
        let placed = place(&positions, here.clone(), remote.clone());
        assert_eq!(placed.len(), here.len() + remote.len());
        assert_eq!(placed, place_as_before(&positions, here, remote));
    }

    use crate::broker::Computers;
    use crate::broker::protocol::FromBroker;
    use serde_json::{Value, json};

    fn pin(c: char) -> Pin {
        Pin::new(&c.to_string().repeat(43)).unwrap()
    }

    fn chat(id: &str, cwd: &str, updated: f64, patch: Value) -> Value {
        let mut row = json!({ "id": id, "title": id, "cwd": cwd, "provider": "codex", "state": "idle", "updatedAt": updated, "waiting": false });
        row.as_object_mut().unwrap().extend(patch.as_object().cloned().unwrap_or_default());
        row
    }

    /// A paired Computer as the broker says it, from its lines: its name, its version's state, its
    /// rows live or saved, its kind of Mac.
    struct Paired {
        c: char,
        name: &'static str,
        version: &'static str,
        older: Option<&'static str>,
        total: Option<u64>,
        live: bool,
        machine: Option<&'static str>,
        seen: Option<f64>,
        rows: Vec<Value>,
    }

    fn paired(c: char, name: &'static str, rows: Vec<Value>) -> Paired {
        Paired { c, name, version: "same", older: None, total: None, live: true, machine: None, seen: Some(1_795_078_000_000.), rows }
    }

    #[test]
    fn the_section_uses_the_owners_order_even_when_the_mixed_view_only_shows_studio() {
        let mut k = computers(&[paired('A',"Studio",vec![chat("one","/a",2.,json!({})),chat("two","/b",1.,json!({}))])]);
        let item = |cwd: &str,pinned:bool| json!({"cwd":cwd,"pinned":pinned,"hidden":false,"chats":1,"origin":null,"upstream":null,"branch":null});
        let delta = json!({"type":"rows","computer":pin('A').as_str(),"incarnation":"1:2:3","generation":{"start":"00112233aabbccdd","n":1},
            "upsert":[],"total":2,"projects":{"total":3,"defaultCwd":null,"items":[item("/p",true),item("/b",false),item("/a",false)]}});
        k.apply(1,FromBroker::parse(&delta.to_string()).unwrap());
        let view = ComputersView::default();
        let projects = |apart| {
            let mut local = SidebarState::default();
            local.view.group_by=SidebarGroupBy::Project;
            local.view.by_computer=apart;
            let sources=there(k.entries(),&local,&view,&HashMap::new(),None,&NONE_HELD_THERE);
            list(&sources,&[0],0.,&[]).groups.into_iter().filter_map(|g|g.cwd).collect::<Vec<_>>()
        };
        assert_eq!(projects(true),["/p","/b","/a"]);
        assert_eq!(projects(false),["/a","/b"]);
    }

    fn computers(all: &[Paired]) -> Computers {
        let mut computers = Computers::default();
        let list: Vec<Value> = all
            .iter()
            .map(|p| {
                let mut item = json!({ "computer": pin(p.c).as_str(), "name": p.name, "incarnation": "1:2:3", "status": { "reach": { "state": if p.live { "reachable" } else { "unreachable" } }, "access": { "state": "ok" }, "version": { "state": p.version, "here": "1" } } });
                if let Some(older) = p.older {
                    item["status"]["version"]["older"] = json!(older);
                }
                if let Some(machine) = p.machine {
                    item["machine"] = json!(machine);
                }
                if let Some(seen) = p.seen {
                    item["seenAt"] = json!(seen);
                }
                item
            })
            .collect();
        let mut lines = vec![json!({ "type": "computers", "list": list })];
        for p in all {
            lines.push(json!({ "type": "catalog", "computer": pin(p.c).as_str(), "incarnation": "1:2:3", "generation": { "start": "00112233aabbccdd", "n": 1 }, "live": p.live, "total": p.total.unwrap_or(p.rows.len() as u64), "rows": p.rows }));
        }
        for line in lines {
            let frame = FromBroker::parse(&line.to_string()).unwrap_or_else(|| panic!("{line}"));
            computers.apply(1, frame);
        }
        computers
    }

    fn conversations(rows: &[Value]) -> Vec<Conversation> {
        rows.iter().map(|r| serde_json::from_value(r.clone()).unwrap()).collect()
    }

    fn texts(list: &List, sources: &[Source]) -> Vec<(String, Vec<String>)> {
        list.groups.iter().map(|g| (g.key.clone(), g.chats.iter().map(|i| sources[i.on].key(i.chat).unwrap().text()).collect())).collect()
    }

    fn all(sources: &[Source]) -> Vec<usize> {
        (0..sources.len()).collect()
    }

    #[test]
    fn a_paired_chat_keeps_its_place_in_the_merged_list_when_it_goes_silent_and_wakes() {
        let running = |id: &str, updated| chat(id, "/w", updated, json!({ "state": "running", "runId": format!("run-{id}") }));
        let here = conversations(&[running("b", 20.)]);
        let mut studio = computers(&[paired('A', "Studio", vec![running("c", 20.), running("a", 20.)])]);
        let state: SidebarState = serde_json::from_value(json!({ "view": { "groupBy": "status", "sortBy": "updated" } })).unwrap();
        let order = |studio: &Computers| {
            let mut sources = vec![Source::here(&here, &state, HashSet::new(), HashMap::new(), &NothingHeld, "", &NO_PULL_REQUESTS, "")];
            sources.extend(there(studio.entries(), &state, &ComputersView::default(), &HashMap::new(), None, &NONE_HELD_THERE));
            list(&sources, &all(&sources), 0., &[]).groups.into_iter()
                .flat_map(|g| g.chats).map(|i| i.chat.id.clone()).collect::<Vec<_>>()
        };
        assert_eq!(order(&studio), ["a", "b", "c"]);
        for (silent, updated, expected) in [
            (true, 20., ["a", "b", "c"]),
            (false, 20., ["a", "b", "c"]),
            (false, 30., ["c", "a", "b"]),
        ] {
            let mut run = running("c", updated);
            if silent { run["silent"] = json!(true); }
            let delta = json!({ "type": "rows", "computer": pin('A').as_str(), "incarnation": "1:2:3",
                "generation": { "start": "00112233aabbccdd", "n": 1 }, "total": 2, "upsert": [run] });
            studio.apply(1, FromBroker::parse(&delta.to_string()).unwrap());
            let entry = studio.get(&pin('A')).unwrap();
            assert_eq!(entry.rows.iter().find(|c| c.id == "c").unwrap().silent, silent);
            let paired_ids: Vec<_> = entry.rows.iter().map(|c| c.id.as_str()).collect();
            assert_eq!(paired_ids, expected.into_iter().filter(|id| *id != "b").collect::<Vec<_>>());
            assert_eq!(order(&studio), expected);
        }
    }

    #[test]
    fn a_running_delta_among_forty_two_chats_appears_in_activity_and_in_the_space_strip() {
        let id = "giro";
        let mut rows: Vec<_> = (0..41).map(|n| {
            let history = if n < 13 { json!({"turnEndedAt":20,"outcome":1,"seen":0}) } else { json!({}) };
            chat(&format!("old-{n}"), "/studio", 20., history)
        }).collect();
        rows.push(chat(id, "/studio", 21., json!({})));
        let mut studio = computers(&[paired('A', "Studio", rows)]);
        let mut state = SidebarState::default();
        state.view.group_by = SidebarGroupBy::Status;
        let view = ComputersView::default();
        let check = |studio: &Computers, running| {
            let sources = there(studio.entries(), &state, &view, &HashMap::new(), None, &NONE_HELD_THERE);
            assert_eq!(sources[0].conversations.len(), 42);
            let key = Front::Chat(ChatKey::new(Computer::Paired(pin('A')), id).unwrap());
            let bar = list(&sources, &[0], 10_000., &[]);
            let in_corso = bar.groups.iter().find(|g| g.id == "status:running")
                .is_some_and(|group| group.members().any(|row| row.chat.id == id));
            let chips = spaces(&active_keys(&sources, &state.view), None, std::iter::empty());
            assert_eq!(in_corso, running);
            assert_eq!(chips.contains(&key), in_corso);
            assert_eq!(chips.len(), 13 + usize::from(running));
        };
        check(&studio, false);
        let delta = json!({"type":"rows","computer":pin('A').as_str(),"incarnation":"1:2:3",
            "generation":{"start":"00112233aabbccdd","n":1},"total":42,
            "upsert":[chat(id,"/studio",22.,json!({"state":"running","runId":"diagnostic"}))]});
        let change = studio.apply(1, FromBroker::parse(&delta.to_string()).unwrap());
        assert!(change.affects_order());
        check(&studio, true);
    }

    /// The list of this Mac alone, and each group's shape, are `cadrega_sidebar`'s (checked against
    /// the web build): on its fixtures' 110 arrangements.
    #[test]
    fn this_macs_list_alone_is_the_builders() {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Case {
            state: SidebarState,
            directory: String,
            held: Vec<String>,
            now: f64,
        }
        let f: Value = serde_json::from_str(include_str!("../../../../crates/sidebar/fixtures/sidebar.json")).unwrap();
        let chats: Vec<Conversation> = serde_json::from_value(f["conversations"].clone()).unwrap();
        let attention: HashSet<&str> = f["attention"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
        let prs = cadrega_sidebar::read_pull_requests(&serde_json::from_value(f["pullRequests"].clone()).unwrap());
        let cases: Vec<Case> = serde_json::from_value(f["views"].clone()).unwrap();
        assert!(cases.len() >= 100);
        for (n, case) in cases.iter().enumerate() {
            let selected = ["c11", "f05", ""][n % 3];
            let none = HashMap::new();
            // The fixtures name the chats held as a set.
            let held = &case.held;
            let crate_list = build(&Inputs { conversations: &chats, state: &case.state, directory: &case.directory, attention: &attention, pull_requests: &prs, now: case.now, held: held as &dyn Holds, asked: &none });
            let sources = vec![Source::here(&chats, &case.state, attention.clone(), HashMap::new(), held, &case.directory, &prs, selected)];
            let list = list(&sources, &[0], case.now, &[]);
            let ids = |items: &[Item]| items.iter().map(|i| i.chat.id.clone()).collect::<Vec<_>>();
            assert_eq!(ids(&list.pinned), crate_list.pinned.iter().map(|c| c.id.clone()).collect::<Vec<_>>(), "case {n}");
            assert_eq!(list.has_active, crate_list.has_active, "case {n}");
            assert_eq!(list.groups.len(), crate_list.groups.len(), "case {n}");
            let front = ChatKey::here(selected);
            for (g, c) in list.groups.iter().zip(&crate_list.groups) {
                assert_eq!((&g.key, &g.id, &g.label, &g.cwd), (&c.id, &c.id, &c.label, &c.cwd), "case {n}");
                assert_eq!(ids(&g.chats), c.chats.iter().map(|c| c.id.clone()).collect::<Vec<_>>(), "case {n} {}", c.id);
                assert_eq!(g.members().count(), c.members().count(), "case {n} {}", c.id);
                for page in [0, 1] {
                    let mine = shape(g, &sources, &case.state, front.as_ref(), page, n % 7 == 0, list.has_active);
                    let theirs = cadrega_sidebar::group_shape(c, &case.state, selected, page, n % 7 == 0, crate_list.has_active);
                    assert_eq!(ids(&mine.shown), theirs.shown.iter().map(|c| c.id.clone()).collect::<Vec<_>>(), "case {n} {}", c.id);
                    assert_eq!(
                        (mine.expanded, mine.show_more, mine.show_less, mine.running, mine.docked, mine.variant),
                        (theirs.expanded, theirs.show_more, theirs.show_less, theirs.running, theirs.docked, theirs.variant),
                        "case {n} {}",
                        c.id
                    );
                }
            }
        }
    }

    /// A chat of this Mac and a paired Computer's chat with the same raw id, in folders with the
    /// same path: two rows, two folders; in Activity both in one state's group, each its own key.
    #[test]
    fn a_paired_chat_with_a_local_chats_id_is_its_own_row_and_its_folder_its_own_group() {
        let here = conversations(&[chat("x", "/w/app", 5., json!({}))]);
        let k = computers(&[paired('A', "Studio", vec![chat("x", "/w/app", 9., json!({}))])]);
        let local = SidebarState::default();
        let view = ComputersView::default();
        let nobody = HashSet::new();
        let mut sources = vec![Source::here(&here, &local, nobody.clone(), HashMap::new(), &NothingHeld, "", &NO_PULL_REQUESTS, "")];
        sources.extend(there(k.entries(), &local, &view, &HashMap::new(), None, &NONE_HELD_THERE));
        let projects = list(&sources, &all(&sources), 0., &[]);
        let there_x = format!("{}/chat/x", pin('A'));
        let there_app = format!("{}/project//w/app", pin('A'));
        // By recency: the paired Computer's folder, its chat newer, first.
        assert_eq!(texts(&projects, &sources), vec![(there_app.clone(), vec![there_x.clone()]), ("/w/app".to_string(), vec!["x".to_string()])]);
        let mut status = local.clone();
        status.view.group_by = SidebarGroupBy::Status;
        let mut sources = vec![Source::here(&here, &status, nobody, HashMap::new(), &NothingHeld, "", &NO_PULL_REQUESTS, "")];
        sources.extend(there(k.entries(), &status, &view, &HashMap::new(), None, &NONE_HELD_THERE));
        let activity = list(&sources, &all(&sources), 0., &[]);
        assert_eq!(texts(&activity, &sources), vec![("status:inactive".to_string(), vec![there_x, "x".to_string()])]);
    }

    /// Nothing of a paired Computer's row or folder reaches this Mac's core: every operation on this
    /// Mac's arrangement the list offers names a local id or folder only.
    #[test]
    fn a_paired_computers_rows_and_folders_offer_nothing_of_this_macs_arrangement() {
        let here = conversations(&[chat("x", "/w/app", 5., json!({})), chat("f", "/w/app", 4., json!({ "forkRoot": "x" }))]);
        let k = computers(&[paired('A', "Studio", vec![chat("x", "/w/app", 9., json!({ "pinned": true })), chat("f", "/w/app", 8., json!({ "forkRoot": "x" })), chat("r", "/w/r", 7., json!({ "projectless": true }))])]);
        let local = SidebarState::default();
        let nobody = HashSet::new();
        let mut sources = vec![Source::here(&here, &local, nobody, HashMap::new(), &NothingHeld, "", &NO_PULL_REQUESTS, "")];
        sources.extend(there(k.entries(), &local, &ComputersView::default(), &HashMap::new(), None, &NONE_HELD_THERE));
        let list = list(&sources, &all(&sources), 0., &[]);
        let mut ops: Vec<(bool, SidebarOp)> = Vec::new();
        let mut events: Vec<(bool, Event)> = Vec::new();
        for item in list.pinned.iter().chain(list.groups.iter().flat_map(|g| g.chats.iter())) {
            let key = sources[item.on].key(item.chat).unwrap();
            let here = key.computer().is_here();
            let offers = row_offers(&key, sources[item.on].open, false, &[item.chat], Some((&item.chat.id, false)));
            assert_eq!(offers.local.is_some(), here);
            ops.extend(offers.pin.into_iter().chain(offers.archive).map(|op| (here, op)));
            events.extend(offers.select.into_iter().chain(offers.family).map(|e| (here, e)));
        }
        for g in &list.groups {
            let offers = group_offers(g, &sources, true);
            let here = g.on.is_none_or(|on| sources[on].computer.is_here());
            assert!(here || (offers.local.is_none() && offers.new_chat.is_none()), "{}", g.key);
            events.push((here, offers.fold));
        }
        // What the paired Computer's rows and folders say: never an arrangement's operation, never
        // this Mac's selection; a chat of it to the front by its key, its folds and families here.
        let there_says: Vec<&Event> = events.iter().filter(|(here, _)| !here).map(|(_, e)| e).collect();
        assert!(!there_says.is_empty());
        for event in &there_says {
            assert!(matches!(event, Event::SelectPaired(_) | Event::Present(Present::Folder { .. }) | Event::OpenThere { .. }), "{event:?}");
        }
        // A Computer that cannot be read now: its row's press looks at it now, and brings nothing.
        let saved = computers(&[Paired { live: false, ..paired('B', "Casa", vec![chat("x", "/w/app", 9., json!({}))]) }]);
        let away = there(saved.entries(), &local, &ComputersView::default(), &HashMap::new(), None, &NONE_HELD_THERE);
        let key = away[0].key(&away[0].conversations[0]).unwrap();
        let offers = row_offers(&key, away[0].open, false, &[], None);
        assert_eq!((offers.select, offers.pin, offers.archive, offers.local), (Some(Event::Try(pin('B'))), None, vec![], None));
        assert_eq!(mark(&saved.entries()[0], saved.entries(), &|_| String::new()).press, Some(Event::Try(pin('B'))));
        assert_eq!(mark(&k.entries()[0], k.entries(), &|_| String::new()).press, None);
        assert!(there_says.iter().any(|e| matches!(e, Event::SelectPaired(key) if key.id() == "x" && !key.computer().is_here())));
        assert!(ops.iter().all(|(here, _)| *here), "{ops:?}");
        // This Mac's own row keeps all it had: by its local id.
        assert!(ops.contains(&(true, SidebarOp::PinChat { id: "x".into(), pinned: true })));
        assert!(events.contains(&(true, Event::Select("x".into()))));
        // The merged Recents is this Mac's group: its «Nuova chat» makes a chat here.
        let recents = list.groups.iter().find(|g| g.id == "recent").unwrap();
        assert_eq!(group_offers(recents, &sources, true).new_chat, Some(Event::NewRecent));
    }

    /// The TS builder's rows (packages/contracts/src/fixtures/catalog-rows.json), a paired
    /// Computer's catalog: listed as its own facts say, saved or live alike; only live rows open.
    #[test]
    fn the_catalogs_rows_list_the_same_saved_or_live() {
        let fixture: Value = serde_json::from_str(include_str!("../../../../packages/contracts/src/fixtures/catalog-rows.json")).unwrap();
        let rows: Vec<Value> = fixture["cases"].as_array().unwrap().iter().map(|c| c["row"].clone()).filter(|r| !r.is_null()).collect();
        assert!(rows.len() >= 15);
        let local = SidebarState::default();
        let mut lists = Vec::new();
        for live in [true, false] {
            let k = computers(&[Paired { live, ..paired('A', "Studio", rows.clone()) }]);
            let sources = there(k.entries(), &local, &ComputersView::default(), &HashMap::new(), None, &NONE_HELD_THERE);
            assert_eq!(sources[0].open, live);
            let list = list(&sources, &[0], 1_795_078_800_000., &[]);
            let pinned: Vec<&str> = list.pinned.iter().map(|i| i.chat.id.as_str()).collect();
            let groups: Vec<(String, Vec<String>, Vec<String>)> = list
                .groups
                .iter()
                .map(|g| (g.label.clone(), g.chats.iter().map(|i| i.chat.id.clone()).collect(), g.members().map(|i| i.chat.id.clone()).collect()))
                .collect();
            let walked = walk(&list, &sources, false, None, &|_| 0.);
            lists.push((pinned.join(","), groups, walked.len()));
        }
        let (live, saved) = (&lists[0], &lists[1]);
        assert_eq!((&live.0, &live.1), (&saved.0, &saved.1), "saved rows list as live ones");
        assert_eq!(live.0, "c-pinned");
        let listed: Vec<&String> = live.1.iter().flat_map(|(_, _, members)| members).collect();
        for gone in ["c-archived", "c-hidden", "b-ada", "g-team", "c-child"] {
            assert!(!listed.iter().any(|id| *id == gone), "{gone} is no row: {listed:?}");
        }
        for shown in ["c-running", "c-fork", "c-recent", "c-approval", "c-unread", "c-root", "c-queued", "c-long"] {
            assert!(listed.iter().any(|id| *id == shown), "{shown}: {listed:?}");
        }
        // The fork is under its family's first chat.
        assert!(live.1.iter().any(|(label, chats, members)| label == "backend" && !chats.contains(&"c-fork".to_string()) && members.contains(&"c-fork".to_string())));
        // Only the live ones are walked.
        assert!(live.2 > 0 && saved.2 == 0);
    }

    /// Folders not placed by hand come by their newest chat, every Computer's; those placed come
    /// where the person dropped them among this Mac's, which keep their core's order.
    #[test]
    fn folders_interleave_by_use_and_by_hand() {
        let here = conversations(&[chat("h1", "/h/one", 10., json!({})), chat("h2", "/h/two", 6., json!({})), chat("h3", "/h/three", 2., json!({}))]);
        let k = computers(&[paired('A', "Studio", vec![chat("a1", "/a/one", 8., json!({})), chat("a2", "/a/two", 4., json!({}))])]);
        let mut local = SidebarState::default();
        let nobody = HashSet::new();
        let labels = |local: &SidebarState, positions: &[Slot]| {
            let view = ComputersView { positions: positions.to_vec(), ..Default::default() };
            let mut sources = vec![Source::here(&here, local, nobody.clone(), HashMap::new(), &NothingHeld, "", &NO_PULL_REQUESTS, "")];
            sources.extend(there(k.entries(), local, &view, &HashMap::new(), None, &NONE_HELD_THERE));
            let list = list(&sources, &all(&sources), 0., positions);
            (list.groups.iter().map(|g| format!("{}{}", if g.on == Some(0) { "" } else { "A:" }, g.label)).collect::<Vec<_>>(), list.folders(&sources))
        };
        assert_eq!(labels(&local, &[]).0, ["one", "A:one", "two", "A:two", "three"]);
        // Placed by the core here (two before one), and the paired one's «two» dropped between them.
        local.project_order = vec!["/h/two".into(), "/h/one".into()];
        let slots = [Slot::Here, Slot::There(pin('A'), "/a/two".into()), Slot::Here];
        assert_eq!(labels(&local, &slots).0, ["A:one", "three", "two", "A:two", "one"]);
        // A pinned folder of this Mac heads the list whatever its place.
        local.pinned_projects = vec!["/h/three".into()];
        local.project_order.push("/h/three".into());
        let (shown, folders) = labels(&local, &slots);
        assert_eq!(shown, ["three", "A:one", "two", "A:two", "one"]);
        // Dropped: this Mac's order for its core, the places of the paired one's for this window.
        let mut order = folders.clone();
        let moved = order.remove(1);
        order.insert(4, moved);
        let (op, positions) = dropped(&order, &local.pinned_projects, &slots);
        assert_eq!(op, Some(SidebarOp::OrderProjects { order: vec!["/h/three".into(), "/h/two".into(), "/h/one".into()] }));
        let positions = positions.unwrap();
        assert_eq!(positions, vec![Slot::Here, Slot::There(pin('A'), "/a/two".into()), Slot::Here, Slot::There(pin('A'), "/a/one".into())]);
        local.project_order = vec!["/h/three".into(), "/h/two".into(), "/h/one".into()];
        assert_eq!(labels(&local, &positions).0, ["three", "two", "A:two", "one", "A:one"]);
        // A drop among this Mac's folders alone keeps nothing for the window.
        let mine: Vec<Folder> = folders.iter().filter(|f| f.computer.is_here()).cloned().collect();
        assert_eq!(dropped(&mine, &[], &positions).1, None);
        // Within the paired one's own part: its places among the others' kept, its order new.
        let within = dropped_within(&pin('A'), &["/a/one".into(), "/a/two".into()], &positions);
        assert_eq!(within, vec![Slot::Here, Slot::There(pin('A'), "/a/one".into()), Slot::Here, Slot::There(pin('A'), "/a/two".into())]);
    }

    /// The walk follows the list as shown: the one list by default, a part per Computer with the
    /// view on; a Computer not readable is not walked. A chat of this Mac and one of the paired
    /// Computer with the same raw id are two steps.
    #[test]
    fn the_walk_is_the_list_as_shown_merged_or_by_computer() {
        let here = conversations(&[chat("x", "/w/app", 5., json!({})), chat("y", "/w/app", 3., json!({}))]);
        let k = computers(&[paired('A', "Studio", vec![chat("x", "/w/app", 9., json!({})), chat("z", "/w/zed", 1., json!({}))]), Paired { live: false, ..paired('B', "Casa", vec![chat("q", "/w/q", 20., json!({}))]) }]);
        let mut local = SidebarState::default();
        local.view.group_by = SidebarGroupBy::Status;
        let nobody = HashSet::new();
        let key = |c: Option<char>, id: &str| ChatKey::new(c.map_or(Computer::Here, |c| Computer::Paired(pin(c))), id).unwrap();
        let mut sources = vec![Source::here(&here, &local, nobody.clone(), HashMap::new(), &NothingHeld, "", &NO_PULL_REQUESTS, "")];
        sources.extend(there(k.entries(), &local, &ComputersView::default(), &HashMap::new(), None, &NONE_HELD_THERE));
        let merged = list(&sources, &all(&sources), 0., &[]);
        // Chat by chat in the view's order, the not-live Computer's left out.
        assert_eq!(walk(&merged, &sources, false, None, &|_| 0.), vec![key(Some('A'), "x"), key(None, "x"), key(None, "y"), key(Some('A'), "z")]);
        // «Per computer»: this Mac's part, then each Computer's.
        let parts: Vec<ChatKey> = (0..sources.len()).flat_map(|i| walk(&list(&sources, &[i], 0., &[]), &sources, false, None, &|_| 0.)).collect();
        assert_eq!(parts, vec![key(None, "x"), key(None, "y"), key(Some('A'), "x"), key(Some('A'), "z")]);
        // By project: one step per folder, the chat in front for its own; the local x in front is
        // not the paired x.
        local.view.group_by = SidebarGroupBy::Project;
        let front = key(None, "y");
        let mut sources = vec![Source::here(&here, &local, nobody, HashMap::new(), &NothingHeld, "", &NO_PULL_REQUESTS, "y")];
        sources.extend(there(k.entries(), &local, &ComputersView::default(), &HashMap::new(), Some(&front), &NONE_HELD_THERE));
        let merged = list(&sources, &all(&sources), 0., &[]);
        let seen = |i: Item| if i.chat.id == "x" && i.on == 0 { 7. } else { 0. };
        assert_eq!(walk(&merged, &sources, true, Some(&front), &seen), vec![key(Some('A'), "x"), key(None, "y"), key(Some('A'), "z")]);
        assert_eq!(walk(&merged, &sources, true, None, &seen), vec![key(Some('A'), "x"), key(None, "x"), key(Some('A'), "z")]);
    }

    #[test]
    fn a_hidden_computer_and_one_the_filter_leaves_out_are_no_source() {
        let k = computers(&[paired('A', "Studio", vec![chat("a", "/a", 1., json!({}))]), paired('B', "Casa", vec![chat("b", "/b", 1., json!({}))])]);
        let local = SidebarState::default();
        let pins = |view: &ComputersView| there(k.entries(), &local, view, &HashMap::new(), None, &NONE_HELD_THERE).iter().map(|s| s.pin().unwrap().clone()).collect::<Vec<_>>();
        assert_eq!(pins(&ComputersView::default()), vec![pin('A'), pin('B')]);
        assert_eq!(pins(&ComputersView { order: vec![pin('B')], ..Default::default() }), vec![pin('B'), pin('A')], "as dragged, then in pairing order");
        assert_eq!(pins(&ComputersView { hidden: vec![pin('A')], ..Default::default() }), vec![pin('B')]);
        let only = ComputersView { filter: Filter::Only(pin('B')), ..Default::default() };
        assert_eq!(pins(&only), vec![pin('B')]);
        assert!(!here_shown(k.entries(), &only));
        let here = ComputersView { filter: Filter::Here, ..Default::default() };
        assert!(pins(&here).is_empty() && here_shown(k.entries(), &here));
        // A filter on a Computer no longer paired lists every Computer.
        let gone = ComputersView { filter: Filter::Only(pin('C')), ..Default::default() };
        assert_eq!(pins(&gone).len(), 2);
        assert!(here_shown(k.entries(), &gone));
    }

    /// The state words, the mark's tone and drawing, its tooltip.
    #[test]
    fn a_computer_says_where_it_stands() {
        let seen = |at: Option<f64>| crate::seen::words(at, 1_795_078_800_000., 60, 60);
        let waiting = chat("w", "/w", 1., json!({ "waiting": true, "state": "approval" }));
        let running = chat("r", "/w", 1., json!({ "state": "running", "runId": "run-1" }));
        let k = computers(&[
            Paired { machine: Some("desktop"), ..paired('A', "Studio", vec![waiting.clone()]) },
            paired('B', "Portatile", vec![running.clone(), chat("r2", "/w", 1., json!({ "state": "running", "runId": "run-2" }))]),
            Paired { live: false, seen: Some(1_795_023_600_000.), ..paired('C', "Casa", vec![]) },
            Paired { version: "other", older: Some("here"), ..paired('D', "Soffitta", vec![]) },
            Paired { machine: Some("desktop"), ..paired('E', "Officina", vec![]) },
        ]);
        let entries = k.entries();
        let words: Vec<Option<String>> = entries.iter().map(|e| standing(e).words(&e.name, &seen)).collect();
        assert_eq!(words, [Some("ti aspetta".into()), Some("2 al lavoro".into()), Some("visto ieri alle 18:40".into()), Some("versione diversa: aggiorna questo Mac".into()), None]);
        let marks: Vec<Mark> = entries.iter().map(|e| mark(e, entries, &seen)).collect();
        assert_eq!(marks[2].tip, "Su «Casa» · visto ieri alle 18:40");
        // Why it was not reached, when the broker says it.
        let mut away = entries[2].clone();
        away.status.reach.why = Some("non risponde".into());
        assert_eq!(mark(&away, entries, &seen).tip, "Su «Casa» · non risponde · visto ieri alle 18:40");
        assert_eq!(marks[3].tip, "Su «Soffitta» · versione diversa: aggiorna questo Mac");
        assert_eq!(marks[4].tip, "Su «Officina»");
        assert_eq!(marks.iter().map(|m| m.tone).collect::<Vec<_>>(), [Tone::Live, Tone::Live, Tone::Away, Tone::Other, Tone::Live]);
        // Two desktops: each says its initial; the laptops (one said, none said) too; a kind alone none.
        assert_eq!(marks.iter().map(|m| (m.kind, m.initial)).collect::<Vec<_>>(), [
            (Machine::Desktop, Some('S')),
            (Machine::Laptop, Some('P')),
            (Machine::Laptop, Some('C')),
            (Machine::Laptop, Some('S')),
            (Machine::Desktop, Some('O')),
        ]);
        let alone = computers(&[Paired { machine: Some("server"), ..paired('A', "Nuvola", vec![]) }, paired('B', "Portatile", vec![])]);
        assert!(alone.entries().iter().all(|e| mark(e, alone.entries(), &seen).initial.is_none()));
        // In «Per computer» no row carries a mark; this Mac's never does.
        let local = SidebarState::default();
        let sources = there(entries, &local, &ComputersView::default(), &HashMap::new(), None, &NONE_HELD_THERE);
        assert!(marks_of(&sources, entries, true, &seen).iter().all(Option::is_none));
        assert!(marks_of(&sources, entries, false, &seen).iter().all(Option::is_some));
    }

    fn marks_of(sources: &[Source], entries: &[ComputerEntry], by_computer: bool, seen: &dyn Fn(Option<f64>) -> String) -> Vec<Option<Mark>> {
        marks(sources, entries, by_computer, seen)
    }

    #[test]
    fn each_visible_catalog_counts_only_chats_omitted_by_the_broker() {
        let row = || vec![chat("a", "/a", 1., json!({}))];
        let k = computers(&[
            Paired { total: Some(341), ..paired('A', "Studio", row()) },
            paired('B', "Casa", row()),
            Paired { total: Some(2), ..paired('C', "Soffitta", row()) },
        ]);
        let local = SidebarState::default();
        let view = ComputersView::default();
        let sources = there(k.entries(), &local, &view, &HashMap::new(), None, &NONE_HELD_THERE);
        let studio = "Su «Studio» altre 340 chat, più vecchie, non sono in elenco: tornano quando cambiano.";
        let attic = "Su «Soffitta» una chat più vecchia non è in elenco: torna appena cambia.";
        let notes = |part| catalog_notes(&sources, part).map(|(_, line)| line).collect::<Vec<_>>();
        assert_eq!(notes(None), [studio, attic]);
        assert_eq!(notes(Some(0)), [studio]);
        assert!(notes(Some(1)).is_empty());
        assert_eq!(notes(Some(2)), [attic]);
        let seen = |_| String::new();
        assert_eq!(mark(&k.entries()[0], k.entries(), &seen).tip, format!("Su «Studio» · {studio}"));
        assert_eq!(mark(&k.entries()[1], k.entries(), &seen).tip, "Su «Casa»");
        let hidden = ComputersView { hidden: vec![pin('A')], ..Default::default() };
        let visible = there(k.entries(), &local, &hidden, &HashMap::new(), None, &NONE_HELD_THERE);
        assert_eq!(catalog_notes(&visible, None).map(|(_, line)| line).collect::<Vec<_>>(), [attic]);
    }

    /// «Per computer»'s headers: this Mac by its name, a readable Computer with its state, one that
    /// cannot be read folded into one line as of when it was seen, its header looking at it now.
    #[test]
    fn a_part_of_per_computer_has_its_header_and_one_line_when_it_cannot_be_read() {
        let seen = |at: Option<f64>| crate::seen::words(at, 1_795_078_800_000., 60, 60);
        let when = |at: f64| crate::seen::when(at, 1_795_078_800_000., 60, 60);
        let k = computers(&[
            paired('A', "Studio", vec![chat("a", "/a", 1., json!({}))]),
            Paired { live: false, seen: Some(1_795_023_600_000.), ..paired('B', "Casa", vec![chat("b", "/b", 1., json!({})), chat("c", "/b", 1., json!({}))]) },
            Paired { version: "other", older: Some("there"), ..paired('C', "Soffitta", vec![chat("d", "/d", 1., json!({}))]) },
        ]);
        let local = SidebarState::default();
        let mut view = ComputersView::default();
        let here: Vec<Conversation> = Vec::new();
        let mut sources = vec![Source::here(&here, &local, HashSet::new(), HashMap::new(), &NothingHeld, "", &NO_PULL_REQUESTS, "")];
        sources.extend(there(k.entries(), &local, &view, &HashMap::new(), None, &NONE_HELD_THERE));
        let headers = |view: &ComputersView| sources.iter().map(|s| header(s, "Portatile", Some(Machine::Laptop), view, s.conversations.len(), &seen, &when)).collect::<Vec<_>>();
        let h = headers(&view);
        assert_eq!((h[0].name.as_str(), h[0].open, h[0].line.as_deref()), ("Portatile", true, None));
        assert!(h[0].words.as_deref().unwrap().contains("al lavoro"));
        assert!(h[1].words.as_deref().unwrap().contains("Raggiungibile"));
        assert_eq!((h[1].open,h[1].line.as_deref()),(true,None));
        assert!(h[2].words.as_deref().unwrap().contains("visto ieri alle 18:40"));
        assert_eq!((h[2].open,h[2].line.as_deref()),(false,Some("2 chat, com'erano ieri alle 18:40")));
        assert_eq!(h[2].press, Event::Try(pin('B')));
        // Another wire: which Mac to update, in its words and its card, both versions in the card.
        assert!(h[3].words.as_deref().unwrap().starts_with("Versione diversa: aggiorna «Soffitta» · "));
        assert!(h[3].detail.as_deref().unwrap().contains("Versione diversa: aggiorna «Soffitta»"));
        assert_eq!((h[3].tone,h[3].line.as_deref()),(Tone::Other,Some("1 chat · visto oggi alle 9:46")));
        view.apply(&Present::Saved(pin('B'),true));
        assert!(headers(&view)[2].open);
        // Folded by the person: one line too, and its header opens it again.
        view.apply(&Present::Fold { computer: Computer::Paired(pin('A')), folded: true });
        let h = headers(&view);
        assert_eq!((h[1].open, h[1].line.as_deref()), (false, Some("1 chat")));
        assert_eq!(h[1].press, Event::Present(Present::Fold { computer: Computer::Paired(pin('A')), folded: false }));
    }
}

#[cfg(test)]
mod window_walk_tests {
    //! The window's walk (sidebar/mod.rs `walk_of`, what `Shell::refresh_order` walks) is made
    //! from the list the sidebar draws: without a pairing it is this Mac's walk as model.rs has it
    //! (its tests); with one, the one list or the parts of «Per computer».
    use super::super::{Frame, walk_of};
    use super::*;
    use crate::broker::Computers;
    use crate::broker::protocol::FromBroker;
    use crate::model::{Model, Walk};
    use serde_json::{Value, json};

    fn pin(c: char) -> Pin {
        Pin::new(&c.to_string().repeat(43)).unwrap()
    }

    fn model() -> Model {
        let mut model = Model::new("http://127.0.0.1:1", "t").unwrap();
        let chat = |id: &str, cwd: &str, t: f64, more: Value| {
            let mut v = json!({ "id": id, "title": id, "cwd": cwd, "provider": "codex", "state": "idle", "updatedAt": t });
            v.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            serde_json::from_value::<Conversation>(v).unwrap()
        };
        model.state.conversations = vec![
            chat("a1", "/p/a", 90., json!({ "runId": "r" })),
            chat("a2", "/p/a", 80., json!({})),
            chat("b1", "/p/b", 60., json!({ "state": "approval" })),
            chat("x", "/p/b", 50., json!({})),
            chat("r1", "/", 30., json!({ "projectless": true })),
            chat("bot", "/", 99., json!({ "bot": { "name": "B" }, "runId": "q" })),
        ];
        model
    }

    fn paired() -> Computers {
        let p = pin('A');
        let lines = [
            json!({ "type": "computers", "list": [{ "computer": p.as_str(), "name": "Studio", "incarnation": "1:2:3", "status": { "reach": { "state": "reachable" }, "access": { "state": "ok" }, "version": { "state": "same", "here": "1" } } }] }),
            json!({ "type": "catalog", "computer": p.as_str(), "incarnation": "1:2:3", "generation": { "start": "00112233aabbccdd", "n": 1 }, "live": true, "total": 2, "rows": [
                { "id": "x", "title": "x", "cwd": "/p/b", "provider": "codex", "state": "idle", "updatedAt": 55, "waiting": false },
                { "id": "k1", "title": "k1", "cwd": "/k", "provider": "codex", "state": "idle", "updatedAt": 10, "waiting": false },
            ] }),
        ];
        let mut computers = Computers::default();
        for line in lines {
            computers.apply(1, FromBroker::parse(&line.to_string()).unwrap());
        }
        computers
    }

    fn frame<'a>(model: &'a Model, entries: &'a [ComputerEntry], view: &'a ComputersView, families: &'a HashMap<Pin, Vec<String>>, front: Option<&'a ChatKey>) -> Frame<'a> {
        Frame {
            conversations: &model.state.conversations,
            approvals: &model.state.approvals,
            held: &NothingHeld,
            held_there: &super::NONE_HELD_THERE,
            pull_requests: &model.pull_requests,
            selected: front.and_then(ChatKey::here_id).unwrap_or(""),
            front,
            entries,
            now: 10_000.,
            directory: "",
            view,
            families,
            this_mac: "",
            this_kind: None,
            kept: &[],
        }
    }

    #[test]
    fn spaces_use_the_listed_catalog_rows_and_keep_equal_raw_ids_on_their_own_computers() {
        let mut model = model();
        let mut entries = paired().entries().to_vec();
        let studio = entries[0].pin.clone();
        let local = ChatKey::here("x").unwrap();
        let remote = ChatKey::new(Computer::Paired(studio.clone()), "x").unwrap();
        model.state.conversations.iter_mut().find(|c| c.id == "x").unwrap().run_id = Some("work".into());
        entries[0].waiting.insert("x".into());
        entries[0].waiting.insert("k1".into());
        entries[0].archived.insert("k1".into());
        entries[0].total = 19;
        let state = SidebarState::default();
        let families = HashMap::new();
        let collect = |view: &ComputersView, entries: &[ComputerEntry]| {
            let f = frame(&model, entries, view, &families, None);
            active_keys(&f.sources(&state), &state.view)
        };
        let view = ComputersView::default();
        let row = collect(&view, &entries);
        assert!(row.iter().position(|k| k == &remote).unwrap() < row.iter().position(|k| k == &local).unwrap());
        assert_eq!(row.iter().filter(|k| !k.computer().is_here()).collect::<Vec<_>>(), [&remote]);
        entries[0].live = false;
        assert_eq!(collect(&view, &entries), row, "cached visible rows keep their names, their ability to open is the row's");
        let hidden = ComputersView { hidden:vec![studio.clone()], ..Default::default() };
        assert!(!collect(&hidden,&entries).contains(&remote));
        let launcher = Front::new_chat_on(studio);
        let drafts = [Front::here("new:1").unwrap(), Front::here("new:2").unwrap()];
        let all = spaces(&row, Some(&launcher), drafts.clone().into_iter());
        assert!(all.ends_with(&[drafts[0].clone(), drafts[1].clone(), launcher]));
    }

    #[test]
    fn without_a_pairing_the_windows_walk_is_this_macs() {
        let mut model = model();
        let seen = |c: &Conversation| if c.id == "a2" { 500. } else { 0. };
        let (view, families) = (ComputersView::default(), HashMap::new());
        for json in [
            json!({ "view": { "groupBy": "status" }, "pinned": ["x"] }),
            json!({ "view": { "groupBy": "project" }, "projectOrder": ["/p/b", "/p/a"], "pinned": ["x"] }),
            json!({ "view": { "groupBy": "date" } }),
            json!({ "view": { "groupBy": "status", "filter": "inactive", "byComputer": true } }),
        ] {
            model.sidebar = Some(serde_json::from_value(json.clone()).unwrap());
            for front in ["a1", "b1", ""] {
                let key = ChatKey::here(front);
                let reference = model.sidebar_walk(front, &Walk { directory: "", now: 10_000., held: &NothingHeld, seen: &seen });
                let walked = walk_of(&model, &frame(&model, &[], &view, &families, key.as_ref()), &|_, c| seen(c));
                assert_eq!(walked, crate::front::here_keys(&reference), "{json} from {front:?}");
            }
        }
    }

    #[test]
    fn with_a_pairing_the_walk_is_the_one_list_or_each_computers_part() {
        let mut model = model();
        let k = paired();
        let families = HashMap::new();
        let key = |c: Option<char>, id: &str| ChatKey::new(c.map_or(Computer::Here, |c| Computer::Paired(pin(c))), id).unwrap();
        let walk = |model: &Model, view: &ComputersView| walk_of(model, &frame(model, k.entries(), view, &families, None), &|_, _| 0.);
        model.sidebar = Some(serde_json::from_value(json!({ "view": { "groupBy": "status" } })).unwrap());
        // The Bot at work, then each state's chats of both Computers in the view's order: the
        // local x and the paired x are two steps.
        let one = ComputersView::default();
        assert_eq!(walk(&model, &one), [key(None, "bot"), key(None, "b1"), key(None, "a1"), key(None, "a2"), key(Some('A'), "x"), key(None, "x"), key(None, "r1"), key(Some('A'), "k1")]);
        // «Per computer»: this Mac's part whole, then the paired Computer's.
        model.sidebar = Some(serde_json::from_value(json!({ "view": { "groupBy": "status", "byComputer": true } })).unwrap());
        assert_eq!(walk(&model, &one), [key(None, "bot"), key(None, "b1"), key(None, "a1"), key(None, "a2"), key(None, "x"), key(None, "r1"), key(Some('A'), "x"), key(Some('A'), "k1")]);
        // Filtered to it, the paired Computer's alone (and no Bot of this Mac); hidden, none of it.
        let only = ComputersView { filter: crate::computers_view::Filter::Only(pin('A')), ..Default::default() };
        assert_eq!(walk(&model, &only), [key(Some('A'), "x"), key(Some('A'), "k1")]);
        let hidden = ComputersView { hidden: vec![pin('A')], ..Default::default() };
        assert!(walk(&model, &hidden).iter().all(|k| k.computer().is_here()));
        // By project, one step per folder, Recents last: the paired Computer's /p/b is its own folder.
        model.sidebar = Some(serde_json::from_value(json!({ "view": { "groupBy": "project" } })).unwrap());
        assert_eq!(walk(&model, &one), [key(None, "a1"), key(None, "b1"), key(Some('A'), "x"), key(Some('A'), "k1"), key(None, "r1")]);
    }

    /// Astra's review of S1, 10 (review-tests/guscio-hidden-order.py): a drag in the one list while
    /// a Computer is hidden keeps that Computer's places where they were saved.
    #[test]
    fn a_drag_moves_only_the_places_shown() {
        let (hidden, visible) = (pin('H'), pin('V'));
        let saved = vec![Slot::There(hidden.clone(), "/garden".into()), Slot::Here, Slot::There(visible.clone(), "/studio".into())];
        let folder = |computer: Computer, cwd: &str| Folder { computer, cwd: cwd.into(), key: String::new() };
        // Shown: the visible Computer's folder dragged above this Mac's.
        let order = vec![folder(Computer::Paired(visible.clone()), "/studio"), folder(Computer::Here, "/local")];
        let (_, positions) = dropped(&order, &[], &saved);
        let positions = positions.unwrap();
        assert!(positions.contains(&Slot::There(hidden.clone(), "/garden".into())), "hidden placement lost: {positions:?}");
        assert_eq!(positions, vec![Slot::There(hidden.clone(), "/garden".into()), Slot::There(visible.clone(), "/studio".into()), Slot::Here]);
        // A place shown for the first time follows; one saved twice for this Mac is moved once each.
        let shown = vec![Slot::Here, Slot::There(pin('N'), "/new".into()), Slot::Here];
        assert_eq!(within_saved(&shown, &[Slot::Here, Slot::There(hidden.clone(), "/g".into()), Slot::Here]), vec![Slot::Here, Slot::There(hidden, "/g".into()), Slot::There(pin('N'), "/new".into()), Slot::Here]);
    }

    /// The reader's second finding, in the calls' real order (the arrival's `refresh_order`
    /// steps the held chats with the core's chats, then the drawing steps them the same): A
    /// ended unseen, opened, read; B; A again within 350 ms: A stays among Completate, and
    /// the moveset's walk keeps the chats the list keeps while the rest runs (the third).
    #[test]
    fn a_chat_opened_again_before_the_rest_stays_and_the_walk_sees_what_the_list_shows() {
        let chat = |id: &str, t: f64, outcome: u64, seen: u64| {
            serde_json::from_value::<Conversation>(json!({ "id": id, "title": id, "cwd": "/p/a", "provider": "codex", "state": "completed", "updatedAt": t, "outcome": outcome, "seen": seen })).unwrap()
        };
        let state: SidebarState = serde_json::from_value(json!({ "view": { "groupBy": "status" } })).unwrap();
        let mut sidebar = crate::sidebar::Sidebar::new();
        // Arrival, then drawing: two steps of the same truth.
        let both = |sidebar: &mut crate::sidebar::Sidebar, chats: &[Conversation], front: &str, at: f64| {
            let arrival = sidebar.step_held_at(chats, front, &[], None, at);
            assert_eq!(sidebar.step_held_at(chats, front, &[], None, at), arrival);
            arrival
        };
        let unread = vec![chat("a", 90., 1, 0), chat("b", 80., 0, 0), chat("c", 70., 1, 0)];
        let read = vec![chat("a", 90., 1, 1), chat("b", 80., 0, 0), chat("c", 70., 1, 0)];
        // The list's Completate and the walk's active chats, as the window makes them.
        let seen = |sidebar: &crate::sidebar::Sidebar, chats: &[Conversation], front: &str| {
            let (attention, asked) = (HashSet::new(), HashMap::new());
            let sources = vec![Source::here(chats, &state, attention, asked, &sidebar.held, "", &NO_PULL_REQUESTS, front)];
            let list = list(&sources, &[0], 100., &[]);
            let done: Vec<String> = list.groups.iter().filter(|g| g.id == "status:done").flat_map(|g| g.members()).map(|i| i.chat.id.clone()).collect();
            let walk: Vec<String> = active_keys(&sources, &state.view).iter().map(|k| k.id().to_string()).collect();
            (done, walk)
        };
        both(&mut sidebar, &unread, "a", 0.);
        both(&mut sidebar, &read, "a", 50.);
        assert_eq!(seen(&sidebar, &read, "a").0, ["a", "c"]);
        // B: A left, held until the opening rests.
        assert_eq!(both(&mut sidebar, &read, "b", 100.), Some(450.));
        let (done, walk) = seen(&sidebar, &read, "b");
        assert_eq!(done, ["a", "c"]);
        // The list's Completate in its order, and the chat in front among them (the walk's rule).
        assert_eq!(walk, ["a", "b", "c"]);
        // A again within 350 ms: it stays where it is, past the rest too, since it is open.
        assert_eq!(both(&mut sidebar, &read, "a", 300.), None);
        assert_eq!(both(&mut sidebar, &read, "a", 5_000.), None);
        assert_eq!(seen(&sidebar, &read, "a").0, ["a", "c"]);
        // Left for good: down to Inattivo once the opening rests, out of the walk with it.
        assert_eq!(both(&mut sidebar, &read, "b", 6_000.), Some(6_350.));
        assert!(seen(&sidebar, &read, "b").1.contains(&"a".to_string()));
        assert_eq!(both(&mut sidebar, &read, "b", 6_350.), None);
        let (done, walk) = seen(&sidebar, &read, "b");
        assert_eq!(done, ["c"]);
        assert!(!walk.contains(&"a".to_string()), "{walk:?}");
    }

    /// The reader's tenth finding: Richiede input counts in amber in a Computer's part of «Per
    /// computer» too, whose group key is `{pin}/group/status:attention`.
    #[test]
    fn richiede_input_is_amber_in_each_computers_part() {
        let mut entries = paired().entries().to_vec();
        entries[0].waiting.insert("k1".into());
        let state: SidebarState = serde_json::from_value(json!({ "view": { "groupBy": "status", "byComputer": true } })).unwrap();
        let sources = vec![Source::there(&entries[0], &state, &ComputersView::default(), &[], "")];
        let list = list(&sources, &[0], 100., &[]);
        let attention = list.groups.iter().find(|g| g.id == "status:attention").expect("a Richiede input group");
        assert!(attention.key.ends_with("/group/status:attention"), "{}", attention.key);
        assert!(crate::sidebar::rows::amber_count(attention));
        assert!(list.groups.iter().filter(|g| g.id != "status:attention").all(|g| !crate::sidebar::rows::amber_count(g)));
    }

    /// A paired Computer's chats are held as this Mac's: its chat that ended unseen, opened here,
    /// read by its core, left: it stays among Completate until the opening rests; opened again
    /// before, it stays; let go, its row is lifted at once (flip.rs `released`).
    #[test]
    fn a_paired_computers_chat_is_held_as_this_macs() {
        let mut entries = paired().entries().to_vec();
        let studio = entries[0].pin.clone();
        let set = |entries: &mut Vec<ComputerEntry>, seen: u64| {
            let row = entries[0].rows.iter_mut().find(|r| r.id == "k1").unwrap();
            row.state = cadrega_core_client::RunState::Completed;
            (row.outcome, row.seen) = (1, seen);
        };
        let remote = ChatKey::new(Computer::Paired(studio.clone()), "k1").unwrap();
        let here = ChatKey::here("a1").unwrap();
        let state: SidebarState = serde_json::from_value(json!({ "view": { "groupBy": "status" } })).unwrap();
        let mut sidebar = crate::sidebar::Sidebar::new();
        let local: Vec<Conversation> = Vec::new();
        let done = |sidebar: &crate::sidebar::Sidebar, entries: &[ComputerEntry], front: Option<&ChatKey>| {
            let sources = there(entries, &state, &ComputersView::default(), &HashMap::new(), front, &sidebar.held_there);
            let list = list(&sources, &[0], 100., &[]);
            list.groups.iter().filter(|g| g.id == "status:done").flat_map(|g| g.members()).map(|i| i.chat.id.clone()).collect::<Vec<_>>()
        };
        set(&mut entries, 0);
        sidebar.step_held_at(&local, "", &entries, Some(&remote), 0.);
        set(&mut entries, 1);
        assert_eq!(sidebar.step_held_at(&local, "", &entries, Some(&remote), 50.), None);
        assert_eq!(done(&sidebar, &entries, Some(&remote)), ["k1"]);
        // Left for this Mac's a1: held until the opening rests.
        assert_eq!(sidebar.step_held_at(&local, "a1", &entries, Some(&here), 100.), Some(450.));
        assert_eq!(done(&sidebar, &entries, Some(&here)), ["k1"]);
        // Opened again within the rest: it stays, past the rest too.
        assert_eq!(sidebar.step_held_at(&local, "", &entries, Some(&remote), 300.), None);
        assert_eq!(sidebar.step_held_at(&local, "", &entries, Some(&remote), 5_000.), None);
        assert_eq!(done(&sidebar, &entries, Some(&remote)), ["k1"]);
        // Left for good: down once the opening rests, its row let go.
        assert_eq!(sidebar.step_held_at(&local, "a1", &entries, Some(&here), 6_000.), Some(6_350.));
        assert_eq!(sidebar.step_held_at(&local, "a1", &entries, Some(&here), 6_350.), None);
        assert!(done(&sidebar, &entries, Some(&here)).is_empty());
        assert_eq!(std::mem::take(&mut sidebar.released), [format!("chat:{}", remote.text())]);
        // A Computer no longer paired takes its held chats with it.
        sidebar.step_held_at(&local, "a1", &[], Some(&here), 7_000.);
        assert!(sidebar.held_there.is_empty());
    }

    /// «Per dopo» is this Mac's (version 1): a paired Computer's chat with the id of one this Mac
    /// saved wears no bookmark, and the third view lists this Mac's chat alone.
    #[test]
    fn per_dopo_is_this_macs_a_paired_row_with_a_saved_id_wears_no_bookmark_nor_lists() {
        let model = model();
        let entries = paired().entries().to_vec();
        let mut state = SidebarState::default();
        state.later = vec![cadrega_core_client::Later { id: "x".into(), at: 1., until: Some(5.), note: None }];
        state.view.later = true;
        let (view, families) = (ComputersView::default(), HashMap::new());
        let f = frame(&model, &entries, &view, &families, None);
        let sources = f.sources(&state);
        let marks = vec![None; sources.len()];
        let relations = crate::launcher::Relations::default();
        let x = super::super::rows::Ctx { relations: &relations, sources: &sources, marks: &marks, front: None, now: 10_000., local: &state, kept: &[] };
        let here = sources.iter().position(|s| s.computer.is_here()).unwrap();
        let there = sources.iter().position(|s| !s.computer.is_here()).unwrap();
        let item = |on: usize| Item { on, chat: sources[on].conversations.iter().find(|c| c.id == "x").unwrap() };
        let later = |on: usize| x.whose(item(on), &x.row(item(on), Variant::Grouped), &[]).unwrap().later;
        // This Mac's: saved, its reminder come (5 ≤ 10 000); the paired Computer's: nothing.
        assert_eq!(later(here), Some(true));
        assert_eq!(later(there), None);
        let groups = super::super::later::groups(&sources, &[], 10_000.);
        let listed: Vec<(usize, &str)> = groups.iter().flat_map(|g| g.chats.iter()).map(|i| (i.on, i.chat.id.as_str())).collect();
        assert_eq!(listed, [(here, "x")]);
        assert_eq!(groups[0].id, "later:due");
    }

    /// A third view's row says the person's note, else its project, and its reminder's phrase; a
    /// row kept while in front says what it said when it was taken and wakes nothing; a row of
    /// any other group is not one of «Per dopo»'s.
    #[test]
    fn a_per_dopo_row_says_its_note_or_its_project_and_a_kept_one_is_frozen() {
        let model = model();
        let (view, families) = (ComputersView::default(), HashMap::new());
        let mut state = SidebarState::default();
        state.later = vec![
            cadrega_core_client::Later { id: "a1".into(), at: 1., until: None, note: Some("Rileggere".into()) },
            cadrega_core_client::Later { id: "a2".into(), at: 1., until: Some(5_000.), note: None },
        ];
        let kept = [cadrega_sidebar::LaterKept { later: cadrega_core_client::Later { id: "x".into(), at: 1., until: Some(5_000.), note: None }, taken: 6_000. }];
        let f = frame(&model, &[], &view, &families, None);
        let sources = f.sources(&state);
        let relations = crate::launcher::Relations::default();
        let marks = vec![None; sources.len()];
        let x = super::super::rows::Ctx { relations: &relations, sources: &sources, marks: &marks, front: None, now: 10_000., local: &state, kept: &kept };
        let item = |id: &str| Item { on: 0, chat: sources[0].conversations.iter().find(|c| c.id == id).unwrap() };
        let noted = super::super::later::second("later:saved", item("a1"), "a", &x).unwrap();
        assert_eq!((noted.name.as_str(), noted.note, noted.later), ("Rileggere", true, None));
        let come = super::super::later::second("later:due", item("a2"), "a", &x).unwrap();
        assert_eq!((come.name.as_str(), come.note, come.time.amber), ("a", false, true));
        assert!(come.time.next.is_finite());
        // Kept: what it said at 6 000 (taken), not at 10 000; no amber, no wake.
        let frozen = super::super::later::second("later:due", item("x"), "b", &x).unwrap();
        assert_eq!(frozen.time.text, cadrega_sidebar::later_time(&kept[0].later, 6_000., None).text);
        assert!(!frozen.time.amber && !frozen.time.next.is_finite());
        assert!(super::super::later::second("status:done", item("a1"), "a", &x).is_none());
    }
}
