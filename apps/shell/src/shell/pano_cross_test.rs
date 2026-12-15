//! Crossings in the Panoramica with the native composer and timeline (docs/moveset.md): a chat
//! with a picture comes at once, a cold one waits `CROSS_WAIT` at most, measured out of sight,
//! and the size asked of a picture is the size it was taken at.
//!
//! The switches are process-wide `OnceLock`s: each test runs itself again in a process with
//! `CADREGA_NATIVE_COMPOSER=1` and `CADREGA_NATIVE_TIMELINE=1` (as composer/host/tests.rs does).
use super::*;
use crate::column::ColumnPlace;
use crate::motion::Rect;
use crate::timeline::pictures::{Book, CROSS_WAIT, Held};
use gpui::{IntoElement, Render};

struct Blank;
impl Render for Blank {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        gpui::div()
    }
}

/// Inside the process with both switches on: true. Outside it: runs `name` there, asserts it
/// passed, and returns false.
fn native(name: &str) -> bool {
    if std::env::var_os("CADREGA_TEST_PANO_CROSS").is_some() {
        assert!(crate::composer::host::enabled(), "the subprocess runs with the native composer");
        return true;
    }
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", &format!("shell::pano_cross_test::{name}"), "--nocapture", "--test-threads=1"])
        .env("CADREGA_TEST_PANO_CROSS", "1")
        .env("CADREGA_NATIVE_TIMELINE", "1")
        .env("CADREGA_NATIVE_COMPOSER", "1")
        .output()
        .unwrap();
    let out = String::from_utf8_lossy(&output.stdout);
    assert!(output.status.success() && out.contains("1 passed"), "{name}: {out} {}", String::from_utf8_lossy(&output.stderr));
    false
}

fn here(id: &str) -> Front {
    Front::here(id).unwrap()
}

fn key(id: &str) -> ChatKey {
    ChatKey::here(id).unwrap()
}

/// A shell in a test window, its Panoramica open and at rest, a book of pictures, `spaces` as
/// its bar's spaces and the first in front. Motion as it is with Reduce Motion off, whatever this
/// Mac's setting (with it on, a crossing holds for nothing, and that is checked apart).
fn open_shell(spaces: &[&str]) -> (gpui::TestAppContext, gpui::WindowHandle<Blank>, gpui::Entity<Shell>) {
    crate::motion::reduced_for_test(false);
    let mut app = gpui::TestAppContext::single();
    let window = app.add_window(|_, _| Blank);
    let (helper, _wire) = Helper::piped();
    let shell = app.new(|cx| Shell::new(helper, cx));
    let spaces: Vec<Front> = spaces.iter().map(|id| here(id)).collect();
    app.update(|cx| {
        shell.update(cx, |s, _| {
            assert!(s.column.on, "the native timeline is on");
            s.frame.width = 1280.;
            s.frame.height = 860.;
            s.frame.rail = false;
            s.frame.sidebar_open = false;
            s.pictures = Some(std::rc::Rc::new(std::cell::RefCell::new(Book::new(futures::channel::mpsc::unbounded().0))));
            s.current = spaces[0].clone();
            s.spaces = spaces;
            s.pano = Some(rested(Instant::now()));
        })
    });
    (app, window, shell)
}

fn rested(now: Instant) -> crate::pano::Pano {
    let mut pano = crate::pano::Pano::opening(now);
    pano.spring.x = 0.;
    pano.spring.v = 0.;
    pano
}

/// The chat's column at home, where the Panoramica takes its size from (`pano_timeline_size`).
fn home_of(s: &Shell, front: &Front) -> Rect {
    let (frame, _) = s.frame_for(front);
    let regions = frame.regions();
    regions.chat.or(regions.body).unwrap_or(regions.workspace)
}

/// One frame of the columns as the render lays them out (`place_column`, then the composers'
/// footers), each scaled to the Panoramica's windows (or at home: `scale` 1) at its opacity.
fn frame(s: &mut Shell, columns: &[(&Front, f32, f32)], window: &mut Window, cx: &mut Context<Shell>) {
    s.column.areas.clear();
    for (front, scale, opacity) in columns {
        let home = home_of(s, front);
        let place = ColumnPlace { scale: *scale, ..ColumnPlace::home(home, 0., *opacity) };
        s.place_column(std::ptr::null_mut(), front, place);
    }
    let _ = s.native_column_footers(window, cx);
}

fn held(size: (f32, f32)) -> Held {
    Held { picture: 1, screen: None, size }
}

// Two direct runs, a parent whose children still work, a newer unread ending and a draft.
// The parent has no run of its own. Selecting it used to send it behind the unread ending.
fn activity_model() -> Model {
    let mut model = Model::new("http://127.0.0.1:1", "t").unwrap();
    let row = |id: &str, time: u64, fields: serde_json::Value| {
        let mut v = json!({"id": id, "title": id, "cwd": "/p", "provider": "codex",
            "state": "completed", "updatedAt": time, "turnStartedAt": time});
        v.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
        serde_json::from_value(v).unwrap()
    };
    model.state.conversations = vec![
        row("a", 40, json!({"runId":"r1"})),
        row("b", 30, json!({"runId":"r2"})),
        row("parent", 10, json!({"outcome":1, "seen":1, "turnEndedAt":15})),
        row("done", 20, json!({"outcome":1, "seen":0, "turnEndedAt":25})),
        row("cold", 1, json!({})),
    ];
    model.state.conversations[2].chats_at_work = true;
    model
}

#[test]
fn a_parent_at_work_keeps_its_rank_when_selected() {
    let model = activity_model();
    for selected in ["done", "parent", "b", "a"] {
        assert_eq!(model.active_chats(selected), ["a", "b", "parent", "done"], "{selected}");
    }
}

#[test]
fn a_repaint_after_every_vertical_swipe_cannot_trap_the_walk() {
    if !native("a_repaint_after_every_vertical_swipe_cannot_trap_the_walk") { return }
    let (app, _window, shell) = open_shell(&["done"]);
    app.update(|cx| shell.update(cx, |s, cx| {
        s.model = Some(activity_model());
        s.drafts.push(Draft { id: "new:1".into(), directory: "/p".into() });
        s.refresh_order();
        let initial = s.spaces.clone();
        assert_eq!(initial, ["a", "b", "parent", "done", "new:1"].map(here));
        for (dir, want) in [(-1., "parent"), (-1., "b"), (-1., "a"), (-1., "a"),
            (1., "b"), (1., "parent"), (1., "done"), (1., "new:1"), (1., "new:1")] {
            s.record_drawn_spaces(s.spaces.clone());
            s.pano_go(dir, true, cx);
            assert_eq!(s.current, here(want), "row after repaint {:?}", s.spaces);
            if want == "b" {
                // Changing the catalogue's sort keys halfway must not change neighbours.
                s.model.as_mut().unwrap().state.conversations[0].turn_started_at = Some(2.);
                s.refresh_order();
            }
        }
        assert_eq!(s.spaces, initial);
    }));
}

#[test]
fn cold_visits_and_drafts_return_to_their_own_axis() {
    if !native("cold_visits_and_drafts_return_to_their_own_axis") { return }
    let (app, _window, shell) = open_shell(&["b"]);
    app.update(|cx| shell.update(cx, |s, cx| {
        s.model = Some(activity_model());
        s.refresh_order();
        for dir in [-1., 1.] {
            s.pano_preview(here("cold"), 1., false, cx);
            s.record_drawn_spaces(s.spaces.clone());
            s.pano_go(dir, true, cx);
            assert_eq!(s.current, here("b"));
            s.record_drawn_spaces(s.spaces.clone());
            s.new_space(cx);
            assert!(s.current.is_draft());
            // Before the first repaint the new draft already has a position.
            assert_eq!(s.drawn_spaces().last(), Some(&s.current));
            s.pano_go(dir, false, cx);
            assert_eq!(s.current, here("b"));
        }
    }));
}

#[test]
fn primary_and_plus_drafts_survive_steps_and_become_chats_in_place() {
    if !native("primary_and_plus_drafts_survive_steps_and_become_chats_in_place") { return }
    let (app, _window, shell) = open_shell(&["new"]);
    app.update(|cx| shell.update(cx, |s, cx| {
        s.model = Some(activity_model());
        s.refresh_order();
        s.record_drawn_spaces(s.spaces.clone());
        s.pano_go(-1., true, cx);
        assert_eq!(s.current, here("done"));
        s.record_drawn_spaces(s.spaces.clone());
        s.pano_go(1., true, cx);
        assert_eq!(s.current, Front::new_chat());
        s.new_space(cx);
        let plus = s.current.clone();
        assert_eq!(&s.spaces[4..], &[here("new"), plus.clone()]);
        // The catalogue can announce the chat before the composer confirms it.
        for (draft, chat) in [(here("new"), "sent"), (plus, "also-sent")] {
            let rows = &mut s.model.as_mut().unwrap().state.conversations;
            let mut arrived = rows[0].clone();
            arrived.id = chat.to_string();
            rows.push(arrived);
            s.refresh_order();
            s.record_drawn_spaces(s.spaces.clone());
            s.created(chat.into(), draft.local().map(str::to_owned), cx);
            assert!(!s.spaces.contains(&draft));
            assert_eq!(s.spaces.iter().filter(|f| **f == here(chat)).count(), 1);
            if chat == "sent" { assert!(s.current.is_draft(), "a late reply must not take focus"); }
        }
        assert_eq!(s.current, here("also-sent"));
        assert_eq!(&s.spaces[4..], &[here("sent"), here("also-sent")]);
    }));
}

#[test]
fn active_walk_skips_retired_chats_and_ignores_a_long_cold_tail() {
    if !native("active_walk_skips_retired_chats_and_ignores_a_long_cold_tail") { return }
    let (app, _window, shell) = open_shell(&["a"]);
    app.update(|cx| shell.update(cx, |s, cx| {
        let mut model = activity_model();
        for i in 0..512 {
            let mut row = model.state.conversations[4].clone();
            row.id = format!("cold-{i}");
            model.state.conversations.push(row);
        }
        s.model = Some(model);
        s.refresh_order();
        s.record_drawn_spaces(s.spaces.clone());
        s.model.as_mut().unwrap().state.conversations.retain(|c| c.id != "b");
        s.refresh_order();
        // Multiple gestures, no fresh frame yet. No retired or cold destinations.
        for (dir, want) in [(1., "parent"), (1., "done"), (1., "done"), (-1., "parent"), (-1., "a")] {
            s.pano_go(dir, true, cx);
            assert_eq!(s.current, here(want));
        }
        s.pano_preview(here("cold-499"), 1., false, cx);
        s.record_drawn_spaces(s.spaces.clone());
        assert_eq!(s.pano_neighbours().cloned().collect::<Vec<_>>(), [here("a")]);
        s.pano_go(-1., true, cx);
        assert_eq!(s.current, here("a"));
        // A front absent from the sidebar has no left neighbour at the cold end.
        s.pano_preview(here("unlisted"), 1., false, cx);
        assert!(!s.order.contains(&key("unlisted")));
        s.pano_go(-1., false, cx);
        assert_eq!(s.current, here("a"));
    }));
}

#[test]
fn an_overflowing_bar_respects_the_axis_until_the_next_touch() {
    if !native("an_overflowing_bar_respects_the_axis_until_the_next_touch") { return }
    use gpui::TouchPhase::{Started, Moved, Ended};
    let (app, _window, shell) = open_shell(&["a", "b", "c"]);
    app.update(|cx| shell.update(cx, |s, cx| {
        let mut swipe = |touch_phase, dx, dy| {
            let event = ScrollWheelEvent { touch_phase, delta: ScrollDelta::Pixels(gpui::point(px(dx), px(dy))), ..Default::default() };
            let bar = s.pano_bar_delta(&event);
            if bar.is_none() { s.pano_wheel(touch_phase, dx, dy, false, cx); }
            (bar, s.current.clone())
        };
        assert_eq!(swipe(Started, 3., -15.), (None, here("a")));
        assert_eq!(swipe(Moved, 36., -10.), (None, here("a")));
        assert_eq!(swipe(Moved, 1., -50.), (None, here("b")));
        assert_eq!(swipe(Ended, 0., -90.), (None, here("b")));
        assert_eq!(swipe(Started, 24., -1.), (Some(24.), here("b")));
        assert_eq!(swipe(Ended, 2., -80.), (Some(2.), here("b")));
        assert_eq!(swipe(Moved, 1., -70.), (Some(1.), here("b")));
        assert_eq!(swipe(Started, 2., -75.), (None, here("c")));
    }));
}

#[test]
fn the_sliding_card_keeps_a_live_passive_composer_without_a_cached_picture() {
    if !native("the_sliding_card_keeps_a_live_passive_composer_without_a_cached_picture") { return }
    let (mut app, window, shell) = open_shell(&["a"]);
    window.update(&mut app, |_, w, cx| shell.update(cx, |s, cx| {
        let rect = Rect { x: 140., y: 680., w: 680., h: 120. };
        let card = ColumnPlace { card: true, floating: true, ground: false, ..ColumnPlace::home(rect, 0., 1.) };
        s.place_column(std::ptr::null_mut(), &here("a"), card);
        assert_eq!(s.native_column_footers(w, cx).len(), 1);
        assert!(s.composer.captures.is_empty(), "the sliding card must not wait for a grid picture");
        assert!(s.composer.hits.is_empty(), "the Panoramica owns the pointer during the transition");
        assert!(s.floating.foot["chat:a"] > 0.);
    })).unwrap();
}

#[test]
fn entering_the_grid_dismisses_suggestions_even_without_an_address_row() {
    if !native("entering_the_grid_dismisses_suggestions_even_without_an_address_row") { return }
    let (mut app, window, shell) = open_shell(&["a"]);
    window.update(&mut app, |_, w, cx| shell.update(cx, |s, cx| {
        s.pano = None;
        s.popovers_stage(w, cx);
        let list = &mut s.panel.browser.omni;
        list.edited("example", true);
        list.asked = 1;
        list.answered(1, ".test".into(), vec![crate::panel::omnibox::OmniRow::Search {
            query: "example".into(), marks: vec![], past: false,
        }]);
        s.popovers_stage(w, cx);
        assert!(s.panel.browser.omni.open);
        s.pano = Some(rested(Instant::now()));
        s.popovers_stage(w, cx);
        let list = &s.panel.browser.omni;
        assert!(!list.open && list.rows.is_empty() && list.completion.is_empty());
        assert!(!list.accepts(1));
    })).unwrap();
}

#[test]
fn side_windows_are_under_the_next_panel_even_with_a_shared_tab() {
    if !native("side_windows_are_under_the_next_panel_even_with_a_shared_tab") { return }
    let (mut app, window, shell) = open_shell(&["a", "b"]);
    window.update(&mut app, |_, w, cx| shell.update(cx, |s, cx| {
        let body = Rect { x: 0., y: 0., w: 400., h: 700. };
        for owner in ["a", "b"] {
            s.side.pictures.windows.push(crate::side_pictures::SideWindow {
                owner: here(owner), chat: "shared".into(), body, rect: body, scale: 1., opacity: 0.7,
            });
        }
        let mut timelines = Vec::new();
        let (ground, over) = s.side_frame(std::ptr::null_mut(), &mut timelines, w, cx);
        assert!(ground.is_empty() && over.is_empty());
        let timeline = timelines.into_iter().map(|(owner, _)| {
            let label = if owner == Some(here("a")) { "old child" } else { "new child" };
            (owner, label)
        }).collect();
        let parts = layers::Parts { ground: vec![], timeline, footer: vec![], side_ground: vec![], side_over: vec![], diff: None };
        let stack = layers::in_pano(&[here("a"), here("b")], vec![vec!["old"], vec!["new"]], parts, vec![]);
        let split = stack.iter().position(|v| *v == "new").unwrap();
        assert!(split > 1 && split + 1 < stack.len());
        assert!(stack[1..split].iter().all(|v| *v == "old child"));
        assert!(stack[split + 1..].iter().all(|v| *v == "new child"));
    })).unwrap();
}

/// T-A1: a cold chat crossing in waits out of sight, and is laid out and measured meanwhile:
/// on 1fb50a1df its column at opacity 0 was never measured, and nothing let the hold go.
#[test]
fn a_held_front_is_measured_out_of_sight() {
    if !native("a_held_front_is_measured_out_of_sight") {
        return;
    }
    let (mut app, window, shell) = open_shell(&["a", "b"]);
    window
        .update(&mut app, |_, w, cx| {
            shell.update(cx, |s, cx| {
                let (a, b) = (here("a"), here("b"));
                frame(s, &[(&a, 0.7, 1.)], w, cx);
                s.pano_go_to(b.clone(), 1., true, cx);
                assert!(s.pano_crossing_held(), "a chat with no picture waits");
                // The crossing's first frame: the chat going whole, the one coming at 0.
                frame(s, &[(&a, 0.7, 1.), (&b, 0.7, 0.)], w, cx);
                assert!(s.composer.measured(&b), "measured out of sight");
                assert!(s.column_ready(&b));
                assert!(s.composer.footer_height(&b).is_some_and(|h| h > 0.));
                // Its timeline is left above the footer it measured, whatever its opacity.
                let area = s.column.areas.iter().find(|x| x.conversation == b).unwrap();
                assert!(area.home_timeline.h < area.home_column.h);
                // A chat that is not in front stays out of it at opacity 0: no composer of its own.
                let c = here("c");
                frame(s, &[(&a, 0.7, 1.), (&b, 0.7, 0.), (&c, 0.7, 0.)], w, cx);
                assert!(!s.composer.measured(&c));
            })
        })
        .unwrap();
}

/// T-A2: a chat with a picture, of whatever size, crosses at once: on 1fb50a1df it waited the
/// whole 300 ms (the size asked had no footer, so no picture ever fitted).
#[test]
fn a_pictured_chat_crosses_at_once() {
    if !native("a_pictured_chat_crosses_at_once") {
        return;
    }
    let (mut app, window, shell) = open_shell(&["a", "b"]);
    window
        .update(&mut app, |_, w, cx| {
            shell.update(cx, |s, cx| {
                let (a, b) = (here("a"), here("b"));
                frame(s, &[(&a, 0.7, 1.)], w, cx);
                s.pictures.as_ref().unwrap().borrow_mut().chats.entry(key("b")).or_default().held = Some(held((640., 480.)));
                s.pano_go_to(b.clone(), 1., true, cx);
                let now = Instant::now();
                let pano = s.pano.as_ref().unwrap();
                assert!(pano.cross.as_ref().is_some_and(|c| c.hold.is_none()), "no hold");
                assert!(!s.pano_holding(now));
                let step = s.pano.as_mut().unwrap().step(now + Duration::from_millis(8)).cross.unwrap();
                assert!(step.coming > 0. && step.c < 1., "in motion from its first frame: {} {}", step.coming, step.c);
                assert_eq!(step.from, a);
            })
        })
        .unwrap();
}

/// T-A3: a cold chat waits `CROSS_WAIT` at most (300 ms on 1fb50a1df), and goes on the moment it
/// has a picture, whether it fits the size asked or not.
#[test]
fn a_cold_chat_waits_at_most_cross_wait_and_goes_on_when_pictured() {
    if !native("a_cold_chat_waits_at_most_cross_wait_and_goes_on_when_pictured") {
        return;
    }
    let (mut app, window, shell) = open_shell(&["a", "b", "c"]);
    window
        .update(&mut app, |_, w, cx| {
            shell.update(cx, |s, cx| {
                let (a, b, c) = (here("a"), here("b"), here("c"));
                frame(s, &[(&a, 0.7, 1.)], w, cx);
                let before = Instant::now();
                s.pano_go_to(b.clone(), 1., true, cx);
                let deadline = s.pano.as_ref().unwrap().cross.as_ref().unwrap().hold.unwrap();
                assert!(deadline <= Instant::now() + CROSS_WAIT && deadline >= before + CROSS_WAIT, "held {:?}", deadline - before);
                frame(s, &[(&a, 0.7, 1.), (&b, 0.7, 0.)], w, cx);
                // Still without a picture: held.
                s.pano_release(Instant::now());
                assert!(s.pano_holding(Instant::now()));
                // Its picture in the book: let go.
                let size = s.pano_timeline_size(&b);
                s.pictures.as_ref().unwrap().borrow_mut().chats.entry(key("b")).or_default().held = Some(held(size));
                s.pano_release(Instant::now());
                assert!(!s.pano_holding(Instant::now()));
                // Variant: the picture that arrives is of another size; it lets go all the same.
                s.pano_go_to(c.clone(), 1., true, cx);
                assert!(s.pano_holding(Instant::now()));
                s.pictures.as_ref().unwrap().borrow_mut().chats.entry(key("c")).or_default().held = Some(held((size.0 - 40., size.1 - 40.)));
                s.pano_picture_arrived(Instant::now());
                assert!(!s.pano_holding(Instant::now()));
                // Past `CROSS_WAIT` the crossing goes on by itself.
                s.pano_go_to(here("d"), 1., true, cx);
                let pano = s.pano.as_mut().unwrap();
                let later = Instant::now() + CROSS_WAIT + Duration::from_millis(1);
                assert!(!pano.holding(later));
                assert!(pano.step(later).cross.is_some_and(|c| c.coming > 0.));
            })
        })
        .unwrap();
}

/// T-A4: the size the Panoramica asks of a chat's picture is its timeline's at home, above the
/// native composer: on 1fb50a1df it asked the whole column, no picture fitted, and every
/// opening waited 300 ms.
#[test]
fn the_panoramica_asks_the_size_the_picture_has() {
    if !native("the_panoramica_asks_the_size_the_picture_has") {
        return;
    }
    let (mut app, window, shell) = open_shell(&["a"]);
    window
        .update(&mut app, |_, w, cx| {
            shell.update(cx, |s, cx| {
                let a = here("a");
                s.pano = None;
                // A frame at home: the chat live, its composer laid out under its timeline.
                frame(s, &[(&a, 1., 1.)], w, cx);
                let home = s.column.areas.iter().find(|x| x.conversation == a).unwrap().home_timeline;
                let asked = s.pano_timeline_size(&a);
                assert!((asked.0 - home.w).abs() <= 2. && (asked.1 - home.h).abs() <= 2., "asked {asked:?}, the picture is taken at {}×{}", home.w, home.h);
                assert!(home.h < home_of(s, &a).h, "the footer is off the timeline");
                // A picture of that size: the Panoramica opens at once.
                s.pictures.as_ref().unwrap().borrow_mut().chats.entry(key("a")).or_default().held = Some(held((home.w, home.h)));
                assert!(!s.timeline_waits(&a));
                s.pano_open(cx);
                assert!(s.pano.as_ref().is_some_and(|p| p.hold.is_none()), "the opening does not wait");
            })
        })
        .unwrap();
}

/// Each chat of a crossing is drawn whole (shell/layers.rs): its column's ground and its composer
/// are told to the render as that chat's, a started chat's and the new chat's alike, at home
/// (a switch) and in the Panoramica; between two new chats' pages (`pano::twins`) the chat going
/// draws no composer, and the one composer drawn is the chat coming's.
#[test]
fn a_crossing_draws_each_chat_whole_and_twins_once() {
    if !native("a_crossing_draws_each_chat_whole_and_twins_once") {
        return;
    }
    let (mut app, window, shell) = open_shell(&["verifica", "new", "new:1"]);
    window
        .update(&mut app, |_, w, cx| {
            shell.update(cx, |s, cx| {
                let (started, new, twin) = (here("verifica"), here("new"), here("new:1"));
                let tags = |v: &[(Option<Front>, gpui::AnyElement)]| v.iter().map(|(f, _)| f.clone()).collect::<Vec<_>>();
                for (scale, opacity) in [(1., 0.6), (0.7, 0.6)] {
                    for (from, to) in [(&started, &new), (&new, &started)] {
                        s.column.areas.clear();
                        for (front, opacity) in [(from, 1. - opacity * opacity), (to, opacity)] {
                            let place = ColumnPlace { scale, ..ColumnPlace::home(home_of(s, front), 0., opacity) };
                            s.place_column(std::ptr::null_mut(), front, place);
                        }
                        let footers = s.native_column_footers_by_chat(w, cx);
                        assert_eq!(tags(&footers), [Some(from.clone()), Some(to.clone())], "composers {from} → {to} at {scale}");
                        let grounds = s.column_grounds(cx);
                        assert_eq!(tags(&grounds), [Some(from.clone()), Some(to.clone())], "grounds {from} → {to} at {scale}");
                    }
                }
                // Two new chats' pages: the going one whole out of sight from the first frame.
                s.current = new.clone();
                s.pano_go_to(twin.clone(), 1., false, cx);
                s.current = twin.clone();
                let (coming, leaving) = s.pano.as_ref().unwrap().cross.as_ref().unwrap().opacities(Instant::now());
                assert_eq!((coming, leaving), (1., 0.), "twins never fade");
                s.column.areas.clear();
                for (front, opacity) in [(&new, leaving), (&twin, coming)] {
                    let place = ColumnPlace { scale: 0.7, ..ColumnPlace::home(home_of(s, front), 0., opacity) };
                    s.place_column(std::ptr::null_mut(), front, place);
                }
                let footers = s.native_column_footers_by_chat(w, cx);
                assert_eq!(tags(&footers), [Some(twin.clone())], "one composer, the chat coming's");
                let chats = crate::shell::layers::crossing(vec![new.clone(), twin.clone()]);
                let grounds = s.column_grounds(cx);
                let parts = crate::shell::layers::Parts { ground: grounds, timeline: Vec::new(), footer: footers, side_ground: Vec::new(), side_over: Vec::new(), diff: None };
                assert_eq!(crate::shell::layers::in_pano(&chats, vec![Vec::new(), Vec::new()], parts, Vec::new()).len(), 3, "two columns, one composer");
            })
        })
        .unwrap();
}
