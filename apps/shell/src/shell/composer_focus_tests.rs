//! Exercise the real composer and surface input in a GPUI window, without a helper process.
use super::*;
use crate::{composer::Placement, motion::Rect};
struct Fixture(gpui::Entity<Shell>);
impl Render for Fixture {
    fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.0.update(cx, |s, cx| {
            let front = s.current.clone();
            s.composer.hits.clear();
            let (_, footer) = s.native_footer_element(
                &front,
                Placement::Main,
                Rect {
                    x: 0.,
                    y: 0.,
                    w: 600.,
                    h: 400.,
                },
                None,
                1.,
                w,
                cx,
            );
            s.settle_keyboard();
            s.follow_keyboard(w, cx);
            div()
                .size_full()
                .relative()
                .capture_any_mouse_down(cx.listener(|s, e: &MouseDownEvent, w, cx| {
                    s.composer_outside_press(e.position.x.into(), e.position.y.into(), w, cx)
                }))
                .child(s.surface_input("test-workspace", (0., 0., 600., 400.), cx))
                .child(footer)
                .child(
                    div()
                        .id("test-tab")
                        .absolute()
                        .left(px(605.))
                        .top_0()
                        .size(px(50.))
                        .on_mouse_down(
                            MouseButton::Left,
                            cx.listener(|s, _, w, cx| {
                                s.press_surface(Some("tab:file"), None, w, cx)
                            }),
                        ),
                )
        })
    }
}
pub(crate) fn routes() {
    let mut app = gpui::TestAppContext::single();
    let (helper, _wire) = crate::helper::Helper::piped();
    let shell = app.new(|cx| Shell::new(helper, cx));
    let a = Front::here("focus-a").unwrap();
    shell.update(&mut app, |s, _| {
        s.current = a.clone();
        s.surfaces.test_open(
            &s.helper,
            "tab:file",
            SurfaceQuery::Tab {
                tab: "file".into(),
                conversation: "focus-a".into(),
            },
        );
    });
    let (fixture, test) = app.add_window_view(|_, _| Fixture(shell.clone()));
    let type_letter = |test: &mut gpui::VisualTestContext, letter: &str| {
        test.simulate_keystrokes(letter);
        test.update(|w, cx| {
            shell.update(cx, |s, cx| {
                assert!(s.surfaces.focused.is_none());
                let view = s
                    .composer
                    .view(&crate::composer::host::target(&s.current))
                    .unwrap();
                let editor = view.read(cx).editor();
                assert!(editor.read(cx).focus_handle(cx).is_focused(w));
                assert!(
                    editor.read(cx).text().contains(letter),
                    "missing {letter} in {:?}",
                    editor.read(cx).text()
                );
                assert!(s.tips.shown().is_none());
            })
        });
    };
    type_letter(test, "a");
    let field = test.update(|_, cx| {
        let s = shell.read(cx);
        let (rect, target) = s.composer.hits.last().unwrap();
        let field = s.composer.view(target).unwrap().read(cx).layout().unwrap().editor;
        gpui::point(px(rect.x + field.x + field.w / 2.), px(rect.y + field.y + field.h / 2.))
    });
    test.simulate_click(field, Default::default());
    type_letter(test, "b");
    test.simulate_click(gpui::point(px(620.), px(10.)), Default::default());
    test.update(|_, cx| assert_eq!(shell.read(cx).surfaces.focused.as_deref(), Some("tab:file")));
    test.simulate_click(field, Default::default());
    type_letter(test, "c");
    test.simulate_click(gpui::point(px(30.), px(160.)), Default::default());
    test.simulate_click(field, Default::default());
    type_letter(test, "d");
    test.update(|w, cx| {
        shell.update(cx, |s, cx| {
            // AppKit still holds the previous frame's web input handler.
            s.replace_and_mark_text_in_range(None, "é", Some(1..1), w, cx);
            s.replace_text_in_range(None, "è", w, cx);
            let view = s
                .composer
                .view(&crate::composer::host::target(&s.current))
                .unwrap();
            let text = view.read(cx).editor().read(cx).text();
            assert!(text.contains("è") && !text.contains("é"));
            assert!(s.tips.shown().is_none());
        })
    });
    for (layer, letter) in [(0, "e"), (1, "f"), (2, "g"), (3, "h")] {
        test.update(|w, cx| {
            shell.update(cx, |s, cx| {
                match layer {
                    0 => {
                        s.current = Front::here("focus-b").unwrap();
                    }
                    1 => s.show_overlay(serde_json::json!({"kind":"test"})),
                    2 => s.settings = Some("models".into()),
                    _ => s.pano = Some(crate::pano::Pano::opening(std::time::Instant::now())),
                }
                s.settle_keyboard();
                s.follow_keyboard(w, cx);
                s.overlay = None;
                s.settings = None;
                s.pano = None;
            })
        });
        test.update(|_, cx| fixture.update(cx, |_, cx| cx.notify()));
        test.run_until_parked();
        type_letter(test, letter);
    }
}
