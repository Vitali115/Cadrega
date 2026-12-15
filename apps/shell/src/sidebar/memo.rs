//! The sidebar's lists kept from one frame to the next (`merged::list`, «Per dopo»'s count): made
//! again only when what they are made of moved. The sidebar is drawn at every frame anything in
//! the window moves (a run's dots, the chrome, a scroll); making its lists sorted every Computer's
//! chats, grouped them and filed their forks each time, for a list that had not changed.
//!
//! What a list is made of, and so what it is kept by (`Key`):
//! - each Computer's chats: this Mac's by the revision of its core's list (`Model::chats_rev`),
//!   with a light fingerprint of what the list reads of each chat that is a number (its state,
//!   run, times, reads, family, Orchestra link) and where its words are (`fingerprint_here`:
//!   a fixture changes those in place, with no revision); a paired Computer's, which have no
//!   revision here, by a fingerprint of all that, its id, title and folder read whole
//!   (`fingerprint`);
//! - each Computer's arrangement as this window applies it (`SidebarState`, compared whole), the
//!   chats that wait for the person and what they ask, the chats held among Completate
//!   (`Holds::fingerprint`: a holder that cannot say keeps nothing), the new chat's folder, and a
//!   paired Computer's catalog of projects (its revision, its total);
//! - the places of the paired Computers' folders, «Per computer», and the clock by the minute
//!   (the date groups move at midnight).
//!
//! The «Pull request» filter reads the pull requests, which have no revision here: with it on,
//! nothing is kept.
//!
//! A kept list holds each chat by its place in its Computer's chats, never by a reference, and is
//! made into the frame's `merged::List` again (a walk of its rows, no sort, no grouping).
use super::merged::{self, Group, Item, List, Source};
use crate::computers_view::Slot;
use cadrega_core_client::{Computer, Conversation, SidebarFilter, SidebarState};
use std::collections::HashMap;
use std::hash::{Hash, Hasher};

/// A fast hasher for fingerprints read at every frame (rustc's Fx): no defence against chosen
/// collisions is needed for what the window's own data says.
#[derive(Default)]
struct Fx(u64);

impl Fx {
    fn add(&mut self, n: u64) {
        self.0 = (self.0.rotate_left(5) ^ n).wrapping_mul(0x51_7c_c1_b7_27_22_0a_95);
    }
}

impl Hasher for Fx {
    fn write(&mut self, bytes: &[u8]) {
        let (chunks, rest) = bytes.as_chunks::<8>();
        for chunk in chunks {
            self.add(u64::from_le_bytes(*chunk));
        }
        if !rest.is_empty() {
            let mut last = [0u8; 8];
            last[..rest.len()].copy_from_slice(rest);
            self.add(u64::from_le_bytes(last) ^ (rest.len() as u64) << 56);
        }
    }

    fn write_u8(&mut self, n: u8) {
        self.add(u64::from(n));
    }

    fn write_u64(&mut self, n: u64) {
        self.add(n);
    }

    fn write_usize(&mut self, n: usize) {
        self.add(n as u64);
    }

    fn finish(&self) -> u64 {
        self.0
    }
}

fn bits(n: Option<f64>) -> Option<u64> {
    n.map(f64::to_bits)
}

/// What a list reads of the chats, in one number: their order, and of each what files, sorts and
/// states it. A paired Computer's rows have no revision here: their words are read whole.
pub(super) fn fingerprint(chats: &[Conversation]) -> u64 {
    let mut h = Fx::default();
    chats.len().hash(&mut h);
    for c in chats {
        (c.id.as_str(), c.title.as_str(), c.cwd.as_str(), c.fork_of.as_deref(), c.fork_root.as_deref()).hash(&mut h);
        numbers(c, &mut h);
        c.orchestra.as_ref().map(|l| l.parent.as_str()).hash(&mut h);
    }
    h.finish()
}

/// `fingerprint` for this Mac's chats, whose core's revision says any change it pushed: what a
/// fixture changes in place besides (a turn, a read: numbers), and where each chat's words are
/// and how long, not the words (a chat made again is somewhere else). A fraction of the cost.
pub(super) fn fingerprint_here(chats: &[Conversation]) -> u64 {
    let place = |s: &str| (s.as_ptr() as usize, s.len());
    let mut h = Fx::default();
    chats.len().hash(&mut h);
    for c in chats {
        (place(&c.id), place(&c.title), place(&c.cwd), c.fork_of.as_deref().map(place), c.fork_root.as_deref().map(place)).hash(&mut h);
        numbers(c, &mut h);
        c.orchestra.as_ref().map(|l| place(&l.parent)).hash(&mut h);
    }
    h.finish()
}

/// What a list reads of a chat that is a number or a flag.
fn numbers(c: &Conversation, h: &mut Fx) {
    (c.provider, c.running_provider, c.state, c.run_id.as_deref()).hash(h);
    (c.updated_at.to_bits(), bits(c.created_at), bits(c.read_at), bits(c.turn_started_at), bits(c.turn_ended_at), bits(c.bot_deleted_at)).hash(h);
    (c.outcome, c.seen, c.projectless, c.bot.is_some(), c.group.is_some(), c.chats_at_work).hash(h);
    c.orchestra.as_ref().map(|l| (l.shown, l.at_work())).hash(h);
}

/// A set's or a map's entries in one number, whatever their order.
fn unordered<T>(items: impl Iterator<Item = T>, each: impl Fn(&T, &mut Fx)) -> u64 {
    items.fold(0u64, |sum, item| {
        let mut h = Fx::default();
        each(&item, &mut h);
        sum.wrapping_add(h.finish())
    })
}

/// A Computer's part of the key that is numbers: compared at every frame without a copy.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Prints {
    /// Where its chats are and how many (a list keeps references to them).
    chats: (usize, usize),
    content: u64,
    attention: u64,
    asked: u64,
    held: u64,
    open: bool,
    /// A paired Computer's catalog: its projects' revision, its total, its rows' generation.
    entry: Option<(u64, u64, bool, u64)>,
}

/// What every list of a frame is made of (the module's comment says what and why).
#[derive(Clone, Debug, PartialEq)]
struct Key {
    locale_gen: u64,
    rev: (u64, usize),
    by_computer: bool,
    minute: i64,
    prints: Vec<Prints>,
}

/// The parts of the key compared by reference, copied only when a list is made.
struct Kept {
    key: Key,
    computers: Vec<Computer>,
    states: Vec<SidebarState>,
    directories: Vec<String>,
    positions: Vec<Slot>,
    lists: Vec<(Option<usize>, KeptList)>,
    /// Activity's rows (`chat:<key>`, its group's key) for flip.rs `scan`, made once a list is.
    scan: Option<Vec<(String, String)>>,
    used: u64,
}

impl Kept {
    fn holds(&self, key: &Key, sources: &[Source], positions: &[Slot]) -> bool {
        self.key == *key
            && self.positions == positions
            && self.computers.iter().eq(sources.iter().map(|s| &s.computer))
            && self.states.iter().eq(sources.iter().map(|s| &*s.state))
            && self.directories.iter().map(String::as_str).eq(sources.iter().map(|s| s.directory))
    }
}

/// A chat by its place in its Computer's chats.
#[derive(Clone, Copy, Debug, PartialEq)]
struct At {
    on: usize,
    at: u32,
}

#[derive(Debug)]
struct KeptGroup {
    key: String,
    id: String,
    on: Option<usize>,
    label: String,
    cwd: Option<String>,
    chats: Vec<At>,
    forks: Vec<((usize, String), Vec<At>)>,
}

#[derive(Debug)]
struct KeptList {
    pinned: Vec<At>,
    has_active: bool,
    groups: Vec<KeptGroup>,
}

/// Where a chat of a list is in its Computer's chats: none for one that is not there (then
/// nothing is kept).
fn at(sources: &[Source], item: Item) -> Option<At> {
    let all = sources.get(item.on)?.conversations;
    let size = std::mem::size_of::<Conversation>().max(1);
    let offset = (item.chat as *const Conversation as usize).wrapping_sub(all.as_ptr() as usize);
    let i = offset / size;
    (offset.is_multiple_of(size) && i < all.len() && std::ptr::eq(&all[i], item.chat)).then_some(At { on: item.on, at: i as u32 })
}

fn kept_items(sources: &[Source], items: &[Item]) -> Option<Vec<At>> {
    items.iter().map(|i| at(sources, *i)).collect()
}

fn kept_list(sources: &[Source], list: &List) -> Option<KeptList> {
    let groups = list
        .groups
        .iter()
        .map(|g| {
            let forks = g.forks.iter().map(|(head, forks)| Some((head.clone(), kept_items(sources, forks)?))).collect::<Option<Vec<_>>>()?;
            Some(KeptGroup { key: g.key.clone(), id: g.id.clone(), on: g.on, label: g.label.clone(), cwd: g.cwd.clone(), chats: kept_items(sources, &g.chats)?, forks })
        })
        .collect::<Option<Vec<_>>>()?;
    Some(KeptList { pinned: kept_items(sources, &list.pinned)?, has_active: list.has_active, groups })
}

fn item<'s>(sources: &'s [Source<'s>], at: At) -> Item<'s> {
    Item { on: at.on, chat: &sources[at.on].conversations[at.at as usize] }
}

fn list_of<'s>(sources: &'s [Source<'s>], kept: &KeptList) -> List<'s> {
    let items = |ats: &[At]| ats.iter().map(|a| item(sources, *a)).collect::<Vec<_>>();
    List {
        pinned: items(&kept.pinned),
        has_active: kept.has_active,
        groups: kept
            .groups
            .iter()
            .map(|g| Group {
                key: g.key.clone(),
                id: g.id.clone(),
                on: g.on,
                label: g.label.clone(),
                cwd: g.cwd.clone(),
                chats: items(&g.chats),
                forks: g.forks.iter().map(|(head, forks)| (head.clone(), items(forks))).collect::<HashMap<_, _>>(),
            })
            .collect(),
    }
}

/// How many lists are kept: the list in sight, and while the views slide, the one leaving.
const SLOTS: usize = 2;

/// The lists kept, and «Per dopo»'s count.
#[derive(Default)]
pub(crate) struct Lists {
    slots: Vec<Kept>,
    clock: u64,
    later: Option<(LaterKey, f64, cadrega_sidebar::LaterCount)>,
    unkept_scan: Vec<(String, String)>,
    /// Lists made, and found (for the tests).
    pub(super) made: usize,
    pub(super) found: usize,
}

#[derive(Clone, Debug, PartialEq)]
struct LaterKey {
    rev: (u64, usize),
    chats: (usize, usize),
    content: u64,
    later: Vec<cadrega_core_client::Later>,
    archived: Vec<String>,
}

impl Lists {
    /// The key of this frame's lists, or none when nothing may be kept. `here`: this Mac's chats
    /// and their `fingerprint_here`; any other chats are read whole (`fingerprint`).
    fn key(sources: &[Source], by_computer: bool, now: f64, rev: (u64, usize), here: Option<(&[Conversation], u64)>) -> Option<Key> {
        if sources.iter().any(|s| s.state.view.filter == SidebarFilter::PullRequest) {
            return None;
        }
        let mut prints = Vec::with_capacity(sources.len());
        for s in sources {
            let content = match here {
                Some((chats, print)) if std::ptr::eq(chats, s.conversations) => print,
                _ => fingerprint(s.conversations),
            };
            let attention = unordered(s.attention.iter(), |id, h| id.hash(h));
            let asked = unordered(s.asked.iter(), |(id, a), h| (id, bits(a.since), a.permission).hash(h));
            let held = s.held.fingerprint()?;
            let entry = s.entry.map(|e| {
                let mut h = Fx::default();
                e.generation.hash(&mut h);
                (e.projects_revision, e.total, e.projects.is_some(), h.finish())
            });
            prints.push(Prints { chats: (s.conversations.as_ptr() as usize, s.conversations.len()), content, attention, asked, held, open: s.open, entry });
        }
        Some(Key { locale_gen: cadrega_i18n::locale_gen(), rev, by_computer, minute: (now / 60_000.).floor() as i64, prints })
    }

    /// This frame's lists (`merged::list`, one or a part per Computer), kept or made. `rev`: this
    /// Mac's chats' revision; `here`: this Mac's chats and their `fingerprint_here`.
    pub(crate) fn lists<'s>(&mut self, sources: &'s [Source<'s>], by_computer: bool, now: f64, positions: &[Slot], rev: (u64, usize), here: Option<(&[Conversation], u64)>) -> (Vec<(Option<usize>, List<'s>)>, Option<usize>) {
        self.clock += 1;
        let key = Self::key(sources, by_computer, now, rev, here);
        if let Some(key) = &key
            && let Some(i) = self.slots.iter().position(|k| k.holds(key, sources, positions))
        {
            self.found += 1;
            self.slots[i].used = self.clock;
            let lists = self.slots[i].lists.iter().map(|(on, l)| (*on, list_of(sources, l))).collect();
            return (lists, Some(i));
        }
        self.made += 1;
        let lists = made(sources, by_computer, now, positions);
        let Some(key) = key else { return (lists, None) };
        let Some(kept) = lists.iter().map(|(on, l)| Some((*on, kept_list(sources, l)?))).collect::<Option<Vec<_>>>() else { return (lists, None) };
        let kept = Kept {
            key,
            computers: sources.iter().map(|s| s.computer.clone()).collect(),
            states: sources.iter().map(|s| (*s.state).clone()).collect(),
            directories: sources.iter().map(|s| s.directory.to_string()).collect(),
            positions: positions.to_vec(),
            lists: kept,
            scan: None,
            used: self.clock,
        };
        let slot = if self.slots.len() < SLOTS {
            self.slots.push(kept);
            self.slots.len() - 1
        } else {
            let oldest = self.slots.iter().enumerate().min_by_key(|(_, k)| k.used).map_or(0, |(i, _)| i);
            self.slots[oldest] = kept;
            oldest
        };
        (lists, Some(slot))
    }

    /// Activity's rows for flip.rs `scan`, made once for the lists kept in `slot` (as `lists`
    /// answered), else made now.
    pub(crate) fn scan_rows(&mut self, slot: Option<usize>, make: impl FnOnce() -> Vec<(String, String)>) -> &[(String, String)] {
        match slot.and_then(|i| self.slots.get_mut(i)) {
            Some(kept) => kept.scan.get_or_insert_with(make),
            // Not kept: made for this frame alone.
            None => {
                self.unkept_scan = make();
                &self.unkept_scan
            }
        }
    }

    /// «Per dopo»'s count (`cadrega_sidebar::later_count`), kept while the chats, the saves and the
    /// archive are the same and no reminder has come since (`LaterCount::next`).
    pub(crate) fn later_count(&mut self, chats: &[Conversation], print: u64, state: &SidebarState, now: f64, rev: (u64, usize)) -> cadrega_sidebar::LaterCount {
        if state.later.is_empty() {
            return cadrega_sidebar::later_count(chats, state, now);
        }
        let same = |k: &LaterKey| k.rev == rev && k.chats == (chats.as_ptr() as usize, chats.len()) && k.content == print && k.later == state.later && k.archived == state.archived;
        if let Some((key, at, count)) = &self.later
            && same(key)
            && now >= *at
            && count.next.is_none_or(|next| now < next)
        {
            return *count;
        }
        let count = cadrega_sidebar::later_count(chats, state, now);
        let key = LaterKey { rev, chats: (chats.as_ptr() as usize, chats.len()), content: print, later: state.later.clone(), archived: state.archived.clone() };
        self.later = Some((key, now, count));
        count
    }
}

/// The lists made anew, as the sidebar always made them.
fn made<'s>(sources: &'s [Source<'s>], by_computer: bool, now: f64, positions: &[Slot]) -> Vec<(Option<usize>, List<'s>)> {
    if by_computer {
        (0..sources.len()).map(|i| (Some(i), merged::list(sources, &[i], now, positions))).collect()
    } else {
        vec![(None, merged::list(sources, &(0..sources.len()).collect::<Vec<_>>(), now, positions))]
    }
}

#[cfg(test)]
mod tests {
    //! A kept list is the list `merged::list` makes, and it is made again whenever anything it is
    //! made of moved.
    use super::super::Frame;
    use super::*;
    use crate::broker::Computers;
    use crate::broker::model::ComputerEntry;
    use crate::broker::protocol::FromBroker;
    use crate::computers_view::ComputersView;
    use crate::front::{ChatKey, Pin};
    use crate::model::Model;
    use cadrega_core_client::SidebarGroupBy;
    use cadrega_sidebar::{Held, NothingHeld};
    use serde_json::{Value, json};

    fn chat(id: &str, cwd: &str, t: f64, more: Value) -> Conversation {
        let mut v = json!({ "id": id, "title": id, "cwd": cwd, "provider": "codex", "state": "idle", "updatedAt": t });
        v.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        serde_json::from_value::<Conversation>(v).unwrap()
    }

    fn model() -> Model {
        let mut model = Model::new("http://127.0.0.1:1", "t").unwrap();
        model.state.conversations = vec![
            chat("a1", "/p/a", 90., json!({ "runId": "r" })),
            chat("a2", "/p/a", 80., json!({})),
            chat("f1", "/p/a", 85., json!({ "forkOf": "a2", "forkRoot": "a2" })),
            chat("b1", "/p/b", 60., json!({ "state": "approval" })),
            chat("x", "/p/b", 50., json!({ "outcome": 2, "seen": 1 })),
            chat("r1", "/", 30., json!({ "projectless": true })),
            chat("bot", "/", 99., json!({ "bot": { "name": "B" }, "runId": "q" })),
        ];
        model
    }

    fn paired() -> Vec<ComputerEntry> {
        let p = Pin::new(&"A".repeat(43)).unwrap();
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
        computers.entries().to_vec()
    }

    #[allow(clippy::too_many_arguments)]
    fn frame<'a>(model: &'a Model, entries: &'a [ComputerEntry], view: &'a ComputersView, families: &'a HashMap<Pin, Vec<String>>, held: &'a dyn cadrega_sidebar::Holds, front: Option<&'a ChatKey>, now: f64) -> Frame<'a> {
        Frame {
            conversations: &model.state.conversations,
            approvals: &model.state.approvals,
            held,
            held_there: &merged::NONE_HELD_THERE,
            pull_requests: &model.pull_requests,
            selected: front.and_then(ChatKey::here_id).unwrap_or(""),
            front,
            entries,
            now,
            directory: "",
            view,
            families,
            this_mac: "",
            this_kind: None,
            kept: &[],
        }
    }

    /// A list as names: its Pinned, each group's key and its chats (forks under their original).
    fn names(lists: &[(Option<usize>, List)]) -> Vec<String> {
        let mut out = Vec::new();
        for (on, l) in lists {
            out.push(format!("{on:?} pinned {:?} active {}", l.pinned.iter().map(|i| (i.on, i.chat.id.as_str())).collect::<Vec<_>>(), l.has_active));
            for g in &l.groups {
                let members: Vec<(usize, &str)> = g.members().map(|i| (i.on, i.chat.id.as_str())).collect();
                out.push(format!("{} [{}] {:?} {:?} {:?}", g.key, g.label, g.on, g.cwd, members));
            }
        }
        out
    }

    /// The lists of a frame, kept or made, beside the lists made anew.
    fn both<'s>(memo: &mut Lists, sources: &'s [Source<'s>], by_computer: bool, now: f64, positions: &[Slot], rev: (u64, usize)) -> (Vec<String>, Vec<String>) {
        // This Mac's chats by their light fingerprint, as the sidebar reads them.
        let here = sources.iter().find(|s| s.computer == Computer::Here).map(|s| (s.conversations, fingerprint_here(s.conversations)));
        let (kept, _) = memo.lists(sources, by_computer, now, positions, rev, here);
        (names(&kept), names(&made(sources, by_computer, now, positions)))
    }

    #[test]
    fn a_kept_list_is_the_list_made_and_is_made_once_while_nothing_moves() {
        let model = model();
        let entries = paired();
        let (view, families) = (ComputersView::default(), HashMap::new());
        let mut memo = Lists::default();
        for group_by in [SidebarGroupBy::Project, SidebarGroupBy::Status, SidebarGroupBy::Date, SidebarGroupBy::Provider] {
            for by_computer in [false, true] {
                let mut state = SidebarState::default();
                state.view.group_by = group_by;
                state.view.by_computer = by_computer;
                state.pinned = vec!["b1".into()];
                let f = frame(&model, &entries, &view, &families, &NothingHeld, None, 10_000.);
                let sources = f.sources(&state);
                let (made_before, found_before) = (memo.made, memo.found);
                let (kept, fresh) = both(&mut memo, &sources, by_computer, 10_000., &view.positions, (7, 7));
                assert_eq!(kept, fresh, "{group_by:?} by computer {by_computer}");
                assert!(kept.len() > 1);
                // Frame after frame, the same list, found.
                for _ in 0..3 {
                    let (again, _) = both(&mut memo, &sources, by_computer, 10_000. + 1_000., &view.positions, (7, 7));
                    assert_eq!(again, fresh);
                }
                assert_eq!((memo.made - made_before, memo.found - found_before), (1, 3));
            }
        }
    }

    #[test]
    fn a_kept_list_is_made_again_when_what_it_is_made_of_moves() {
        let mut model = model();
        let entries = paired();
        let (view, families) = (ComputersView::default(), HashMap::new());
        let mut state = SidebarState::default();
        state.view.group_by = SidebarGroupBy::Status;
        let mut memo = Lists::default();
        let positions = view.positions.clone();
        let check = |memo: &mut Lists, model: &Model, state: &SidebarState, held: &dyn cadrega_sidebar::Holds, now: f64, rev: (u64, usize), made: bool, why: &str| {
            let f = frame(model, &entries, &view, &families, held, None, now);
            let sources = f.sources(state);
            let before = memo.made;
            let (kept, fresh) = both(memo, &sources, false, now, &positions, rev);
            assert_eq!(kept, fresh, "{why}");
            assert_eq!(memo.made - before, usize::from(made), "{why}: made again {made}");
        };
        let held = Held::default();
        check(&mut memo, &model, &state, &held, 10_000., (1, 7), true, "the first frame");
        check(&mut memo, &model, &state, &held, 10_500., (1, 7), false, "the same minute");
        check(&mut memo, &model, &state, &held, 70_000., (1, 7), true, "another minute");
        check(&mut memo, &model, &state, &held, 70_000., (2, 7), true, "the core's list moved");
        // A fixture's own change, with no revision: a chat started, a chat read.
        model.state.conversations[3].state = cadrega_core_client::RunState::Running;
        model.state.conversations[3].run_id = Some("go".into());
        check(&mut memo, &model, &state, &held, 70_000., (2, 7), true, "a chat started in place");
        model.state.conversations[4].seen = 2;
        check(&mut memo, &model, &state, &held, 70_000., (2, 7), true, "a chat read in place");
        check(&mut memo, &model, &state, &held, 70_000., (2, 7), false, "nothing more");
        // The arrangement: a pin, a fold, the filter.
        state.pinned = vec!["a1".into()];
        check(&mut memo, &model, &state, &held, 70_000., (2, 7), true, "a chat pinned");
        state.view.filter = cadrega_core_client::SidebarFilter::Running;
        check(&mut memo, &model, &state, &held, 70_000., (2, 7), true, "the filter");
        // The chats held among Completate: the chat in front that ended unseen is held.
        let mut holding = Held::default();
        model.state.conversations[4].seen = 1;
        state.view.filter = cadrega_core_client::SidebarFilter::All;
        check(&mut memo, &model, &state, &holding, 70_000., (2, 7), true, "unread again, the filter off");
        holding.step(&model.state.conversations, "x", 70_000.);
        assert!(cadrega_sidebar::Holds::holds(&holding, "x"));
        check(&mut memo, &model, &state, &holding, 70_000., (2, 7), true, "a chat held");
        // A holder that cannot say what it holds keeps nothing.
        let ids: Vec<String> = vec!["x".into()];
        check(&mut memo, &model, &state, &ids, 70_000., (2, 7), true, "an unknown holder");
        check(&mut memo, &model, &state, &ids, 70_000., (2, 7), true, "an unknown holder, again");
        // The pull requests have no revision: with their filter on, nothing is kept.
        state.view.filter = cadrega_core_client::SidebarFilter::PullRequest;
        check(&mut memo, &model, &state, &holding, 70_000., (2, 7), true, "the pull requests' filter");
        check(&mut memo, &model, &state, &holding, 70_000., (2, 7), true, "the pull requests' filter, again");
    }

    #[test]
    fn a_paired_computers_rows_have_no_revision_and_are_read_whole() {
        let model = model();
        let mut entries = paired();
        let (view, families) = (ComputersView::default(), HashMap::new());
        let state = SidebarState::default();
        let mut memo = Lists::default();
        let frame_of = |memo: &mut Lists, entries: &[ComputerEntry]| {
            let f = frame(&model, entries, &view, &families, &NothingHeld, None, 10_000.);
            let sources = f.sources(&state);
            let (kept, fresh) = both(memo, &sources, false, 10_000., &view.positions, (1, 7));
            assert_eq!(kept, fresh);
            kept
        };
        frame_of(&mut memo, &entries);
        frame_of(&mut memo, &entries);
        assert_eq!((memo.made, memo.found), (1, 1));
        // Its row renamed, moved to another folder: the same revision of this Mac's, made again.
        entries[0].rows[1].title = "rinominata".into();
        frame_of(&mut memo, &entries);
        entries[0].rows[1].cwd = "/k2".into();
        let moved = frame_of(&mut memo, &entries);
        assert_eq!(memo.made, 3);
        assert!(moved.iter().any(|g| g.contains("/k2")), "{moved:?}");
    }

    #[test]
    fn the_list_leaving_in_a_slide_and_the_one_coming_are_both_kept() {
        let model = model();
        let entries = paired();
        let (view, families) = (ComputersView::default(), HashMap::new());
        let mut memo = Lists::default();
        let states: Vec<SidebarState> = [SidebarGroupBy::Project, SidebarGroupBy::Status]
            .into_iter()
            .map(|group_by| {
                let mut s = SidebarState::default();
                s.view.group_by = group_by;
                s
            })
            .collect();
        for _ in 0..4 {
            for state in &states {
                let f = frame(&model, &entries, &view, &families, &NothingHeld, None, 10_000.);
                let sources = f.sources(state);
                let (kept, fresh) = both(&mut memo, &sources, false, 10_000., &view.positions, (1, 7));
                assert_eq!(kept, fresh);
            }
        }
        assert_eq!((memo.made, memo.found), (2, 6));
    }

    #[test]
    fn the_later_count_is_kept_until_a_reminder_comes() {
        let model = model();
        let chats = &model.state.conversations;
        let print = fingerprint_here(chats);
        let mut state = SidebarState::default();
        let later = |id: &str, until: Option<f64>| serde_json::from_value::<cadrega_core_client::Later>(json!({ "id": id, "at": 1.0, "until": until })).unwrap();
        state.later = vec![later("a1", Some(50_000.)), later("b1", None), later("bot", Some(1.))];
        let mut memo = Lists::default();
        for now in [10_000., 20_000., 49_999., 50_000., 60_000., 5_000.] {
            assert_eq!(memo.later_count(chats, print, &state, now, (1, 7)), cadrega_sidebar::later_count(chats, &state, now), "at {now}");
        }
        state.archived = vec!["a1".into()];
        assert_eq!(memo.later_count(chats, print, &state, 60_000., (1, 7)), cadrega_sidebar::later_count(chats, &state, 60_000.));
        state.later.clear();
        assert_eq!(memo.later_count(chats, print, &state, 60_000., (1, 7)).saved, 0);
    }
}
