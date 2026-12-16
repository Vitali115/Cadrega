//! The native sidebar against the web build's. fixtures/sidebar.json is what the TypeScript
//! answered (scripts/shell/sidebar-fixtures.ts) for one set of chats under every grouping,
//! sort, direction, filter and option, the dates around two changes of summer time, the Bots'
//! order, the pull requests shown and Bot previews, the approvals said by their oldest,
//! Activity's times across every boundary of their words (with when they change), the row ends,
//! the giving way and the deck; here the same questions, the same answers.
use cadrega_core_client::{Approval, Bootstrap, Conversation, Later, State, SidebarSortBy, SidebarState, SidebarView, SortDirection};
use cadrega_sidebar::*;
use serde::Deserialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Once;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixtures {
    time_zone: String,
    now: f64,
    conversations: Vec<Conversation>,
    pull_requests: BTreeMap<String, Vec<Value>>,
    attention: Vec<String>,
    views: Vec<ViewCase>,
    sorts: Vec<SortCase>,
    statuses: Vec<StatusCase>,
    dates: Vec<DateCase>,
    bots: Vec<BotsCase>,
    pull_requests_shown: BTreeMap<String, Option<Shown>>,
    previews: Vec<PreviewCase>,
    approvals: Vec<Approval>,
    asked: BTreeMap<String, AskedCase>,
    ages: Vec<AgeCase>,
    times: Vec<TimeCase>,
    time_chats: Vec<Conversation>,
    time_asked: BTreeMap<String, AskedCase>,
    ends: Vec<EndCase>,
    give_way: GiveWayCase,
    decks: Vec<DeckCase>,
    computers: Vec<ComputerCase>,
    moveset: Vec<MovesetCase>,
    rows: Vec<RowsCase>,
    held: Vec<HeldRun>,
    orchestra_chats: Vec<Conversation>,
    orchestras: BTreeMap<String, IndicatorCase>,
    later: LaterFixtures,
}

/// «Per dopo»: what the web build answered (sidebar-fixtures.ts `laterFixtures`).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LaterFixtures {
    saveable: Vec<SaveableCase>,
    documents: Vec<DocumentCase>,
    runs: Vec<LaterRun>,
    notes: Vec<NoteCase>,
    views: LaterViews,
    times: Vec<LaterTimeCase>,
    presets: Vec<PresetCase>,
    customs: Vec<CustomCase>,
    stops: Vec<StopCase>,
    stop_views: Vec<StopViewCase>,
    held: Vec<LaterHeldRun>,
}

#[derive(Deserialize)]
struct SaveableCase {
    id: String,
    can: bool,
    why: Option<String>,
    state: SidebarState,
}

#[derive(Deserialize)]
struct DocumentCase {
    raw: Value,
    later: Vec<Later>,
    view: SidebarView,
    groups: Vec<LaterGroupCase>,
    count: CountCase,
    come: ComeCase,
    taken: Vec<Later>,
    noted: Vec<Later>,
}

#[derive(Deserialize)]
struct LaterRun {
    name: String,
    start: SidebarState,
    steps: Vec<LaterStep>,
}

#[derive(Deserialize)]
struct LaterStep {
    op: SidebarOp,
    refusal: Option<String>,
    changed: bool,
    pinned: Vec<String>,
    archived: Vec<String>,
    view: SidebarView,
    saved: usize,
    later: Vec<Later>,
}

#[derive(Deserialize)]
struct NoteCase {
    text: String,
    note: String,
}

#[derive(Deserialize)]
struct LaterViews {
    states: HashMap<String, SidebarState>,
    kept: Vec<Vec<LaterKept>>,
    cases: Vec<LaterViewCase>,
}

#[derive(Deserialize)]
struct LaterViewCase {
    filter: String,
    held: Vec<String>,
    kept: usize,
    now: f64,
    groups: Vec<LaterGroupCase>,
    count: CountCase,
    come: ComeCase,
}

#[derive(Deserialize, Debug, PartialEq)]
struct LaterGroupCase {
    id: String,
    label: String,
    rows: Vec<LaterRowCase>,
}

#[derive(Deserialize, Debug, PartialEq)]
struct LaterRowCase {
    id: String,
    taken: Option<f64>,
}

#[derive(Deserialize, Debug, PartialEq)]
struct CountCase {
    saved: usize,
    due: usize,
    next: Option<f64>,
}

#[derive(Deserialize, Debug, PartialEq)]
struct ComeCase {
    rows: Vec<String>,
    next: Option<f64>,
}

#[derive(Deserialize)]
struct LaterTimeCase {
    kind: String,
    later: Later,
    now: f64,
    taken: Option<f64>,
    text: String,
    amber: bool,
    next: Option<f64>,
}

#[derive(Deserialize)]
struct PresetCase {
    now: f64,
    rows: Vec<LaterPreset>,
    picks: Vec<PickCase>,
    unshown: Vec<PickCase>,
}

#[derive(Deserialize)]
struct PickCase {
    id: String,
    now: f64,
    until: Option<f64>,
}

#[derive(Deserialize)]
struct CustomCase {
    day: String,
    time: String,
    now: f64,
    answer: CustomAnswer,
}

#[derive(Deserialize, Debug, PartialEq)]
struct CustomAnswer {
    until: Option<f64>,
    field: Option<String>,
    error: Option<String>,
}

#[derive(Deserialize)]
struct StopCase {
    view: SidebarView,
    stop: Option<String>,
    right: Option<String>,
    left: Option<String>,
}

#[derive(Deserialize)]
struct StopViewCase {
    stop: String,
    view: Value,
}

#[derive(Deserialize)]
struct LaterHeldRun {
    name: String,
    steps: Vec<LaterHeldStep>,
}

#[derive(Deserialize)]
struct LaterHeldStep {
    now: f64,
    selected: String,
    later: Vec<Later>,
    archived: Vec<String>,
    chats: Vec<String>,
    held: Vec<String>,
    kept: Vec<LaterKept>,
    wake: Option<f64>,
}

#[derive(Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct IndicatorCase {
    count: usize,
    working: bool,
    active: usize,
    for_you: usize,
    full: bool,
    asks: usize,
    over: bool,
    wants: bool,
    number: usize,
}

#[derive(Deserialize)]
struct HeldRun {
    name: String,
    steps: Vec<HeldStep>,
}

#[derive(Deserialize)]
struct HeldStep {
    now: f64,
    selected: String,
    chats: Vec<HeldChat>,
    held: Vec<String>,
    wake: Option<f64>,
}

#[derive(Deserialize)]
struct HeldChat {
    id: String,
    outcome: u64,
    seen: u64,
}

#[derive(Deserialize)]
struct RowsCase {
    held: Vec<String>,
    rows: HashMap<String, RowCase>,
}

#[derive(Deserialize)]
struct RowCase {
    own: String,
    lead: Option<LeadCase>,
    grouped: Option<LeadCase>,
}

#[derive(Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct LeadCase {
    label: String,
    tone: String,
    run_id: Option<String>,
    resting: bool,
    still: Option<String>,
}

fn lead(s: Option<RowStatus>) -> Option<LeadCase> {
    s.map(|s| LeadCase {
        label: s.label.to_string(),
        tone: match s.tone {
            Tone::Amber => "amber",
            Tone::Sky => "sky",
            Tone::Red => "red",
            Tone::Muted => "muted",
        }
        .to_string(),
        run_id: s.run_id,
        resting: s.resting,
        still: s.still.map(|still| match still {
            Still::Failed => "failed",
            Still::Stopped => "stopped",
            Still::Done => "done",
        }
        .to_string()),
    })
}

#[derive(Deserialize)]
struct MovesetCase {
    name: String,
    held: Vec<String>,
    ids: Vec<String>,
}

#[derive(Deserialize, Debug, PartialEq, Clone, Copy)]
struct AskedCase {
    since: Option<f64>,
    permission: bool,
}

impl AskedCase {
    fn read(self) -> Asked {
        Asked { since: self.since, permission: self.permission }
    }
}

#[derive(Deserialize)]
struct AgeCase {
    seconds: u64,
    text: String,
    next: u64,
    running: String,
    relative: String,
}

#[derive(Deserialize)]
struct TimeCase {
    id: String,
    status: String,
    now: f64,
    at: f64,
    waiting: Option<WaitingCase>,
    text: String,
    short: String,
    amber: bool,
    next: f64,
}

#[derive(Deserialize)]
struct WaitingCase {
    what: String,
    count: usize,
    since: f64,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
struct SignsCase {
    #[serde(default)]
    later: bool,
    pull_request: bool,
    computer: bool,
    orchestra: bool,
    tail: bool,
}

#[derive(Deserialize)]
struct EndCase {
    has: SignsCase,
    hovered: bool,
    projects: Vec<String>,
    activity: LinesCase,
}

#[derive(Deserialize)]
struct LinesCase {
    first: Vec<String>,
    second: Vec<String>,
}

#[derive(Deserialize)]
struct GiveWayCase {
    projects: Vec<String>,
    activity: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeckCase {
    head: String,
    forks: Vec<String>,
    open: bool,
    selected: String,
    held: Vec<String>,
    out: Vec<String>,
    hidden: usize,
    edges: usize,
    under_fork: bool,
    plus: Option<usize>,
    lends: Option<String>,
}

#[derive(Deserialize)]
struct ComputerCase {
    fork: Option<String>,
    head: Option<String>,
    shows: bool,
}

fn status_of(id: &str) -> SidebarStatus {
    *SidebarStatus::ALL.iter().find(|s| s.id() == id).unwrap_or_else(|| panic!("status {id}"))
}

fn signs(has: SignsCase) -> EndSigns {
    EndSigns { goal: false, later: has.later, pull_request: has.pull_request, computer: has.computer, orchestra: has.orchestra, tail: has.tail }
}

fn names(signs: &[EndSign]) -> Vec<String> {
    signs.iter().map(|s| s.id().to_string()).collect()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ViewCase {
    name: String,
    state: SidebarState,
    directory: String,
    held: Vec<String>,
    now: f64,
    pinned: Vec<String>,
    has_active: bool,
    groups: Vec<GroupCase>,
}

#[derive(Deserialize, Debug, PartialEq)]
struct GroupCase {
    id: String,
    label: String,
    cwd: Option<String>,
    chats: Vec<String>,
    forks: BTreeMap<String, Vec<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SortCase {
    sort_by: SidebarSortBy,
    direction: SortDirection,
    ids: Vec<String>,
}

#[derive(Deserialize)]
struct StatusCase {
    held: Vec<String>,
    statuses: HashMap<String, String>,
}

#[derive(Deserialize)]
struct DateCase {
    at: f64,
    now: f64,
    date: String,
}

#[derive(Deserialize)]
struct BotsCase {
    pinned: Vec<String>,
    tiles: Vec<String>,
    rows: Vec<String>,
}

#[derive(Deserialize, Debug, PartialEq)]
struct Shown {
    number: u64,
    visual: String,
}

#[derive(Deserialize)]
struct PreviewCase {
    markdown: String,
    text: String,
}

/// The fixtures, with the process in the time zone they were written in. Every test asks
/// for them first, so the zone is set once, before any of them reads a date.
fn fixtures() -> Fixtures {
    static ZONE: Once = Once::new();
    let mut fixtures: Fixtures = serde_json::from_str(include_str!("../fixtures/sidebar.json")).expect("fixtures/sidebar.json");
    // The chats as a window holds them: read through core-client's own State, which marks the
    // starters of chats at work (`chats_at_work`), and otherwise as written (their «letta» pair is
    // the one the core publishes).
    let raw: Value = serde_json::from_str(include_str!("../fixtures/sidebar.json")).expect("fixtures/sidebar.json");
    let bootstrap: Bootstrap = serde_json::from_value(serde_json::json!({ "conversations": raw["conversations"], "approvals": [], "defaultCwd": "/", "providers": [] })).expect("a bootstrap");
    let mut state = State::new();
    state.bootstrap(state.since(), bootstrap);
    let at_work: HashSet<String> = state.conversations.iter().filter(|c| c.chats_at_work).map(|c| c.id.clone()).collect();
    for c in &mut fixtures.conversations {
        c.chats_at_work = at_work.contains(&c.id);
    }
    ZONE.call_once(|| unsafe {
        // Safe here: no other thread of this test binary reads the environment before this ends.
        std::env::set_var("TZ", zone_rule(&fixtures.time_zone));
        #[cfg(unix)]
        libc_tzset();
    });
    fixtures
}

#[cfg(unix)]
unsafe extern "C" {
    #[link_name = "tzset"]
    fn libc_tzset();
}

/// The zone the fixtures were written in, as `TZ` says it: its name, and on Windows, whose C
/// library knows no zone names, the POSIX rule it has kept since 1996 (the end of its tzfile),
/// which the crate reads itself there. The fixtures' dates are all after it.
fn zone_rule(zone: &str) -> &str {
    if cfg!(windows) {
        match zone {
            "Europe/Rome" => "CET-1CEST,M3.5.0,M10.5.0/3",
            other => panic!("fixtures written in {other}: add its POSIX rule for Windows"),
        }
    } else {
        zone
    }
}

fn ids(chats: &[&Conversation]) -> Vec<String> {
    chats.iter().map(|c| c.id.clone()).collect()
}

#[test]
fn lists_are_the_web_builds() {
    let f = fixtures();
    let attention: HashSet<&str> = f.attention.iter().map(String::as_str).collect();
    let pull_requests = read_pull_requests(&f.pull_requests);
    let asked = asked(&f.approvals);
    let mut failures = Vec::new();
    for case in &f.views {
        let list = build(&Inputs {
            conversations: &f.conversations,
            state: &case.state,
            directory: &case.directory,
            attention: &attention,
            pull_requests: &pull_requests,
            now: case.now,
            held: &case.held,
            asked: &asked,
        });
        let groups: Vec<GroupCase> =
            list.groups
                .iter()
                .map(|g| GroupCase {
                    id: g.id.clone(),
                    label: g.label.clone(),
                    cwd: g.cwd.clone(),
                    chats: ids(&g.chats),
                    forks: g.forks.iter().map(|(id, forks)| (id.clone(), ids(forks))).collect(),
                })
                .collect();
        if ids(&list.pinned) != case.pinned {
            failures.push(format!("{}: pinned {:?}, the web build {:?}", case.name, ids(&list.pinned), case.pinned));
        }
        if list.has_active != case.has_active {
            failures.push(format!("{}: has_active {}, the web build {}", case.name, list.has_active, case.has_active));
        }
        if groups != case.groups {
            failures.push(format!("{}:\n  native    {:?}\n  web build {:?}", case.name, groups, case.groups));
        }
    }
    assert!(failures.is_empty(), "{} of {} lists differ:\n{}", failures.len(), f.views.len(), failures.join("\n"));
}

#[test]
fn sorts_are_the_web_builds() {
    let f = fixtures();
    for case in &f.sorts {
        let view = SidebarView { sort_by: case.sort_by, direction: case.direction, ..SidebarView::default() };
        let mut chats: Vec<&Conversation> = f.conversations.iter().collect();
        sort_chats(&mut chats, &view);
        assert_eq!(ids(&chats), case.ids, "{:?} {:?}", case.sort_by, case.direction);
    }
}

#[test]
fn statuses_are_the_web_builds() {
    let f = fixtures();
    let attention: HashSet<&str> = f.attention.iter().map(String::as_str).collect();
    for case in &f.statuses {
        for c in &f.conversations {
            assert_eq!(sidebar_status(c, &attention, &case.held).id(), case.statuses[&c.id], "{} held {:?}", c.id, case.held);
        }
    }
}

#[test]
fn dates_are_the_web_builds() {
    let f = fixtures();
    for case in &f.dates {
        assert_eq!(sidebar_date(case.at, case.now).id(), case.date, "{} seen from {}", case.at, case.now);
    }
}

#[test]
fn row_leads_and_own_states_are_the_web_builds() {
    let f = fixtures();
    let attention: HashSet<&str> = f.attention.iter().map(String::as_str).collect();
    for case in &f.rows {
        for c in &f.conversations {
            let theirs = &case.rows[&c.id];
            let own = own_status(c, &attention, &case.held);
            assert_eq!(own.id(), theirs.own, "{} held {:?}", c.id, case.held);
            assert_eq!(lead(row_status(c, own)), theirs.lead, "{} lead, held {:?}", c.id, case.held);
            assert_eq!(lead(row_status(c, sidebar_status(c, &attention, &case.held))), theirs.grouped, "{} grouped, held {:?}", c.id, case.held);
        }
    }
}

#[test]
fn the_chats_held_are_the_web_builds_step_by_step() {
    let f = fixtures();
    assert!(f.held.len() >= 5);
    for run in &f.held {
        let mut held = Held::default();
        for (n, step) in run.steps.iter().enumerate() {
            let chats: Vec<Conversation> = step
                .chats
                .iter()
                .map(|c| serde_json::from_value(serde_json::json!({ "id": c.id, "title": c.id, "cwd": "/w", "provider": "codex", "state": "completed", "updatedAt": 1, "outcome": c.outcome, "seen": c.seen })).unwrap())
                .collect();
            let wake = held.step(&chats, &step.selected, step.now);
            assert_eq!((held.ids().collect::<Vec<_>>(), wake), (step.held.iter().map(String::as_str).collect::<Vec<_>>(), step.wake), "{}, step {n}", run.name);
        }
    }
}

#[test]
fn bots_are_in_the_web_builds_order() {
    let f = fixtures();
    for case in &f.bots {
        let (tiles, rows) = ordered_bots(&f.conversations, &case.pinned);
        assert_eq!((ids(&tiles), ids(&rows)), (case.tiles.clone(), case.rows.clone()), "pinned {:?}", case.pinned);
    }
}

#[test]
fn pull_requests_shown_are_the_web_builds() {
    let f = fixtures();
    let pull_requests = read_pull_requests(&f.pull_requests);
    assert_eq!(pull_requests.values().map(Vec::len).sum::<usize>(), f.pull_requests.values().map(Vec::len).sum::<usize>(), "every one reads");
    for (id, expected) in &f.pull_requests_shown {
        let shown = current_pull_request(pull_requests.get(id).map(Vec::as_slice))
            .map(|c| Shown { number: c.pull_request.number, visual: pull_request_visual(&c.pull_request).id().to_string() });
        assert_eq!(&shown, expected, "{id}");
    }
}

#[test]
fn approvals_are_said_by_their_oldest_as_the_web_build_says() {
    let f = fixtures();
    let mine: BTreeMap<String, Asked> = asked(&f.approvals).into_iter().map(|(id, a)| (id.to_string(), a)).collect();
    let theirs: BTreeMap<String, Asked> = f.asked.iter().map(|(id, a)| (id.clone(), a.read())).collect();
    assert_eq!(mine, theirs);
}

#[test]
fn ages_are_the_web_builds() {
    let f = fixtures();
    for case in &f.ages {
        assert_eq!(age(case.seconds), (case.text.clone(), case.next), "{}", case.seconds);
        assert_eq!(running_time(case.seconds), case.running, "{}", case.seconds);
        assert_eq!(relative_time(f.now - case.seconds as f64 * 1000. - 400., f.now), case.relative, "{} ago", case.seconds);
    }
}

#[test]
fn activitys_times_are_the_web_builds_and_change_when_it_says() {
    let f = fixtures();
    let chats: HashMap<&str, &Conversation> = f.time_chats.iter().map(|c| (c.id.as_str(), c)).collect();
    let mut failures = Vec::new();
    for case in &f.times {
        let c = chats[case.id.as_str()];
        let status = status_of(&case.status);
        let given = f.asked.get(&case.id).or(f.time_asked.get(&case.id)).map(|a| a.read());
        let at = activity_at(c, status, given.as_ref());
        let time = activity_time(c, status, given.as_ref(), case.now);
        let expected = ActivityTime { text: case.text.clone(), short: case.short.clone(), amber: case.amber, next: case.next };
        if at != case.at || time != expected {
            failures.push(format!("{} {} at {}: native {at} {time:?}, the web build {} {expected:?}", case.id, case.status, case.now, case.at));
        }
        if let Some(w) = &case.waiting {
            let mine = waiting(c, given.as_ref());
            let what = match mine.what {
                WaitingFor::You => ("you", 0),
                WaitingFor::Approval => ("approval", 0),
                WaitingFor::Answers(n) => ("answers", n),
            };
            if (what.0, what.1, mine.since) != (w.what.as_str(), w.count, w.since) {
                failures.push(format!("{} waiting: native {mine:?}, the web build {} {} {}", case.id, w.what, w.count, w.since));
            }
        }
        // The words hold until `next` and are others there.
        assert!(time.next > case.now, "{} {}: next {} not after {}", case.id, case.status, time.next, case.now);
        assert_eq!(activity_time(c, status, given.as_ref(), time.next - 1.).text, time.text, "{} {} just before next", case.id, case.status);
        assert_ne!(activity_time(c, status, given.as_ref(), time.next).text, time.text, "{} {} at next", case.id, case.status);
    }
    assert!(failures.is_empty(), "{} of {} times differ:\n{}", failures.len(), f.times.len(), failures.join("\n"));
}

#[test]
fn row_ends_and_giving_way_are_the_web_builds() {
    let f = fixtures();
    for case in &f.ends {
        let has = signs(case.has);
        assert_eq!(names(&projects_end(has, case.hovered)), case.projects, "projects {:?} hovered {}", has, case.hovered);
        let (first, second) = activity_ends(has, case.hovered);
        assert_eq!((names(&first), names(&second)), (case.activity.first.clone(), case.activity.second.clone()), "activity {:?} hovered {}", has, case.hovered);
    }
    let ids = |list: &[GiveWay]| list.iter().map(|g| g.id().to_string()).collect::<Vec<_>>();
    assert_eq!((ids(&PROJECTS_GIVE_WAY), ids(&ACTIVITY_GIVE_WAY)), (f.give_way.projects.clone(), f.give_way.activity.clone()));
}

#[test]
fn decks_are_the_web_builds() {
    let f = fixtures();
    let attention: HashSet<&str> = f.attention.iter().map(String::as_str).collect();
    let chats: HashMap<&str, &Conversation> = f.conversations.iter().map(|c| (c.id.as_str(), c)).collect();
    assert!(f.decks.len() >= 16);
    for case in &f.decks {
        let forks: Vec<&Conversation> = case.forks.iter().map(|id| chats[id.as_str()]).collect();
        let d = deck(chats[case.head.as_str()], &forks, case.open, &case.selected, &attention, &case.held);
        let out: Vec<String> = d.out.iter().map(|c| c.id.clone()).collect();
        assert_eq!(
            (out, d.hidden, d.edges, d.under_fork, d.plus, d.lends.map(|c| c.id.clone())),
            (case.out.clone(), case.hidden, case.edges, case.under_fork, case.plus, case.lends.clone()),
            "{} open {} selected {:?} held {:?}",
            case.head,
            case.open,
            case.selected,
            case.held
        );
    }
    for case in &f.computers {
        assert_eq!(fork_shows_computer(case.fork.as_deref(), case.head.as_deref()), case.shows, "{:?} {:?}", case.fork, case.head);
    }
}

#[test]
fn the_movesets_active_chats_are_the_web_builds() {
    let f = fixtures();
    let attention: HashSet<&str> = f.attention.iter().map(String::as_str).collect();
    let asked = asked(&f.approvals);
    let views: HashMap<&str, &ViewCase> = f.views.iter().map(|v| (v.name.as_str(), v)).collect();
    assert!(f.moveset.len() >= 12);
    for case in &f.moveset {
        let state = &views[case.name.as_str()].state;
        let ids: Vec<String> = moveset_active(&f.conversations, state, &attention, &asked, &case.held).iter().map(|c| c.id.clone()).collect();
        assert_eq!(ids, case.ids, "{} held {:?}", case.name, case.held);
    }
}

#[test]
fn orchestras_marks_are_the_web_builds() {
    let f = fixtures();
    let trees = Orchestras::new(&f.orchestra_chats);
    let mine: BTreeMap<String, IndicatorCase> = f
        .orchestra_chats
        .iter()
        .filter_map(|c| trees.indicator(&c.id).map(|i| (c.id.clone(), i)))
        .map(|(id, i)| (id, IndicatorCase { count: i.count, working: i.working, active: i.active, for_you: i.for_you, full: i.full, asks: i.asks, over: i.over, wants: i.wants(), number: i.number() }))
        .collect();
    assert!(mine.len() >= 5, "{mine:?}");
    assert_eq!(mine, f.orchestras);
}

#[test]
fn previews_are_the_web_builds() {
    let f = fixtures();
    for case in &f.previews {
        assert_eq!(preview_text(&case.markdown), case.text, "{:?}", case.markdown);
    }
}

#[test]
fn later_ops_are_the_web_builds_step_by_step() {
    let f = fixtures();
    assert!(f.later.runs.len() >= 4);
    let own = |l: &&Later| !(l.id.starts_with('o') && l.id[1..].bytes().all(|b| b.is_ascii_digit()) && l.id.len() > 1);
    for run in &f.later.runs {
        let mut s = run.start.clone();
        for (n, step) in run.steps.iter().enumerate() {
            let refusal = op_refusal(&s, &step.op).map(str::to_string);
            let changed = apply(&mut s, &step.op);
            let later: Vec<Later> = s.later.iter().filter(own).cloned().collect();
            assert_eq!(
                (refusal, changed, &s.pinned, &s.archived, &s.view, s.later.len(), later),
                (step.refusal.clone(), step.changed, &step.pinned, &step.archived, &step.view, step.saved, step.later.clone()),
                "{}, step {n}: {:?}",
                run.name,
                step.op
            );
        }
    }
    for case in &f.later.notes {
        assert_eq!(later_note(&case.text), case.note, "{:?}", case.text);
    }
}

#[test]
fn the_third_views_groups_count_and_island_are_the_web_builds() {
    let f = fixtures();
    let attention: HashSet<&str> = f.attention.iter().map(String::as_str).collect();
    let pull_requests = read_pull_requests(&f.pull_requests);
    let asked = asked(&f.approvals);
    assert!(f.later.views.cases.len() >= 72);
    for case in &f.later.views.cases {
        let state = &f.later.views.states[&case.filter];
        let kept = &f.later.views.kept[case.kept];
        let inputs = Inputs { conversations: &f.conversations, state, directory: "", attention: &attention, pull_requests: &pull_requests, now: case.now, held: &case.held, asked: &asked };
        let groups: Vec<LaterGroupCase> = later_groups(&inputs, kept)
            .iter()
            .map(|g| LaterGroupCase { id: g.id.id().to_string(), label: g.id.label().to_string(), rows: g.rows.iter().map(|r| LaterRowCase { id: r.chat.id.clone(), taken: r.taken }).collect() })
            .collect();
        let what = format!("{} held {:?} kept {} at {}", case.filter, case.held, case.kept, case.now);
        assert_eq!(groups, case.groups, "{what}");
        let count = later_count(&f.conversations, state, case.now);
        assert_eq!(CountCase { saved: count.saved, due: count.due, next: count.next }, case.count, "{what}");
        let come = later_come(&f.conversations, state, case.now);
        assert_eq!(ComeCase { rows: come.rows.iter().map(|(c, _)| c.id.clone()).collect(), next: come.next }, case.come, "{what}");
    }
}

#[test]
fn later_times_are_the_web_builds_and_change_when_they_say() {
    let f = fixtures();
    let mut failures = Vec::new();
    assert!(f.later.times.len() >= 300);
    for case in &f.later.times {
        let time = later_time(&case.later, case.now, case.taken);
        let expected = LaterTime { text: case.text.clone(), amber: case.amber, next: case.next };
        if time != expected {
            failures.push(format!("{} {:?} at {} taken {:?}: native {time:?}, the web build {expected:?}", case.kind, case.later, case.now, case.taken));
        }
        // The words hold until `next` and are others there; a taken row changes no more.
        if let Some(next) = time.next {
            assert!(next > case.now, "{} {:?} at {}: next {next}", case.kind, case.later, case.now);
            assert_eq!(later_time(&case.later, next - 1., None).text, time.text, "{} {:?} at {}: just before {next}", case.kind, case.later, case.now);
            assert_ne!(later_time(&case.later, next, None).text, time.text, "{} {:?} at {}: at {next}", case.kind, case.later, case.now);
        } else {
            assert!(case.taken.is_some());
        }
    }
    assert!(failures.is_empty(), "{} of {} times differ:\n{}", failures.len(), f.later.times.len(), failures.join("\n"));
}

#[test]
fn later_presets_picks_and_custom_times_are_the_web_builds() {
    let f = fixtures();
    assert!(f.later.presets.len() >= 10 && f.later.customs.len() >= 20);
    for case in &f.later.presets {
        assert_eq!(later_presets(case.now), case.rows, "presets at {}", case.now);
        for pick in &case.picks {
            assert_eq!(later_pick(&case.rows, &pick.id, pick.now), pick.until, "{} picked at {}", pick.id, pick.now);
        }
        for pick in &case.unshown {
            assert_eq!(later_pick(&[], &pick.id, pick.now), pick.until, "{} picked from no menu", pick.id);
        }
    }
    for case in &f.later.customs {
        let answer = match later_custom(&case.day, &case.time, case.now) {
            LaterCustom::Until(until) => CustomAnswer { until: Some(until), field: None, error: None },
            LaterCustom::Wrong { field, error } => CustomAnswer { until: None, field: Some(if field == CustomField::Day { "day" } else { "time" }.to_string()), error: Some(error.to_string()) },
        };
        assert_eq!(answer, case.answer, "{:?} {:?}", case.day, case.time);
    }
}

#[test]
fn the_switchs_stops_are_the_web_builds() {
    let f = fixtures();
    let id = |s: Option<SidebarStop>| s.map(|s| s.id().to_string());
    assert_eq!(f.later.stops.len(), 10);
    for case in &f.later.stops {
        assert_eq!((id(sidebar_stop(&case.view)), id(sidebar_step(&case.view, 1)), id(sidebar_step(&case.view, -1))), (case.stop.clone(), case.right.clone(), case.left.clone()), "{:?}", case.view);
    }
    for case in &f.later.stop_views {
        let stop = SIDEBAR_STOPS.into_iter().find(|s| s.id() == case.stop).expect("a stop");
        assert_eq!(serde_json::to_value(stop_view(stop)).unwrap(), case.view, "{}", case.stop);
    }
}

#[test]
fn the_rows_later_keeps_are_the_web_builds_step_by_step() {
    let f = fixtures();
    assert!(f.later.held.len() >= 4);
    for run in &f.later.held {
        let mut held = LaterHeld::default();
        for (n, step) in run.steps.iter().enumerate() {
            let chats: Vec<Conversation> = step
                .chats
                .iter()
                .map(|id| serde_json::from_value(serde_json::json!({ "id": id, "title": id, "cwd": "/w", "provider": "codex", "state": "completed", "updatedAt": 1 })).unwrap())
                .collect();
            let state = SidebarState { later: step.later.clone(), archived: step.archived.clone(), ..SidebarState::default() };
            let wake = held.step(&state, &chats, &step.selected, step.now);
            let holds: Vec<String> = ["a", "b", "c"].into_iter().filter(|id| held.holds(id)).map(str::to_string).collect();
            assert_eq!((holds, held.kept(), wake), (step.held.clone(), step.kept.clone(), step.wake), "{}, step {n}", run.name);
        }
    }
}

#[test]
fn documents_read_as_the_web_build_reads_them() {
    let f = fixtures();
    let attention: HashSet<&str> = f.attention.iter().map(String::as_str).collect();
    let pull_requests = read_pull_requests(&f.pull_requests);
    let asked = asked(&f.approvals);
    assert!(f.later.documents.len() >= 2);
    for (n, case) in f.later.documents.iter().enumerate() {
        // As a push or a fetch brings it: the document whole, read by serde.
        let state: SidebarState = serde_json::from_value(case.raw.clone()).expect("a document reads");
        assert_eq!((&state.later, &state.view), (&case.later, &case.view), "document {n}");
        let inputs = Inputs { conversations: &f.conversations, state: &state, directory: "", attention: &attention, pull_requests: &pull_requests, now: f.now, held: &NothingHeld, asked: &asked };
        let groups: Vec<LaterGroupCase> = later_groups(&inputs, &[])
            .iter()
            .map(|g| LaterGroupCase { id: g.id.id().to_string(), label: g.id.label().to_string(), rows: g.rows.iter().map(|r| LaterRowCase { id: r.chat.id.clone(), taken: r.taken }).collect() })
            .collect();
        assert_eq!(groups, case.groups, "document {n}");
        let count = later_count(&f.conversations, &state, f.now);
        assert_eq!(CountCase { saved: count.saved, due: count.due, next: count.next }, case.count, "document {n}");
        let come = later_come(&f.conversations, &state, f.now);
        assert_eq!(ComeCase { rows: come.rows.iter().map(|(c, _)| c.id.clone()).collect(), next: come.next }, case.come, "document {n}");
        let mut taken = state.clone();
        apply(&mut taken, &SidebarOp::TakeLater { id: "c03".into(), at: f.now });
        assert_eq!(taken.later, case.taken, "document {n} taken");
        let mut noted = state.clone();
        apply(&mut noted, &SidebarOp::NoteLater { id: "c04".into(), note: "una nota".into() });
        assert_eq!(noted.later, case.noted, "document {n} noted");
    }
}

#[test]
fn which_chats_can_be_saved_for_later_is_the_web_builds() {
    let f = fixtures();
    let chats: HashMap<&str, &Conversation> = f.conversations.iter().map(|c| (c.id.as_str(), c)).collect();
    assert!(f.later.saveable.len() >= 9);
    for case in &f.later.saveable {
        let c = chats[case.id.as_str()];
        assert_eq!((can_save_later(c, &case.state), later_refusal_of(c, &case.state).map(str::to_string)), (case.can, case.why.clone()), "{}", case.id);
    }
}
