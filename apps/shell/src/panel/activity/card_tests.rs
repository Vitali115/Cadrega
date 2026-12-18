//! Our Riepilogo drawn natively: what its card shows of a chat (data.rs), what it is drawn with
//! in each style and mode, and its window over the shell's: where it stands for the pose, that
//! no page draws it, what its presses do, how it is held out of sight and comes back.
use super::data::{self, Dot, Facts, Mark, Section, Tone};
use super::*;
use crate::kit::css::{self, Mode, Paint};
use crate::kit::panel_theme::windowed;
use crate::kit::style::StyleDoc;
use crate::kit::theme::{Appearance, Glass, Theme};
use cadrega_core_client::Conversation;
use cadrega_sidebar::ChatPullRequest;

const NOW: f64 = 1_800_000_000_000.;

fn chat(extra: Value) -> Conversation {
    let mut record = json!({ "id": "a", "title": "Alpha", "provider": "demo", "cwd": "/w/app", "state": "running", "runId": "run-1", "updatedAt": 2 });
    record.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    serde_json::from_value(record).unwrap()
}

fn card_of(c: &Conversation, all: &[Conversation], prs: &[ChatPullRequest], facts: &Facts, plan_docked: bool) -> data::Card {
    data::card(data::Of { chat: c, all, pull_requests: prs, facts, plan_docked, orchestra: None, colors: &Default::default(), now: NOW })
}

fn facts() -> Facts {
    Facts { chat: "a".into(), environment: Some(Vec::new()), git: Some(None), ..Facts::default() }
}

// ── What the card shows ─────────────────────────────────────────────────────────

#[test]
fn the_project_and_its_branch_with_the_branchs_pull_requests_under_it() {
    let c = chat(json!({}));
    let pr = |number: u64, head: &str, branch: Option<&str>, title: &str| -> ChatPullRequest {
        serde_json::from_value(json!({ "source": "branch", "branch": branch, "pullRequest": { "url": format!("https://github.com/o/r/pull/{number}"), "repository": "o/r", "number": number, "title": title, "headBranch": head } })).unwrap()
    };
    let prs = [pr(7, "feat/x", None, "Add x"), pr(8, "old", None, ""), pr(9, "fork-branch", Some("feat/x"), "From the branch it was found on")];
    let with_git = Facts { git: Some(Some(json!({ "branch": "feat/x", "additions": 120, "deletions": 4, "files": 3, "partial": true }))), ..facts() };
    let card = card_of(&c, &[], &prs, &with_git, false);
    assert_eq!((card.project.as_str(), card.cwd.as_str()), ("app", "/w/app"));
    assert_eq!(card.branch, Some(data::Branch { name: "feat/x".into(), additions: 120, deletions: 4, partial: true, files: 3, ahead: 0, behind: 0 }));
    // Commits to push and to pull show only once the core says them, and only when some.
    assert_eq!(card::branch_sync(card.branch.as_ref().unwrap()), None);
    let synced = Facts { git: Some(Some(json!({ "branch": "feat/x", "ahead": 2, "behind": 0 }))), ..facts() };
    let branch = card_of(&c, &[], &[], &synced, false).branch.unwrap();
    assert_eq!((branch.ahead, branch.behind, card::branch_sync(&branch).as_deref()), (2, 0, Some("↑2")));
    assert_eq!(card::branch_sync(&data::Branch { ahead: 1, behind: 3, ..branch }).as_deref(), Some("↑1 ↓3"));
    assert_eq!(card.git, data::Git::Known);
    assert_eq!(card.branch_prs.iter().map(|p| p.title.as_str()).collect::<Vec<_>>(), ["Add x", "From the branch it was found on"]);
    // One with no title is named by its number; its tip says where it is.
    assert_eq!(card.other_prs.iter().map(|p| (p.title.as_str(), p.tip.as_str())).collect::<Vec<_>>(), [("PR #8", "PR #8\no/r #8")]);
    // Outside Git no branch, and every pull request in its own section.
    let card = card_of(&c, &[], &prs, &facts(), false);
    assert!(card.branch.is_none() && card.branch_prs.is_empty() && card.other_prs.len() == 3);
    // What the core said for another chat is not this one's.
    let other = Facts { chat: "b".into(), ..with_git };
    assert!(card_of(&c, &[], &prs, &other, false).branch.is_none());
    assert!(!Facts::default().ready() && facts().ready() && !Facts { git: None, ..facts() }.ready());
}

#[test]
fn the_folder_says_clean_dirty_not_git_or_no_project() {
    let git = |v: Value| Facts { git: Some(Some(v)), ..facts() };
    // Clean: nothing uncommitted, the row says «pulito».
    let card = card_of(&chat(json!({})), &[], &[], &git(json!({ "branch": "main", "additions": 0, "deletions": 0, "files": 0 })), false);
    assert!(card.branch.as_ref().unwrap().clean() && card.git == data::Git::Known);
    // Dirty: a new empty file is still a change, as are lines too many to count.
    let card = card_of(&chat(json!({})), &[], &[], &git(json!({ "branch": "main", "additions": 0, "deletions": 0, "files": 1 })), false);
    assert!(!card.branch.unwrap().clean());
    let card = card_of(&chat(json!({})), &[], &[], &git(json!({ "branch": "main", "additions": 0, "deletions": 0, "files": 0, "partial": true })), false);
    assert!(!card.branch.unwrap().clean());
    // A folder the core read that is no repository: «Cartella senza Git», no branch.
    let card = card_of(&chat(json!({})), &[], &[], &facts(), false);
    assert_eq!((card.git, card.branch.is_none(), card.project.as_str()), (data::Git::NoRepository, true, "app"));
    // Not read yet: nothing said about Git.
    assert_eq!(card_of(&chat(json!({})), &[], &[], &Facts { git: None, ..facts() }, false).git, data::Git::Known);
    // No project: said as such, never as a folder named after the placeholder.
    let card = card_of(&chat(json!({ "cwd": cadrega_sidebar::NO_PROJECT })), &[], &[], &facts(), false);
    assert_eq!((card.git, card.project.as_str()), (data::Git::NoProject, "Senza progetto"));
}

#[test]
fn a_fork_links_to_the_chat_it_came_from_and_a_source_counts_its_forks() {
    let root = chat(json!({ "id": "root", "title": "Radice" }));
    let fork = chat(json!({ "id": "f1", "title": "Ramo", "forkOf": "root", "forkRoot": "root" }));
    let second = chat(json!({ "id": "f2", "title": "", "forkOf": "root", "forkRoot": "root" }));
    let nested = chat(json!({ "id": "f3", "title": "Sotto", "forkOf": "f1", "forkRoot": "root" }));
    let gone = chat(json!({ "id": "f4", "title": "Via", "forkOf": "root", "forkRoot": "root", "botDeletedAt": 5 }));
    let all = [root.clone(), fork.clone(), second.clone(), nested.clone(), gone];
    let of = |c: &Conversation| card_of(c, &all, &[], &Facts { chat: c.id.clone(), ..facts() }, false).fork;
    // The source: no parent, its live forks counted (one deleted is not).
    assert_eq!(of(&root), Some(data::Fork { of: false, parent: None, forks: 2 }));
    // A fork: its source by id and title; a fork of a fork names its own source, not the root.
    assert_eq!(of(&fork), Some(data::Fork { of: true, parent: Some(("root".into(), "Radice".into())), forks: 1 }));
    assert_eq!(of(&nested), Some(data::Fork { of: true, parent: Some(("f1".into(), "Ramo".into())), forks: 0 }));
    // A source the window no longer has: still a fork, no row to open.
    let orphan = chat(json!({ "id": "o", "forkOf": "missing" }));
    assert_eq!(of(&orphan), Some(data::Fork { of: true, parent: None, forks: 0 }));
    // A plain chat: nothing.
    assert_eq!(of(&chat(json!({}))), None);
    // A source with no title is named for what it is.
    let untitled = chat(json!({ "id": "u", "title": "" }));
    let child = chat(json!({ "id": "c", "forkOf": "u" }));
    let all = [untitled, child.clone()];
    assert_eq!(card_of(&child, &all, &[], &facts(), false).fork.unwrap().parent, Some(("u".into(), "chat d'origine".into())));
}

#[test]
fn each_pull_request_says_where_it_stands_and_alarms_only_what_to_act_on() {
    let pr = |extra: Value| -> ChatPullRequest {
        let mut p = json!({ "url": "https://github.com/o/r/pull/1", "repository": "o/r", "number": 1, "title": "T", "headBranch": "x", "state": "open" });
        p.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        serde_json::from_value(json!({ "source": "agent", "pullRequest": p })).unwrap()
    };
    let cases: [(Value, Option<&str>, bool); 10] = [
        (json!({}), None, false),
        (json!({ "isDraft": true }), Some("bozza"), false),
        (json!({ "state": "merged" }), Some("unita"), false),
        (json!({ "state": "closed" }), Some("chiusa"), false),
        (json!({ "checks": "pending" }), Some("check in corso"), false),
        (json!({ "checks": "failing" }), Some("check falliti"), true),
        (json!({ "checks": "passing", "mergeable": "conflicting" }), Some("conflitti"), true),
        (json!({ "checks": "passing", "mergeable": "mergeable", "mergeState": "CLEAN" }), Some("pronta"), false),
        (json!({ "checks": "passing" }), Some("check superati"), false),
        (json!({ "checks": null }), None, false),
    ];
    for (extra, words, alarm) in cases {
        let item = pr(extra.clone());
        assert_eq!(data::pr_state(&item), (words, alarm), "{extra}");
        let card = card_of(&chat(json!({})), &[], std::slice::from_ref(&item), &facts(), false);
        assert_eq!((card.other_prs[0].state, card.other_prs[0].alarm), (words, alarm));
    }
    // Linked and not read from GitHub yet: nothing claimed.
    let mut pending = pr(json!({ "isDraft": true }));
    pending.pending = true;
    assert_eq!(data::pr_state(&pending), (None, false));
}

#[test]
fn the_plan_shows_only_docked_here_and_says_where_it_stands() {
    let steps = json!([{ "content": "Look", "status": "completed" }, { "content": "Build", "status": "in_progress" }, { "content": "Ship", "status": "pending" }]);
    let plan = |extra: Value| {
        let mut plan = json!({ "runId": "run-1", "turnId": "t", "source": "cadrega", "steps": steps, "updatedAt": 1 });
        plan.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        chat(json!({ "plan": plan }))
    };
    // In the chat by default: the Riepilogo has no «Piano».
    assert!(card_of(&plan(json!({})), &[], &[], &facts(), false).plan.is_none());
    let open = card_of(&plan(json!({})), &[], &[], &facts(), true).plan.unwrap();
    assert_eq!((open.head.as_str(), open.open, open.moving), ("2 di 3", true, true));
    assert_eq!(open.steps.iter().map(|s| (s.text.as_str(), s.mark)).collect::<Vec<_>>(), [("Look", Mark::Completed), ("Build", Mark::Running), ("Ship", Mark::Pending)]);
    // A list longer than the record keeps: counted over the whole of it.
    assert_eq!(data::plan(&plan(json!({ "offset": 10, "total": 40 }))).unwrap().head, "12 di 40");
    // Its run ended badly, or is gone without a word: still, where it stopped.
    assert_eq!(data::plan(&plan(json!({ "ended": "failed" }))).map(|p| (p.head, p.open)), Some(("fermo a 2 di 3".into(), false)));
    assert_eq!(data::plan(&plan(json!({ "runId": "an-earlier-run" }))).unwrap().head, "fermo a 2 di 3");
    assert_eq!(data::plan(&plan(json!({ "ended": "waiting" }))).unwrap().head, "in attesa · 2 di 3");
    // A regular end, or no steps: nothing.
    assert!(data::plan(&plan(json!({ "ended": "completed" }))).is_none());
    assert!(data::plan(&chat(json!({ "plan": { "runId": "run-1", "steps": [] } }))).is_none() && data::plan(&chat(json!({}))).is_none());
    // The chat says nothing, or waits for the person: the step at work stands still.
    let mut resting = plan(json!({}));
    resting.silent = true;
    assert!(!data::plan(&resting).unwrap().moving);
    // Everything done: it stands on the last.
    let done = chat(json!({ "plan": { "runId": "run-1", "steps": [{ "content": "A", "status": "completed" }, { "content": "B", "status": "completed" }] } }));
    assert_eq!(data::plan(&done).unwrap().head, "2 di 2");
}

#[test]
fn the_objectives_milestones_carry_their_orchestra_badges_live() {
    let c = chat(json!({
        "work": { "goal": "Ship 3.5", "rev": 4, "decisions": ["No push"], "milestones": [
            { "id": "m1", "title": "Core", "status": "completed" },
            { "id": "m2", "title": "Shell", "status": "in_progress", "note": "halfway", "link": { "kind": "chat", "key": "shell" } },
            { "id": "m3", "title": "Docs", "status": "blocked", "link": { "kind": "chat", "key": "docs", "conversationId": "d" } },
            { "id": "m4", "title": "Later", "status": "pending", "link": { "kind": "chat", "key": "nobody" } },
            { "id": "m5", "title": "Scored", "status": "pending", "link": { "kind": "score", "score": "s1", "task": "t2" } },
            { "id": "m6", "title": "Whole score", "status": "pending", "link": { "kind": "score", "score": "missing" } }
        ] },
        "scores": [{ "id": "s1", "title": "Release", "tasks": [{ "id": "t1", "title": "One", "state": "done" }, { "id": "t2", "title": "Two", "state": "blocked" }] }]
    }));
    let started = |id: &str, key: &str, state: &str, extra: Value| {
        let mut link = json!({ "parent": "a", "root": "a", "key": key });
        link.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        serde_json::from_value::<Conversation>(json!({ "id": id, "title": format!("Chat {key}"), "provider": "demo", "cwd": "/w", "state": state, "updatedAt": 1, "orchestra": link })).unwrap()
    };
    let all = [started("s", "shell", "running", json!({})), started("d", "docs", "failed", json!({ "report": { "status": "failed" } })), started("x", "of-another", "running", json!({ "parent": "zzz" }))];
    let work = card_of(&c, &all, &[], &facts(), false).work.unwrap();
    assert_eq!((work.head.as_str(), work.goal.as_str(), work.decisions.as_slice()), ("1 di 6", "Ship 3.5", &["No push".to_string()][..]));
    let badges: Vec<_> = work.milestones.iter().map(|m| m.badge.as_ref().map(|b| (b.label.as_str(), b.tone, b.chat.as_deref()))).collect();
    assert_eq!(badges, [
        None,
        Some(("in corso", Tone::Running, Some("s"))),
        Some(("errore", Tone::Failed, Some("d"))),
        // A chat not started yet: its key, waiting, opening nothing.
        Some(("nobody", Tone::Waiting, None)),
        Some(("bloccato", Tone::Waiting, None)),
        Some(("missing", Tone::Waiting, None)),
    ]);
    assert_eq!(work.milestones.iter().map(|m| m.mark).collect::<Vec<_>>(), [Mark::Completed, Mark::Running, Mark::Failed, Mark::Pending, Mark::Pending, Mark::Pending]);
    assert_eq!((work.milestones[0].done, work.milestones[1].note.as_deref()), (true, Some("halfway")));
    // No milestones: its revision; no goal: no section.
    assert_eq!(data::work(&chat(json!({ "work": { "goal": "G", "rev": 7 } })), &[]).unwrap().head, "rev 7");
    assert!(data::work(&chat(json!({ "work": { "goal": "" } })), &[]).is_none() && data::work(&chat(json!({})), &[]).is_none());
}

#[test]
fn routines_show_their_last_run_and_when_they_start_next() {
    let c = chat(json!({ "routines": [
        { "id": "r1", "name": "Mattino", "enabled": true, "nextAt": NOW + 3_600_000., "runs": [{ "state": "failed" }, { "state": "delivered" }] },
        { "id": "r2", "name": "Sera", "enabled": false, "nextAt": NOW, "runs": [{ "state": "failed" }] },
        { "id": "r3", "name": "Tolta", "enabled": true, "deletedAt": 5 },
        { "id": "r4", "name": "Mai partita", "enabled": true },
        { "id": "r5", "name": "Persa", "enabled": true, "runs": [{ "state": "missed" }] }
    ] }));
    let routines = data::routines(&c, NOW);
    assert_eq!(routines.iter().map(|r| (r.id.as_str(), r.enabled, r.dot)).collect::<Vec<_>>(), [("r1", true, Dot::Ok), ("r2", false, Dot::Idle), ("r4", true, Dot::Idle), ("r5", true, Dot::Warn)]);
    assert_eq!((routines[1].words.as_str(), routines[2].words.as_str()), ("Sospesa", "Attiva"));
    // How the last run went, in a word: none before a first run or while suspended.
    assert_eq!(routines.iter().map(|r| r.outcome).collect::<Vec<_>>(), [Some("riuscita"), None, None, Some("saltata")]);
    // Words of the day, wherever the test runs: today, tomorrow, a weekday, a date.
    let midday = NOW - (NOW % 86_400_000.) + 43_200_000.;
    let (today, tomorrow) = (data::next_words(midday, midday), data::next_words(midday + 86_400_000., midday));
    assert!(today.starts_with("oggi ") && today.contains(':'), "{today}");
    assert!(tomorrow.starts_with("domani "), "{tomorrow}");
    let weekday = data::next_words(midday + 3. * 86_400_000., midday);
    assert!(["dom", "lun", "mar", "mer", "gio", "ven", "sab"].iter().any(|d| weekday.starts_with(&format!("{d} "))), "{weekday}");
    let dated = data::next_words(midday + 40. * 86_400_000., midday);
    assert!(dated.chars().next().unwrap().is_ascii_digit() && dated.split(' ').count() == 3, "{dated}");
}

#[test]
fn a_commands_terminal_is_one_process_and_each_port_one_servers_row() {
    let minute = 60_000.;
    let resources = vec![
        json!({ "id": "t1", "terminalId": "t1", "kind": "terminal", "source": "user", "title": "pnpm dev", "command": "pnpm dev", "status": "running", "startedAt": NOW - 30. * minute, "ports": [5173], "usage": { "memoryMb": 2150, "cpu": 12.4, "heavy": "memory" } }),
        // Its own server: the port's row, not another process. Since the earlier of its start and
        // of when its port was first seen listening.
        json!({ "id": "s1", "terminalId": "t1", "kind": "server", "source": "user", "title": "vite", "status": "running", "startedAt": NOW - 12. * minute, "ports": [5173], "listening": [{ "port": 5173, "since": NOW - 11. * minute }] }),
        // A plain shell, and a server found inside it: the server shows on its own.
        json!({ "id": "t2", "terminalId": "t2", "kind": "terminal", "source": "user", "title": "zsh", "status": "running", "startedAt": NOW - 50. * minute, "ports": [] }),
        json!({ "id": "s2", "terminalId": "t2", "kind": "server", "source": "agent", "title": "python -m http.server", "status": "stopping", "startedAt": NOW - 90. * minute, "ports": [8000, 8001] }),
        json!({ "id": "gone", "kind": "terminal", "title": "old", "command": "make", "status": "exited", "startedAt": 1, "ports": [9999] }),
    ];
    let f = Facts { environment: Some(resources), stopping: ["t1".to_string()].into(), said: [("s2".to_string(), "Porta non raggiungibile".to_string())].into(), ..facts() };
    let card = card_of(&chat(json!({})), &[], &[], &f, false);
    // The oldest first; what exited is gone.
    assert_eq!(card.processes.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["s2", "t1"]);
    let (server, command) = (&card.processes[0], &card.processes[1]);
    assert_eq!((command.title.as_str(), command.usage.as_deref(), command.heavy, command.terminal.as_deref(), command.stopping), ("pnpm dev", Some("2,1 GB · 12 %"), true, Some("t1"), true));
    assert_eq!(command.tip, "pnpm dev\nlocalhost:5173\nOccupa molta memoria: 2,1 GB · 12 %\nApri il suo terminale");
    assert!(server.stopping && server.usage.is_none() && !server.heavy, "the core says it is stopping");
    assert_eq!(server.tip, "python -m http.server\nlocalhost:8000, localhost:8001\nApri il suo terminale");
    // Servers: the oldest first, a port once, on the row of the process that listens.
    assert_eq!(card.servers.iter().map(|s| (s.id.as_str(), s.ports.clone(), s.words.as_str())).collect::<Vec<_>>(), [
        ("s2", vec![8000, 8001], "Avviato da un agente · da 1 h"),
        ("s1", vec![5173], "Avviato da un terminale · da 12 min"),
    ]);
    assert_eq!((card.servers[0].said.as_deref(), card.servers[1].said.as_deref()), (Some("Porta non raggiungibile"), None));
    assert_eq!(data::usage_label(&json!({ "usage": { "memoryMb": 512, "cpu": 0.4 } })).as_deref(), Some("512 MB · 0 %"));
    assert_eq!(data::usage_label(&json!({})), None);
    // No resources: neither section.
    let empty = card_of(&chat(json!({})), &[], &[], &facts(), false);
    assert!(empty.processes.is_empty() && empty.servers.is_empty());
}

#[test]
fn subagents_are_the_chats_agents_not_its_started_chats_nor_its_processes() {
    let executions = vec![
        json!({ "id": "e1", "conversationId": "a", "kind": "agent", "name": "Explore", "status": "running", "lastSeq": 5, "provider": "claude" }),
        json!({ "id": "e2", "conversationId": "a", "kind": "agent", "name": "Plan", "status": "waiting", "lastSeq": 9, "provider": "codex" }),
        json!({ "id": "e3", "conversationId": "a", "kind": "agent", "name": "Review", "status": "completed", "lastSeq": 2, "endedAt": 50 }),
        json!({ "id": "e4", "conversationId": "a", "kind": "background-command", "name": "Agent", "status": "running", "lastSeq": 7, "command": "pnpm dev" }),
        json!({ "id": "e5", "conversationId": "a", "kind": "agent", "name": "Started chat", "status": "running", "lastSeq": 8, "chat": { "id": "s", "key": "shell" } }),
        json!({ "id": "e6", "conversationId": "elsewhere", "kind": "agent", "name": "Other", "status": "running", "lastSeq": 1 }),
    ];
    let f = Facts { executions: Some(executions.clone()), ..facts() };
    let agents = card_of(&chat(json!({})), &[], &[], &f, false).agents.unwrap();
    // Those at work, the latest first.
    assert_eq!((agents.running, agents.finished, agents.rests), (2, 1, false));
    assert_eq!(agents.faces.iter().map(|face| (face.id.as_str(), face.provider.as_str())).collect::<Vec<_>>(), [("e2", "codex"), ("e1", "claude")]);
    // A replacement on the same provider must invalidate the card.
    let mut changed = executions.clone();
    changed[0]["id"] = json!("e7");
    assert_ne!(data::agents(&chat(json!({})), Some(&changed)).unwrap(), agents);
    // None at work: the latest that ended, standing still with a chat that waits for the person.
    let ended: Vec<Value> = executions[2..3].to_vec();
    let asking = chat(json!({ "state": "approval" }));
    let agents = data::agents(&asking, Some(&ended)).unwrap();
    assert_eq!((agents.running, agents.finished, agents.faces.len(), agents.rests), (0, 1, 1, true));
    assert_eq!(agents.faces[0].id, "e3");
    assert_eq!([data::done_words(1), data::done_words(3)], ["1 completato", "3 completati"]);
    // Only processes and started chats: no section. Never more than five faces.
    assert!(data::agents(&chat(json!({})), Some(&executions[3..])).is_none() && data::agents(&chat(json!({})), None).is_none());
    let many: Vec<Value> = (0..9).map(|i| json!({ "id": format!("m{i}"), "conversationId": "a", "kind": "agent", "name": "A", "status": "running", "lastSeq": i })).collect();
    assert_eq!(data::agents(&chat(json!({})), Some(&many)).unwrap().faces.len(), 5);
}

#[test]
fn pictures_widgets_and_installed_apps_have_their_sections_only_with_something_to_show() {
    let media = vec![
        json!({ "id": "i1", "type": "image/png" }),
        json!({ "id": "doc", "type": "application/pdf" }),
        json!({ "id": "i2", "type": "image/jpeg" }),
        json!({ "id": "i3", "type": "image/webp" }),
        json!({ "id": "i4", "type": "image/gif" }),
        json!({ "id": "i5", "type": "image/png" }),
    ];
    let f = Facts {
        media: Some(media),
        widgets: Some(vec![json!({ "itemId": "w1" }), json!({ "itemId": "w2" })]),
        apps: vec![
            json!({ "appId": "x", "title": "Deploy", "rows": [{ "label": "Produzione", "detail": "2 min fa", "status": "warn", "url": "https://example.com/d" }, { "label": "Anteprima" }] }),
            json!({ "appId": "quiet", "title": "Nothing", "rows": [] }),
            json!({ "appId": "note", "title": "Solo una nota", "rows": [], "note": "Non collegata" }),
        ],
        ..facts()
    };
    let card = card_of(&chat(json!({})), &[], &[], &f, false);
    // Four places, the latest first; what is no picture is not there; the count is of all of them.
    assert_eq!(card.media, Some(data::Strip { count: 5, ids: vec!["i1".into(), "i2".into(), "i3".into(), "i4".into()] }));
    // One «Artefatti» for pictures and widgets: seven in all, four places.
    let artifacts = card.artifacts.as_ref().unwrap();
    assert_eq!((artifacts.count, artifacts.items.len(), artifacts.tool), (7, 4, "media"));
    assert_eq!(card.apps.iter().map(|a| (a.title.as_str(), a.rows.len(), a.note.as_deref())).collect::<Vec<_>>(), [("Deploy", 2, None), ("Solo una nota", 0, Some("Non collegata"))]);
    assert_eq!(card.apps[0].rows[0], data::AppRow { label: "Produzione".into(), detail: Some("2 min fa".into()), warn: true, url: Some("https://example.com/d".into()) });
    let none = card_of(&chat(json!({})), &[], &[], &Facts { media: Some(vec![json!({ "id": "doc", "type": "text/plain" })]), widgets: Some(Vec::new()), ..facts() }, false);
    assert!(none.media.is_none() && none.artifacts.is_none() && none.apps.is_empty());
}

#[test]
fn a_strips_picture_is_cut_to_its_place() {
    let mut png = Vec::new();
    image::DynamicImage::ImageRgba8(image::RgbaImage::new(1200, 400)).write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
    let cut = tile(&png).unwrap();
    assert_eq!((cut.size(0).width.0, cut.size(0).height.0), (176, 132), "4 : 3, at twice the place's points");
    let mut small = Vec::new();
    image::DynamicImage::ImageRgba8(image::RgbaImage::new(40, 90)).write_to(&mut std::io::Cursor::new(&mut small), image::ImageFormat::Png).unwrap();
    assert_eq!((tile(&small).unwrap().size(0).width.0, tile(&small).unwrap().size(0).height.0), (40, 30));
    assert!(tile(b"nothing").is_none());
}

/// The Riepilogo's page is asked for only for a chat of another Computer, on that Computer's
/// helper (remote_tab.rs): for a chat of this Mac's no source of the shell names it.
#[test]
fn no_page_of_this_macs_helper_draws_the_riepilogo() {
    assert_eq!(crate::panel::asks_for_page(&format!("SurfaceQuery::{}", "Activity")), ["remote_tab.rs"]);
}

#[test]
fn artefatti_merge_pictures_and_widgets_the_latest_first_with_no_widget_section_of_their_own() {
    let media = [json!({ "id": "p1", "type": "image/png", "createdAt": 50 }), json!({ "id": "doc", "type": "application/pdf", "createdAt": 45 }), json!({ "id": "p2", "type": "image/jpeg", "createdAt": 20 })];
    let widgets = [json!({ "itemId": "w1", "createdAt": 60, "visual": { "title": "Grafico" } }), json!({ "itemId": "w2", "createdAt": 30 }), json!({ "itemId": "w3", "createdAt": 10 })];
    let a = data::artifacts(Some(&media), Some(&widgets)).unwrap();
    assert_eq!(a.count, 5, "two pictures and three widgets: what is no picture is not one");
    assert_eq!(
        a.items,
        [
            data::Artifact::Widget { index: 0, title: "Grafico".into() },
            data::Artifact::Picture { id: "p1".into(), index: 0 },
            data::Artifact::Widget { index: 1, title: "Widget".into() },
            data::Artifact::Picture { id: "p2".into(), index: 1 },
        ],
        "newest first; each index is its place among its own kind, as its viewer counts"
    );
    assert_eq!(a.tool, "media");
    // Widgets alone: «Visualizza tutto» is their tab; nothing at all: no section.
    assert_eq!(data::artifacts(None, Some(&widgets[..1])).map(|a| (a.count, a.tool)), Some((1, "widgets")));
    assert!(data::artifacts(Some(&media[1..2]), Some(&[])).is_none() && data::artifacts(None, None).is_none());
    // Without `createdAt` each list keeps its order, pictures first on a tie.
    let plain = data::artifacts(Some(&[json!({ "id": "x", "type": "image/png" })]), Some(&[json!({ "itemId": "y" })])).unwrap();
    assert!(matches!(plain.items[0], data::Artifact::Picture { .. }) && matches!(plain.items[1], data::Artifact::Widget { .. }));
    // The old sections' names in a saved layout are «Artefatti» now.
    assert_eq!((Section::from_key("media"), Section::from_key("widgets"), Section::from_key("nope")), (Some(Section::Artifacts), Some(Section::Artifacts), None));
    assert!(!Section::ALL.iter().any(|s| s.title() == "Widget" || s.title() == "Media"));
}

#[test]
fn obiettivo_is_compact_one_line_milestones_their_words_in_the_tooltip() {
    let c = chat(json!({ "work": { "goal": "Ship", "rev": 2, "decisions": ["A", "B"], "milestones": [
        { "id": "m1", "title": "Core", "status": "completed", "note": "done long ago" },
        { "id": "m2", "title": "Shell", "status": "in_progress" },
        { "id": "m3", "title": "Docs", "status": "blocked" },
        { "id": "m4", "title": "Later", "status": "pending" }
    ] } }));
    let work = data::work(&c, &[]).unwrap();
    let words: Vec<_> = work.milestones.iter().map(data::milestone_word).collect();
    assert_eq!(words, [None, Some(("in corso".to_string(), Tone::Running)), Some(("fermo".to_string(), Tone::Failed)), None]);
    assert!(!work.finished());
    let all_done = data::work(&chat(json!({ "work": { "goal": "G", "rev": 1, "milestones": [{ "id": "m", "title": "M", "status": "completed" }] } })), &[]).unwrap();
    assert!(all_done.finished());
    assert!(!data::work(&chat(json!({ "work": { "goal": "G", "rev": 1 } })), &[]).unwrap().finished(), "no milestones is not done");
}

#[test]
fn the_fork_icon_is_a_clean_git_fork() {
    let svg = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/assets/icons/fork.svg")).unwrap();
    assert!(svg.starts_with("<svg") && svg.trim_end().ends_with("</svg>"));
    assert_eq!(svg.matches("<circle").count(), 3, "three nodes");
    assert!(svg.contains(r#"viewBox="0 0 24 24""#) && svg.contains(r#"stroke="currentColor""#) && svg.contains(r#"stroke-width="1.5""#));
    assert!(!svg.contains("5 5m0 5V5h5"), "no longer the split arrows");
}

#[test]
fn the_sections_layout_reorders_hides_and_survives_what_it_cannot_read() {
    use super::prefs::{SectionPrefs, slot_at};
    let mut p = SectionPrefs::default();
    assert_eq!(p.visible(), Section::ALL.to_vec());
    // Drawn now: only those with something to show.
    let shown = [Section::Work, Section::Processes, Section::Artifacts];
    // «Artefatti» dropped before «Obiettivo»: first, before every section.
    assert!(p.drop_at(Section::Artifacts, &shown, 0));
    assert_eq!(p.order[0], Section::Artifacts);
    // Dropped where it stands, or just after itself: nothing changes.
    let shown = [Section::Artifacts, Section::Work, Section::Processes];
    assert!(!p.drop_at(Section::Work, &shown, 1) && !p.drop_at(Section::Work, &shown, 2));
    // After the last drawn: right after «Processi», not at the very end of the order.
    assert!(p.drop_at(Section::Work, &shown, 3));
    let at = |p: &SectionPrefs, s| p.order.iter().position(|x| *x == s).unwrap();
    assert_eq!(at(&p, Section::Work), at(&p, Section::Processes) + 1);
    assert_eq!(p.order.len(), Section::ALL.len(), "every section once");
    assert!(!p.drop_at(Section::Work, &shown, 9), "a slot past the end is none");
    // Hiding: every one hidden is what the ghost row is for.
    for s in Section::ALL {
        p.toggle(s);
    }
    assert!(p.all_hidden() && p.visible().is_empty());
    p.toggle(Section::Plan);
    assert!(!p.all_hidden() && p.visible() == [Section::Plan]);
    // Round trip, in the person's order.
    let again = SectionPrefs::from_json(&p.to_json());
    assert_eq!(again, p);
    // What cannot be read is the card's own; unknown names are passed over, old names are
    // «Artefatti», duplicates once, a missing section at its own place.
    assert_eq!(SectionPrefs::from_json("{ not json"), SectionPrefs::default());
    assert_eq!(SectionPrefs::from_json("[1, 2]"), SectionPrefs::default());
    let old = SectionPrefs::from_json(r#"{ "order": ["apps", "nope", "widgets", "media", "work", "apps"], "hidden": ["media", 7, "gone"] }"#);
    assert_eq!(&old.order[..3], &[Section::Apps, Section::Artifacts, Section::Work]);
    assert_eq!(old.order.len(), Section::ALL.len());
    assert_eq!(old.order[3], Section::Plan, "a section not named comes after the one before it in the card's order");
    assert_eq!(old.hidden, HashSet::from([Section::Artifacts]));
    // Kept on disk whole: read back, and a missing file is the default.
    let dir = std::env::temp_dir().join(format!("riepilogo-layout-{}", std::process::id()));
    let path = dir.join(super::prefs::FILE);
    p.save(&path).unwrap();
    assert_eq!(SectionPrefs::load(&path), p);
    assert!(!path.with_extension("json.tmp").exists(), "renamed into place");
    std::fs::write(&path, "garbage").unwrap();
    assert_eq!(SectionPrefs::load(&path), SectionPrefs::default());
    assert_eq!(SectionPrefs::load(&dir.join("missing.json")), SectionPrefs::default());
    let _ = std::fs::remove_dir_all(&dir);
    assert!(SectionPrefs::path().is_none(), "the checks never write the person's file");
    // The drop slot: how many middles are above the pointer.
    let blocks = [(0., 40.), (40., 100.), (100., 120.)];
    assert_eq!([slot_at(-5., &blocks), slot_at(30., &blocks), slot_at(75., &blocks), slot_at(119., &blocks)], [0, 1, 2, 3]);
}

#[test]
fn the_branch_menu_filters_offers_to_create_and_says_what_git_refused() {
    use super::branch_menu::{BranchMenu, Branches, Entry, Key, entries, refusal, valid_name};
    let b = Branches::from_answer(&json!({ "current": "feat/x", "branches": ["main", "feat/x", "feat/y", "Fix-Login"] }));
    assert_eq!(b.current.as_deref(), Some("feat/x"));
    // Nothing typed: every branch, the current first and checked.
    let all = entries(&b, "");
    assert_eq!(all[0], Entry::Branch { name: "feat/x".into(), current: true });
    assert_eq!(all.len(), 4);
    // Typed: those holding it, any case; an exact name offers no «Crea».
    let names = |q: &str| entries(&b, q).iter().filter(|e| matches!(e, Entry::Branch { .. })).map(Entry::label).collect::<Vec<_>>();
    assert_eq!(names("FEAT"), ["feat/x", "feat/y"]);
    assert_eq!(names("fix"), ["Fix-Login"]);
    assert!(!entries(&b, "main").iter().any(|e| matches!(e, Entry::Create(_))));
    // A new valid name: «Crea branch «…»» after the matches; an invalid one: nothing to create.
    let new = entries(&b, "feat/z");
    assert_eq!(new.last(), Some(&Entry::Create("feat/z".into())));
    assert_eq!(new.last().unwrap().label(), "Crea branch «feat/z»");
    assert!(entries(&b, "feat").iter().any(|e| matches!(e, Entry::Create(_))), "a prefix of names is a name of its own");
    for bad in ["has space", "a..b", "-x", "x/", "x.lock", "a~b", "a:b", "@", "a//b", "x@{1}", ".hidden", "a/.b"] {
        assert!(!valid_name(bad), "{bad}");
        assert!(!entries(&b, bad).iter().any(|e| matches!(e, Entry::Create(_))), "{bad}");
    }
    for good in ["feat/riepilogo-ui", "v2.1", "w7_b"] {
        assert!(valid_name(good), "{good}");
    }
    // Git's refusal, clean: no transport prefix, two lines at most, short.
    let said = refusal("Error: error: Your local changes to the following files would be overwritten by checkout:\n\tapp.rs\nPlease commit your changes or stash them before you switch branches.\nAborting");
    assert_eq!(said, "Your local changes to the following files would be overwritten by checkout: app.rs");
    assert_eq!(refusal("  "), "Git ha rifiutato il cambio di branch");
    assert!(refusal(&"x".repeat(400)).chars().count() <= 160);
    // Keys: typed text filters, arrows move round the lines shown, Enter chooses, Escape closes,
    // a shortcut with ⌘ is left to the window.
    let mut menu = BranchMenu { branches: Some(b.clone()), ..BranchMenu::default() };
    assert_eq!(menu.key("f", Some("f"), false), Key::Taken);
    assert_eq!(menu.key("e", Some("e"), false), Key::Taken);
    assert_eq!(menu.query, "fe");
    assert_eq!(menu.key("down", None, false), Key::Taken);
    assert_eq!(menu.highlight, 1);
    assert_eq!(menu.key("backspace", None, false), Key::Taken);
    assert_eq!((menu.query.as_str(), menu.highlight), ("f", 0), "typing goes back to the first line");
    assert_eq!(menu.key("up", None, false), Key::Taken);
    let last = menu.entries().len() - 1;
    assert_eq!(menu.highlight, last, "round to the last");
    assert!(matches!(menu.key("enter", None, false), Key::Choose(_)));
    assert_eq!(menu.key("c", Some("c"), true), Key::Pass);
    assert_eq!(menu.key("escape", None, false), Key::Close);
    menu.busy = true;
    assert_eq!(menu.key("enter", None, false), Key::Taken, "no second switch while one is on its way");
    menu.error = Some("x".into());
    menu.key("a", Some("a"), false);
    assert!(menu.error.is_none(), "typing again clears what Git said");
}

#[test]
fn the_branch_rows_lines_are_whole_numbers_in_tabular_figures_never_shortened() {
    // The owner's word of 8 December: «+514786 −71», never «+514k».
    assert_eq!(data::diff_words(514_786, 71), ("+514786".to_string(), "\u{2212}71".to_string()));
    assert_eq!(data::diff_words(12_946, 2), ("+12946".to_string(), "\u{2212}2".to_string()));
    assert_eq!(data::diff_words(0, 1_234_567), ("+0".to_string(), "\u{2212}1234567".to_string()));
    for (a, d) in [(9_812, 0), (61_406, 99_999), (100_000, 1_000_000), (u64::MAX, 1)] {
        let (added, deleted) = data::diff_words(a, d);
        assert_eq!((added, deleted), (format!("+{a}"), format!("\u{2212}{d}")));
        assert!(!data::diff_words(a, d).0.contains(['k', 'M', ',', '.']) && !data::diff_words(a, d).1.contains(['k', 'M', ',', '.']), "{a} {d}: whole, never shortened");
    }
    // The minus is the true one: as wide as «+» in tabular figures.
    assert!(data::diff_words(1, 1).1.starts_with('\u{2212}') && !data::diff_words(1, 1).1.starts_with('-'));
}

#[test]
fn every_edge_of_the_card_is_on_one_grid() {
    use card::grid::*;
    // The glyph column and R 14 from the card's edges, labels at 42, a title under its rule.
    assert_eq!(EDGE, 1. + PAD + INSET);
    assert_eq!(LABEL, EDGE + GLYPH_BOX + GAP);
    assert_eq!((card::TITLE_TOP, ROW, SUB, HEAD), (12., 33., 28., 36.));
    // A press on a title: under the rule, within its row.
    let top = 100.;
    assert!(!super::prefs::in_title(top - 0.5, top) && super::prefs::in_title(top, top) && super::prefs::in_title(top + 44.9, top) && !super::prefs::in_title(top + 45., top));
    // The glyphs: one size per kind.
    assert_eq!((GLYPH, MARK, SMALL, CHEVRON, BUTTON), (18., 16., 14., 12., 24.));
}

#[test]
fn a_dragged_band_rounds_only_where_it_meets_the_cards_edge_and_its_drop_line_is_the_cards_ink() {
    // Top only, bottom only, both, square in the middle.
    assert_eq!(card::band_corners(false, false, 6.5), (0., 0.));
    assert_eq!(card::band_corners(true, false, 6.5), (6.5, 0.));
    assert_eq!(card::band_corners(false, true, 6.5), (0., 6.5));
    assert_eq!(card::band_corners(true, true, 6.5), (6.5, 6.5));
    // Concentric with the card's corner: its radius less its rim and padding (12 − 5.5), in Flat
    // and in Fumé, light and dark; never below none.
    let solid = Appearance { menus: Glass { enabled: false, intensity: 50. }, ..Appearance::cadrega() };
    let fume = StyleDoc::certified_one("fume").unwrap();
    for (style, mode) in [(StyleDoc::flat(), Mode::Dark), (StyleDoc::flat(), Mode::Light), (&fume, Mode::Dark), (&fume, Mode::Light)] {
        let t = Theme::new(&solid, style, mode);
        let ground = windowed(&t.panel.summary.card);
        let pad = card::grid::PAD + ground.inset();
        assert_eq!(card::inner_radius(&ground, pad), ground.radius - pad, "{mode:?}");
        assert_eq!((pad, card::inner_radius(&ground, pad)), (5.5, 6.5), "{mode:?}");
        // The line where a section would drop: the card's ink, white on dark, near black on
        // light; never the accent.
        let ink = card::drop_ink(&t.panel.summary);
        assert_eq!(ink, t.panel.summary.ink);
        assert_ne!(ink, t.accent, "{mode:?}");
        let expected = if mode == Mode::Dark { "#fcfcfc" } else { "#262626" };
        assert_eq!(ink, css::color(expected).unwrap(), "{mode:?}");
    }
    let mut tiny = windowed(&Theme::new(&solid, StyleDoc::flat(), Mode::Dark).panel.summary.card);
    tiny.radius = 3.;
    assert_eq!(card::inner_radius(&tiny, 5.5), 0.);
}

#[test]
fn the_sections_own_order_is_the_reviews_and_a_saved_order_keeps_its_own() {
    use super::prefs::SectionPrefs;
    assert_eq!(
        Section::ALL,
        [Section::Work, Section::Plan, Section::Orchestra, Section::Agents, Section::PullRequests, Section::Servers, Section::Processes, Section::Routines, Section::Artifacts, Section::Apps]
    );
    assert_eq!(SectionPrefs::default().visible(), Section::ALL.to_vec());
    // The person's saved order stays theirs; a section it does not name comes where the card's
    // own order puts it.
    let saved = SectionPrefs::from_json(r#"{ "order": ["routines", "work", "plan", "pullRequests", "servers", "processes", "orchestra", "agents", "artifacts", "apps"] }"#);
    assert_eq!(saved.order[..3], [Section::Routines, Section::Work, Section::Plan]);
    let partial = SectionPrefs::from_json(r#"{ "order": ["apps", "work"] }"#);
    assert_eq!(partial.order, [Section::Apps, Section::Work, Section::Plan, Section::Orchestra, Section::Agents, Section::PullRequests, Section::Servers, Section::Processes, Section::Routines, Section::Artifacts]);
}

#[test]
fn a_started_chats_stop_names_what_its_row_was_drawn_with() {
    let started = |link: Value| -> Conversation { serde_json::from_value(json!({ "id": "s", "title": "S", "provider": "claude", "cwd": "/w", "state": "running", "updatedAt": 1, "orchestra": link })).unwrap() };
    let base = json!({ "parent": "a", "root": "a", "key": "k" });
    let with = |extra: Value| {
        let mut link = base.clone();
        link.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        started(link)
    };
    // Its turn at work, else its wait for a place, else its hold on its own chats.
    assert_eq!(data::stop_subject(&with(json!({ "live": { "runId": "r1" }, "pending": { "at": 5 } }))), Some(json!({ "kind": "run", "parent": "a", "runId": "r1" })));
    assert_eq!(data::stop_subject(&with(json!({ "pending": { "at": 5 } }))), Some(json!({ "kind": "queued", "parent": "a", "since": 5 })));
    assert_eq!(data::stop_subject(&with(json!({ "pending": { "at": 1_765_190_000_123u64 } }))).unwrap()["since"].to_string(), "1765190000123", "as published, not as a float");
    assert_eq!(data::stop_subject(&with(json!({ "live": { "runId": "" } }))), None, "no run named: nothing drawn to stop");
    assert_eq!(data::stop_subject(&with(json!({ "held": { "turnId": "t9" } }))), Some(json!({ "kind": "held", "parent": "a", "turnId": "t9" })));
    // Nothing of it at work, or no chat Orchestra started: nothing to stop.
    assert_eq!(data::stop_subject(&with(json!({}))), None);
    assert_eq!(data::stop_subject(&with(json!({ "live": null }))), None);
    assert_eq!(data::stop_subject(&chat(json!({}))), None);
    // The card's act carries it as drawn.
    let act = card::Act::StopChat { id: "s".into(), subject: json!({ "kind": "run", "parent": "a", "runId": "r1" }) };
    assert!(matches!(act, card::Act::StopChat { ref id, ref subject } if id == "s" && subject["kind"] == "run"));
}

#[test]
fn a_routine_says_when_it_starts_next_short_and_nothing_while_suspended() {
    let r = |enabled: bool, words: &str| data::Routine { id: "r".into(), name: "R".into(), enabled, dot: Dot::Idle, words: words.into(), outcome: None };
    assert_eq!(data::short_when(&r(true, "oggi 9:00")).as_deref(), Some("9:00"));
    assert_eq!(data::short_when(&r(true, "domani 8:30")).as_deref(), Some("domani 8:30"));
    assert_eq!(data::short_when(&r(true, "lun 9:00")).as_deref(), Some("lun 9:00"));
    assert_eq!(data::short_when(&r(true, "Attiva")), None);
    assert_eq!(data::short_when(&r(false, "Sospesa")), None);
}

#[test]
fn the_card_draws_with_the_reviews_glyphs_and_none_of_the_words_it_dropped() {
    let source = include_str!("card.rs");
    // The fork as the timeline's, the branch with its own diff glyph, the server's globe, the
    // grip before the title; no eye by the «⋯».
    assert!(source.contains(r#"look.glyph("forkChat""#) && !source.contains(r#"icon("fork")"#));
    assert!(source.contains(r#"look.glyph("inline/act/diff""#) && source.contains(r#"look.glyph("globe""#) && source.contains(r#"icon("grip")"#));
    assert!(!source.contains(r#"icon("eye")"#));
    for gone in ["\"check superati\"", "Fork di «{title}» ·", "\"al lavoro\"", "\"attuale\"", "\"remoto\"", "\"Visualizza tutto\"", "\"Apri\"", "completati\")", "n} branch"] {
        assert!(!source.contains(gone), "{gone} is back on the card");
    }
    for asset in ["forkChat", "globe", "grip", "info", "customize", "cxArrowUpRight"] {
        assert!(std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/assets/icons")).join(format!("{asset}.svg")).exists(), "{asset}");
    }
}

// ── What it is drawn with ───────────────────────────────────────────────────────

#[test]
fn the_card_is_activity_panel_css_in_flat_and_the_styles_environment_in_fume_light_and_dark() {
    let hex = |s: &str| css::color(s).unwrap();
    let solid = Appearance { menus: Glass { enabled: false, intensity: 50. }, ..Appearance::cadrega() };
    let dark = Theme::new(&solid, StyleDoc::flat(), Mode::Dark);
    let k = &dark.panel.summary;
    assert_eq!((k.card.fill.clone(), k.card.radius), (Paint::Solid(hex("#1d1d1d")), 12.));
    // Its own ring, the light inside it, its shadow.
    assert_eq!(k.card.shadows.iter().map(|s| (s.inset, s.spread, s.blur)).collect::<Vec<_>>(), [(false, 1., 0.), (true, 1., 0.), (false, 0., 28.)]);
    // A rim as faint as the composer's, never an opaque line; dividers a shade under it.
    assert_eq!(k.card.shadows[0].color, hex("rgba(255, 255, 255, 0.06)"));
    assert_eq!(k.card.shadows[1].color, hex("rgba(255, 255, 255, 0.025)"));
    assert_eq!([k.ink, k.head, k.quiet, k.hover, k.rule], [hex("#fcfcfc"), hex("rgba(255, 255, 255, 0.64)"), hex("rgba(255, 255, 255, 0.57)"), hex("rgba(255, 255, 255, 0.07)"), hex("rgba(255, 255, 255, 0.06)")]);
    assert_eq!([k.heavy, k.added, k.deleted, k.tile], [hex("#d9a441"), hex("#48a04d"), hex("#ce4035"), hex("#2a2a2a")]);
    // In its window the ring comes inside it as its edge; the shadow outside is the window's.
    let own = windowed(&k.card);
    assert_eq!(own.border, Some((1., hex("rgba(255, 255, 255, 0.06)"))));
    assert!(own.border.unwrap().1.a < 0.1, "the edge in its window is a low alpha rim");
    assert_eq!(own.shadows.iter().map(|s| s.inset).collect::<Vec<_>>(), [true]);
    // The light theme's own rules (`body.synara-light .activity-card`).
    let light = Theme::new(&solid, StyleDoc::flat(), Mode::Light);
    let l = &light.panel.summary;
    assert_eq!((l.card.fill.clone(), l.card.shadows.len(), l.card.shadows[0].color), (Paint::Solid(hex("#f0f0f0")), 2, hex("rgba(0, 0, 0, 0.08)")));
    assert_eq!([l.ink, l.head, l.hover, l.rule, l.heavy, l.tile], [hex("#262626"), hex("rgba(0, 0, 0, 0.55)"), hex("rgba(0, 0, 0, 0.05)"), hex("rgba(0, 0, 0, 0.07)"), hex("#a8721a"), hex("#dcdcdc")]);
    assert_eq!(windowed(&l.card).border, Some((1., hex("rgba(0, 0, 0, 0.08)"))));
    // Fumé: the style's own ground (its environment family, else its panel), not Flat's; the
    // card's inks are the card's in every style, light on dark and dark on light.
    let fume = StyleDoc::certified_one("fume").unwrap();
    for mode in [Mode::Dark, Mode::Light] {
        let t = Theme::new(&solid, &fume, mode);
        let (f, flat) = (&t.panel.summary, Theme::new(&solid, StyleDoc::flat(), mode));
        assert_ne!(f.card.fill, flat.panel.summary.card.fill, "{mode:?}: the style's ground");
        assert_eq!(f.ink, flat.panel.summary.ink, "{mode:?}");
        // The style's own shadow (`--s-panel-shadow`, as the composer's): the sheet's light along
        // its top inside, its drops outside; no ring of Flat's across the style's rim.
        assert_eq!(f.card.shadows.iter().filter(|s| s.inset).map(|s| (s.y, s.blur, s.spread)).collect::<Vec<_>>(), [(1., 0., 0.)], "{mode:?}");
        assert!(f.card.shadows.iter().any(|s| !s.inset && s.blur > 0.) && !f.card.shadows.iter().any(|s| s.spread > 0.), "{mode:?}");
        let ground = f.card.fill.solid();
        assert!((f.ink.l - ground.l).abs() > 0.5, "{mode:?}: the ink reads on the style's ground");
        // A rim of the style's stays the card's edge in its window; else its ring comes inside.
        let own = windowed(&f.card);
        assert!(own.rim == f.card.rim && (own.rim.is_some() || own.border.is_some()), "{mode:?}");
    }
}

// ── In the window ───────────────────────────────────────────────────────────────

mod window {
    use super::*;
    use crate::helper::Helper;
    use card::{Act, CardView};
    use gpui::{IntoElement, Render, TestAppContext};

    struct Host {
        shell: Entity<Shell>,
    }
    impl Render for Host {
        fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            self.shell.update(cx, |s, cx| {
                s.summary_reconcile(cx);
                s.place_summary(cocoa::base::nil, window, cx);
            });
            gpui::div()
        }
    }

    fn model() -> crate::model::Model {
        let mut model = crate::model::Model::new("http://127.0.0.1:1", "test").unwrap();
        let snapshot = json!({"conversations":[
            {"id":"a","title":"Alpha","provider":"demo","cwd":"/w/app","state":"completed","updatedAt":2},
            {"id":"b","title":"Beta","provider":"demo","cwd":"/w/site","state":"completed","updatedAt":1}
        ],"approvals":[],"defaultCwd":"/w","providers":[]});
        model.state.bootstrap(model.state.since(), serde_json::from_value(snapshot).unwrap());
        // What the core would say of each chat, staged (fixture.rs): no core is asked.
        for (chat, branch) in [("a", "main"), ("b", "site")] {
            model.staged.insert(format!("git.summary:{chat}"), json!({ "branch": branch, "additions": 3, "deletions": 1, "files": 1 }));
            model.staged.insert(format!("environment.list:{chat}"), json!({ "resources": [{ "id": "t1", "terminalId": "t1", "kind": "terminal", "title": "pnpm dev", "command": "pnpm dev", "status": "running", "startedAt": 1, "ports": [5173] }] }));
            model.staged.insert(format!("executions.list:{chat}"), json!([]));
            for method in ["media.list", "widgets.list", "pullRequests.refresh"] {
                model.staged.insert(format!("{method}:{chat}"), json!([]));
            }
            model.staged.insert(format!("apps.activity:{chat}"), json!([]));
            // The card's commands, answered as the core would: no core is asked.
            for method in ["environment.stop", "routine.action", "pullRequests.dismiss"] {
                model.staged.insert(format!("{method}:{chat}"), json!({}));
            }
            model.staged.insert(format!("terminal.open:{chat}"), json!({ "id": format!("new-{chat}"), "kind": "terminal" }));
        }
        model
    }

    fn doc(a: Value) -> cadrega_core_client::WorkspaceState {
        serde_json::from_value(json!({
            "tabs":[{"id":"t1","title":"Uno","type":"media","owner":"a"},{"id":"t2","title":"Due","type":"media","owner":"b"}],
            "layouts":{"a":a,"b":{"open":true,"view":"side","active":"t2","activity":true}}
        }))
        .unwrap()
    }

    fn split(pin: bool) -> Value {
        json!({"open":true,"view":"side","active":"t1","activity":pin})
    }
    fn normal(pin: bool) -> Value {
        json!({"open":false,"activity":pin})
    }

    fn start(layout: Value) -> (TestAppContext, gpui::WindowHandle<Host>, Entity<Shell>) {
        start_with(layout, |_| {})
    }

    fn start_with(layout: Value, stage: impl FnOnce(&mut crate::model::Model)) -> (TestAppContext, gpui::WindowHandle<Host>, Entity<Shell>) {
        let mut app = TestAppContext::single();
        app.update(crate::app::init_test);
        let mut staged = model();
        stage(&mut staged);
        let handle = app.add_window(|_, cx| {
            let shell = cx.new(|cx| {
                let mut s = Shell::new(Helper::ready_for_test(), cx);
                s.model = Some(staged);
                // Wide enough for a split chat's column (879 pt) to keep its card beside it.
                s.frame.width = 1800.;
                s.frame.height = 900.;
                s.frame.rail = false;
                s.frame.sidebar_open = true;
                s.current = Front::here("a").unwrap();
                s.workspace_revision = 1;
                s.workspace_receive(doc(layout), 1, None);
                s
            });
            Host { shell }
        });
        let shell = handle.update(&mut app, |host, _, _| host.shell.clone()).unwrap();
        (app, handle, shell)
    }

    /// Frames of the window, and of the card's own, until nothing more is asked: the core's
    /// answers arrive, the card opens, lays itself out, says its height, and is sized to it.
    fn settle(app: &mut TestAppContext, handle: gpui::WindowHandle<Host>, shell: &Entity<Shell>) {
        for _ in 0..6 {
            handle.update(app, |_, window, _| window.refresh()).unwrap();
            app.simulate_display_frame(handle.into());
            app.run_until_parked();
            if let Some((card, ..)) = shell.read_with(app, |s, _| s.panel.summary.card_window()) {
                let _ = card.update(app, |_, window, _| window.refresh());
                app.simulate_display_frame(card);
                app.run_until_parked();
            }
        }
    }

    /// Past the card's entrance: every clock of the shell's own reads it at rest.
    fn rest(shell: &Entity<Shell>, app: &mut TestAppContext) {
        shell.update(app, |s, _| s.panel.summary.coming = None);
    }

    #[test]
    fn this_macs_riepilogo_is_a_window_of_its_own_where_the_pose_has_it_and_no_page() {
        let (mut app, handle, shell) = start(split(true));
        settle(&mut app, handle, &shell);
        rest(&shell, &mut app);
        settle(&mut app, handle, &shell);
        let (_, view, rect, alpha) = shell.read_with(&app, |s, _| s.panel.summary.card_window()).expect("the card's window");
        shell.read_with(&app, |s, _| {
            let target = s.panel.summary.target().cloned().expect("pinned: it shows");
            let p = s.summary_place_for(&target);
            assert_eq!(p.entrance, Entrance::Grow);
            // Where the pose has it, as wide as the pose says, as tall as the card laid itself out.
            assert_eq!((rect[0], rect[1], rect[2]), (p.x.round(), p.y.round(), p.w));
            assert!(rect[3] > 60. && rect[3] <= p.max_h, "its own height: {}", rect[3]);
            assert_eq!(s.panel.summary.shown_rect(), Some(Rect { x: rect[0], y: rect[1], w: rect[2], h: rect[3] }));
            assert_eq!(alpha, 1.);
            // No page of the helper's draws it, and the window hands no pointer to one.
            assert!(!s.surfaces.has(ACTIVITY), "no `surface=activity` is opened");
            assert!(s.panel.summary.page_rect().is_none() && !s.panel.summary.page_contains(rect[0] + 10., rect[1] + 10.));
            assert!(s.panel.summary.contains(rect[0] + 10., rect[1] + 10.));
        });
        // What it draws: the chat's project, its branch, its process.
        view.read_with(&app, |v, _| {
            let card = v.card();
            assert_eq!((card.chat.as_str(), card.project.as_str()), ("a", "app"));
            assert_eq!(card.branch.as_ref().map(|b| (b.name.as_str(), b.additions, b.deletions)), Some(("main", 3, 1)));
            assert_eq!(card.processes.iter().map(|p| p.title.as_str()).collect::<Vec<_>>(), ["pnpm dev"]);
            // Orchestra is a section of its own, open as the others are.
            assert!(!v.is_folded(Section::Orchestra) && !v.is_folded(Section::Processes));
        });
        app.quit();
    }

    #[test]
    fn resizing_the_pinned_window_across_the_breakpoint_tucks_the_card_and_lands_it_back() {
        let (mut app, handle, shell) = start(split(true));
        settle(&mut app, handle, &shell);
        rest(&shell, &mut app);
        let height = shell.read_with(&app, |s, _| s.panel.summary.height);
        for width in [741., 1034., 733., 469., 740., 951., 733., 741.] {
            shell.update(&mut app, |s, _| {
                s.frame.sidebar = 320.;
                s.panel_width = Some(378.);
                s.frame.width = s.frame.sidebar + width + crate::layout::DIVIDER + 378.;
            });
            settle(&mut app, handle, &shell);
            shell.read_with(&app, |s, _| {
                let summary = &s.panel.summary;
                assert!(s.activity_open(&s.current), "the pin is the person's at every width");
                if width < 741. {
                    // Tucked away, as over a tab at full view: no window, nothing over the messages.
                    assert!(summary.card_window().is_none(), "{width}: tucked");
                    assert!(summary.shown_rect().is_none() && summary.target().is_none());
                } else {
                    // Beside the messages, its one width and its own height, at once.
                    let (_, _, [x, _, w, h], alpha) = summary.card_window().expect("back beside the messages");
                    assert_eq!(x + w, 320. + width - 10.);
                    assert_eq!((w, h, alpha), (361., height, 1.));
                }
            });
        }
        app.quit();
    }

    #[test]
    fn in_a_narrow_column_the_switch_floats_the_card_over_the_messages_at_its_one_width() {
        let (mut app, handle, shell) = start(split(true));
        shell.update(&mut app, |s, _| {
            s.frame.sidebar = 320.;
            s.panel_width = Some(378.);
            s.frame.width = s.frame.sidebar + 620. + crate::layout::DIVIDER + 378.;
        });
        settle(&mut app, handle, &shell);
        assert!(shell.read_with(&app, |s, _| s.panel.summary.card_window().is_none()), "tucked");
        shell.update(&mut app, |s, cx| s.press_summary(cx));
        settle(&mut app, handle, &shell);
        rest(&shell, &mut app);
        settle(&mut app, handle, &shell);
        shell.read_with(&app, |s, _| {
            let summary = &s.panel.summary;
            let (_, _, [x, y, w, h], alpha) = summary.card_window().expect("floating");
            assert_eq!((x + w, w, alpha), (320. + 620. - 10., 361., 1.));
            assert_eq!(h, summary.height, "not cramped to a strip above the messages");
            assert!(y + h <= s.frame.height - crate::poses::SUMMARY_BOTTOM);
            assert!(summary.transient() && s.activity_open(&s.current));
        });
        // Dragged wider than the breakpoint: the switch's card goes, the pinned one lands beside.
        shell.update(&mut app, |s, _| s.frame.width = s.frame.sidebar + 951. + crate::layout::DIVIDER + 378.);
        settle(&mut app, handle, &shell);
        shell.read_with(&app, |s, _| {
            assert!(!s.panel.summary.transient());
            let (_, _, [x, _, w, _], alpha) = s.panel.summary.card_window().expect("pinned beside");
            assert_eq!((x + w, w, alpha), (320. + 951. - 10., 361., 1.));
        });
        app.quit();
    }

    #[test]
    fn a_drawer_stands_where_the_normal_view_has_it() {
        let (mut app, handle, shell) = start(normal(true));
        settle(&mut app, handle, &shell);
        rest(&shell, &mut app);
        settle(&mut app, handle, &shell);
        let (_, _, rect, alpha) = shell.read_with(&app, |s, _| s.panel.summary.card_window()).expect("the card's window");
        shell.read_with(&app, |s, _| {
            let (frame, _) = s.frame_for(&s.current);
            let column = frame.regions().chat.unwrap();
            assert_eq!(s.summary_place_for(s.panel.summary.target().unwrap()).entrance, Entrance::Drawer);
            assert_eq!((rect[0] + rect[2], rect[1], rect[2], alpha), ((column.x + column.w - 10.).round(), (column.y + 4.).round(), 361., 1.));
        });
        app.quit();
    }

    #[test]
    fn a_clean_folder_a_folder_without_git_and_a_source_of_forks_draw_one_row_each() {
        let measure = |stage: &dyn Fn(&mut crate::model::Model)| {
            let (mut app, handle, shell) = start_with(normal(true), stage);
            settle(&mut app, handle, &shell);
            rest(&shell, &mut app);
            settle(&mut app, handle, &shell);
            let (_, view, rect, _) = shell.read_with(&app, |s, _| s.panel.summary.card_window()).expect("the card's window");
            let card = view.read_with(&app, |v, _| v.card().clone());
            app.quit();
            (rect, card)
        };
        let clean = json!({ "branch": "main", "additions": 0, "deletions": 0, "files": 0 });
        let (a, card) = measure(&|m| {
            m.staged.insert("git.summary:a".into(), clean.clone());
        });
        assert!(card.branch.as_ref().is_some_and(|b| b.clean()), "«pulito» on its branch row");
        assert!(a[3] > 0.);
        // No repository: «Cartella senza Git» in the branch's place, the same one row.
        let (b, card) = measure(&|m| {
            m.staged.insert("git.summary:a".into(), Value::Null);
        });
        assert_eq!((card.git, card.branch.is_none()), (data::Git::NoRepository, true));
        assert_eq!(b[3], a[3], "one row for the other");
        // A chat with a fork made from it: one more row, «Chat d'origine · 1 fork».
        let (c, card) = measure(&|m| {
            m.staged.insert("git.summary:a".into(), clean.clone());
            let snapshot = json!({"conversations":[
                {"id":"a","title":"Alpha","provider":"demo","cwd":"/w/app","state":"completed","updatedAt":2},
                {"id":"b","title":"Beta","provider":"demo","cwd":"/w/site","state":"completed","updatedAt":1},
                {"id":"c","title":"Gamma","provider":"demo","cwd":"/w/app","state":"completed","updatedAt":1,"forkOf":"a","forkRoot":"a"}
            ],"approvals":[],"defaultCwd":"/w","providers":[]});
            let since = m.state.since();
            m.state.bootstrap(since, serde_json::from_value(snapshot).unwrap());
        });
        assert_eq!(card.fork, Some(data::Fork { of: false, parent: None, forks: 1 }));
        assert_eq!(c[3] - a[3], 33., "its one row");
    }

    #[test]
    fn a_section_folds_and_the_card_is_sized_again() {
        let (mut app, handle, shell) = start(split(true));
        settle(&mut app, handle, &shell);
        rest(&shell, &mut app);
        for width in [1800., 1900.] {
            shell.update(&mut app, |s, _| s.frame.width = width);
            settle(&mut app, handle, &shell);
            let (_, view, open, _) = shell.read_with(&app, |s, _| s.panel.summary.card_window()).unwrap();
            let height = shell.read_with(&app, |s, _| s.panel.summary.height);
            for folded in [true, false] {
                view.update(&mut app, |v, cx| {
                    v.fold(Section::Processes);
                    cx.notify();
                });
                settle(&mut app, handle, &shell);
                shell.read_with(&app, |s, _| {
                    let measured = height - if folded { 33. } else { 0. };
                    assert_eq!(s.panel.summary.height, measured);
                    let rect = s.panel.summary.card_window().unwrap().2;
                    assert_eq!(rect[3], measured);
                    if !folded { assert_eq!(rect, open); }
                });
            }
        }
        app.quit();
    }

    #[test]
    fn held_out_of_sight_its_window_goes_and_comes_back_on_the_same_opening() {
        let (mut app, handle, shell) = start(split(true));
        settle(&mut app, handle, &shell);
        rest(&shell, &mut app);
        settle(&mut app, handle, &shell);
        let (card, _, rect, _) = shell.read_with(&app, |s, _| s.panel.summary.card_window()).unwrap();
        let opened = shell.read_with(&app, |s, _| s.panel.summary.opened());
        // Usage, the image viewer, Settings: a window-wide layer holds it out of sight.
        shell.update(&mut app, |s, _| s.overlay = Some(json!({ "kind": "usage" })));
        settle(&mut app, handle, &shell);
        shell.read_with(&app, |s, _| {
            assert!(s.panel.summary.card_window().is_none(), "nothing unseen takes the pointer");
            assert!(s.panel.summary.keeps_page() && s.activity_open(&s.current), "held, its pin the person's");
        });
        assert!(popover::WITHDRAWN.with(|w| w.borrow().contains(&card)));
        shell.update(&mut app, |s, _| s.overlay = None);
        settle(&mut app, handle, &shell);
        shell.read_with(&app, |s, _| {
            let (again, _, back, alpha) = s.panel.summary.card_window().expect("back where it was");
            assert!(again != card, "a window of its own again");
            assert_eq!((back, alpha, s.panel.summary.opened()), (rect, 1., opened), "the same opening, at its height, at once");
        });
        app.quit();
    }

    #[test]
    fn another_chat_in_front_reuses_the_window_and_shows_the_new_chats_card_at_once() {
        let (mut app, handle, shell) = start(split(true));
        settle(&mut app, handle, &shell);
        rest(&shell, &mut app);
        settle(&mut app, handle, &shell);
        let (first, first_view, _, alpha_before) = shell.read_with(&app, |s, _| s.panel.summary.card_window()).unwrap();
        assert_eq!(alpha_before, 1.);
        shell.update(&mut app, |s, _| s.current = Front::here("b").unwrap());
        // The very first frame after switching chat reuses the NSWindow in place (no teardown,
        // no alpha=0 blink, no re-entry animation) and immediately replaces its view with b's own.
        handle.update(&mut app, |_, window, _| window.refresh()).unwrap();
        app.simulate_display_frame(handle.into());
        app.run_until_parked();
        let (reused, view_now, _, alpha_now) = shell.read_with(&app, |s, _| s.panel.summary.card_window()).expect("reused window immediately visible");
        assert!(reused == first, "NSWindow reused without destroy/recreate");
        assert!(view_now != first_view, "a's card is immediately replaced with b's");
        assert_eq!(alpha_now, 1., "zero disappear/reappear blink across chat switch");
        assert!(!popover::WITHDRAWN.with(|w| w.borrow().contains(&first)));
        assert!(shell.read_with(&app, |s, _| s.panel.summary.coming.is_none()), "no re-entry animation");
        view_now.read_with(&app, |v, _| assert_eq!(v.card().chat.as_str(), "b"));
        settle(&mut app, handle, &shell);
        let (_, view, ..) = shell.read_with(&app, |s, _| s.panel.summary.card_window()).expect("b's own card");
        view.read_with(&app, |v, _| assert_eq!((v.card().chat.as_str(), v.card().branch.as_ref().map(|b| b.name.as_str())), ("b", Some("site"))));
        shell.read_with(&app, |s, _| assert_eq!(s.panel.summary.facts.chat, "b"));
        app.quit();
    }

    #[test]
    fn its_presses_are_the_shells_to_do() {
        let (mut app, handle, shell) = start(split(true));
        settle(&mut app, handle, &shell);
        rest(&shell, &mut app);
        settle(&mut app, handle, &shell);
        let act = |app: &mut TestAppContext, act: Act| {
            handle.update(app, |_, window, cx| shell.update(cx, |s, cx| s.summary_act(act, window, cx))).unwrap();
            app.run_until_parked();
        };
        // Its stop: asked of the core, and its row says so at once.
        act(&mut app, Act::Stop { resource: "t1".into() });
        assert!(shell.read_with(&app, |s, _| s.panel.summary.facts.stopping.contains("t1")));
        settle(&mut app, handle, &shell);
        let (_, view, ..) = shell.read_with(&app, |s, _| s.panel.summary.card_window()).unwrap();
        view.read_with(&app, |v, _| assert!(v.card().processes[0].stopping));
        // The plan's arrow: back in the chat, saved with the appearance.
        shell.update(&mut app, |s, _| {
            let mut appearance = cadrega_core_client::Appearance::default();
            appearance.plan_placement = cadrega_core_client::PlanPlacement::Panel;
            s.model.as_mut().unwrap().appearance = Some(appearance);
        });
        act(&mut app, Act::PlanToChat);
        assert_eq!(shell.read_with(&app, |s, _| s.model.as_ref().unwrap().appearance.as_ref().unwrap().plan_placement), cadrega_core_client::PlanPlacement::Chat);
        // «⋯»: its menu, in the panel's menu's place, under the button.
        act(&mut app, Act::Menu { at: [330., 9., 24., 24.] });
        assert!(shell.read_with(&app, |s, _| s.panel.menu.is_some()));
        handle.update(&mut app, |_, _, cx| shell.update(cx, |s, cx| s.close_panel_menu(cx))).unwrap();
        // A press on it: Escape is its; a press elsewhere in the window, no longer.
        assert!(!shell.read_with(&app, |s, _| s.panel.summary.engaged()));
        act(&mut app, Act::Pressed);
        assert!(shell.read_with(&app, |s, _| s.panel.summary.engaged()));
        shell.update(&mut app, |s, _| s.panel.summary.disengage());
        assert!(!shell.read_with(&app, |s, _| s.panel.summary.engaged()));
        // Escape on it (`dismiss_summary`): unpinned, the same as its switch; its window goes.
        act(&mut app, Act::Pressed);
        handle.update(&mut app, |_, _, cx| shell.update(cx, |s, cx| s.dismiss_summary(cx))).unwrap();
        shell.update(&mut app, |s, _| s.panel.summary.leaving = None);
        settle(&mut app, handle, &shell);
        shell.read_with(&app, |s, _| {
            assert!(!s.activity_open(&s.current) && !s.panel.summary.is_open());
            assert!(s.panel.summary.card_window().is_none() && !s.panel.summary.engaged());
        });
        // Nothing of a card that is no longer there.
        act(&mut app, Act::Stop { resource: "t9".into() });
        assert!(!shell.read_with(&app, |s, _| s.panel.summary.facts.stopping.contains("t9")));
        app.quit();
    }

    fn act(app: &mut TestAppContext, handle: gpui::WindowHandle<Host>, shell: &Entity<Shell>, act: Act) {
        handle.update(app, |_, window, cx| shell.update(cx, |s, cx| s.summary_act(act, window, cx))).unwrap();
        app.run_until_parked();
    }

    fn opened(layout: Value, stage: impl FnOnce(&mut crate::model::Model)) -> (TestAppContext, gpui::WindowHandle<Host>, Entity<Shell>) {
        let (mut app, handle, shell) = start_with(layout, stage);
        settle(&mut app, handle, &shell);
        rest(&shell, &mut app);
        settle(&mut app, handle, &shell);
        (app, handle, shell)
    }

    #[test]
    fn held_out_of_sight_or_with_the_window_hidden_it_reads_nothing_and_reads_again_when_seen() {
        let (mut app, handle, shell) = opened(split(true), |_| {});
        assert!(shell.read_with(&app, |s, _| s.panel.summary.reading()), "shown: its loop reads");
        // A layer over the window: the loop stops, what it read stays.
        shell.update(&mut app, |s, _| s.overlay = Some(json!({ "kind": "usage" })));
        settle(&mut app, handle, &shell);
        shell.read_with(&app, |s, _| {
            assert!(!s.panel.summary.reading(), "held out of sight: no reads");
            assert!(s.panel.summary.facts.ready() && s.panel.summary.facts.chat == "a", "what it read is kept");
        });
        // Seen again: a fresh loop, the card at once from what was kept.
        shell.update(&mut app, |s, _| s.overlay = None);
        settle(&mut app, handle, &shell);
        shell.read_with(&app, |s, _| assert!(s.panel.summary.reading() && s.panel.summary.card_window().is_some()));
        // The window hidden (minimised, another Space): no reads either, back when seen.
        shell.update(&mut app, |s, _| s.sight = Some(false));
        settle(&mut app, handle, &shell);
        assert!(!shell.read_with(&app, |s, _| s.panel.summary.reading()));
        shell.update(&mut app, |s, _| s.sight = Some(true));
        settle(&mut app, handle, &shell);
        assert!(shell.read_with(&app, |s, _| s.panel.summary.reading()));
        app.quit();
    }

    #[test]
    fn a_press_on_the_card_closes_the_menus_and_its_dots_close_their_own_menu_again() {
        let (mut app, handle, shell) = opened(split(true), |_| {});
        // «⋯»: its menu opens (the press first, then the click, as the pointer does).
        act(&mut app, handle, &shell, Act::Pressed);
        act(&mut app, handle, &shell, Act::Menu { at: [330., 9., 24., 24.] });
        let first = shell.read_with(&app, |s, _| s.panel.menu).expect("its menu");
        // «⋯» again: the press closes it, the click does not open it again.
        act(&mut app, handle, &shell, Act::Pressed);
        assert!(shell.read_with(&app, |s, _| s.panel.menu.is_none()), "the press closed it");
        act(&mut app, handle, &shell, Act::Menu { at: [330., 9., 24., 24.] });
        assert!(shell.read_with(&app, |s, _| s.panel.menu.is_none()), "a toggle: it stays closed, no flicker");
        // Pressed once more: it opens, a new menu.
        act(&mut app, handle, &shell, Act::Pressed);
        act(&mut app, handle, &shell, Act::Menu { at: [330., 9., 24., 24.] });
        assert!(shell.read_with(&app, |s, _| s.panel.menu.is_some_and(|m| m != first)));
        // A press elsewhere on the card closes it, and the next «⋯» opens it.
        act(&mut app, handle, &shell, Act::Pressed);
        assert!(shell.read_with(&app, |s, _| s.panel.menu.is_none()));
        act(&mut app, handle, &shell, Act::Agents);
        act(&mut app, handle, &shell, Act::Pressed);
        act(&mut app, handle, &shell, Act::Menu { at: [330., 9., 24., 24.] });
        assert!(shell.read_with(&app, |s, _| s.panel.menu.is_some()));
        app.quit();
    }

    #[test]
    fn a_press_on_the_card_takes_the_keyboard_from_any_page_so_escape_unpins_it() {
        let (mut app, handle, shell) = opened(split(true), |_| {});
        act(&mut app, handle, &shell, Act::Pressed);
        shell.read_with(&app, |s, _| {
            assert!(s.panel.summary.engaged(), "Escape is the card's");
            assert!(s.surfaces.focused.is_none(), "no page keeps the keyboard behind the card");
        });
        // Frames later the keyboard is still the window's: the press is what its owner follows.
        settle(&mut app, handle, &shell);
        shell.read_with(&app, |s, _| assert!(s.surfaces.focused.is_none() && s.panel.summary.engaged()));
        app.quit();
    }

    #[test]
    fn a_process_row_and_a_new_terminal_show_their_own_terminal() {
        let (mut app, handle, shell) = opened(split(true), |_| {});
        act(&mut app, handle, &shell, Act::Terminal { id: "t1".into() });
        assert_eq!(shell.read_with(&app, |s, _| s.panel.summary.terminal_chosen("a").map(str::to_string)), Some("t1".into()));
        // «Nuovo terminale»: the one the core opened, not whichever runs.
        handle.update(&mut app, |_, _, cx| shell.update(cx, |s, cx| s.summary_new_terminal("a", cx))).unwrap();
        app.run_until_parked();
        assert_eq!(shell.read_with(&app, |s, _| s.panel.summary.terminal_chosen("a").map(str::to_string)), Some("new-a".into()));
        app.quit();
    }

    #[test]
    fn a_picture_opens_the_image_viewer_and_a_widget_the_widget_viewer() {
        let (mut app, handle, shell) = opened(split(true), |model| {
            model.staged.insert("media.list:a".into(), json!([
                { "id": "m1", "type": "image/png", "name": "one.png" },
                { "id": "doc", "type": "application/pdf", "name": "doc.pdf" },
                { "id": "m2", "type": "image/jpeg", "name": "two.jpg" }
            ]));
            model.staged.insert("widgets.list:a".into(), json!({ "entries": [{ "itemId": "w1" }, { "itemId": "w2" }] }));
        });
        act(&mut app, handle, &shell, Act::Picture { index: 1 });
        shell.read_with(&app, |s, _| {
            let layer = s.overlay.clone().expect("the image viewer");
            assert_eq!(layer["kind"], "image");
            assert_eq!(layer["args"]["index"], 1);
            let ids: Vec<&str> = layer["args"]["images"].as_array().unwrap().iter().map(|i| i["id"].as_str().unwrap()).collect();
            assert_eq!(ids, ["m1", "m2"], "the chat's pictures, as the strip has them");
        });
        shell.update(&mut app, |s, _| s.overlay = None);
        settle(&mut app, handle, &shell);
        act(&mut app, handle, &shell, Act::Widget { index: 1 });
        shell.read_with(&app, |s, _| {
            let layer = s.overlay.clone().expect("the widget viewer");
            assert_eq!((layer["kind"].as_str(), layer["args"]["itemId"].as_str(), layer["args"]["conversationId"].as_str()), (Some("widget"), Some("w2"), Some("a")));
        });
        app.quit();
    }

    #[test]
    fn the_cards_folds_stay_through_a_layer_and_another_chat() {
        let (mut app, handle, shell) = opened(split(true), |_| {});
        let (_, view, ..) = shell.read_with(&app, |s, _| s.panel.summary.card_window()).unwrap();
        view.update(&mut app, |v, cx| {
            v.fold_by_person(Section::Processes, cx);
            v.fold_by_person(Section::Orchestra, cx);
        });
        // ⌘K, Settings, the Panoramica over it: its window goes and comes back.
        shell.update(&mut app, |s, _| s.overlay = Some(json!({ "kind": "palette" })));
        settle(&mut app, handle, &shell);
        shell.update(&mut app, |s, _| s.overlay = None);
        settle(&mut app, handle, &shell);
        let (_, again, ..) = shell.read_with(&app, |s, _| s.panel.summary.card_window()).unwrap();
        assert!(again != view, "a new window");
        again.read_with(&app, |v, _| assert!(v.is_folded(Section::Processes) && v.is_folded(Section::Orchestra), "as the eye left it"));
        // Another chat in front has its own; back, this one's as it was.
        shell.update(&mut app, |s, _| s.current = Front::here("b").unwrap());
        settle(&mut app, handle, &shell);
        let (_, b, ..) = shell.read_with(&app, |s, _| s.panel.summary.card_window()).unwrap();
        b.read_with(&app, |v, _| assert!(!v.is_folded(Section::Processes) && !v.is_folded(Section::Orchestra), "b's card starts as any"));
        shell.update(&mut app, |s, _| s.current = Front::here("a").unwrap());
        settle(&mut app, handle, &shell);
        let (_, a, ..) = shell.read_with(&app, |s, _| s.panel.summary.card_window()).unwrap();
        a.read_with(&app, |v, _| assert!(v.is_folded(Section::Processes)));
        app.quit();
    }

    #[test]
    fn a_stop_the_core_refuses_is_undone_and_said() {
        let (mut app, handle, shell) = opened(split(true), |_| {});
        act(&mut app, handle, &shell, Act::Stop { resource: "t1".into() });
        assert!(shell.read_with(&app, |s, _| s.panel.summary.facts.stopping.contains("t1")));
        handle
            .update(&mut app, |_, _, cx| shell.update(cx, |s, cx| s.summary_command_failed("environment.stop", &json!({ "conversationId": "a", "id": "t1" }), "permission denied", cx)))
            .unwrap();
        shell.read_with(&app, |s, _| {
            assert!(!s.panel.summary.facts.stopping.contains("t1"), "its row is no longer dimmed");
            let layer = s.overlay.clone().expect("said natively");
            assert_eq!((layer["kind"].as_str(), layer["args"]["title"].as_str(), layer["args"]["message"].as_str()), (Some("error"), Some("Processo non arrestato"), Some("permission denied")));
        });
        assert_eq!(command_failure_title("routine.action"), "Routine non aggiornata");
        assert_eq!(command_failure_title("orchestra.stop"), "Chat non fermata");
        assert_eq!(command_failure_title("anything"), "Operazione non riuscita");
        app.quit();
    }

    #[test]
    fn a_strips_place_opens_its_own_and_the_fourth_with_more_the_tab() {
        let picture = data::Artifact::Picture { id: "i".into(), index: 2 };
        let widget = data::Artifact::Widget { index: 0, title: "W".into() };
        assert_eq!(card::artifact_act(&picture, false, "media"), Act::Picture { index: 2 });
        assert_eq!(card::artifact_act(&widget, false, "media"), Act::Widget { index: 0 });
        assert_eq!(card::artifact_act(&picture, true, "media"), Act::Tool { tool: "media" });
        assert_eq!(card::artifact_act(&widget, true, "widgets"), Act::Tool { tool: "widgets" });
        assert!(View::default().folded.is_empty(), "every section open, Orchestra too");
        assert_eq!(strip_images(Some(&[json!({ "id": "a", "type": "image/png" }), json!({ "id": "", "type": "image/png" }), json!({ "id": "b", "type": "text/plain" })])).len(), 1);
    }

    #[test]
    fn the_card_says_what_changed_only() {
        let theme = Theme::flat_dark();
        let marks = theme.marks;
        let card = card_of(&chat(json!({})), &[], &[], &facts(), false);
        let mut app = TestAppContext::single();
        let handle = app.add_window(|_, _| Blank);
        let main: gpui::AnyWindowHandle = handle.into();
        let shell: Entity<Shell> = handle.update(&mut app, |_, _, cx| cx.new(|cx| Shell::new(Helper::piped().0, cx))).unwrap();
        let mut view = CardView::new(card.clone(), 1, 361., theme.clone(), marks, shell.downgrade(), main);
        let none = HashMap::new();
        assert!(!view.show(&card, &theme, marks, &none, 361., 0.), "the same card, at rest: not drawn again");
        assert!(view.show(&card, &theme, marks, &none, 361., 40.), "it moved inside its window");
        assert!(view.show(&card, &theme, marks, &none, 300., 40.), "a narrower column");
        let light = Theme::new(&Appearance::default(), StyleDoc::flat(), Mode::Light);
        assert!(view.show(&card, &light, marks, &none, 300., 40.), "the window's mode changed");
        let other = card_of(&chat(json!({ "cwd": "/w/other" })), &[], &[], &facts(), false);
        assert!(view.show(&other, &light, marks, &none, 300., 40.) && view.card().project == "other");
        view.toggle_processes();
        view.fold(Section::Artifacts);
        assert!(view.is_folded(Section::Artifacts) && !view.is_folded(Section::Orchestra) && !view.is_folded(Section::Plan));
        // «Obiettivo» rests folded once every milestone is done; the person's fold opens it.
        let done = card_of(&chat(json!({ "work": { "goal": "G", "rev": 1, "milestones": [{ "id": "m", "title": "M", "status": "completed" }] } })), &[], &[], &facts(), false);
        let busy = card_of(&chat(json!({ "work": { "goal": "G", "rev": 1, "milestones": [{ "id": "m", "title": "M", "status": "in_progress" }] } })), &[], &[], &facts(), false);
        assert!(view.show(&busy, &light, marks, &none, 300., 40.) && !view.is_folded(Section::Work));
        assert!(view.show(&done, &light, marks, &none, 300., 40.) && view.is_folded(Section::Work), "done: folded at rest");
        view.fold(Section::Work);
        assert!(!view.is_folded(Section::Work), "the person opened it");
        app.quit();
    }

    #[test]
    fn a_title_dragged_past_the_threshold_moves_its_section_and_a_press_still_folds() {
        let theme = Theme::flat_dark();
        let card = card_of(&chat(json!({})), &[], &[], &facts(), false);
        let mut app = TestAppContext::single();
        let handle = app.add_window(|_, _| Blank);
        let main: gpui::AnyWindowHandle = handle.into();
        let shell: Entity<Shell> = handle.update(&mut app, |_, _, cx| cx.new(|cx| Shell::new(Helper::piped().0, cx))).unwrap();
        let mut view = CardView::new(card, 1, 361., theme.clone(), theme.marks, shell.downgrade(), main);
        view.lay_blocks(&[(Section::Work, 50., 150.), (Section::Processes, 150., 250.), (Section::Artifacts, 250., 330.)]);
        // A press on a row, not a title: no drag.
        view.press_at(120.);
        assert!(!view.drag_to(300., true) && view.dragging().is_none());
        // On «Artefatti»'s title: under the threshold it is still a press.
        view.press_at(270.);
        assert!(!view.drag_to(273., true) && view.dragging().is_none());
        // Past it the slot follows the pointer; let go, the order is the new one.
        assert!(view.drag_to(60., true));
        assert_eq!(view.dragging(), Some((Section::Artifacts, 0)));
        assert!(view.release());
        assert_eq!(view.prefs().visible()[0], Section::Artifacts);
        assert!(!view.release(), "nothing more to let go");
        // The button let go elsewhere: the drag is dropped without a move.
        view.press_at(55.);
        assert!(view.drag_to(400., true));
        assert!(view.drag_to(400., false) && view.dragging().is_none());
        app.quit();
    }

    #[test]
    fn the_branch_menus_keys_are_its_own_while_open_and_escape_closes_only_it() {
        let theme = Theme::flat_dark();
        let card = card_of(&chat(json!({})), &[], &[], &Facts { git: Some(Some(json!({ "branch": "main" }))), ..facts() }, false);
        let mut app = TestAppContext::single();
        let handle = app.add_window(|_, _| Blank);
        let main: gpui::AnyWindowHandle = handle.into();
        let shell: Entity<Shell> = handle.update(&mut app, |_, _, cx| cx.new(|cx| Shell::new(Helper::piped().0, cx))).unwrap();
        let view = handle.update(&mut app, |_, _, cx| cx.new(|_| CardView::new(card, 1, 361., theme.clone(), theme.marks, shell.downgrade(), main))).unwrap();
        app.update(|cx| {
            view.update(cx, |v, cx| {
                // Closed, no key is the menu's.
                assert!(!v.branch_key("a", Some("a"), false, cx));
                v.open_branch_menu_with(super::super::branch_menu::Branches { current: Some("main".into()), all: vec!["main".into(), "dev".into()] });
                assert!(v.branch_key("d", Some("d"), false, cx));
                assert_eq!(v.branch_menu().unwrap().query, "d");
                assert!(!v.branch_key("w", Some("w"), true, cx), "⌘W stays the window's");
                // Enter on the current branch closes the menu without a call.
                v.branch_key("backspace", None, false, cx);
                assert!(v.branch_key("enter", None, false, cx) && v.branch_menu().is_none());
                v.open_branch_menu_with(super::super::branch_menu::Branches::default());
                assert!(v.branch_key("escape", None, false, cx) && v.branch_menu().is_none(), "Escape closes the menu, taken from the card");
            });
        });
        app.quit();
    }

    /// A chat with something in every section, as the card would have it.
    fn full_card() -> data::Card {
        let c = chat(json!({
            "forkOf": "root",
            "plan": { "runId": "run-1", "turnId": "t", "source": "cadrega", "steps": [{ "content": "Look", "status": "completed" }, { "content": "Build", "status": "in_progress" }, { "content": "Ship", "status": "pending" }], "updatedAt": 1 },
            "work": { "goal": "Portare il composer nativo alla pari con quello web: Orchestra nel composer, i chip del contesto e l'invio veloce.", "rev": 2, "decisions": ["Nessun push dal ramo di prova."], "milestones": [
                { "id": "m1", "title": "Core", "status": "completed", "note": "done long ago" },
                { "id": "m2", "title": "Shell", "status": "in_progress", "link": { "kind": "chat", "key": "shell", "conversationId": "s" } },
                { "id": "m3", "title": "Docs", "status": "blocked" }
            ] },
            "routines": [{ "id": "r1", "name": "Mattino", "enabled": true, "nextAt": NOW + 3_600_000., "runs": [{ "state": "failed" }] }, { "id": "r2", "name": "Sera", "enabled": false }]
        }));
        let root = chat(json!({ "id": "root", "title": "Radice" }));
        let child = serde_json::from_value::<Conversation>(json!({ "id": "s", "title": "Shell", "provider": "claude", "cwd": "/w", "state": "running", "updatedAt": 1, "orchestra": { "parent": "a", "root": "a", "key": "shell", "live": { "runId": "r" } } })).unwrap();
        let pr = |number: u64, head: &str, extra: Value| -> ChatPullRequest {
            let mut p = json!({ "url": format!("https://github.com/o/r/pull/{number}"), "repository": "o/r", "number": number, "title": format!("PR {number}"), "headBranch": head, "state": "open" });
            p.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            serde_json::from_value(json!({ "source": "agent", "pullRequest": p })).unwrap()
        };
        let prs = [pr(1, "feat/x", json!({ "checks": "failing" })), pr(2, "other", json!({ "state": "merged" })), pr(3, "other", json!({ "checks": "passing", "mergeable": "conflicting" }))];
        let f = Facts {
            git: Some(Some(json!({ "branch": "feat/x", "additions": 514_786, "deletions": 71, "files": 9, "ahead": 2, "behind": 1 }))),
            environment: Some(vec![
                json!({ "id": "t1", "terminalId": "t1", "kind": "terminal", "title": "pnpm dev", "command": "pnpm dev", "status": "running", "startedAt": NOW - 600_000., "ports": [5173], "usage": { "memoryMb": 2150, "cpu": 12.4, "heavy": "memory" } }),
                json!({ "id": "t2", "terminalId": "t2", "kind": "terminal", "title": "cargo watch", "command": "cargo watch", "status": "running", "startedAt": NOW - 500_000., "ports": [], "usage": { "memoryMb": 300, "cpu": 1 } }),
                json!({ "id": "s1", "terminalId": "t1", "kind": "server", "title": "vite", "status": "running", "startedAt": NOW - 600_000., "ports": [5173, 5174] }),
            ]),
            executions: Some(vec![
                json!({ "id": "e1", "conversationId": "a", "kind": "agent", "name": "Explore", "status": "running", "lastSeq": 5, "provider": "claude" }),
                json!({ "id": "e2", "conversationId": "a", "kind": "agent", "name": "Review", "status": "completed", "lastSeq": 2, "endedAt": 50, "provider": "codex" }),
            ]),
            media: Some(vec![json!({ "id": "i1", "type": "image/png", "createdAt": 5 }), json!({ "id": "i2", "type": "image/png", "createdAt": 4 })]),
            widgets: Some(vec![json!({ "itemId": "w1", "createdAt": 6, "visual": { "title": "Grafico" } }), json!({ "itemId": "w2", "createdAt": 3 }), json!({ "itemId": "w3", "createdAt": 1 })]),
            apps: vec![json!({ "appId": "x", "title": "Deploy", "note": "Collegata", "rows": [{ "label": "Produzione", "detail": "2 min fa", "status": "warn", "url": "https://example.com/d" }, { "label": "Anteprima" }] })],
            ..facts()
        };
        let mut card = card_of(&c, &[c.clone(), root, child], &prs, &f, true);
        let started = |id: &str, provider: &'static str, depth: usize, working: bool, done: bool, red: bool, amber: bool| data::Started {
            id: id.into(),
            title: format!("Chat {id}"),
            provider,
            word: "Al lavoro".into(),
            depth,
            amber,
            red,
            working,
            done,
            stop: working.then(|| json!({ "kind": "run", "parent": "a", "runId": "r" })),
            instance: Some(format!("{provider}:work")),
        };
        card.orchestra = Some(data::Orchestra {
            counts: "1 al lavoro · 1 fatta · 1 ferma".into(),
            chats: vec![started("s", "claude", 0, true, false, false, false), started("d", "codex", 1, false, true, false, false), started("f", "grok", 0, false, false, true, false), started("q", "orchestra", 5, false, false, false, true)],
        });
        card.colors = [("claude:work".to_string(), "coral".to_string())].into();
        card
    }

    fn frame<V: 'static>(app: &mut TestAppContext, handle: gpui::WindowHandle<V>) {
        handle.update(app, |_, window, _| window.refresh()).unwrap();
        app.simulate_display_frame(handle.into());
        app.run_until_parked();
    }

    #[test]
    fn every_section_draws_in_every_state_and_a_drag_lifts_its_band_and_shows_where_it_drops() {
        let card = full_card();
        assert!(card.work.is_some() && card.plan.is_some() && card.fork.is_some() && card.agents.is_some() && card.artifacts.is_some() && !card.servers.is_empty() && !card.processes.is_empty() && !card.routines.is_empty() && !card.apps.is_empty() && !card.other_prs.is_empty() && !card.branch_prs.is_empty());
        let solid = Appearance { menus: Glass { enabled: false, intensity: 50. }, ..Appearance::cadrega() };
        let fume = StyleDoc::certified_one("fume").unwrap();
        for (style, mode) in [(StyleDoc::flat(), Mode::Dark), (&fume, Mode::Dark), (&fume, Mode::Light)] {
            let theme = Theme::new(&solid, style, mode);
            let mut app = TestAppContext::single();
            app.update(crate::app::init_test);
            let blank = app.add_window(|_, _| Blank);
            let main: gpui::AnyWindowHandle = blank.into();
            let shell: Entity<Shell> = blank.update(&mut app, |_, _, cx| cx.new(|cx| Shell::new(Helper::piped().0, cx))).unwrap();
            let (card, theme2) = (card.clone(), theme.clone());
            let handle = app.add_window(move |_, _| {
                let mut v = CardView::new(card, 1, 361., theme2.clone(), theme2.marks, shell.downgrade(), main);
                v.toggle_goal();
                v.toggle_note(0);
                v.toggle_note(1);
                v.toggle_processes();
                v.open_branch_menu_with(super::super::branch_menu::Branches { current: Some("feat/x".into()), all: vec!["main".into(), "feat/x".into(), "origin/feat/y".into()] });
                v
            });
            frame(&mut app, handle);
            let laid = handle.update(&mut app, |v, _, _| v.laid()).unwrap();
            assert_eq!(laid.iter().map(|(s, ..)| *s).collect::<Vec<_>>(), Section::ALL.to_vec(), "{mode:?}: every section, in the card's own order");
            assert!(laid.windows(2).all(|w| w[0].2 <= w[1].1 + 0.5), "{mode:?}: one under the other");
            // A press on the third's title, dragged up past the threshold: lifted, a line where it
            // would drop; then past the last, the line under it.
            let (_, top, _) = laid[2];
            handle
                .update(&mut app, |v, _, cx| {
                    v.press_at(top + 20.);
                    assert!(v.drag_to(laid[0].1 + 2., true));
                    assert_eq!(v.dragging(), Some((Section::Orchestra, 0)));
                    cx.notify();
                })
                .unwrap();
            frame(&mut app, handle);
            handle
                .update(&mut app, |v, _, cx| {
                    assert!(v.drag_to(laid.last().unwrap().2 + 50., true));
                    cx.notify();
                })
                .unwrap();
            frame(&mut app, handle);
            handle
                .update(&mut app, |v, _, cx| {
                    assert!(v.release());
                    assert_eq!(*v.prefs().visible().last().unwrap(), Section::Orchestra, "dropped after the last");
                    v.toggle_goal();
                    v.close_branch_menu(cx);
                    cx.notify();
                })
                .unwrap();
            frame(&mut app, handle);
            assert!(!handle.update(&mut app, |v, _, _| v.goal_open()).unwrap());
            app.quit();
        }
    }

    struct Blank;
    impl Render for Blank {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            gpui::div()
        }
    }
}

/// Voce & Chiamate 3.5 (live review): the Riepilogo has no «Voce» any more. A layout saved while
/// it had one reads as the card's own, the name it does not know left out; a chat's card says
/// nothing of calls (they live in the Floating Call Pill and, ended, in the timeline).
#[test]
fn no_voice_section_and_a_layout_saved_with_one_still_reads() {
    use super::prefs::SectionPrefs;
    assert_eq!(Section::from_key("voice"), None);
    assert!(!Section::ALL.iter().any(|s| s.key() == "voice" || s.title() == "Voce"));
    let saved = SectionPrefs::from_json(r#"{ "order": ["voice", "routines", "work"], "hidden": ["voice", "apps"] }"#);
    let at = |x: Section| saved.order.iter().position(|s| *s == x).unwrap();
    assert!(saved.order[0] == Section::Routines && at(Section::Routines) < at(Section::Work), "{:?}", saved.order);
    assert_eq!(saved.order.len(), Section::ALL.len());
    assert!(!saved.visible().contains(&Section::Apps));
}

#[test]
fn the_cards_corners_follow_one_law() {
    // R = r + pad. The sheet's corner is 12; a row's is the sheet's less its rim and padding
    // (12 = 6.5 + 5.5), the dragged band's own, so a row lit in the card's corner is concentric
    // with it; the branch menu's lines are 3 inside their well (10 = 7 + 3). A small button is a
    // circle, one size for both axes; a tile that stands free is the sheet's inner tile.
    let solid = Appearance { menus: Glass { enabled: false, intensity: 50. }, ..Appearance::cadrega() };
    for style in StyleDoc::certified() {
        for mode in [Mode::Dark, Mode::Light] {
            let t = Theme::new(&solid, &style, mode);
            let ground = windowed(&t.panel.summary.card);
            let pad = card::grid::PAD + ground.inset();
            let row = card::inner_radius(&ground, pad);
            assert_eq!((ground.radius, pad, row), (12., 5.5, 6.5), "{} {mode:?}", style.id);
            assert_eq!(ground.radius, row + pad, "{} {mode:?}", style.id);
            assert_eq!(t.panel.summary.well.radius, 7. + 3., "{} {mode:?}", style.id);
        }
    }
    assert_eq!((card::grid::BUTTON / 2., card::grid::TILE), (12., 8.));
    // The card's own edges did not move: the content starts at 5.5, the glyph column at 14.
    assert_eq!((1. + card::grid::PAD, 1. + card::grid::PAD + card::grid::INSET), (5.5, card::grid::EDGE));
}
