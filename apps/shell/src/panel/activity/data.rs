//! What our Riepilogo shows of a chat (ActivityPanel.tsx `ActivityCard` and its sections), as
//! plain data: the chat's record and the window's own records (its pull requests, its started
//! chats) joined with what the core says while the card shows (`Facts`: the folder's branch,
//! the chat's terminals and servers, its agents, its pictures, its widgets, the installed
//! apps' rows). Nothing here draws or asks: `card.rs` draws it, `activity.rs` asks.
use cadrega_core_client::{Conversation, RunState, WorkLink, WorkMilestone};
use cadrega_sidebar::{ChatPullRequest, basename};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

/// What the core said for the chat the card is for, each answer kept until the next.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Facts {
    /// The chat they were read for.
    pub chat: String,
    /// `environment.list`: the chat's terminals and listening processes; none before an answer.
    pub environment: Option<Vec<Value>>,
    /// `git.summary` of the chat's folder; the inner none for a folder outside Git.
    pub git: Option<Option<Value>>,
    /// `executions.list`: the chat's agents and background work.
    pub executions: Option<Vec<Value>>,
    /// Display only, while this chat's delegation watch is suspended or resuming.
    pub jobs: crate::remote_tab::jobs::Summary,
    /// `media.list`: the chat's pictures, the latest first.
    pub media: Option<Vec<Value>>,
    /// `widgets.list` of the chat: its widgets, the latest first.
    pub widgets: Option<Vec<Value>>,
    /// `apps.activity`: the installed apps' sections.
    pub apps: Vec<Value>,
    /// The processes asked to stop from here, until the core says they are stopping or gone.
    pub stopping: BTreeSet<String>,
    /// What a server's «Apri» was told when it could not open, by its resource.
    pub said: std::collections::BTreeMap<String, String>,
}

impl Facts {
    /// The card can show: the folder's branch and the chat's environment have been answered
    /// (ActivityCard's `ready`), so it comes at its height and not in pieces.
    pub fn ready(&self) -> bool {
        self.environment.is_some() && self.git.is_some()
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Branch {
    pub name: String,
    pub additions: u64,
    pub deletions: u64,
    /// Some new files were too many or too large to count.
    pub partial: bool,
    /// The files with uncommitted changes (`git.summary`'s `files`): none, the folder is clean.
    pub files: u64,
    /// Commits ahead of and behind its upstream (`git.summary`'s `ahead`, `behind`), 0 while the
    /// core does not say them: the row shows «↑N» «↓M» only when they are more than none.
    pub ahead: u64,
    pub behind: u64,
}

impl Branch {
    /// Nothing uncommitted: the branch row says «pulito» instead of «+0 −0».
    pub fn clean(&self) -> bool {
        self.files == 0 && self.additions == 0 && self.deletions == 0 && !self.partial
    }
}

/// The uncommitted lines as the branch row says them: whole numbers, never shortened («+514786»,
/// the owner's word of 8 December), the deleted ones after the true minus sign (U+2212) so both
/// figures have the same width in tabular numerals.
pub fn diff_words(additions: u64, deletions: u64) -> (String, String) {
    (format!("+{additions}"), format!("\u{2212}{deletions}"))
}

/// Where the chat's folder stands with Git, as the card says it under the project.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Git {
    /// Not read yet, or a repository (its branch row says the rest).
    Known,
    /// A folder the core reads but no Git repository: «Cartella senza Git».
    NoRepository,
    /// A chat with no project: no folder, no Git, no project menu.
    NoProject,
}

/// The chat as a fork (docs/forks.md): whether it is one, the chat it was made from by its id and
/// title while the window still has it (a row that opens it), and how many forks were made from
/// this one.
#[derive(Clone, Debug, PartialEq)]
pub struct Fork {
    pub of: bool,
    pub parent: Option<(String, String)>,
    pub forks: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Pr {
    pub title: String,
    pub url: String,
    pub tip: String,
    pub pending: bool,
    pub item: ChatPullRequest,
    /// Where it stands, in words beside its title (the glyph's colour says it too): «bozza»,
    /// «check in corso», «check falliti», «conflitti», «pronta», «unita», «chiusa»; none while
    /// it is plainly open or not read from GitHub yet.
    pub state: Option<&'static str>,
    /// The state is one to act on (failed checks, conflicts).
    pub alarm: bool,
}

/// A pull request's state in the card's words (pull_requests.rs `pull_request_visual`, with
/// conflicts told apart from failed checks), and whether it is one to act on.
pub fn pr_state(item: &ChatPullRequest) -> (Option<&'static str>, bool) {
    use cadrega_sidebar::{PullRequestChecks, PullRequestVisual, pull_request_visual};
    if item.pending {
        return (None, false);
    }
    let p = &item.pull_request;
    match pull_request_visual(p) {
        PullRequestVisual::Open => (None, false),
        PullRequestVisual::Draft => (Some(cadrega_i18n::t("shell.panel.draft")), false),
        PullRequestVisual::Merged => (Some(cadrega_i18n::t("shell.panel.merged")), false),
        PullRequestVisual::Closed => (Some(cadrega_i18n::t("shell.panel.closed")), false),
        PullRequestVisual::Ready => (Some(cadrega_i18n::t("shell.panel.ready")), false),
        PullRequestVisual::Successful => (Some(cadrega_i18n::t("shell.panel.checksPassed")), false),
        PullRequestVisual::InProgress if p.checks == Some(Some(PullRequestChecks::Pending)) => (Some(cadrega_i18n::t("shell.panel.checksRunning")), false),
        PullRequestVisual::InProgress => (None, false),
        PullRequestVisual::Failing if p.mergeable.as_deref() == Some("conflicting") => (Some(cadrega_i18n::t("shell.panel.conflicts")), true),
        PullRequestVisual::Failing => (Some(cadrega_i18n::t("shell.panel.checksFailed")), true),
    }
}

/// A step's state as its mark draws it (PlanMark.tsx).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mark {
    Pending,
    Running,
    Completed,
    Failed,
}

impl Mark {
    pub fn icon(self) -> &'static str {
        match self {
            Mark::Pending => "planPending",
            Mark::Running => "planRunning",
            Mark::Completed => "planDone",
            Mark::Failed => "planFailed",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Step {
    pub text: String,
    pub mark: Mark,
}

/// The turn plan docked in the Riepilogo (PlanSection.tsx `planView`).
#[derive(Clone, Debug, PartialEq)]
pub struct Plan {
    /// «2 di 5», «fermo a 3 di 5», «in attesa · 2 di 5».
    pub head: String,
    /// Its run is open.
    pub open: bool,
    /// The step at work shimmers: its run is open and does not rest.
    pub moving: bool,
    pub steps: Vec<Step>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tone {
    Running,
    Waiting,
    Completed,
    Failed,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Badge {
    pub label: String,
    pub tone: Tone,
    /// The started chat it opens beside this one, when it stands for one.
    pub chat: Option<String>,
    pub title: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Milestone {
    pub title: String,
    pub note: Option<String>,
    pub mark: Mark,
    pub done: bool,
    pub badge: Option<Badge>,
}

/// The chat's durable objectives (activity/data.ts `workOf`).
#[derive(Clone, Debug, PartialEq)]
pub struct Work {
    pub head: String,
    pub goal: String,
    pub milestones: Vec<Milestone>,
    pub decisions: Vec<String>,
}

impl Work {
    /// Every milestone done: the section rests folded until the person opens it.
    pub fn finished(&self) -> bool {
        !self.milestones.is_empty() && self.milestones.iter().all(|m| m.done)
    }
}

/// A milestone's state in one word, for its row's tooltip (its mark says it at rest): its
/// Orchestra badge's when it has one, else its own status («in corso», «fermo»); none for one
/// still to start or done.
pub fn milestone_word(m: &Milestone) -> Option<(String, Tone)> {
    if let Some(badge) = &m.badge {
        return Some((badge.label.clone(), badge.tone));
    }
    match m.mark {
        Mark::Running => Some((cadrega_i18n::t("shell.panel.inProgress").into(), Tone::Running)),
        Mark::Failed => Some((cadrega_i18n::t("shell.panel.stopped").into(), Tone::Failed)),
        _ => None,
    }
}

/// How a routine's last run went, for its dot (words.ts `RUN_TONE`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dot {
    Idle,
    Wait,
    Ok,
    Warn,
    Bad,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Routine {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub dot: Dot,
    /// «oggi 9:00», or «Sospesa».
    pub words: String,
    /// How its last run went, in words after them: «in corso», «riuscita», «non riuscita»,
    /// «saltata»; none before a first run, silent, or while it is suspended.
    pub outcome: Option<&'static str>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Server {
    pub id: String,
    pub title: String,
    /// «Avviato da un terminale · da 12 min».
    pub words: String,
    pub ports: Vec<u64>,
    pub said: Option<String>,
    /// Asked to stop from here, or stopping as the core says: its stop is gone from its row.
    pub stopping: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Process {
    pub id: String,
    pub title: String,
    /// «2,1 GB · 12 %», and whether it is past its bounds.
    pub usage: Option<String>,
    pub heavy: bool,
    /// Its terminal, which its row opens.
    pub terminal: Option<String>,
    pub stopping: bool,
    pub tip: String,
}

/// The same execution identity and optional account palette used by the transcript.
#[derive(Clone, Debug, PartialEq)]
pub struct AgentFace {
    pub id: String,
    pub provider: String,
    pub tones: Option<std::sync::Arc<crate::timeline::worklog::tint::Tones>>,
}

/// The chat's subagents in one row (ActivityCard's «Subagenti»).
#[derive(Clone, Debug, PartialEq)]
pub struct Agents {
    /// Up to five running agents, or the latest completed ones when all have finished.
    pub faces: Vec<AgentFace>,
    pub running: usize,
    pub finished: usize,
    /// The chat says nothing, or waits for the person: its agents' marks stand still.
    pub rests: bool,
}

/// One chat its agent started, in the tree's order (sidebar/orchestra.rs `Line`). Its row says
/// where it stands without a word: its mark breathes while it works, dims once done; its title
/// is red when it ended badly; its words are its tooltip.
#[derive(Clone, Debug, PartialEq)]
pub struct Started {
    pub id: String,
    pub title: String,
    pub provider: &'static str,
    pub word: String,
    pub depth: usize,
    /// It asks the person, or ended badly.
    pub amber: bool,
    pub red: bool,
    /// At work: its turn, its wait for a place, its hold on the chats it started.
    pub working: bool,
    /// Ended well.
    pub done: bool,
    /// What its stop names, as its row is drawn (`orchestra.stop`'s `subject`): none while
    /// nothing of it is at work.
    pub stop: Option<Value>,
    /// The account it runs on (its instance id), for its colour.
    pub instance: Option<String>,
}

/// A started chat's stop subject now (contracts' continuity.ts `childStopSubjectOf`): its turn at
/// work, else its wait for a place, else its hold on its own chats; none when nothing of it is at
/// work. The core checks it before any effect and stops nothing that changed since.
pub fn stop_subject(c: &Conversation) -> Option<Value> {
    let link = c.orchestra.as_ref()?;
    let some = |v: &Option<Value>| v.as_ref().filter(|v| !v.is_null()).cloned();
    // Each value sent back as the core published it (the core compares them as JSON).
    let field = |v: &Value, key: &str, number: bool| v.get(key).filter(|x| if number { x.is_number() } else { x.as_str().is_some_and(|s| !s.is_empty()) }).cloned();
    if let Some(live) = some(&link.live) {
        return Some(serde_json::json!({ "kind": "run", "parent": link.parent, "runId": field(&live, "runId", false)? }));
    }
    if let Some(pending) = some(&link.pending) {
        return Some(serde_json::json!({ "kind": "queued", "parent": link.parent, "since": field(&pending, "at", true)? }));
    }
    if let Some(held) = some(&link.held) {
        return Some(serde_json::json!({ "kind": "held", "parent": link.parent, "turnId": field(&held, "turnId", false)? }));
    }
    None
}

/// Orchestra in the card: its chats as rows of its section; the counts the sidebar heads with,
/// for the title's tooltip.
#[derive(Clone, Debug, PartialEq)]
pub struct Orchestra {
    pub counts: String,
    pub chats: Vec<Started>,
}

/// The latest pictures of the chat, the fourth place counting the rest (MediaSection.tsx).
/// The card draws them in «Artefatti»; the shell reads the pictures of these places
/// (`activity.rs` `summary_tiles`), which hold every picture «Artefatti» can show.
#[derive(Clone, Debug, PartialEq)]
pub struct Strip {
    pub count: usize,
    /// The attachments in the strip's places, four at most.
    pub ids: Vec<String>,
}

/// One thing the chat made or was given, in «Artefatti».
#[derive(Clone, Debug, PartialEq)]
pub enum Artifact {
    /// A picture: its attachment, and its place among the chat's pictures (the image viewer's).
    Picture { id: String, index: usize },
    /// A widget: its place among the chat's widgets (the widget viewer's), and its title.
    Widget { index: usize, title: String },
}

/// «Artefatti»: the chat's pictures and widgets together, the latest first; four places, the
/// fourth counting the rest.
#[derive(Clone, Debug, PartialEq)]
pub struct Artifacts {
    pub count: usize,
    pub items: Vec<Artifact>,
    /// What «Visualizza tutto» opens: the Media tab while there are pictures, else Widget.
    pub tool: &'static str,
}

#[derive(Clone, Debug, PartialEq)]
pub struct AppRow {
    pub label: String,
    pub detail: Option<String>,
    pub warn: bool,
    pub url: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct App {
    pub title: String,
    pub note: Option<String>,
    pub rows: Vec<AppRow>,
}

/// Everything the card shows of one chat, top to bottom.
#[derive(Clone, Debug, PartialEq)]
pub struct Card {
    pub chat: String,
    pub cwd: String,
    pub project: String,
    pub branch: Option<Branch>,
    pub git: Git,
    pub fork: Option<Fork>,
    /// The pull requests of the branch the folder is on, under that branch; the others in
    /// their own section.
    pub branch_prs: Vec<Pr>,
    pub other_prs: Vec<Pr>,
    pub plan: Option<Plan>,
    pub work: Option<Work>,
    pub routines: Vec<Routine>,
    pub servers: Vec<Server>,
    pub processes: Vec<Process>,
    pub orchestra: Option<Orchestra>,
    pub jobs: crate::remote_tab::jobs::Summary,
    pub agents: Option<Agents>,
    /// The pictures' strip the shell reads tiles for; drawn inside «Artefatti».
    pub media: Option<Strip>,
    pub artifacts: Option<Artifacts>,
    pub apps: Vec<App>,
    /// The accounts' colours the person chose (`appearance.providers.colors`, by instance id): a
    /// started chat and a subagent wear their account's.
    pub colors: BTreeMap<String, String>,
}

/// What a card is made from.
pub struct Of<'a> {
    pub chat: &'a Conversation,
    /// Every chat of the window: the started ones are read from here.
    pub all: &'a [Conversation],
    pub pull_requests: &'a [ChatPullRequest],
    pub facts: &'a Facts,
    /// The plan is docked in the Riepilogo (`Appearance.planPlacement` "panel").
    pub plan_docked: bool,
    pub orchestra: Option<Orchestra>,
    pub colors: &'a BTreeMap<String, String>,
    pub now: f64,
}

pub fn card(of: Of) -> Card {
    let c = of.chat;
    let facts = if of.facts.chat == c.id { of.facts.clone() } else { Facts::default() };
    let branch = facts.git.as_ref().and_then(|g| g.as_ref()).and_then(|g| {
        Some(Branch {
            name: g["branch"].as_str()?.to_string(),
            additions: g["additions"].as_u64().unwrap_or(0),
            deletions: g["deletions"].as_u64().unwrap_or(0),
            partial: g["partial"].as_bool().unwrap_or(false),
            files: g["files"].as_u64().unwrap_or(0),
            ahead: g.get("ahead").and_then(Value::as_u64).unwrap_or(0),
            behind: g.get("behind").and_then(Value::as_u64).unwrap_or(0),
        })
    });
    let no_project = c.cwd.is_empty() || c.cwd == cadrega_sidebar::NO_PROJECT;
    let git = if no_project {
        Git::NoProject
    } else if matches!(facts.git, Some(None)) {
        Git::NoRepository
    } else {
        Git::Known
    };
    // As in Codex, a pull request of the branch the folder is on sits under that branch.
    let on_branch = |item: &ChatPullRequest| branch.as_ref().is_some_and(|b| item.branch.as_deref().filter(|n| !n.is_empty()).unwrap_or(item.pull_request.head_branch.as_str()) == b.name);
    let pr = |item: &ChatPullRequest| {
        let p = &item.pull_request;
        let title = if p.title.is_empty() { format!("PR #{}", p.number) } else { p.title.clone() };
        let (state, alarm) = pr_state(item);
        Pr { tip: format!("{title}\n{} #{}", p.repository, p.number), title, url: p.url.clone(), pending: item.pending, item: item.clone(), state, alarm }
    };
    let resources: Vec<&Value> = facts.environment.iter().flatten().filter(|r| r["status"].as_str() != Some("exited")).collect();
    Card {
        chat: c.id.clone(),
        cwd: c.cwd.clone(),
        project: if no_project { cadrega_i18n::t("shell.panel.noProject").to_string() } else { basename(&c.cwd).to_string() },
        branch_prs: of.pull_requests.iter().filter(|i| on_branch(i)).map(pr).collect(),
        other_prs: of.pull_requests.iter().filter(|i| !on_branch(i)).map(pr).collect(),
        branch,
        git,
        fork: fork(c, of.all),
        plan: of.plan_docked.then(|| plan(c)).flatten(),
        work: work(c, of.all),
        routines: routines(c, of.now),
        servers: servers(&resources, &facts, of.now),
        processes: processes(&resources, &facts),
        orchestra: of.orchestra,
        jobs: Default::default(),
        agents: agents(c, facts.executions.as_deref()),
        media: strip(facts.media.as_deref()),
        artifacts: artifacts(facts.media.as_deref(), facts.widgets.as_deref()),
        apps: apps(&facts.apps),
        colors: of.colors.clone(),
    }
}

/// The chat as a fork: its source (`fork_of`, else the family's first chat), named as the window
/// has it, and the forks made from it that are still there. None for a chat that is neither.
pub fn fork(c: &Conversation, all: &[Conversation]) -> Option<Fork> {
    let alive = |x: &&Conversation| x.bot_deleted_at.is_none();
    let source = c.fork_of.as_ref().or(c.fork_root.as_ref()).filter(|id| **id != c.id);
    // Only a source the window still has is a row to open; one gone leaves the plain «Fork».
    let parent = source.and_then(|id| all.iter().filter(alive).find(|x| x.id == *id)).map(|x| (x.id.clone(), if x.title.is_empty() { cadrega_i18n::t("shell.panel.originalChatLower").to_string() } else { x.title.clone() }));
    let forks = all.iter().filter(alive).filter(|x| x.id != c.id && x.fork_of.as_deref() == Some(c.id.as_str())).count();
    (source.is_some() || forks > 0).then_some(Fork { of: source.is_some(), parent, forks })
}

/// runRest.ts `runRests`: the chat's run says nothing, or waits for the person.
pub fn rests(c: &Conversation) -> bool {
    c.silent || c.state == RunState::Approval
}

/// Where a list stands, 0-based: the first step in progress, else the first still to do, else
/// the last (turn-plan.ts `standing`).
fn standing(steps: &[Step]) -> usize {
    let working = steps.iter().position(|s| s.mark == Mark::Running);
    let next = steps.iter().position(|s| s.mark != Mark::Completed);
    working.or(next).unwrap_or(steps.len().saturating_sub(1))
}

/// How a chat's plan shows (PlanSection.tsx `planView`): «2 di 5» while its run is open; once
/// that run ended interrupted or failed, still, «fermo a 3 di 5» until the next run; waiting
/// for Orchestra work, «in attesa · 2 di 5»; after a regular end, or with no steps, nothing.
pub fn plan(c: &Conversation) -> Option<Plan> {
    let plan = c.plan.as_ref()?;
    let steps: Vec<Step> = plan["steps"]
        .as_array()?
        .iter()
        .map(|s| Step {
            text: s["content"].as_str().unwrap_or_default().to_string(),
            mark: match s["status"].as_str() {
                Some("completed") => Mark::Completed,
                Some("in_progress") => Mark::Running,
                _ => Mark::Pending,
            },
        })
        .collect();
    if steps.is_empty() {
        return None;
    }
    let offset = plan["offset"].as_u64().unwrap_or(0) as usize;
    let total = plan["total"].as_u64().map_or(steps.len(), |t| t as usize);
    let at = offset + standing(&steps) + 1;
    let ended = plan["ended"].as_str();
    let open = ended.is_none() && c.run_id.as_deref().is_some_and(|run| Some(run) == plan["runId"].as_str());
    let head = match (open, ended) {
        (true, _) => cadrega_i18n::tf("shell.panel.of", &[("at", &(at).to_string()), ("total", &(total).to_string())]),
        (_, Some("completed")) => return None,
        (_, Some("waiting")) => cadrega_i18n::tf("shell.panel.waitingOf", &[("at", &(at).to_string()), ("total", &(total).to_string())]),
        // A run that is gone without a word on the list (a core's restart) was interrupted.
        _ => cadrega_i18n::tf("shell.panel.stoppedAtOf", &[("at", &(at).to_string()), ("total", &(total).to_string())]),
    };
    Some(Plan { head, open, moving: open && !rests(c), steps })
}

/// A started chat as a milestone's badge (activity/data.ts `childBadge`).
fn child_badge(child: &Conversation) -> Badge {
    let link = child.orchestra.as_ref();
    let title = Some(if !child.title.is_empty() { child.title.clone() } else { link.map(|l| l.key.clone()).filter(|k| !k.is_empty()).unwrap_or_else(|| child.id.clone()) });
    let badge = |label: &str, tone| Badge { label: label.into(), tone, chat: Some(child.id.clone()), title: title.clone() };
    if child.run_id.is_some() || link.is_some_and(|l| l.live.is_some()) || matches!(child.state, RunState::Running | RunState::Approval | RunState::Cancelling) {
        return badge(cadrega_i18n::t("shell.panel.inProgress"), Tone::Running);
    }
    if link.is_some_and(|l| l.pending.is_some() || l.held.is_some()) {
        return badge(cadrega_i18n::t("shell.panel.waiting"), Tone::Waiting);
    }
    let status = link.and_then(|l| l.report.as_ref()).map(|r| r.status.as_str());
    if status == Some("completed") || child.state == RunState::Completed {
        return badge(cadrega_i18n::t("shell.panel.readyStatus"), Tone::Completed);
    }
    if status == Some("failed") || child.state == RunState::Failed {
        return badge(cadrega_i18n::t("shell.panel.error"), Tone::Failed);
    }
    if status == Some("interrupted") || child.state == RunState::Interrupted {
        return badge(cadrega_i18n::t("shell.panel.stopped"), Tone::Failed);
    }
    badge(cadrega_i18n::t("shell.panel.waiting"), Tone::Waiting)
}

/// A milestone's link to Orchestra, live (activity/data.ts `milestoneBadge`).
fn milestone_badge(m: &WorkMilestone, c: &Conversation, children: &[&Conversation]) -> Option<Badge> {
    let plain = |label: String, tone, title: Option<String>| Badge { label, tone, chat: None, title };
    Some(match m.link.as_ref()? {
        WorkLink::Chat { key, conversation_id } => {
            let child = conversation_id.as_ref().and_then(|id| children.iter().find(|c| c.id == *id)).or_else(|| children.iter().find(|c| c.orchestra.as_ref().is_some_and(|l| l.key == *key)));
            child.map_or_else(|| plain(key.clone(), Tone::Waiting, None), |c| child_badge(c))
        }
        WorkLink::Score { score, task } => {
            let named = || task.as_ref().map_or_else(|| score.clone(), |task| format!("{score}:{task}"));
            let Some(found) = c.scores.iter().find(|s| s.id == *score) else { return Some(plain(named(), Tone::Waiting, None)) };
            let title = Some(if found.title.is_empty() { found.id.clone() } else { found.title.clone() });
            match task {
                Some(task) => {
                    let Some(task) = found.tasks.iter().find(|t| t.id == *task) else { return Some(plain(named(), Tone::Waiting, None)) };
                    if let Some(child) = task.chat.as_ref().and_then(|id| children.iter().find(|c| c.id == *id)) {
                        return Some(child_badge(child));
                    }
                    let title = Some(task.title.clone());
                    match task.state.as_str() {
                        "blocked" => plain(cadrega_i18n::t("shell.panel.blocked").into(), Tone::Waiting, title),
                        "skipped" => plain(cadrega_i18n::t("shell.panel.skipped").into(), Tone::Failed, title),
                        _ => plain(cadrega_i18n::t("shell.panel.inProgress").into(), Tone::Running, title),
                    }
                }
                None if found.ended_at.is_some() => {
                    let failed = found.tasks.iter().any(|t| t.state == "skipped");
                    plain(if failed { cadrega_i18n::t("shell.panel.error") } else { cadrega_i18n::t("shell.panel.readyStatus") }.into(), if failed { Tone::Failed } else { Tone::Completed }, title)
                }
                None => plain(cadrega_i18n::t("shell.panel.inProgress").into(), Tone::Running, title),
            }
        }
    })
}

pub fn work(c: &Conversation, all: &[Conversation]) -> Option<Work> {
    let work = c.work.as_ref().filter(|w| !w.goal.is_empty())?;
    let children: Vec<&Conversation> = all.iter().filter(|x| x.orchestra.as_ref().is_some_and(|l| l.parent == c.id) && x.bot_deleted_at.is_none()).collect();
    let total = work.milestones.len();
    let done = work.milestones.iter().filter(|m| m.status == "completed").count();
    Some(Work {
        head: if total > 0 { cadrega_i18n::tf("shell.orchestra.progress", &[("done", &(done).to_string()), ("total", &(total).to_string())]) } else { format!("rev {}", work.rev) },
        goal: work.goal.clone(),
        milestones: work
            .milestones
            .iter()
            .map(|m| Milestone {
                title: m.title.clone(),
                note: m.note.clone().filter(|n| !n.is_empty()),
                mark: match m.status.as_str() {
                    "completed" => Mark::Completed,
                    "in_progress" => Mark::Running,
                    "blocked" => Mark::Failed,
                    _ => Mark::Pending,
                },
                done: m.status == "completed",
                badge: milestone_badge(m, c, &children),
            })
            .collect(),
        decisions: work.decisions.clone(),
    })
}

/// The chat's routines that still are, each with its last run's dot and when it starts next.
pub fn routines(c: &Conversation, now: f64) -> Vec<Routine> {
    let list = c.routines.as_ref().and_then(Value::as_array).cloned().unwrap_or_default();
    list.iter()
        .filter(|r| r["deletedAt"].is_null())
        .filter_map(|r| {
            let enabled = r["enabled"].as_bool().unwrap_or(false);
            let last = r["runs"].as_array().and_then(|runs| runs.last()).and_then(|run| run["state"].as_str());
            let dot = match (enabled, last) {
                (false, _) | (_, None) | (_, Some("silent")) => Dot::Idle,
                (_, Some("waiting" | "running")) => Dot::Wait,
                (_, Some("delivered")) => Dot::Ok,
                (_, Some("failed")) => Dot::Bad,
                _ => Dot::Warn,
            };
            let words = match (enabled, r["nextAt"].as_f64()) {
                (false, _) => cadrega_i18n::t("shell.panel.paused").to_string(),
                (true, Some(next)) => next_words(next, now),
                (true, None) => cadrega_i18n::t("shell.panel.active").to_string(),
            };
            let outcome = match dot {
                Dot::Idle => None,
                Dot::Wait => Some(cadrega_i18n::t("shell.panel.inProgress")),
                Dot::Ok => Some(cadrega_i18n::t("shell.panel.succeeded")),
                Dot::Bad => Some(cadrega_i18n::t("shell.orchestra.failedOne")),
                Dot::Warn => Some(cadrega_i18n::t("shell.panel.skippedRoutine")),
            };
            Some(Routine { id: r["id"].as_str()?.to_string(), name: r["name"].as_str().unwrap_or_default().to_string(), enabled, dot, words, outcome })
        })
        .collect()
}

/// A moment's own day and time of day where the person is: the day counted from the epoch,
/// the hour, the minute, the day of the month, the month (0 to 11) and the day of the week
/// (Sunday 0).
fn local(ms: f64) -> (i64, u32, u32, u32, usize, usize) {
    let seconds = (ms / 1000.).floor() as libc::time_t;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    unsafe { libc::localtime_r(&seconds, &mut tm) };
    let day = (seconds as i64 + tm.tm_gmtoff as i64).div_euclid(86_400);
    (day, tm.tm_hour as u32, tm.tm_min as u32, tm.tm_mday as u32, tm.tm_mon.clamp(0, 11) as usize, tm.tm_wday.clamp(0, 6) as usize)
}

/// When a routine starts next, in words (words.ts `nextWords`): «oggi 9:00», «domani 9:00»,
/// within six days «ven 9:00», else «3 dic 9:00».
pub fn next_words(ms: f64, now: f64) -> String {
    let (day, hour, minute, of_month, month, weekday) = local(ms);
    let today = local(now).0;
    let time = format!("{hour}:{minute:02}");
    match day - today {
        0 => cadrega_i18n::tf("shell.panel.today", &[("time", &(time).to_string())]),
        1 => cadrega_i18n::tf("shell.panel.tomorrow", &[("time", &(time).to_string())]),
        _ if ms - now < 6. * 86_400_000. => format!("{} {time}", cadrega_sidebar::weekday_short(weekday)),
        _ => format!("{of_month} {} {time}", cadrega_sidebar::month_short(month)),
    }
}

/// When a routine starts next, short, for the right of its row: «oggi 9:00» is «9:00», the other
/// days as `next_words` says them; a routine suspended or with no next run says nothing there
/// (its switch says it).
pub fn short_when(r: &Routine) -> Option<String> {
    if !r.enabled || r.words == cadrega_i18n::t("shell.panel.active") {
        return None;
    }
    Some(r.words.strip_prefix(cadrega_i18n::t("shell.panel.todayPrefix")).unwrap_or(&r.words).to_string())
}

/// The ports a resource listens on, each with since when (ServersSection.tsx `portsOf`): an
/// older Computer's resource by its `ports` alone.
fn ports_of(r: &Value) -> Vec<(u64, f64)> {
    let started = r["startedAt"].as_f64().unwrap_or(0.);
    match r["listening"].as_array().filter(|l| !l.is_empty()) {
        Some(listening) => listening.iter().filter_map(|l| Some((l["port"].as_u64()?, l["since"].as_f64().unwrap_or(started)))).collect(),
        None => r["ports"].as_array().into_iter().flatten().filter_map(|p| Some((p.as_u64()?, started))).collect(),
    }
}

/// The chat's servers (ServersSection.tsx `serversOf`): what listens, the oldest first. One
/// row per port's server: a port is offered once, on the row of the process that listens; a
/// terminal keeps a port only when no row of a process of its own offers it.
pub fn servers(live: &[&Value], facts: &Facts, now: f64) -> Vec<Server> {
    let mut offered: std::collections::BTreeMap<&str, BTreeSet<u64>> = Default::default();
    for r in live.iter().filter(|r| r["kind"].as_str() != Some("terminal")) {
        if let Some(terminal) = r["terminalId"].as_str() {
            offered.entry(terminal).or_default().extend(ports_of(r).into_iter().map(|(port, _)| port));
        }
    }
    let mut rows: Vec<(f64, Server)> = live
        .iter()
        .filter_map(|r| {
            let id = r["id"].as_str()?;
            let terminal = r["kind"].as_str() == Some("terminal");
            let mut ports = ports_of(r);
            if terminal {
                ports.retain(|(port, _)| !offered.get(id).is_some_and(|own| own.contains(port)));
            }
            if ports.is_empty() {
                return None;
            }
            ports.sort_by_key(|(port, _)| *port);
            let since = ports.iter().map(|(_, since)| *since).fold(r["startedAt"].as_f64().unwrap_or(f64::MAX), f64::min);
            let who = match r["startedBy"].as_str() {
                Some("agent") => cadrega_i18n::t("shell.panel.startedByAnAgent"),
                Some("terminal") => cadrega_i18n::t("shell.panel.startedInATerminal"),
                _ if r["source"].as_str() == Some("agent") => cadrega_i18n::t("shell.panel.startedByAnAgent"),
                _ if r["terminalId"].as_str().is_some() || terminal => cadrega_i18n::t("shell.panel.startedInATerminal"),
                _ => cadrega_i18n::t("shell.panel.listening"),
            };
            let minutes = ((now - since) / 60_000.).round().max(0.) as u64;
            let ago = match minutes {
                0 => cadrega_i18n::t("shell.panel.now").to_string(),
                1..60 => cadrega_i18n::tf("shell.panel.forMin", &[("minutes", &(minutes).to_string())]),
                _ => cadrega_i18n::tf("shell.panel.forH", &[("value", &(minutes / 60).to_string())]),
            };
            let server = Server {
                id: id.to_string(),
                title: r["title"].as_str().unwrap_or_default().to_string(),
                words: format!("{who} · {ago}"),
                ports: ports.into_iter().map(|(port, _)| port).collect(),
                said: facts.said.get(id).cloned().filter(|s| !s.is_empty()),
                stopping: r["status"].as_str() == Some("stopping") || facts.stopping.contains(id),
            };
            Some((since, server))
        })
        .collect();
    rows.sort_by(|a, b| a.0.total_cmp(&b.0));
    rows.into_iter().map(|(_, row)| row).collect()
}

/// What a managed process costs, for its row: «2,1 GB · 12 %» (environment.ts `usageLabel`).
pub fn usage_label(resource: &Value) -> Option<String> {
    let usage = resource.get("usage").filter(|u| u.is_object())?;
    let mb = usage["memoryMb"].as_f64().unwrap_or(0.);
    let memory = if mb >= 1024. { format!("{:.1} GB", mb / 1024.).replace('.', ",") } else { format!("{} MB", mb.round() as u64) };
    Some(format!("{memory} · {} %", usage["cpu"].as_f64().unwrap_or(0.).round() as u64))
}

/// The chat's background processes (ActivityCard): a command started in a terminal is one
/// process, however many ports it opens; a server found inside a plain shell shows on its own.
/// The oldest first.
pub fn processes(live: &[&Value], facts: &Facts) -> Vec<Process> {
    let commands: Vec<&Value> = live.iter().copied().filter(|r| r["kind"].as_str() == Some("terminal") && r["command"].as_str().is_some_and(|c| !c.is_empty())).collect();
    let own = |r: &Value| commands.iter().any(|c| c["terminalId"].as_str().is_some_and(|t| !t.is_empty() && Some(t) == r["terminalId"].as_str()));
    let mut all: Vec<&Value> = commands.iter().copied().chain(live.iter().copied().filter(|r| r["kind"].as_str() == Some("server") && !own(r))).collect();
    all.sort_by(|a, b| a["startedAt"].as_f64().unwrap_or(0.).total_cmp(&b["startedAt"].as_f64().unwrap_or(0.)));
    all.into_iter()
        .filter_map(|r| {
            let id = r["id"].as_str()?.to_string();
            let title = r["title"].as_str().unwrap_or_default().to_string();
            let terminal = r["terminalId"].as_str().filter(|t| !t.is_empty()).map(str::to_string);
            let usage = usage_label(r);
            let heavy = r["usage"]["heavy"].as_str();
            let ports = r["ports"].as_array().map(|p| p.iter().filter_map(Value::as_u64).map(|p| format!("localhost:{p}")).collect::<Vec<_>>().join(", ")).unwrap_or_default();
            let heavy_words = match heavy {
                Some("memory") => cadrega_i18n::t("shell.panel.highMemoryUse"),
                Some("cpu") => cadrega_i18n::t("shell.panel.highCPUUseForOver"),
                _ => "",
            };
            let cost = [heavy_words, usage.as_deref().unwrap_or_default()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(": ");
            let tip = [r["command"].as_str().filter(|c| !c.is_empty()).unwrap_or(title.as_str()), ports.as_str(), cost.as_str(), if terminal.is_some() { cadrega_i18n::t("shell.panel.openItsTerminal") } else { cadrega_i18n::t("shell.panel.logsAvailableInAgentActivity") }]
                .into_iter()
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join("\n");
            Some(Process { stopping: r["status"].as_str() == Some("stopping") || facts.stopping.contains(&id), id, title, usage, heavy: heavy.is_some(), terminal, tip })
        })
        .collect()
}

fn is_live(e: &Value) -> bool {
    matches!(e["status"].as_str(), Some("running" | "waiting"))
}

/// The chat's subagents: its executions that are neither a whole chat it started nor a
/// background process. None while it has none.
pub fn agents(c: &Conversation, executions: Option<&[Value]>) -> Option<Agents> {
    let process = |e: &Value| serde_json::from_value::<cadrega_transcript::Execution>(e.clone()).is_ok_and(|e| cadrega_transcript::is_background_process(&e));
    let agents: Vec<&Value> = executions?.iter().filter(|e| e["conversationId"].as_str() == Some(c.id.as_str()) && e.get("chat").is_none_or(Value::is_null) && !process(e)).collect();
    if agents.is_empty() {
        return None;
    }
    let seq = |e: &Value| e["lastSeq"].as_f64().unwrap_or(0.);
    let mut running: Vec<&Value> = agents.iter().copied().filter(|e| is_live(e)).collect();
    running.sort_by(|a, b| seq(b).total_cmp(&seq(a)));
    let ended = |e: &Value| e["endedAt"].as_f64().unwrap_or_else(|| seq(e));
    let mut finished: Vec<&Value> = agents.iter().copied().filter(|e| !is_live(e)).collect();
    finished.sort_by(|a, b| ended(b).total_cmp(&ended(a)));
    let shown = if running.is_empty() { &finished } else { &running };
    let faces = shown.iter().take(5).map(|e| AgentFace {
        id: e["id"].as_str().unwrap_or_default().into(),
        provider: e["provider"].as_str().unwrap_or_default().into(),
        tones: None,
    }).collect();
    Some(Agents { faces, running: running.len(), finished: finished.len(), rests: rests(c) })
}

/// «3 completati», «1 completato»: the subagents' row's tooltip.
pub fn done_words(n: usize) -> String {
    format!("{n} {}", if n == 1 { cadrega_i18n::t("shell.panel.doneOne") } else { cadrega_i18n::t("shell.panel.doneMany") })
}

/// The chat's pictures in the strip's four places (chatMedia.ts `isImage`); none without any.
pub fn strip(media: Option<&[Value]>) -> Option<Strip> {
    let images: Vec<&Value> = media?.iter().filter(|m| matches!(m["type"].as_str(), Some("image/png" | "image/jpeg" | "image/gif" | "image/webp"))).collect();
    if images.is_empty() {
        return None;
    }
    Some(Strip { count: images.len(), ids: images.iter().take(4).filter_map(|m| m["id"].as_str().map(str::to_string)).collect() })
}

fn is_image(m: &Value) -> bool {
    matches!(m["type"].as_str(), Some("image/png" | "image/jpeg" | "image/gif" | "image/webp"))
}

/// «Artefatti»: the chat's pictures (`media.list`) and widgets (`widgets.list`), each list the
/// latest first, merged by when each was made (`createdAt`; one without it keeps its list's
/// place). A picture's index is its place among the pictures, a widget's among the widgets, as
/// the viewers count them (`activity.rs` `strip_images`, the widgets' list). None without any.
pub fn artifacts(media: Option<&[Value]>, widgets: Option<&[Value]>) -> Option<Artifacts> {
    let at = |v: &Value| v["createdAt"].as_f64().unwrap_or(f64::NEG_INFINITY);
    let pictures: Vec<&Value> = media.unwrap_or_default().iter().filter(|m| is_image(m) && m["id"].as_str().is_some_and(|id| !id.is_empty())).collect();
    let widgets: Vec<&Value> = widgets.unwrap_or_default().iter().collect();
    let count = pictures.len() + widgets.len();
    if count == 0 {
        return None;
    }
    let (mut p, mut w) = (0, 0);
    let mut items = Vec::new();
    while items.len() < 4 && (p < pictures.len() || w < widgets.len()) {
        let picture_first = match (pictures.get(p), widgets.get(w)) {
            (Some(a), Some(b)) => at(a) >= at(b),
            (Some(_), None) => true,
            _ => false,
        };
        if picture_first {
            items.push(Artifact::Picture { id: pictures[p]["id"].as_str().unwrap_or_default().to_string(), index: p });
            p += 1;
        } else {
            let v = widgets[w];
            let title = v["visual"]["title"].as_str().or_else(|| v["title"].as_str()).unwrap_or(cadrega_i18n::t("shell.panel.widgets")).to_string();
            items.push(Artifact::Widget { index: w, title });
            w += 1;
        }
    }
    Some(Artifacts { count, items, tool: if pictures.is_empty() { "widgets" } else { "media" } })
}

/// The installed apps' sections that have something to say (activity/useApps.ts `useAppSections`).
pub fn apps(sections: &[Value]) -> Vec<App> {
    sections
        .iter()
        .filter_map(|s| {
            let rows: Vec<AppRow> = s["rows"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|r| AppRow {
                    label: r["label"].as_str().unwrap_or_default().to_string(),
                    detail: r["detail"].as_str().filter(|d| !d.is_empty()).map(str::to_string),
                    warn: r["status"].as_str() == Some("warn"),
                    url: r["url"].as_str().filter(|u| !u.is_empty()).map(str::to_string),
                })
                .collect();
            let note = s["note"].as_str().filter(|n| !n.is_empty()).map(str::to_string);
            (!rows.is_empty() || note.is_some()).then(|| App { title: s["title"].as_str().unwrap_or_default().to_string(), note, rows })
        })
        .collect()
}

/// The card's sections under the project: each folds, moves and hides as the person wants
/// (`prefs.rs`). The project stays at the top, always.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Section {
    Work,
    Plan,
    PullRequests,
    Routines,
    Servers,
    Processes,
    Orchestra,
    Agents,
    Artifacts,
    Apps,
}

impl Section {
    /// Every section, in the card's own order (the review of 8 December): what the chat is for
    /// and how far along, who works on it, then what it made and runs.
    pub const ALL: [Section; 10] = [Section::Work, Section::Plan, Section::Orchestra, Section::Agents, Section::PullRequests, Section::Servers, Section::Processes, Section::Routines, Section::Artifacts, Section::Apps];

    /// Its name in the saved layout.
    pub fn key(self) -> &'static str {
        match self {
            Section::Work => "work",
            Section::Plan => "plan",
            Section::PullRequests => "pullRequests",
            Section::Routines => "routines",
            Section::Servers => "servers",
            Section::Processes => "processes",
            Section::Orchestra => "orchestra",
            Section::Agents => "agents",
            Section::Artifacts => "artifacts",
            Section::Apps => "apps",
        }
    }

    /// A name of the saved layout: the old «Media» and «Widget» are «Artefatti» now; a name no
    /// section has is none.
    pub fn from_key(key: &str) -> Option<Section> {
        match key {
            "media" | "widgets" => Some(Section::Artifacts),
            _ => Section::ALL.into_iter().find(|s| s.key() == key),
        }
    }

    /// Its title, as the card and the menu say it.
    pub fn title(self) -> &'static str {
        match self {
            Section::Work => cadrega_i18n::t("shell.panel.goal"),
            Section::Plan => cadrega_i18n::t("shell.panel.plan"),
            Section::PullRequests => cadrega_i18n::t("shell.panel.pullRequests"),
            Section::Routines => cadrega_i18n::t("shell.panel.routines"),
            Section::Servers => cadrega_i18n::t("shell.panel.servers"),
            Section::Processes => cadrega_i18n::t("shell.panel.backgroundProcesses"),
            Section::Orchestra => "Orchestra",
            Section::Agents => cadrega_i18n::t("shell.panel.subagents"),
            Section::Artifacts => cadrega_i18n::t("shell.menu.artifacts"),
            Section::Apps => cadrega_i18n::t("shell.panel.apps"),
        }
    }
}

/// The processes shown before «Mostra altri N».
pub const PROCESSES_SHOWN: usize = 6;
