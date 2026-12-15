//! What the window shows, read from the core (crates/core-client): the chats, the approvals,
//! the workspace and the sidebar's arrangement, the appearance and the style, the chats' pull
//! requests. And the few rules the window needs from them, as the web build has them
//! (crates/sidebar, moveset/activity.ts).
use cadrega_core_client::{
    Appearance, Client, Conversation, RunActivity, Endpoint, EventStream, MovesetWalk, NEW_CHAT, PanelView, SidebarState, State, StyleDoc, WorkspaceState, WorkspaceTab,
};
use cadrega_sidebar::{PullRequests, SidebarStatus, ordered_bots, read_pull_requests, sidebar_status};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

pub struct Model {
    pub client: Client,
    /// The global event stream: conversation changes, approvals, the window's documents.
    pub events: Option<EventStream>,
    pub state: State,
    pub(crate) deck_tree: crate::deck::DeckTree,
    pub workspace: Option<WorkspaceState>,
    pub sidebar: Option<SidebarState>,
    pub appearance: Option<Appearance>,
    pub style: Option<StyleDoc>,
    /// Each chat's pull requests: the bootstrap's, then the `pullRequests` pushes.
    pub pull_requests: PullRequests,
    /// Bot status lines depend on the catalogue (including the author of a group preview).
    bot_lines: std::cell::RefCell<(u64, std::collections::HashMap<String, String>)>,
    /// Orchestra's settings (`orchestra.settings.get`), read after each bootstrap and as the
    /// chat's menu opens: the fork menu's first choice is their `forkChats`.
    pub orchestra_settings: Option<cadrega_core_client::OrchestraSettings>,
    /// A staged scene's answers (fixture.rs), by method and chat ("orchestra.chats:<id>"), in
    /// place of a core's: the pictures of the notices are taken on them.
    pub staged: std::collections::HashMap<String, Value>,
}

/// The id the chat itself has as a tab, in a panel over the whole workspace.
pub const CHAT_TAB: &str = "chat";

/// A new chat's page: "new" (New Chat, ⌘N, Immagini), or one the Panoramica's "+" made
/// ("new:<n>"), which stays a space until it is closed or a chat starts in it.
pub fn is_draft(id: &str) -> bool {
    id == NEW_CHAT || id.strip_prefix(NEW_CHAT).is_some_and(|rest| rest.starts_with(':'))
}

/// What the sideways walk reads besides the model: the sidebar's own (the new chat's folder,
/// the clock its date groups read, the chat it holds among Completate) and when each chat was
/// last in front (ms since the epoch, 0 never). This Mac's walk alone, the reference the window's
/// walk of every Computer is checked against (sidebar/mod.rs `walk_of`).
#[cfg(test)]
pub struct Walk<'a> {
    pub directory: &'a str,
    pub now: f64,
    pub held: &'a dyn cadrega_sidebar::Holds,
    pub seen: &'a dyn Fn(&Conversation) -> f64,
}

/// A chat's panel as it shows (workspacePanel in packages/contracts/src/workspace-state.ts):
/// the pinned tabs, then its own, which one is in front, open or not, beside the chat or over
/// the whole workspace.
#[derive(Clone, Debug, Default)]
pub struct Panel {
    pub open: bool,
    pub full: bool,
    pub swapped: bool,
    pub width: f32,
    /// A tab's id, or `CHAT_TAB` for the chat in a full panel.
    pub active: Option<String>,
    pub tabs: Vec<WorkspaceTab>,
    /// The conversation the active side tab can actually show in this panel.
    side_chat: Option<String>,
}

/// Where the workspace presents its conversation. A chat tab can supply its own timeline and composer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChatPlace<'a> {
    Column,
    Card,
    Side { conversation: &'a str, tab: &'a str },
}

impl Panel {
    pub fn remote_view(owner: &crate::front::ChatKey, layout: &crate::remote_tab::RemotePanel) -> Panel {
        use crate::remote_tab::Kind;
        use cadrega_core_client::{TabKind, ChatTab, AgentsTab};
        let tabs: Vec<_> = layout.tabs.iter().filter_map(|tab| {
            let kind = match tab {
                Kind::Media => TabKind::Media, Kind::Agents(_) => TabKind::Agents, Kind::Browser(_) => TabKind::Browser,
                Kind::Child(_) | Kind::Job(_) => TabKind::Chat, Kind::Bot | Kind::BotChat => return None,
            };
            let chat = match tab { Kind::Child(child) => Some(ChatTab {conversation_id: child.clone()}), _ => None };
            // A subagent's tab says its lane, as a local Subagenti tab does; the list says none.
            let agents = tab.lane().map(|lane| AgentsTab {execution_id: lane.into()});
            Some(WorkspaceTab { id: tab.name(owner)?, title:tab.title().into(), kind, chat, agents,
                owner:None,pinned:None,virgin:None,browser:None,file:None,spazio:None,app:None,canvas:None,review:None,voice:None,tool:None,device:None,artifacts:None,extra:Default::default() })
        }).collect();
        let active = layout.selected().and_then(|tab| tab.name(owner)).or_else(|| (layout.full && layout.open).then(|| CHAT_TAB.into()));
        let side_chat = match layout.selected() {
            Some(Kind::Child(child)) if child != owner.id() => Some(child.clone()),
            _ => None,
        };
        Self { open:layout.open, full:layout.full, width:layout.width, active, tabs, side_chat, ..Self::default() }
    }

    /// One strip and one set of Panoramica tiles, even though jobs belong to
    /// the window and ordinary tabs to the workspace. A parked job never
    /// replaces the workspace's selection or its resolved side chat.
    pub fn with_jobs(mut self, mut jobs: Panel) -> Panel {
        if jobs.tabs.is_empty() { return self; }
        // The divider and the order of the columns belong to the workspace,
        // including when a job is the only remaining tab.
        if self.width > 0. { jobs.width = self.width; }
        jobs.swapped = self.swapped;
        if self.tabs.is_empty() { return jobs; }
        if jobs.open {
            self.tabs.append(&mut jobs.tabs);
            jobs.tabs = self.tabs;
            jobs
        } else {
            self.tabs.append(&mut jobs.tabs);
            self
        }
    }

    /// Also used during the animation back from full view, when the target layout is already split.
    pub fn full_chat(&self, parent: &str) -> ChatPlace<'_> {
        let Some(active) = self.active.as_deref().filter(|id| *id != CHAT_TAB) else { return ChatPlace::Column };
        if let Some(chat) = self.side_chat.as_deref().filter(|id| *id != parent) {
            return ChatPlace::Side { conversation: chat, tab: active };
        }
        ChatPlace::Card
    }

    pub fn with_known_chats(mut self, known: impl FnOnce(&str) -> bool) -> Self {
        self.side_chat = self.side_chat.filter(|chat| known(chat));
        self
    }

    /// A paired conversation has only its native read-only timeline.
    pub fn place_for(&self, front: &crate::front::Front) -> ChatPlace<'_> {
        front.local().map_or(ChatPlace::Column, |id| self.chat_place(id))
    }

    pub fn chat_place(&self, parent: &str) -> ChatPlace<'_> {
        if self.open && self.full { self.full_chat(parent) } else { ChatPlace::Column }
    }
}

/// Every row the workspace has, two of one id too: this is the MODEL (the tabs listed, which is
/// in front, the one before a tab that closes, the strip's order), and it is read as it always
/// was. A document can hold two tabs of one id (docs/connect.md, «Le schede del browser di un
/// Computer»); what must not follow from it is a surface opened and closed in turn, and that is
/// decided where surfaces are decided, once an id (shell.rs `surface_row`), not here: leaving
/// rows out here changed which tab is in front and which comes forward when one closes (GPT-6.2
/// Astra's readings of b75a3990 and 240d9388). Held to the main line's by baseline.rs.
pub fn panel(doc: &WorkspaceState, owner: &str) -> Panel {
    let pinned = |t: &&WorkspaceTab| t.pinned.unwrap_or(false);
    let mut tabs: Vec<WorkspaceTab> = doc.tabs.iter().filter(pinned).cloned().collect();
    tabs.extend(doc.tabs.iter().filter(|t| !pinned(t) && t.owner.as_deref() == Some(owner)).cloned());
    let layout = doc.layouts.as_ref().and_then(|l| l.get(owner));
    let open = !tabs.is_empty() && layout.is_some_and(|l| l.open);
    let full = !tabs.is_empty() && layout.is_some_and(|l| l.view == PanelView::Full);
    let last = tabs.last().map(|t| t.id.clone());
    let wanted = layout.and_then(|l| l.active.clone());
    let active = match wanted.as_deref() {
        Some(CHAT_TAB) => if open && full { Some(CHAT_TAB.to_string()) } else { last },
        Some(id) if tabs.iter().any(|t| t.id == id) => wanted,
        _ => last,
    };
    let side_chat = tabs.iter().find(|tab| Some(&tab.id) == active.as_ref() && tab.kind == cadrega_core_client::TabKind::Chat)
        .and_then(|tab| tab.chat.as_ref()).map(|chat| chat.conversation_id.clone());
    Panel { open, full, swapped: doc.swapped, width: doc.width as f32, active, tabs, side_chat }
}

/// A panel stored in this Mac's workspace. A paired chat gets its presentation from
/// `Panel::remote_view`; a Bot has its own panel in bot.rs.
pub fn panel_for(doc: Option<&WorkspaceState>, front: &crate::front::Front, bot: bool) -> Panel {
    let Some(owner) = front.local().filter(|_| !bot) else { return Panel::default() };
    doc.map(|doc| panel(doc, owner)).unwrap_or_default()
}

impl Model {
    /// The account each chat runs on, for the sub-agents' marks in their account's shades
    /// (timeline/native.rs `Frame::accounts`), and the revision it was read at.
    pub fn accounts(&self) -> crate::timeline::native::Accounts {
        let name = |p| serde_json::to_value(p).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
        self.state.conversations.iter().map(|c| (c.id.clone(), (name(c.provider), c.provider_instance_id.clone()))).collect()
    }

    pub fn chats_rev(&self) -> (u64, usize) {
        (self.state.revision(), self.state.conversations.len())
    }

    pub fn new(url: &str, token: &str) -> Option<Self> {
        let endpoint = Endpoint::new(url, token).ok()?;
        Some(Self {
            client: Client::new(endpoint),
            events: None,
            state: State::new(),
            deck_tree: Default::default(),
            workspace: None,
            sidebar: None,
            appearance: None,
            style: None,
            pull_requests: PullRequests::new(),
            bot_lines: Default::default(),
            orchestra_settings: None,
            staged: std::collections::HashMap::new(),
        })
    }

    /// A `pullRequests` push: the chats it names have these lists now; an empty one, none.
    pub fn pull_requests_changed(&mut self, changed: &BTreeMap<String, Vec<Value>>) {
        for (id, list) in read_pull_requests(changed) {
            if list.is_empty() {
                self.pull_requests.remove(&id);
            } else {
                self.pull_requests.insert(id, list);
            }
        }
    }

    pub(crate) fn bot_status(&self, bot: &Conversation) -> String {
        let mut cache = self.bot_lines.borrow_mut();
        let revision = self.state.revision();
        if cache.0 != revision {
            cache.1.clear();
            cache.0 = revision;
        }
        if let Some(line) = cache.1.get(&bot.id) {
            return line.clone();
        }
        let line = cadrega_sidebar::bot_status(bot, &self.state.conversations);
        cache.1.insert(bot.id.clone(), line.clone());
        line
    }

    pub(crate) fn run_activity(&self, chat: &str, run: &str) -> RunActivity {
        if self.state.approvals.iter().any(|a| a.conversation_id == chat && a.run_id == run) {
            return RunActivity::WaitingForInput;
        }
        self.state.conversation(chat).filter(|c| c.run_id.as_deref() == Some(run))
            .map_or(RunActivity::Active, Conversation::run_activity)
    }

    /// A side miniature follows a run while it or one of the chats it shows can move.
    pub(crate) fn picture_moves(&self, c: &Conversation) -> bool {
        c.run_id.as_deref().is_some_and(|r| c.chats_animating || !self.run_activity(&c.id, r).rests())
    }

    pub fn attention(&self) -> HashSet<&str> {
        self.state.approvals.iter().map(|a| a.conversation_id.as_str()).collect()
    }

    /// The chats the moveset moves between: Richiede input, In corso, Completate, in that
    /// order, each sorted as the sidebar sorts; a Bot only while it works; never an archived
    /// or deleted one (moveset/activity.ts).
    /// `held`: the chats held among Completate; `front`, this Mac's chat in front, counted
    /// among them.
    pub(crate) fn active_here(&self, held: &dyn cadrega_sidebar::Holds, front: &str) -> Vec<crate::front::ChatKey> {
        let empty = SidebarState::default();
        let state = self.sidebar.as_ref().unwrap_or(&empty);
        let here = crate::sidebar::merged::Source::here(&self.state.conversations, state, self.attention(), cadrega_sidebar::asked(&self.state.approvals), held, "", &self.pull_requests, front);
        crate::sidebar::merged::active_keys(&[here], &state.view)
    }

    #[cfg(test)]
    pub fn active_chats(&self, front: &str) -> Vec<String> {
        self.active_here(&cadrega_sidebar::NothingHeld, front).into_iter().map(|k| k.id().to_owned()).collect()
    }

    /// Settings › Moveset: whether two fingers sideways walk the sidebar (the default) or
    /// the active chats only, as before.
    pub fn walks_sidebar(&self) -> bool {
        self.appearance.as_ref().is_none_or(|a| a.moveset_walk == MovesetWalk::Sidebar)
    }

    /// The chats a swipe walks from `selected` (docs/shell.md, "The moveset's order"): the
    /// sidebar's (`sidebar_walk`), or the active ones; a chat in front that is not one of
    /// them stands outside the row, between the last and the first.
    ///
    /// A chat an agent started that is no row (docs/orchestra.md) stands just after the nearest
    /// of its starters that is in the row: a swipe back brings that starter, a swipe on goes
    /// where the starter's would. Its own started chats are never steps.
    #[cfg(test)]
    pub fn moveset_order(&self, selected: &str, walk: &Walk) -> Vec<String> {
        let row = self.walk_row(selected, walk);
        let starter = self.starters(selected).find_map(|s| row.iter().position(|id| *id == s.id));
        place_in_walk(row, selected.to_string(), starter)
    }

    /// The row a swipe walks, the chat in front not placed in it (`place_in_walk`): the
    /// sidebar's (`sidebar_walk`), or the active chats. This Mac's alone: the window walks the
    /// list of every Computer the sidebar draws (sidebar/mod.rs `walk_of`), which is this for
    /// this Mac alone (its test).
    #[cfg(test)]
    pub fn walk_row(&self, selected: &str, walk: &Walk) -> Vec<String> {
        if self.walks_sidebar() { self.sidebar_walk(selected, walk) } else { self.active_chats(selected) }
    }

    /// The chats above a started chat, its starter first, up to the chat a person started.
    pub fn starters<'a>(&'a self, id: &str) -> impl Iterator<Item = &'a Conversation> + 'a {
        let mut next = self.state.conversation(id).and_then(|c| c.orchestra.as_ref()).map(|o| o.parent.clone());
        // A tree is a few levels deep; a loop written by mistake stops all the same.
        let mut steps = 0;
        std::iter::from_fn(move || {
            steps += 1;
            let c = self.state.conversation(next.as_deref()?).filter(|_| steps <= 16)?;
            next = c.orchestra.as_ref().map(|o| o.parent.clone());
            Some(c)
        })
    }

    /// The sidebar's list as it shows now, walked as its view groups it:
    ///
    /// - **By project** (Projects): one step per group, in the list's order (Pinned, the
    ///   projects, Recents), each bringing in the group's chat last in front (`walk.seen`), or
    ///   its first row when none of them has been; the group of the chat in front stands for
    ///   that chat. Within a project nothing walks: its chats are the sidebar's to choose.
    /// - **Any other way** (Activity, by date, by provider, none): chat by chat, the Bots at
    ///   work first (the Bot section's order, above the list), then Pinned, then each group's
    ///   chats in its order, Inattivo included.
    ///
    /// Folded groups are walked too, and chats past a group's "Show more": the row in front is
    /// always drawn (sidebar/rows.rs). Groups with no chats are passed over.
    #[cfg(test)]
    pub fn sidebar_walk(&self, selected: &str, walk: &Walk) -> Vec<String> {
        let empty = SidebarState::default();
        let state = self.sidebar.as_ref().unwrap_or(&empty);
        let attention = self.attention();
        let asked = cadrega_sidebar::asked(&self.state.approvals);
        let inputs = cadrega_sidebar::Inputs { conversations: &self.state.conversations, state, directory: walk.directory, attention: &attention, pull_requests: &self.pull_requests, now: walk.now, held: walk.held, asked: &asked };
        let list = cadrega_sidebar::build(&inputs);
        // A family's forks walk with their original's group.
        let groups = std::iter::once(list.pinned.clone()).chain(list.groups.iter().map(|g| g.members().collect())).collect();
        let by_project = state.view.group_by == cadrega_core_client::SidebarGroupBy::Project;
        let steps = steps(groups, by_project, |c: &Conversation| c.id == selected, |c: &Conversation| (walk.seen)(c));
        let working = if by_project { Vec::new() } else { self.working_bots(walk.held) };
        working.into_iter().chain(steps.into_iter().map(|c| c.id.clone())).collect()
    }

    /// The Bots at work, which a walk chat by chat starts with (the Bot section's order, the
    /// rail's too): never an archived one.
    pub fn working_bots(&self, held: &dyn cadrega_sidebar::Holds) -> Vec<String> {
        let empty = SidebarState::default();
        let state = self.sidebar.as_ref().unwrap_or(&empty);
        let attention = self.attention();
        let (tiles, rows) = ordered_bots(&self.state.conversations, &state.pinned);
        tiles.into_iter().chain(rows).filter(|c| !state.archived.contains(&c.id) && sidebar_status(c, &attention, held) == SidebarStatus::Running).map(|c| c.id.clone()).collect()
    }

    /// The Panoramica's spaces, which its bar shows and up and down walk: the chat in front
    /// when it is none of the others (first, or last for the new chat's page), the active
    /// chats (`active_chats`), then the new chats the "+" made, in the order made.
    #[cfg(test)]
    pub fn spaces(&self, selected: Option<&str>, drafts: &[String]) -> Vec<String> {
        use crate::front::Front;
        let active = self.active_here(&cadrega_sidebar::NothingHeld, selected.unwrap_or(""));
        crate::sidebar::merged::spaces(&active, selected.and_then(Front::here).as_ref(), drafts.iter().filter_map(|d| Front::here(d)))
            .into_iter().map(|f| f.text()).collect()
    }
}

/// The steps of a walk over a list's groups as the sidebar shows them (Pinned first, then each
/// group's chats with their forks), the one rule for this Mac's list and for the list of every
/// Computer (sidebar/merged.rs): by project one step per group, the chat in front for its own
/// group, else the one last in front (of two as late, the higher row), else its first row; any
/// other way, every chat in its order. Groups with no chats are passed over.
pub fn steps<T: Copy>(groups: Vec<Vec<T>>, by_project: bool, in_front: impl Fn(T) -> bool, seen: impl Fn(T) -> f64) -> Vec<T> {
    let groups = groups.into_iter().filter(|g| !g.is_empty());
    if !by_project {
        return groups.flatten().collect();
    }
    groups
        .map(|g| {
            let last = g.iter().map(|c| (seen(*c), *c)).filter(|(t, _)| *t > 0.).fold(None, |best: Option<(f64, T)>, (t, c)| if best.as_ref().is_some_and(|(b, _)| *b >= t) { best } else { Some((t, c)) }).map(|(_, c)| c);
            g.iter().copied().find(|c| in_front(*c)).or(last).unwrap_or(g[0])
        })
        .collect()
}

/// The chat in front placed in the row a swipe walks: where it is if it is one of the row's;
/// else just after the nearest of its starters in the row (`starter`, its place); else outside
/// the row, between the last and the first. Of any chats, this Mac's or a paired Computer's.
pub fn place_in_walk<K: Clone + PartialEq>(mut row: Vec<K>, selected: K, starter: Option<usize>) -> Vec<K> {
    if row.is_empty() || row.contains(&selected) {
        return row;
    }
    if let Some(at) = starter {
        row.insert(at + 1, selected);
        return row;
    }
    vec![row[row.len() - 1].clone(), selected, row[0].clone()]
}

/// The chat beside `current` in `order`, `dir` one way or the other: none past the ends; from a
/// chat not in it (or none), the first going right, the last going left.
pub fn beside<K: Clone + PartialEq>(order: &[K], current: Option<&K>, dir: f32) -> Option<K> {
    match current.and_then(|current| order.iter().position(|id| id == current)) {
        Some(i) => {
            let j = i as isize + dir.signum() as isize;
            (j >= 0).then(|| order.get(j as usize).cloned()).flatten()
        }
        None if dir > 0. => order.first().cloned(),
        None => order.last().cloned(),
    }
}

/// The chat a step of the moveset brings: one beside the chat a switch is still bringing in front,
/// while it is in the order (a second quick ⌃⌘→ went to the same chat again, and that step was
/// lost), else one beside the chat in front.
pub fn step<K: Clone + PartialEq>(order: &[K], current: Option<&K>, pending: Option<&K>, dir: f32) -> Option<K> {
    let from = pending.filter(|to| order.contains(to)).or(current);
    beside(order, from, dir)
}

/// The model as the main line has it (c809cb2b), copied from its sources by baseline.rs, which
/// holds this build's to it. A child of this module, for the panel's own fields.
#[cfg(test)]
#[path = "baseline_c809cb2b.rs"]
pub(crate) mod main_line;

#[cfg(test)]
mod tests {
    use super::*;
    fn doc(json: serde_json::Value) -> WorkspaceState {
        serde_json::from_value(json).unwrap()
    }
    #[test]
    fn a_bot_preview_is_reused_until_its_text_or_its_author_changes() {
        let mut model = Model::new("http://127.0.0.1:9", "fixture").unwrap();
        let snapshot = |text: &str, author: &str| serde_json::from_value(serde_json::json!({
            "conversations":[
                {"id":"group","title":"Group","provider":"demo","cwd":"/","state":"completed","updatedAt":2,
                 "preview":{"text":text,"author":"a","at":1}},
                {"id":"a","title":"Author","provider":"demo","cwd":"/","state":"completed","updatedAt":1,
                 "bot":{"name":author,"label":"Author"}}
            ],"approvals":[], "providers":[], "defaultCwd":"/"
        })).unwrap();
        let group_line = |m: &Model| m.bot_status(m.state.conversation("group").unwrap());
        model.state.bootstrap(model.state.since(), snapshot("**One**", "Ada"));
        assert_eq!(group_line(&model), "Ada: One");
        let cached = model.bot_lines.borrow().1["group"].as_ptr();
        assert_eq!(group_line(&model), "Ada: One");
        assert_eq!(model.bot_lines.borrow().1["group"].as_ptr(), cached);
        model.state.bootstrap(model.state.since(), snapshot("[Two](about:blank)", "Bea"));
        assert_eq!(group_line(&model), "Bea: Two");
        assert_eq!(model.bot_lines.borrow().1.len(), 1);
    }

    #[test]
    fn an_approval_only_pauses_its_own_chat_and_run() {
        let mut model = Model::new("http://127.0.0.1:9", "fixture").unwrap();
        model.state.approvals = serde_json::from_value(serde_json::json!([
            {"id":"ask", "title":"Allow?", "conversationId":"here", "runId":"first"}
        ])).unwrap();
        assert!(model.run_activity("here", "first") == RunActivity::WaitingForInput);
        assert!(model.run_activity("here", "second") != RunActivity::WaitingForInput);
        assert!(model.run_activity("elsewhere", "first") != RunActivity::WaitingForInput);
        model.state.approvals.clear();
        model.state.conversations = serde_json::from_value(serde_json::json!([
            {"id":"here","title":"Conductor","cwd":"/test","provider":"demo","state":"running","updatedAt":1,
             "runId":"first","orchestraAsks":[{"chat":"child","kind":"permission","at":1}]}
        ])).unwrap();
        assert!(model.run_activity("here", "first") != RunActivity::WaitingForInput);
        model.state.conversations[0].state = cadrega_core_client::RunState::Approval;
        assert!(model.run_activity("here", "first") == RunActivity::WaitingForInput);
        assert!(model.run_activity("here", "second") != RunActivity::WaitingForInput);
    }

    #[test]
    fn a_panel_is_the_pinned_tabs_then_the_chat_s_own() {
        let d = doc(serde_json::json!({
            "swapped": false, "width": 600,
            "layouts": { "a": { "open": true, "view": "side", "active": "t2" }, "b": { "open": true, "view": "full", "active": "chat" } },
            "tabs": [
                { "id": "p", "type": "files", "title": "", "owner": "x", "pinned": true },
                { "id": "t1", "type": "browser", "title": "", "owner": "a" },
                { "id": "t2", "type": "canvas", "title": "", "owner": "a" },
                { "id": "t3", "type": "files", "title": "", "owner": "b" }
            ]
        }));
        let a = panel(&d, "a");
        assert_eq!(a.tabs.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), ["p", "t1", "t2"]);
        assert!(a.open && !a.full);
        assert_eq!(a.active.as_deref(), Some("t2"));
        let b = panel(&d, "b");
        assert!(b.full);
        assert_eq!(b.active.as_deref(), Some(CHAT_TAB));
        // A chat with no layout: closed, and its last tab in front.
        let c = panel(&d, "c");
        assert!(!c.open);
        assert_eq!(c.active.as_deref(), Some("p"));
    }
    #[test]
    fn full_view_chat_place_depends_on_the_conversation_in_the_front_tab() {
        let owned = serde_json::json!({ "id": "side", "type": "chat", "owner": "parent", "title": "", "chat": { "conversationId": "child" } });
        let pinned = serde_json::json!({ "id": "pin", "type": "chat", "owner": "elsewhere", "title": "", "pinned": true, "chat": { "conversationId": "parent" } });
        let side = ChatPlace::Side { conversation: "child", tab: "side" };
        for (open, view, active, want) in [
            (true, "full", "side", side),
            (true, "full", "pin", ChatPlace::Card),
            (true, "full", "agents", ChatPlace::Card),
            (true, "full", "files", ChatPlace::Card),
            (true, "full", CHAT_TAB, ChatPlace::Column),
            (true, "side", "side", ChatPlace::Column),
            (false, "full", "side", ChatPlace::Column),
        ] {
            let d = doc(serde_json::json!({
                "layouts": { "parent": { "open": open, "view": view, "active": active } },
                "tabs": [owned, pinned, { "id": "agents", "type": "agents", "owner": "parent", "title": "" },
                         { "id": "files", "type": "files", "owner": "parent", "title": "" }]
            }));
            let panel = panel(&d, "parent");
            assert_eq!(panel.chat_place("parent"), want, "{open} {view} {active}");
            if active == "side" && open && view == "full" {
                assert_eq!(panel.clone().with_known_chats(|_| false).chat_place("parent"), ChatPlace::Card);
            }
            if active == "side" {
                assert_eq!(panel.full_chat("parent"), side, "the full-view end of the animation");
            }
        }
    }

    fn chat(id: &str, json: serde_json::Value) -> Conversation {
        let mut value = serde_json::json!({ "id": id, "title": id, "cwd": "/", "provider": "codex", "model": "", "state": "idle", "updatedAt": 1.0 });
        value.as_object_mut().unwrap().extend(json.as_object().unwrap().clone());
        serde_json::from_value(value).unwrap()
    }
    #[test]
    fn the_moveset_walks_active_chats_in_activitys_order() {
        let mut model = Model::new("http://127.0.0.1:1", "t").unwrap();
        model.state.conversations = vec![
            chat("idle", serde_json::json!({})),
            chat("done", serde_json::json!({ "outcome": 1, "seen": 0, "turnEndedAt": 5.0, "readAt": 3.0, "updatedAt": 3.0 })),
            chat("run", serde_json::json!({ "runId": "r", "updatedAt": 2.0 })),
            chat("ask", serde_json::json!({ "state": "approval" })),
            chat("bot", serde_json::json!({ "bot": { "name": "B" }, "outcome": 1, "seen": 0, "turnEndedAt": 5.0 })),
        ];
        assert_eq!(model.active_chats(""), ["ask", "run", "done"]);
        // The chat in front counts as Completata while it is held there.
        assert_eq!(model.active_chats("idle"), ["ask", "run", "done", "idle"]);
        // A Bot at rest is not walked: it stands outside the row.
        model.appearance = Some(Appearance { moveset_walk: MovesetWalk::Active, ..Appearance::default() });
        assert_eq!(model.moveset_order("bot", &walk(&none)), ["done", "bot", "ask"]);
    }

    #[test]
    fn a_hidden_started_chat_is_no_step_and_stands_after_its_starter() {
        let mut model = Model::new("http://127.0.0.1:1", "t").unwrap();
        model.appearance = Some(Appearance { moveset_walk: MovesetWalk::Active, ..Appearance::default() });
        model.state.conversations = vec![
            chat("ask", serde_json::json!({ "state": "approval" })),
            chat("p", serde_json::json!({ "runId": "r", "updatedAt": 3.0 })),
            chat("kid", serde_json::json!({ "runId": "k", "updatedAt": 4.0, "orchestra": { "parent": "p" } })),
            chat("grandkid", serde_json::json!({ "runId": "g", "updatedAt": 5.0, "orchestra": { "parent": "kid" } })),
            chat("shown", serde_json::json!({ "runId": "s", "updatedAt": 2.0, "orchestra": { "parent": "p", "shown": true } })),
            chat("done", serde_json::json!({ "outcome": 1, "seen": 0, "turnEndedAt": 5.0, "readAt": 3.0, "updatedAt": 1.0 })),
        ];
        assert_eq!(model.active_chats(""), ["ask", "p", "shown", "done"]);
        assert_eq!(model.moveset_order("kid", &walk(&none)), ["ask", "p", "kid", "shown", "done"]);
        // Two levels down: after the nearest starter in the row.
        assert_eq!(model.moveset_order("grandkid", &walk(&none)), ["ask", "p", "grandkid", "shown", "done"]);
        assert_eq!(model.starters("grandkid").map(|c| c.id.as_str()).collect::<Vec<_>>(), ["kid", "p"]);
    }

    fn none(_: &Conversation) -> f64 {
        0.
    }
    fn walk<'a>(seen: &'a dyn Fn(&Conversation) -> f64) -> Walk<'a> {
        Walk { directory: "", now: 10_000., held: &cadrega_sidebar::NothingHeld, seen }
    }
    fn sidebar(json: serde_json::Value) -> SidebarState {
        serde_json::from_value(json).unwrap()
    }
    /// Three projects and Recents, chats in every state: the walk's fixture.
    fn projects() -> Model {
        let mut model = Model::new("http://127.0.0.1:1", "t").unwrap();
        let at = |cwd: &str, t: f64, more: serde_json::Value| {
            let mut v = serde_json::json!({ "cwd": cwd, "updatedAt": t });
            v.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            v
        };
        model.state.conversations = vec![
            chat("a1", at("/p/a", 90., serde_json::json!({ "runId": "r" }))),
            chat("a2", at("/p/a", 80., serde_json::json!({}))),
            chat("a3", at("/p/a", 70., serde_json::json!({ "outcome": 1, "seen": 0, "turnEndedAt": 75.0, "readAt": 1.0 }))),
            chat("b1", at("/p/b", 60., serde_json::json!({ "state": "approval" }))),
            chat("b2", at("/p/b", 50., serde_json::json!({}))),
            chat("c1", at("/p/c", 40., serde_json::json!({}))),
            chat("r1", at("/", 30., serde_json::json!({ "projectless": true }))),
            chat("gone", at("/p/a", 95., serde_json::json!({}))),
            chat("bot", at("/", 99., serde_json::json!({ "bot": { "name": "B" }, "runId": "q" }))),
            chat("rest", at("/", 98., serde_json::json!({ "bot": { "name": "R" } }))),
        ];
        model
    }

    #[test]
    fn activity_walks_every_row_in_its_sections_order() {
        let mut model = projects();
        model.sidebar = Some(sidebar(serde_json::json!({ "view": { "groupBy": "status" }, "archived": ["gone"], "pinned": ["c1"] })));
        // The Bot at work first, then Pinned, Richiede input, In corso, Completate, Inattivo.
        let all = ["bot", "c1", "b1", "a1", "a3", "a2", "b2", "r1"];
        assert_eq!(model.moveset_order("a1", &walk(&none)), all);
        // A folded section is walked too (its row in front is drawn under its header).
        model.sidebar = Some(sidebar(serde_json::json!({ "view": { "groupBy": "status" }, "archived": ["gone"], "pinned": ["c1"], "collapsedGroups": ["status:inactive"] })));
        assert_eq!(model.moveset_order("a1", &walk(&none)), all);
        // A Bot at rest, an archived chat, a new chat's page: outside the row, between its ends.
        assert_eq!(model.moveset_order("rest", &walk(&none)), ["r1", "rest", "bot"]);
        assert_eq!(model.moveset_order("gone", &walk(&none)), ["r1", "gone", "bot"]);
        assert_eq!(model.moveset_order("new:7", &walk(&none)), ["r1", "new:7", "bot"]);
        // As the sidebar filters, so the walk.
        model.sidebar = Some(sidebar(serde_json::json!({ "view": { "groupBy": "status", "filter": "inactive" }, "archived": ["gone"] })));
        assert_eq!(model.moveset_order("a2", &walk(&none)), ["bot", "a2", "b2", "c1", "r1"]);
        // The old way, from Settings: the active chats only.
        model.appearance = Some(Appearance { moveset_walk: MovesetWalk::Active, ..Appearance::default() });
        assert_eq!(model.moveset_order("b1", &walk(&none)), ["b1", "bot", "a1", "a3"]);
    }

    #[test]
    fn projects_walk_project_by_project_to_the_chat_last_in_front() {
        let mut model = projects();
        model.sidebar = Some(sidebar(serde_json::json!({ "view": { "groupBy": "project" }, "projectOrder": ["/p/c", "/p/a", "/p/b"], "archived": ["gone"], "pinned": ["b2"] })));
        // Never in front: each project's first row (its newest, as the sidebar sorts).
        assert_eq!(model.moveset_order("c1", &walk(&none)), ["b2", "c1", "a1", "b1", "r1"]);
        // The chat last in front in each; the chat in front stands for its own project.
        let seen = |c: &Conversation| match c.id.as_str() {
            "a3" => 500.,
            "a2" => 400.,
            _ => 0.,
        };
        assert_eq!(model.moveset_order("c1", &walk(&seen)), ["b2", "c1", "a3", "b1", "r1"]);
        assert_eq!(model.moveset_order("a2", &walk(&seen)), ["b2", "c1", "a2", "b1", "r1"]);
        assert_eq!(beside(&model.moveset_order("a2", &walk(&seen)), Some(&"a2".to_string()), 1.).as_deref(), Some("b1"));
        // Of two as late, the higher row.
        let tie = |c: &Conversation| if c.id == "a2" || c.id == "a3" { 600. } else { 0. };
        assert_eq!(model.moveset_order("c1", &walk(&tie))[2], "a2");
        // A Bot in front stands outside: the first project going right, the last going left.
        let order = model.moveset_order("bot", &walk(&seen));
        assert_eq!((beside(&order, Some(&"bot".to_string()), 1.).as_deref(), beside(&order, Some(&"bot".to_string()), -1.).as_deref()), (Some("b2"), Some("r1")));
        // Past the ends, nothing.
        let order = model.moveset_order("c1", &walk(&seen));
        assert_eq!(beside(&order, Some(&"b2".to_string()), -1.), None);
        assert_eq!(beside(&order, Some(&"r1".to_string()), 1.), None);
    }

    /// Sol's review of 42b70ee8 (`two_quick_forward_steps_should_choose_c`): two quick steps while
    /// the first switch waits, as `Shell::go` makes them (its `go_to` sets the chat it waits for).
    #[test]
    fn two_quick_forward_steps_should_choose_c() {
        let order: Vec<String> = ["A", "B", "C"].map(String::from).to_vec();
        let mut pending: Option<String> = None;
        let mut go = |dir: f32| {
            let next = step(&order, Some(&"A".to_string()), pending.as_ref(), dir);
            if next.is_some() {
                pending = next.clone();
            }
            next
        };
        assert_eq!(go(1.).as_deref(), Some("B"));
        assert_eq!(go(1.).as_deref(), Some("C"));
        // Back while it waits: one step back from the chat coming.
        assert_eq!(go(-1.).as_deref(), Some("B"));
        assert_eq!(go(-1.).as_deref(), Some("A"), "back to the chat in front: the switch is called off");
        // Past the end from the chat coming: nothing, the switch waits on.
        assert_eq!(step(&order, Some(&"A".to_string()), Some(&"C".to_string()), 1.), None);
        // A chat coming that is no longer in the order: from the chat in front.
        assert_eq!(step(&order, Some(&"A".to_string()), Some(&"gone".to_string()), 1.).as_deref(), Some("B"));
        // No switch waiting: from the chat in front, as before.
        assert_eq!(step(&order, Some(&"B".to_string()), None, -1.).as_deref(), Some("A"));
    }

    #[test]
    fn the_panoramica_s_spaces_are_the_active_chats_and_the_new_chats_made() {
        let mut model = projects();
        model.sidebar = Some(sidebar(serde_json::json!({ "view": { "groupBy": "project" }, "archived": ["gone"] })));
        let drafts = ["new:1".to_string(), "new:2".to_string()];
        // Whatever the sidebar shows: Richiede input, In corso (the Bot at work too), Completate,
        // then the drafts.
        assert_eq!(model.spaces(Some("a3"), &drafts), ["b1", "bot", "a1", "a3", "new:1", "new:2"]);
        // A chat in front that is none of them counts as Completata while it is there.
        assert_eq!(model.spaces(Some("c1"), &drafts), ["b1", "bot", "a1", "a3", "c1", "new:1", "new:2"]);
        // A Bot at rest goes first; the new chat's page of ⌘N last.
        assert_eq!(model.spaces(Some("rest"), &[])[0], "rest");
        assert_eq!(model.spaces(Some("new"), &drafts).last().map(String::as_str), Some("new"));
        assert!(is_draft("new") && is_draft("new:3") && !is_draft("newer") && !is_draft("a1"));
        // A paired Computer's chat in front is none of this Mac's: its spaces are the others.
        assert_eq!(model.spaces(None, &drafts), ["b1", "bot", "a1", "a3", "new:1", "new:2"]);
    }

    #[test]
    fn the_walk_is_over_chats_of_every_computer() {
        use crate::front::{ChatKey, Computer, Pin};
        let pin = Pin::new(&"A".repeat(43)).unwrap();
        let here = |id: &str| ChatKey::here(id).unwrap();
        let there = |id: &str| ChatKey::new(Computer::Paired(pin.clone()), id).unwrap();
        // This Mac's walk, then the paired Computer's: the same raw id twice is two steps.
        let row = vec![here("a"), here("x"), there("x"), there("b")];
        assert_eq!(step(&row, Some(&here("x")), None, 1.), Some(there("x")));
        assert_eq!(step(&row, Some(&there("x")), None, -1.), Some(here("x")));
        assert_eq!(step(&row, Some(&there("b")), None, 1.), None, "past the end, the bounce");
        // A chat in front outside the row: between the last and the first.
        assert_eq!(place_in_walk(row.clone(), there("gone"), None), vec![there("b"), there("gone"), here("a")]);
        // In it, where it is; a started chat just after its starter.
        assert_eq!(place_in_walk(row.clone(), there("x"), None), row);
        assert_eq!(place_in_walk(row.clone(), here("kid"), Some(0))[1], here("kid"));
        // No chat in front (a new chat's page): → the first, ← the last.
        assert_eq!(beside(&row, None, 1.), Some(here("a")));
        assert_eq!(beside(&row, None, -1.), Some(there("b")));
    }
}
