//! Orchestra in the sidebar (docs/orchestra.md): the chats an agent started are no rows of
//! their own. At the end of their starter's row an indicator, the Orchestra mark and how many
//! chats belong to it, which works while any of them works; pressed, a dropdown in the menus'
//! material lists them as a tree, with the starter's scores, and from there a chat opens beside
//! its starter, comes in front, is shown in the sidebar, detached as the person's own, stopped.
//!
//! The dropdown is made from the chats the window holds (every window has every `conversation`
//! event) and is drawn again when one of them changes: nothing is polled. What each chat is
//! doing, what it has used and the tree's budget come from `orchestra.chats` as the dropdown
//! opens, and again when its chats change.
//!
//! What waits for the person comes first (docs/orchestra.md, "Dove la persona vede gli
//! avvisi"): the chats that ask them something («Chiedono a te», from the first chat's
//! `orchestraAsks`), a budget used up, a full tree. Then the tree, each chat with what it used
//! at its line's end and, under it, what is worth a look: why it failed, since when it shows
//! no step, the notes its starter has not read, a branch past its budget.
use super::menu::{Entry, Item, Side};
use super::style::{Marks, kind, text_width};
use super::{Event, Ink, Placed, placed};
use crate::kit::fonts::Tracking;
use crate::kit::text::{Type, Typeset};
use crate::kit::{Theme, icon};
use crate::orchestra_mark::mark;
use crate::shell::Shell;
use crate::tips::{Tip, tipped};
use cadrega_core_client::{Conversation, OrchestraTreeState};
use cadrega_sidebar::{
    BUDGET_SIZES, BUDGET_WARNING, ChatState, Indicator, Orchestras, ask_label, asking, budget_allowance, budget_label, capitalised, count_label, dollar_label,
    ended_not_well, ends_badly, failure_label, for_the_person, memory_word, notes_label, priority_label, scores, stalled_label, unread_by_starter,
};
use cadrega_transcript::ChatPresence;
use gpui::{
    AnyElement, AnyWindowHandle, App, AppContext as _, Bounds, ClickEvent, Context, InteractiveElement, IntoElement, ParentElement, Pixels, Render,
    StatefulInteractiveElement, Styled, WeakEntity, Window, div, prelude::FluentBuilder, px,
};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::time::{Duration, Instant};

/// The indicator's key among the sidebar's places, and the dropdown's among the menus.
pub const KEY: &str = "orchestra:";

/// The number the indicator shows (design D): what waits for the person while anything does,
/// else the chats that have not ended, else, all over, how many there were.
pub fn shown_number(o: &Indicator) -> usize {
    o.number()
}

/// The indicator on a starter's row: the Orchestra mark at its ink (12, its 24 grid's squircle
/// from 2 to 22), working while any of its chats works, and, unless the row gave it up for room,
/// how many chats belong to it (`number`). In the row's quiet ink (`quiet`), as a fork family's
/// count. `chat` is the row's key text; `opens`, the chat's local id when it is this Mac's: its
/// dropdown reads and acts on this Mac's core, so a paired Computer's indicator is a mark alone,
/// never a menu. `open`: its dropdown is open.
#[allow(clippy::too_many_arguments)]
pub fn indicator(chat: &str, opens: Option<String>, o: Indicator, open: bool, number: bool, quiet: gpui::Hsla, ink: &Ink, placed_at: &Placed, cx: &mut Context<Shell>) -> AnyElement {
    use super::end::glyphs::ORCHESTRA_INK;
    use super::style::metrics::end::{GAP_IN, ORCH};
    let t = &ink.t;
    let key = format!("{KEY}{chat}");
    let fg = t.side.fg;
    // What waits for the person here (a chat that asks them, a budget used, a full tree) turns
    // the mark and its number the amber of a chat that asks, so it is seen without opening
    // anything. While chats ask, the number is how many: the leading indicator stays the
    // chat's own (docs/sidebar.md), and this is where the row says it.
    let muted = if o.wants() { ink.k.amber } else { quiet };
    // Open, the mark and its number take the row's ink, unless something waits: the amber stays.
    let open_ink = if o.wants() { ink.k.amber } else { fg };
    let shown = shown_number(&o);
    let tip = if o.held > 0 && o.for_you == 1 {
        let what = if o.held == 1 { cadrega_i18n::t("shell.orchestra.pendingOne").to_string() } else { cadrega_i18n::tf("shell.orchestra.pendingMany", &[("value", &(o.held).to_string())]) };
        cadrega_i18n::tf("shell.orchestra.total", &[("what", &(what).to_string()), ("value", &(o.count).to_string())])
    } else if o.for_you > 0 {
        let what = if o.for_you == 1 { cadrega_i18n::t("shell.orchestra.oneForYou").to_string() } else { cadrega_i18n::tf("shell.orchestra.manyForYou", &[("value", &(o.for_you).to_string())]) };
        cadrega_i18n::tf("shell.orchestra.total", &[("what", &(what).to_string()), ("value", &(o.count).to_string())])
    } else if o.over {
        cadrega_i18n::tf("shell.orchestra.budget", &[("value", &(o.count).to_string())])
    } else if o.full {
        cadrega_i18n::tf("shell.orchestra.chatLimit", &[("value", &(o.count).to_string())])
    } else if o.active > 0 {
        cadrega_i18n::tf("shell.orchestra.workingOfTotal", &[("value", &(o.active).to_string()), ("second", &(o.count).to_string())])
    } else {
        cadrega_i18n::tf("shell.orchestra.done", &[("value", &(o.count).to_string())])
    };
    let k = ORCH / ORCHESTRA_INK[3];
    let color = if open { open_ink } else { muted };
    let element = div()
        .id("orchestra")
        .relative()
        .flex()
        .flex_none()
        .items_center()
        .gap(px(GAP_IN))
        .text_color(color)
        .child(placed(placed_at, &key))
        .child(div().relative().flex_none().size(px(ORCH)).child(div().absolute().left(px(-ORCHESTRA_INK[0] * k)).top(px(-ORCHESTRA_INK[1] * k)).child(mark(format!("row:{chat}"), 24. * k, color).working(o.working))))
        .when(number, |d| d.child(shown.to_string()));
    let element = match opens {
        Some(id) => element.hover(move |s| s.text_color(open_ink)).on_click(cx.listener(move |shell: &mut Shell, _: &ClickEvent, window, cx| {
            cx.stop_propagation();
            shell.open_orchestra(&id, window, cx);
        })),
        None => element,
    };
    tipped(
        element,
        key.clone(),
        Tip::new(tip).board(),
        placed_at,
        cx,
    )
    .into_any_element()
}

/// The ink of a few words in the dropdown: one calm, one amber, one red (design D's
/// vocabulary), and the faint one of what is over.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tone {
    Quiet,
    Amber,
    Red,
    Faint,
}

/// What a chat runs itself now, as signs with their counts (design D's `pairs`): its
/// subagents (the creature), its processes (the terminal), its own chats that have not ended
/// (the Orchestra mark). Nothing where the count is zero.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Signs {
    pub agents: usize,
    pub jobs: usize,
    pub chats: usize,
}

/// A chat of the tree, on one line (design D's `compactRowD`): its mark in its provider's
/// colour, its title, its role, then its state, its signs and what its branch used.
#[derive(Clone, Debug, PartialEq)]
pub struct Line {
    pub id: String,
    pub title: String,
    /// Its mark: its provider's, or Orchestra's when the provider is unknown (marks.rs).
    pub provider: &'static str,
    /// Its role, or else its model: it gives way first when the line is short.
    pub role: String,
    /// Its state in the vocabulary's words («Al lavoro», «Aspetta un suo processo», «In coda ·
    /// prima», «Fermata · interrotta dal fork»).
    pub word: String,
    pub tone: Tone,
    pub signs: Signs,
    /// What its branch used: dollars, else tokens.
    pub figure: Option<String>,
    pub depth: usize,
    pub shown: bool,
    pub state: ChatState,
}

/// What waits for the person, in «Per te»: a chat that asks, failed, shows no step, is past
/// its budget; each with «Apri».
#[derive(Clone, Debug, PartialEq)]
pub struct ForYou {
    pub chat: String,
    pub title: String,
    pub provider: &'static str,
    /// Its question, or why: «Non riuscita · connessione interrotta», «Ferma da 12 min · …».
    pub line: String,
    pub tone: Tone,
    /// The agent that directs was asked first and may still answer.
    pub offered: bool,
}

/// A row that stops the work until the person allows more, with the button that does.
#[derive(Clone, Debug, PartialEq)]
pub struct Allow {
    pub said: String,
    pub button: String,
    pub params: serde_json::Value,
}

/// What the tree's part of the dropdown shows, in its order.
#[derive(Clone, Debug, PartialEq)]
pub enum Piece {
    Chat(Line),
    /// «3 finite» at a level, or the memories of a fork: a press opens or folds it.
    Fold { key: String, depth: usize, label: String, cost: Option<String>, open: bool },
    /// A finished chat, its fold open: its title, how many chats of its own it had, how long it
    /// took, what it cost. Nothing more.
    /// One of a level's finished, its fold open; `word`, its red or faint word and why, when it
    /// did not end well.
    Finished { id: String, title: String, provider: &'static str, depth: usize, own: usize, took: Option<String>, cost: Option<String>, word: Option<(String, Tone)> },
    /// A chat that stayed with the original, as it was at the fork, in the past.
    Memory { id: String, title: String, provider: &'static str, word: &'static str },
    Score { title: String, done: usize, total: usize },
    Task { title: String, why: String },
    Rule,
}

/// What the dropdown shows: made again from the window's chats whenever it draws.
#[derive(Clone, Debug, PartialEq)]
pub struct Snapshot {
    pub starter: String,
    /// The tree's first chat: what the person allows, and the budget, are its.
    pub root: String,
    /// A chat of the tree works: the mark beats.
    pub working: bool,
    pub animating: bool,
    /// The heading's counts: «3 al lavoro · 1 chiede una risposta · 4 finite», or «Finito · 4
    /// chat in 25 min» once all of it has ended.
    pub counts: String,
    /// What the work used, against its budget when it has one; amber from three quarters.
    pub figure: Option<(String, bool)>,
    pub allows: Vec<Allow>,
    pub for_you: Vec<ForYou>,
    pub pieces: Vec<Piece>,
    /// The budget in force, its size without what was allowed past it; None for none.
    pub budget: Option<f64>,
    /// The tree's own budget (`orchestraBudget`): None follows the setting, 0 is none.
    pub own: Option<f64>,
    /// The setting's budget (Settings › Orchestra), 0 for none.
    pub setting: f64,
}

/// What a full tree is offered: as many chats again as the setting gave it (what it holds less
/// what was allowed before), eight at least. As the card's button in the pages (orchestraChats.tsx).
fn allowance(used: usize, more: usize) -> usize {
    used.saturating_sub(more).max(8)
}

/// What the core said of the tree: each chat's presence, by id, when each began and ended, and
/// the tree's state.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Told {
    pub chats: HashMap<String, ChatPresence>,
    /// When each chat's last turn began, and ended (`orchestra.chats`' `startedAt`, `endedAt`).
    pub times: HashMap<String, (f64, Option<f64>)>,
    pub tree: Option<OrchestraTreeState>,
    /// Each score's tasks that completed and settled (`scores[].progress.completed`): «N di M»
    /// as the core counts it, the same in every place.
    pub scores: HashMap<String, usize>,
    /// The chats the person took as their own (`detached`), under the chat that had started
    /// them ("" for the starter): no link puts them in the tree any more, the core's answer does.
    pub detached: Vec<(String, String)>,
}

impl Told {
    /// `orchestra.chats`' answer: its chats, each with those it started `under` it, and `tree`.
    pub fn read(answer: &serde_json::Value) -> Told {
        fn walk(chats: &serde_json::Value, parent: &str, out: &mut Told) {
            for c in chats.as_array().into_iter().flatten() {
                if let Ok(p) = serde_json::from_value::<ChatPresence>(c.clone()) {
                    if let Some(start) = c["startedAt"].as_f64() {
                        out.times.insert(p.id.clone(), (start, c["endedAt"].as_f64()));
                    }
                    if p.detached == Some(true) || p.state.as_deref() == Some("detached") {
                        out.detached.push((parent.to_string(), p.id.clone()));
                    }
                    walk(&c["under"], &p.id, out);
                    out.chats.insert(p.id.clone(), p);
                }
            }
        }
        let mut told = Told { tree: serde_json::from_value(answer["tree"].clone()).ok(), ..Told::default() };
        walk(&answer["chats"], "", &mut told);
        for score in answer["scores"].as_array().into_iter().flatten() {
            if let (Some(id), Some(done)) = (score["id"].as_str(), score["progress"]["completed"].as_f64()) {
                told.scores.insert(id.to_string(), done.max(0.) as usize);
            }
        }
        told
    }
}

/// How long something took, as a finished chat's line says it: «18m», «40s», «1h 5m».
fn took_label(ms: f64) -> String {
    let s = (ms / 1000.).round().max(0.) as u64;
    match s {
        0..60 => format!("{s}s"),
        60..3600 => format!("{}m", s / 60),
        _ => format!("{}h {}m", s / 3600, s / 60 % 60),
    }
}

/// How long the whole work took, in the heading: «25 min», «1 h 5 min», under a minute «40 s»
/// (the pages' `durationWords`).
fn work_label(ms: f64) -> String {
    let m = (ms / 60_000.).round() as u64;
    if m < 1 {
        format!("{} s", (ms / 1000.).round().max(1.) as u64)
    } else if m < 60 { format!("{m} min") } else if m % 60 == 0 { format!("{} h", m / 60) } else { format!("{} h {} min", m / 60, m % 60) }
}

/// `setting`: the budget Settings › Orchestra gives every work, 0 for none. `folds`: the keys
/// of the folds the person opened.
pub fn snapshot(all: &[Conversation], starter: &str, told: &Told, setting: f64, now: f64, folds: &HashSet<String>) -> Snapshot {
    let o = Orchestras::new(all);
    let asking = asking(all);
    let tree = o.tree(starter, &asking);
    let state_of: HashMap<&str, ChatState> = tree.iter().map(|n| (n.chat.id.as_str(), n.state)).collect();
    let depth_of: HashMap<&str, usize> = tree.iter().map(|n| (n.chat.id.as_str(), n.depth)).collect();
    let presence = |id: &str| told.chats.get(id);
    // What the links say of each chat of the tree, walked once from its leaves up: asked chat
    // by chat, each walked its branch again, at every frame the dropdown is open.
    let linked: HashMap<&str, bool> = tree.iter().map(|n| n.chat.id.as_str()).zip(o.settled_tree(&tree)).collect();
    // Finished only when it and everything under it has ended: the core says it (`settled`),
    // else the links do, with what the core said of its own agents and processes.
    let settled = |c: &Conversation| {
        let links = || linked.get(c.id.as_str()).copied().unwrap_or_else(|| o.settled(c));
        presence(&c.id).and_then(|p| p.settled).unwrap_or_else(|| links() && presence(&c.id).is_none_or(|p| p.agents.unwrap_or(0.) <= 0. && p.jobs.unwrap_or(0.) <= 0.))
    };
    // Its starter's agent has not read how its last turn ended: the core says it (`unread`),
    // else its link does.
    let unread = |c: &Conversation| match presence(&c.id) {
        Some(p) => p.unread == Some(true),
        None => unread_by_starter(c),
    };
    let over_budget = |c: &Conversation| c.orchestra.as_ref().is_some_and(|l| l.over_budget.is_some()) || presence(&c.id).is_some_and(|p| p.over_budget == Some(true));
    // News (the owner, 15 November 2026, on failed chats that «rimangono aperte»): a chat that
    // did not end well (failed, stopped, cut by a fork, its session lost), or ended past its own
    // budget, while its starter has not read it or it has not settled. In sight at its level
    // until then; then one of the finished, its fold saying it.
    let news = |c: &Conversation| (ended_not_well(c) || (over_budget(c) && !c.is_started_at_work())) && (unread(c) || !settled(c));
    // «Per te» holds only what only the person can unblock: a question or a permission, an
    // account to sign in to again (until they open that chat). Such a chat is there, not in
    // the tree; the chats it started take its place.
    let asks_now = o.asks_under(starter);
    let for_person = |c: &Conversation| asks_now.iter().any(|a| a.chat == c.id) || for_the_person(c);
    // One of the finished (design D's `isDoneD`): it and everything under it settled, none of
    // them news, none in «Per te».
    let calm = |c: &Conversation| {
        let mut stack = vec![c];
        let mut seen = HashSet::new();
        while let Some(x) = stack.pop() {
            if !seen.insert(x.id.as_str()) {
                continue;
            }
            if !settled(x) || news(x) || for_person(x) {
                return false;
            }
            stack.extend(o.children_of(&x.id).iter().copied());
        }
        true
    };
    let active = |c: &Conversation| !calm(c) && !news(c);
    let count = |n: Option<f64>| n.filter(|n| n.is_finite() && *n > 0.).map_or(0, |n| n as usize);
    let used = |id: &str| presence(id).and_then(ChatPresence::used);
    let figure_of = |id: &str| {
        used(id).and_then(|s| if s.cost > 0. { Some(dollar_label(s.cost)) } else if s.tokens + s.unpriced.unwrap_or(0.) > 0. { Some(count_label(s.tokens + s.unpriced.unwrap_or(0.))) } else { None })
    };
    let under = |id: &str| -> usize {
        let mut n = 0;
        let mut stack: Vec<&str> = o.children_of(id).iter().map(|c| c.id.as_str()).collect();
        let mut seen = HashSet::new();
        while let Some(at) = stack.pop() {
            if seen.insert(at) {
                n += 1;
                stack.extend(o.children_of(at).iter().map(|c| c.id.as_str()));
            }
        }
        n
    };
    // The chats the person took as their own: with what ended badly at their level, faint
    // («Scollegata»), as the pages file them.
    let told_detached: HashSet<&str> = told.detached.iter().map(|(_, id)| id.as_str()).collect();
    let mut detached_under: HashMap<String, Vec<&Conversation>> = HashMap::new();
    for (parent, id) in &told.detached {
        if let Some(c) = all.iter().find(|c| c.id == *id) {
            detached_under.entry(if parent.is_empty() { starter.to_string() } else { parent.clone() }).or_default().push(c);
        }
    }
    let line = |c: &Conversation| -> Line {
        let link = c.orchestra.as_ref();
        let p = presence(&c.id);
        let state = state_of.get(c.id.as_str()).copied().unwrap_or(ChatState::Idle);
        let bad = ends_badly(c);
        let priority = link.and_then(|l| l.priority).or(p.and_then(|p| p.priority)).and_then(priority_label);
        let fork = link.and_then(|l| l.report.as_ref())
            .filter(|r| state == ChatState::Interrupted && r.reason.as_deref() == Some("fork"))
            .map(|r| if r.unstarted { cadrega_i18n::t("shell.orchestra.neverStarted") } else { cadrega_i18n::t("shell.orchestra.interruptedByFork") });
        // What it waits for when its turn ended and something of its own still runs (the pages'
        // `rowWord`, orchestraTree.ts): its subagents, its processes, else its chats.
        let (agents, jobs) = (count(p.and_then(|p| p.agents)), count(p.and_then(|p| p.jobs)));
        let waits_for = || {
            if agents > 0 {
                cadrega_i18n::t("shell.orchestra.waitingForItsSubagents")
            } else if jobs > 1 {
                cadrega_i18n::t("shell.orchestra.waitingForItsProcesses")
            } else if jobs == 1 {
                cadrega_i18n::t("shell.orchestra.waitingForAProcess")
            } else {
                cadrega_i18n::t("shell.orchestra.waitingForItsChats")
            }
            .to_string()
        };
        let detached = told_detached.contains(c.id.as_str());
        // Its starter's to decide on, said on its own row: why it failed, since when it shows no
        // step, the budget it passed.
        let failure = p.and_then(|p| p.failure.as_ref()).or(link.and_then(|l| l.report.as_ref()).and_then(|r| r.failure.as_ref()));
        let why = failure.map(|f| failure_label(f, p.and_then(|p| p.account.as_deref()), now));
        let stuck = p.and_then(|p| p.stalled).filter(|_| state.at_work() && state != ChatState::Asks);
        let past = over_budget(c).then(|| {
            let budget = link.and_then(|l| l.budget).or(p.and_then(|p| p.budget));
            let said = budget.map_or_else(|| cadrega_i18n::t("shell.orchestra.overBudget").to_string(), |b| cadrega_i18n::tf("shell.orchestra.overBudgetNamed", &[("value", &(budget_label(b)).to_string())]));
            let notes = notes_label(p.and_then(|p| p.notes).unwrap_or_else(|| link.map_or(0, |l| l.unread_notes()) as f64));
            notes.map_or_else(|| said.clone(), |n| format!("{said} · {n}"))
        });
        let lost = link.and_then(|l| l.report.as_ref()).is_some_and(|r| r.reason.as_deref() == Some("lost")) && state == ChatState::Interrupted;
        let word = match state {
            _ if detached => cadrega_i18n::t("shell.orchestra.detached").to_string(),
            ChatState::Failed => why.clone().map_or_else(|| cadrega_i18n::t("shell.orchestra.failed").to_string(), |w| cadrega_i18n::tf("shell.orchestra.failure", &[("w", &(w).to_string())])),
            ChatState::Interrupted if lost => cadrega_i18n::t("shell.orchestra.stoppedSessionLost").to_string(),
            _ if stuck.is_some() => capitalised(&stalled_label(stuck.unwrap_or(now), now)),
            _ if past.is_some() && (state.at_work() || news(c)) => past.clone().unwrap_or_default(),
            ChatState::Running if p.is_some_and(|p| p.lingers == Some(true)) => waits_for(),
            // Held with no chat of its own at work (the core's `chatsAtWork` 0: for the tree's
            // budget, or its kept session): what it still runs, else at work. Only chats at work
            // make «Aspetta le sue chat».
            ChatState::Waiting if p.and_then(|p| p.chats_at_work).is_some_and(|n| n <= 0.) => {
                if agents + jobs > 0 { waits_for() } else { ChatState::Running.word().to_string() }
            }
            ChatState::Queued if priority.is_some() => cadrega_i18n::tf("shell.orchestra.queuedAt", &[("value", &(priority.unwrap_or_default()).to_string())]),
            ChatState::Interrupted if fork.is_some() => cadrega_i18n::tf("shell.orchestra.stoppedAt", &[("value", fork.unwrap_or_default())]),
            // Its turn ended, not all it began: not finished yet.
            ChatState::Completed | ChatState::Idle if p.and_then(|p| p.settled) == Some(false) => waits_for(),
            s => s.word().to_string(),
        };
        let bad = bad || detached || ended_not_well(c);
        let tone = match state {
            _ if detached => Tone::Faint,
            ChatState::Asks => Tone::Amber,
            ChatState::Failed => Tone::Red,
            _ if bad => Tone::Faint,
            _ if stuck.is_some() || (past.is_some() && (state.at_work() || news(c))) => Tone::Amber,
            _ => Tone::Quiet,
        };
        let signs = if bad {
            Signs::default()
        } else {
            Signs { agents: count(p.and_then(|p| p.agents)), jobs: count(p.and_then(|p| p.jobs)), chats: o.children_of(&c.id).iter().filter(|k| active(k)).count() }
        };
        Line {
            id: c.id.clone(),
            title: c.title.clone(),
            provider: crate::sidebar::marks::of_started(provider_name(c).as_deref().or(p.and_then(|p| p.provider.as_deref()))),
            role: link.and_then(|l| l.role.clone()).filter(|r| !r.is_empty()).unwrap_or_else(|| c.model.clone()),
            word,
            tone,
            signs,
            figure: figure_of(&c.id),
            depth: depth_of.get(c.id.as_str()).copied().unwrap_or(0),
            shown: link.is_some_and(|l| l.shown),
            state,
        }
    };

    // One level of the tree: the active in sight (each with its own level under it), then what
    // did not end well, then «N finite» folded, the finished and everything under them.
    fn level<'a>(list: &[&'a Conversation], key: String, depth: usize, out: &mut Vec<Piece>, cx: &Level<'_, 'a>) {
        // A chat in «Per te» is there, not here: the chats it started stand in its place.
        fn expand<'a>(list: &[&'a Conversation], cx: &Level<'_, 'a>, out: &mut Vec<&'a Conversation>) {
            for c in list {
                if (cx.for_person)(c) {
                    expand(cx.o.children_of(&c.id), cx, out);
                } else {
                    out.push(c);
                }
            }
        }
        let mut here = Vec::new();
        expand(list, cx, &mut here);
        let list = here.as_slice();
        let (active, rest): (Vec<&Conversation>, Vec<&Conversation>) = list.iter().partition(|c| (cx.active)(c));
        let (mut bad, done): (Vec<&Conversation>, Vec<&Conversation>) = rest.into_iter().partition(|c| (cx.news)(c));
        if let Some(parent) = key.strip_prefix("done:").filter(|p| !p.starts_with("score:")) {
            bad.extend(cx.detached.get(parent).into_iter().flatten().copied().filter(|d| !list.iter().any(|c| c.id == d.id)));
        }
        for c in active.iter().chain(&bad) {
            // At this level's depth: a chat standing in for one in «Per te» moves up with it.
            let mut line = (cx.line)(c);
            line.depth = depth;
            out.push(Piece::Chat(line));
            let kids = cx.o.children_of(&c.id);
            if !kids.is_empty() {
                level(kids, format!("done:{}", c.id), depth + 1, out, cx);
            }
        }
        if done.is_empty() {
            return;
        }
        let all = done.len() + done.iter().map(|c| (cx.under)(&c.id)).sum::<usize>();
        // How many of them did not end well, they and all under them: «5 finite · 1 non riuscita».
        let mut stack: Vec<&Conversation> = done.clone();
        let (mut failed, mut stopped) = (0, 0);
        let mut seen = HashSet::new();
        while let Some(c) = stack.pop() {
            if !seen.insert(c.id.as_str()) {
                continue;
            }
            if ended_not_well(c) {
                if c.orchestra.as_ref().and_then(|l| l.report.as_ref()).is_some_and(|r| r.status == "failed") { failed += 1 } else { stopped += 1 }
            }
            stack.extend(cx.o.children_of(&c.id).iter().copied());
        }
        let mut label = format!("{all} {}", if all == 1 { cadrega_i18n::t("shell.orchestra.finishedOne") } else { cadrega_i18n::t("shell.orchestra.finishedMany") });
        if failed > 0 {
            label += &format!(" · {failed} {}", if failed == 1 { cadrega_i18n::t("shell.orchestra.failedOne") } else { cadrega_i18n::t("shell.orchestra.failedMany") });
        }
        if stopped > 0 {
            label += &format!(" · {stopped} {}", if stopped == 1 { cadrega_i18n::t("shell.orchestra.stoppedOne") } else { cadrega_i18n::t("shell.orchestra.stoppedMany") });
        }
        let cost: f64 = done.iter().filter_map(|c| (cx.used)(&c.id)).map(|s| s.cost).sum();
        let open = cx.folds.contains(&key);
        out.push(Piece::Fold { key, depth, label, cost: (cost > 0.).then(|| dollar_label(cost)), open });
        if open {
            for c in done {
                let took = cx.times.get(c.id.as_str()).and_then(|(start, end)| end.map(|end| took_label(end - start)));
                let cost = (cx.used)(&c.id).filter(|s| s.cost > 0.).map(|s| dollar_label(s.cost));
                let line = (cx.line)(c);
                // Its red or faint word keeps saying it, and why.
                let word = ended_not_well(c).then(|| (line.word.clone(), line.tone));
                out.push(Piece::Finished { id: c.id.clone(), title: c.title.clone(), provider: line.provider, depth, own: (cx.under)(&c.id), took, cost, word });
            }
        }
    }
    struct Level<'f, 'a> {
        o: &'f Orchestras<'a>,
        active: &'f dyn Fn(&Conversation) -> bool,
        line: &'f dyn Fn(&Conversation) -> Line,
        under: &'f dyn Fn(&str) -> usize,
        used: &'f dyn Fn(&str) -> Option<cadrega_core_client::OrchestraSpent>,
        times: &'f HashMap<String, (f64, Option<f64>)>,
        folds: &'f HashSet<String>,
        detached: &'f HashMap<String, Vec<&'a Conversation>>,
        news: &'f dyn Fn(&Conversation) -> bool,
        for_person: &'f dyn Fn(&Conversation) -> bool,
    }
    let cx = Level { o: &o, active: &active, line: &line, under: &under, used: &used, times: &told.times, folds, detached: &detached_under, news: &news, for_person: &for_person };

    let mut pieces = Vec::new();
    let own = all.iter().find(|c| c.id == starter);
    let score_lines = own.map(|c| scores(c, all, &asking)).unwrap_or_default();
    let mut scored: HashSet<&str> = HashSet::new();
    for (i, sc) in score_lines.iter().enumerate() {
        let done = told.scores.get(&sc.id).copied().unwrap_or(sc.ended);
        pieces.push(Piece::Score { title: sc.title.clone(), done, total: sc.total });
        let chats: Vec<&Conversation> = sc.chats.iter().filter_map(|id| all.iter().find(|c| c.id == *id)).collect();
        scored.extend(chats.iter().map(|c| c.id.as_str()));
        level(&chats, format!("done:score:{i}"), 0, &mut pieces, &cx);
        pieces.extend(sc.waiting.iter().map(|(title, why)| Piece::Task { title: title.clone(), why: why.clone() }));
        pieces.push(Piece::Rule);
    }
    let top: Vec<&Conversation> = o.children_of(starter).iter().copied().filter(|c| !scored.contains(c.id.as_str())).collect();
    level(&top, format!("done:{starter}"), 0, &mut pieces, &cx);
    // The rule parts a score from what follows it: with nothing after, none.
    if matches!(pieces.last(), Some(Piece::Rule)) && o.children_of(starter).iter().all(|c| scored.contains(c.id.as_str())) {
        pieces.pop();
    }
    // A fork's memories of the chats that stayed with the original: one folded line.
    let memories: Vec<&cadrega_core_client::ForkedChat> = own
        .and_then(|c| c.orchestra_forked.as_ref())
        .filter(|f| f.mode == cadrega_core_client::ForkChats::Leave)
        .map(|f| f.chats.iter().collect())
        .unwrap_or_default();
    if !memories.is_empty() {
        let open = folds.contains("memories");
        let n = memories.len();
        pieces.push(Piece::Fold { key: "memories".into(), depth: 0, label: cadrega_i18n::tf("shell.remote.fromTheOriginalChat", &[("n", &(n).to_string()), ("value", &(if n == 1 { cadrega_i18n::t("shell.orchestra.memory") } else { cadrega_i18n::t("shell.orchestra.memories") }).to_string())]), cost: None, open });
        if open {
            for m in memories {
                let original = all.iter().find(|c| c.id == m.id);
                pieces.push(Piece::Memory {
                    id: m.id.clone(),
                    title: original.map_or_else(|| m.title.clone(), |c| c.title.clone()),
                    provider: crate::sidebar::marks::of_started(original.and_then(provider_name).as_deref()),
                    word: memory_word(m.state.as_deref().unwrap_or("")),
                });
            }
        }
    }

    // The tree's first chat holds what the person allowed, its asks, its budget and whether
    // it is full: the starter itself, or the chat a started one shown in the sidebar goes back to.
    let root = all.iter().find(|c| c.id == o.root_of(starter)).or(own);
    let root_id = root.map_or_else(|| starter.to_string(), |r| r.id.clone());
    // «Per te»: only what only the person can unblock, in the tree's order: who asks, then an
    // account to sign in to again. Each chat once.
    let mut for_you: Vec<ForYou> = Vec::new();
    let item = |c: &Conversation, line: String, tone: Tone, offered: bool| ForYou {
        chat: c.id.clone(),
        title: c.title.clone(),
        provider: crate::sidebar::marks::of_started(provider_name(c).as_deref()),
        line,
        tone,
        offered,
    };
    for n in &tree {
        if let Some(a) = asks_now.iter().find(|a| a.chat == n.chat.id) {
            for_you.push(item(n.chat, ask_label(a), Tone::Amber, a.offered));
        }
    }
    let asking_ids: HashSet<String> = for_you.iter().map(|f| f.chat.clone()).collect();
    for n in tree.iter().filter(|n| for_the_person(n.chat) && !asking_ids.contains(&n.chat.id)) {
        let p = presence(&n.chat.id);
        let failure = p.and_then(|p| p.failure.as_ref()).or(n.chat.orchestra.as_ref().and_then(|l| l.report.as_ref()).and_then(|r| r.failure.as_ref()));
        let why = failure.map(|f| failure_label(f, p.and_then(|p| p.account.as_deref()), now));
        for_you.push(item(n.chat, why.map_or_else(|| cadrega_i18n::t("shell.orchestra.failed").to_string(), |w| cadrega_i18n::tf("shell.orchestra.failure", &[("w", &(w).to_string())])), Tone::Red, false));
    }
    if let Some(c) = own {
        if let Some(held) = c.orchestra_held.as_ref().filter(|h| h.count > 0) {
            let reason = match held.reason.as_str() {
                "paused" => cadrega_i18n::t("shell.orchestra.deliveriesPaused"),
                "failed" => cadrega_i18n::t("shell.orchestra.previousTurnFailed"),
                "quota" => cadrega_i18n::t("shell.orchestra.accountLimitReached"),
                "wakes" => cadrega_i18n::t("shell.orchestra.wakeLimitReached"),
                "quiet" => cadrega_i18n::t("shell.orchestra.stoppedManually"),
                "manual" => cadrega_i18n::t("shell.orchestra.manualDelivery"),
                "budget" => cadrega_i18n::t("shell.orchestra.budgetReached"),
                "retry_failed" => cadrega_i18n::t("shell.orchestra.deliveryFailed"),
                other => other,
            };
            let count_words = if held.count == 1 { cadrega_i18n::t("shell.orchestra.pendingOne").to_string() } else { cadrega_i18n::tf("shell.orchestra.pendingMany", &[("value", &(held.count).to_string())]) };
            let tone = if matches!(held.reason.as_str(), "failed" | "retry_failed") { Tone::Red } else { Tone::Amber };
            for_you.push(item(c, format!("{count_words} · {reason}"), tone, false));
        }
    }

    // The budget as the core counts it (`tree.budget`; an own 0 reads limit 0, no budget),
    // else the first chat's own, else the setting's.
    let own_budget = root.and_then(|r| r.orchestra_budget).filter(|b| b.is_finite() && *b >= 0.);
    let budget = told.tree.as_ref().and_then(|t| t.budget.as_ref()).filter(|b| b.limit > 0.);
    // A tree that follows the setting says its size: the setting as the core has it now.
    let setting = budget.filter(|b| !b.own && own_budget.is_none()).map_or(setting, |b| b.size());
    let size = match own_budget {
        Some(0.) => None,
        Some(own) => Some(budget.map_or(own, |b| b.size())),
        None => budget.map(|b| b.size()).or((setting > 0.).then_some(setting)),
    };
    let budget = budget.filter(|_| own_budget != Some(0.));
    let spent = told.tree.as_ref().and_then(|t| t.spent);
    let reached = root.is_some_and(|r| r.orchestra_over.is_some()) || budget.is_some_and(|b| b.reached.is_some());
    let limit = budget.map(|b| b.limit).or(size);
    // The vocabulary's figure: «$6.20 di $15»; with no figure known yet «budget $15»; with no
    // budget the dollars alone (the tokens stand on each chat's line).
    let figure = match (limit, spent) {
        (Some(l), Some(s)) => Some((cadrega_i18n::tf("shell.orchestra.of", &[("value", &(dollar_label(s.cost)).to_string()), ("second", &(budget_label(l)).to_string())]), reached || s.cost >= BUDGET_WARNING * l)),
        (Some(l), None) => Some((cadrega_i18n::tf("shell.orchestra.budgetAmount", &[("value", &(budget_label(l)).to_string())]), reached)),
        (None, Some(s)) if s.cost > 0. => Some((dollar_label(s.cost), false)),
        _ => None,
    };
    let mut allows = Vec::new();
    if reached {
        let said = limit.map_or(cadrega_i18n::t("shell.orchestra.budgetSpent").to_string(), |b| cadrega_i18n::tf("shell.orchestra.budgetOwner", &[("value", &(budget_label(b)).to_string())]));
        let more = budget_allowance(size.unwrap_or(5.));
        allows.push(Allow { said, button: cadrega_i18n::tf("shell.orchestra.allowBudget", &[("value", &(budget_label(more)).to_string())]), params: serde_json::json!({ "conversationId": root_id, "budget": more }) });
    }
    if let Some(r) = root.filter(|r| r.orchestra_full.is_some()) {
        let used_n = o.tree(&r.id, &asking).len();
        let more = allowance(used_n, r.orchestra_more.unwrap_or(0.).max(0.) as usize);
        allows.push(Allow { said: cadrega_i18n::tf("shell.orchestra.thisGroupHasReachedChats", &[("used_n", &(used_n).to_string())]), button: cadrega_i18n::tf("shell.orchestra.allowMore", &[("more", &(more).to_string())]), params: serde_json::json!({ "conversationId": root_id, "chats": more }) });
    }

    // The heading's counts (design D's `headTextD`).
    let all_chats: Vec<&Conversation> = tree.iter().map(|n| n.chat).collect();
    // A fork's copies that were never put back to work: their work ended as the fork was made.
    let copies: HashSet<&str> = own.and_then(|c| c.orchestra_forked.as_ref()).map(|f| f.chats.iter().filter_map(|k| k.copy.as_deref()).collect()).unwrap_or_default();
    let only_copies = !copies.is_empty() && all_chats.iter().all(|c| copies.contains(c.id.as_str()));
    let counts = if !all_chats.is_empty() && all_chats.iter().all(|c| calm(c)) {
        let took = told.tree.as_ref().and_then(|t| t.work).filter(|_| !only_copies).and_then(|w| w.ended_at.map(|end| work_label(end - w.started_at)));
        let n = all_chats.len();
        took.map_or_else(|| cadrega_i18n::tf("shell.orchestra.finishedCount", &[("n", &(n).to_string())]), |t| cadrega_i18n::tf("shell.orchestra.finishedIn", &[("n", &(n).to_string()), ("t", &(t).to_string())]))
    } else {
        let state = |c: &Conversation| state_of.get(c.id.as_str()).copied().unwrap_or(ChatState::Idle);
        let working_now: Vec<&&Conversation> = all_chats.iter().filter(|c| active(c) && !settled(c)).collect();
        let asking_n = working_now.iter().filter(|c| state(c) == ChatState::Asks).count();
        let queued = working_now.iter().filter(|c| state(c) == ChatState::Queued).count();
        let at_work = working_now.len() - asking_n - queued;
        // What did not end well counts while it is in sight (news, or an account in «Per te»);
        // read, it is among the finished.
        let failed = all_chats.iter().filter(|c| state(c) == ChatState::Failed && (news(c) || for_the_person(c))).count();
        let stopped = all_chats.iter().filter(|c| state(c) == ChatState::Interrupted && news(c)).count();
        let finished = all_chats.iter().filter(|c| calm(c)).count();
        let plural = |n: usize, one: &str, many: &str| (n > 0).then(|| format!("{n} {}", if n == 1 { one } else { many }));
        let mut parts: Vec<String> = [
            plural(at_work, cadrega_i18n::t("shell.orchestra.running"), cadrega_i18n::t("shell.orchestra.running")),
            plural(asking_n, cadrega_i18n::t("shell.orchestra.needsAResponse"), cadrega_i18n::t("shell.orchestra.needResponses")),
            plural(queued, cadrega_i18n::t("shell.orchestra.queuedLower"), cadrega_i18n::t("shell.orchestra.queuedLower")),
            plural(failed, cadrega_i18n::t("shell.orchestra.failedOne"), cadrega_i18n::t("shell.orchestra.failedMany")),
            plural(stopped, cadrega_i18n::t("shell.orchestra.stoppedOne"), cadrega_i18n::t("shell.orchestra.stoppedMany")),
            plural(finished, cadrega_i18n::t("shell.orchestra.finishedOne"), cadrega_i18n::t("shell.orchestra.finishedMany")),
        ]
        .into_iter()
        .flatten()
        .collect();
        // «18 di 24 chat» from three quarters of what the tree may hold, as the pages say it.
        if let Some(c) = told.tree.as_ref().and_then(|t| t.chats).filter(|c| c.limit > 0. && c.used >= BUDGET_WARNING * c.limit) {
            parts.push(cadrega_i18n::tf("shell.orchestra.ofChats", &[("value", &(c.used as u64).to_string()), ("second", &(c.limit as u64).to_string())]));
        }
        parts.join(" · ")
    };

    Snapshot {
        starter: starter.to_string(),
        root: root_id,
        working: tree.iter().any(|n| n.chat.is_started_at_work()),
        animating: o.tree_animates(&tree),
        counts,
        figure,
        allows,
        for_you,
        pieces,
        budget: size,
        own: own_budget,
        setting,
    }
}

/// The choices of «Budget di questo lavoro»: their label, what `orchestra.budget` is sent
/// (None is null), and whether it is the one in force.
fn budget_entries(own: Option<f64>, setting: f64) -> Vec<(String, Option<f64>, bool)> {
    let mut out = Vec::new();
    if setting > 0. {
        out.push((cadrega_i18n::tf("shell.orchestra.useSettings", &[("value", &(budget_label(setting)).to_string())]), None, own.is_none()));
    }
    // With no setting's budget, following the setting is having none.
    out.push((cadrega_i18n::t("shell.sidebar.none").to_string(), Some(0.), own == Some(0.) || (own.is_none() && setting <= 0.)));
    let mut sizes: Vec<f64> = BUDGET_SIZES.iter().copied().filter(|s| *s > 0.).collect();
    // A size chosen elsewhere (by the agent that directs) is listed where it falls.
    if let Some(b) = own.filter(|b| *b > 0. && !sizes.contains(b)) {
        let at = sizes.iter().position(|s| *s > b).unwrap_or(sizes.len());
        sizes.insert(at, b);
    }
    out.extend(sizes.into_iter().map(|n| (budget_label(n), Some(n), own == Some(n))));
    out
}

/// A chat's provider as the marks name it; none for one this build does not know.
fn provider_name(c: &Conversation) -> Option<String> {
    (c.provider != cadrega_core_client::Provider::Unknown).then(|| format!("{:?}", c.provider).to_lowercase())
}

/// The dropdown's measures, in points (designs.mjs, `D.menu`): the menus' padding, then its parts.
const PAD: f32 = 4.5;
const WIDTH: f32 = 480.;
const HEAD: f32 = 36.;
const LABEL: f32 = 26.;
const ALLOW: f32 = 36.;
const ASK: f32 = 44.;
const ROW: f32 = 30.;
const FOLD: f32 = 28.;
const RULE: f32 = 9.;
/// The left edge of a line, and how far each level stands in under its starter.
const PX: f32 = 11.;
const INDENT: f32 = 16.;
/// How far a finished chat stands in under its «N finite».
const FINISHED_IN: f32 = 20.;
/// The heading's «⋯» submenu, and the figure's, among the sheet's rows (`menu_row`'s index).
const HEAD_ROW: usize = 100_000;

fn piece_height(p: &Piece) -> f32 {
    match p {
        Piece::Fold { .. } => FOLD,
        Piece::Rule => RULE,
        _ => ROW,
    }
}

fn top_part(s: &Snapshot) -> f32 {
    let for_you = s.allows.len() as f32 * ALLOW + s.for_you.len() as f32 * ASK;
    if for_you > 0. { LABEL + for_you + RULE } else { 0. }
}

/// Where each piece's top is in the sheet.
fn piece_tops(s: &Snapshot, theme: &Theme) -> Vec<f32> {
    let mut top = PAD + theme.menu_sheet.inset() + HEAD + top_part(s);
    s.pieces
        .iter()
        .map(|p| {
            let at = top;
            top += piece_height(p);
            at
        })
        .collect()
}

/// The sheet's height: the folds open or closed say how tall it is.
fn height(s: &Snapshot, theme: &Theme) -> f32 {
    2. * (PAD + theme.menu_sheet.inset()) + HEAD + top_part(s) + s.pieces.iter().map(piece_height).sum::<f32>()
}

/// The dropdown open in this window: whose, what the core told of its chats, which folds the
/// person opened, what it shows.
pub struct Open {
    starter: String,
    told: Told,
    folds: HashSet<String>,
    shown: Option<Snapshot>,
    /// What the chats' own records say, without the core's answer: when it changes, the core
    /// is asked again.
    basis: Option<Snapshot>,
    /// When `orchestra.chats` was last asked, and whether an ask waits for its second.
    asked: Option<Instant>,
    later: bool,
    /// The first chat's executions while the dropdown is open (a stream of its own, closed
    /// with it), and what each row last said of `settled` and `chatsAtWork`.
    stream: Option<cadrega_core_client::EventStream>,
    rows: HashMap<String, (Option<bool>, Option<f64>)>,
}

/// The dropdown's sheet, in a popover of its own.
pub struct Sheet {
    snap: Snapshot,
    theme: Theme,
    marks: Marks,
    shell: WeakEntity<Shell>,
    main: AnyWindowHandle,
    /// Where each row's "⋯" is drawn in the sheet, for its menu to open beside its row.
    tops: Rc<RefCell<HashMap<String, Bounds<Pixels>>>>,
}

impl Shell {
    fn orchestra_snapshot(&self, starter: &str, told: &Told, folds: &HashSet<String>) -> Option<Snapshot> {
        let model = self.model.as_ref()?;
        let setting = model.orchestra_settings.as_ref().map_or(0., |s| s.budget);
        Some(snapshot(&model.state.conversations, starter, told, setting, self.now(), folds))
    }

    /// A fold of the open dropdown pressed: «N finite» or the memories open, or fold again.
    /// The sheet is drawn again with the window, and takes the height it now has.
    pub(crate) fn orchestra_fold(&mut self, key: &str, cx: &mut Context<Self>) {
        if let Some(o) = self.sidebar.orchestra.as_mut()
            && !o.folds.remove(key)
        {
            o.folds.insert(key.to_string());
        }
        cx.notify();
    }

    /// The indicator pressed: its chat's dropdown, or closed when it is the one open.
    pub(crate) fn open_orchestra(&mut self, starter: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(snap) = self.orchestra_snapshot(starter, &Told::default(), &HashSet::new()) else { return };
        let size = (WIDTH, height(&snap, &self.theme));
        let sheet = Sheet { snap: snap.clone(), theme: self.theme.clone(), marks: self.sidebar.marks, shell: cx.entity().downgrade(), main: window.window_handle(), tops: Rc::default() };
        let key = format!("{KEY}{starter}");
        if self.open_view(&key, size, Side::Right, window, cx, |_, cx| cx.new(|_| sheet)) {
            let basis = Some(snap.clone());
            self.sidebar.orchestra = Some(Open { starter: starter.to_string(), told: Told::default(), folds: HashSet::new(), shown: Some(snap), basis, asked: None, later: false, stream: None, rows: HashMap::new() });
            self.orchestra_ask(cx);
            self.orchestra_watch(cx);
            // «Budget di questo lavoro» offers the setting's budget: as Settings has it now.
            self.read_orchestra_settings(cx);
        } else {
            self.sidebar.orchestra = None;
        }
    }

    /// After the sidebar is drawn: the open dropdown shows what the chats say now, and goes
    /// once its sheet has closed.
    pub(crate) fn orchestra_sync(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let open = self.sidebar.menu.live().is_some_and(|(key, _)| key.strip_prefix(KEY).is_some_and(|s| self.sidebar.orchestra.as_ref().is_some_and(|o| o.starter == s)));
        if !open {
            self.sidebar.orchestra = None;
            return;
        }
        let Some(o) = self.sidebar.orchestra.as_ref() else { return };
        // What the core says of the tree is asked again as its chats' records change (a turn,
        // a queue, a report, a budget reached or allowed), at most once a second and the last
        // change never lost; and as the first chat's executions say a row settled or its chats
        // at work changed (`orchestra_watch`). Its own answer asks nothing: at rest, nothing is.
        let basis = self.orchestra_snapshot(&o.starter, &Told::default(), &HashSet::new());
        let changed = basis.is_some() && o.basis != basis;
        let Some(snap) = self.orchestra_snapshot(&o.starter, &o.told, &o.folds) else { return };
        if let Some(o) = self.sidebar.orchestra.as_mut() {
            o.basis = basis;
        }
        if changed {
            self.orchestra_ask_soon(cx);
        }
        let Some(o) = self.sidebar.orchestra.as_ref() else { return };
        if o.shown.as_ref() == Some(&snap) {
            return;
        }
        if let Some(o) = self.sidebar.orchestra.as_mut() {
            o.shown = Some(snap.clone());
        }
        cx.defer_in(window, move |shell, window, cx| {
            let Some((_, handle)) = shell.sidebar.menu.live() else { return };
            let h = height(&snap, &shell.theme);
            if let Some(sheet) = crate::popover::view::<Sheet>(handle, cx) {
                sheet.update(cx, |sheet, cx| {
                    sheet.snap = snap;
                    cx.notify();
                });
            }
            shell.sidebar.menu.reshape(None, Some(h), window, cx);
        });
    }

    /// `orchestra.chats` again now, or once a second has passed since it was last asked: one
    /// ask for a burst of changes, and the last of them in it.
    fn orchestra_ask_soon(&mut self, cx: &mut Context<Self>) {
        let Some(o) = self.sidebar.orchestra.as_mut() else { return };
        let wait = o.asked.map_or(Duration::ZERO, |at| Duration::from_secs(1).saturating_sub(at.elapsed()));
        if wait.is_zero() {
            self.orchestra_ask(cx);
            return;
        }
        if std::mem::replace(&mut o.later, true) {
            return;
        }
        let starter = o.starter.clone();
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(wait).await;
            let _ = this.update(cx, |shell, cx| {
                if let Some(o) = shell.sidebar.orchestra.as_mut().filter(|o| o.starter == starter) {
                    o.later = false;
                    shell.orchestra_ask(cx);
                }
            });
        })
        .detach();
    }

    /// While the dropdown is open, the first chat's executions: no push of its own says the
    /// tree's work changed, and any change deep in it reaches a first-level row in the same
    /// round (`settled`, `chatsAtWork`), so a row that changed either asks the core again. A
    /// staged scene has no core to read.
    fn orchestra_watch(&mut self, cx: &mut Context<Self>) {
        let (Some(o), Some(model)) = (self.sidebar.orchestra.as_mut(), self.model.as_ref()) else { return };
        if model.staged.contains_key(&format!("orchestra.chats:{}", o.starter)) {
            return;
        }
        let starter = o.starter.clone();
        let (stream, mut events) = model.client.events(&starter);
        o.stream = Some(stream);
        cx.spawn(async move |this, cx| {
            use futures::StreamExt;
            while let Some(event) = events.next().await {
                let cadrega_core_client::StreamEvent::Push(cadrega_core_client::Push::Executions(push)) = event else { continue };
                if push.conversation_id != starter {
                    continue;
                }
                let rows: Vec<(String, (Option<bool>, Option<f64>))> = push
                    .executions
                    .iter()
                    .filter_map(|e| {
                        let chat = e.get("chat")?;
                        Some((e.get("id")?.as_str()?.to_string(), (chat.get("settled").and_then(|v| v.as_bool()), chat.get("chatsAtWork").and_then(|v| v.as_f64()))))
                    })
                    .collect();
                let open = this.update(cx, |shell, cx| {
                    let Some(o) = shell.sidebar.orchestra.as_mut().filter(|o| o.starter == starter) else { return false };
                    let mut changed = false;
                    for (id, said) in rows {
                        if o.rows.insert(id, said) != Some(said) {
                            changed = true;
                        }
                    }
                    if changed {
                        shell.orchestra_ask_soon(cx);
                    }
                    true
                });
                if !open.unwrap_or(false) {
                    break;
                }
            }
        })
        .detach();
    }

    /// What the core says of the open dropdown's chats (`orchestra.chats`): what each is doing
    /// and has used, and the tree's budget. A staged scene answers for it (fixture.rs).
    fn orchestra_ask(&mut self, cx: &mut Context<Self>) {
        let (Some(o), Some(model)) = (self.sidebar.orchestra.as_mut(), self.model.as_ref()) else { return };
        o.asked = Some(Instant::now());
        let starter = o.starter.clone();
        if let Some(answer) = model.staged.get(&format!("orchestra.chats:{starter}")) {
            o.told = Told::read(answer);
            cx.notify();
            return;
        }
        let call = model.client.call("orchestra.chats", serde_json::json!({ "conversationId": starter }));
        cx.spawn(async move |this, cx| {
            let Ok(answer) = call.await else { return };
            let told = Told::read(&answer);
            let _ = this.update(cx, |shell, cx| {
                if let Some(o) = shell.sidebar.orchestra.as_mut().filter(|o| o.starter == starter) {
                    o.told = told;
                    cx.notify();
                }
            });
        })
        .detach();
    }

    /// The heading's «⋯», and its figure: «Budget di questo lavoro» with its choices
    /// (`orchestra.budget`: «Come nelle impostazioni» when the setting has a budget, null;
    /// «Nessuno», 0; then the sizes; the one in force checked) and, while chats work, «Ferma
    /// tutte». Beside the sheet, level with the heading.
    fn orchestra_head_menu(&mut self, snap: &Snapshot, top: f32, window: &mut Window, cx: &mut Context<Self>) {
        let mut entries = vec![Item::new(cadrega_i18n::t("shell.orchestra.budgetForThisJob")).glyph("gauge").disabled().entry()];
        entries.extend(budget_entries(snap.own, snap.setting).into_iter().map(|(label, value, on)| {
            let root = snap.root.clone();
            Item::new(label).checked(on).on(move |shell, _, cx| shell.orchestra_command("orchestra.budget", serde_json::json!({ "conversationId": root, "budget": value }), cx)).entry()
        }));
        if snap.working {
            let starter = snap.starter.clone();
            entries.push(Entry::Separator);
            entries.push(Item::new(cadrega_i18n::t("shell.orchestra.stopAll")).glyph("stop").on(move |shell, _, cx| shell.orchestra_command("orchestra.stop", serde_json::json!({ "conversationId": starter }), cx)).entry());
        }
        self.menu_row(HEAD_ROW, top, entries, window, cx);
    }

    /// A press on a chat of the dropdown: beside its starter as a side chat (`chat.open`), the
    /// starter in front first; with ⌘, in front itself.
    pub(crate) fn orchestra_open_chat(&mut self, chat: &str, front: bool, cx: &mut Context<Self>) {
        let starter = self.sidebar.orchestra.as_ref().map(|o| o.starter.clone());
        self.sidebar.menu.close(cx);
        if front {
            self.sidebar_event(Event::Select(chat.to_string()), cx);
            return;
        }
        let Some(starter) = starter else { return };
        self.open_orchestra_tab(&starter, chat, cx);
    }

    fn open_orchestra_tab(&mut self, starter: &str, chat: &str, cx: &mut Context<Self>) {
        let title = self.model.as_ref().and_then(|m| m.state.conversation(chat)).map_or(String::new(), |c| c.title.clone());
        if self.current.local() != Some(starter) {
            self.sidebar_event(Event::Select(starter.to_string()), cx);
        }
        let op = serde_json::json!({ "type": "chat.open", "owner": starter, "conversationId": chat, "title": title, "id": crate::header::new_id() });
        self.apply(vec![op], cx);
        cx.notify();
    }

    /// Showing a row never severs the link or transfers ownership. When the person
    /// puts the chat they are reading back, reopen the same tab beside its parent.
    fn show_orchestra_chat(&mut self, chat: &str, parent: &str, shown: bool, cx: &mut Context<Self>) {
        let Some(model) = self.model.as_ref() else { return };
        let Some(link) = model.state.conversation(chat).and_then(|c| c.orchestra.as_ref()) else { return };
        if link.parent != parent || link.shown == shown || model.state.conversation(parent).is_none() { return; }
        let return_here = !shown && self.current.here_chat() == Some(chat);
        let (chat, parent) = (chat.to_string(), parent.to_string());
        let call = model.client.call("orchestra.show", serde_json::json!({ "conversationId": chat, "shown": shown }));
        cx.spawn(async move |shell, cx| {
            let result = call.await;
            let _ = shell.update(cx, |shell, cx| {
                if result.is_err() {
                    shell.sidebar.notice = Some((None, cadrega_i18n::t("shell.orchestra.couldntUpdateTheSidebar").into()));
                    cx.notify();
                } else if return_here && shell.current.here_chat() == Some(chat.as_str())
                    && !shell.modal() && !shell.pano_showing() && shell.pending_chat().is_none()
                    && shell.model.as_ref().is_some_and(|m| m.state.conversation(&parent).is_some()
                        && m.state.conversation(&chat).and_then(|c| c.orchestra.as_ref()).is_some_and(|o| o.parent == parent))
                {
                    shell.open_orchestra_tab(&parent, &chat, cx);
                }
            });
        }).detach();
    }

    /// One of Orchestra's commands on a chat: `orchestra.show`, `.detach`, `.stop`.
    pub(crate) fn orchestra_command(&mut self, method: &'static str, params: serde_json::Value, cx: &mut Context<Self>) {
        let Some(model) = self.model.as_ref() else { return };
        let call = model.client.call(method, params);
        cx.spawn(async move |_, _| {
            if let Err(error) = call.await {
                eprintln!("core: {method}: {error}");
            }
        })
        .detach();
    }

    /// A chat's "⋯" in the dropdown: its menu beside the sheet, level with its row.
    fn orchestra_row_menu(&mut self, index: usize, line: Line, top: f32, window: &mut Window, cx: &mut Context<Self>) {
        let id = line.id.clone();
        let (side, front, show, detach, stop) = (id.clone(), id.clone(), id.clone(), id.clone(), id.clone());
        let shown = line.shown;
        let mut entries = vec![
            Item::new(cadrega_i18n::t("shell.orchestra.openAlongside")).glyph("codexSideChat").on(move |shell, _, cx| shell.orchestra_open_chat(&side, false, cx)).entry(),
            Item::new(cadrega_i18n::t("shell.orchestra.bringToFront")).glyph("cxBringFront").shortcut("⌘").on(move |shell, _, cx| shell.orchestra_open_chat(&front, true, cx)).entry(),
            Item::new(if shown { cadrega_i18n::t("shell.orchestra.removeFromSidebar") } else { cadrega_i18n::t("shell.orchestra.showInSidebar") })
                .glyph(if shown { "eyeOff" } else { "eye" })
                .on(move |shell, _, cx| shell.orchestra_command("orchestra.show", serde_json::json!({ "conversationId": show, "shown": !shown }), cx))
                .entry(),
            Entry::Separator,
            Item::new(cadrega_i18n::t("shell.orchestra.detach")).glyph("link").on(move |shell, _, cx| shell.orchestra_command("orchestra.detach", serde_json::json!({ "conversationId": detach }), cx)).entry(),
        ];
        if line.state.at_work() {
            entries.push(Item::new(cadrega_i18n::t("shell.orchestra.stop")).glyph("stop").on(move |shell, _, cx| shell.orchestra_command("orchestra.stop", serde_json::json!({ "conversationId": stop }), cx)).entry());
        }
        self.menu_row(index, top, entries, window, cx);
    }
}

/// Shared by the tab, title and sidebar menus. Deliberately separate from “Scollega”.
pub(crate) fn sidebar_entry(chat: &Conversation) -> Option<Entry> {
    let link = chat.orchestra.as_ref()?;
    let (id, parent, shown) = (chat.id.clone(), link.parent.clone(), link.shown);
    Some(Item::new(if shown { cadrega_i18n::t("shell.orchestra.returnToOrchestra") } else { cadrega_i18n::t("shell.orchestra.showInSidebar") })
        .glyph(if shown { "eyeOff" } else { "eye" })
        .on(move |shell, _, cx| shell.show_orchestra_chat(&id, &parent, !shown, cx)).entry())
}

impl Render for Sheet {
    fn render(&mut self, window: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let (t, mk) = (self.theme.clone(), self.marks);
        let s = self.snap.clone();
        let light = t.mode == crate::kit::css::Mode::Light;
        let (ink, dim, hover) = (t.menu.text, mk.menu_shortcut, t.menu.hover);
        let faint = dim.opacity(0.72);
        let tone = move |tone: Tone| match tone {
            Tone::Quiet => dim,
            Tone::Amber => mk.amber,
            Tone::Red => mk.red,
            Tone::Faint => faint,
        };
        let big = kind(15., 20., 400., Tracking::Body);
        let small = kind(13., 17., 400., Tracking::Body);
        let tint = move |p: &'static str| crate::sidebar::marks::tint(p, ink, light);
        let rule = || crate::kit::elements::separator(&t).mx(px(9.)).my(px((RULE - 1.) / 2.));
        let head_top = PAD + t.menu_sheet.inset();

        // The heading: the mark, «Orchestra», its counts (they give way first), what the work
        // used against its budget (amber from three quarters; a press opens the budget), «⋯».
        let open_head = {
            let (shell, main, snap) = (self.shell.clone(), self.main, s.clone());
            move |_: &ClickEvent, _: &mut Window, cx: &mut App| {
                let (shell, snap) = (shell.clone(), snap.clone());
                let _ = main.update(cx, move |_, window, cx| shell.update(cx, |shell, cx| shell.orchestra_head_menu(&snap, head_top, window, cx)));
            }
        };
        let figure = s.figure.clone().map(|(text, amber)| {
            div()
                .id("figure")
                .flex_none()
                .px(px(4.))
                .rounded(px(6.))
                .typeset(small, t.font)
                .text_color(if amber { mk.amber } else { dim })
                .hover(move |st| st.bg(hover))
                .child(text)
                .on_click(open_head.clone())
        });
        // The counts give way a part at a time, from the last: never a part cut, never a «·» left.
        let counts = {
            let w = |text: &str, k: Type| text_width(window, text, k, t.font);
            let figure_w = s.figure.as_ref().map_or(0., |(f, _)| w(f, small) + 8. + 8.);
            let room = WIDTH - PX - 6. - 15. - 8. - w("Orchestra", kind(15., 20., 650., Tracking::Body)) - 8. - figure_w - 8. - 26.;
            let parts: Vec<&str> = s.counts.split(" · ").collect();
            let mut n = parts.len();
            while n > 1 && w(&parts[..n].join(" · "), small) > room {
                n -= 1;
            }
            parts[..n].join(" · ")
        };
        let head = div()
            .h(px(HEAD))
            .pl(px(PX))
            .pr(px(6.))
            .flex()
            .items_center()
            .gap(px(8.))
            .child(mark(format!("sheet:{}", s.starter), 15., if s.working { ink } else { dim }).working(s.animating))
            .child(div().flex_none().typeset(kind(15., 20., 650., Tracking::Body), t.font).child("Orchestra"))
            .child(div().flex_1().min_w_0().truncate().typeset(small, t.font).text_color(faint).child(counts))
            .children(figure)
            .child(
                div()
                    .id("head-more")
                    .flex()
                    .flex_none()
                    .items_center()
                    .justify_center()
                    .size(px(26.))
                    .rounded(px(7.))
                    .text_color(dim)
                    .hover(move |st| st.bg(hover).text_color(ink))
                    .child(icon("dots").size(px(17.)))
                    .on_click(open_head),
            );

        // «Per te»: what waits for the person, each with what to do about it.
        let mut top_rows: Vec<AnyElement> = Vec::new();
        if !s.allows.is_empty() || !s.for_you.is_empty() {
            top_rows.push(div().h(px(LABEL)).pl(px(PX)).flex().items_center().typeset(kind(13., 17., 600., Tracking::Body), t.font).text_color(mk.amber).child(cadrega_i18n::t("shell.orchestra.forYou")).into_any_element());
            for (i, a) in s.allows.iter().enumerate() {
                let (shell, main, params) = (self.shell.clone(), self.main, a.params.clone());
                top_rows.push(
                    div()
                        .h(px(ALLOW))
                        .pl(px(PX))
                        .pr(px(6.))
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .typeset(small, t.font)
                        .child(div().flex_none().text_color(mk.amber).child(icon("gauge").size(px(16.))))
                        .child(div().flex_1().min_w_0().truncate().text_color(mk.amber).child(a.said.clone()))
                        .child(
                            div()
                                .id(("allow", i))
                                .flex_none()
                                .h(px(24.))
                                .px(px(10.))
                                .flex()
                                .items_center()
                                .rounded(px(12.))
                                .bg(mk.amber.opacity(0.15))
                                .text_color(mk.amber)
                                .hover(move |st| st.bg(mk.amber.opacity(0.26)))
                                .child(a.button.clone())
                                .on_click(move |_: &ClickEvent, _, cx| {
                                    let (shell, params) = (shell.clone(), params.clone());
                                    let _ = main.update(cx, move |_, _, cx| shell.update(cx, |shell, cx| shell.orchestra_command("orchestra.more", params, cx)));
                                }),
                        )
                        .into_any_element(),
                );
            }
            for (i, f) in s.for_you.iter().enumerate() {
                let (shell, main, chat) = (self.shell.clone(), self.main, f.chat.clone());
                top_rows.push(
                    div()
                        .id(("for-you", i))
                        .h(px(ASK))
                        .pl(px(PX))
                        .pr(px(8.))
                        .flex()
                        .gap(px(8.))
                        .rounded(px(8.))
                        .hover(move |st| st.bg(hover))
                        .child(div().flex_none().pt(px(6.5)).child(crate::sidebar::marks::mark(f.provider, tint(f.provider), 16.)))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .flex()
                                .flex_col()
                                .justify_center()
                                .child(
                                    div()
                                        .flex()
                                        .items_center()
                                        .gap(px(7.))
                                        .child({
                                            let col = inner(&t) - PX - 8. - 16. - 8.;
                                            let apri = text_width(window, cadrega_i18n::t("common.open"), kind(13., 17., 500., Tracking::Body), t.font).ceil() + 1.;
                                            div().flex_1().min_w_0().child(fitted(window, &f.title, big, t.font, col - 7. - apri).child(f.title.clone()))
                                        })
                                        .child(div().flex_none().typeset(kind(13., 17., 500., Tracking::Body), t.font).text_color(mk.amber).child(cadrega_i18n::t("common.open"))),
                                )
                                .child(
                                    div()
                                        .flex()
                                        .items_center()
                                        .gap(px(5.))
                                        .typeset(small, t.font)
                                        .child({
                                            let col = inner(&t) - PX - 8. - 16. - 8.;
                                            boxed(fitted(window, &f.line, small, t.font, col).text_color(tone(f.tone)).child(f.line.clone()))
                                        })
                                        .when(f.offered, |d| {
                                            let col = inner(&t) - PX - 8. - 16. - 8.;
                                            let left = col - (text_width(window, &f.line, small, t.font).ceil() + 1.) - 5.;
                                            let offered = cadrega_i18n::t("shell.orchestra.theAgentCanAlsoAnswer");
                                            d.when(left >= 40., |d| d.child(boxed(fitted(window, offered, small, t.font, left).text_color(faint).child(offered))))
                                        }),
                                ),
                        )
                        .on_click(move |_: &ClickEvent, _, cx| {
                            let (shell, chat) = (shell.clone(), chat.clone());
                            let _ = main.update(cx, move |_, _, cx| shell.update(cx, |shell, cx| shell.orchestra_open_chat(&chat, false, cx)));
                        })
                        .into_any_element(),
                );
            }
            top_rows.push(rule().into_any_element());
        }

        // The tree, the scores and the folds.
        let tops = piece_tops(&s, &t);
        let mut rows: Vec<AnyElement> = Vec::new();
        for (i, piece) in s.pieces.iter().enumerate() {
            let top = tops[i];
            rows.push(match piece {
                Piece::Chat(line) => self.chat_row(i, line, top, window, &t, &mk),
                Piece::Fold { key, depth, label, cost, open } => {
                    let (shell, main, key) = (self.shell.clone(), self.main, key.clone());
                    div()
                        .id(("fold", i))
                        .h(px(FOLD))
                        .pl(px(PX + *depth as f32 * INDENT))
                        .pr(px(8.))
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .rounded(px(8.))
                        .typeset(small, t.font)
                        .text_color(faint)
                        .hover(move |st| st.bg(hover))
                        .child(div().flex_none().w(px(16.)).flex().justify_center().child(icon(if *open { "down" } else { "right" }).size(px(13.))))
                        .child(div().flex_1().min_w_0().truncate().child(label.clone()))
                        .children(cost.clone().map(|c| div().flex_none().w(px(58.)).flex().justify_end().child(c)))
                        .on_click(move |_: &ClickEvent, _, cx| {
                            let (shell, key) = (shell.clone(), key.clone());
                            let _ = main.update(cx, move |_, _, cx| shell.update(cx, |shell, cx| shell.orchestra_fold(&key, cx)));
                        })
                        .into_any_element()
                }
                Piece::Finished { id, title, provider, depth, own, took, cost, word } => {
                    let (shell, main, id) = (self.shell.clone(), self.main, id.clone());
                    let mine = match own {
                        0 => None,
                        1 => Some(cadrega_i18n::t("shell.orchestra.withOne").to_string()),
                        n => Some(cadrega_i18n::tf("shell.orchestra.withMany", &[("n", &(n).to_string())])),
                    };
                    div()
                        .id(("finished", i))
                        .h(px(ROW))
                        .pl(px(PX + *depth as f32 * INDENT + FINISHED_IN))
                        .pr(px(8.))
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .rounded(px(8.))
                        .hover(move |st| st.bg(hover))
                        .child(crate::sidebar::marks::mark(provider, tint(provider), 16.))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .flex()
                                .items_center()
                                .gap(px(4.))
                                .child({
                                    let took_w = took.as_ref().map_or(0., |t2| text_width(window, &format!("in {t2}"), small, t.font).ceil() + 1. + 8.);
                                    let word_w = word.as_ref().map_or(0., |(w, _)| (text_width(window, w, small, t.font).ceil() + 1.).min(170.) + 8.);
                                    let middle = inner(&t) - (PX + *depth as f32 * INDENT + FINISHED_IN) - 8. - 16. - 8. - took_w - word_w - 8. - 58.;
                                    let mine_w = mine.as_ref().map_or(0., |m| text_width(window, m, small, t.font).ceil() + 1.);
                                    let room = (middle - if mine_w > 0. { mine_w + 4. } else { 0. }).max(78f32.min(middle));
                                    boxed(fitted(window, title, big, t.font, room).text_color(dim).child(title.clone()))
                                })
                                .children(mine.map(|m| div().flex_shrink().min_w_0().truncate().typeset(small, t.font).text_color(faint).child(m))),
                        )
                        // One that did not end well keeps its word, and why, in its ink.
                        .children(word.clone().map(|(w, tone_of)| {
                            let ink = match tone_of {
                                Tone::Red => mk.red,
                                Tone::Amber => mk.amber,
                                _ => faint,
                            };
                            boxed(fitted(window, &w, small, t.font, 170.).text_color(ink).child(w.clone()))
                        }))
                        .children(took.clone().map(|t2| div().flex_none().typeset(small, t.font).text_color(faint).child(format!("in {t2}"))))
                        .child(div().flex_none().w(px(58.)).flex().justify_end().typeset(small, t.font).text_color(faint).children(cost.clone()))
                        .on_click(move |e: &ClickEvent, _, cx| {
                            let (shell, id, front) = (shell.clone(), id.clone(), e.modifiers().platform);
                            let _ = main.update(cx, move |_, _, cx| shell.update(cx, |shell, cx| shell.orchestra_open_chat(&id, front, cx)));
                        })
                        .into_any_element()
                }
                Piece::Memory { id, title, provider, word } => {
                    let (shell, main, id) = (self.shell.clone(), self.main, id.clone());
                    div()
                        .id(("memory", i))
                        .h(px(ROW))
                        .pl(px(PX + FINISHED_IN))
                        .pr(px(8.))
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .rounded(px(8.))
                        .hover(move |st| st.bg(hover))
                        .child(div().flex_none().opacity(0.55).child(crate::sidebar::marks::mark(provider, tint(provider), 16.)))
                        .child({
                            let word_w = text_width(window, word, small, t.font).ceil() + 1.;
                            let room = inner(&t) - (PX + FINISHED_IN) - 8. - 16. - 8. - 8. - word_w;
                            div().flex_1().min_w_0().child(fitted(window, title, big, t.font, room).text_color(faint).child(title.clone()))
                        })
                        .child(div().flex_none().typeset(small, t.font).text_color(faint).child(*word))
                        // It lives with the original: it opens there, its starter in front.
                        .on_click(move |_: &ClickEvent, _, cx| {
                            let (shell, id) = (shell.clone(), id.clone());
                            let _ = main.update(cx, move |_, _, cx| shell.update(cx, |shell, cx| {
                                shell.sidebar.menu.close(cx);
                                shell.open_started(&id, false, cx);
                            }));
                        })
                        .into_any_element()
                }
                Piece::Score { title, done, total } => div()
                    .h(px(ROW))
                    .pl(px(PX))
                    .pr(px(8.))
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .child(div().flex_none().text_color(dim).child(icon("list").size(px(16.))))
                    .child(div().flex_1().min_w_0().truncate().typeset(kind(14., 20., 600., Tracking::Body), t.font).child(title.clone()))
                    .child(div().flex_none().w(px(58.)).flex().justify_end().typeset(small, t.font).text_color(dim).child(cadrega_i18n::tf("shell.orchestra.progress", &[("done", &(done).to_string()), ("total", &(total).to_string())])))
                    .into_any_element(),
                Piece::Task { title, why } => div()
                    .h(px(ROW))
                    .pl(px(PX + 1.))
                    .pr(px(8.))
                    .flex()
                    .items_center()
                    .gap(px(9.))
                    .text_color(faint)
                    .child(div().flex_none().size(px(14.)).rounded(px(5.)).border_1().border_dashed().border_color(faint))
                    .child(boxed(fitted(window, title, kind(14., 20., 400., Tracking::Body), t.font, 220.).child(title.clone())))
                    .child({
                        let title_w = (text_width(window, title, kind(14., 20., 400., Tracking::Body), t.font).ceil() + 1.).min(220.);
                        let room = inner(&t) - (PX + 1.) - 8. - 14. - 2. * 9. - title_w;
                        boxed(fitted(window, why, small, t.font, room).child(why.clone()))
                    })
                    .into_any_element(),
                Piece::Rule => rule().into_any_element(),
            });
        }
        if s.pieces.is_empty() {
            rows.push(div().h(px(ROW)).pl(px(PX)).flex().items_center().text_color(dim).child(cadrega_i18n::t("shell.sidebar.noChats")).into_any_element());
        }
        crate::kit::elements::surface(&t.menu_sheet, t.corners)
            .size_full()
            .p(px(PAD + t.menu_sheet.inset()))
            .flex()
            .flex_col()
            .text_color(ink)
            .typeset(Type::MENU, t.font)
            .child(head)
            .children(top_rows)
            .children(rows)
    }
}

/// Text that ends in «…» where it does not fit. GPUI sets the ellipsis only for text that knows
/// its width as it is laid out; a box that shrinks in a row is measured without one and then
/// cut, mid-letter (the narrowest scene's titles, 15 November 2026). So the box gets its width
/// here: the text's own, or `room` when that is less; and it stands in a plain box of its own,
/// since a flex row measures its items' text before it knows their width.
fn fitted(window: &Window, text: &str, kind: Type, font: crate::kit::fonts::UiFont, room: f32) -> gpui::Div {
    let natural = text_width(window, text, kind, font).ceil() + 1.;
    div().w(px(natural.min(room.max(0.)))).truncate().typeset(kind, font)
}

/// `fitted` in a row: its plain box, which keeps its width.
fn boxed(inner: impl IntoElement) -> gpui::Div {
    div().flex_none().child(inner)
}

/// The sheet's rows' width, inside its padding and edge.
fn inner(t: &Theme) -> f32 {
    WIDTH - 2. * (PAD + t.menu_sheet.inset())
}

impl Sheet {
    /// A chat of the tree on one line (design D's `compactRowD`): its mark in its provider's
    /// colour, its title (at least nine letters, then the dots), its role (it gives way first),
    /// then its state, its signs with their counts and its figure. A press opens it at the
    /// side, ⌘ in front; hovered, ■ and «⋯» take the place of the state.
    fn chat_row(&self, i: usize, line: &Line, top: f32, window: &mut Window, t: &Theme, mk: &Marks) -> AnyElement {
        let (ink, dim, hover) = (t.menu.text, mk.menu_shortcut, t.menu.hover);
        let faint = dim.opacity(0.72);
        let light = t.mode == crate::kit::css::Mode::Light;
        let small = kind(13., 17., 400., Tracking::Body);
        let state_ink = match line.tone {
            Tone::Quiet => dim,
            Tone::Amber => mk.amber,
            Tone::Red => mk.red,
            Tone::Faint => faint,
        };
        let button = |id: &'static str, glyph: &'static str| {
            div().id(id).flex().flex_none().items_center().justify_center().size(px(26.)).rounded(px(6.)).text_color(dim).hover(move |st| st.bg(hover).text_color(ink)).child(icon(glyph).size(px(16.)))
        };
        let stop = line.state.at_work().then(|| {
            let (shell, main, id) = (self.shell.clone(), self.main, line.id.clone());
            button("stop", "stop").on_click(move |_: &ClickEvent, _, cx| {
                cx.stop_propagation();
                let (shell, id) = (shell.clone(), id.clone());
                let _ = main.update(cx, move |_, _, cx| shell.update(cx, |shell, cx| shell.orchestra_command("orchestra.stop", serde_json::json!({ "conversationId": id }), cx)));
            })
        });
        let more = {
            let (shell, main, line) = (self.shell.clone(), self.main, line.clone());
            button("more", "dots").on_click(move |_: &ClickEvent, _, cx| {
                cx.stop_propagation();
                let (shell, line) = (shell.clone(), line.clone());
                let _ = main.update(cx, move |_, window, cx| shell.update(cx, |shell, cx| shell.orchestra_row_menu(i, line, top, window, cx)));
            })
        };
        // The signs: what the chat runs itself now, each with its count.
        let sign = |what: AnyElement, n: usize| div().flex().items_center().gap(px(2.)).child(what).child(n.to_string()).into_any_element();
        let mut signs: Vec<AnyElement> = Vec::new();
        if line.signs.agents > 0 {
            signs.push(sign(icon("codexRobot").size(px(12.)).into_any_element(), line.signs.agents));
        }
        if line.signs.jobs > 0 {
            signs.push(sign(icon("terminal").size(px(12.)).into_any_element(), line.signs.jobs));
        }
        if line.signs.chats > 0 {
            signs.push(sign(mark(format!("sign:{}", line.id), 11., dim).into_any_element(), line.signs.chats));
        }
        // What the title and the role have between the mark and the state: the role gives way
        // first, then the title, which keeps nine letters at least.
        let digits = kind(12., 16., 400., Tracking::Body);
        let signs_w: f32 = [line.signs.agents, line.signs.jobs, line.signs.chats].iter().filter(|n| **n > 0).map(|n| 12. + 2. + text_width(window, &n.to_string(), digits, t.font)).sum::<f32>() + 8. * signs.len().saturating_sub(1) as f32;
        let cluster = (text_width(window, &line.word, small, t.font).ceil() + 1. + if signs.is_empty() { 0. } else { 8. + signs_w }).min(196.);
        let middle = inner(t) - (PX + line.depth as f32 * INDENT) - 8. - 16. - 3. * 8. - cluster - 50.;
        let big15 = kind(15., 20., 400., Tracking::Body);
        let title_nat = text_width(window, &line.title, big15, t.font).ceil() + 1.;
        let role_nat = if line.role.is_empty() { 0. } else { text_width(window, &line.role, small, t.font).ceil().min(120.) + 1. };
        let role_w = (role_nat > 0.).then(|| role_nat.min(middle - title_nat - 7.)).filter(|w| *w >= 28.);
        let title_room = (middle - role_w.map_or(0., |w| w + 7.)).max(78f32.min(middle));
        let (shell, main, open_id) = (self.shell.clone(), self.main, line.id.clone());
        let tops = self.tops.clone();
        div()
            .id(i)
            .group("orow")
            .relative()
            .h(px(ROW))
            .pl(px(PX + line.depth as f32 * INDENT))
            .pr(px(8.))
            .flex()
            .items_center()
            .gap(px(8.))
            .rounded(px(8.))
            .hover(move |st| st.bg(hover))
            .child(crate::sidebar::marks::mark(line.provider, crate::sidebar::marks::tint(line.provider, ink, light), 16.))
            .child(
                // Centred, not on the baseline: GPUI measures a baseline's text without its
                // width, and text measured so is cut, never ended with «…».
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .items_center()
                    .gap(px(7.))
                    .child(boxed(fitted(window, &line.title, big15, t.font, title_room).child(line.title.clone())))
                    .children(role_w.map(|w| boxed(fitted(window, &line.role, small, t.font, w).text_color(faint).child(line.role.clone())))),
            )
            .child(
                div()
                    .flex_none()
                    .max_w(px(196.))
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .typeset(small, t.font)
                    .group_hover("orow", |st| st.invisible())
                    // Its word, with why when it did not end well: it ends in «…» where the
                    // cluster's room ends (`fitted`), its signs kept.
                    .child(boxed(fitted(window, &line.word, small, t.font, 196. - if signs.is_empty() { 0. } else { 8. + signs_w }).text_color(state_ink).child(line.word.clone())))
                    .when(!signs.is_empty(), |d| d.child(div().flex_none().flex().items_center().gap(px(8.)).typeset(kind(12., 16., 400., Tracking::Body), t.font).text_color(dim).children(signs))),
            )
            .child(div().flex_none().w(px(50.)).flex().justify_end().typeset(small, t.font).text_color(dim).group_hover("orow", |st| st.invisible()).children(line.figure.clone()))
            .child(div().absolute().right(px(4.)).top_0().bottom_0().flex().items_center().gap(px(2.)).invisible().group_hover("orow", |st| st.visible()).children(stop).child(more))
            .child({
                let id = line.id.clone();
                gpui::canvas(move |b, _, _| { tops.borrow_mut().insert(id, b); }, |_, _, _, _| {}).absolute().size_full()
            })
            .on_click(move |e: &ClickEvent, _, cx| {
                let (id, front) = (open_id.clone(), e.modifiers().platform);
                let shell = shell.clone();
                let _ = main.update(cx, move |_, _, cx| shell.update(cx, |shell, cx| shell.orchestra_open_chat(&id, front, cx)));
            })
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn chat(id: &str, created: f64, patch: serde_json::Value) -> Conversation {
        let mut v = json!({ "id": id, "title": id.to_uppercase(), "cwd": "/w", "provider": "claude", "model": "opus", "state": "idle", "updatedAt": created, "createdAt": created });
        v.as_object_mut().unwrap().extend(patch.as_object().unwrap().clone());
        serde_json::from_value(v).unwrap()
    }
    fn started(id: &str, created: f64, parent: &str, link: serde_json::Value) -> Conversation {
        let mut l = json!({ "parent": parent, "root": "p" });
        l.as_object_mut().unwrap().extend(link.as_object().unwrap().clone());
        chat(id, created, json!({ "orchestra": l }))
    }
    fn done() -> serde_json::Value {
        json!({ "report": { "status": "completed" } })
    }
    fn live() -> serde_json::Value {
        json!({ "live": { "runId": "r", "turnId": "t" } })
    }
    #[test]
    fn orchestra_marks_follow_the_child_while_the_conductor_and_its_own_work_rest() {
        let root = chat("p", 1., json!({"runId":"parent-run","state":"running","silent":true}));
        let mut child = started("kid", 2., "p", live());
        child.run_id = Some("child-run".into());
        let mut model = crate::model::Model::new("http://127.0.0.1:1","test").unwrap();
        let mut bootstrap: cadrega_core_client::Bootstrap = serde_json::from_value(json!({
            "conversations":[],"providers":[],"defaultCwd":"/w","approvals":[],
        })).unwrap();
        for silent in [false,true,false] {
            child.silent = silent;
            bootstrap.conversations = vec![root.clone(),child.clone()];
            model.state.bootstrap(model.state.since(),bootstrap.clone());
            let parent = model.state.conversation("p").unwrap();
            let badge = Orchestras::new(&model.state.conversations).indicator("p").unwrap();
            let sheet = snapshot(&model.state.conversations,"p",&Told::default(),0.,0.,&HashSet::new());
            assert!(sheet.working && parent.chats_at_work, "the work can still be stopped");
            assert_eq!((badge.working,sheet.animating,parent.chats_animating), (!silent,!silent,!silent));
            assert_eq!(model.picture_moves(parent), !silent, "the Panoramica follows movement in this chat's picture");
        }
    }

    fn kinds(s: &Snapshot) -> Vec<String> {
        s.pieces
            .iter()
            .map(|p| match p {
                Piece::Chat(l) => format!("{}{} {}", "  ".repeat(l.depth), l.id, l.word),
                Piece::Fold { depth, label, open, .. } => format!("{}{} {label}", "  ".repeat(*depth), if *open { "v" } else { ">" }),
                Piece::Finished { id, own, took, .. } => format!("= {id} {own} {}", took.clone().unwrap_or_default()),
                Piece::Memory { id, word, .. } => format!("~ {id} {word}"),
                Piece::Score { title, done, total } => format!("# {title} {done} di {total}"),
                Piece::Task { title, why } => format!("- {title}: {why}"),
                Piece::Rule => "---".into(),
            })
            .collect()
    }

    #[test]
    fn s12_two_branches_one_finished_each_level_folds_its_own() {
        // designs.mjs s12: Revisione waits for its chats, Controllo has finished under it;
        // Documentazione's branch (with Esempi) and Test have all ended.
        let all = vec![
            chat("p", 0., json!({})),
            started("rev", 1., "p", json!({ "held": { "status": "completed" }, "role": "revisione" })),
            started("a11y", 2., "rev", done()),
            started("sec", 3., "rev", json!({ "held": { "status": "completed" } })),
            started("wauth", 4., "sec", live()),
            started("docs", 5., "p", done()),
            started("ex", 6., "docs", done()),
            started("e2e", 7., "p", done()),
        ];
        let s = snapshot(&all, "p", &Told::default(), 0., 0., &HashSet::new());
        assert_eq!(kinds(&s), ["rev Aspetta le sue chat", "  sec Aspetta le sue chat", "    wauth Al lavoro", "  > 1 finita", "> 3 finite"]);
        assert_eq!(s.counts, "3 al lavoro · 4 finite");
        // Revisione's sign: its own chats that have not ended (one: Sicurezza).
        let rev = s.pieces.iter().find_map(|p| if let Piece::Chat(l) = p { (l.id == "rev").then_some(l.clone()) } else { None }).unwrap();
        assert_eq!((rev.signs, rev.role.as_str()), (Signs { agents: 0, jobs: 0, chats: 1 }, "revisione"));
        // Opened, a level's finished say their title, how many chats of their own, how long.
        let told = Told::read(&json!({ "chats": [{ "id": "docs", "key": "docs", "startedAt": 0, "endedAt": 570_000, "spent": { "tokens": 300000, "cost": 1.22 } }] }));
        let opened = snapshot(&all, "p", &told, 0., 0., &HashSet::from(["done:p".to_string()]));
        assert_eq!(kinds(&opened)[4..], ["v 3 finite", "= docs 1 9m", "= e2e 0 "]);
        // The sheet is as tall as what is open.
        let theme = Theme::flat_dark();
        assert_eq!(height(&opened, &theme) - height(&s, &theme), 2. * ROW);
    }

    #[test]
    fn s1_all_finished_says_it_in_the_heading_and_folds_the_chats() {
        let all = vec![chat("p", 0., json!({})), started("rev", 1., "p", done()), started("a11y", 2., "rev", done()), started("e2e", 3., "p", done()), started("docs", 4., "p", done())];
        let told = Told::read(&json!({ "chats": [], "tree": { "spent": { "tokens": 1600000, "cost": 8.57 }, "budget": { "limit": 15, "more": 0, "own": true },
            "work": { "startedAt": 0, "chats": 4, "atWork": 0, "endedAt": 1_500_000 } } }));
        let mut root = all.clone();
        root[0].orchestra_budget = Some(15.);
        let s = snapshot(&root, "p", &told, 0., 0., &HashSet::new());
        assert_eq!((s.counts.as_str(), s.figure.clone(), s.working), ("Finito · 4 chat in 25 min", Some(("$8.57 di $15".to_string(), false)), false));
        assert_eq!(kinds(&s), ["> 4 finite"]);
        assert!(s.for_you.is_empty() && s.allows.is_empty());
    }

    #[test]
    fn s3_s5_per_te_holds_only_what_only_the_person_can_unblock() {
        let now = 1_763_100_000_000.;
        let mut all = vec![
            chat("p", 0., json!({ "orchestraAsks": [
                { "chat": "e2e", "at": 2, "kind": "permission", "question": "Bash: pnpm test --filter core" },
                { "chat": "rev", "at": 3, "kind": "question", "question": "Uso il branch main o apro codex/login?", "offered": true }
            ] })),
            started("rev", 1., "p", live()),
            started("e2e", 2., "p", live()),
            started("bench", 3., "p", live()),
            started("docs", 4., "p", json!({ "report": { "status": "failed", "failure": { "class": "usage_limit", "message": "x", "resetAt": now + 3_600_000.0 } } })),
            started("a11y", 5., "rev", json!({ "report": { "status": "completed" }, "budget": 5, "overBudget": { "at": 1, "spent": 5.4 } })),
            started("i18n", 6., "p", json!({ "pending": { "text": "x", "at": 1 }, "priority": 1 })),
        ];
        all[4].provider = cadrega_core_client::Provider::Grok;
        let told = Told::read(&json!({ "chats": [
            { "id": "bench", "key": "bench", "doing": "Esegue pnpm bench", "stalled": now - 12. * 60_000., "jobs": 1, "spent": { "tokens": 640000, "cost": 2.88 } },
            { "id": "docs", "key": "docs", "state": "failed", "settled": true, "unread": true, "account": "Lavoro", "failure": { "class": "usage_limit", "message": "x", "resetAt": now + 3_600_000.0 } },
            { "id": "a11y", "key": "a11y", "state": "completed", "settled": true, "notes": 2, "budget": 5, "overBudget": true }
        ], "tree": { "spent": { "tokens": 2300000, "cost": 11.5 }, "budget": { "limit": 15, "more": 0 } } }));
        let s = snapshot(&all, "p", &told, 15., now, &HashSet::new());
        // «Per te»: only the two that ask. A usage limit, a stall, a branch past its budget are
        // their starter's to decide on.
        let fy: Vec<(&str, &str, Tone)> = s.for_you.iter().map(|f| (f.chat.as_str(), f.line.as_str(), f.tone)).collect();
        assert_eq!(fy, [("rev", "Uso il branch main o apro codex/login?", Tone::Amber), ("e2e", "chiede un permesso: Bash: pnpm test --filter core", Tone::Amber)]);
        assert!(s.for_you[0].offered && !s.for_you[1].offered);
        // Each chat once: the two that ask are not in the tree, and the chat «Revisione» started
        // stands in its place. The stall in amber on its own row; the failure in red, with why,
        // while its starter has not read it; the branch past its budget, read, among the finished.
        let rows = kinds(&s);
        assert_eq!(rows.len(), 4);
        assert_eq!(rows[..2], ["bench Ferma da 12 min", "i18n In coda · prima"]);
        assert!(rows[2].starts_with("docs Non riuscita · limite d'uso di Lavoro, si azzera"), "{}", rows[2]);
        assert_eq!(rows[3], "> 1 finita");
        let tone = |id: &str| s.pieces.iter().find_map(|p| if let Piece::Chat(l) = p { (l.id == id).then_some(l.tone) } else { None });
        assert_eq!((tone("bench"), tone("docs")), (Some(Tone::Amber), Some(Tone::Red)));
        let bench = s.pieces.iter().find_map(|p| if let Piece::Chat(l) = p { (l.id == "bench").then_some(l.clone()) } else { None }).unwrap();
        assert_eq!((bench.signs.jobs, bench.figure.as_deref()), (1, Some("$2.88")));
        assert_eq!(s.figure, Some(("$11.50 di $15".to_string(), true)));
        assert_eq!(s.counts, "1 al lavoro · 2 chiedono una risposta · 1 in coda · 1 non riuscita · 1 finita");
    }

    #[test]
    fn s6_s7_a_fork_s_copies_and_memories() {
        // Copies: the one at work at the cut and the one that never started stay in sight, faint;
        // the finished one folds.
        let copies = vec![
            chat("p", 0., json!({})),
            started("cr", 1., "p", json!({ "report": { "status": "interrupted", "reason": "fork" } })),
            started("api", 2., "p", done()),
            started("doc", 3., "p", json!({ "report": { "status": "interrupted", "reason": "fork", "unstarted": true } })),
        ];
        let s = snapshot(&copies, "p", &Told::default(), 0., 0., &HashSet::new());
        assert_eq!(kinds(&s), ["cr Fermata · interrotta dal fork", "doc Fermata · mai partita", "> 1 finita"]);
        assert!(s.pieces.iter().all(|p| !matches!(p, Piece::Chat(l) if l.tone != Tone::Faint)));
        // Memories: the fork made without the chats remembers them, in one fold, in the past.
        let mut fork = vec![
            chat("orig", 0., json!({})),
            started("m1", 1., "orig", live()),
            chat("p", 2., json!({ "orchestraForked": { "mode": "leave", "chats": [{ "id": "m1", "key": "a", "title": "M1", "state": "running" }, { "id": "m2", "key": "b", "title": "Documentazione", "state": "failed" }] } })),
            started("own", 3., "p", live()),
        ];
        fork[1].orchestra.as_mut().unwrap().root = "orig".into();
        let closed = snapshot(&fork, "p", &Told::default(), 0., 0., &HashSet::new());
        assert_eq!(kinds(&closed), ["own Al lavoro", "> 2 ricordi della chat originale"]);
        let open = snapshot(&fork, "p", &Told::default(), 0., 0., &HashSet::from(["memories".to_string()]));
        assert_eq!(kinds(&open)[2..], ["~ m1 Era al lavoro", "~ m2 Non riuscita"]);
    }

    #[test]
    fn s10_s11_a_chat_that_answered_and_still_runs_is_not_finished() {
        let all = vec![chat("p", 0., json!({})), started("bench", 1., "p", live()), started("rev", 2., "p", live())];
        let told = Told::read(&json!({ "chats": [
            { "id": "bench", "key": "b", "state": "running", "lingers": true, "jobs": 1, "settled": false },
            { "id": "rev", "key": "r", "state": "running", "agents": 2, "jobs": 1, "settled": false }
        ] }));
        let s = snapshot(&all, "p", &told, 0., 0., &HashSet::new());
        assert_eq!(kinds(&s), ["bench Aspetta un suo processo", "rev Al lavoro"]);
        let rev = s.pieces.iter().find_map(|p| if let Piece::Chat(l) = p { (l.id == "rev").then_some(l.clone()) } else { None }).unwrap();
        assert_eq!(rev.signs, Signs { agents: 2, jobs: 1, chats: 0 });
        // The core says settled: a chat whose turn ended but still has a process is not finished.
        let ended = vec![chat("p", 0., json!({})), started("bench", 1., "p", done())];
        let told = Told::read(&json!({ "chats": [{ "id": "bench", "key": "b", "state": "completed", "jobs": 1, "settled": false }] }));
        assert_eq!(kinds(&snapshot(&ended, "p", &told, 0., 0., &HashSet::new())), ["bench Aspetta un suo processo"]);
        let told = Told::read(&json!({ "chats": [{ "id": "bench", "key": "b", "state": "running", "lingers": true, "jobs": 2, "settled": false }] }));
        assert_eq!(kinds(&snapshot(&all[..2], "p", &told, 0., 0., &HashSet::new())), ["bench Aspetta i suoi processi"]);
        // A chat the person took as their own: with what ended badly, faint, «Scollegata».
        let mine = vec![chat("p", 0., json!({})), started("rev", 1., "p", live()), chat("own", 2., json!({}))];
        let told = Told::read(&json!({ "chats": [{ "id": "rev", "key": "r", "state": "running", "settled": false }, { "id": "own", "key": "o", "state": "detached", "detached": true }] }));
        let s = snapshot(&mine, "p", &told, 0., 0., &HashSet::new());
        assert_eq!(kinds(&s), ["rev Al lavoro", "own Scollegata"]);
        assert!(matches!(&s.pieces[1], Piece::Chat(l) if l.tone == Tone::Faint));
    }

    #[test]
    fn s8_a_score_counts_only_what_succeeded_and_says_why_tasks_wait() {
        let all = vec![
            chat("p", 0., json!({ "scores": [{ "id": "mig", "title": "Migrazione a passkey", "tasks": [
                { "id": "an", "title": "Analisi", "needs": [], "state": "started", "chat": "an" },
                { "id": "db", "title": "Schema del database", "needs": [], "state": "started", "chat": "db" },
                { "id": "mig", "title": "Migrazione dei dati", "needs": [], "state": "started", "chat": "mig" },
                { "id": "api", "title": "API di registrazione", "needs": ["db"], "state": "blocked" },
                { "id": "old", "title": "Pulizia", "needs": ["mig"], "state": "skipped", "skippedFor": "mig" }
            ] }] })),
            started("an", 1., "p", done()),
            started("db", 2., "p", live()),
            started("mig", 3., "p", json!({ "report": { "status": "failed" } })),
            started("e2e", 4., "p", done()),
        ];
        let s = snapshot(&all, "p", &Told::default(), 0., 0., &HashSet::new());
        assert_eq!(
            kinds(&s),
            [
                "# Migrazione a passkey 1 di 5",
                "db Al lavoro",
                "mig Non riuscita",
                "> 1 finita",
                "- API di registrazione: Aspetta «Schema del database»",
                "- Pulizia: Parte se «Migrazione dei dati» riesce",
                "---",
                "> 1 finita",
            ]
        );
    }

    #[test]
    fn what_did_not_end_well_is_in_sight_while_it_is_news_then_among_the_finished() {
        // The owner (15 November 2026): failed chats «rimangono aperte… dovrebbero finire poi
        // nelle terminate». While its starter has not read it, the failure is in sight at its
        // level, in red with why, and so is the chat above it; the heading counts it.
        let all = vec![
            chat("p", 0., json!({})),
            started("rev", 1., "p", done()),
            started("sec", 2., "rev", json!({ "report": { "status": "failed", "failure": { "class": "transport", "message": "x" } } })),
            started("e2e", 3., "p", done()),
        ];
        let told = |unread: bool| {
            Told::read(&json!({ "chats": [
                { "id": "rev", "key": "rev", "state": "completed", "settled": true, "chats": 1, "chatsAtWork": 0, "under": [{ "id": "sec", "key": "sec", "state": "failed", "settled": true, "unread": unread, "failure": { "class": "transport", "message": "x" } }] },
                { "id": "e2e", "key": "e2e", "state": "completed", "settled": true }
            ], "tree": { "budget": { "limit": 15, "more": 0 }, "work": { "startedAt": 0, "chats": 3, "atWork": 0, "endedAt": 60000 } } }))
        };
        let news = snapshot(&all, "p", &told(true), 15., 0., &HashSet::new());
        assert_eq!(kinds(&news), ["rev Finita", "  sec Non riuscita · connessione interrotta", "> 1 finita"]);
        assert_eq!(news.counts, "1 non riuscita · 1 finita");
        assert!(news.for_you.is_empty());
        // Read: one of the finished, with the chat above it, and the fold says how many did not
        // end well; opened, its row keeps its red word and why.
        let read = snapshot(&all, "p", &told(false), 15., 0., &HashSet::new());
        assert_eq!(kinds(&read), ["> 3 finite · 1 non riuscita"]);
        assert_eq!(read.counts, "Finito · 3 chat in 1 min");
        let level = vec![chat("p", 0., json!({})), started("doc", 1., "p", json!({ "report": { "status": "failed", "read": true, "failure": { "class": "transport", "message": "x" } } })), started("e2e", 2., "p", done())];
        let read_told = Told::read(&json!({ "chats": [{ "id": "doc", "key": "doc", "state": "failed", "settled": true, "failure": { "class": "transport", "message": "x" } }, { "id": "e2e", "key": "e2e", "state": "completed", "settled": true }] }));
        let open = snapshot(&level, "p", &read_told, 15., 0., &HashSet::from(["done:p".to_string()]));
        assert_eq!(kinds(&open)[0], "v 2 finite · 1 non riuscita");
        let word = open.pieces.iter().find_map(|p| if let Piece::Finished { word: Some(w), .. } = p { Some(w.clone()) } else { None });
        assert_eq!(word, Some(("Non riuscita · connessione interrotta".to_string(), Tone::Red)));
        // Not settled yet (its session still lives): news all the same.
        let all_unsettled = Told::read(&json!({ "chats": [{ "id": "rev", "key": "rev", "state": "completed", "settled": false, "under": [{ "id": "sec", "key": "sec", "state": "failed", "settled": false }] }] }));
        assert!(kinds(&snapshot(&all, "p", &all_unsettled, 15., 0., &HashSet::new())).iter().any(|r| r.starts_with("  sec Non riuscita")));
        // No dollars known yet: the budget alone.
        assert_eq!(news.figure, Some(("budget $15".to_string(), false)));
        // Held with no chat of its own at work: what its session keeps, never «Aspetta le sue chat».
        let held = vec![chat("p", 0., json!({})), started("a", 1., "p", json!({ "held": { "status": "completed" } }))];
        let told = |agents: u32| Told::read(&json!({ "chats": [{ "id": "a", "key": "a", "state": "waiting", "settled": false, "chats": 1, "chatsAtWork": 0, "agents": agents }] }));
        assert_eq!(kinds(&snapshot(&held, "p", &told(2), 0., 0., &HashSet::new())), ["a Aspetta i suoi subagenti"]);
        assert_eq!(kinds(&snapshot(&held, "p", &told(0), 0., 0., &HashSet::new())), ["a Al lavoro"]);
    }

    #[test]
    fn per_te_holds_an_account_to_sign_in_to_until_the_person_opens_that_chat() {
        let failed = |read_at: Option<f64>| {
            let mut c = started("doc", 1., "p", json!({ "report": { "status": "failed", "at": 10, "read": true, "failure": { "class": "auth", "message": "x" } } }));
            c.read_at = read_at;
            vec![chat("p", 0., json!({})), c, started("kid", 2., "doc", live())]
        };
        let told = Told::default();
        let s = snapshot(&failed(None), "p", &told, 0., 0., &HashSet::new());
        let fy: Vec<(&str, &str, Tone)> = s.for_you.iter().map(|f| (f.chat.as_str(), f.line.as_str(), f.tone)).collect();
        assert_eq!(fy, [("doc", "Non riuscita · l'account ha bisogno di te", Tone::Red)]);
        // Each chat once: not in the tree while it is in «Per te»; the chat it started in its place.
        assert_eq!(kinds(&s), ["kid Al lavoro"]);
        assert_eq!(Orchestras::new(&failed(None)).indicator("p").map(|i| (i.for_you, i.wants())), Some((1, true)));
        // Opened by the person: back in its place, its starter's like any failure (read: finished).
        let s = snapshot(&failed(Some(11.)), "p", &told, 0., 0., &HashSet::new());
        assert!(s.for_you.is_empty());
        assert_eq!(kinds(&s), ["doc Non riuscita · l'account ha bisogno di te", "  kid Al lavoro"]);
        assert_eq!(Orchestras::new(&failed(Some(11.))).indicator("p").map(|i| i.for_you), Some(0));
    }

    #[test]
    fn a_score_counts_as_the_core_says_and_a_fork_s_copies_at_rest_have_no_time() {
        let all = vec![
            chat("p", 0., json!({ "scores": [{ "id": "mig", "title": "Migrazione", "tasks": [
                { "id": "a", "title": "A", "needs": [], "state": "started", "chat": "a" },
                { "id": "b", "title": "B", "needs": [], "state": "started", "chat": "b" }
            ] }] })),
            started("a", 1., "p", done()),
            started("b", 2., "p", live()),
        ];
        // The chat completed but its process still runs: the core does not count it yet.
        let told = Told::read(&json!({ "chats": [], "scores": [{ "id": "mig", "progress": { "completed": 0, "ended": 0 } }] }));
        assert_eq!(kinds(&snapshot(&all, "p", &told, 0., 0., &HashSet::new()))[0], "# Migrazione 0 di 2");
        assert_eq!(kinds(&snapshot(&all, "p", &Told::default(), 0., 0., &HashSet::new()))[0], "# Migrazione 1 di 2");
        // A fork whose chats are copies at rest: finished, and no «in 0 min».
        let fork = vec![
            chat("f", 0., json!({ "orchestraForked": { "mode": "copy", "chats": [{ "id": "x", "key": "x", "title": "X", "copy": "x2" }] } })),
            started("x2", 1., "f", done()),
        ];
        let told = Told::read(&json!({ "chats": [{ "id": "x2", "key": "x", "state": "completed", "settled": true }], "tree": { "work": { "startedAt": 0, "chats": 1, "atWork": 0, "endedAt": 1000 } } }));
        assert_eq!(snapshot(&fork, "f", &told, 0., 0., &HashSet::new()).counts, "Finito · 1 chat");
    }

    #[test]
    fn the_work_s_budget_is_its_own_none_or_the_setting_s() {
        let all = |own: Option<f64>| {
            let mut p = chat("p", 0., json!({}));
            p.orchestra_budget = own;
            vec![p, started("a", 1., "p", done())]
        };
        let told = |budget: serde_json::Value| Told::read(&json!({ "chats": [], "tree": { "spent": { "tokens": 1000, "cost": 2 }, "budget": budget } }));
        let none = HashSet::new();
        let s = snapshot(&all(None), "p", &told(json!({ "limit": 15, "more": 0 })), 15., 0., &none);
        assert_eq!((s.own, s.budget, s.figure.clone()), (None, Some(15.), Some(("$2.00 di $15".into(), false))));
        // Nothing known yet against a budget: «budget $15», never «$0.00 di $15».
        assert_eq!(snapshot(&all(None), "p", &Told::default(), 15., 0., &none).figure, Some(("budget $15".into(), false)));
        // No budget: the dollars alone.
        let n = snapshot(&all(Some(0.)), "p", &told(json!({ "limit": 0, "more": 0, "own": true })), 15., 0., &none);
        assert_eq!((n.own, n.budget, n.figure), (Some(0.), None, Some(("$2.00".into(), false))));
        let checked = |own, setting| budget_entries(own, setting).into_iter().filter(|e| e.2).map(|e| (e.0, e.1)).collect::<Vec<_>>();
        assert_eq!(checked(None, 15.), [("Come nelle impostazioni ($15)".to_string(), None)]);
        assert_eq!(checked(Some(0.), 15.), [("Nessuno".to_string(), Some(0.))]);
        assert_eq!(checked(Some(7.5), 0.), [("$7.50".to_string(), Some(7.5))]);
        assert_eq!(budget_entries(None, 0.).into_iter().map(|e| e.0).collect::<Vec<_>>(), ["Nessuno", "$5", "$10", "$25", "$50", "$100"]);
        assert_eq!((took_label(1_084_000.), took_label(40_000.), took_label(3_900_000.), work_label(1_500_000.), work_label(3_900_000.), work_label(7_000.)), ("18m".into(), "40s".into(), "1h 5m".into(), "25 min".into(), "1 h 5 min".into(), "7 s".into()));
    }
}
