//! The Bots' faces frame by frame through the real `Sidebar::render`, «Per computer» (a part for
//! each Computer, each with its own Bots): a Projects↔Activity slide and both passages between
//! the sidebar and the rail. Each frame says which faces it drew where they may move (the faces
//! page's keys) and where the faces' places were written; a Bot is live in one place at a time,
//! never also in flight, and what a slide takes away writes no place.
use super::*;
use crate::chrome_motion::State;
use crate::helper::Helper;
use cadrega_core_client::BotsPlace;
use serde_json::json;
use std::time::Duration;

const MINI: &str = "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCA";
const NOW: f64 = 1_795_874_400_000.;

fn bot(id: &str, name: &str, shape: &str, minutes: f64) -> serde_json::Value {
    json!({ "id": id, "title": name, "cwd": format!("/b/{id}"), "provider": "claude", "state": "completed", "updatedAt": NOW - minutes * 60_000.,
        "createdAt": NOW - 86_400_000., "outcome": 1, "seen": 1, "readAt": NOW, "projectless": true,
        "bot": { "name": name, "label": "", "description": "", "shape": shape, "color": "blue", "photo": "", "display": "final" } })
}

/// This Mac's Bots `a` (pinned: a tile) and `b` (a row), a chat, and the Mac mini's Bot `p`
/// (pinned there), the Bots in `place`, «Per computer» or not, the list in `view`.
fn window(place: &str, by_computer: bool, view: &str) -> (gpui::TestAppContext, gpui::WindowHandle<Shell>) {
    let mut cx = gpui::TestAppContext::single();
    cx.update(crate::app::init_test);
    let mut paired = bot("p", "Pumpkin", "pumpkin", 4.);
    paired["pinned"] = json!(true);
    paired["waiting"] = json!(false);
    let status = json!({ "reach": { "state": "reachable" }, "access": { "state": "ok" }, "version": { "state": "same", "here": "1" } });
    let fixture = json!({
        "now": NOW,
        "bootstrap": { "conversations": [bot("a", "Cleaner", "squint", 1.), bot("b", "Release", "wedge", 2.),
            { "id": "c", "title": "Una chat", "cwd": "/w", "provider": "claude", "state": "completed", "updatedAt": NOW - 180_000., "outcome": 1, "seen": 1 }],
            "approvals": [], "providers": [], "defaultCwd": "/w" },
        "broker": [
            { "type": "computers", "list": [{ "computer": MINI, "name": "Mac mini", "incarnation": "1:2:3", "status": status, "seenAt": NOW, "machine": "desktop" }] },
            { "type": "catalog", "computer": MINI, "incarnation": "1:2:3", "generation": { "start": "00112233aabbccdd", "n": 1 }, "live": true, "seenAt": NOW, "total": 1, "rows": [paired] }
        ],
        "sidebar": { "view": { "groupBy": view, "byComputer": by_computer }, "pinned": ["a"], "bots": place, "width": 400 }
    });
    let handle = cx.add_window(|_, cx| {
        let mut shell = Shell::new(Helper::none().0, cx);
        shell.load_fixture(serde_json::from_value(fixture).unwrap());
        shell
    });
    (cx, handle)
}

/// One frame, `ms` of real time after the last (the slide and the chrome run on the clock): the
/// faces it drew where they may move, and the faces in flight.
fn frame(cx: &mut gpui::TestAppContext, handle: gpui::WindowHandle<Shell>, ms: u64) -> (Vec<String>, Vec<String>) {
    std::thread::sleep(Duration::from_millis(ms));
    crate::faces::TOLD.with(|t| t.borrow_mut().clear());
    handle.update(cx, |_, window, _| window.refresh()).unwrap();
    cx.simulate_display_frame(handle.into());
    cx.run_until_parked();
    let told = crate::faces::TOLD.with(|t| t.borrow().last().cloned().unwrap_or_default());
    let flying = handle.update(cx, |shell, _, _| shell.chrome_now.as_ref().map(|n| n.faces.iter().map(|f| f.id.clone()).collect()).unwrap_or_default()).unwrap();
    (told, flying)
}

fn settle(cx: &mut gpui::TestAppContext, handle: gpui::WindowHandle<Shell>) -> Vec<String> {
    let mut told = Vec::new();
    for _ in 0..6 {
        told = frame(cx, handle, 16).0;
    }
    told
}

/// Each of this Mac's Bots once among a frame's live faces, and none that a flight carries.
fn once_and_not_aloft(told: &[String], flying: &[String], what: &str) {
    for id in ["a", "b"] {
        let live: Vec<&String> = told.iter().filter(|k| k.rsplit(':').next() == Some(id)).collect();
        if flying.iter().any(|f| f == id) {
            assert!(live.is_empty(), "{what}: {id} in flight and live at {live:?}");
        } else {
            assert!(live.len() <= 1, "{what}: {id} live {} times: {live:?}", live.len());
        }
    }
}

#[test]
fn reduce_motion_lands_the_sidebar_and_rail_in_the_first_frame() {
    // A child process owns the process-wide preference for this check.
    if crate::switches::reduce_motion() != Some("1") {
        let result = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "sidebar::bot_frames_test::reduce_motion_lands_the_sidebar_and_rail_in_the_first_frame"])
            .env("CADREGA_REDUCE_MOTION", "1")
            .output().unwrap();
        let out = String::from_utf8_lossy(&result.stdout);
        assert!(result.status.success() && out.contains("1 passed"), "{out} {}", String::from_utf8_lossy(&result.stderr));
        return;
    }
    let (mut cx, handle) = window("sidebar", true, "project");
    frame(&mut cx, handle, 0);
    // Exercise the same frame step as Render, without retitling AppKit's
    // main menu (the GPUI test window has none).
    handle.update(&mut cx, |shell, window, cx| {
        assert!(shell.chrome_motion.state.is_some());
        for (open, rail, x) in [(false, false, 0.), (true, false, 400.), (true, true, 400. + crate::layout::RAIL)] {
            shell.frame.sidebar_open = open;
            shell.frame.rail = rail;
            shell.step_chrome(window, cx);
            assert!(shell.frame.chrome.is_none() && shell.chrome_now.is_none());
            assert!(!shell.chrome_motion.moving());
            assert_eq!(shell.main_clip().x, x);
        }
    }).unwrap();
    cx.quit();
}

#[test]
fn a_slide_per_computer_draws_each_bots_face_live_once_and_its_places_from_the_list_coming_in() {
    // A slide drawn from Projects to Projects: both lists of the real slide, without Activity's
    // (whose rows paint through flip.rs `with_element_offset`, which GPUI's debug build refuses).
    let (mut cx, handle) = window("sidebar", true, "project");
    let rest = settle(&mut cx, handle);
    assert_eq!(rest.iter().filter(|k| k.starts_with("tile:") || k.starts_with("row:")).count(), 2, "{rest:?}");
    let at_rest = handle.update(&mut cx, |shell, _, _| shell.sidebar.placed.borrow().get("face:tile:a").map(|b| f32::from(b.origin.x))).unwrap().expect("the tile drawn");
    handle.update(&mut cx, |shell, _, _| shell.sidebar.slide = Some(Slide { from: crate::sidebar::later::Shown { group_by: SidebarGroupBy::Project, later: false }, dir: 1., from_p: 0., at: Instant::now() })).unwrap();
    // Frame after frame until the slide is over, however slowly they come (a loaded machine).
    let mut slid = 0;
    for k in 0..400 {
        if handle.update(&mut cx, |shell, _, _| shell.sidebar.slide.is_none()).unwrap() {
            break;
        }
        let (told, flying) = frame(&mut cx, handle, 1);
        once_and_not_aloft(&told, &flying, &format!("slide frame {k}"));
        let (dir, x) = handle.update(&mut cx, |shell, _, _| (shell.sidebar.slide.as_ref().map(|s| s.dir), shell.sidebar.placed.borrow().get("face:tile:a").map(|b| f32::from(b.origin.x)))).unwrap();
        let (Some(dir), Some(x)) = (dir, x) else { continue };
        // The list coming in is off by `dir` until it is home; the one going, the other way.
        if (x - at_rest).abs() > 1. {
            assert_eq!((x - at_rest).signum(), dir.signum(), "slide frame {k}: the tile's place is the list going's ({x} against {at_rest} at rest)");
            slid += 1;
        }
    }
    assert!(slid > 0, "the slide was seen");
    cx.quit();
}

#[test]
fn a_passage_per_computer_has_no_bot_live_where_it_lands_while_its_flight_is_on_the_way() {
    for (from, to, back) in [("rail", BotsPlace::Sidebar, None), ("sidebar", BotsPlace::Rail, None), ("sidebar", BotsPlace::Rail, Some(BotsPlace::Sidebar))] {
        let (mut cx, handle) = window(from, true, "project");
        settle(&mut cx, handle);
        handle.update(&mut cx, |shell, _, cx| arrange(shell, SidebarOp::SetBots { bots: to }, cx)).unwrap();
        let start = Instant::now();
        let (mut aloft, mut turned) = (0, back.is_none());
        // Frame after frame until the flights are over (a turn back 120 ms in), however slowly they come.
        for k in 0..400 {
            if let Some(back) = back.filter(|_| !turned && start.elapsed() >= Duration::from_millis(120)) {
                handle.update(&mut cx, |shell, _, cx| arrange(shell, SidebarOp::SetBots { bots: back }, cx)).unwrap();
                turned = true;
            }
            let (told, flying) = frame(&mut cx, handle, 4);
            once_and_not_aloft(&told, &flying, &format!("{from} → {to:?} (back {back:?}), frame {k}"));
            aloft += usize::from(!flying.is_empty());
            if turned && flying.is_empty() && aloft > 0 {
                break;
            }
        }
        assert!(aloft > 0 && turned, "{from} → {to:?}: the flights were seen");
        // Landed: each live once where it rests.
        let rest = settle(&mut cx, handle);
        let place = if back.unwrap_or(to) == BotsPlace::Rail { "rail:" } else { "" };
        for id in ["a", "b"] {
            assert_eq!(rest.iter().filter(|k| k.rsplit(':').next() == Some(id) && k.starts_with(place)).count(), 1, "{from} → {to:?}: {rest:?}");
        }
        cx.quit();
    }
}

#[test]
fn the_one_sections_box_is_never_kept_for_a_layout_without_it() {
    let (mut cx, handle) = window("sidebar", false, "project");
    settle(&mut cx, handle);
    let single = handle.update(&mut cx, |shell, _, _| shell.sidebar.measure.section).unwrap();
    assert!(single.is_some_and(|s| s.h > 0.), "the one section measured: {single:?}");
    let list = |cx: &mut gpui::TestAppContext| handle.update(cx, |shell, _, _| shell.chrome_places(State { rail: false, collapsed: false }).get("list").map(|l| l[1])).unwrap().unwrap();
    let with_section = list(&mut cx);
    // «Per computer» from here: no one section, nothing of its box left for the flights, the
    // fading text or the list's way.
    handle.update(&mut cx, |shell, _, cx| arrange(shell, SidebarOp::SetView { view: ViewPatch { by_computer: Some(true), ..Default::default() } }, cx)).unwrap();
    settle(&mut cx, handle);
    assert_eq!(handle.update(&mut cx, |shell, _, _| shell.sidebar.measure.section).unwrap(), None);
    let grouped = list(&mut cx);
    assert!((with_section - grouped - single.unwrap().h).abs() < 0.5, "the list's top in the sidebar layout: {with_section} with the section, {grouped} without");
    // Changed while in the rail (the sidebar layout not drawn): the list's way does not count a
    // section the next sidebar layout will not have.
    let (mut cx2, handle2) = window("rail", false, "project");
    settle(&mut cx2, handle2);
    handle2.update(&mut cx2, |shell, _, cx| arrange(shell, SidebarOp::SetView { view: ViewPatch { by_computer: Some(true), ..Default::default() } }, cx)).unwrap();
    settle(&mut cx2, handle2);
    let in_rail = handle2.update(&mut cx2, |shell, _, _| shell.chrome_places(State { rail: false, collapsed: false }).get("list").map(|l| l[1])).unwrap().unwrap();
    assert!((in_rail - grouped).abs() < 0.5, "{in_rail} against {grouped}");
    cx.quit();
    cx2.quit();
}

/// Artefatti (v3) has no row under New Chat nor a square in the Bots' rail, as laid out: in the
/// sidebar layout the list begins right under the New Chat row, and nothing of Artefatti is
/// placed; in the rail layout the rail lays out Immagini, the arrow and Settings, and the Bots
/// have the room over Immagini.
#[test]
fn artefatti_has_no_row_in_the_sidebar_nor_a_square_in_the_rail_as_laid_out() {
    let (mut cx, handle) = window("sidebar", false, "project");
    settle(&mut cx, handle);
    handle
        .update(&mut cx, |shell, _, _| {
            let placed = shell.sidebar.placed.borrow();
            let new_chat = placed.get("sb-new-chat").copied().expect("New Chat laid out");
            let list = shell.sidebar.measure.list[0].expect("the list laid out");
            assert!((list.0 - f32::from(new_chat.origin.y + new_chat.size.height)).abs() < 0.5, "the list right under New Chat: {list:?} against {new_chat:?}");
            assert!(!placed.keys().any(|k| k.starts_with("sb-") && k.contains("artifacts")), "nothing of Artefatti placed in the sidebar");
            assert!(placed.contains_key("hd-artifacts"), "Artefatti is the header's to open");
        })
        .unwrap();
    let (mut cx2, handle2) = window("rail", false, "project");
    settle(&mut cx2, handle2);
    handle2
        .update(&mut cx2, |shell, _, _| {
            let placed = shell.sidebar.placed.borrow();
            for key in ["tip:rail-images", "tip:rail-move", "tip:rail-settings", "tip:rail-add"] {
                assert!(placed.contains_key(key), "{key} laid out");
            }
            assert!(!placed.keys().any(|k| (k.starts_with("rail") || k.starts_with("tip:rail")) && k.contains("artifacts")), "no Artefatti square in the rail");
            // The last Bot's square ends above Immagini's, a pitch over the arrow, with room to spare.
            let images = placed["tip:rail-images"];
            let add = placed["tip:rail-add"];
            assert!(f32::from(add.origin.y + add.size.height) <= f32::from(images.origin.y));
        })
        .unwrap();
    cx.quit();
    cx2.quit();
}
