//! Chats an agent started (docs/orchestra.md), as the sidebar shows them: not rows of their
//! own but a tree under the chat whose agent started them, behind an indicator at the end of
//! that chat's row, and listed whole in its dropdown. Read from the chats the window holds:
//! every window has every chat, so nothing here asks the core.
//!
//! Which started chats ask the person something has one source: `orchestraAsks`, which the
//! core keeps on each tree's first chat (`asking`). The approvals the window holds are the
//! chats' own; the sidebar no longer guesses a started chat's question from them.
use cadrega_core_client::{Conversation, OrchestraAsk, OrchestraSpent, TurnFailure};
use std::collections::{HashMap, HashSet};

/// The chats that ask the person something, from every tree's first chat (`orchestraAsks`).
pub fn asking(all: &[Conversation]) -> HashSet<&str> {
    all.iter().flat_map(|c| c.orchestra_asks.iter().map(|a| a.chat.as_str())).collect()
}

/// Where a started chat stands (`stateOf` and `presenceOf` in orchestra.ts).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChatState {
    /// No place was free yet: it starts when one is.
    Queued,
    Running,
    /// In a turn and waiting for the person: a question or a permission.
    Asks,
    /// Its own turn ended; chats it started still work.
    Waiting,
    Completed,
    Failed,
    Interrupted,
    /// Nothing to tell: no turn yet, or the last one's ending is gone.
    Idle,
}

impl ChatState {
    /// `asking`: the chats that ask the person, as `asking` reads them.
    pub fn of(c: &Conversation, asking: &HashSet<&str>) -> Self {
        Self::of_by(c, |id| asking.contains(id))
    }

    /// `of`, with whether a chat asks the person told by `asks` (by its id): a tree's walk reads
    /// its own asks without gathering them in a set first.
    pub fn of_by(c: &Conversation, asks: impl Fn(&str) -> bool) -> Self {
        let Some(link) = c.orchestra.as_ref() else { return ChatState::Idle };
        let there = |v: &Option<serde_json::Value>| v.as_ref().is_some_and(|v| !v.is_null());
        if there(&link.live) {
            return if asks(c.id.as_str()) { ChatState::Asks } else { ChatState::Running };
        }
        if there(&link.pending) {
            return ChatState::Queued;
        }
        if there(&link.held) {
            return ChatState::Waiting;
        }
        match link.report.as_ref().map(|r| r.status.as_str()) {
            Some("completed") => ChatState::Completed,
            Some("failed") => ChatState::Failed,
            Some("interrupted") => ChatState::Interrupted,
            _ => ChatState::Idle,
        }
    }

    /// Not done: waiting for a place, in a turn, or waiting for chats of its own.
    pub fn at_work(self) -> bool {
        matches!(self, ChatState::Queued | ChatState::Running | ChatState::Asks | ChatState::Waiting)
    }

    /// The state's word at a line's start (design D's vocabulary, the same in the sidebar's
    /// menu, the activity panel and Subagenti): one word per state.
    pub fn word(self) -> &'static str {
        match self {
            ChatState::Queued => cadrega_i18n::t("shell.orchestra.queued"),
            ChatState::Running => cadrega_i18n::t("shell.orchestra.working"),
            ChatState::Asks => cadrega_i18n::t("shell.orchestra.needsAnswer"),
            ChatState::Waiting => cadrega_i18n::t("shell.orchestra.waitingForItsChats"),
            ChatState::Completed => cadrega_i18n::t("shell.orchestra.finished"),
            ChatState::Failed => cadrega_i18n::t("shell.orchestra.failed"),
            ChatState::Interrupted => cadrega_i18n::t("shell.orchestra.stopped"),
            ChatState::Idle => cadrega_i18n::t("shell.orchestra.idle"),
        }
    }

    /// The same word inside a line, after a title (the timeline's rows, a side chat's header).
    pub fn label(self) -> &'static str {
        match self {
            ChatState::Queued => cadrega_i18n::t("shell.orchestra.queuedLower"),
            ChatState::Running => cadrega_i18n::t("shell.orchestra.running"),
            ChatState::Asks => cadrega_i18n::t("shell.orchestra.needsAResponse"),
            ChatState::Waiting => cadrega_i18n::t("shell.orchestra.waitingForChatsLower"),
            ChatState::Completed => cadrega_i18n::t("shell.orchestra.finishedOne"),
            ChatState::Failed => cadrega_i18n::t("shell.orchestra.failedOne"),
            ChatState::Interrupted => cadrega_i18n::t("shell.orchestra.stoppedOne"),
            ChatState::Idle => "",
        }
    }
}

/// What a fork's memory of a chat says, in the past: the state it had at the cut (`MEMORY`).
pub fn memory_word(state: &str) -> &'static str {
    match state {
        "running" => cadrega_i18n::t("shell.orchestra.wasWorking"),
        "queued" => cadrega_i18n::t("shell.orchestra.wasQueued"),
        "waiting" => cadrega_i18n::t("shell.orchestra.wasWaitingForItsChats"),
        "approval" => cadrega_i18n::t("shell.orchestra.neededAResponse"),
        "completed" => cadrega_i18n::t("shell.orchestra.finished"),
        "failed" => cadrega_i18n::t("shell.orchestra.failed"),
        "interrupted" => cadrega_i18n::t("shell.orchestra.stopped"),
        _ => "",
    }
}

/// A word that begins a line, from the same word inside one.
pub fn capitalised(word: &str) -> String {
    let mut chars = word.chars();
    chars.next().map_or_else(String::new, |c| c.to_uppercase().chain(chars).collect())
}

/// What a starter's row carries at its end: how many chats belong to it, and whether any works.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Indicator {
    /// The chats of the tree under it, at every depth.
    pub count: usize,
    pub working: bool,
    /// The chats that have not ended (design D: at work, queued, waiting for their own).
    pub active: usize,
    /// What waits for the person («Per te»): chats that ask, failed, stuck, past their budget,
    /// and the work's budget used.
    pub for_you: usize,
    /// Its tree is full: a start was refused, and the person may allow it more.
    pub full: bool,
    /// How many of its chats ask the person something now.
    pub asks: usize,
    /// Its tree has used its budget (`orchestraOver`): nothing starts until the person allows more.
    pub over: bool,
    /// Unread answers from started chats currently held back on this starter (`orchestraHeld.count`).
    pub held: usize,
}

impl Indicator {
    /// Something here waits for the person: the mark in the amber of a chat that asks.
    pub fn wants(&self) -> bool {
        self.for_you > 0 || self.asks > 0 || self.full || self.over || self.held > 0
    }

    /// The number at the mark (`indicatorD`): what waits for the person while anything does,
    /// else the chats that have not ended, else, all over, how many there were.
    pub fn number(&self) -> usize {
        if self.for_you > 0 {
            self.for_you
        } else if self.active > 0 {
            self.active
        } else {
            self.count
        }
    }
}

/// A chat of a tree, `depth` 0 for one its starter started itself.
#[derive(Clone, Debug, PartialEq)]
pub struct Node<'a> {
    pub chat: &'a Conversation,
    pub depth: usize,
    pub state: ChatState,
}

/// Every chat an agent started, under the chat that started it, in the order they were made.
#[derive(Default)]
pub struct Orchestras<'a> {
    children: HashMap<&'a str, Vec<&'a Conversation>>,
    /// The first chats of the trees that are full (`orchestraFull`).
    full: HashSet<&'a str>,
    /// The first chats of the trees whose budget is used (`orchestraOver`).
    over: HashSet<&'a str>,
    /// Starter chats with unread answers currently held back (`orchestraHeld.count > 0`).
    held: HashMap<&'a str, usize>,
    /// Every ask of every tree, by the chat that asks.
    asks: HashMap<&'a str, &'a OrchestraAsk>,
    /// Each chat's tree's first chat, for the started ones: their link's `root`.
    roots: HashMap<&'a str, &'a str>,
}

impl<'a> Orchestras<'a> {
    /// One walk over the chats (it was six, one a map): a window of hundreds of chats makes it
    /// for each Computer at every frame the sidebar draws, and only a few chats carry anything
    /// of Orchestra's, so the maps stay empty and unallocated for the rest.
    pub fn new(all: &'a [Conversation]) -> Self {
        let mut o = Self::default();
        for c in all {
            let id = c.id.as_str();
            if let Some(link) = c.orchestra.as_ref() {
                if c.bot.is_none() {
                    o.children.entry(link.parent.as_str()).or_default().push(c);
                }
                if !link.root.is_empty() {
                    o.roots.insert(id, link.root.as_str());
                }
            }
            if c.orchestra_full.is_some() {
                o.full.insert(id);
            }
            if c.orchestra_over.is_some() {
                o.over.insert(id);
            }
            if let Some(h) = c.orchestra_held.as_ref().filter(|h| h.count > 0) {
                o.held.insert(id, h.count as usize);
            }
            for a in &c.orchestra_asks {
                o.asks.insert(a.chat.as_str(), a);
            }
        }
        for list in o.children.values_mut() {
            list.sort_by(|a, b| a.created_at.unwrap_or(a.updated_at).total_cmp(&b.created_at.unwrap_or(b.updated_at)).then_with(|| a.id.cmp(&b.id)));
        }
        o
    }

    /// Whether the tree a chat is the first of is full.
    pub fn is_full(&self, id: &str) -> bool {
        self.full.contains(id)
    }

    /// The first chat of the tree a chat is in: itself when no agent started it.
    pub fn root_of<'b>(&'b self, id: &'b str) -> &'b str {
        self.roots.get(id).copied().unwrap_or(id)
    }

    /// Whether the budget of the tree a chat is in has been used (`orchestraOver` on its first chat).
    pub fn is_over(&self, id: &str) -> bool {
        self.over.contains(self.root_of(id))
    }

    /// What the chats under a starter ask the person, the oldest first.
    pub fn asks_under(&self, starter: &str) -> Vec<&'a OrchestraAsk> {
        let mut out: Vec<&OrchestraAsk> = self.tree(starter, &HashSet::new()).iter().filter_map(|n| self.asks.get(n.chat.id.as_str()).copied()).collect();
        out.sort_by(|a, b| a.at.total_cmp(&b.at));
        out
    }

    /// Depth first, each chat's own under it. A chat met twice (a broken link that loops) is
    /// listed once. `asking`: the chats that ask, as `asking` reads them (empty: every chat
    /// that asks, by its tree's first chat).
    pub fn tree(&self, starter: &str, asking: &HashSet<&str>) -> Vec<Node<'a>> {
        // Empty: the tree's own asks, read where they are kept rather than gathered in a set
        // at every call (a row's badge asks for its tree at every frame).
        if asking.is_empty() { self.tree_by(starter, |id| self.asks.contains_key(id)) } else { self.tree_by(starter, |id| asking.contains(id)) }
    }

    fn tree_by(&self, starter: &str, asks: impl Fn(&str) -> bool) -> Vec<Node<'a>> {
        let mut out = Vec::new();
        let mut seen: HashSet<&str> = HashSet::from([starter]);
        let mut stack: Vec<(&'a Conversation, usize)> = self.children.get(starter).map(|c| c.iter().rev().map(|c| (*c, 0)).collect()).unwrap_or_default();
        while let Some((c, depth)) = stack.pop() {
            if !seen.insert(c.id.as_str()) {
                continue;
            }
            out.push(Node { chat: c, depth, state: ChatState::of_by(c, &asks) });
            if let Some(under) = self.children.get(c.id.as_str()) {
                stack.extend(under.iter().rev().map(|u| (*u, depth + 1)));
            }
        }
        out
    }

    pub fn tree_animates(&self, tree: &[Node]) -> bool {
        tree.iter().any(|n| n.state != ChatState::Asks && n.chat.started_mark_moves(
            self.children_of(&n.chat.id).iter().any(|child| child.is_started_at_work())))
    }

    /// Whether each chat of a tree (`tree`'s order) is `settled`, all in one walk from its
    /// leaves up: a chat is settled when it is itself and every chat it started is. Asking each
    /// chat alone walked its whole branch again, a tree's size squared for a badge (a tree with
    /// no limit grows wide and deep), at every frame. The same answers as `settled` on a tree:
    /// a broken link that loops is met once, as `tree` meets it.
    pub fn settled_tree(&self, tree: &[Node]) -> Vec<bool> {
        // Each node's parent in the list: the last one met a level up, in the depth-first order.
        let mut path: Vec<usize> = Vec::new();
        let parents: Vec<Option<usize>> = tree
            .iter()
            .enumerate()
            .map(|(i, n)| {
                path.truncate(n.depth);
                let parent = n.depth.checked_sub(1).and_then(|d| path.get(d).copied());
                path.push(i);
                parent
            })
            .collect();
        let mut settled = vec![true; tree.len()];
        for i in (0..tree.len()).rev() {
            // Its own chats, after it in the list, are done: theirs is already in `settled[i]`.
            settled[i] &= settled_itself(tree[i].chat);
            if let Some(p) = parents[i] {
                settled[p] &= settled[i];
            }
        }
        settled
    }

    /// None for a chat that started none.
    pub fn indicator(&self, id: &str) -> Option<Indicator> {
        self.children.get(id)?;
        let tree = self.tree(id, &HashSet::new());
        let working = self.tree_animates(&tree);
        let asks = tree.iter().filter(|n| self.asks.contains_key(n.chat.id.as_str())).count();
        let settled = self.settled_tree(&tree);
        let active = tree.iter().zip(&settled).filter(|(n, settled)| !**settled && !ended_not_well(n.chat)).count();
        // «Per te» holds only what only the person can unblock (the owner, 15 November 2026: the
        // failed «hanno lo stesso peso di quando ti chiedono la risposta. Invece dovrebbero
        // finire poi nelle terminate»): a question or a permission, an account to sign in to
        // again; the work's budget, a full tree, and unread held answers waiting for delivery.
        let waits = tree.iter().filter(|n| self.asks.contains_key(n.chat.id.as_str()) || for_the_person(n.chat)).count();
        let (over, full) = (self.over.contains(id), self.is_full(id));
        let held = self.held.get(id).copied().unwrap_or(0);
        // A work's budget reached, a full tree, or held unread answers wait for the person.
        let for_you = waits + usize::from(over) + usize::from(full) + usize::from(held > 0);
        Some(Indicator { count: tree.len(), working, active, for_you, full, asks, over, held })
    }

    /// It and everything under it has ended, as the links say it (the core's `settled` says
    /// more: its own agents and processes): not at work, not ended badly, its chats settled.
    pub fn settled(&self, c: &Conversation) -> bool {
        let mut seen = HashSet::from([c.id.as_str()]);
        self.settled_in(c, &mut seen)
    }

    fn settled_in<'b>(&'b self, c: &'b Conversation, seen: &mut HashSet<&'b str>) -> bool {
        if !settled_itself(c) {
            return false;
        }
        self.children.get(c.id.as_str()).is_none_or(|kids| kids.iter().all(|k| !seen.insert(k.id.as_str()) || self.settled_in(k, seen)))
    }

    /// The chats a chat started itself, in the order they were made.
    pub fn children_of(&self, id: &str) -> &[&'a Conversation] {
        self.children.get(id).map_or(&[], Vec::as_slice)
    }
}

/// A chat's own part of `Orchestras::settled`, its chats aside: not at work, and not news. What
/// did not end well is still news while its starter has not read it: in sight, and so is every
/// chat above it; read, it is one of the finished.
fn settled_itself(c: &Conversation) -> bool {
    !(c.is_started_at_work() || (ended_not_well(c) && unread_by_starter(c)))
}

/// A chat whose last turn did not end well: it failed, or was stopped (by the person, its
/// starter, a fork, a restart, its session lost). In sight at its level while it is news, then
/// one of the finished like any ended chat.
pub fn ended_not_well(c: &Conversation) -> bool {
    let Some(report) = c.orchestra.as_ref().filter(|l| !l.at_work()).and_then(|l| l.report.as_ref()) else { return false };
    report.status == "failed" || report.status == "interrupted"
}

/// Its starter's agent has not read how its last turn ended (`OrchestraReport.read`).
pub fn unread_by_starter(c: &Conversation) -> bool {
    c.orchestra.as_ref().filter(|l| !l.at_work()).and_then(|l| l.report.as_ref()).is_some_and(|r| !r.read)
}

/// A failure only the person can unblock: its account needs them to sign in again (`auth`),
/// until they open that chat, or it is given more work (then it has not failed any more).
pub fn for_the_person(c: &Conversation) -> bool {
    let Some(report) = c.orchestra.as_ref().filter(|l| !l.at_work()).and_then(|l| l.report.as_ref()) else { return false };
    let ended = report.at.or(c.turn_ended_at).unwrap_or(0.);
    report.status == "failed" && report.failure.as_ref().is_some_and(|f| f.class == "auth") && c.read_at.is_none_or(|read| read < ended)
}

/// A chat that did not end well (design D): it failed, or a fork stopped it (cut at work, or
/// never started): its row's faint or red word.
pub fn ends_badly(c: &Conversation) -> bool {
    let Some(report) = c.orchestra.as_ref().filter(|l| !l.at_work()).and_then(|l| l.report.as_ref()) else { return false };
    report.status == "failed" || (report.status == "interrupted" && report.reason.as_deref() == Some("fork"))
}

// ── What a started chat's line says, in words ─────────────────────────────────────────────
//
// The same words in the Orchestra menu and in the starter's timeline rows (docs/orchestra.md,
// "Dove la persona vede gli avvisi"), so they are written once, here.

/// Money as the app's usage surfaces write it (`dollarLabel`, apps/renderer/src/UsageActivity.tsx):
/// "$96.47"; from ten thousand, whole dollars with their separators.
pub fn dollar_label(n: f64) -> String {
    let n = if n.is_finite() { n.max(0.) } else { 0. };
    if n >= 10_000. {
        return format!("${}", grouped(n.round() as u64));
    }
    let cents = (n * 100.).round() as u64;
    format!("${}.{:02}", grouped(cents / 100), cents % 100)
}

/// A count as the usage surfaces write it (`countLabel`): 980, 12K, 4.2M, 1.02B.
pub fn count_label(n: f64) -> String {
    let n = if n.is_finite() { n.max(0.) } else { 0. };
    if n < 1000. {
        return format!("{}", n.round() as u64);
    }
    let (value, unit) = if n >= 1e9 { (n / 1e9, "B") } else if n >= 1e6 { (n / 1e6, "M") } else { (n / 1e3, "K") };
    let digits = if unit == "B" && value < 10. { 2 } else { 1 };
    if value >= 100. {
        return format!("{}{unit}", value.round() as u64);
    }
    // `.replace(/\.0+$/, "")`: the decimals go only when all of them are zeros ("1.20B" stays).
    let fixed = format!("{value:.digits$}");
    let trimmed = match fixed.split_once('.') {
        Some((whole, decimals)) if decimals.chars().all(|c| c == '0') => whole,
        _ => &fixed,
    };
    format!("{trimmed}{unit}")
}

/// A budget, a round figure the person chose: "$15", as the usage chart's axis writes whole
/// dollars; one with cents as money.
pub fn budget_label(n: f64) -> String {
    if n.fract() == 0. && n < 10_000. { format!("${}", n as u64) } else { dollar_label(n) }
}

fn grouped(n: u64) -> String {
    let digits = n.to_string();
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// What a chat used, at its line's end: "412K · $1.84"; the tokens alone when no price is
/// known for them.
pub fn spent_label(s: &OrchestraSpent) -> Option<String> {
    let tokens = s.tokens + s.unpriced.unwrap_or(0.);
    match (tokens > 0., s.cost > 0.) {
        (_, true) => Some(format!("{} · {}", count_label(tokens.max(s.tokens)), dollar_label(s.cost))),
        (true, false) => Some(count_label(tokens)),
        (false, false) => None,
    }
}

/// How much of a budget is used, from which the figure turns amber.
pub const BUDGET_WARNING: f64 = 0.75;

/// What a full budget is offered: its own size again, five dollars at least, in whole dollars.
pub fn budget_allowance(size: f64) -> f64 {
    size.round().max(5.)
}

/// The sizes "Budget di questo lavoro" offers, in dollars; 0 is none.
pub const BUDGET_SIZES: [f64; 6] = [0., 5., 10., 25., 50., 100.];

/// Notes a started chat sent its starter that its starter's agent has not read: "1 nota", "3 note".
pub fn notes_label(n: f64) -> Option<String> {
    let n = if n.is_finite() { n.max(0.).round() as u64 } else { 0 };
    match n {
        0 => None,
        1 => Some(cadrega_i18n::t("shell.orchestra.noteOne").into()),
        n => Some(cadrega_i18n::tf("shell.orchestra.noteMany", &[("n", &(n).to_string())])),
    }
}

/// A chat that shows no step: "ferma da 12 min", "ferma da 2 h".
pub fn stalled_label(since: f64, now: f64) -> String {
    let minutes = ((now - since) / 60_000.).floor().max(1.) as u64;
    if minutes < 60 { cadrega_i18n::tf("shell.orchestra.idleForMin", &[("minutes", &(minutes).to_string())]) } else { cadrega_i18n::tf("shell.orchestra.idleForH", &[("value", &(minutes / 60).to_string())]) }
}

/// A queued chat's turn when not the usual one: "prima" goes before the others, "dopo" after.
pub fn priority_label(p: f64) -> Option<&'static str> {
    if p > 0. {
        Some(cadrega_i18n::t("shell.sidebar.first"))
    } else if p < 0. {
        Some(cadrega_i18n::t("shell.sidebar.priorityLater"))
    } else {
        None
    }
}

/// Why a turn failed, in plain words (docs/limits.md's classes), with the words the core's
/// part chose: "limite d'uso di Lavoro, si azzera alle 18:20" (the account by name when the
/// presence says it), "l'account ha bisogno di te", "provider occupato, si può riprovare",
/// "connessione interrotta", "non entra più nel contesto".
pub fn failure_label(f: &TurnFailure, account: Option<&str>, now: f64) -> String {
    match f.class.as_str() {
        "usage_limit" => {
            let limit = account.map(str::trim).filter(|a| !a.is_empty()).map_or(cadrega_i18n::t("shell.orchestra.usageLimitReached").to_string(), |a| cadrega_i18n::tf("shell.orchestra.usageLimit", &[("a", &(a).to_string())]));
            match f.reset_at {
                Some(at) if at > now => cadrega_i18n::tf("shell.orchestra.resets", &[("limit", &(limit).to_string()), ("value", &(when(at, now)).to_string())]),
                Some(at) => cadrega_i18n::tf("shell.orchestra.reset", &[("limit", &(limit).to_string()), ("value", &(when(at, now)).to_string())]),
                None => limit,
            }
        }
        "rate_limit" => cadrega_i18n::t("shell.orchestra.providerBusyTryAgain").into(),
        "context_limit" => cadrega_i18n::t("shell.orchestra.noLongerFitsInContext").into(),
        "auth" => cadrega_i18n::t("shell.orchestra.accountNeedsYourAttention").into(),
        "transport" => cadrega_i18n::t("shell.orchestra.connectionLost").into(),
        _ => cadrega_i18n::t("shell.orchestra.providerError").into(),
    }
}

/// A moment near `now` in a few words: "alle 18:20", "domani alle 09:00", "ieri alle 23:10",
/// "lun 17 nov alle 09:00".
fn when(at: f64, now: f64) -> String {
    let (h, m) = local_clock(at);
    let today = crate::local_midnight(now, 0);
    let day = 86_400_000.;
    let prefix = if at >= today && at < crate::local_midnight(now + day, 0) {
        String::new()
    } else if at >= crate::local_midnight(now + day, 0) && at < crate::local_midnight(now + 2. * day, 0) {
        cadrega_i18n::t("shell.orchestra.tomorrow").into()
    } else if at < today && at >= crate::local_midnight(now, 1) {
        cadrega_i18n::t("shell.orchestra.yesterday").into()
    } else {
        format!("{} ", local_day(at))
    };
    cadrega_i18n::tf("shell.orchestra.at", &[("prefix", &(prefix).to_string()), ("h", &format!("{:02}", h)), ("m", &format!("{:02}", m))])
}

fn local_clock(ms: f64) -> (u32, u32) {
    let p = crate::calendar::local_parts(ms);
    (p.hours, p.minutes)
}

/// "lun 17 nov", as the timeline writes a day that is not today.
fn local_day(ms: f64) -> String {
    let p = crate::calendar::local_parts(ms);
    format!("{} {} {}", crate::weekday_short(p.weekday as usize % 7), p.day, crate::month_short((p.month as usize + 11) % 12))
}

/// What an ask says in a line: its question, or for a permission "chiede un permesso: …".
pub fn ask_label(a: &OrchestraAsk) -> String {
    let what = a.question.as_deref().map(str::trim).filter(|q| !q.is_empty());
    match (a.is_permission(), what) {
        (true, Some(q)) => cadrega_i18n::tf("shell.orchestra.permissionQuestion", &[("q", &(q).to_string())]),
        (true, None) => cadrega_i18n::t("shell.orchestra.requestsPermission").into(),
        (false, Some(q)) => q.to_string(),
        (false, None) => cadrega_i18n::t("shell.orchestra.needsAResponse").into(),
    }
}

/// The tree's state in one short line: "2 al lavoro · 1 finita".
pub fn summary(states: impl IntoIterator<Item = ChatState>) -> String {
    let mut n = [0usize; 6];
    for s in states {
        let at = match s {
            ChatState::Running | ChatState::Waiting => 0,
            ChatState::Asks => 1,
            ChatState::Queued => 2,
            ChatState::Completed | ChatState::Idle => 3,
            ChatState::Interrupted => 4,
            ChatState::Failed => 5,
        };
        n[at] += 1;
    }
    let words: [(&str, &str); 6] = [
        (cadrega_i18n::t("shell.orchestra.running"), cadrega_i18n::t("shell.orchestra.running")),
        (cadrega_i18n::t("shell.orchestra.needsAResponse"), cadrega_i18n::t("shell.orchestra.needResponses")),
        (cadrega_i18n::t("shell.orchestra.queuedLower"), cadrega_i18n::t("shell.orchestra.queuedLower")),
        (cadrega_i18n::t("shell.orchestra.finishedOne"), cadrega_i18n::t("shell.orchestra.finishedMany")),
        (cadrega_i18n::t("shell.orchestra.stoppedOne"), cadrega_i18n::t("shell.orchestra.stoppedMany")),
        (cadrega_i18n::t("shell.orchestra.failedOne"), cadrega_i18n::t("shell.orchestra.failedMany")),
    ];
    let parts: Vec<String> = n.iter().zip(words).filter(|(k, _)| **k > 0).map(|(k, (one, many))| format!("{k} {}", if *k == 1 { one } else { many })).collect();
    if parts.is_empty() { cadrega_i18n::t("shell.sidebar.noChats").into() } else { parts.join(" · ") }
}

/// A score of the starter's, as the dropdown shows it: how far it has got, and its tasks that
/// have not started, with what they wait for.
#[derive(Clone, Debug, PartialEq)]
pub struct ScoreLine {
    pub id: String,
    pub title: String,
    /// Tasks whose chat has completed, of all: only the ones that succeeded count (a failed one
    /// holds back what needs it), as the pages count them.
    pub ended: usize,
    pub total: usize,
    /// Each task not started: its title and why ("Aspetta «A»", "Non partirà").
    pub waiting: Vec<(String, String)>,
    /// The chats that carry its started tasks, in the tasks' order.
    pub chats: Vec<String>,
}

pub fn scores(starter: &Conversation, all: &[Conversation], asking: &HashSet<&str>) -> Vec<ScoreLine> {
    let state = |id: &str| all.iter().find(|c| c.id == id).map(|c| ChatState::of(c, asking));
    starter
        .scores
        .iter()
        .map(|score| {
            let title_of = |id: &str| score.tasks.iter().find(|t| t.id == id).map_or(id.to_string(), |t| if t.title.is_empty() { t.id.clone() } else { t.title.clone() });
            let completed = |id: &str| {
                score.tasks.iter().find(|t| t.id == id).and_then(|t| t.chat.as_deref()).and_then(state) == Some(ChatState::Completed)
            };
            let ended = score.tasks.iter().filter(|t| t.state == "started" && t.chat.as_deref().and_then(state) == Some(ChatState::Completed)).count();
            let chats = score.tasks.iter().filter(|t| t.state == "started").filter_map(|t| t.chat.clone()).collect();
            let waiting = score
                .tasks
                .iter()
                .filter(|t| t.state != "started")
                .map(|t| {
                    let why = if let Some(need) = t.skipped_for.as_deref().filter(|_| t.state == "skipped") {
                        // Skipped only for a need that failed: it starts if that one is given
                        // more work and completes.
                        cadrega_i18n::tf("shell.orchestra.startsIfSucceeds", &[("value", &(title_of(need)).to_string())])
                    } else if t.state == "skipped" {
                        cadrega_i18n::t("shell.orchestra.wontStart").to_string()
                    } else {
                        let needs: Vec<String> = t.needs.iter().filter(|n| !completed(n)).map(|n| format!("«{}»", title_of(n))).collect();
                        if needs.is_empty() { cadrega_i18n::t("shell.orchestra.startingSoon").into() } else { cadrega_i18n::tf("shell.orchestra.waitingFor", &[("value", &(needs.join(", ")).to_string())]) }
                    };
                    (title_of(&t.id), why)
                })
                .collect();
            ScoreLine { id: score.id.clone(), title: if score.title.is_empty() { score.id.clone() } else { score.title.clone() }, ended, total: score.tasks.len(), waiting, chats }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn chat(id: &str, created: f64, patch: serde_json::Value) -> Conversation {
        let mut value = json!({ "id": id, "title": id, "cwd": "/w", "provider": "claude", "state": "idle", "updatedAt": created, "createdAt": created });
        value.as_object_mut().unwrap().extend(patch.as_object().unwrap().clone());
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn a_chat_stopped_at_its_time_limit_shows_as_stopped() {
        // The reason "time" and the link's notes, minutes and stall (14 November 2026) change nothing here.
        let c = chat("a", 1., json!({ "orchestra": { "parent": "p", "minutes": 5, "notes": [{ "id": "n", "at": 1, "text": "x" }], "stalled": { "at": 2, "turnId": "t" }, "report": { "status": "interrupted", "reason": "time" } } }));
        assert_eq!(ChatState::of(&c, &HashSet::new()), ChatState::Interrupted);
    }

    #[test]
    fn a_tree_in_the_order_its_chats_were_started_with_their_states() {
        let chats = vec![
            chat("p", 0., json!({})),
            chat("b", 2., json!({ "orchestra": { "parent": "p", "report": { "status": "completed" } } })),
            chat("a", 1., json!({ "orchestra": { "parent": "p", "held": { "status": "completed" } } })),
            chat("a1", 3., json!({ "orchestra": { "parent": "a", "live": { "runId": "r" } } })),
            chat("a2", 4., json!({ "orchestra": { "parent": "a", "pending": { "text": "x" } }, "state": "idle" })),
            chat("c", 5., json!({ "orchestra": { "parent": "p", "live": { "runId": "r2" } }, "state": "approval" })),
            chat("gone", 6., json!({ "orchestraWas": { "parent": "p", "key": "k", "at": 1 } })),
            chat("loop", 7., json!({ "orchestra": { "parent": "loop" } })),
        ];
        let o = Orchestras::new(&chats);
        // "c" asks: the source is what the core keeps on the first chat, not the approvals.
        let none = HashSet::from(["c"]);
        let tree: Vec<(&str, usize, ChatState)> = o.tree("p", &none).iter().map(|n| (n.chat.id.as_str(), n.depth, n.state)).collect();
        assert_eq!(
            tree,
            [("a", 0, ChatState::Waiting), ("a1", 1, ChatState::Running), ("a2", 1, ChatState::Queued), ("b", 0, ChatState::Completed), ("c", 0, ChatState::Asks)]
        );
        assert_eq!(o.indicator("p"), Some(Indicator { count: 5, working: true, active: 4, for_you: 0, full: false, asks: 0, over: false, held: 0 }));
        // Four have not ended: the number says them, not the five.
        assert_eq!(o.indicator("p").map(|i| i.number()), Some(4));
        assert_eq!(o.indicator("b"), None);
        assert_eq!(o.tree("loop", &none).len(), 0);
        assert_eq!(summary(o.tree("p", &none).iter().map(|n| n.state)), "2 al lavoro · 1 chiede una risposta · 1 in coda · 1 finita");
        // Once all have ended, the mark rests.
        let done = vec![chat("p", 0., json!({})), chat("b", 2., json!({ "orchestra": { "parent": "p", "report": { "status": "failed" } } }))];
        // A failed chat is its starter's to decide on, not the person's: nothing amber.
        assert_eq!(Orchestras::new(&done).indicator("p"), Some(Indicator { count: 1, working: false, active: 0, for_you: 0, full: false, asks: 0, over: false, held: 0 }));
        // An account to sign in to again is the person's, until they open that chat.
        let mut auth = done.clone();
        auth[1].orchestra.as_mut().unwrap().report = serde_json::from_value(json!({ "status": "failed", "at": 10, "failure": { "class": "auth", "message": "x" } })).ok();
        assert_eq!(Orchestras::new(&auth).indicator("p").map(|i| (i.for_you, i.wants())), Some((1, true)));
        auth[1].read_at = Some(11.);
        assert_eq!(Orchestras::new(&auth).indicator("p").map(|i| i.for_you), Some(0));
        // A tree the core refused a start for: its first chat's row says so, and counts it.
        let mut full = done.clone();
        full[0].orchestra_full = Some(serde_json::json!({ "at": 1 }));
        assert_eq!(Orchestras::new(&full).indicator("p"), Some(Indicator { count: 1, working: false, active: 0, for_you: 1, full: true, asks: 0, over: false, held: 0 }));
        // Held unread answers on the starter also light up the amber badge.
        let mut held = done.clone();
        held[0].orchestra_held = serde_json::from_value(json!({ "count": 2, "since": 100, "reason": "manual" })).ok();
        assert_eq!(Orchestras::new(&held).indicator("p"), Some(Indicator { count: 1, working: false, active: 0, for_you: 1, full: false, asks: 0, over: false, held: 2 }));
        assert_eq!(summary([ChatState::Failed, ChatState::Failed, ChatState::Interrupted]), "1 fermata · 2 non riuscite");
    }

    #[test]
    fn a_score_says_how_far_it_has_got_and_what_waits() {
        let chats = vec![
            chat("p", 0., json!({ "scores": [{ "id": "s", "title": "Rilascio", "tasks": [
                { "id": "a", "title": "Analisi", "needs": [], "state": "started", "chat": "ca" },
                { "id": "b", "title": "Test", "needs": ["a"], "state": "started", "chat": "cb" },
                { "id": "c", "title": "Docs", "needs": ["a", "b"], "state": "blocked" },
                { "id": "d", "title": "Annuncio", "needs": ["c"], "state": "skipped" },
                { "id": "e", "title": "Rilascio", "needs": ["b"], "state": "skipped", "skippedFor": "b" }
            ] }] })),
            chat("ca", 1., json!({ "orchestra": { "parent": "p", "report": { "status": "completed" }, "score": { "id": "s", "task": "a" } } })),
            chat("cb", 2., json!({ "orchestra": { "parent": "p", "live": { "runId": "r" }, "score": { "id": "s", "task": "b" } } })),
        ];
        let lines = scores(&chats[0], &chats, &HashSet::new());
        assert_eq!(
            lines,
            [ScoreLine {
                id: "s".into(),
                title: "Rilascio".into(),
                ended: 1,
                total: 5,
                waiting: vec![("Docs".into(), "Aspetta «Test»".into()), ("Annuncio".into(), "Non partirà".into()), ("Rilascio".into(), "Parte se «Test» riesce".into())],
                chats: vec!["ca".into(), "cb".into()],
            }]
        );
    }

    #[test]
    fn the_asks_of_a_tree_come_from_its_first_chat_and_say_on_its_row() {
        let chats = vec![
            chat("p", 0., json!({ "orchestraAsks": [
                { "chat": "a1", "at": 9, "kind": "permission", "question": "Bash: pnpm test" },
                { "chat": "b", "at": 3, "kind": "question", "question": "Quale branch?", "offered": true }
            ], "orchestraOver": { "at": 4 } })),
            chat("a", 1., json!({ "orchestra": { "parent": "p", "root": "p", "held": { "status": "completed" } } })),
            chat("a1", 2., json!({ "orchestra": { "parent": "a", "root": "p", "live": { "runId": "r" } } })),
            chat("b", 3., json!({ "orchestra": { "parent": "p", "root": "p", "live": { "runId": "r2" } }, "state": "running" })),
            // The chat's own approval says nothing here: only the first chat's asks do.
            chat("c", 4., json!({ "orchestra": { "parent": "p", "root": "p", "live": { "runId": "r3" } }, "state": "approval" })),
        ];
        let o = Orchestras::new(&chats);
        let asking = asking(&chats);
        let states: Vec<(&str, ChatState)> = o.tree("p", &asking).iter().map(|n| (n.chat.id.as_str(), n.state)).collect();
        assert_eq!(states, [("a", ChatState::Waiting), ("a1", ChatState::Asks), ("b", ChatState::Asks), ("c", ChatState::Running)]);
        let i = o.indicator("p").unwrap();
        assert_eq!((i.asks, i.over, i.wants()), (2, true, true));
        // Under a started chat, only its own branch's.
        assert_eq!(o.indicator("a").map(|i| (i.asks, i.over)), Some((1, false)));
        assert!(o.is_over("a1") && o.is_over("p"));
        // The oldest first, with what each asks in a line.
        let lines: Vec<(&str, String, bool)> = o.asks_under("p").iter().map(|a| (a.chat.as_str(), ask_label(a), a.offered)).collect();
        assert_eq!(lines, [("b", "Quale branch?".into(), true), ("a1", "chiede un permesso: Bash: pnpm test".into(), false)]);
        assert_eq!(o.asks_under("a").len(), 1);
    }

    #[test]
    fn money_and_counts_as_the_usage_surfaces_write_them() {
        // The answers of dollarLabel and countLabel (UsageActivity.tsx) for the same numbers.
        assert_eq!([0., 1.84, 6.2, 96.474, 1234.5, 9999.994, 12_345.6].map(dollar_label), ["$0.00", "$1.84", "$6.20", "$96.47", "$1,234.50", "$9,999.99", "$12,346"]);
        assert_eq!([980., 999.6, 1000., 12_340., 412_000., 99_960., 4_200_000., 1_020_000_000., 1_200_000_000., 15_000_000_000.].map(count_label), ["980", "1000", "1K", "12.3K", "412K", "100K", "4.2M", "1.02B", "1.20B", "15B"]);
        assert_eq!([15., 5., 7.5].map(budget_label), ["$15", "$5", "$7.50"]);
        assert_eq!(spent_label(&OrchestraSpent { tokens: 412_000., cost: 1.84, unpriced: None }).as_deref(), Some("412K · $1.84"));
        assert_eq!(spent_label(&OrchestraSpent { tokens: 0., cost: 0., unpriced: Some(3000.) }).as_deref(), Some("3K"));
        assert_eq!(spent_label(&OrchestraSpent::default()), None);
        assert_eq!((budget_allowance(15.), budget_allowance(2.), budget_allowance(12.4)), (15., 5., 12.));
    }

    #[test]
    fn a_chat_that_failed_waits_or_has_notes_says_so_in_words() {
        let failure = |class: &str, reset_at: Option<f64>| TurnFailure { class: class.into(), message: String::new(), code: None, reset_at, windows: vec![], evidence: "structured".into(), retryable: false, need: None };
        let now = crate::local_midnight(1_763_100_000_000., 0) + 10. * 3_600_000.;
        let at = |h: f64, m: f64| crate::local_midnight(now, 0) + h * 3_600_000. + m * 60_000.;
        assert_eq!(failure_label(&failure("usage_limit", Some(at(18., 20.))), Some("Lavoro"), now), "limite d'uso di Lavoro, si azzera alle 18:20");
        assert_eq!(failure_label(&failure("usage_limit", Some(at(18., 20.))), None, now), "limite d'uso raggiunto, si azzera alle 18:20");
        assert_eq!(failure_label(&failure("usage_limit", Some(at(24. + 9., 0.))), None, now), "limite d'uso raggiunto, si azzera domani alle 09:00");
        assert_eq!(failure_label(&failure("usage_limit", Some(at(9., 5.))), None, now), "limite d'uso raggiunto, azzerato alle 09:05");
        assert_eq!(failure_label(&failure("usage_limit", None), Some(""), now), "limite d'uso raggiunto");
        assert_eq!(failure_label(&failure("auth", None), Some("Lavoro"), now), "l'account ha bisogno di te");
        assert_eq!(failure_label(&failure("rate_limit", None), None, now), "provider occupato, si può riprovare");
        assert_eq!(failure_label(&failure("context_limit", None), None, now), "non entra più nel contesto");
        assert_eq!(failure_label(&failure("transport", None), None, now), "connessione interrotta");
        assert_eq!(failure_label(&failure("newcomer", None), None, now), "errore del provider");
        assert_eq!((stalled_label(now - 12. * 60_000., now), stalled_label(now - 30_000., now), stalled_label(now - 130. * 60_000., now)), ("ferma da 12 min".into(), "ferma da 1 min".into(), "ferma da 2 h".into()));
        assert_eq!((notes_label(0.), notes_label(1.), notes_label(3.)), (None, Some("1 nota".into()), Some("3 note".into())));
        assert_eq!((priority_label(1.), priority_label(-1.), priority_label(0.)), (Some("prima"), Some("dopo"), None));
    }

    #[test]
    fn a_chat_is_one_of_the_finished_only_when_all_under_it_has_ended() {
        // design D, s12: Revisione waits for its chats; Documentazione's branch has all ended.
        let chats = vec![
            chat("p", 0., json!({})),
            chat("rev", 1., json!({ "orchestra": { "parent": "p", "root": "p", "held": { "status": "completed" } } })),
            chat("a11y", 2., json!({ "orchestra": { "parent": "rev", "root": "p", "report": { "status": "completed" } } })),
            chat("sec", 3., json!({ "orchestra": { "parent": "rev", "root": "p", "held": { "status": "completed" } } })),
            chat("wauth", 4., json!({ "orchestra": { "parent": "sec", "root": "p", "live": { "runId": "r", "turnId": "t" } } })),
            chat("docs", 5., json!({ "orchestra": { "parent": "p", "root": "p", "report": { "status": "completed" } } })),
            chat("ex", 6., json!({ "orchestra": { "parent": "docs", "root": "p", "report": { "status": "completed" } } })),
            chat("e2e", 7., json!({ "orchestra": { "parent": "p", "root": "p", "report": { "status": "completed" } } })),
            chat("cut", 8., json!({ "orchestra": { "parent": "p", "root": "p", "report": { "status": "interrupted", "reason": "fork" } } })),
        ];
        let o = Orchestras::new(&chats);
        let settled: Vec<&str> = chats.iter().filter(|c| c.orchestra.is_some() && o.settled(c)).map(|c| c.id.as_str()).collect();
        assert_eq!(settled, ["a11y", "docs", "ex", "e2e"]);
        // Interrupted by a fork: not finished, not at work.
        assert!(ends_badly(&chats[8]) && !o.settled(&chats[8]));
        let i = o.indicator("p").unwrap();
        // The three that have not ended (rev, sec, wauth) are the mark's number, not the eight.
        assert_eq!((i.count, i.active, i.number(), i.wants()), (8, 3, 3, false));
        // All over: the mark still, saying how many there were.
        let ended: Vec<Conversation> = chats.iter().filter(|c| !["rev", "sec", "wauth", "cut"].contains(&c.id.as_str())).cloned().collect();
        assert_eq!(Orchestras::new(&ended).indicator("p").map(|i| (i.number(), i.working)), Some((3, false)));
        // A stuck chat is its starter's, told and deciding: not the person's.
        let mut stuck = chats.clone();
        stuck[4] = chat("wauth", 4., json!({ "orchestra": { "parent": "sec", "root": "p", "live": { "runId": "r", "turnId": "t" }, "stalled": { "at": 1, "turnId": "t" } } }));
        assert_eq!(Orchestras::new(&stuck).indicator("p").map(|i| (i.for_you, i.number())), Some((0, 3)));
        // What did not end well is news until its starter reads it, then one of the finished;
        // so is the chat above it.
        let mut read = chats.clone();
        read[8] = chat("cut", 8., json!({ "orchestra": { "parent": "p", "root": "p", "report": { "status": "interrupted", "reason": "fork", "read": true } } }));
        let o = Orchestras::new(&read);
        assert!(ended_not_well(&read[8]) && !unread_by_starter(&read[8]) && o.settled(&read[8]));
        let failed_under = vec![chat("p", 0., json!({})), chat("r", 1., json!({ "orchestra": { "parent": "p", "root": "p", "report": { "status": "completed", "read": true } } })), chat("k", 2., json!({ "orchestra": { "parent": "r", "root": "p", "report": { "status": "failed" } } }))];
        let o = Orchestras::new(&failed_under);
        assert!(!o.settled(&failed_under[1]));
        let mut told = failed_under.clone();
        told[2].orchestra.as_mut().unwrap().report.as_mut().unwrap().read = true;
        assert!(Orchestras::new(&told).settled(&told[1]));
        // The tree's walk from its leaves up says what each chat alone says.
        let o = Orchestras::new(&chats);
        let tree = o.tree("p", &HashSet::new());
        assert_eq!(o.settled_tree(&tree), tree.iter().map(|n| o.settled(n.chat)).collect::<Vec<_>>());
        assert_eq!((memory_word("running"), memory_word("queued"), capitalised("aspetta le sue chat")), ("Era al lavoro", "Era in coda", "Aspetta le sue chat".to_string()));
        assert_eq!((ChatState::Running.word(), ChatState::Idle.word(), ChatState::Interrupted.label()), ("Al lavoro", "Inattiva", "fermata"));
    }

    /// A tree wide and deep, as a work with no limit grows: every state at every level.
    fn big_tree(width: usize, depth: usize) -> Vec<Conversation> {
        let mut chats = vec![chat("p", 0., json!({}))];
        let link = |n: usize, parent: &str| match n % 7 {
            0 => json!({ "parent": parent, "root": "p", "live": { "runId": format!("r{n}") } }),
            1 => json!({ "parent": parent, "root": "p", "held": { "status": "completed" } }),
            2 => json!({ "parent": parent, "root": "p", "report": { "status": "failed" } }),
            3 => json!({ "parent": parent, "root": "p", "report": { "status": "interrupted", "read": true } }),
            4 => json!({ "parent": parent, "root": "p", "pending": { "text": "x" } }),
            _ => json!({ "parent": parent, "root": "p", "report": { "status": "completed", "read": true } }),
        };
        let mut n = 0;
        for w in 0..width {
            let mut parent = "p".to_string();
            for d in 0..depth {
                n += 1;
                // Most branches end well, so a settled chat is not the exception; a few do not.
                let kind = if w % 5 == 0 { n } else { 5 + d % 2 };
                let id = format!("c{w}-{d}");
                chats.push(chat(&id, n as f64, json!({ "orchestra": link(kind, &parent) })));
                parent = id;
            }
        }
        chats
    }

    #[test]
    fn a_wide_and_deep_tree_is_settled_in_one_walk_with_the_same_answers() {
        let chats = big_tree(24, 12);
        let o = Orchestras::new(&chats);
        let tree = o.tree("p", &HashSet::new());
        assert_eq!(tree.len(), 24 * 12);
        let walked = o.settled_tree(&tree);
        let alone: Vec<bool> = tree.iter().map(|n| o.settled(n.chat)).collect();
        assert_eq!(walked, alone);
        assert!(walked.iter().any(|s| *s) && walked.iter().any(|s| !*s), "both answers are met");
        // The badge counts what has not ended, as it did chat by chat.
        let active = tree.iter().filter(|n| !o.settled(n.chat) && !ended_not_well(n.chat)).count();
        assert_eq!(o.indicator("p").map(|i| i.active), Some(active));
        // Under a chat of the tree, its own branch only.
        let branch = o.tree("c0-3", &HashSet::new());
        assert_eq!(o.settled_tree(&branch), branch.iter().map(|n| o.settled(n.chat)).collect::<Vec<_>>());
    }

    #[test]
    fn a_tree_ten_thousand_deep_and_wide_has_its_badge_at_once() {
        // Chat by chat this was a hundred million steps (and a recursion as deep as the tree);
        // walked once from the leaves up, it is the tree's size.
        let deep = big_tree(1, 10_000);
        let o = Orchestras::new(&deep);
        let started = std::time::Instant::now();
        let i = o.indicator("p").unwrap();
        assert_eq!(i.count, 10_000);
        let wide = big_tree(10_000, 1);
        let o = Orchestras::new(&wide);
        assert_eq!(o.indicator("p").unwrap().count, 10_000);
        assert!(started.elapsed() < std::time::Duration::from_secs(2), "{:?}", started.elapsed());
    }
}
