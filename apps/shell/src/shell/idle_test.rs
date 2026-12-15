use super::*;

/// Real root, fake GPUI platform, no helper, socket or native window. A forced draw
/// proves the counter is attached before we advance past the shell's one-shot wakes.
#[test]
fn settled_shell_requests_no_frames_or_periodic_repaints() {
    settled_shell(false);
}

/// The same with the native deck of the agents' pages on (the app's default since PR 3): a deck
/// with nothing to show asks for no frame either.
#[test]
fn settled_shell_with_the_native_deck_requests_no_frames() {
    crate::pip::FORCED.with(|f| f.set(Some(true)));
    settled_shell(true);
    crate::pip::FORCED.with(|f| f.set(None));
}

fn settled_shell(native_pip: bool) {
    assert_eq!(crate::pip::enabled(), native_pip);
    let mut cx = gpui::TestAppContext::single();
    cx.update(crate::app::init_test);
    let handle = cx.add_window(|window, cx| {
        gpui::frame_probe::start(gpui::Window::window_handle(window).window_id(), cx.entity_id());
        let mut shell = Shell::new(Helper::none().0, cx);
        let fixture = serde_json::from_value(json!({
            "bootstrap": { "conversations": [
                {"id":"done","title":"Ended","cwd":"/test","provider":"demo","state":"completed","updatedAt":10},
                {"id":"failed","title":"Failed","cwd":"/test","provider":"demo","state":"failed","updatedAt":8}
            ], "approvals":[], "providers":[], "defaultCwd":"/test" }
        })).unwrap();
        shell.load_fixture(fixture);
        shell
    });
    handle.update(&mut cx, |_, window, _| window.on_next_frame(|window, _| window.refresh())).unwrap();
    let step = |cx: &mut gpui::TestAppContext, time| {
        cx.executor().advance_clock(time);
        cx.simulate_display_frame(handle.into());
        cx.run_until_parked();
    };
    for _ in 0..12 {
        step(&mut cx, Duration::from_secs(2));
    }
    let warm = gpui::frame_probe::take().unwrap();
    for expected in ["next-frame", "refresh", "draw", "tick"] {
        assert!(warm.iter().any(|(kind, _, n)| *kind == expected && *n > 0), "{expected}: {warm:?}");
    }
    for _ in 0..120 {
        step(&mut cx, Duration::from_secs(1));
    }
    let counts = gpui::frame_probe::take().unwrap();
    assert_eq!(counts.iter().map(|(event, _, n)| (*event, *n)).collect::<Vec<_>>(), [("tick", 120)], "{counts:?}");
    cx.quit();
}

/// After a scroll the display keeps its high rate until `quick_until` (600 ms), as before, but
/// no GPUI frame is drawn to hold it: one wake at its end lets it go (it was ~72 frames a
/// motion at 120 Hz). An end moved on without a frame is followed by the same wake, armed again.
#[test]
fn after_a_scroll_the_high_rate_is_held_with_no_frames_and_let_go_by_one_wake() {
    let mut cx = gpui::TestAppContext::single();
    cx.update(crate::app::init_test);
    let handle = cx.add_window(|window, cx| {
        gpui::frame_probe::start(gpui::Window::window_handle(window).window_id(), cx.entity_id());
        let mut shell = Shell::new(Helper::none().0, cx);
        shell.load_fixture(serde_json::from_value(json!({
            "bootstrap": { "conversations": [
                {"id":"done","title":"Ended","cwd":"/test","provider":"demo","state":"completed","updatedAt":10}
            ], "approvals":[], "providers":[], "defaultCwd":"/test" }
        })).unwrap());
        shell
    });
    handle.update(&mut cx, |_, window, _| window.on_next_frame(|window, _| window.refresh())).unwrap();
    let step = |cx: &mut gpui::TestAppContext, time| {
        cx.executor().advance_clock(time);
        cx.simulate_display_frame(handle.into());
        cx.run_until_parked();
    };
    for _ in 0..12 {
        step(&mut cx, Duration::from_secs(2));
    }
    gpui::frame_probe::take();
    let state = |cx: &mut gpui::TestAppContext| handle.update(cx, |s, _, _| (s.quick_on, s.quick_until.is_some(), s.quick_wake.is_some())).unwrap();
    assert_eq!(state(&mut cx), (false, false, false), "settled: the display's own rate");

    // Two fingers end a scroll; the window draws what it moved, once.
    handle.update(&mut cx, |s, _, cx| {
        let wheel = ScrollWheelEvent {
            position: point(px(400.), px(300.)),
            delta: ScrollDelta::Pixels(point(px(0.), px(-24.))),
            touch_phase: gpui::TouchPhase::Ended,
            ..Default::default()
        };
        s.wheel(&wheel, cx);
        cx.notify();
    }).unwrap();
    step(&mut cx, Duration::from_millis(8));
    let drawn = gpui::frame_probe::take().unwrap();
    assert_eq!(drawn.iter().filter(|(kind, _, _)| *kind == "draw").map(|(_, _, n)| n).sum::<u64>(), 1, "{drawn:?}");
    assert!(drawn.iter().all(|(kind, _, _)| *kind != "animation-frame"), "no frame asked only to keep the rate: {drawn:?}");
    assert_eq!(state(&mut cx), (true, true, true), "the high rate held, its end armed");

    // 560 ms of the display's frames: the rate held, and nothing drawn or asked for.
    for _ in 0..70 {
        step(&mut cx, Duration::from_millis(8));
    }
    let tail = gpui::frame_probe::take().unwrap();
    assert_eq!(tail.iter().map(|(kind, _, n)| (*kind, *n)).collect::<Vec<_>>(), [("tick", 70)], "{tail:?}");
    assert_eq!(state(&mut cx), (true, true, true));

    // Past its end, one wake lets it go: no frame, no notification.
    for _ in 0..10 {
        step(&mut cx, Duration::from_millis(8));
    }
    let end = gpui::frame_probe::take().unwrap();
    assert_eq!(end.iter().map(|(kind, _, n)| (*kind, *n)).collect::<Vec<_>>(), [("tick", 10)], "{end:?}");
    assert_eq!(state(&mut cx), (false, false, false), "let go at its end");

    // An end moved on with no frame (another wheel over a page): the wake goes the rest of the way.
    handle.update(&mut cx, |s, _, cx| {
        s.quick_until = Some(Instant::now() + Duration::from_millis(600));
        cx.notify();
    }).unwrap();
    step(&mut cx, Duration::from_millis(8));
    gpui::frame_probe::take();
    step(&mut cx, Duration::from_millis(300));
    handle.update(&mut cx, |s, _, _| s.quick_until = s.quick_until.map(|t| t + Duration::from_millis(300))).unwrap();
    step(&mut cx, Duration::from_millis(400));
    assert_eq!(state(&mut cx), (true, true, true), "past its first end, held for the rest of the moved one");
    step(&mut cx, Duration::from_millis(300));
    assert_eq!(state(&mut cx), (false, false, false));
    let moved = gpui::frame_probe::take().unwrap();
    assert_eq!(moved.iter().map(|(kind, _, n)| (*kind, *n)).collect::<Vec<_>>(), [("tick", 3)], "{moved:?}");

    // Then the window rests as a settled one does.
    for _ in 0..120 {
        step(&mut cx, Duration::from_secs(1));
    }
    let counts = gpui::frame_probe::take().unwrap();
    assert_eq!(counts.iter().map(|(kind, _, n)| (*kind, *n)).collect::<Vec<_>>(), [("tick", 120)], "{counts:?}");
    cx.quit();
}

/// Out of sight the high rate and its wake go at once: no wake left to come later.
#[test]
fn out_of_sight_the_high_rate_and_its_wake_go_at_once() {
    let mut cx = gpui::TestAppContext::single();
    let (helper, _peer) = Helper::piped();
    let shell = cx.new(|cx| Shell::new(helper, cx));
    shell.update(&mut cx, |s, cx| {
        let now = Instant::now();
        s.quick_until = Some(now + Duration::from_millis(600));
        s.keep_rate(now, false, std::ptr::null_mut(), cx);
        assert!(s.quick_on && s.quick_wake.is_some());
        // Moving, the next frame is asked anyway: no wake beside it.
        s.keep_rate(now, true, std::ptr::null_mut(), cx);
        assert!(s.quick_on && s.quick_wake.is_none());
        s.keep_rate(now, false, std::ptr::null_mut(), cx);
        s.window_sight_changed(true, cx);
        s.window_sight_changed(false, cx);
        assert!(!s.quick_on && s.quick_wake.is_none() && s.quick_until.is_none());
    });
    cx.executor().advance_clock(Duration::from_secs(1));
    cx.run_until_parked();
    shell.update(&mut cx, |s, _| assert!(!s.quick_on && s.quick_until.is_none()));
    cx.quit();
}

#[test]
fn a_scaled_chat_waiting_for_its_reader_and_composer_requests_no_frames() {
    use std::{cell::RefCell, rc::Rc};
    use crate::timeline::{native::NativeTimeline, pictures::Book};

    struct Scaled(gpui::Entity<Shell>);
    impl Render for Scaled {
        fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            let lists = self.0.update(cx, |shell, cx| shell.native_frame(std::ptr::null_mut(), window, cx));
            gpui::div().children(lists)
        }
    }

    let mut cx = gpui::TestAppContext::single();
    cx.update(crate::app::init_test);
    let handle = cx.add_window(|window, cx| {
        gpui::frame_probe::start(gpui::Window::window_handle(window).window_id(), cx.entity_id());
        Scaled(cx.new(|cx| {
            let mut shell = Shell::new(Helper::none().0, cx);
            shell.current = Front::here("4e6cad31-98bb-4233-86c0-e479964c2842").unwrap();
            shell.column.on = true;
            shell.native = Some(cx.new(NativeTimeline::new));
            let (send, _receive) = futures::channel::mpsc::unbounded();
            shell.pictures = Some(Rc::new(RefCell::new(Book::new(send))));
            let rect = Rect { x: 0., y: 0., w: 600., h: 400. };
            shell.column.areas.push(crate::column::Area {
                conversation: shell.current.clone(), picture_only: false, column: rect,
                timeline: rect, clip: rect, opacity: 1., radius: 0., ground: true, under: None,
                shift: 0., narrow: 0., scale: 0.5, home_column: rect, home_timeline: rect, underlap: 0., footer_under: 0.,
            });
            shell
        }))
    });
    let step = |cx: &mut gpui::TestAppContext| {
        cx.executor().advance_clock(Duration::from_millis(8));
        cx.simulate_display_frame(handle.into());
        cx.run_until_parked();
    };
    for _ in 0..4 { step(&mut cx); }
    gpui::frame_probe::take();
    for _ in 0..120 { step(&mut cx); }
    let counts = gpui::frame_probe::take().unwrap();
    assert_eq!(counts.iter().map(|(event, _, n)| (*event, *n)).collect::<Vec<_>>(), [("tick", 120)], "{counts:?}");
    cx.quit();
}


#[test]
fn diff_retirement_follows_the_last_front_card_or_preview_and_reopens_immediately() {
    let mut cx = gpui::TestAppContext::single();
    let (helper, _peer) = Helper::piped();
    let shell = cx.new(|cx| Shell::new(helper, cx));
    shell.update(&mut cx, |shell, cx| {
        let now = cx.background_executor().now();
        let id = crate::timeline::islands::DIFF_SURFACE;
        let delay = crate::surface_policy::policy().diff_away;
        assert_eq!(delay, Duration::from_secs(60));
        assert!(!shell.keep_diff_page(false, "a", (800., 600.)));
        assert!(shell.keep_diff_page(true, "a", (800., 600.)));
        let first = shell.helper.generation(id);
        assert_eq!(shell.close_unused_pages(now), None);
        shell.keep_diff_page(false, "a", (800., 600.));
        assert_eq!(shell.close_unused_pages(now), Some(now + delay));
        shell.keep_diff_page(true, "a", (800., 600.));
        assert_eq!(shell.close_unused_pages(now + delay / 2), None, "the preview still shows");
        shell.keep_diff_page(false, "b", (800., 600.));
        let left = now + delay;
        assert_eq!(shell.close_unused_pages(left), Some(left + delay));
        assert_eq!(shell.close_unused_pages(left + delay), None);
        assert!(!shell.surfaces.has(id));
        assert_eq!(shell.close_unused_pages(left + 2 * delay), None);
        let closed = format!("{id}#{}", first.unwrap());
        assert!(shell.surfaces.closed(&closed));
        shell.helper.forget_closed(&closed);
        assert!(shell.keep_diff_page(true, "b", (800., 600.)));
        assert_ne!(shell.helper.generation(id), first);
    });
    cx.quit();
}

#[test]
fn settings_retirement_resets_on_reopen_or_input_and_protects_the_keyboard() {
    use std::io::{BufRead, BufReader};
    let mut cx = gpui::TestAppContext::single();
    let (helper, peer) = Helper::piped();
    let shell = cx.new(|cx| Shell::new(helper, cx));
    shell.update(&mut cx, |shell, cx| {
        let now = cx.background_executor().now();
        let delay = crate::surface_policy::policy().settings_away;
        assert_eq!(delay, Duration::from_secs(300));
        shell.open_settings(Some("voice".into()), cx);
        shell.surfaces.open(&shell.helper, SETTINGS, SurfaceQuery::Settings { section: Some("voice".into()) }, (900., 700.));
        shell.surfaces.context(&shell.helper, SETTINGS, json!({"visible":true, "section":"voice"}));
        let opened = shell.surfaces.generation(SETTINGS);
        shell.dismiss_settings(cx);
        assert_eq!(shell.close_unused_pages(now), Some(now + delay));
        shell.open_settings(Some("voice".into()), cx);
        assert_eq!(shell.close_unused_pages(now + delay), None);
        assert_eq!(shell.surfaces.generation(SETTINGS), opened);
        shell.dismiss_settings(cx);
        shell.helper.send(&ToHelper::Input { id: SETTINGS.into(), event: json!({"type":"mouseUp"}) });
        let last_input = shell.helper.settings_input().unwrap();
        assert!(last_input >= now);
        assert_eq!(shell.close_unused_pages(now + delay), Some(last_input + delay));
        shell.surfaces.focused = Some(SETTINGS.into());
        assert_eq!(shell.close_unused_pages(last_input + delay), None);
        assert!(shell.surfaces.has(SETTINGS));
        shell.surfaces.focused = None;
        assert_eq!(shell.close_unused_pages(last_input + delay), None);
        assert!(!shell.surfaces.has(SETTINGS));
        assert_eq!(shell.close_unused_pages(last_input + 2 * delay), None);
    });
    drop(shell);
    cx.quit();
    let said: Vec<serde_json::Value> = BufReader::new(peer).lines().map(|s| serde_json::from_str(&s.unwrap()).unwrap()).collect();
    assert!(said.iter().any(|m| m["type"] == "surface.context" && m["context"]["visible"] == false));
    assert_eq!(said.iter().filter(|m| m["type"] == "surface.close").count(), 1);
}


#[test]
fn refused_explicit_tab_close_restores_the_exact_row_and_its_selected_document() {
    let mut cx = gpui::TestAppContext::single();
    let (helper, _peer) = Helper::piped();
    cx.update(crate::app::init_test);
    struct Host(gpui::Entity<Shell>);
    impl Render for Host {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement { gpui::div() }
    }
    let handle = cx.add_window(|_, cx| Host(cx.new(|cx| Shell::new(helper, cx))));
    handle.update(&mut cx, |host, window, cx| host.0.update(cx, |shell, cx| {
        let owner = "4e6cad31-98bb-4233-86c0-e479964c2842";
        shell.load_fixture(serde_json::from_value(json!({
            "selected":owner, "bootstrap":{"conversations":[],"approvals":[],"providers":[],"defaultCwd":"/test"},
            "workspace":{"swapped":false,"width":480,"tabs":[
                {"id":"a","owner":owner,"type":"files","title":"first"},
                {"id":"b","owner":owner,"type":"files","title":"second"}],
                "layouts":{(owner):{"open":true,"view":"side","active":"b"}}}
        })).unwrap());
        for tab in ["a","b"] {
            shell.surfaces.test_open(&shell.helper, &tab_surface(tab), SurfaceQuery::Tab { tab:tab.into(), conversation:owner.into() });
        }
        let initial = shell.panel_of_owner(owner).tabs[1].clone();
        let wire = shell.helper.generation("tab:b").unwrap();
        let life = shell.surfaces.generation("tab:b");
        shell.close_tabs_of(owner, vec!["b".into()], cx);
        assert_eq!(shell.panel_of_owner(owner).active.as_deref(), Some("a"));
        assert_eq!(shell.workspace.doc.as_ref().unwrap().tabs.len(), 2);
        shell.close_tabs_of(owner, vec!["a".into()], cx);
        assert!(shell.panel_of_owner(owner).tabs.is_empty());
        let a = shell.helper.generation("tab:a").unwrap();
        shell.receive(FromHelper::Closed { surface:format!("tab:a#{a}") }, window, cx);
        assert_eq!(shell.workspace.doc.as_ref().unwrap().tabs.len(), 1, "another tab waiting for its reply cannot hold this one");
        shell.receive(FromHelper::Kept { id:"tab:b".into() }, window, cx);
        let panel = shell.panel_of_owner(owner);
        assert_eq!(panel.tabs.len(), 1);
        assert_eq!(serde_json::to_value(&panel.tabs[0]).unwrap(), serde_json::to_value(initial).unwrap());
        assert_eq!(panel.active.as_deref(), Some("b"));
        assert_eq!(shell.surfaces.generation("tab:b"), life);
        assert_eq!(shell.helper.generation("tab:b"), Some(wire));
        assert!(shell.surfaces.is_ready("tab:b") && shell.closing_tabs.is_empty());
        shell.close_tabs_of(owner, vec!["b".into()], cx);
        shell.helper_lost(cx);
        assert_eq!(shell.panel_of_owner(owner).active.as_deref(), Some("b"));
        assert!(shell.closing_tabs.is_empty());
    })).unwrap();
    cx.quit();
}

/// Exercise the production frame-end path with a clock and display controlled by GPUI.
/// Even the half-hour pin can be observed without polling or sleeping in real time.
#[test]
fn five_lifetimes_wake_the_window_once_each_and_never_draw_between_deadlines() {
    five_lifetimes(false);
}

#[test]
fn five_lifetimes_reach_the_wire_while_covered_without_a_display_frame() {
    five_lifetimes(true);
}

fn five_lifetimes(covered: bool) {
    use std::io::Read;
    use crate::timeline::{islands::Candidate, native::NativeTimeline};
    use cadrega_core_client::TabKind;
    const LEFT: &str = "20000000-0000-4000-8000-000000000001";
    const FRONT: &str = "20000000-0000-4000-8000-000000000002";
    const DIFF: &str = crate::timeline::islands::DIFF_SURFACE;
    struct Scene { shell: gpui::Entity<Shell>, initial: Option<gpui::Entity<NativeTimeline>>, return_card: bool, _layers: Option<objc::rc::StrongPtr> }
    impl Render for Scene {
        fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            self.shell.update(cx, |shell, cx| {
                if let Some(reader) = self.initial.take() { shell.island_hosts.push((reader, true)); }
                let pin_due = shell.place_pages(std::ptr::null_mut(), window, cx);
                if self.return_card {
                    shell.keep_diff_page(true, FRONT, (400.,300.));
                    shell.surfaces.place(std::ptr::null_mut(), &shell.helper, DIFF, Place::at_home(0., 0., 400., 300.));
                }
                shell.finish_surface_lifetimes(pin_due, Some(vec![]), &[TabKind::Media], cx);
            });
            gpui::div()
        }
    }
    let mut cx = gpui::TestAppContext::single();
    cx.update(crate::app::init_test);
    let start = cx.executor().now();
    let dir = std::env::temp_dir().join(format!("cadrega-covered-diff-{}", std::process::id()));
    let (helper, mut wire) = Helper::piped();
    wire.set_nonblocking(true).unwrap();
    let mut messages = || {
        let mut buf = String::new();
        if let Err(e) = wire.read_to_string(&mut buf) { assert_eq!(e.kind(), std::io::ErrorKind::WouldBlock); }
        buf.lines().map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap()).collect::<Vec<_>>()
    };
    let handle = cx.add_window(|window, cx| {
        gpui::frame_probe::start(gpui::Window::window_handle(window).window_id(), cx.entity_id());
        let shell = cx.new(|cx| {
            let mut s = Shell::new(helper, cx);
            s.load_fixture(serde_json::from_value(json!({
                "selected":FRONT,"bootstrap":{"conversations":[],"approvals":[],"providers":[],"defaultCwd":"/test"},
                "workspace":{"swapped":false,"width":400,"tabs":[{"id":"old","owner":LEFT,"type":"media"}]}
            })).unwrap());
            s.current = Front::here(LEFT).unwrap();
            s.tabs_seen.push("old".into());
            s.core = Some(("http://127.0.0.1:9".into(), "fixture".into()));
            if covered {
                use futures::StreamExt;
                std::fs::create_dir_all(&dir).unwrap();
                let path = dir.join("island_diff.png");
                let pixels = crate::shot::Image(crate::shot::rgba_image(&[0x66; 64], 4, 4).unwrap());
                assert!(crate::shot::save(pixels.0, path.to_str().unwrap()));
                s.surfaces.test_still_folder(dir.clone());
                let mut decoded = s.surfaces.decoded_stills();
                s.surfaces.captured_still(DIFF, path.to_str().unwrap());
                s.surfaces.decoded_still(futures::executor::block_on(decoded.next()).unwrap());
            }
            s.surfaces.open(&s.helper, SETTINGS, SurfaceQuery::Settings { section: None }, (400.,300.));
            s.keep_diff_page(true, LEFT, (400.,300.));
            s.surfaces.sight(&s.helper, start, crate::surface_policy::policy().rest_after); // last frame in front
            s.diff_in_use = false;
            s.surfaces.open(&s.helper, "tab:old", SurfaceQuery::Tab { tab:"old".into(), conversation:LEFT.into() }, (400.,300.));
            s
        });
        cx.observe(&shell, |_, _, cx| cx.notify()).detach();
        let reader = cx.new(NativeTimeline::new);
        reader.update(cx, |r, _| {
            let rect = crate::timeline::layout::Rect { x:0., y:0., w:200., h:100. };
            let cards = ["item", "draft"].map(|item| Candidate { item:item.into(), conversation:LEFT.into(), frame:rect, clip:rect, still:true });
            r.islands.frame(&cards, true, 0.);
            r.islands.used("island:draft");
            r.islands.used("island:item");
        });
        let layers = covered.then(|| shell.update(cx, |s, _| s.surfaces.test_layer_tree()));
        Scene { shell, initial:Some(reader), return_card: false, _layers: layers }
    });
    let step = |cx: &mut gpui::TestAppContext, time, display| {
        cx.executor().advance_clock(time);
        cx.run_until_parked();
        if display { cx.simulate_display_frame(handle.into()); }
        cx.run_until_parked();
    };
    step(&mut cx, Duration::ZERO, true);
    handle.update(&mut cx, |r, window, cx| r.shell.update(cx, |s, cx| {
        const DRAFT: &str = "island:draft";
        s.helper.send(&ToHelper::Input { id:"island:item".into(), event:json!({"type":"mouseDown", "button":"left"}) });
        s.surfaces.layers(DRAFT, 1);
        s.surfaces.ready(&s.helper, DRAFT);
        s.surfaces.test_place(DRAFT, true);
        s.press_keyboard(Some(DRAFT));
        assert_eq!(s.surfaces.focused.as_deref(), Some(DRAFT));
        s.replace_text_in_range(None, "person's draft", window, cx);
        s.surfaces.test_place(DRAFT, false);
        s.current = Front::here(FRONT).unwrap();
        s.settle_keyboard();
        assert_ne!(s.surfaces.focused.as_deref(), Some(DRAFT));
        cx.notify();
    })).unwrap();
    step(&mut cx, Duration::ZERO, true);
    if covered {
        handle.update(&mut cx, |r, _, cx| r.shell.update(cx, |s, cx| s.window_sight_changed(false, cx))).unwrap();
    }
    let initial = messages();
    if covered { assert!(initial.iter().any(|m| m["type"] == "shell.sight" && m["shown"] == false)); }
    let gen_of = |id: &str| initial.iter().filter(|m| m["type"] == "surface.open")
        .filter_map(|m| m["id"].as_str()).find(|wire| wire.rsplit_once('#').unwrap().0 == id).unwrap();
    assert!(initial.iter().any(|m| m["type"] == "surface.commit" && m["id"] == gen_of("island:draft")));
    assert!(initial.iter().any(|m| m["type"] == "surface.input" && m["id"] == gen_of("island:item")));
    gpui::frame_probe::take();
    let mut prev = 0;
    for (seconds, expected) in [(10,"away"),(60,DIFF),(300,SETTINGS),(600,"tab:old"),(1800,"island:item")] {
        handle.update(&mut cx, |r, _, cx| {
            assert_eq!(r.shell.read(cx).surface_timer.as_ref().map(|t| t.due), Some(start + Duration::from_secs(seconds)));
        }).unwrap();
        step(&mut cx, Duration::from_secs(seconds - prev) - Duration::from_millis(1), !covered);
        let counts = gpui::frame_probe::take().unwrap();
        assert!(counts.iter().all(|(kind, _, _)| *kind == "tick"), "{expected}: {counts:?}");
        step(&mut cx, Duration::from_millis(1), !covered);
        let counts = gpui::frame_probe::take().unwrap();
        assert_eq!(counts.iter().filter(|(kind,_,_)| *kind == "draw").map(|(_,_,n)| n).sum::<u64>(), u64::from(!covered), "{expected}: {counts:?}");
        if covered { assert!(counts.is_empty(), "a covered deadline requested window work: {counts:?}"); }
        let sent = messages();
        assert!(sent.iter().all(|m| m["type"] != "surface.open"));
        if expected == "away" {
            assert!(sent.iter().any(|m| m["type"] == "surface.sight" && m["sight"] == "away" && m["id"] == gen_of(SETTINGS)), "{sent:?}");
        } else {
            let closes: Vec<_> = sent.iter().filter(|m| m["type"] == "surface.close").map(|m| m["id"].as_str().unwrap()).collect();
            assert_eq!(closes, [gen_of(expected)]);
            handle.update(&mut cx, |r, window, cx| r.shell.update(cx, |s, cx| {
                s.receive(FromHelper::Closed { surface: closes[0].into() }, window, cx);
            })).unwrap();
            cx.run_until_parked();
            let ack = gpui::frame_probe::take().unwrap();
            if covered { assert!(ack.is_empty(), "a close ACK requested window work: {ack:?}"); }
        }
        handle.update(&mut cx, |r, _, cx| {
            let s = r.shell.read(cx);
            if expected == "away" { assert!(s.surfaces.is_resting(SETTINGS)); }
            else { assert!(!s.surfaces.has(expected), "{expected}"); }
        }).unwrap();
        prev = seconds;
    }
    handle.update(&mut cx, |r, _, cx| assert!(r.shell.read(cx).surface_timer.is_none())).unwrap();
    for _ in 0..120 { step(&mut cx, Duration::from_secs(1), !covered); }
    let counts = gpui::frame_probe::take().unwrap();
    if covered { assert!(counts.is_empty()); }
    else { assert_eq!(counts.iter().map(|(kind,_,n)| (*kind,*n)).collect::<Vec<_>>(), [("tick",120)]); }
    assert!(messages().is_empty());
    handle.update(&mut cx, |r, _, cx| {
        assert!(r.shell.read(cx).surfaces.has("island:draft"), "the same widget still owns the person's text");
        assert_eq!(r.shell.read(cx).helper.generation("island:draft").unwrap().to_string(), gen_of("island:draft").rsplit_once('#').unwrap().1);
    }).unwrap();
    if covered {
        handle.update(&mut cx, |r, _, cx| {
            r.return_card = true;
            r.shell.update(cx, |s, cx| s.window_sight_changed(true, cx));
        }).unwrap();
        step(&mut cx, Duration::ZERO, true);
        handle.update(&mut cx, |r, _, cx| {
            let s = r.shell.read(cx);
            let picture = s.surfaces.still_shown(DIFF).expect("the returning card already holds its saved pixels");
            assert_eq!(crate::shot::image_size(picture), (4, 4));
            assert!(!s.surfaces.is_ready(DIFF));
        }).unwrap();
        let returned = messages();
        assert!(returned.iter().any(|m| m["type"] == "shell.sight" && m["shown"] == true));
        let opens: Vec<_> = returned.iter().filter(|m| m["type"] == "surface.open").collect();
        assert_eq!(opens.len(), 1, "{returned:?}");
        let reopened = opens[0]["id"].as_str().unwrap();
        assert_eq!(reopened.rsplit_once('#').unwrap().0, DIFF);
        assert_ne!(reopened, gen_of(DIFF));
        std::fs::remove_dir_all(dir).unwrap();
    }
    cx.quit();
}

#[test]
fn occlusion_after_a_visible_deadline_replays_the_last_placement_without_a_draw() {
    let mut cx = gpui::TestAppContext::single();
    let (helper, _peer) = Helper::piped();
    let shell = cx.new(|cx| Shell::new(helper, cx));
    shell.update(&mut cx, |s, cx| {
        for id in ["unused", "ahead", "keyboard", "placed", "echo"] {
            s.surfaces.open(&s.helper, &tab_surface(id), SurfaceQuery::Tab { tab: id.into(), conversation: "chat".into() }, (100., 100.));
        }
        s.surfaces.keep_awake("tab:ahead");
        s.surfaces.focused = Some("tab:keyboard".into());
        s.surfaces.test_place("tab:placed", true);
        s.surfaces.shown_elsewhere("tab:echo");
        s.finish_surface_lifetimes(None, Some(vec![]), &[], cx);
    });
    cx.executor().advance_clock(crate::surface_policy::policy().rest_after);
    cx.run_until_parked(); // the timer notified, but there is no window to deliver the visible frame
    shell.update(&mut cx, |s, cx| {
        assert!(!s.surfaces.is_resting("tab:unused"));
        s.window_sight_changed(false, cx);
        assert!(s.surfaces.is_resting("tab:unused"));
        for id in ["ahead", "keyboard", "placed", "echo"] {
            assert!(!s.surfaces.is_resting(&tab_surface(id)), "{id}");
        }
        assert!(s.surface_timer.is_none());
    });
    cx.quit();
}

#[test]
fn a_page_that_rests_mid_gesture_is_shown_on_the_landing_frame_of_swipe_and_panoramica() {
    use std::io::{BufRead, BufReader};
    for overview in [false, true] {
        let mut cx = gpui::TestAppContext::single();
        let (helper, peer) = Helper::piped();
        let shell = cx.new(|cx| Shell::new(helper, cx));
        let id = "tab:landing";
        let step = Duration::from_millis(8);
        shell.update(&mut cx, |s, cx| {
            s.surfaces.open(&s.helper, id, SurfaceQuery::Tab { tab:"landing".into(), conversation:"later".into() }, (400.,300.));
            s.finish_surface_lifetimes(None, Some(vec![]), &[], cx);
        });
        cx.executor().advance_clock(crate::surface_policy::policy().rest_after - step);
        shell.update(&mut cx, |s, cx| {
            let now = cx.background_executor().now();
            if overview { s.pano = Some(crate::pano::Pano::opening(now)); }
            else { s.switch = Some(Switch::new(s.current.clone(), 1., 0., 0., now)); }
        });
        cx.executor().advance_clock(step);
        shell.update(&mut cx, |s, cx| {
            s.finish_surface_lifetimes(None, Some(vec![]), &[], cx);
            assert!(s.surfaces.is_resting(id), "the grace expired during the gesture");
            s.surfaces.test_place(id, true);
        });
        let mut landed = false;
        let mut overview_at_rest = 0;
        for _ in 0..420 {
            cx.executor().advance_clock(step);
            landed = shell.update(&mut cx, |s, cx| {
                let now = cx.background_executor().now();
                // Hold the fully open overview across real placements, then close onto the page.
                let rest = if let Some(p) = &mut s.pano {
                    let step = p.step(now);
                    if step.target > 0. && step.rest {
                        overview_at_rest += 1;
                        if overview_at_rest == 3 { p.retarget(0., now); }
                    }
                    let home = step.target == 0. && step.rest;
                    if home { s.pano = None; }
                    home
                } else {
                    let done = s.switch.as_mut().unwrap().step(now).done;
                    if done { s.switch = None; }
                    done
                };
                s.finish_surface_lifetimes(None, Some(vec![]), &[], cx);
                assert_eq!(s.surfaces.is_resting(id), !rest, "overview={overview}, first settled frame={rest}");
                rest
            });
            if landed { break; }
        }
        assert!(landed);
        if overview { assert_eq!(overview_at_rest, 3); }
        drop(shell);
        cx.quit();
        let levels: Vec<_> = BufReader::new(peer).lines().map(|line| serde_json::from_str::<serde_json::Value>(&line.unwrap()).unwrap())
            .filter(|m| m["type"] == "surface.sight").map(|m| m["sight"].as_str().unwrap().to_string()).collect();
        assert_eq!(levels, ["away", "shown"]);
    }
}

#[test]
fn a_browser_site_waits_only_for_the_original_home_to_be_released() {
    use std::io::Read;
    for state in ["open", "waiting", "kept", "editor"] {
        let (helper, mut socket) = Helper::piped();
        let mut surfaces = Surfaces::new();
        let mut browser = crate::panel::browser::BrowserState::default();
        let id = "tab:slot";
        let row = |kind: &str| serde_json::from_value(json!({"id":"slot","owner":"chat","type":kind})).unwrap();
        let home = row(if state == "editor" { "files" } else { "launcher" });
        let site = serde_json::from_value(json!({"id":"slot","owner":"chat","type":"browser",
            "browser":{"tabId":"site","conversationId":"chat","url":"https://example.test/"}})).unwrap();
        let ensure = |s: &mut Surfaces, b: &mut crate::panel::browser::BrowserState, row| {
            super::ensure_tab_of(s, &helper, b, None, "chat", false, false, row, "chat", (500.,400.));
        };
        ensure(&mut surfaces, &mut browser, &home);
        let first = helper.generation(id).unwrap();
        if state != "open" {
            surfaces.close(&helper, id);
            if state != "waiting" { assert!(surfaces.kept(id)); }
        }
        ensure(&mut surfaces, &mut browser, &site);
        ensure(&mut surfaces, &mut browser, &site);
        if state == "editor" {
            assert!(surfaces.has(id));
            assert_eq!(helper.generation(id), Some(first));
        } else {
            assert_eq!(surfaces.pending_close(id), Some(first));
            surfaces.test_place(id, true);
            assert!(surfaces.takes(id, 0.5, 0.5));
            assert!(!surfaces.kept(id), "an earlier ordinary refusal cannot cancel a home being replaced");
            let old = format!("{id}#{first}");
            assert!(surfaces.closed(&old));
            helper.forget_closed(&old);
            ensure(&mut surfaces, &mut browser, &site);
            assert_eq!(surfaces.browser_of(id), Some(Some("site")));
            assert_ne!(helper.generation(id), Some(first));
            assert!(!surfaces.closed(&old));
        }
        socket.set_nonblocking(true).unwrap();
        let mut data = String::new();
        if let Err(e) = socket.read_to_string(&mut data) { assert_eq!(e.kind(), std::io::ErrorKind::WouldBlock); }
        let messages: Vec<serde_json::Value> = data.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!(messages.iter().filter(|m| m["type"] == "surface.close" && m["replaceHome"] == true).count(), usize::from(state != "editor"));
        assert_eq!(messages.iter().filter(|m| m["type"] == "surface.browser").count(), usize::from(state != "editor"));
    }
}

