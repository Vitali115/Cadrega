//! The card under a hovered tab: what it shows of each kind of tab, where it goes, how it comes
//! and goes, what it is drawn with in each style and mode, and that no page draws it.
use super::*;
use crate::kit::css::{self, Mode, Paint};
use crate::kit::style::StyleDoc;
use crate::kit::theme::{Appearance, Glass};

fn tab(value: Value) -> WorkspaceTab {
    serde_json::from_value(value).unwrap()
}

fn chat(id: &str, state: &str, cwd: &str) -> Conversation {
    serde_json::from_value(json!({ "id": id, "title": format!("Chat {id}"), "provider": "demo", "cwd": cwd, "state": state, "updatedAt": 1 })).unwrap()
}

fn of<'a>(tab: &'a WorkspaceTab, facts: &'a Facts) -> Of<'a> {
    Of { tab, page: None, still: None, owner: None, side: None, facts, now: 10_000_000. }
}

fn picture() -> Picture {
    Picture(Arc::new(RenderImage::new(smallvec::smallvec![image::Frame::new(image::RgbaImage::new(4, 2))])))
}

fn thumb(card: &Card) -> &Thumb {
    match &card.body {
        Body::Thumb(thumb) => thumb,
        other => panic!("no thumbnail: {other:?}"),
    }
}

// ── What a card shows ───────────────────────────────────────────────────────────

#[test]
fn only_the_kinds_of_tab_the_app_previews_have_a_card() {
    for kind in ["browser", "launcher", "canvas", "chat", "review", "agents", "terminal"] {
        assert!(has_card(&tab(json!({ "id": "t", "type": kind, "title": "T" }))), "{kind}");
    }
    for kind in ["media", "widgets", "page", "app", "artifacts"] {
        let t = tab(json!({ "id": "t", "type": kind, "title": "T" }));
        assert!(!has_card(&t), "{kind}");
        assert_eq!(tab_card(of(&t, &Facts::default())), None, "{kind}");
    }
    // «Apri file» has none, as in Codex; a file's tab has.
    assert!(!has_card(&tab(json!({ "id": "t", "type": "files", "title": "Apri file" }))));
    assert!(has_card(&tab(json!({ "id": "t", "type": "files", "title": "a.rs", "file": { "path": "src/a.rs" } }))));
}

#[test]
fn a_page_shows_its_title_its_host_and_its_still_and_a_new_tab_its_name() {
    let facts = Facts::default();
    let t = tab(json!({ "id": "t", "type": "browser", "title": "Saved", "browser": { "tabId": "p", "conversationId": "a" } }));
    let still = picture();
    let card = tab_card(Of { page: Some(("Docs — Example", "https://docs.example.com:8443/guide?x=1#top")), still: Some(&still), ..of(&t, &facts) }).unwrap();
    assert_eq!((card.key.as_str(), card.title.as_str(), card.meta.as_str()), ("t", "Docs — Example", "docs.example.com:8443"));
    assert_eq!(thumb(&card), &Thumb::Still(still.clone()));
    // No title yet: the tab's; no still yet: the globe and the title.
    let card = tab_card(Of { page: Some(("", "https://example.com/")), ..of(&t, &facts) }).unwrap();
    assert_eq!(card.title, "Saved");
    assert_eq!(thumb(&card), &Thumb::Placeholder { icon: "globe", label: "Saved".into() });
    // A tab that has gone nowhere: «Nuova scheda», no host, never a still of another page.
    for page in [None, Some(("", "about:blank")), Some(("Blank", ""))] {
        let card = tab_card(Of { page, still: Some(&still), ..of(&t, &facts) }).unwrap();
        assert_eq!((card.title.as_str(), card.meta.as_str()), ("Nuova scheda", ""));
        assert_eq!(thumb(&card), &Thumb::Placeholder { icon: "globe", label: "Nuova scheda".into() });
    }
}

#[test]
fn a_host_is_read_as_the_page_reads_it() {
    assert_eq!(host_of("https://Example.COM/a/b"), "example.com");
    assert_eq!(host_of("http://localhost:5173/"), "localhost:5173");
    assert_eq!(host_of("https://user:pw@example.com?q"), "example.com");
    assert_eq!(host_of("file:///Users/a/b.html"), "");
    // What is no address stays whole.
    assert_eq!(host_of("not an address"), "not an address");
}

#[test]
fn counters_group_from_five_digits_as_codexs() {
    assert_eq!([count(0), count(999), count(1499), count(34_650), count(1_234_567)], ["0", "999", "1499", "34.650", "1.234.567"]);
}

#[test]
fn the_chats_own_tab_shows_its_folder_or_what_is_being_typed() {
    let card = chat_card("Fix the build", "app", "  ");
    assert_eq!((card.key.as_str(), card.meta.as_str(), &card.body), (CHAT_TAB, "app", &Body::None));
    let card = chat_card("Fix the build", "app", "ciao\nmondo");
    assert_eq!((card.meta.as_str(), &card.body), ("Bozza", &Body::Bubble("ciao\nmondo".into())));
}

#[test]
fn a_canvas_shows_its_counts_once_the_core_has_said_them() {
    let t = tab(json!({ "id": "c1", "type": "canvas", "title": "Canvas", "canvas": { "artifactId": "art" } }));
    let card = tab_card(of(&t, &Facts::default())).unwrap();
    assert_eq!((card.title.as_str(), card.meta.as_str()), ("Canvas", "Canvas"));
    assert_eq!(thumb(&card), &Thumb::Placeholder { icon: "palette", label: "Canvas".into() });
    let facts = Facts { key: "c1".into(), canvas: Some(json!([{ "id": "other", "title": "No", "pages": 9, "boards": 9, "notes": 9 }, { "id": "art", "title": "Onboarding", "pages": 2, "boards": 1, "notes": 3 }])), ..Facts::default() };
    let card = tab_card(of(&t, &facts)).unwrap();
    assert_eq!((card.title.as_str(), card.meta.as_str()), ("Onboarding", "2 pagine · 1 tavola · 3 note"));
    // One page and no notes say nothing; the answer for another tab is not this one's.
    let facts = Facts { key: "c1".into(), canvas: Some(json!([{ "id": "art", "title": "", "pages": 1, "boards": 4, "notes": 0 }])), ..Facts::default() };
    assert_eq!(tab_card(of(&t, &facts)).unwrap().meta, "4 tavole");
    let facts = Facts { key: "elsewhere".into(), ..facts };
    assert_eq!(tab_card(of(&t, &facts)).unwrap().meta, "Canvas");
}

#[test]
fn a_file_shows_its_folder_and_its_first_lines_until_it_has_a_still() {
    let owner = chat("a", "completed", "/w/app");
    let t = tab(json!({ "id": "f1", "type": "files", "title": "main.rs", "owner": "a", "file": { "path": "src/bin/main.rs" } }));
    let card = tab_card(Of { owner: Some(&owner), ..of(&t, &Facts::default()) }).unwrap();
    assert_eq!((card.title.as_str(), card.meta.as_str()), ("main.rs", "src/bin"));
    assert_eq!(thumb(&card), &Thumb::Placeholder { icon: "cxCodeFile", label: "main.rs".into() });
    let facts = Facts { key: "f1".into(), lines: Some(vec!["fn main() {".into(), "}".into()]), ..Facts::default() };
    assert_eq!(thumb(&tab_card(Of { owner: Some(&owner), ..of(&t, &facts) }).unwrap()), &Thumb::Lines { lines: vec!["fn main() {".into(), "}".into()], end: false });
    let still = picture();
    assert_eq!(thumb(&tab_card(Of { owner: Some(&owner), still: Some(&still), ..of(&t, &facts) }).unwrap()), &Thumb::Still(still.clone()));
    // A file at its folder's top is under the folder's own name.
    let top = tab(json!({ "id": "f2", "type": "files", "title": "README.md", "file": { "path": "README.md", "cwd": "/w/site" } }));
    assert_eq!(tab_card(of(&top, &Facts::default())).unwrap().meta, "site");
    // Twelve lines, and none of a file that is not text.
    assert_eq!(first_lines(b"a\r\nb\n\nc").len(), 4);
    assert_eq!(first_lines(b"a\r\nb")[0], "a");
    assert_eq!(first_lines(&[b"x\n".repeat(40)].concat()).len(), 12);
    assert!(first_lines(b"\x89PNG\0\0").is_empty());
}

#[test]
fn a_side_chat_shows_its_chat_and_whether_it_runs() {
    let t = tab(json!({ "id": "s1", "type": "chat", "title": "Chat laterale", "chat": { "conversationId": "b" } }));
    let running = chat("b", "running", "/w/site");
    let card = tab_card(Of { side: Some(&running), ..of(&t, &Facts::default()) }).unwrap();
    assert_eq!((card.title.as_str(), card.meta.as_str()), ("Chat b", "site · In corso"));
    assert_eq!(thumb(&card), &Thumb::Placeholder { icon: "cxChatPlus", label: "Chat laterale".into() });
    let asking = chat("b", "approval", "/w/site");
    assert_eq!(tab_card(Of { side: Some(&asking), ..of(&t, &Facts::default()) }).unwrap().meta, "site · In corso");
    let ended = chat("b", "completed", "/w/site");
    assert_eq!(tab_card(Of { side: Some(&ended), ..of(&t, &Facts::default()) }).unwrap().meta, "site");
    // Its chat not known here: the tab's own title.
    assert_eq!(tab_card(of(&t, &Facts::default())).unwrap().title, "Chat laterale");
    assert_eq!(anchor_of(TabKind::Chat), Anchor::Bottom);
}

#[test]
fn revisione_lists_the_changed_files_with_their_counts() {
    let owner = chat("a", "completed", "/w/app");
    let t = tab(json!({ "id": "r1", "type": "review", "title": "Revisione", "owner": "a" }));
    // Before the answer; with no folder to compare in.
    let card = tab_card(Of { owner: Some(&owner), ..of(&t, &Facts::default()) }).unwrap();
    assert_eq!((card.meta.as_str(), card.counts), ("Non committate", None));
    assert_eq!(thumb(&card), &Thumb::Placeholder { icon: "cxReview", label: "Caricamento…".into() });
    assert_eq!(thumb(&tab_card(of(&t, &Facts::default())).unwrap()), &Thumb::Placeholder { icon: "cxReview", label: "Scegli un progetto".into() });
    let kinds = ["create", "delete", "rename", "modify"];
    let files: Vec<Value> = (0..9).map(|i| json!({ "path": format!("src/deep/file{i}.rs"), "kind": kinds[i % 4], "additions": 1200 * i, "deletions": i })).collect();
    let facts = Facts { key: "r1".into(), review: Some(Ok(json!({ "files": files, "additions": 34650, "deletions": 1499 }))), ..Facts::default() };
    let card = tab_card(Of { owner: Some(&owner), ..of(&t, &facts) }).unwrap();
    assert_eq!((card.meta.as_str(), card.counts), ("Non committate · 9 file", Some((34650, 1499))));
    let Thumb::Files { rows, more } = thumb(&card) else { panic!() };
    assert_eq!((rows.len(), *more), (7, 2));
    assert_eq!(rows[0], FileRow { status: Status::Added, name: "file0.rs".into(), dir: "src/deep".into(), counts: Some((0, 0)) });
    assert_eq!(rows.iter().map(|r| r.status.letter()).collect::<String>(), "ADRMADR");
    // No changes, a folder outside Git, any other failure.
    for (answer, label) in [
        (Ok(json!({ "files": [], "additions": 0, "deletions": 0 })), "Nessuna modifica"),
        (Err("fatal: not a git repository".to_string()), "Non è un repository Git"),
        (Err("timeout".to_string()), "Confronto non disponibile"),
    ] {
        let facts = Facts { key: "r1".into(), review: Some(answer), ..Facts::default() };
        assert_eq!(thumb(&tab_card(Of { owner: Some(&owner), ..of(&t, &facts) }).unwrap()), &Thumb::Placeholder { icon: "cxReview", label: label.into() });
    }
}

#[test]
fn the_comparison_asked_is_the_tabs_own_level() {
    let owner = chat("a", "completed", "/w/app");
    let review = |extra: Value| tab(json!({ "id": "r", "type": "review", "title": "Revisione", "owner": "a", "review": extra }));
    assert_eq!(review_scope(&tab(json!({ "id": "r", "type": "review", "title": "R" })), Some(&owner)), Some(json!({ "kind": "uncommitted", "cwd": "/w/app" })));
    assert_eq!(review_scope(&review(json!({ "scope": "turn", "runId": "run-1" })), Some(&owner)), Some(json!({ "kind": "turn", "conversationId": "a", "runId": "run-1" })));
    // A turn's level with no turn named compares the whole chat, and says so.
    let unpinned = review(json!({ "scope": "turn" }));
    assert_eq!(review_scope(&unpinned, Some(&owner)), Some(json!({ "kind": "chat", "conversationId": "a" })));
    assert_eq!(level_label(review_level(&unpinned, Some(&owner))), "Tutta la chat");
    // A chat's level without a chat falls back to Git's, which needs a folder.
    assert_eq!(review_level(&review(json!({ "scope": "chat" })), None), ReviewScope::Uncommitted);
    assert_eq!(review_scope(&review(json!({ "scope": "chat" })), None), None);
    assert_eq!(review_scope(&review(json!({ "scope": "branch", "base": "main" })), Some(&owner)), Some(json!({ "kind": "branch", "cwd": "/w/app", "base": "main" })));
    // A base Git would read as an option is left out.
    assert_eq!(review_scope(&review(json!({ "scope": "branch", "base": "--upload-pack=x" })), Some(&owner)), Some(json!({ "kind": "branch", "cwd": "/w/app" })));
    assert_eq!(level_label(ReviewScope::Staged), "In stage");
}

#[test]
fn subagenti_counts_what_works_and_lists_the_latest() {
    let owner = chat("a", "running", "/w/app");
    let t = tab(json!({ "id": "g1", "type": "agents", "title": "Subagenti", "owner": "a" }));
    let now = 10_000_000.;
    assert_eq!(agents(&t, Some(&owner), None, now), ("Nessun subagente".to_string(), Vec::new()));
    let executions = json!([
        { "id": "e1", "conversationId": "a", "kind": "agent", "name": "Explore", "status": "running", "lastSeq": 5, "provider": "claude", "lastProgress": "Reading files", "parentId": null },
        { "id": "e2", "conversationId": "a", "kind": "agent", "name": "Review", "status": "completed", "lastSeq": 3, "endedAt": now - 125_000., "provider": "codex", "parentId": "e1" },
        { "id": "e3", "conversationId": "a", "kind": "background-command", "name": "Agent", "status": "running", "lastSeq": 9, "command": "cd /w/app && pnpm   dev", "parentId": null },
        { "id": "e4", "conversationId": "a", "kind": "agent", "name": "Plan", "status": "failed", "lastSeq": 2, "endedAt": now - 10., "parentId": null },
        { "id": "e5", "conversationId": "other", "kind": "agent", "name": "Elsewhere", "status": "running", "lastSeq": 99 }
    ]);
    let (meta, rows) = agents(&t, Some(&owner), Some(&executions), now);
    assert_eq!(meta, "2 in corso · 2 subagenti");
    // What works first, the latest first; then what ended, the latest first. Another chat's is not here.
    assert_eq!(rows.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), ["Agent", "Explore", "Plan", "Review"]);
    assert_eq!(rows.iter().map(|r| r.said.as_str()).collect::<Vec<_>>(), ["pnpm dev", "Reading files", "fallita", "2 m fa"]);
    assert_eq!(rows[1].provider, "claude");
    // A tab on one agent: that agent, then what it started.
    let focused = tab(json!({ "id": "g2", "type": "agents", "title": "Explore", "owner": "a", "agents": { "executionId": "e1" } }));
    let (meta, rows) = agents(&focused, Some(&owner), Some(&executions), now);
    assert_eq!(meta, "in esecuzione · 1 subagente");
    assert_eq!(rows.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), ["Explore", "Review"]);
    let facts = Facts { key: "g1".into(), executions: Some(executions), ..Facts::default() };
    assert!(matches!(thumb(&tab_card(Of { owner: Some(&owner), ..of(&t, &facts) }).unwrap()), Thumb::Agents(rows) if rows.len() == 4));
    assert_eq!(thumb(&tab_card(Of { owner: Some(&owner), ..of(&t, &Facts::default()) }).unwrap()), &Thumb::Placeholder { icon: "automation", label: "Nessun subagente".into() });
}

#[test]
fn terminale_shows_the_terminal_it_would_and_its_last_lines() {
    let owner = chat("a", "running", "/w/app");
    let t = tab(json!({ "id": "x1", "type": "terminal", "title": "Terminale", "owner": "a" }));
    assert_eq!(thumb(&tab_card(of(&t, &Facts::default())).unwrap()), &Thumb::Placeholder { icon: "terminal", label: "Nessuna conversazione".into() });
    let card = tab_card(Of { owner: Some(&owner), ..of(&t, &Facts::default()) }).unwrap();
    assert_eq!((card.meta.as_str(), thumb(&card)), ("Nessun terminale", &Thumb::Placeholder { icon: "terminal", label: "Caricamento…".into() }));
    let none = Facts { key: "x1".into(), environment: Some(json!({ "resources": [{ "id": "s", "kind": "server", "status": "running" }] })), ..Facts::default() };
    assert_eq!(thumb(&tab_card(Of { owner: Some(&owner), ..of(&t, &none) }).unwrap()), &Thumb::Placeholder { icon: "terminal", label: "Nessun terminale aperto".into() });
    let environment = json!({ "resources": [
        { "id": "t1", "kind": "terminal", "title": "zsh", "status": "exited", "exitCode": 2, "ports": [] },
        { "id": "t2", "kind": "terminal", "title": "pnpm dev", "status": "running", "ports": [5173, 5174], "cwd": "/w/app/web" },
        { "id": "t3", "kind": "terminal", "title": "last", "status": "exited", "ports": [] }
    ] });
    // A running one, else the last.
    assert_eq!(current_terminal(&environment).unwrap()["id"], "t2");
    assert_eq!(current_terminal(&json!({ "resources": [environment["resources"][0], environment["resources"][2]] })).unwrap()["id"], "t3");
    assert_eq!([resource_status(&environment["resources"][0]), resource_status(&environment["resources"][2]), resource_status(&json!({ "status": "stopping" }))], ["Terminato · codice 2", "Terminato", "Arresto in corso…"]);
    let facts = Facts { key: "x1".into(), environment: Some(environment), tail: Some(vec!["ready in 300 ms".into()]), ..Facts::default() };
    let card = tab_card(Of { owner: Some(&owner), ..of(&t, &facts) }).unwrap();
    assert_eq!((card.title.as_str(), card.meta.as_str()), ("pnpm dev", "In esecuzione · :5173 :5174 · web"));
    assert_eq!(thumb(&card), &Thumb::Lines { lines: vec!["ready in 300 ms".into()], end: true });
}

#[test]
fn a_terminals_tail_is_its_text_without_its_escapes() {
    let data = "\u{1b}[1m\u{1b}[32m➜\u{1b}[0m  app \u{1b}]0;title\u{7}pnpm dev\r\n\r\nloading 10%\rloading 100%\r\n\u{1b}[2K  VITE ready\u{1b}(B\r\n\r\n   \r\n";
    assert_eq!(terminal_tail(data, 12), ["➜  app pnpm dev", "", "loading 100%", "  VITE ready"]);
    assert_eq!(terminal_tail(data, 2), ["loading 100%", "  VITE ready"]);
    assert_eq!(terminal_tail("abc\u{8}\u{8}x", 3), ["ax"]);
    assert!(terminal_tail("", 12).is_empty());
}

// ── Its still ───────────────────────────────────────────────────────────────────

#[test]
fn a_still_keeps_the_part_of_the_picture_its_kind_of_tab_shows() {
    // A tall page: red at its top, green in its middle, blue at its end.
    let mut page = image::RgbaImage::new(690, 1500);
    for (_, y, pixel) in page.enumerate_pixels_mut() {
        *pixel = image::Rgba(if y < 500 { [255, 0, 0, 255] } else if y < 1000 { [0, 255, 0, 255] } else { [0, 0, 255, 255] });
    }
    let mut png = Vec::new();
    image::DynamicImage::ImageRgba8(page).write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
    // BGRA: a pixel's first byte is its blue, its third its red.
    for (anchor, bgra) in [(Anchor::Top, [0, 0, 255, 255]), (Anchor::Center, [0, 255, 0, 255]), (Anchor::Bottom, [255, 0, 0, 255])] {
        let cut = still(&png, anchor).unwrap();
        let size = cut.size(0);
        assert_eq!((size.width.0, size.height.0), (690, 362), "the thumbnail's shape at twice its points");
        let bytes = cut.as_bytes(0).unwrap();
        let middle = (181 * 690 + 345) * 4;
        assert_eq!(&bytes[middle..middle + 4], &bgra, "{anchor:?}");
    }
    assert_eq!([anchor_of(TabKind::Browser), anchor_of(TabKind::Files), anchor_of(TabKind::Canvas)], [Anchor::Top, Anchor::Top, Anchor::Center]);
    // A wide picture is cut at its sides; what is no picture gives none.
    let wide = image::DynamicImage::ImageRgba8(image::RgbaImage::new(2000, 300));
    let mut png = Vec::new();
    wide.write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
    let cut = still(&png, Anchor::Top).unwrap();
    assert_eq!((cut.size(0).width.0, cut.size(0).height.0), (572, 300));
    assert!(still(b"not a picture", Anchor::Top).is_none());
}

// ── Where it goes, how it moves ─────────────────────────────────────────────────

#[test]
fn the_card_goes_under_its_tab_and_stays_inside_the_strip() {
    let room = Rect { x: 600., y: 0., w: 800., h: 50. };
    // 1 in from the tab's left, 2 under it.
    assert_eq!(target(room, Rect { x: 700., y: 8., w: 160., h: 34. }), (701., 44.));
    // Kept 8 inside the room's right edge, and never left of the room.
    assert_eq!(target(room, Rect { x: 1300., y: 8., w: 90., h: 34. }).0, 600. + 800. - W - 8.);
    assert_eq!(target(Rect { w: 300., ..room }, Rect { x: 640., y: 8., w: 90., h: 34. }).0, 600.);
}

#[test]
fn a_card_shows_whole_at_once_and_fades_where_it_stands() {
    let t = Instant::now();
    let mut preview = Preview::default();
    assert_eq!(preview.placement(t), (0., 1., false));
    preview.x.go(100., true, t);
    assert!(preview.placement(t + Duration::from_millis(8)).2);
    preview.fading = Some(t);
    let (_, opacity, moving) = preview.placement(t + FADE / 2);
    assert!(moving && (0. ..1.).contains(&opacity));
    assert_eq!(preview.placement(t + FADE).1, 0.);
}

#[test]
fn the_spring_settles_where_it_goes_and_keeps_its_speed() {
    let t = Instant::now();
    let mut s = Spring::default();
    s.go(100., false, t);
    assert_eq!(s.at(t), (100., false));
    s.go(200., true, t);
    let (mid, moving) = s.at(t + Duration::from_millis(30));
    assert!(moving && mid > 100. && mid < 200.);
    // Critically damped: there, without passing it.
    let (end, moving) = s.at(t + Duration::from_millis(400));
    assert!(!moving && (end - 200.).abs() < 0.3);
    // Sent elsewhere midway, it starts from where it was.
    let half = t + Duration::from_millis(30);
    s.go(0., true, half);
    assert!((s.at(half).0 - mid).abs() < 1e-3);
}

#[test]
fn the_springs_speed_is_the_derivative_of_where_it_is() {
    let t = Instant::now();
    let mut s = Spring::default();
    s.go(0., false, t);
    s.go(300., true, t);
    // Set off from rest it starts at rest; then its speed is what its place says.
    assert!(s.speed(t).abs() < 1e-3, "at rest as it sets off: {}", s.speed(t));
    for ms in [5u64, 10, 20, 40, 80] {
        let at = t + Duration::from_millis(ms);
        let h = Duration::from_micros(100);
        let numeric = (s.at(at + h).0 - s.at(at - h).0) / (2. * h.as_secs_f32());
        let speed = s.speed(at);
        assert!((speed - numeric).abs() < numeric.abs().max(1.) * 0.02, "{ms} ms: {speed} vs {numeric}");
    }
    // Sent elsewhere midway it keeps its speed: no jolt as it turns.
    let mid = t + Duration::from_millis(20);
    let before = s.speed(mid);
    s.go(100., true, mid);
    assert!((s.speed(mid) - before).abs() < 1e-2, "{} vs {before}", s.speed(mid));
}

#[test]
fn the_spring_is_sent_again_only_when_its_end_moves_more_than_half_a_point() {
    let t = Instant::now();
    let mut s = Spring::default();
    s.go(100., false, t);
    s.go(200., true, t);
    let set_off = s.t0;
    s.retarget(200.4, t + Duration::from_millis(16));
    assert_eq!((s.to, s.t0), (200., set_off), "a fraction of a point: the same motion");
    s.retarget(210., t + Duration::from_millis(16));
    assert_eq!(s.to, 210.);
    assert_ne!(s.t0, set_off);
}

#[test]
fn what_a_card_draws_on_one_line_has_no_break() {
    assert_eq!(one_line("plain"), "plain");
    assert!(matches!(one_line("plain"), std::borrow::Cow::Borrowed(_)));
    assert_eq!(one_line("Reading\nfiles\r\n\tnow"), "Reading files now");
    assert_eq!(one_line("a\t\tb\r\rc\n"), "a b c ");
    assert!(!one_line("x\ny\rz\tw").contains(['\n', '\r', '\t']));
    // Code keeps its indentation.
    assert_eq!(code_line("\tfn main() {\r"), "    fn main() { ");
    // What an agent says over lines is one row.
    let owner = chat("a", "running", "/w/app");
    let t = tab(json!({ "id": "g", "type": "agents", "title": "Subagenti", "owner": "a" }));
    let executions = json!([{ "id": "e", "conversationId": "a", "kind": "agent", "name": "Ex\nplore", "status": "running", "lastSeq": 1, "lastProgress": "Line one\n\nline two\ttab" }]);
    let (_, rows) = agents(&t, Some(&owner), Some(&executions), 0.);
    assert_eq!((rows[0].name.as_str(), rows[0].said.as_str()), ("Ex plore", "Line one line two tab"));
}

#[test]
fn the_card_stays_inside_its_window() {
    // Room for it: where the strip put it.
    assert_eq!(inside((600., 44.), (1400., 900.)), (600., 44.));
    // A narrow window: pulled left so its right edge is the window's; a short one, up.
    assert_eq!(inside((600., 44.), (800., 900.)), (800. - W, 44.));
    assert_eq!(inside((100., 200.), (1400., 400.)), (100., 400. - H));
    // Smaller than the card: its top left corner stays in the window.
    assert_eq!(inside((100., 44.), (200., 100.)), (0., 0.));
}

#[test]
fn a_files_first_lines_come_from_the_cores_checked_reader() {
    // What the core is asked: the folder and the path in it, never a path joined here.
    assert_eq!(file_request("/w/app", "src/main.rs"), Some(json!({ "cwd": "/w/app", "path": "src/main.rs" })));
    assert_eq!(file_request("", "a"), None);
    assert_eq!(file_request("/w", ""), None);
    assert_eq!(file_request("/w", &"a".repeat(5000)), None);
    // What it answers: twelve lines of a text, none of a binary file, nothing without text.
    let text = (0..40).map(|i| format!("line {i}")).collect::<Vec<_>>().join("\r\n");
    let lines = read_lines(&json!({ "path": "a", "binary": false, "text": text })).unwrap();
    assert_eq!((lines.len(), lines[0].as_str()), (12, "line 0"));
    assert_eq!(read_lines(&json!({ "path": "a", "binary": true, "text": null })), Some(Vec::new()));
    assert_eq!(read_lines(&json!({ "path": "a" })), None);
    // A long text is cut on a character's edge.
    let wide = "é".repeat(20_000);
    assert!(read_lines(&json!({ "binary": false, "text": wide })).is_some());
}

#[test]
fn a_tab_is_pictured_once_at_a_time() {
    let t = Instant::now();
    let mut preview = Preview::default();
    assert!(preview.may_capture("t1", t));
    assert!(!preview.may_capture("t1", t + Duration::from_millis(100)), "one on its way");
    assert!(preview.may_capture("t2", t), "another tab's is its own");
    // Answered (or never, long after), it may be asked again.
    assert!(preview.may_capture("t1", t + CAPTURE_PATIENCE + Duration::from_millis(1)));
    preview.forget_asked();
    assert!(preview.may_capture("t1", t));
}

#[test]
fn another_tabs_card_fades_in_over_the_one_before_and_the_same_tabs_is_drawn_in_place() {
    let theme = Theme::flat_dark();
    let card = |key: &str, title: &str| Card { key: key.into(), title: title.into(), meta: String::new(), counts: None, body: Body::None };
    let t = Instant::now();
    let mut view = CardView::new(card("a", "A"), theme.clone());
    assert!(!view.show(card("a", "A"), &theme, t), "nothing changed: not drawn again");
    // Its rows were read, its still arrived: in place, no fade.
    assert!(view.show(card("a", "A, read"), &theme, t));
    assert!(view.outgoing.is_none() && view.crossfade(t).is_none());
    if !crate::motion::reduced_cached() {
        assert!(view.show(card("b", "B"), &theme, t));
        assert_eq!(view.outgoing.as_ref().map(|(c, _)| c.key.as_str()), Some("a"));
        let half = view.crossfade(t + FADE / 2).unwrap();
        assert!(half > 0. && half < 1.);
        assert!(view.crossfade(t + FADE).is_none(), "the fade is over");
    }
    // Another mode or style: drawn again in it.
    let light = Theme::new(&Appearance::default(), StyleDoc::flat(), Mode::Light);
    assert!(view.show(view.card.clone(), &light, t));
    assert_eq!(view.theme.mode, Mode::Light);
}

// ── What it is drawn with ───────────────────────────────────────────────────────

#[test]
fn the_card_is_the_stylesheets_in_flat_and_the_styles_panel_in_fume_light_and_dark() {
    let hex = |s: &str| css::color(s).unwrap();
    let solid = Appearance { menus: Glass { enabled: false, intensity: 50. }, ..Appearance::cadrega() };
    // Flat in the dark: workspace-panel.css `.tab-preview` as written.
    let dark = Theme::new(&solid, StyleDoc::flat(), Mode::Dark);
    let k = &dark.panel.preview;
    assert_eq!(k.card.fill, Paint::Solid(hex("rgba(40, 41, 40, 0.88)")));
    assert_eq!(k.card.radius, 14.);
    assert_eq!((k.card.shadows.len(), k.card.shadows[0].spread, k.card.shadows[1].blur), (2, 0.5, 30.));
    assert_eq!([k.title, k.meta, k.thumb, k.bubble, k.dim], [hex("#fafbfa"), hex("#9d9e9d"), hex("#141414"), hex("#2f302f"), hex("#8b8c8b")]);
    assert_eq!([k.added, k.deleted, k.modified], [hex("#48a04d"), hex("#ce4035"), hex("#fc7941")]);
    // In its window the hairline comes inside the card, and the shadow is the window's.
    let own = windowed(&k.card);
    assert_eq!(own.border, Some((0.5, hex("rgba(255, 255, 255, 0.16)"))));
    assert!(own.shadows.is_empty() && own.fill == k.card.fill && own.radius == 14.);
    // Flat in the light: mirrored, as the generated light theme mirrors that sheet.
    let light = Theme::new(&solid, StyleDoc::flat(), Mode::Light);
    let l = &light.panel.preview;
    assert!(l.card.fill.solid().l > 0.8 && l.thumb.l > 0.8, "a light card on a light page");
    assert!(l.title.l < 0.2 && l.meta.l < l.card.fill.solid().l, "dark text on it");
    assert_ne!(gpui::Rgba::from(l.title), gpui::Rgba::from(k.title));
    // Fumé: the style's panel (its ground, rim, light and corner), in both modes.
    let fume = StyleDoc::certified_one("fume").unwrap();
    for mode in [Mode::Dark, Mode::Light] {
        let t = Theme::new(&solid, &fume, mode);
        let f = &t.panel.preview;
        // As the tips, which are the style's panel in both modes too (`--s-panel-*`).
        assert_eq!(f.card.fill, t.tip.fill, "{mode:?}: the panel's ground");
        assert_eq!(f.card.rim, t.tip.rim, "{mode:?}: the panel's rim");
        assert_eq!(f.card.shadows, t.tip.shadows, "{mode:?}: the panel's light and shadow");
        // Its corner is the style's panel's where the style gives one, else the card's own 14.
        assert_eq!(f.card.radius, 14., "{mode:?}");
        assert_ne!(f.card.fill, Theme::new(&solid, StyleDoc::flat(), mode).panel.preview.card.fill, "{mode:?}: not Flat's");
        // A style's rim stays the card's edge in its window; its light inside stays.
        let own = windowed(&f.card);
        assert_eq!(own.rim, f.card.rim);
        assert!(own.shadows.iter().all(|s| s.inset) && own.shadows.len() == f.card.shadows.iter().filter(|s| s.inset).count());
    }
}

// ── In the window ───────────────────────────────────────────────────────────────

mod window {
    use super::*;
    use crate::front::Front;
    use crate::helper::Helper;
    use gpui::TestAppContext;

    struct Host {
        shell: Entity<Shell>,
        now: Instant,
    }
    impl Render for Host {
        fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            let now = self.now;
            self.shell.update(cx, |s, cx| s.place_preview(now, window, cx));
            div()
        }
    }

    fn model() -> crate::model::Model {
        let mut model = crate::model::Model::new("http://127.0.0.1:1", "test").unwrap();
        let snapshot = json!({"conversations":[
            {"id":"a","title":"Alpha","provider":"demo","cwd":"/w/app","state":"completed","updatedAt":2},
            {"id":"b","title":"Beta","provider":"demo","cwd":"/w/site","state":"running","updatedAt":1}
        ],"approvals":[],"defaultCwd":"/w","providers":[]});
        model.state.bootstrap(model.state.since(), serde_json::from_value(snapshot).unwrap());
        model
    }

    fn doc() -> cadrega_core_client::WorkspaceState {
        serde_json::from_value(json!({
            "tabs":[
                {"id":"t1","title":"Terminale","type":"terminal","owner":"a"},
                {"id":"t2","title":"Chat laterale","type":"chat","owner":"a","chat":{"conversationId":"b"}},
                {"id":"t3","title":"Media","type":"media","owner":"a"}
            ],
            "layouts":{"a":{"open":true,"view":"side","active":"t1"}}
        }))
        .unwrap()
    }

    /// One frame of the window, at `now`.
    fn frame(app: &mut TestAppContext, handle: gpui::WindowHandle<Host>, now: Instant) {
        handle
            .update(app, |host, window, _| {
                host.now = now;
                window.refresh();
            })
            .unwrap();
        app.simulate_display_frame(handle.into());
        app.run_until_parked();
    }

    fn hover(app: &mut TestAppContext, shell: &Entity<Shell>, key: Option<&str>, x: f32) {
        shell.update(app, |s, _| {
            s.panel.preview.room = Some(Rect { x: 500., y: 0., w: 900., h: 50. });
            s.panel.preview.hovered = key.map(|key| Hovered { key: key.into(), rect: Rect { x, y: 8., w: 150., h: 34. } });
        });
    }

    #[test]
    fn the_card_comes_after_its_delay_in_a_window_of_its_own_and_goes_with_the_hover() {
        let mut app = TestAppContext::single();
        app.update(crate::app::init_test);
        let start = Instant::now();
        let handle = app.add_window(|_, cx| {
            let shell = cx.new(|cx| {
                let mut s = Shell::new(Helper::ready_for_test(), cx);
                s.model = Some(model());
                s.current = Front::here("a").unwrap();
                s.workspace_revision = 1;
                s.workspace_receive(doc(), 1, None);
                s
            });
            Host { shell, now: start }
        });
        let shell = handle.update(&mut app, |host, _, _| host.shell.clone()).unwrap();
        let open = |app: &mut TestAppContext| shell.read_with(app, |s, _| s.panel.preview.window());
        frame(&mut app, handle, start);
        assert!(open(&mut app).is_none());

        // The pointer settles on a tab: nothing for 300 ms, then the card, whole, under the tab.
        hover(&mut app, &shell, Some("t1"), 620.);
        frame(&mut app, handle, start);
        assert!(open(&mut app).is_none(), "it waits");
        app.executor().advance_clock(DELAY + Duration::from_millis(1));
        app.run_until_parked();
        frame(&mut app, handle, start + DELAY);
        let card = open(&mut app).expect("the card's window");
        let view = app.update(|cx| popover::view::<CardView>(card, cx)).expect("the card it draws");
        assert_eq!(view.read_with(&app, |v, _| (v.card.key.clone(), v.card.title.clone(), v.card.meta.clone())), ("t1".into(), "Terminale".into(), "Nessun terminale".into()));
        shell.read_with(&app, |s, _| {
            let o = s.panel.preview.open.as_ref().unwrap();
            assert_eq!((o.at, o.opacity), ((621., 44.), 1.));
            // Drawn here: no page of the helper's is opened for it.
            assert!(!s.surfaces.has("preview"));
        });

        // To another tab: the same window slides there, the new card fading in over the old.
        hover(&mut app, &shell, Some("t2"), 780.);
        frame(&mut app, handle, start + DELAY + Duration::from_millis(16));
        assert!(open(&mut app) == Some(card), "the card travels: one window");
        assert_eq!(view.read_with(&app, |v, _| (v.card.title.clone(), v.card.meta.clone())), ("Beta".into(), "site · In corso".into()));
        frame(&mut app, handle, start + DELAY + Duration::from_millis(600));
        shell.read_with(&app, |s, _| assert!((s.panel.preview.open.as_ref().unwrap().at.0 - 781.).abs() < 0.5, "settled under the second tab"));

        // Over a tab without a card it fades; off the strip, the same; then it is gone at once.
        hover(&mut app, &shell, Some("t3"), 940.);
        let leaving = start + DELAY + Duration::from_millis(700);
        frame(&mut app, handle, leaving);
        frame(&mut app, handle, leaving + FADE / 2);
        shell.read_with(&app, |s, _| {
            let opacity = s.panel.preview.open.as_ref().unwrap().opacity;
            assert!(opacity > 0. && opacity < 1., "fading: {opacity}");
        });
        frame(&mut app, handle, leaving + FADE + Duration::from_millis(1));
        assert!(open(&mut app).is_none());
        assert!(popover::WITHDRAWN.with(|w| w.borrow().contains(&card)), "off the screen at once, not left to the system's fade");

        // Back on a tab and away before the delay: no card comes.
        hover(&mut app, &shell, Some("t1"), 620.);
        frame(&mut app, handle, leaving + Duration::from_secs(1));
        hover(&mut app, &shell, None, 0.);
        frame(&mut app, handle, leaving + Duration::from_millis(1100));
        app.executor().advance_clock(DELAY * 2);
        app.run_until_parked();
        frame(&mut app, handle, leaving + Duration::from_secs(2));
        assert!(open(&mut app).is_none());
        app.quit();
    }

    fn host(app: &mut TestAppContext, start: Instant) -> (gpui::WindowHandle<Host>, Entity<Shell>) {
        app.update(crate::app::init_test);
        let handle = app.add_window(|_, cx| {
            let shell = cx.new(|cx| {
                let mut s = Shell::new(Helper::ready_for_test(), cx);
                s.model = Some(model());
                s.current = Front::here("a").unwrap();
                s.workspace_revision = 1;
                s.workspace_receive(doc(), 1, None);
                s
            });
            Host { shell, now: start }
        });
        let shell = handle.update(app, |host, _, _| host.shell.clone()).unwrap();
        (handle, shell)
    }

    #[test]
    fn a_tab_whose_box_moves_under_the_pointer_keeps_its_delay_and_its_card() {
        let mut app = TestAppContext::single();
        let start = Instant::now();
        let (handle, shell) = host(&mut app, start);
        let open = |app: &mut TestAppContext| shell.read_with(app, |s, _| s.panel.preview.window());
        hover(&mut app, &shell, Some("t1"), 620.);
        frame(&mut app, handle, start);
        // Halfway through the delay the strip moves the tab a little, frame after frame: the
        // delay goes on, it does not start over each time.
        app.executor().advance_clock(DELAY / 2);
        for (i, x) in [622., 624., 626.].into_iter().enumerate() {
            hover(&mut app, &shell, Some("t1"), x);
            frame(&mut app, handle, start + DELAY / 2 + Duration::from_millis(16 * i as u64));
        }
        app.executor().advance_clock(DELAY / 2 + Duration::from_millis(1));
        app.run_until_parked();
        frame(&mut app, handle, start + DELAY + Duration::from_millis(1));
        assert!(open(&mut app).is_some(), "it came 300 ms after the pointer settled on the tab");
        // Under where the tab is now.
        shell.read_with(&app, |s, _| assert_eq!(s.panel.preview.open.as_ref().unwrap().at, (627., 44.)));
        // Moved by a fraction: the card stays where it goes.
        hover(&mut app, &shell, Some("t1"), 626.2);
        frame(&mut app, handle, start + DELAY + Duration::from_millis(17));
        shell.read_with(&app, |s, _| assert_eq!(s.panel.preview.x.to, 627.));
        app.quit();
    }

    #[test]
    fn no_card_while_a_layer_has_the_window_or_the_window_is_out_of_sight() {
        let mut app = TestAppContext::single();
        let start = Instant::now();
        let (handle, shell) = host(&mut app, start);
        let open = |app: &mut TestAppContext| shell.read_with(app, |s, _| s.panel.preview.window());
        for (i, hide) in [
            (|s: &mut Shell| s.overlay = Some(json!({ "kind": "palette" }))) as fn(&mut Shell),
            |s: &mut Shell| s.settings = Some("general".into()),
            |s: &mut Shell| s.sight = Some(false),
        ]
        .into_iter()
        .enumerate()
        {
            let at = start + Duration::from_secs(i as u64);
            shell.update(&mut app, |s, _| {
                s.overlay = None;
                s.settings = None;
                s.sight = None;
                hide(s);
            });
            hover(&mut app, &shell, Some("t1"), 620.);
            frame(&mut app, handle, at);
            app.executor().advance_clock(DELAY * 2);
            app.run_until_parked();
            frame(&mut app, handle, at + DELAY * 2);
            assert!(open(&mut app).is_none(), "case {i}: no card");
            hover(&mut app, &shell, None, 0.);
            frame(&mut app, handle, at + DELAY * 3);
        }
        app.quit();
    }

    #[test]
    fn closing_the_popovers_takes_the_card_and_it_comes_again_on_another_tab() {
        let mut app = TestAppContext::single();
        let start = Instant::now();
        let (handle, shell) = host(&mut app, start);
        let open = |app: &mut TestAppContext| shell.read_with(app, |s, _| s.panel.preview.window());
        hover(&mut app, &shell, Some("t1"), 620.);
        frame(&mut app, handle, start);
        app.executor().advance_clock(DELAY + Duration::from_millis(1));
        app.run_until_parked();
        frame(&mut app, handle, start + DELAY);
        let card = open(&mut app).expect("the card");
        // The window loses the focus, or its stage changes: gone at once.
        shell.update(&mut app, |s, cx| s.close_popovers(cx));
        assert!(open(&mut app).is_none());
        assert!(popover::WITHDRAWN.with(|w| w.borrow().contains(&card)));
        // Still on the same tab: it does not come back by itself.
        frame(&mut app, handle, start + DELAY * 2);
        app.executor().advance_clock(DELAY * 2);
        app.run_until_parked();
        frame(&mut app, handle, start + DELAY * 4);
        assert!(open(&mut app).is_none());
        // On another tab it does.
        hover(&mut app, &shell, Some("t2"), 780.);
        frame(&mut app, handle, start + DELAY * 5);
        app.executor().advance_clock(DELAY + Duration::from_millis(1));
        app.run_until_parked();
        frame(&mut app, handle, start + DELAY * 6);
        assert!(open(&mut app).is_some());
        app.quit();
    }

    #[test]
    fn a_tab_closed_under_the_pointer_takes_its_card_with_it() {
        let mut app = TestAppContext::single();
        app.update(crate::app::init_test);
        let start = Instant::now();
        let handle = app.add_window(|_, cx| {
            let shell = cx.new(|cx| {
                let mut s = Shell::new(Helper::ready_for_test(), cx);
                s.model = Some(model());
                s.current = Front::here("a").unwrap();
                s.workspace_revision = 1;
                s.workspace_receive(doc(), 1, None);
                s.panel.preview.shown = Some(Hovered { key: "t1".into(), rect: Rect { x: 620., y: 8., w: 150., h: 34. } });
                s.panel.preview.heard = s.panel.preview.shown.clone();
                s.panel.preview.hovered = s.panel.preview.shown.clone();
                s
            });
            Host { shell, now: start }
        });
        let shell = handle.update(&mut app, |host, _, _| host.shell.clone()).unwrap();
        frame(&mut app, handle, start);
        assert!(shell.read_with(&app, |s, _| s.panel.preview.window().is_some()));
        shell.update(&mut app, |s, _| {
            s.workspace_revision = 2;
            s.workspace_receive(serde_json::from_value(json!({ "tabs": [], "layouts": {} })).unwrap(), 2, None);
        });
        frame(&mut app, handle, start + Duration::from_millis(16));
        assert!(shell.read_with(&app, |s, _| s.panel.preview.window().is_none() && s.panel.preview.shown.is_none()));
        app.quit();
    }
}

/// The shell's sources name the pages of the helper's they ask for: the card's page is asked for
/// nowhere. Every line of every file but its comments, its tests too.
#[test]
fn no_page_of_the_helpers_draws_the_card() {
    let asked = crate::panel::asks_for_page(&format!("SurfaceQuery::{}", "Preview"));
    assert!(asked.is_empty(), "the card's page is asked for in {asked:?}");
}
