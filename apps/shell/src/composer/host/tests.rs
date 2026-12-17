
use super::*;
use crate::{
    column::{COMPOSER, ColumnPlace},
    front::{ChatKey, Computer, Pin},
    helper::Helper,
    side::SIDE_COMPOSER,
};
use gpui::{IntoElement, Render};

#[test]
fn window_feature_matrix() {
    // The switches are process-wide OnceLocks. Exercise the normal constructor in
    // four clean processes without racing other shell tests that also read them.
    for timeline in ["0", "1"] {
        for composer in ["0", "1"] {
            let output = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "composer::host::tests::check_window_routes", "--nocapture"])
                .env("CADREGA_TEST_COMPOSER_MATRIX", "1")
                .env("CADREGA_NATIVE_TIMELINE", timeline)
                .env("CADREGA_NATIVE_COMPOSER", composer)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "timeline {timeline}, composer {composer}: {} {}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
        }
    }
}

struct Blank;
impl Render for Blank {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
    }
}

#[test]
fn check_window_routes() {
    if std::env::var_os("CADREGA_TEST_COMPOSER_MATRIX").is_none() {
        return;
    }
    let mut app = gpui::TestAppContext::single();
    let window = app.add_window(|_, _| Blank);
    let (helper, mut wire) = Helper::piped();
    let shell = app.new(|cx| Shell::new(helper, cx));
    window
        .update(&mut app, |_, window, cx| {
            shell.update(cx, |s, cx| {
                let native = enabled();
                let columns = native || crate::switches::native_timeline() == Some("1");
                assert_eq!(s.column.on, columns);
                assert_eq!(crate::timeline::native::enabled(), columns);
                let local = Front::here("one").unwrap();
                let pin = Pin::new(&"K".repeat(43)).unwrap();
                let paired = Front::Chat(ChatKey::new(Computer::Paired(pin.clone()), "one").unwrap());
                s.current = local.clone();
                s.keep_column();
                assert_eq!(s.surfaces.has(COMPOSER), columns && !native);
                if columns {
                    s.prepare_side_input(&local, "two");
                }
                assert_eq!(s.surfaces.has(SIDE_COMPOSER), columns && !native);
                if !native {
                    return;
                }
                let mut r = Rect {
                    x: 0.,
                    y: 40.,
                    w: 760.,
                    h: 800.,
                };
                s.resizing = Some(crate::shell::Resize::Sidebar { x0: 0., w0: 200. });
                let other_local = Front::here("two").unwrap();
                for (main, side) in [(&local, &other_local), (&local, &paired), (&paired, &local)] {
                    s.current = main.clone();
                    for width in [760., 420., 580.] {
                        r.w = width;
                        s.place_column(std::ptr::null_mut(), main, ColumnPlace::home(r, 0., 1.));
                        let side_r = Rect {
                            x: width + 20.,
                            w: 360.,
                            ..r
                        };
                        s.tell_front_now();
                        s.tell_column(window.zoom());
                        assert_eq!(s.native_column_footers(window, cx).len(), 1);
                        s.native_footer_element(side, Placement::Side, side_r, None, 1., window, cx);
                        assert_eq!(s.composer.hits.len(), 2);
                        assert_ne!(s.composer.hits[0].1, s.composer.hits[1].1);
                        // `.followup-wrap`: the timeline's rows, its gutters each side.
                        let row = crate::timeline::style::row_width(width);
                        assert!(row < width);
                        assert_eq!(s.composer.hits[0].0.w, row);
                        assert_eq!(s.composer.hits[0].0.x, r.x + (width - row) / 2.);
                        assert_eq!(s.composer.hits[1].0.w, crate::timeline::style::row_width(360.));
                        assert_eq!(s.composer.hits[1].0.x, side_r.x + 12.);
                        assert!(s.column.over_timeline.is_empty());
                        assert!(s.column.areas[0].footer_under > 0.);
                        s.column.areas.clear();
                        s.freeze_frame();
                        assert!(!s.drag_freeze.armed());
                    }
                }
                assert!(s.native_target_at((r.x + 60., 839.)).is_some());
                assert!(s.native_target_at((1., 839.)).is_none(), "the gutter beside the composer is the column's");
                // A wide column: 1040 at most, 24 px left with the timeline's rows.
                let wide = Rect { w: 1400., ..r };
                s.native_footer_element(&local, Placement::Main, wide, None, 1., window, cx);
                let hit = s.composer.hits.last().unwrap().0;
                assert_eq!((hit.x, hit.w), (wide.x + 180. - 24., 1040.));
                assert_eq!(hit.y + hit.h, wide.y + wide.h, "a chat's composer stands at the column's foot");
                let (view, home) = s.native_footer_layout(&local, Placement::Main, wide, window, cx);
                let mut miniature = ColumnPlace::home(wide, 0., 1.);
                miniature.scale = 0.45;
                s.place_column(std::ptr::null_mut(), &local, miniature);
                let _ = s.native_column_footers(window, cx);
                let measured = view.update(cx, |v, cx| v.prepare_layout(window, cx));
                assert_eq!((measured.width, measured.step), (home.width, home.step));
                assert!(s.composer.hits.is_empty());
                // The new chat's page: `.new-agent-wrap`, centred in the column, not at its foot.
                let draft = Front::Draft(Computer::Here, "draft-123".into());
                let (view, _) = s.native_footer_layout(&draft, Placement::Main, r, window, cx);
                assert!(view.read(cx).tray.is_some());
                let launcher = Front::new_chat();
                let (height, _) = s.native_footer_element(&launcher, Placement::Main, r, None, 1., window, cx);
                let hit = s.composer.hits.last().unwrap().0;
                let viewport = window.viewport_size();
                let window_size = (f32::from(viewport.width), f32::from(viewport.height));
                let expected_w = if window_size.0 <= 760. { r.w - 32. } else { (r.w - 100.).min(754.) };
                assert_eq!(hit.w, expected_w);
                assert!(((hit.x - r.x) * 2. + hit.w - r.w).abs() < 0.01, "centred: {hit:?} in {r:?}");
                assert_eq!(hit.y, r.y + launcher_top(r.h, height, window_size));
                assert!(hit.y + hit.h < r.y + r.h - 100., "not pinned at the foot: {hit:?}");
                assert_eq!(launcher_top(800., 200., (1200., 900.)), 311.);
                assert_eq!(launcher_top(800., 200., (700., 900.)), 300.);
                assert_eq!(footer_span(Placement::Main, true, 1200., 1300.), (223., 754.));
                assert_eq!(footer_span(Placement::Floating, false, 500., 1300.), (0., 500.));
                assert_eq!(footer_span(Placement::Side, false, 400., 1300.), (12., 376.));
                for width in [600., 350., 530.] {
                    let (foot, ground) = s.measure_floating_footer(&local, width, r.h, 0., window, cx);
                    // A started chat with nothing above its composer: the card is all of it.
                    assert_eq!(ground, 0.);
                    let g = crate::floating::Geometry {
                        width,
                        height: r.h,
                        ..Default::default()
                    };
                    let (_, closed) = crate::floating::laid_out(g, foot, 0.);
                    let (_, open) = crate::floating::laid_out(g, foot, 1.);
                    assert_eq!(closed, foot);
                    assert!(open > closed);
                    let (drawn, _) = s.native_footer_element(
                        &local,
                        Placement::Floating,
                        Rect { w: width, ..r },
                        None,
                        1.,
                        window,
                        cx,
                    );
                    assert_eq!(drawn, foot);
                    s.set_floating_preview(crate::floating::Geometry { minimized: true, ..g });
                    assert!(!s.parent_composer_meant(crate::model::ChatPlace::Card));
                    s.set_floating_preview(g);
                    assert!(s.parent_composer_meant(crate::model::ChatPlace::Card));
                    s.freeze_frame();
                    assert!(!s.drag_freeze.armed());
                }
                s.edit_island = Some("island:edit:one".into());
                assert!(s.follow_native_composer(window, cx).is_none());
                s.edit_island = None;
                s.settings = Some("models".into());
                assert!(s.follow_native_composer(window, cx).is_none());
                s.settings = None;
                s.sidebar.imagine = true;
                assert!(!s.native_footer(&Front::new_chat()));
                assert!(!s.surfaces.has(&crate::computer_helpers::page_of(&pin)));
                use std::io::Read;
                wire.set_nonblocking(true).unwrap();
                let mut bytes = String::new();
                let _ = wire.read_to_string(&mut bytes);
                assert!(!bytes.contains("composer"), "{bytes}");
                // A physically local draft reply reaches its mounted editor after focus has switched.
                let b = Front::here("two").unwrap();
                s.native_footer_element(&b, Placement::Main, r, None, 1., window, cx);
                let a = target(&local);
                let view = s.composer.mounted[&a].view.clone();
                view.read(cx).editor().clone().update(cx, |e, cx| e.insert_paste_text(" + nuova", cx));
                s.composer_dispatch(a.clone(), ComposerIntent::Notice(Some("Modelli indisponibili".into())), cx);
                s.helper.enable_composer_for_test();
                let generation = s.composer_generation(&a).unwrap();
                let load = s
                    .composer
                    .store
                    .dispatch(a.clone(), ComposerIntent::Connect(generation))
                    .remove(0);
                s.current = b.clone();
                let payload = serde_json::json!({"state":"open","n":1,"drafts":{"one":{"text":"tardiva","files":[]}}});
                s.composer_dispatch(a.clone(), ComposerIntent::Complete(load.operation, Ok(payload)), cx);
                assert_eq!(s.composer.mounted[&a].view.read(cx).snapshot().draft.text, "tardiva + nuova");
                assert_eq!(s.composer.store.snapshot(&a).draft.text, "tardiva + nuova");
                assert_eq!(s.composer.mounted[&target(&b)].view.read(cx).snapshot().draft.text, "");
            })
        })
        .unwrap();

    if enabled() {
        crate::shell::composer_focus_tests::routes();
        use gpui::EntityInputHandler;
        let a = Front::here("navigation-a").unwrap();
        let b = Front::here("navigation-b").unwrap();
        let old_editor = window.update(&mut app, |_, w, cx| shell.update(cx, |s, cx| {
            s.current = a.clone();
            let r = s.frame_for(&a).0.regions().workspace;
            let (view, _) = s.native_footer_layout(&a, Placement::Main, r, w, cx);
            view.read(cx).editor().clone()
        })).unwrap();
        for (next, words) in [(&b, "for B"), (&a, "for A")] {
            window.update(&mut app, |_, w, cx| {
                shell.update(cx, |s, cx| s.go_to(next.clone(), 1., 0., cx));
                // AppKit still has the previous frame's input handler.
                old_editor.update(cx, |e, cx| e.replace_text_in_range(None, words, w, cx));
            }).unwrap();
        }
        window.update(&mut app, |_, _, cx| shell.update(cx, |s, cx| {
            for (front, words) in [(a, "for A"), (b, "for B")] {
                let view = s.composer.mounted[&target(&front)].view.clone();
                view.update(cx, |v, cx| {
                    let mut snap = v.snapshot().clone();
                    snap.notice = Some("modelli non disponibili".into());
                    v.set_snapshot(snap, cx);
                    assert_eq!(v.editor().read(cx).text(), words);
                });
            }
        })).unwrap();
        let (idle_helper, _peer) = Helper::piped();
        let idle = app.new(|cx| Shell::new(idle_helper, cx));
        window.update(&mut app, |_, w, cx| idle.update(cx, |s, cx| {
            let mut retained = std::collections::HashSet::new();
            for index in 0..15 {
                let front = Front::here(&format!("closed-{index}")).unwrap();
                retained.insert(front.clone());
                let r = s.frame_for(&front).0.regions().workspace;
                s.native_footer_layout(&front, Placement::Main, r, w, cx);
            }
            let closed = Front::here("closed-14").unwrap();
            retained.remove(&closed);
            s.composer.retain_fronts(&retained);
            for slot in s.composer.mounted.values_mut() { slot.visible = false; }
            s.end_composer_frame(w, cx);
            assert!(!s.composer.mounted.contains_key(&target(&closed)));
            assert!(s.composer.mounted.keys().filter(|t| t.key().starts_with("closed-")).count() <= crate::residency::KEPT);
        })).unwrap();
    }
}

/// A shell with one chat's composer mounted, no connection to a core: what the window does for a
/// composer by itself (reading a picture's file, keeping its dictation, asking for a call).
fn mounted(chat: &str) -> (gpui::TestAppContext, gpui::WindowHandle<Blank>, Entity<Shell>, Front, Entity<ComposerView>) {
    let mut app = gpui::TestAppContext::single();
    let window = app.add_window(|_, _| Blank);
    let (helper, _wire) = Helper::piped();
    let shell = app.new(|cx| Shell::new(helper, cx));
    let front = Front::here(chat).unwrap();
    let view = window
        .update(&mut app, |_, w, cx| {
            shell.update(cx, |s, cx| {
                s.current = front.clone();
                let r = s.frame_for(&front).0.regions().workspace;
                s.native_footer_layout(&front, Placement::Main, r, w, cx).0
            })
        })
        .unwrap();
    (app, window, shell, front, view)
}

#[test]
fn a_chosen_picture_is_read_off_the_frame_for_the_view_that_asked() {
    use previews::{Preview, PreviewKey, PreviewSource};
    let (mut app, window, shell, front, view) = mounted("pictures");
    let dest = target(&front);
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("shot.png");
    std::fs::write(&path, previews::png(640, 480)).unwrap();
    let file = |token: u64, fingerprint: &str, state: AttachmentState| DraftAttachment { token, fingerprint: fingerprint.into(), name: "shot.png".into(), mime: "image/png".into(), size: 10, state };
    window
        .update(&mut app, |_, _, cx| {
            shell.update(cx, |s, cx| {
                view.update(cx, |v, cx| {
                    let mut snapshot = v.snapshot().clone();
                    snapshot.draft.files = vec![file(5, "fp", AttachmentState::Uploading), file(6, "gone", AttachmentState::Uploading)];
                    v.set_snapshot(snapshot, cx);
                });
                // Its tile's read starts with its upload, from the file itself; the pasted
                // picture's temporary folder is kept until the read is done.
                let keep = Arc::new(tempfile::tempdir().unwrap());
                s.read_preview(&dest, PreviewKey::Local("fp".into()), PreviewSource::File(path.clone()), Some(keep), cx);
                s.read_preview(&dest, PreviewKey::Local("gone".into()), PreviewSource::File(dir.path().join("missing.png")), None, cx);
                assert!(matches!(view.read(cx).preview(5), Some(Preview::Loading)), "its icon only while it is read");
            })
        })
        .unwrap();
    app.run_until_parked();
    window
        .update(&mut app, |_, _, cx| {
            shell.update(cx, |s, cx| {
                assert!(matches!(view.read(cx).preview(5), Some(Preview::Ready(_))), "the picture, while it still uploads");
                assert!(view.read(cx).preview(6).is_none(), "a file that could not be opened waits for its stored attachment");
                // Uploaded: the one read here keeps its picture; the other asks its Computer's
                // core, and with no connection to ask nothing is marked as read.
                view.update(cx, |v, cx| {
                    let mut snapshot = v.snapshot().clone();
                    let stored = |id: &str| AttachmentState::Ready(cadrega_core_client::composer::Attachment { id: id.into(), name: "shot.png".into(), size: 10, mime: "image/png".into() });
                    snapshot.draft.files = vec![file(5, "fp", stored("a5")), file(6, "gone", stored("a6"))];
                    v.set_snapshot(snapshot, cx);
                });
                s.read_wanted_previews(&dest, cx);
                assert!(view.read(cx).previews_pending(), "asked once a connection is there");
                assert!(matches!(view.read(cx).preview(5), Some(Preview::Ready(_))));
                // A stored picture whose core does not answer keeps its icon.
                s.read_preview(&dest, PreviewKey::Stored("a6".into()), PreviewSource::Stored("a6".into()), None, cx);
            })
        })
        .unwrap();
    app.run_until_parked();
    window
        .update(&mut app, |_, w, cx| {
            shell.update(cx, |s, cx| {
                assert!(matches!(view.read(cx).preview(6), Some(Preview::Failed)));
                // The composer leaves the window: its pictures go with it.
                s.composer.retain_fronts(&Default::default());
                for slot in s.composer.mounted.values_mut() {
                    slot.visible = false;
                }
                s.end_composer_frame(w, cx);
                assert!(!s.composer.mounted.contains_key(&dest));
                view.update(cx, |v, _| assert_eq!(v.previews_kept(), (0, 0)));
            })
        })
        .unwrap();
}

#[test]
fn the_window_keeps_each_composers_dictation_and_asks_the_island_for_a_call() {
    use dictation::{Intent, Phase};
    use dictation_ui::{Capsule, CapsuleAction};
    let (mut app, window, shell, front, view) = mounted("voice");
    let dest = target(&front);
    window
        .update(&mut app, |_, w, cx| {
            shell.update(cx, |s, cx| {
                // The view reads the dictation the window keeps for its chat, and this Mac's voice.
                assert!(view.read(cx).voice && view.read(cx).capsule().is_none());
                assert!(std::rc::Rc::ptr_eq(s.composer.voice(), s.composer.voice()));
                // Where no dictation can start (nothing known of the voice yet) the microphone
                // starts nothing.
                s.toggle_dictation(&dest, w, cx);
                assert_eq!(s.composer.dictation(&dest).phase(), Phase::Idle);
                // Recording: the microphone ends it into the text; the round button, to send.
                s.composer.dictation(&dest).set_for_test(|st| {
                    st.phase = Phase::Recording;
                    st.last_level_at = Some(std::time::Instant::now());
                });
                assert!(matches!(view.read(cx).capsule(), Some(Capsule::Live { starting: false, .. })));
                s.toggle_dictation(&dest, w, cx);
                assert_eq!((s.composer.dictation(&dest).phase(), s.composer.dictation(&dest).status().intent), (Phase::Transcribing, Intent::Insert));
                s.composer_event(&dest, &ComposerViewEvent::DictationSend, w, cx);
                assert_eq!(s.composer.dictation(&dest).status().intent, Intent::Send);
                // A press right after a start does not end what it began.
                s.composer.dictation(&dest).set_for_test(|st| {
                    st.phase = Phase::Recording;
                    st.started = Some(std::time::Instant::now());
                });
                s.toggle_dictation(&dest, w, cx);
                assert_eq!(s.composer.dictation(&dest).phase(), Phase::Recording);
                // The capsule's presses: the stop, the cross, the cleanup skipped, a failure let go.
                s.composer_event(&dest, &ComposerViewEvent::Dictation(CapsuleAction::Stop), w, cx);
                assert_eq!(s.composer.dictation(&dest).phase(), Phase::Transcribing);
                s.composer_event(&dest, &ComposerViewEvent::Dictation(CapsuleAction::Cancel), w, cx);
                assert_eq!(s.composer.dictation(&dest).phase(), Phase::Idle);
                s.composer.dictation(&dest).clean_for_test("le parole");
                s.dictation_action(&dest, CapsuleAction::SkipCleanup, w, cx);
                s.composer.dictation(&dest).set_for_test(|st| st.phase = Phase::Failed);
                s.dictation_action(&dest, CapsuleAction::Dismiss, w, cx);
                assert_eq!(s.composer.dictation(&dest).phase(), Phase::Idle);
                // Another Computer's composer has no dictation of this Mac's.
                let pin = Pin::new(&"K".repeat(43)).unwrap();
                let paired = target(&Front::Chat(ChatKey::new(Computer::Paired(pin), "voice").unwrap()));
                s.toggle_dictation(&paired, w, cx);
                s.dictation_action(&paired, CapsuleAction::Stop, w, cx);
                assert!(!s.composer.takes.contains_key(&paired));

                // «Avvia chat vocale» (Voce & Chiamate 3.5): the call layer's page is told the
                // chat, the model and the engine, numbered, until the call shows or it is old.
                assert_eq!(s.call.start_json(), serde_json::Value::Null);
                s.start_voice(&dest, cx);
                let ask = s.call.start_json();
                assert_eq!((ask["n"].as_u64(), ask["conversationId"].as_str(), ask.get("cwd").is_none(), ask["mode"].as_str()), (Some(1), Some("voice"), true, Some("inline")));
                assert!(ask["at"].as_u64().is_some_and(|at| at > 1_600_000_000_000));
                assert_eq!(s.call.start_json(), ask, "the same ask while it is fresh");
                s.start_voice(&paired, cx);
                assert_eq!(s.call.start_json()["n"], 1, "never for another Computer's chat");
                // The call never came: the ask is let go, and its composer says so.
                let later = std::time::Instant::now() + crate::call::STALE + std::time::Duration::from_secs(1);
                let from = s.call.stale(later, |_| false).expect("old").expect("its composer");
                s.composer_dispatch(from, crate::composer::ComposerIntent::Notice(Some("La chiamata non è partita: controlla il microfono e riprova.".into())), cx);
                assert!(!s.call.asked());
                assert!(view.read(cx).snapshot().notice.as_deref().is_some_and(|n| n.starts_with("La chiamata non è partita")));
                // A new chat's voice: in its folder, or with none (the core makes it in Recents).
                let launcher = Front::new_chat();
                let r = s.frame_for(&launcher).0.regions().workspace;
                s.native_footer_layout(&launcher, Placement::Main, r, w, cx);
                s.start_voice(&target(&launcher), cx);
                let ask = s.call.start_json();
                assert_eq!((ask["n"].as_u64(), ask.get("conversationId").is_none()), (Some(2), true));
            })
        })
        .unwrap();
    // A text written while its composer could not take it (its draft not read yet) waits in
    // the dictation the window keeps, and goes into the field once, when it can.
    window
        .update(&mut app, |_, w, cx| {
            shell.update(cx, |s, cx| {
                let take = s.composer.dictation(&dest);
                take.set_for_test(|st| st.phase = Phase::Transcribing);
                take.deliver_for_test("detto", "detto", false);
                let r = s.frame_for(&front).0.regions().workspace;
                s.native_footer_layout(&front, Placement::Main, r, w, cx);
                assert_eq!(view.read(cx).editor().read(cx).text(), "", "no draft store yet: nothing is written over it");
                assert_eq!(s.composer.dictation(&dest).phase(), Phase::Transcribing);
                let take = s.composer.dictation(&dest);
                view.update(cx, |v, cx| {
                    let mut snapshot = v.snapshot().clone();
                    snapshot.store_ready = true;
                    v.set_snapshot(snapshot, cx);
                    assert!(v.receive_dictation(take, cx));
                    assert!(!v.receive_dictation(take, cx), "once");
                    assert!(matches!(v.capsule(), Some(Capsule::Closing { .. })));
                });
                assert_eq!(view.read(cx).editor().read(cx).text(), "detto");
            })
        })
        .unwrap();
}

#[test]
fn dictation_keeps_recording_across_chat_switches_and_pins_its_composer() {
    use dictation::Phase;
    let (mut app, window, shell, front_a, _view_a) = mounted("dict-a");
    let dest_a = target(&front_a);
    window
        .update(&mut app, |_, w, cx| {
            shell.update(cx, |s, cx| {
                s.composer.dictation(&dest_a).set_for_test(|st| {
                    st.phase = Phase::Recording;
                    st.started = Some(std::time::Instant::now() - std::time::Duration::from_secs(2));
                });
                // Swiping away to other chats marks dict-a hidden (not closed) and even pushes it
                // past residency::KEPT: its recording stays live and its composer stays pinned.
                let mut retained = std::collections::HashSet::from([front_a.clone()]);
                for i in 0..(crate::residency::KEPT + 3) {
                    let other = Front::here(&format!("dict-other-{i}")).unwrap();
                    retained.insert(other.clone());
                    let r = s.frame_for(&other).0.regions().workspace;
                    s.native_footer_layout(&other, Placement::Main, r, w, cx);
                }
                s.composer.retain_fronts(&retained);
                for slot in s.composer.mounted.values_mut() {
                    slot.visible = false;
                }
                s.end_composer_frame(w, cx);
                assert_eq!(s.composer.dictation(&dest_a).phase(), Phase::Recording, "swiping away must not stop recording");
                assert!(s.composer.mounted.contains_key(&dest_a), "active dictation pins its composer");

                // Closing the chat cancels its active recording cleanly.
                retained.remove(&front_a);
                s.composer.retain_fronts(&retained);
                assert!(!s.composer.takes.contains_key(&dest_a));
            })
        })
        .unwrap();
}

#[test]
fn panoramica_retries_failed_native_captures_at_rest_for_both_drafts_and_chat() {
    for name in ["new", "new:1", "ordinary"] {
        let (mut app, window, shell, front, _) = mounted(name);
        let dest = target(&front);
        let draw = |app: &mut gpui::TestAppContext| window.update(app, |_, w, cx| {
            shell.update(cx, |s, cx| {
                let r = Rect { x: 0., y: 0., w: 680., h: 720. };
                let p = ColumnPlace { scale: 0.72, ..ColumnPlace::home(r, 0., 1.) };
                let (height, _) = s.pictured_footer(&front, Placement::Main, p, w, cx);
                assert!(height > 0. && s.composer.hits.is_empty());
                // The test window has no Metal renderer. Supply its callback explicitly.
                s.composer.captures.clear();
                s.composer.mounted[&dest].picture.taken
            })
        }).unwrap();
        assert_eq!(draw(&mut app), 1);
        window.update(&mut app, |_, w, cx| shell.update(cx, |s, cx| {
            let slot = &s.composer.mounted[&dest];
            let tx = s.composer_capture(dest.clone(), slot.view.entity_id(), slot.picture.capture.unwrap(),
                s.composer_picture_look(w), w, cx);
            assert!(tx.send(None).is_ok());
        })).unwrap();
        app.run_until_parked();
        assert_eq!(draw(&mut app), 2, "no hot loop");
        assert!(shell.read_with(&app, |s, _| s.composer.mounted[&dest].picture.retry_at.is_some()));
        app.executor().advance_clock(std::time::Duration::from_millis(81));
        app.run_until_parked();
        assert!(shell.read_with(&app, |s, _| s.composer.mounted[&dest].picture.retry_at.is_none()));
        assert_eq!(draw(&mut app), 3);
    }
}

#[test]
fn panoramica_captures_hoist_outside_main_clip_and_live_picture_skips_clipped_frames() {
    let (mut app, window, shell, front, _view) = mounted("pano-clip");
    let dest = target(&front);
    let side_front = Front::here("pano-side-live").unwrap();
    let side_dest = target(&side_front);
    window
        .update(&mut app, |_, w, cx| {
            shell.update(cx, |s, cx| {
                s.frame.width = 1280.;
                s.frame.height = 860.;
                s.frame.rail = false;
                s.frame.sidebar_open = true;
                s.frame.sidebar = 260.;
                let main = s.main_clip();
                assert!(main.x >= 260., "sidebar must shift main_clip right: {main:?}");

                // Partially clipped under the sidebar (e.g. mid-swipe): live_picture must NOT
                // capture a clipped texture.
                s.composer.mounted.get_mut(&dest).unwrap().picture.clear(w);
                let clipped_col = Rect { x: 0., y: 0., w: 600., h: 800. };
                s.native_footer_element(&front, Placement::Main, clipped_col, None, 1., w, cx);
                assert!(
                    s.composer.mounted[&dest].picture.capture.is_none(),
                    "clipped live composer must not capture a sidebar-truncated texture"
                );

                // A live drag paints the editor itself even when fully in view.
                // Resume Panoramica capture at the settled width on release.
                let unclipped_main = Rect { x: main.x, y: 44., w: 600., h: 760. };
                s.resizing = Some(crate::shell::Resize::Sidebar { x0: main.x, w0: main.x });
                for width in [560., 501., 500., 422.] {
                    let moving = Rect { w: width, ..unclipped_main };
                    s.native_footer_element(&front, Placement::Main, moving, None, 1., w, cx);
                    assert!(s.composer.mounted[&dest].picture.capture.is_none());
                }
                s.resizing = None;
                s.native_footer_element(&front, Placement::Main, unclipped_main, None, 1., w, cx);
                assert!(
                    s.composer.mounted[&dest].picture.capture.is_some(),
                    "unclipped Main composer captures a live texture"
                );

                let unclipped_side = Rect { x: main.x + 420., y: 44., w: 400., h: 760. };
                s.native_footer_element(&side_front, Placement::Side, unclipped_side, None, 1., w, cx);
                assert!(
                    s.composer.mounted[&side_dest].picture.capture.is_some(),
                    "unclipped Side composer captures a live texture at home"
                );

                // Panoramica miniature capture must be hoisted into `self.composer.captures`
                // (mounted at the root outside `in_main`), never clipped by the sidebar.
                s.composer.captures.clear();
                s.composer.mounted.get_mut(&dest).unwrap().picture.dirty = true;
                let mut place = ColumnPlace::home(unclipped_main, 0., 1.);
                place.scale = 0.72;
                let (h, _) = s.pictured_footer(&front, Placement::Main, place, w, cx);
                assert!(h > 0.);
                assert_eq!(
                    s.composer.captures.len(),
                    1,
                    "pictured_footer must hoist off-screen capture to top-level composer.captures"
                );
            })
        })
        .unwrap();
}

#[test]
fn panoramica_side_windows_render_real_passive_composers_without_mounting() {
    if std::env::var_os("CADREGA_TEST_PANO_SIDE_COMPOSER").is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "composer::host::tests::panoramica_side_windows_render_real_passive_composers_without_mounting",
                "--nocapture",
            ])
            .env("CADREGA_TEST_PANO_SIDE_COMPOSER", "1")
            .env("CADREGA_NATIVE_TIMELINE", "1")
            .env("CADREGA_NATIVE_COMPOSER", "1")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "side composer panoramica subprocess failed: {} {}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    }

    assert!(enabled(), "subprocess runs with CADREGA_NATIVE_COMPOSER=1");
    let mut app = gpui::TestAppContext::single();
    let window = app.add_window(|_, _| Blank);
    let (helper, _wire) = Helper::piped();
    let shell = app.new(|cx| Shell::new(helper, cx));

    let main_front = Front::here("main-1").unwrap();
    let side_mounted_front = Front::here("side-mounted").unwrap();
    let side_a_front = Front::here("side-a").unwrap();
    let side_b_front = Front::here("side-b").unwrap();
    let side_mounted_dest = target(&side_mounted_front);
    let side_a_dest = target(&side_a_front);
    let side_b_dest = target(&side_b_front);

    window
        .update(&mut app, |_, w, cx| {
            shell.update(cx, |s, cx| {
                s.frame.width = 1440.;
                s.frame.height = 900.;
                s.frame.rail = false;
                s.frame.sidebar_open = true;
                s.frame.sidebar = 260.;
                s.current = main_front.clone();

                let mut model = crate::model::Model::new("http://127.0.0.1:1", "test").unwrap();
                let snapshot = serde_json::json!({
                    "conversations": [
                        {"id": "main-1", "title": "Main", "provider": "codex", "model": "gpt-5.4", "cwd": "/w", "state": "completed", "updatedAt": 10},
                        {"id": "side-mounted", "title": "Mounted Side", "provider": "claude", "model": "claude-opus-4-6", "cwd": "/w", "state": "completed", "updatedAt": 9},
                        {"id": "side-a", "title": "Agent A", "provider": "claude", "model": "claude-sonnet-4-6", "effort": "high", "cwd": "/w", "state": "completed", "updatedAt": 8},
                        {"id": "side-b", "title": "Agent B", "provider": "codex", "model": "gpt-5.4", "runId": "run-b", "cwd": "/w", "state": "running", "updatedAt": 7}
                    ],
                    "approvals": [],
                    "defaultCwd": "/w",
                    "providers": []
                });
                model.state.bootstrap(model.state.since(), serde_json::from_value(snapshot).unwrap());
                s.model = Some(model);

                // Seed shared local computer catalog via the main chat's store dispatch.
                let main_dest = target(&main_front);
                let _ = s.composer.store.dispatch(main_dest.clone(), ComposerIntent::Connect(1));
                let read = s.composer.store.dispatch(main_dest.clone(), ComposerIntent::ReadModels { refresh: false });
                let op = read.into_iter().next().unwrap().operation;
                let _ = s.composer.store.dispatch(
                    main_dest,
                    ComposerIntent::Complete(
                        op,
                        Ok(serde_json::json!({
                            "models": [
                                {"id": "claude-sonnet-4-6", "label": "Sonnet 4.6", "provider": "claude"},
                                {"id": "gpt-5.4", "label": "GPT-5.4", "provider": "codex"}
                            ]
                        })),
                    ),
                );
                assert!(s.composer.store.shared_revision(&ComposerComputer::Local) > 0);

                // Mount ONLY side-mounted (the one live at home); side-a and side-b stay unmounted.
                let body = Rect { x: 820., y: 44., w: 420., h: 800. };
                let col = Rect { y: body.y + crate::side::SIDE_HEADER, h: body.h - crate::side::SIDE_HEADER, ..body };
                s.native_footer_element(&side_mounted_front, Placement::Side, col, None, 1., w, cx);
                assert!(s.composer.mounted.contains_key(&side_mounted_dest));
                assert!(!s.composer.mounted.contains_key(&side_a_dest));
                assert!(!s.composer.mounted.contains_key(&side_b_dest));

                // Enter Panoramica frame 1.
                let _ = s.native_column_footers(w, cx);
                let now = std::time::Instant::now();
                let mk = |chat: &str, x: f32| crate::side_pictures::SideWindow {
                    owner: Front::here("parent").unwrap(),
                    chat: chat.into(),
                    body,
                    rect: Rect { x, y: 120., w: body.w * 0.7, h: body.h * 0.7 },
                    scale: 0.7,
                    opacity: 1.,
                };
                let w_mounted = mk("side-mounted", 300.);
                let w_a = mk("side-a", 620.);
                let w_b = mk("side-b", 940.);

                let _ = s.side_window(&w_mounted, now, w, cx);
                let _ = s.side_window(&w_a, now, w, cx);
                let _ = s.side_window(&w_b, now, w, cx);

                // Mounted side chat stays resident (`pictured = true`) while `visible = false`
                // so `end_composer_frame` keeps it alive without background SSE streams.
                assert!(s.composer.mounted[&side_mounted_dest].pictured);
                assert!(!s.composer.mounted[&side_mounted_dest].visible);

                // Unmounted side chats NEVER mount live slots or open SSE streams.
                assert!(!s.composer.mounted.contains_key(&side_a_dest));
                assert!(!s.composer.mounted.contains_key(&side_b_dest));

                // Single passive camera captures at most 1 unmounted side chat per frame, seeded
                // with real Conversation model + shared catalog.
                assert!(s.composer.camera_busy);
                let cam = s.composer.camera.as_ref().expect("passive camera created").clone();
                let cam_id = cam.entity_id();
                let cam_snap = cam.read(cx).snapshot();
                assert!(cam_snap.store_ready, "passive camera snapshot is ready for preview");
                assert!(cam_snap.catalog.is_some(), "passive camera inherits shared catalog");
                assert_eq!(
                    cam_snap.selection().map(|sel| sel.model).as_deref(),
                    Some("claude-sonnet-4-6"),
                    "passive camera shows side-a's real model"
                );
                assert!(s.composer.side_pictures.contains_key(&side_a_dest));
                assert!(
                    !s.composer.side_pictures.contains_key(&side_b_dest),
                    "only 1 unmounted side chat captured per frame"
                );
                assert!(
                    s.side.pictures.metrics.is_some(),
                    "real native composer height populates side.pictures.metrics"
                );

                // Frame 2: next unmounted side chat reuses the SAME single passive camera entity.
                let _ = s.native_column_footers(w, cx);
                let _ = s.side_window(&w_mounted, now, w, cx);
                let _ = s.side_window(&w_a, now, w, cx);
                let _ = s.side_window(&w_b, now, w, cx);
                let cam2 = s.composer.camera.as_ref().expect("same passive camera").clone();
                assert_eq!(cam2.entity_id(), cam_id, "single passive camera entity is reused");
                let cam2_snap = cam2.read(cx).snapshot();
                assert_eq!(
                    cam2_snap.selection().map(|sel| sel.model).as_deref(),
                    Some("gpt-5.4"),
                    "passive camera shows side-b's real model"
                );
                assert!(cam2_snap.footer.running, "passive camera shows side-b's real running state");
                assert!(s.composer.side_pictures.contains_key(&side_b_dest));

                // Leaving Panoramica releases the passive camera once idle, and closing a chat
                // releases its cached side picture.
                let mut kept = std::collections::HashSet::from([main_front, side_mounted_front, side_b_front]);
                s.composer.retain_fronts(&kept);
                s.composer.camera_busy = false;
                s.end_composer_frame(w, cx);
                assert!(s.composer.camera.is_none(), "passive camera drops outside Panoramica");
                assert!(
                    !s.composer.side_pictures.contains_key(&side_a_dest),
                    "closed side chat picture is released"
                );
                assert!(s.composer.side_pictures.contains_key(&side_b_dest));
                kept.clear();
                s.composer.retain_fronts(&kept);
                s.end_composer_frame(w, cx);
                assert!(s.composer.side_pictures.is_empty());
            })
        })
        .unwrap();
}

#[test]
fn mounting_and_editing_a_launcher_leaves_its_helper_asleep() {
    let dir = tempfile::tempdir().unwrap();
    let (helper, wakes) = Helper::sleeping_composer_for_test(dir.path().into());
    let mut app = gpui::TestAppContext::single();
    let window = app.add_window(|_, _| Blank);
    let shell = app.new(|cx| Shell::new(helper, cx));
    let front = Front::new_chat();
    window.update(&mut app, |_, w, cx| shell.update(cx, |s,cx| {
        let r = s.frame_for(&front).0.regions().workspace;
        s.native_footer_layout(&front, Placement::Main,r,w,cx);
    })).unwrap();
    app.run_until_parked();
    window.update(&mut app, |_, _, cx| shell.update(cx, |s,cx| {
        assert!(s.composer.store.snapshot(&target(&front)).store_ready);
        s.composer_dispatch(target(&front), ComposerIntent::Text("native only".into()), cx);
    })).unwrap();
    // A keystroke's draft is written once the typing pauses (deferred.rs).
    app.executor().advance_clock(SAVE_QUIET);
    window.update(&mut app, |_, _, cx| shell.update(cx, |s,_| {
        let binding = s.composer_binding(&target(&front)).unwrap();
        assert_eq!(binding.drafts.load("new").unwrap()["drafts"]["new"]["text"],"native only");
        assert!(!s.helper.was_started());
        assert!(matches!(wakes.try_recv(), Err(std::sync::mpsc::TryRecvError::Empty)));
    })).unwrap();
}

#[test]
fn replacing_a_native_paired_identity_revokes_its_document_and_grant() {
    use crate::broker::{model::Identity, protocol::Generation};
    let dir = tempfile::tempdir().unwrap();
    let (helper, wakes) = Helper::sleeping_composer_for_test(dir.path().into());
    let helper = Arc::new(helper);
    let pin = Pin::new(&"K".repeat(43)).unwrap();
    let bind = |n| helper.native_composer_connection(&ComposerComputer::Paired(pin.clone()), Some(Identity {
        computer: pin.clone(), incarnation:"peer".into(), generation:Generation::new("0123456789abcdef",n).unwrap(),
    })).unwrap();
    let old = bind(1);
    old.drafts.load("chat").unwrap();
    let grant = uuid::Uuid::new_v4().to_string();
    let taken = old.drafts.begin("chat",&grant,serde_json::json!({"text":"held"}),0).unwrap();
    assert_eq!(taken["yours"],true);
    let bound = bind(2);
    assert_ne!(bound.generation,old.generation);
    assert!(!old.active());
    assert!(!old.drafts.snapshot().owns("chat",&grant,taken["n"].as_u64().unwrap()));
    assert_eq!(old.drafts.load("chat").unwrap()["reason"],"notHolder");
    assert_eq!(bound.drafts.load("chat").unwrap()["attempts"]["chat"]["sending"],false);
    assert!(matches!(wakes.try_recv(), Err(std::sync::mpsc::TryRecvError::Empty)));
}

#[test]
fn replacing_a_helper_can_reopen_its_native_file_with_the_old_view_still_alive() {
    let dir = tempfile::tempdir().unwrap();
    let open = || {
        let (helper, _wakes) = Helper::sleeping_composer_for_test(dir.path().into());
        let helper = Arc::new(helper);
        let document = helper.native_composer_connection(&ComposerComputer::Local, None).unwrap();
        (helper,document)
    };
    let (old_helper, old) = open();
    old.drafts.load("chat").unwrap();
    old.drafts.save("chat",serde_json::json!({"text":"durable"}),0,1).unwrap();
    old_helper.cancel_launches();
    let (_helper,next) = open();
    assert_eq!(next.drafts.load("chat").unwrap()["drafts"]["chat"]["text"],"durable");
    assert!(!old.active());
}

/// T-A8: the height a composer was laid out at in its chat's column is kept between frames:
/// none before it is laid out, its layout's after, still there in a frame it is not in sight.
#[test]
fn a_composer_keeps_the_height_it_was_laid_out_at() {
    let mut app = gpui::TestAppContext::single();
    let window = app.add_window(|_, _| Blank);
    let (helper, _wire) = Helper::piped();
    let shell = app.new(|cx| Shell::new(helper, cx));
    let front = Front::here("footer-height").unwrap();
    window
        .update(&mut app, |_, w, cx| {
            shell.update(cx, |s, cx| {
                s.frame.width = 1280.;
                s.frame.height = 860.;
                s.current = front.clone();
                assert_eq!(s.composer.footer_height(&front), None, "not laid out yet");
                let col = Rect { x: 0., y: 44., w: 760., h: 800. };
                let (height, _) = s.native_footer_element(&front, Placement::Main, col, None, 1., w, cx);
                assert!(height > 0.);
                assert_eq!(s.composer.footer_height(&front), Some(height));
                // Out of sight a frame (no column): not visible, its height kept.
                let _ = s.native_column_footers(w, cx);
                assert!(!s.composer.measured(&front));
                assert_eq!(s.composer.footer_height(&front), Some(height));
                // On the floating card or beside, it is not its column's: the height stays.
                let card = Rect { x: 900., y: 100., w: 300., h: 200. };
                s.native_footer_element(&front, Placement::Side, card, None, 1., w, cx);
                assert_eq!(s.composer.footer_height(&front), Some(height));
            })
        })
        .unwrap();
}

/// T-A6 (I4): a composer's stream lives only while its slot is in sight in that frame: the chat
/// in front (held out of sight by a crossing included) and the one going. A chat crossed
/// through before it showed loses its stream; the chats read ahead are never mounted.
#[test]
fn no_composer_stream_outlives_its_frame() {
    if std::env::var_os("CADREGA_TEST_PANO_STREAMS").is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "composer::host::tests::no_composer_stream_outlives_its_frame", "--nocapture"])
            .env("CADREGA_TEST_PANO_STREAMS", "1")
            .env("CADREGA_NATIVE_TIMELINE", "1")
            .env("CADREGA_NATIVE_COMPOSER", "1")
            .output()
            .unwrap();
        let out = String::from_utf8_lossy(&output.stdout);
        assert!(output.status.success() && out.contains("1 passed"), "pano streams subprocess failed: {out} {}", String::from_utf8_lossy(&output.stderr));
        return;
    }
    assert!(enabled(), "subprocess runs with CADREGA_NATIVE_COMPOSER=1");
    // The hold of a cold chat is what is checked: with Reduce Motion on (this Mac's setting) a
    // crossing holds for nothing.
    crate::motion::reduced_for_test(false);
    let dir = tempfile::tempdir().unwrap();
    let (helper, _wakes) = Helper::sleeping_composer_for_test(dir.path().into());
    let mut app = gpui::TestAppContext::single();
    let window = app.add_window(|_, _| Blank);
    let shell = app.new(|cx| Shell::new(helper, cx));
    let here = |id: &str| Front::here(id).unwrap();
    let key = |id: &str| ChatKey::here(id).unwrap();
    window
        .update(&mut app, |_, w, cx| {
            shell.update(cx, |s, cx| {
                s.frame.width = 1280.;
                s.frame.height = 860.;
                s.frame.rail = false;
                s.frame.sidebar_open = false;
                s.pictures = Some(std::rc::Rc::new(std::cell::RefCell::new(crate::timeline::pictures::Book::new(futures::channel::mpsc::unbounded().0))));
                s.spaces = ["a", "b", "c", "d", "e"].iter().map(|id| here(id)).collect();
                s.current = here("a");
                s.pano_open(cx);
                let (a, b, c) = (here("a"), here("b"), here("c"));
                // One frame of the Panoramica's windows (scaled), each at its opacity.
                let frame = |s: &mut Shell, columns: &[(&Front, f32)], w: &mut Window, cx: &mut Context<Shell>| {
                    s.column.areas.clear();
                    for (front, opacity) in columns {
                        let (f, _) = s.frame_for(front);
                        let r = f.regions();
                        let home = r.chat.or(r.body).unwrap_or(r.workspace);
                        s.place_column(std::ptr::null_mut(), front, ColumnPlace { scale: 0.7, ..ColumnPlace::home(home, 0., *opacity) });
                    }
                    let _ = s.native_column_footers(w, cx);
                    s.end_composer_frame(w, cx);
                };
                let check = |s: &Shell, label: &str| {
                    for (t, slot) in &s.composer.mounted {
                        let live = slot.stream.is_some() || slot.feed.is_some() || slot.arbiter.is_some();
                        assert!(slot.visible || !live, "{label}: {t:?} keeps a stream out of sight");
                    }
                };
                frame(s, &[(&a, 1.)], w, cx);
                check(s, "a in front");
                assert!(s.composer.mounted[&target(&a)].arbiter.is_some(), "the chat in sight is connected");
                s.pano_go_to(b.clone(), 1., true, cx);
                assert!(s.pano_crossing_held(), "b has no picture: held");
                frame(s, &[(&a, 1.), (&b, 0.)], w, cx);
                check(s, "b held");
                let slot = &s.composer.mounted[&target(&b)];
                assert!(slot.visible && slot.arbiter.is_some(), "the chat in front, held out of sight, is mounted and measured");
                // On to c before b was let go: b never showed.
                s.pano_go_to(c.clone(), 1., true, cx);
                for _ in 0..2 {
                    frame(s, &[(&a, 1.), (&c, 0.)], w, cx);
                    check(s, "c held");
                }
                let slot = &s.composer.mounted[&target(&b)];
                assert!(!slot.visible && slot.stream.is_none() && slot.feed.is_none() && slot.arbiter.is_none(), "b lost its stream");
                // Read ahead up and down from c, the way the last step went first: data only.
                let ahead = s.pano_ahead();
                assert_eq!(ahead[..4], [key("d"), key("b"), key("e"), key("a")]);
                for k in &ahead {
                    let t = target(&Front::Chat(k.clone()));
                    if ["d", "e"].contains(&k.id()) {
                        assert!(!s.composer.mounted.contains_key(&t), "{k:?}, read ahead, is mounted");
                    }
                    // a is the chat going, still in sight: the others have no stream.
                    if k.id() != "a" {
                        assert!(s.composer.mounted.get(&t).is_none_or(|slot| !slot.visible && slot.stream.is_none()), "{k:?} read ahead has a stream");
                    }
                }
                // The read ahead itself, as the frame runs it (`native_frame`: nothing live in the
                // Panoramica, nothing to picture → `NativeTimeline::read_ahead`): a page of the
                // likeliest asked, no Watch (no stream of the timeline's), no composer mounted.
                let timeline = cx.new(crate::timeline::native::NativeTimeline::new);
                timeline.update(cx, |t, _| t.feed = Some(crate::timeline::feed::Feed::new("a", "client")));
                s.native = Some(timeline.clone());
                let mounted = s.composer.mounted.len();
                let read = |s: &mut Shell, w: &mut Window, cx: &mut Context<Shell>| {
                    s.column.areas.clear();
                    let _ = s.native_frame(std::ptr::null_mut(), w, cx);
                    let t = timeline.read(cx);
                    (t.reading_ahead().map(str::to_string), t.watching().map(str::to_string))
                };
                assert_eq!(read(s, w, cx), (Some("d".to_string()), None), "d's page read ahead, nothing watched");
                assert_eq!(s.composer.mounted.len(), mounted, "a read ahead mounts no composer");
                check(s, "read ahead");
                // One read in flight: the next frame asks nothing more meanwhile.
                assert_eq!(read(s, w, cx), (Some("d".to_string()), None), "one read at a time");
                // Retargeted to d: c, crossed through, lets its stream go; the read ahead follows
                // the new front, still data only.
                s.pano_go_to(here("d"), 1., true, cx);
                for _ in 0..2 {
                    frame(s, &[(&c, 1.), (&here("d"), 0.)], w, cx);
                    check(s, "d held");
                }
                assert_eq!(read(s, w, cx).1, None, "after the retarget, nothing watched");
                assert_eq!(s.pano_ahead()[..2], [key("e"), key("c")]);
                for id in ["a", "b", "e"] {
                    assert!(s.composer.mounted.get(&target(&here(id))).is_none_or(|slot| slot.stream.is_none() && slot.feed.is_none() && slot.arbiter.is_none()), "{id} keeps a stream after the retarget");
                }
            })
        })
        .unwrap();
}

/// The new chat's tray as the window builds it on this Mac's page, and «Nuovo worktree» as a
/// mark on the draft: armed, nothing is asked of the core or of Git; it goes with the project,
/// with the Computer, with «Lavora senza progetto» (the chip's «×» too), and with the message,
/// which is the one that asks for the worktree (`conversation.create`).
#[test]
fn the_tray_follows_the_launchers_project_and_a_worktree_is_only_a_mark_until_the_message_is_sent() {
    use picker::tray::{GitFacts, TrayCommit};
    let dir = tempfile::tempdir().unwrap();
    let (mut app, window, shell, _helper, front) = typing_on_disk(dir.path());
    let t = target(&front);
    let folder = |name: &str| {
        let path = dir.path().join(name);
        std::fs::create_dir_all(&path).unwrap();
        path.to_string_lossy().to_string()
    };
    let (renteq, other) = (folder("Renteq"), folder("Cadrega-3"));
    let tray = |s: &mut Shell, w: &mut Window, cx: &mut Context<Shell>| {
        let r = s.frame_for(&front).0.regions().workspace;
        let (view, layout) = s.native_footer_layout(&front, Placement::Main, r, w, cx);
        let chips: Vec<_> = layout.tray.as_ref().expect("a new chat has its tray").1.iter().map(|(item, _)| *item).collect();
        (view.read(cx).tray.clone().unwrap(), chips)
    };
    let choose = |s: &mut Shell, choice: TrayCommit, w: &mut Window, cx: &mut Context<Shell>| s.composer_event(&t, &ComposerViewEvent::TrayChoice(choice), w, cx);
    window.update(&mut app, |_, w, cx| shell.update(cx, |s, cx| {
        use layout::TrayItem::{More, Project};
        // Without a project: «Senza progetto», and no «•••».
        s.sidebar.directory = cadrega_sidebar::NO_PROJECT.into();
        let (spec, chips) = tray(s, w, cx);
        assert_eq!((spec.project.clone(), spec.more, spec.worktree.clone()), (None, false, None));
        assert_eq!(spec.project_label(), "Senza progetto");
        assert_eq!(chips, vec![Project]);
        // A project of this Mac's: its name, then «•••».
        s.sidebar.directory = renteq.clone();
        let (spec, chips) = tray(s, w, cx);
        assert_eq!((spec.project.as_deref(), spec.more, spec.worktree.clone()), (Some("Renteq"), true, None));
        assert_eq!(chips, vec![Project, More]);
        // «•••» pressed: «Impostazioni aggiuntive» opens on that project, waiting for Git.
        s.composer_event(&t, &ComposerViewEvent::Tray(More), w, cx);
        let view = s.composer.view(&t).cloned().unwrap();
        let more = view.read(cx).tray_more(cx).expect("the card is open");
        assert_eq!((more.project.as_str(), more.cwd.as_str(), more.worktree), ("Renteq", renteq.as_str(), false));
        // «Nuovo worktree» on: a mark, and the pill says it. Nothing leaves the composer.
        let before = s.composer.store.snapshot(&t).revision;
        choose(s, TrayCommit::Worktree(true), w, cx);
        assert_eq!(s.pending_worktree(&t), Some(&PendingWorktree { cwd: renteq.clone(), base_branch: None }));
        assert_eq!(view.read(cx).popover(), Some(PopoverKind::More), "the card stays open");
        let (spec, chips) = tray(s, w, cx);
        assert_eq!(spec.worktree, Some(layout::TrayWorktree { base: None }));
        assert_eq!(chips, vec![Project, More]);
        let snap = s.composer.store.snapshot(&t);
        assert_eq!((snap.revision, snap.worktree.clone(), snap.sending), (before, None, false), "nothing asked, nothing sent");
        // The branch it starts from: kept with the mark. Never a checkout of the project.
        choose(s, TrayCommit::Base("main".into()), w, cx);
        assert_eq!(s.pending_worktree(&t).and_then(|p| p.base_branch.as_deref()), Some("main"));
        assert_eq!(tray(s, w, cx).0.worktree, Some(layout::TrayWorktree { base: Some("main".into()) }));
        assert!(s.composer.switched_branch.is_empty());
        // With a worktree armed a checkout is refused before it is asked.
        choose(s, TrayCommit::Checkout { branch: "main".into(), create: false }, w, cx);
        assert!(s.composer.switched_branch.is_empty());
        // Off again: no mark, and no branch left behind for the next time.
        choose(s, TrayCommit::Worktree(false), w, cx);
        assert_eq!(s.pending_worktree(&t), None);
        choose(s, TrayCommit::Base("main".into()), w, cx);
        assert_eq!(s.pending_worktree(&t), None, "a branch without a worktree armed marks nothing");
        choose(s, TrayCommit::Worktree(true), w, cx);
        assert_eq!(s.pending_worktree(&t).map(|p| p.base_branch.clone()), Some(None));
        // A folder that turns out to be no repository cannot be armed: Git's answer says so.
        view.update(cx, |v, cx| {
            v.tray_git(&renteq, GitFacts::NotGit, w, cx);
            assert!(v.tray_more(cx).is_some_and(|m| !m.worktree && m.refusal().is_some()));
            v.close_popover(cx);
        });
        // Another project chosen in the sidebar: what was armed for the first is armed no more,
        // and does not come back with it.
        choose(s, TrayCommit::Worktree(true), w, cx);
        s.sidebar.directory = other.clone();
        let (spec, _) = tray(s, w, cx);
        assert_eq!((spec.project.as_deref(), spec.worktree.clone()), (Some("Cadrega-3"), None));
        s.sidebar.directory = renteq.clone();
        assert_eq!(tray(s, w, cx).0.worktree, None);
        assert_eq!(s.pending_worktree(&t), None);
        // The project chip's «×»: without a project at once, with no menu, and no worktree.
        choose(s, TrayCommit::Worktree(true), w, cx);
        choose(s, TrayCommit::Projectless, w, cx);
        assert_eq!(s.sidebar.directory, cadrega_sidebar::NO_PROJECT);
        assert_eq!(s.pending_worktree(&t), None);
        let (spec, chips) = tray(s, w, cx);
        assert_eq!((spec.project, spec.more, spec.worktree), (None, false, None));
        assert_eq!(chips, vec![Project]);
        assert_eq!(view.read(cx).popover(), None, "no menu opened");
        // A project chosen in «Cerca progetti», then this Mac chosen in «Lavora in»: each starts clean.
        s.sidebar.directory = renteq.clone();
        choose(s, TrayCommit::Worktree(true), w, cx);
        choose(s, TrayCommit::Project(other.clone()), w, cx);
        assert_eq!((s.sidebar.directory.as_str(), s.pending_worktree(&t)), (other.as_str(), None));
        choose(s, TrayCommit::Worktree(true), w, cx);
        choose(s, TrayCommit::Machine(None), w, cx);
        assert_eq!(s.pending_worktree(&t), None);
    })).unwrap();
    // Armed from a branch, then the first message sent: the send carries the worktree, and the
    // draft is armed no more.
    window.update(&mut app, |_, w, cx| shell.update(cx, |s, cx| {
        s.sidebar.directory = renteq.clone();
        choose(s, TrayCommit::Worktree(true), w, cx);
        choose(s, TrayCommit::Base("main".into()), w, cx);
        let pick = serde_json::from_value(serde_json::json!({"provider":"codex","model":"m","effort":"high","fast":false})).unwrap();
        s.composer_dispatch(t.clone(), ComposerIntent::Pick(pick), cx);
        s.composer_dispatch(t.clone(), ComposerIntent::Notice(None), cx);
        s.composer_dispatch(t.clone(), ComposerIntent::Text("Fix login modal".into()), cx);
        s.composer_event(&t, &ComposerViewEvent::Submit { from_keyboard: true }, w, cx);
        let snap = s.composer.store.snapshot(&t);
        assert!(snap.sending);
        assert_eq!((snap.cwd.as_deref(), snap.projectless), (Some(renteq.as_str()), false));
        assert_eq!(snap.worktree, Some(attempts::WorktreeLaunch { base_branch: Some("main".into()) }));
        assert_eq!(s.pending_worktree(&t), None, "sent with the message: the next new chat starts with none");
        assert_eq!(tray(s, w, cx).0.worktree, None);
    })).unwrap();
    let mut ticks = 0;
    while app.executor().tick() {
        ticks += 1;
        assert!(ticks < 100_000);
    }
    window.update(&mut app, |_, _, cx| shell.update(cx, |s, _| {
        let stored = s.composer_binding(&t).unwrap().drafts.load("new").unwrap();
        let content = &stored["attempts"]["new"]["attempt"]["content"];
        assert_eq!(content["text"], "Fix login modal", "{stored}");
        assert_eq!(content["cwd"], renteq.as_str(), "{stored}");
        assert_eq!(content["worktree"], serde_json::json!({"baseBranch":"main"}), "the attempt keeps it, for a retry: {stored}");
    })).unwrap();
}

#[test]
fn git_branches_answer_reads_as_the_branches_card_lists_it() {
    use picker::tray::{Branches, GitFacts};
    let answer = serde_json::json!({ "current": "feat/x", "branches": ["main", "feat/x"], "dirtyFiles": 3 });
    assert_eq!(Branches::from_answer(&answer), Some(Branches { current: Some("feat/x".into()), all: vec!["main".into(), "feat/x".into()], dirty: 3 }));
    // `dirtyFiles` is left out when nothing is uncommitted.
    assert_eq!(Branches::from_answer(&serde_json::json!({ "current": "main", "branches": ["main"] })).map(|b| b.dirty), Some(0));
    // A folder that is no repository answers `null`; a core that cannot be asked is not that.
    assert_eq!(Branches::from_answer(&serde_json::Value::Null), None);
    assert_eq!(GitFacts::of(Ok(serde_json::Value::Null)), GitFacts::NotGit);
    assert_eq!(GitFacts::of(Err("offline".into())), GitFacts::Unavailable);
    assert!(matches!(GitFacts::of(Ok(answer)), GitFacts::Ready(b) if b.all.len() == 2));
}

#[test]
fn floating_above_holes_keep_tray_and_diff_margins_open() {
    let metrics = crate::composer::TextMetrics::fixed(0.55);
    let snap = ComposerSnapshot::default();
    // 1. New chat with inset floating tray: flat bottom at card_top, inset from card edges.
    let tray_layout = layout::measure(
        &snap,
        &LayoutConstraints {
            placement: Placement::Floating,
            width: 700.,
            container_width: 700.,
            started: false,
            tray: Some(layout::TraySpec {
                projectless: false,
                project: Some("Cadrega-3".into()),
                machine: Some("Locale".into()),
                branch: Some("main".into()),
                more: true,
                worktree: None,
            }),
            ..Default::default()
        },
        &metrics,
    );
    let (tray_r, _) = tray_layout.tray.as_ref().expect("floating new chat has a tray");
    assert!(tray_r.x > 0., "tray must be inset from the card edge");
    assert!(tray_r.y >= 2., "tray reserves room for its outer top ring inside the footer clip");
    let footer_x = 100.;
    let footer_y = 500.;
    let card_top = footer_y + tray_layout.ground_top();
    let tray_holes = layout_above_holes(&tray_layout, 19., 16., 999., footer_x, footer_y, card_top);
    assert_eq!(tray_holes.len(), 1);
    let ear = tray_holes[0];
    assert_eq!(ear.bottom_r, 0., "tray ear meets the card square");
    assert_eq!(ear.top_r, 20., "tray top radius includes the 1 px outer ring");
    assert!((ear.rect[0] - (footer_x + tray_r.x - 1.)).abs() < 1e-3);
    assert!(ear.rect[1] >= footer_y, "tray top ring sits inside the footer bounds");
    assert!(ear.rect[0] > footer_x, "left margin beside the inset ear stays uncovered");
    assert!(ear.rect[0] + ear.rect[2] < footer_x + 700., "right margin beside the inset ear stays uncovered");
    assert!(((ear.rect[1] + ear.rect[3]) - card_top).abs() < 1e-3, "tray ear ends at card_top");

    // 2. Started chat with centred live-diff pill: side margins and gap above card stay open.
    let diff_layout = layout::measure(
        &snap,
        &LayoutConstraints {
            placement: Placement::Floating,
            width: 700.,
            container_width: 700.,
            started: true,
            above: layout::Above { diff: Some(210.), ..Default::default() },
            ..Default::default()
        },
        &metrics,
    );
    let card_top = footer_y + diff_layout.ground_top();
    let diff_holes = layout_above_holes(&diff_layout, 19., 16., 999., footer_x, footer_y, card_top);
    assert_eq!(diff_holes.len(), 1);
    let pill = diff_holes[0];
    assert!((pill.rect[2] - 214.).abs() < 1e-3, "pill hole fits 210 px + 2*2 px ring");
    assert!(pill.rect[0] > footer_x + 200., "left side beside centred pill stays transparent");
    assert!(pill.rect[1] + pill.rect[3] < card_top, "gap between pill and card stays transparent");
    assert_eq!(pill.top_r, pill.bottom_r);

    // 3. Expanded chat (all bands already inside the card top): no extra holes emitted.
    let expanded = layout_above_holes(&diff_layout, 19., 16., 999., footer_x, footer_y, footer_y - 40.);
    assert!(expanded.is_empty());
}

/// Wave 8 bug 2: one composer's writes to its drafts store go in the order it emitted them,
/// whatever order the executor starts their tasks in. Reads take no place; another composer's
/// writes, and this composer's on a newer connection, never wait for these.
#[test]
fn a_composers_draft_writes_go_in_the_order_it_emitted_them() {
    let app = gpui::TestAppContext::single();
    let executor = app.executor();
    let chat = |id: &str| ComposerTarget { computer: ComposerComputer::Local, place: ComposerPlace::Chat(id.into()) };
    let (a, b) = (chat("a"), chat("b"));
    let effect = |target: &ComposerTarget, generation, action| ComposerEffect {
        operation: Operation { target: target.clone(), op_id: 0, revision: 0, generation },
        action,
    };
    let save = || Effect::Persist { draft: serde_json::Value::Null, clears: 0 };
    let forget = || Effect::Forget { id: "held".into(), restore: false };
    let mut order = DraftOrder::default();
    assert!(order.turn(&effect(&a, 1, Effect::LoadDraft)).is_none());
    assert!(order.turn(&effect(&a, 1, Effect::Claim("held".into()))).is_none());
    let first = order.turn(&effect(&a, 1, save())).unwrap();
    let log = Arc::new(Mutex::new(Vec::new()));
    let mut tasks = Vec::new();
    for (name, turn) in [
        ("save", order.turn(&effect(&a, 1, save()))),
        ("forget", order.turn(&effect(&a, 1, forget()))),
        ("b", order.turn(&effect(&b, 1, save()))),
        ("a on a new connection", order.turn(&effect(&a, 2, save()))),
    ] {
        let (log, turn) = (log.clone(), turn.unwrap());
        tasks.push(executor.spawn(async move {
            let turn = turn.wait().await;
            log.lock().unwrap().push(name);
            drop(turn);
        }));
    }
    executor.run_until_parked();
    let mut free = log.lock().unwrap().clone();
    free.sort();
    assert_eq!(free, ["a on a new connection", "b"], "only a's writes wait for its first");
    drop(first);
    executor.run_until_parked();
    assert_eq!(log.lock().unwrap()[2..], ["save", "forget"]);
    order.forget(&a);
    assert!(order.turn(&effect(&a, 2, save())).unwrap().after.is_none());
}

/// Wave 8 bug 2 end to end on the real store (its mock key): typed, sent at once, swiped to
/// another chat and back, every task stepped one at a time. The composer never says
/// «Salvataggio della bozza non riuscito», and the store ends with the sent text in its attempt.
#[test]
fn typed_sent_and_swiped_away_at_once_never_says_the_draft_was_not_saved() {
    let dir = tempfile::tempdir().unwrap();
    let (helper, _wakes) = Helper::sleeping_composer_for_test(dir.path().into());
    let mut app = gpui::TestAppContext::single();
    let window = app.add_window(|_, _| Blank);
    let shell = app.new(|cx| Shell::new(helper, cx));
    let front = Front::new_chat();
    let other = Front::here("altra").unwrap();
    let t = target(&front);
    window.update(&mut app, |_, w, cx| shell.update(cx, |s, cx| {
        let r = s.frame_for(&front).0.regions().workspace;
        s.native_footer_layout(&front, Placement::Main, r, w, cx);
    })).unwrap();
    app.run_until_parked();
    let folder = dir.path().to_string_lossy().to_string();
    window.update(&mut app, |_, w, cx| shell.update(cx, |s, cx| {
        assert!(s.composer.store.snapshot(&t).store_ready);
        s.composer.store.dispatch(t.clone(), ComposerIntent::Place { cwd: Some(folder), projectless: false, worktree: None });
        let pick = serde_json::from_value(serde_json::json!({"provider":"codex","model":"m","effort":"high","fast":false})).unwrap();
        s.composer_dispatch(t.clone(), ComposerIntent::Pick(pick), cx);
        s.composer_dispatch(t.clone(), ComposerIntent::Notice(None), cx);
        // Typed and sent in the same breath: the keystroke's save and the send both on their way.
        s.composer_dispatch(t.clone(), ComposerIntent::Text("ciao".into()), cx);
        s.composer_dispatch(t.clone(), ComposerIntent::Submit { from_keyboard: true, mode: attempts::AttemptMode::NextTurn, computer_name: String::new() }, cx);
        assert!(s.composer.store.snapshot(&t).sending);
        // Swiped: another chat in front, this composer out of sight loses its stream and feed.
        for slot in s.composer.mounted.values_mut() { slot.visible = false; }
        let r = s.frame_for(&other).0.regions().workspace;
        s.native_footer_layout(&other, Placement::Main, r, w, cx);
        s.end_composer_frame(w, cx);
        assert!(s.composer.mounted[&t].arbiter.is_none());
    })).unwrap();
    let step = |app: &mut gpui::TestAppContext| {
        let mut ticks = 0;
        while app.executor().tick() {
            ticks += 1;
            assert!(ticks < 100_000);
            let notice = window.update(app, |_, _, cx| shell.read(cx).composer.store.snapshot(&t).notice).unwrap();
            assert_ne!(notice.as_deref(), Some(SAVE_FAILED), "after {ticks} steps");
        }
    };
    step(&mut app);
    // Back on the first chat: it connects again and reads its draft.
    window.update(&mut app, |_, w, cx| shell.update(cx, |s, cx| {
        let r = s.frame_for(&front).0.regions().workspace;
        s.native_footer_layout(&front, Placement::Main, r, w, cx);
    })).unwrap();
    step(&mut app);
    window.update(&mut app, |_, _, cx| shell.update(cx, |s, _| {
        let snap = s.composer.store.snapshot(&t);
        assert_ne!(snap.notice.as_deref(), Some(SAVE_FAILED));
        assert_eq!(snap.draft.text, "");
        let stored = s.composer_binding(&t).unwrap().drafts.load("new").unwrap();
        assert!(stored["drafts"].get("new").is_none(), "{stored}");
        assert_eq!(stored["attempts"]["new"]["attempt"]["content"]["text"], "ciao", "{stored}");
    })).unwrap();
}

/// A new chat's composer on the real drafts archive (its mock key), loaded and ready: the shell,
/// its window, its helper and the composer's target.
fn typing_on_disk(dir: &std::path::Path) -> (gpui::TestAppContext, gpui::WindowHandle<Blank>, Entity<Shell>, Arc<Helper>, Front) {
    let (helper, _wakes) = Helper::sleeping_composer_for_test(dir.into());
    let mut app = gpui::TestAppContext::single();
    let window = app.add_window(|_, _| Blank);
    let shell = app.new(|cx| Shell::new(helper, cx));
    let front = Front::new_chat();
    window.update(&mut app, |_, w, cx| shell.update(cx, |s, cx| {
        s.frame.width = 1280.;
        s.frame.height = 860.;
        let r = s.frame_for(&front).0.regions().workspace;
        s.native_footer_layout(&front, Placement::Main, r, w, cx);
    })).unwrap();
    app.run_until_parked();
    let helper = window.update(&mut app, |_, _, cx| {
        assert!(shell.read(cx).composer.store.snapshot(&target(&front)).store_ready);
        shell.read(cx).helper.clone()
    }).unwrap();
    (app, window, shell, helper, front)
}

fn sealed_writes(app: &mut gpui::TestAppContext, window: gpui::WindowHandle<Blank>, shell: &Entity<Shell>, t: &ComposerTarget) -> u64 {
    window.update(app, |_, _, cx| shell.read(cx).composer_binding(t).unwrap().drafts.writes().unwrap()).unwrap()
}

fn stored_text(app: &mut gpui::TestAppContext, window: gpui::WindowHandle<Blank>, shell: &Entity<Shell>, t: &ComposerTarget) -> serde_json::Value {
    window.update(app, |_, _, cx| {
        shell.read(cx).composer_binding(t).unwrap().drafts.load(&t.draft_key()).unwrap()["drafts"][t.draft_key().as_ref()]["text"].clone()
    }).unwrap()
}

/// GPUI audit #1: ten quick keystrokes are one sealed write of the drafts archive (not ten, each
/// with its two `fsync`), the last text, once the typing pauses. Quit's wait (`flush_edits`) sees
/// it from the first keystroke, and the write needs nothing of the UI thread: here only the
/// background executor runs, as while quit blocks the UI thread. Its answer then changes nothing
/// shown: no snapshot for the view, no frame of the window.
#[test]
fn ten_keystrokes_are_one_sealed_write_even_with_the_ui_thread_blocked() {
    let dir = tempfile::tempdir().unwrap();
    let (mut app, window, shell, helper, front) = typing_on_disk(dir.path());
    let t = target(&front);
    let before = sealed_writes(&mut app, window, &shell, &t);
    let mut text = String::new();
    for c in "ciao mondo".chars() {
        text.push(c);
        window.update(&mut app, |_, _, cx| shell.update(cx, |s, cx| s.composer_dispatch(t.clone(), ComposerIntent::Text(text.clone()), cx))).unwrap();
        app.executor().advance_clock(std::time::Duration::from_millis(40));
    }
    assert_eq!(text.chars().count(), 10);
    assert_eq!(sealed_writes(&mut app, window, &shell, &t), before, "nothing written while the keys come");
    assert!(helper.edit_revisions().iter().any(|(x, _)| *x == t), "quit waits for this draft from the first keystroke");
    // Watched from here: what the save's answer makes the view and the window draw.
    let frames = std::rc::Rc::new(std::cell::Cell::new(0));
    let view = window.update(&mut app, |_, _, cx| shell.read(cx).composer.mounted[&t].view.clone()).unwrap();
    app.update(|cx| {
        let f = frames.clone();
        cx.observe(&shell, move |_, _| f.set(f.get() + 1)).detach();
        let f = frames.clone();
        cx.observe(&view, move |_, _| f.set(f.get() + 1)).detach();
    });
    // Quit: the UI thread waits in `flush_edits`; only the background executor runs.
    let start = app.executor().now();
    let mut steps = 0;
    while helper.edit_revisions().iter().any(|(x, _)| *x == t) {
        while app.dispatcher.tick(true) {}
        if helper.edit_revisions().iter().any(|(x, _)| *x == t) {
            assert!(app.dispatcher.advance_clock_to_next_delayed(), "the write waits for nothing of the UI thread");
        }
        steps += 1;
        assert!(steps < 50);
    }
    assert!(app.executor().now().saturating_duration_since(start) <= SAVE_QUIET, "within the pause");
    assert_eq!(sealed_writes(&mut app, window, &shell, &t), before + 1, "one write for the burst");
    assert_eq!(stored_text(&mut app, window, &shell, &t), "ciao mondo");
    // The UI thread again: the save's answer arrives and changes nothing shown.
    app.run_until_parked();
    assert_eq!(frames.get(), 0, "a save's answer asks no frame");
    window.update(&mut app, |_, _, cx| shell.update(cx, |s, _| {
        assert_eq!(s.composer.mounted[&t].picture.taken, 0);
        assert!(s.composer.store.evict(&t), "answered: nothing pending, nothing unsaved");
    })).unwrap();
}

/// What must not wait for the pause writes the typed draft at once, the clock still: another
/// chat in front (the composer out of sight), and a send (the save before the send, in order).
#[test]
fn a_swipe_or_a_send_writes_the_typed_draft_at_once() {
    let dir = tempfile::tempdir().unwrap();
    let (mut app, window, shell, _helper, front) = typing_on_disk(dir.path());
    let t = target(&front);
    let other = Front::here("altra").unwrap();
    window.update(&mut app, |_, w, cx| shell.update(cx, |s, cx| {
        s.composer_dispatch(t.clone(), ComposerIntent::Text("bozza".into()), cx);
        for slot in s.composer.mounted.values_mut() { slot.visible = false; }
        let r = s.frame_for(&other).0.regions().workspace;
        s.native_footer_layout(&other, Placement::Main, r, w, cx);
        s.end_composer_frame(w, cx);
    })).unwrap();
    app.run_until_parked();
    assert_eq!(stored_text(&mut app, window, &shell, &t), "bozza", "written when the composer left the screen");

    let folder = dir.path().to_string_lossy().to_string();
    window.update(&mut app, |_, w, cx| shell.update(cx, |s, cx| {
        let r = s.frame_for(&front).0.regions().workspace;
        s.native_footer_layout(&front, Placement::Main, r, w, cx);
        s.composer.store.dispatch(t.clone(), ComposerIntent::Place { cwd: Some(folder), projectless: false, worktree: None });
        let pick = serde_json::from_value(serde_json::json!({"provider":"codex","model":"m","effort":"high","fast":false})).unwrap();
        s.composer_dispatch(t.clone(), ComposerIntent::Pick(pick), cx);
    })).unwrap();
    app.run_until_parked();
    let before = sealed_writes(&mut app, window, &shell, &t);
    window.update(&mut app, |_, _, cx| shell.update(cx, |s, cx| {
        s.composer_dispatch(t.clone(), ComposerIntent::Text("bozza inviata".into()), cx);
        s.composer_dispatch(t.clone(), ComposerIntent::Submit { from_keyboard: true, mode: attempts::AttemptMode::NextTurn, computer_name: String::new() }, cx);
    })).unwrap();
    app.run_until_parked();
    window.update(&mut app, |_, _, cx| shell.update(cx, |s, _| {
        let snap = s.composer.store.snapshot(&t);
        assert_ne!(snap.notice.as_deref(), Some(SAVE_FAILED));
        assert!(s.composer.deferred.get(&t).is_none_or(|w| !w.waiting()), "nothing left waiting for the pause");
        let stored = s.composer_binding(&t).unwrap().drafts.load("new").unwrap();
        assert_eq!(stored["attempts"]["new"]["attempt"]["content"]["text"], "bozza inviata", "{stored}");
    })).unwrap();
    // The typed draft, then the send (and its outcome, the held send failing with no core here).
    assert!(sealed_writes(&mut app, window, &shell, &t) >= before + 2, "the typed draft, then the send");
}

/// An input method's open composition (marked text) is not written: the typed draft waits for
/// the composition to close, then is written once.
#[test]
fn marked_text_is_not_written_until_its_composition_closes() {
    use gpui::EntityInputHandler;
    let dir = tempfile::tempdir().unwrap();
    let (mut app, window, shell, _helper, front) = typing_on_disk(dir.path());
    let t = target(&front);
    let before = sealed_writes(&mut app, window, &shell, &t);
    let editor = window.update(&mut app, |_, _, cx| shell.read(cx).composer.mounted[&t].view.read(cx).editor().clone()).unwrap();
    for marked in ["k", "か", "かn", "かな"] {
        window.update(&mut app, |_, w, cx| editor.update(cx, |e, cx| e.replace_and_mark_text_in_range(None, marked, None, w, cx))).unwrap();
        app.executor().advance_clock(std::time::Duration::from_millis(60));
    }
    assert_eq!(window.update(&mut app, |_, _, cx| shell.read(cx).composer.store.snapshot(&t).draft.text).unwrap(), "かな", "the store follows the field");
    app.executor().advance_clock(SAVE_QUIET * 3);
    assert_eq!(sealed_writes(&mut app, window, &shell, &t), before, "nothing written while composing");
    window.update(&mut app, |_, w, cx| editor.update(cx, |e, cx| e.unmark_text(w, cx))).unwrap();
    app.executor().advance_clock(SAVE_QUIET);
    assert_eq!(sealed_writes(&mut app, window, &shell, &t), before + 1);
    assert_eq!(stored_text(&mut app, window, &shell, &t), "かな");
}

/// The live composer takes no GPU picture at each keystroke: drawn as it is while typed in, its
/// picture is taken at the first frame after the typing pauses (one frame asked for it), once.
#[test]
fn a_live_composer_takes_its_picture_once_the_typing_pauses() {
    let dir = tempfile::tempdir().unwrap();
    let (mut app, window, shell, _helper, front) = typing_on_disk(dir.path());
    let t = target(&front);
    let frame = |app: &mut gpui::TestAppContext| window.update(app, |_, w, cx| shell.update(cx, |s, cx| {
        s.frame.rail = false;
        s.frame.sidebar_open = false;
        let main = s.main_clip();
        let col = Rect { x: main.x, y: main.y, w: 700., h: (main.h - 20.).min(760.) };
        s.native_footer_element(&front, Placement::Floating, col, None, 1., w, cx);
        s.composer.mounted[&t].picture.taken
    })).unwrap();
    let first = frame(&mut app);
    assert!(first >= 1, "a picture of the composer at rest");
    assert_eq!(frame(&mut app), first, "nothing changed: no new picture");
    let asked = std::rc::Rc::new(std::cell::Cell::new(0));
    app.update(|cx| {
        let a = asked.clone();
        cx.observe(&shell, move |_, _| a.set(a.get() + 1)).detach();
    });
    for (i, text) in ["c", "ci", "cia", "ciao"].into_iter().enumerate() {
        window.update(&mut app, |_, _, cx| shell.update(cx, |s, cx| s.composer_dispatch(t.clone(), ComposerIntent::Text(text.into()), cx))).unwrap();
        assert_eq!(frame(&mut app), first, "keystroke {i}: drawn live, no picture taken");
        app.executor().advance_clock(std::time::Duration::from_millis(50));
    }
    let typed = asked.get();
    app.executor().advance_clock(SAVE_QUIET);
    assert_eq!(asked.get(), typed + 1, "one frame asked once the typing paused (the save's answer asks none)");
    assert_eq!(frame(&mut app), first + 1, "the picture, taken once");
    assert_eq!(frame(&mut app), first + 1);
}

// Draw the mounted composer's actual popover in the test window (no native panel in headless GPUI).
struct CatalogPanel(Entity<picker::PickerView>);
impl Render for CatalogPanel {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        self.0.clone()
    }
}

fn catalog_bootstrap(model: &mut crate::model::Model) {
    let snapshot = serde_json::json!({
        "conversations": [{"id":"neon","title":"Neon","provider":"antigravity","model":"gemini-4-neon",
            "effort":"xhigh","cwd":"/w","state":"completed","updatedAt":10}],
        "approvals":[], "defaultCwd":"/w", "providers":[]
    });
    model.state.bootstrap(model.state.since(), serde_json::from_value(snapshot).unwrap());
}

fn catalog_layout(s: &mut Shell, w: &mut Window, cx: &mut Context<Shell>) -> Entity<ComposerView> {
    let front = Front::here("neon").unwrap();
    assert_eq!(s.current, front);
    let r = s.frame_for(&front).0.regions().workspace;
    s.native_footer_layout(&front, Placement::Main, r, w, cx).0
}

fn reply_models(s: &mut Shell, result: Result<Value, String>, cx: &mut Context<Shell>) {
    let reads = s.composer.held_model_reads.as_mut().unwrap();
    assert_eq!(reads.len(), 1);
    let read = reads.pop().unwrap();
    assert!(matches!(read.action, Effect::Rpc { method: "models.list", params } if params["refresh"] == false));
    assert_eq!(read.operation.target, target(&s.current));
    s.composer_dispatch(target(&s.current), ComposerIntent::Complete(read.operation, result), cx);
}

fn catalog_shell(app: &mut gpui::TestAppContext) -> Entity<Shell> {
    let (helper, _) = Helper::piped();
    helper.enable_composer_for_test();
    app.new(|cx| {
        let mut s = Shell::new(helper, cx);
        s.current = Front::here("neon").unwrap();
        s.frame.width = 1280.;
        s.frame.height = 860.;
        let mut model = crate::model::Model::new("http://127.0.0.1:1", "test").unwrap();
        catalog_bootstrap(&mut model);
        s.model = Some(model);
        s.composer.held_model_reads = Some(Vec::new());
        s
    })
}

#[gpui::test]
fn cli_push_and_completion_update_an_open_picker_and_force_a_model_refresh(app: &mut gpui::TestAppContext) {
    use super::super::ui_tests::progressive_models;
    use picker::model::ModelRow;
    let shell = catalog_shell(app);
    let (_, cx) = app.add_window_view(|_, _| Blank);
    cx.update(|window, cx| shell.update(cx, |s, cx| {
        let view = catalog_layout(s, window, cx);
        reply_models(s, Ok(progressive_models(true)), cx);
        view.update(cx, |v, cx| v.toggle(PopoverKind::Model, window, cx));
        let panel = view.read(cx).picker_view().unwrap();
        panel.update(cx, |v, _| {
            let PickerState::Model(m) = &mut v.state else { panic!() };
            m.toggle_models();
        });
        let mut versions = serde_json::json!({"versions":[{"provider":"antigravity","label":"Gemini",
            "installed":"1.0", "latest":"2.0", "newer":true, "updating":true}]});
        s.receive_cli_versions(&serde_json::json!({"type":"provider.versions","versions":versions}), None, cx);
        let Some(PickerState::Model(m)) = view.read(cx).picker(cx) else { panic!() };
        assert!(m.rows.iter().any(|r| matches!(r, ModelRow::CliUpdate { updating: true, .. })));
        versions["versions"][0]["installed"] = "2.0".into();
        versions["versions"][0]["newer"] = false.into();
        versions["versions"][0]["updating"] = false.into();
        s.receive_cli_versions(&versions, Some("antigravity"), cx);
        s.receive_cli_versions(&versions, None, cx);
        let read = s.composer.held_model_reads.as_mut().unwrap().pop().unwrap();
        assert!(matches!(read.action, Effect::Rpc { method: "models.list", params } if params["refresh"] == true));
        s.composer_dispatch(target(&s.current), ComposerIntent::Complete(read.operation, Ok(progressive_models(true))), cx);
        let Some(PickerState::Model(m)) = view.read(cx).picker(cx) else { panic!() };
        assert!(m.rows.iter().any(|r| matches!(r, ModelRow::CliUpdate { updated: true, updating: false, .. })));
        assert_eq!(view.read(cx).picker_view().unwrap(), panel);
    }));
}

#[gpui::test]
fn accounts_revision_refreshes_visible_composer_without_switching_chat(app: &mut gpui::TestAppContext) {
    use super::super::ui_tests::progressive_models;
    let shell = catalog_shell(app);
    let (panel, cx) = app.add_window_view(|w, cx| shell.update(cx, |s, cx| {
        let view = catalog_layout(s, w, cx);
        reply_models(s, Ok(progressive_models(false)), cx);
        view.update(cx, |v, cx| v.toggle(PopoverKind::Model, w, cx));
        CatalogPanel(view.read(cx).picker_view().unwrap())
    }));
    cx.run_until_parked();
    assert!(cx.debug_bounds("mp-heading").is_some());
    assert!(cx.debug_bounds("mp-range").is_none());
    cx.update(|w, cx| shell.update(cx, |s, cx| {
        // Opening with the partial catalog does a warm read, which may still be partial.
        reply_models(s, Ok(progressive_models(false)), cx);
        let view = catalog_layout(s, w, cx);
        assert!(s.composer.held_model_reads.as_ref().unwrap().is_empty());
        let side = Front::here("side-neon").unwrap();
        let col = s.frame_for(&side).0.regions().workspace;
        let peer = s.native_footer_layout(&side, Placement::Side, col, w, cx).0;
        let read = s.composer.held_model_reads.as_mut().unwrap().pop().unwrap();
        assert_eq!(read.operation.target, target(&side));
        s.composer_dispatch(target(&side), ComposerIntent::Complete(read.operation, Ok(progressive_models(false))), cx);
        assert_eq!(peer.read(cx).snapshot().catalog.as_ref().unwrap().models.len(), 1);
        s.model.as_mut().unwrap().state.apply_push(&Push::Accounts { needs: None });
        assert_eq!(catalog_layout(s, w, cx), view);
        reply_models(s, Ok(progressive_models(true)), cx);
        assert_eq!(peer.read(cx).snapshot().catalog, view.read(cx).snapshot().catalog);
        assert_eq!(view.read(cx).picker_view().unwrap(), panel.read(cx).0);
        let Some(PickerState::Model(m)) = view.read(cx).picker(cx) else { panic!() };
        assert_eq!(m.heading(), ("Molto alto".into(), "Gemini 4 Neon".into()));
        assert_eq!(m.levels.len(), 4);
    }));
    cx.run_until_parked();
    assert!(cx.debug_bounds("mp-range").is_some());
    let at = cx.debug_bounds("mp-heading").unwrap().center();
    cx.simulate_click(at, gpui::Modifiers::default());
    cx.run_until_parked();
    assert!(cx.debug_bounds("mp-list").is_some());
    cx.read(|cx| {
        let PickerState::Model(m) = &panel.read(cx).0.read(cx).state else { panic!() };
        assert!(m.rows.iter().any(|r| matches!(r, picker::model::ModelRow::Model { label, checked: true, .. } if label == "Gemini 4 Neon")));
    });
}

#[gpui::test]
fn reset_and_failed_models_request_recover_without_navigation(app: &mut gpui::TestAppContext) {
    use super::super::ui_tests::progressive_models;
    let shell = catalog_shell(app);
    let (_, cx) = app.add_window_view(|_, _| Blank);
    let view = cx.update(|w, cx| shell.update(cx, |s, cx| {
        let view = catalog_layout(s, w, cx);
        reply_models(s, Err("offline".into()), cx);
        view.update(cx, |v, cx| v.toggle(PopoverKind::Model, w, cx));
        view
    }));
    cx.run_until_parked();
    cx.update(|w, cx| shell.update(cx, |s, cx| {
        reply_models(s, Err("offline".into()), cx);
        view.update(cx, |v, cx| v.close_popover(cx));
        let model = s.model.as_mut().unwrap();
        assert!(model.state.apply_push(&Push::Reset).bootstrap);
        catalog_bootstrap(model);
        assert_eq!(catalog_layout(s, w, cx), view);
        reply_models(s, Ok(progressive_models(false)), cx);
        for _ in 0..3 { catalog_layout(s, w, cx); }
        assert!(s.composer.held_model_reads.as_ref().unwrap().is_empty());
        view.update(cx, |v, cx| v.toggle(PopoverKind::Model, w, cx));
    }));
    cx.run_until_parked();
    cx.update(|w, cx| shell.update(cx, |s, cx| {
        reply_models(s, Ok(progressive_models(true)), cx);
        assert_eq!(catalog_layout(s, w, cx), view);
        let Some(PickerState::Model(m)) = view.read(cx).picker(cx) else { panic!() };
        assert_eq!(m.current().unwrap().model, "gemini-4-neon");
        assert!(s.composer.held_model_reads.as_ref().unwrap().is_empty());
    }));
}
