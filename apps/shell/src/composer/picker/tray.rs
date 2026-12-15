//! The new chat's tray popovers: «Lavora in» (where the chat runs), «Cerca progetti» (its
//! project), and «Impostazioni aggiuntive» with the project's branches beside it. Each is a
//! state machine of its own, drawn by `PickerView` (tray_view.rs) in a native card; each has
//! the keyboard while it is open: what is typed filters its list, ↑/↓ move, ↵ chooses, Esc
//! closes. Their lists are bounded and scroll: a project with two hundred branches opens a card
//! as tall as one with eight.
//!
//! Nothing here touches Git or the launcher: a choice comes out as a `TrayCommit` and the
//! window applies it (composer/host/events.rs). «Nuovo worktree» in particular only arms the
//! draft: the worktree is made by the core with the first message.
use super::super::keys::{KeyOutcome, PickerKey, step};
use crate::panel::activity::branch_menu::valid_name;
use cadrega_core_client::Pin;
use serde_json::Value;

/// A choice made in one of the tray's popovers.
#[derive(Clone, Debug, PartialEq)]
pub enum TrayCommit {
    /// «Lavora in»: this Mac (none) or a paired Computer.
    Machine(Option<Pin>),
    /// A project, by its folder.
    Project(String),
    /// «Nuovo progetto»: a folder of this Mac's chosen as a project.
    NewProject,
    /// «Lavora senza progetto».
    Projectless,
    /// «Nuovo worktree» switched on or off. Deferred: nothing is made before the first message.
    Worktree(bool),
    /// The project's branches, beside «Impostazioni aggiuntive».
    Branches,
    /// The branch a new worktree starts from. The project's own checkout is not touched.
    Base(String),
    /// The project switched to a branch (`git.checkout`), made first when `create`.
    Checkout { branch: String, create: bool },
}

impl TrayCommit {
    /// Whether the card it was made in goes once it is applied. The worktree's switch stays to
    /// be seen (and its branch chosen); a checkout stays until Git answers, to say a refusal.
    pub fn closes(&self) -> bool {
        match self {
            TrayCommit::Machine(_) | TrayCommit::Project(_) | TrayCommit::NewProject | TrayCommit::Projectless | TrayCommit::Base(_) => true,
            TrayCommit::Worktree(_) | TrayCommit::Branches | TrayCommit::Checkout { .. } => false,
        }
    }
}

/// What is typed, against a row's words: every word typed is in one of them, in any case.
fn found(query: &str, words: &[&str]) -> bool {
    let hay: Vec<String> = words.iter().map(|w| w.to_lowercase()).collect();
    query.split_whitespace().all(|q| {
        let q = q.to_lowercase();
        hay.iter().any(|w| w.contains(&q))
    })
}

/// A key that edits what is typed in a search: whether it did.
fn edit(query: &mut String, key: &PickerKey) -> bool {
    match key {
        PickerKey::Text(t) => query.push_str(t),
        PickerKey::Backspace => {
            query.pop();
        }
        PickerKey::Remove => query.clear(),
        _ => return false,
    }
    true
}

/// The highlight after ↑/↓/Home/End over `n` rows that can all take it, or none for another key.
fn walk(key: &PickerKey, n: usize, from: Option<usize>) -> Option<Option<usize>> {
    let enabled = vec![true; n];
    Some(match key {
        PickerKey::Down => step(&enabled, from, 1, true),
        PickerKey::Up => step(&enabled, from, -1, true),
        PickerKey::Home | PickerKey::PageUp => (n > 0).then_some(0),
        PickerKey::End | PickerKey::PageDown => n.checked_sub(1),
        _ => return None,
    })
}

// ── The cards' numbers ──────────────────────────────────────────────────────────────────

/// A card's corners, its padding, and its search line.
pub const RADIUS: f32 = 16.;
pub const PAD: f32 = 6.;
pub const SEARCH: f32 = 40.;
/// A rule between a card's parts, with the room above and under it.
pub const RULE: f32 = 9.;
/// A row of a list or of a card's foot.
pub const ROW: f32 = 36.;
/// A branch's row with its second line («Non confermati: N file»).
pub const ROW_TWO: f32 = 54.;
/// «Lavora in»'s heading, «Rami», «Impostazioni aggiuntive».
pub const HEADING: f32 = 30.;
/// The most a list shows before it scrolls: seven rows and a part of the eighth, so that it
/// reads as a list that goes on.
pub const MACHINES_MAX: f32 = 228.;
pub const PROJECTS_MAX: f32 = 264.;
pub const BRANCHES_MAX: f32 = 248.;
/// A line of words under a card's rows: a hint, what Git refused.
pub const NOTE_LINE: f32 = 19.;
/// The branches' card: its width, how far it stands from «Impostazioni aggiuntive», and the
/// least room it keeps from the window's edges.
pub const BRANCHES_WIDTH: f32 = 352.;
pub const SIDE_GAP: f32 = 6.;
pub const SIDE_MARGIN: f32 = 12.;
/// How long the pointer rests on «Branch» before its list opens by itself (a pointer only
/// crossing the row on its way to the switch opens nothing).
pub const BRANCHES_DWELL_MS: u64 = 160;

// ── «Lavora in» ──────────────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq)]
pub struct MachineRow {
    /// None: this Mac («Locale»).
    pub pin: Option<Pin>,
    pub name: String,
    pub checked: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct MachineMenuState {
    pub all: Vec<MachineRow>,
    pub query: String,
    pub highlight: Option<usize>,
}

impl MachineMenuState {
    pub fn heading_label() -> &'static str { cadrega_i18n::t("shell.composer.workIn") }
    pub fn empty_label() -> &'static str { cadrega_i18n::t("shell.composer.noComputers") }

    pub fn new(all: Vec<MachineRow>) -> Self {
        let highlight = all.iter().position(|r| r.checked).or((!all.is_empty()).then_some(0));
        MachineMenuState { all, query: String::new(), highlight }
    }

    /// The Computers shown for what is typed.
    pub fn rows(&self) -> Vec<&MachineRow> {
        self.all.iter().filter(|r| found(&self.query, &[&r.name])).collect()
    }

    pub fn choose(&self, i: usize) -> KeyOutcome<TrayCommit> {
        match self.rows().get(i) {
            // Where it runs already: nothing to switch.
            Some(row) if row.checked => KeyOutcome::Close,
            Some(row) => KeyOutcome::Commit(TrayCommit::Machine(row.pin.clone())),
            None => KeyOutcome::Handled,
        }
    }

    pub fn handle_key(&mut self, key: &PickerKey) -> KeyOutcome<TrayCommit> {
        if edit(&mut self.query, key) {
            self.highlight = (!self.rows().is_empty()).then_some(0);
            return KeyOutcome::Handled;
        }
        if let Some(next) = walk(key, self.rows().len(), self.highlight) {
            self.highlight = next;
            return KeyOutcome::Handled;
        }
        match key {
            PickerKey::Escape => KeyOutcome::Close,
            PickerKey::Enter => self.highlight.map_or(KeyOutcome::Handled, |i| self.choose(i)),
            _ => KeyOutcome::Handled,
        }
    }

    pub fn list_height(&self) -> f32 {
        (self.rows().len().max(1) as f32 * ROW).min(MACHINES_MAX)
    }

    pub fn height(&self) -> f32 {
        2. * PAD + HEADING + self.list_height()
    }
}

// ── «Cerca progetti» ─────────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq)]
pub struct ProjectRow {
    pub cwd: String,
    pub name: String,
    /// Where its folder is, the home folder as «~»: what tells two projects of one name apart.
    pub place: String,
    pub pinned: bool,
}

/// What the highlight can be on: a project of the list, or one of the foot's two.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ProjectTarget {
    Row(usize),
    New,
    Projectless,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ProjectMenuState {
    /// Every project offered, in the order they are listed: the pinned first, then the most used.
    pub all: Vec<ProjectRow>,
    /// The folder of the project chosen now, if one is.
    pub current: Option<String>,
    /// The chat has no project now: «Lavora senza progetto» is checked.
    pub projectless: bool,
    /// «Nuovo progetto» is offered: a folder of this Mac's.
    pub can_add: bool,
    pub query: String,
    pub highlight: Option<usize>,
}

impl ProjectMenuState {
    pub fn search_label() -> &'static str { cadrega_i18n::t("shell.composer.searchProjects") }
    pub fn empty_label() -> &'static str { cadrega_i18n::t("shell.composer.noProject") }
    pub fn new_label() -> &'static str { cadrega_i18n::t("shell.composer.newProject") }
    pub fn projectless_label() -> &'static str { cadrega_i18n::t("shell.composer.workWithoutAProject") }

    pub fn new(all: Vec<ProjectRow>, current: Option<String>, projectless: bool, can_add: bool) -> Self {
        let mut s = ProjectMenuState { all, current, projectless, can_add, query: String::new(), highlight: None };
        // The project chosen, in sight as the list opens; else the first.
        let chosen = s.current.as_ref().and_then(|cwd| s.all.iter().position(|r| &r.cwd == cwd));
        s.highlight = chosen.or((!s.all.is_empty()).then_some(0));
        s
    }

    /// The projects shown for what is typed, each by its place in `all`.
    pub fn rows(&self) -> Vec<usize> {
        (0..self.all.len()).filter(|i| found(&self.query, &[&self.all[*i].name, &self.all[*i].place])).collect()
    }

    /// The foot, which never scrolls away: «Nuovo progetto» on this Mac, «Lavora senza progetto».
    pub fn foot(&self) -> Vec<ProjectTarget> {
        let mut foot = Vec::new();
        if self.can_add {
            foot.push(ProjectTarget::New);
        }
        foot.push(ProjectTarget::Projectless);
        foot
    }

    /// Everything the highlight walks: the rows shown, then the foot.
    pub fn targets(&self) -> Vec<ProjectTarget> {
        self.rows().into_iter().map(ProjectTarget::Row).chain(self.foot()).collect()
    }

    /// The row of the list the highlight is on (not the foot's), to keep it in sight.
    pub fn highlighted_row(&self) -> Option<usize> {
        self.highlight.filter(|i| *i < self.rows().len())
    }

    pub fn choose(&self, i: usize) -> KeyOutcome<TrayCommit> {
        match self.targets().get(i) {
            Some(ProjectTarget::Row(row)) => {
                let cwd = &self.all[*row].cwd;
                if self.current.as_ref() == Some(cwd) { KeyOutcome::Close } else { KeyOutcome::Commit(TrayCommit::Project(cwd.clone())) }
            }
            Some(ProjectTarget::New) => KeyOutcome::Commit(TrayCommit::NewProject),
            Some(ProjectTarget::Projectless) if self.projectless => KeyOutcome::Close,
            Some(ProjectTarget::Projectless) => KeyOutcome::Commit(TrayCommit::Projectless),
            None => KeyOutcome::Handled,
        }
    }

    pub fn handle_key(&mut self, key: &PickerKey) -> KeyOutcome<TrayCommit> {
        if edit(&mut self.query, key) {
            // The first project found; with none, ↵ chooses nothing and ↓ goes to the foot.
            self.highlight = (!self.rows().is_empty()).then_some(0);
            return KeyOutcome::Handled;
        }
        if let Some(next) = walk(key, self.targets().len(), self.highlight) {
            self.highlight = next;
            return KeyOutcome::Handled;
        }
        match key {
            PickerKey::Escape => KeyOutcome::Close,
            PickerKey::Enter => self.highlight.map_or(KeyOutcome::Handled, |i| self.choose(i)),
            _ => KeyOutcome::Handled,
        }
    }

    pub fn list_height(&self) -> f32 {
        (self.rows().len().max(1) as f32 * ROW).min(PROJECTS_MAX)
    }

    pub fn height(&self) -> f32 {
        2. * PAD + SEARCH + RULE + self.list_height() + RULE + self.foot().len() as f32 * ROW
    }
}

// ── What Git says of the project's folder ───────────────────────────────────────────────

/// `git.branches`' answer (`GitBranches`): the branch checked out, every local branch in the
/// core's order, and how many files have changes not committed.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Branches {
    pub current: Option<String>,
    pub all: Vec<String>,
    pub dirty: u64,
}

impl Branches {
    /// None for a folder that is no repository (the core answers `null`).
    pub fn from_answer(value: &Value) -> Option<Self> {
        if !value.is_object() {
            return None;
        }
        let current = value["current"].as_str().filter(|c| !c.is_empty()).map(str::to_owned);
        let all = value["branches"].as_array().map(|list| list.iter().filter_map(|b| b.as_str().map(str::to_owned)).collect()).unwrap_or_default();
        // `dirtyFiles` is left out when nothing is uncommitted, or the count could not be had.
        Some(Branches { current, all, dirty: value["dirtyFiles"].as_u64().unwrap_or(0) })
    }
}

/// The project's folder as Git knows it, once asked.
#[derive(Clone, Debug, PartialEq)]
pub enum GitFacts {
    /// Asked, not answered yet.
    Loading,
    /// The folder is not a repository: no worktree, no branches.
    NotGit,
    /// The core could not be asked.
    Unavailable,
    Ready(Branches),
}

impl GitFacts {
    pub fn of(answer: Result<Value, String>) -> Self {
        match answer {
            Ok(value) => Branches::from_answer(&value).map_or(GitFacts::NotGit, GitFacts::Ready),
            Err(_) => GitFacts::Unavailable,
        }
    }

    pub fn branches(&self) -> Option<&Branches> {
        match self {
            GitFacts::Ready(b) => Some(b),
            _ => None,
        }
    }
}

// ── «Impostazioni aggiuntive» ────────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MoreRow {
    Worktree,
    Branch,
}

#[derive(Clone, Debug, PartialEq)]
pub struct MoreMenuState {
    /// The project, by its name and its folder.
    pub project: String,
    pub cwd: String,
    pub git: GitFacts,
    /// «Nuovo worktree» is on for this draft, and the branch it starts from if one was chosen.
    pub worktree: bool,
    pub base: Option<String>,
    pub focus: Option<MoreRow>,
    /// The branches' list is open beside the card.
    pub branches_open: bool,
}

impl MoreMenuState {
    pub fn heading_label() -> &'static str { cadrega_i18n::t("shell.composer.moreSettings") }
    pub fn worktree_label() -> &'static str { cadrega_i18n::t("shell.composer.newWorktree") }
    #[cfg(test)]
    pub const WORKTREE_HINT: &'static str = "Creato all'invio del primo messaggio";
    pub fn worktree_hint_label() -> &'static str { cadrega_i18n::t("shell.composer.createdWhenYouSendYour") }
    pub fn branch_label() -> &'static str { cadrega_i18n::t("shell.composer.branch") }
    pub fn not_git_label() -> &'static str { cadrega_i18n::t("shell.composer.thisFolderIsntAGit") }
    pub fn unavailable_label() -> &'static str { cadrega_i18n::t("shell.composer.cantReadBranchesRightNow") }

    pub fn new(project: String, cwd: String, worktree: bool, base: Option<String>) -> Self {
        MoreMenuState { project, cwd, git: GitFacts::Loading, worktree, base, focus: None, branches_open: false }
    }

    /// Its two rows can be used: the folder is a repository, and Git has said its branches.
    pub fn usable(&self) -> bool {
        matches!(self.git, GitFacts::Ready(_))
    }

    /// What stands in the rows' place when they cannot be used.
    pub fn refusal(&self) -> Option<&'static str> {
        match self.git {
            GitFacts::NotGit => Some(Self::not_git_label()),
            GitFacts::Unavailable => Some(Self::unavailable_label()),
            _ => None,
        }
    }

    /// The branch «Branch» names: the one a new worktree starts from when one is armed (the
    /// project's own until another is chosen), else the project's.
    pub fn branch(&self) -> Option<&str> {
        let current = self.git.branches().and_then(|b| b.current.as_deref());
        if self.worktree { self.base.as_deref().or(current) } else { current }
    }

    /// The switch pressed. Off, the branch chosen for it goes with it.
    pub fn toggle(&mut self) -> KeyOutcome<TrayCommit> {
        if !self.usable() {
            return KeyOutcome::Handled;
        }
        self.worktree = !self.worktree;
        if !self.worktree {
            self.base = None;
        }
        KeyOutcome::Commit(TrayCommit::Worktree(self.worktree))
    }

    /// «Branch» pressed, or rested on.
    pub fn branches(&mut self) -> KeyOutcome<TrayCommit> {
        if !self.usable() {
            return KeyOutcome::Handled;
        }
        self.focus = Some(MoreRow::Branch);
        KeyOutcome::Commit(TrayCommit::Branches)
    }

    pub fn handle_key(&mut self, key: &PickerKey) -> KeyOutcome<TrayCommit> {
        match key {
            PickerKey::Escape => KeyOutcome::Close,
            PickerKey::Down | PickerKey::Tab if self.usable() => {
                self.focus = Some(if self.focus == Some(MoreRow::Worktree) { MoreRow::Branch } else { MoreRow::Worktree });
                KeyOutcome::Handled
            }
            PickerKey::Up | PickerKey::BackTab if self.usable() => {
                self.focus = Some(if self.focus == Some(MoreRow::Branch) { MoreRow::Worktree } else { MoreRow::Branch });
                KeyOutcome::Handled
            }
            PickerKey::Enter => match self.focus {
                Some(MoreRow::Worktree) => self.toggle(),
                Some(MoreRow::Branch) => self.branches(),
                None => KeyOutcome::Handled,
            },
            PickerKey::Text(t) if t == " " && self.focus == Some(MoreRow::Worktree) => self.toggle(),
            PickerKey::Right if self.focus == Some(MoreRow::Branch) => self.branches(),
            _ => KeyOutcome::Handled,
        }
    }

    pub fn height(&self) -> f32 {
        let body = if self.refusal().is_some() { ROW } else { 2. * ROW + if self.worktree { NOTE_LINE + 3. } else { 0. } };
        2. * PAD + HEADING + body
    }
}

// ── The project's branches ───────────────────────────────────────────────────────────────

/// The foot of the branches' card.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BranchFoot {
    /// «Crea il nuovo ramo ed eseguine il checkout…»: the search line becomes the new name's.
    NewBranch,
    /// «Crea «name» ed eseguine il checkout»: a name Git takes that no branch has.
    Create(String),
    /// Words only: nothing to press.
    Hint(&'static str),
}

#[derive(Clone, Debug, PartialEq)]
pub struct BranchMenuState {
    pub project: String,
    pub cwd: String,
    pub branches: Branches,
    /// A worktree is armed: a branch chosen is where it starts from, never a checkout.
    pub worktree: bool,
    pub base: Option<String>,
    pub query: String,
    /// The search line takes the name of a new branch.
    pub creating: bool,
    /// The rows shown, then the foot when it can be pressed.
    pub highlight: Option<usize>,
    /// A checkout is on its way: nothing else is chosen meanwhile.
    pub busy: bool,
    /// What Git refused last, said in the card.
    pub error: Option<String>,
}

impl BranchMenuState {
    pub fn heading_label() -> &'static str { cadrega_i18n::t("shell.composer.branches") }
    pub fn empty_label() -> &'static str { cadrega_i18n::t("shell.composer.noBranches") }
    pub fn new_label() -> &'static str { cadrega_i18n::t("shell.composer.createAndCheckOutA") }
    pub fn new_name_label() -> &'static str { cadrega_i18n::t("shell.composer.newBranchName") }
    #[cfg(test)]
    pub const BASE_HINT: &'static str = "Ramo di partenza per il nuovo worktree";
    pub fn base_hint_label() -> &'static str { cadrega_i18n::t("shell.composer.baseBranchForTheNew") }
    #[cfg(test)]
    pub const NAME_HINT: &'static str = "Scrivi il nome del nuovo ramo · Esc annulla";
    pub fn name_hint_label() -> &'static str { cadrega_i18n::t("shell.composer.enterABranchNameEsc") }
    #[cfg(test)]
    pub const NAME_TAKEN: &'static str = "Esiste già un ramo con questo nome";
    pub fn name_taken_label() -> &'static str { cadrega_i18n::t("shell.composer.aBranchWithThisName") }
    #[cfg(test)]
    pub const NAME_INVALID: &'static str = "Git non accetta questo nome per un ramo";
    pub fn name_invalid_label() -> &'static str { cadrega_i18n::t("shell.composer.gitDoesntAllowThisBranch") }

    pub fn new(more: &MoreMenuState) -> Option<Self> {
        let branches = more.git.branches()?.clone();
        let mut s = BranchMenuState {
            project: more.project.clone(),
            cwd: more.cwd.clone(),
            branches,
            worktree: more.worktree,
            base: more.base.clone(),
            query: String::new(),
            creating: false,
            highlight: None,
            busy: false,
            error: None,
        };
        // The branch in use, in sight as the list opens.
        s.highlight = s.checked().and_then(|name| s.branches.all.iter().position(|b| b == name)).or((!s.branches.all.is_empty()).then_some(0));
        Some(s)
    }

    /// «Cerca nei rami di <progetto>».
    pub fn search_words(&self) -> String {
        if self.creating { Self::new_name_label().into() } else { cadrega_i18n::tf("shell.composer.searchBranchesIn", &[("value", &(self.project).to_string())]) }
    }

    /// The branches shown for what is typed, in the core's order.
    pub fn rows(&self) -> Vec<&str> {
        let needle = self.query.trim().to_lowercase();
        self.branches.all.iter().filter(|b| needle.is_empty() || b.to_lowercase().contains(&needle)).map(String::as_str).collect()
    }

    /// The branch checked: where the worktree starts from when one is armed, else the project's.
    pub fn checked(&self) -> Option<&str> {
        let current = self.branches.current.as_deref();
        if self.worktree { self.base.as_deref().or(current) } else { current }
    }

    /// «Non confermati: N file», under the project's own branch while its checkout is what a
    /// switch would touch (not with a worktree armed: that leaves the checkout as it is).
    pub fn dirty_words(&self, name: &str) -> Option<String> {
        (!self.worktree && self.branches.dirty > 0 && self.branches.current.as_deref() == Some(name)).then(|| cadrega_i18n::tf("shell.composer.uncommittedFiles", &[("value", &(self.branches.dirty).to_string())]))
    }

    /// The name typed, when Git takes it for a new branch and no branch has it.
    fn new_name(&self) -> Option<String> {
        let typed = self.query.trim();
        (valid_name(typed) && !self.branches.all.iter().any(|b| b == typed)).then(|| typed.to_string())
    }

    pub fn foot(&self) -> BranchFoot {
        if self.worktree {
            return BranchFoot::Hint(Self::base_hint_label());
        }
        let typed = self.query.trim();
        match self.new_name() {
            Some(name) => BranchFoot::Create(name),
            None if !self.creating => BranchFoot::NewBranch,
            None if typed.is_empty() => BranchFoot::Hint(Self::name_hint_label()),
            None if self.branches.all.iter().any(|b| b == typed) => BranchFoot::Hint(Self::name_taken_label()),
            None => BranchFoot::Hint(Self::name_invalid_label()),
        }
    }

    pub fn foot_label(&self) -> String {
        match self.foot() {
            BranchFoot::NewBranch => Self::new_label().into(),
            BranchFoot::Create(name) => cadrega_i18n::tf("shell.composer.createAndCheckOut", &[("name", &(name).to_string())]),
            BranchFoot::Hint(words) => words.into(),
        }
    }

    fn foot_pressable(&self) -> bool {
        !matches!(self.foot(), BranchFoot::Hint(_))
    }

    /// The highlight's place on the foot.
    pub fn foot_index(&self) -> Option<usize> {
        self.foot_pressable().then(|| self.rows().len())
    }

    /// The row of the list the highlight is on (not the foot), to keep it in sight.
    pub fn highlighted_row(&self) -> Option<usize> {
        self.highlight.filter(|i| *i < self.rows().len())
    }

    /// A row's height: two lines for the branch that says its uncommitted files.
    pub fn row_height(&self, name: &str) -> f32 {
        if self.dirty_words(name).is_some() { ROW_TWO } else { ROW }
    }

    /// The highlight once what is typed changed: the first branch found, else the foot; naming
    /// a new branch, the foot alone (↵ there never switches to a branch that exists).
    fn typed(&mut self) {
        self.error = None;
        let rows = self.rows().len();
        self.highlight = if self.creating || rows == 0 { self.foot_index() } else { Some(0) };
    }

    /// A row or the foot pressed, or chosen with ↵.
    pub fn activate(&mut self, i: usize) -> KeyOutcome<TrayCommit> {
        if self.busy {
            return KeyOutcome::Handled;
        }
        let rows = self.rows();
        if let Some(name) = rows.get(i).map(|n| n.to_string()) {
            if self.worktree {
                self.base = Some(name.clone());
                return KeyOutcome::Commit(TrayCommit::Base(name));
            }
            // The branch it is on already: nothing to switch.
            if self.branches.current.as_deref() == Some(name.as_str()) {
                return KeyOutcome::Close;
            }
            self.busy = true;
            self.error = None;
            return KeyOutcome::Commit(TrayCommit::Checkout { branch: name, create: false });
        }
        if Some(i) != self.foot_index() {
            return KeyOutcome::Handled;
        }
        match self.foot() {
            BranchFoot::NewBranch => {
                self.creating = true;
                self.query.clear();
                self.typed();
                KeyOutcome::Handled
            }
            BranchFoot::Create(name) => {
                self.busy = true;
                self.error = None;
                KeyOutcome::Commit(TrayCommit::Checkout { branch: name, create: true })
            }
            BranchFoot::Hint(_) => KeyOutcome::Handled,
        }
    }

    pub fn handle_key(&mut self, key: &PickerKey) -> KeyOutcome<TrayCommit> {
        if *key == PickerKey::Escape {
            // Out of the new branch's name first, then out of the list.
            if self.creating && !self.busy {
                self.creating = false;
                self.query.clear();
                self.typed();
                self.highlight = self.checked().and_then(|name| self.rows().iter().position(|b| *b == name)).or(self.highlight);
                return KeyOutcome::Handled;
            }
            return KeyOutcome::Close;
        }
        if self.busy {
            return KeyOutcome::Handled;
        }
        if edit(&mut self.query, key) {
            self.typed();
            return KeyOutcome::Handled;
        }
        if self.creating {
            return match key {
                PickerKey::Enter => self.foot_index().map_or(KeyOutcome::Handled, |i| self.activate(i)),
                _ => KeyOutcome::Handled,
            };
        }
        let targets = self.rows().len() + usize::from(self.foot_pressable());
        if let Some(next) = walk(key, targets, self.highlight) {
            self.highlight = next;
            return KeyOutcome::Handled;
        }
        match key {
            PickerKey::Enter => self.highlight.map_or(KeyOutcome::Handled, |i| self.activate(i)),
            // Back to «Impostazioni aggiuntive», as a submenu goes.
            PickerKey::Left if self.query.is_empty() => KeyOutcome::Close,
            _ => KeyOutcome::Handled,
        }
    }

    /// Git refused the checkout: said here, and the list is usable again.
    pub fn refused(&mut self, error: &str) {
        self.busy = false;
        self.error = Some(crate::panel::activity::branch_menu::refusal(error));
    }

    /// The folder's branches read again (a worktree armed or put away, a switch made elsewhere).
    pub fn sync(&mut self, more: &MoreMenuState) {
        if let Some(branches) = more.git.branches() {
            self.branches = branches.clone();
        }
        let changed = self.worktree != more.worktree;
        self.worktree = more.worktree;
        self.base = more.base.clone();
        if changed {
            // Naming a new branch is the checkout's: a worktree armed takes the list back.
            self.creating = false;
            self.error = None;
        }
        let targets = self.rows().len() + usize::from(self.foot_pressable());
        self.highlight = self.highlight.filter(|i| *i < targets);
    }

    pub fn list_height(&self) -> f32 {
        let rows: f32 = self.rows().iter().map(|name| self.row_height(name)).sum();
        rows.max(ROW).min(BRANCHES_MAX)
    }

    /// The lines Git's refusal takes in the card (two at most: `refusal` keeps it short).
    pub fn error_height(&self) -> f32 {
        match &self.error {
            Some(e) => 8. + NOTE_LINE * if e.chars().count() > 46 { 2. } else { 1. },
            None => 0.,
        }
    }

    pub fn height(&self) -> f32 {
        2. * PAD + SEARCH + HEADING + self.list_height() + self.error_height() + RULE + ROW
    }
}

/// Where the branches' card stands beside «Impostazioni aggiuntive» (`card`, in the window): on
/// its right, on its left when the window has no room there, its foot level with the card's,
/// held inside the window. Whether it is on the left.
pub fn branches_place(card: crate::motion::Rect, height: f32, viewport: (f32, f32)) -> (crate::motion::Rect, bool) {
    let width = BRANCHES_WIDTH.min((viewport.0 - 2. * SIDE_MARGIN).max(220.));
    let height = height.min((viewport.1 - 2. * SIDE_MARGIN).max(ROW));
    let right = card.x + card.w + SIDE_GAP;
    let beside = card.x - SIDE_GAP - width;
    let left = right + width + SIDE_MARGIN > viewport.0 && beside >= SIDE_MARGIN;
    let x = if left { beside } else { right };
    let x = x.min(viewport.0 - width - SIDE_MARGIN).max(SIDE_MARGIN);
    let y = (card.y + card.h - height).min(viewport.1 - height - SIDE_MARGIN).max(SIDE_MARGIN);
    (crate::motion::Rect { x: x.round(), y: y.round(), w: width, h: height }, left)
}

/// The shadow's room round the branches' window (`popover::CARD_PAD`), no wider than the gap on
/// the side that faces «Impostazioni aggiuntive»: its window never lies over that card's rows.
pub fn branches_pad(left: bool) -> [f32; 4] {
    let mut pad = crate::popover::CARD_PAD;
    pad[if left { 2 } else { 0 }] = SIDE_GAP;
    pad
}
