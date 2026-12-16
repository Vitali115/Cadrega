//! «Abilitare Accesso completo?» as the confirmation sheet draws it (kit/confirm.rs): as tall
//! as its words and no taller, 440 wide or the composer's width, 8 clear of the composer and
//! inside its edges, «Annulla» with the keyboard first, one pearl that enables.
use super::keys::{KeyOutcome, PickerKey};
use super::layout::{Align, Anchor, Control, Placement, PopoverKind};
use super::models::ModelSelection;
use super::picker::permission::{ConfirmButton, PermissionCommit, PermissionPickerState};
use super::picker::{PickerCommit, PickerState, PickerView, confirm_laid, shaped_lines};
use super::state::ComposerSnapshot;
use crate::kit::confirm::{self, Estimated, Shaped};
use crate::kit::css::Mode;
use crate::kit::style::StyleDoc;
use crate::kit::theme::{Appearance, Glass, Theme};
use crate::motion::Rect;
use cadrega_core_client::Provider;
use serde_json::json;
use std::collections::HashMap;

type Edges = (f32, f32, f32, f32);

/// A drawn thing's edges: left, top, right, bottom.
fn edges(b: gpui::Bounds<gpui::Pixels>) -> Edges {
    let (x, y) = (f32::from(b.origin.x), f32::from(b.origin.y));
    (x, y, x + f32::from(b.size.width), y + f32::from(b.size.height))
}

fn close(a: f32, b: f32) -> bool {
    (a - b).abs() <= 0.5
}

/// The store asks to confirm full access, with or without a turn under way.
fn asking(running: bool) -> PermissionPickerState {
    let mut s = ComposerSnapshot::default();
    s.footer.running = running;
    s.confirm_full_access = true;
    PermissionPickerState::new(&s, Provider::Claude)
}

const PARTS: [&str; 8] = ["confirm-signal", "confirm-title", "confirm-body", "confirm-note", "confirm-actions", "pm-cancel", "pm-enable", "confirm-focus"];

/// The confirmation drawn in a window as wide as its sheet and as tall as the composer makes
/// it (`height_measured`, with the window's own shaping): what was laid, and where each part is.
struct Drawn {
    laid: confirm::Laid,
    height: f32,
    parts: HashMap<&'static str, Edges>,
}

impl Drawn {
    fn at(&self, part: &'static str) -> Edges {
        *self.parts.get(part).unwrap_or_else(|| panic!("{part} is drawn"))
    }
}

fn draw(cx: &mut gpui::TestAppContext, state: &PermissionPickerState, width: f32, theme: Theme, keyboard: bool) -> Drawn {
    let picker = PickerState::Permission(state.clone());
    let font = theme.font;
    let (view, cx) = cx.add_window_view(|_, _| PickerView::new(picker.clone(), theme));
    let (laid, height) = cx.update(|window, _| {
        let words = Shaped { window, font };
        (confirm_laid(state, width, &words), picker.height_measured(width, &|text, column| shaped_lines(text, 14., column, font, window), &words))
    });
    cx.update(|_, cx| view.update(cx, |v, cx| {
        v.keyboard_focus = keyboard;
        cx.notify();
    }));
    cx.simulate_resize(gpui::size(gpui::px(width), gpui::px(height)));
    cx.run_until_parked();
    let parts = PARTS.into_iter().filter_map(|part| cx.debug_bounds(part).map(|b| (part, edges(b)))).collect();
    Drawn { laid, height, parts }
}

#[gpui::test]
fn the_confirmation_is_as_tall_as_its_words_with_and_without_a_turn_under_way(cx: &mut gpui::TestAppContext) {
    let mut heights = Vec::new();
    for running in [false, true] {
        let state = asking(running);
        let d = draw(cx, &state, confirm::WIDTH, Theme::flat_dark(), false);
        // The composer asks for the height the sheet lays itself at, measured by its window.
        assert_eq!(d.height, d.laid.height);
        assert_eq!(d.laid.height, confirm::PAD + d.laid.title + d.laid.body + d.laid.note + confirm::ACTIONS_GAP + d.laid.actions + confirm::PAD);
        // The signal: 28 square, in the sheet's margin of 20; the title beside it, on its row.
        assert_eq!(d.at("confirm-signal"), (20., 20., 48., 48.));
        let title = d.at("confirm-title");
        assert!(close(title.0, 20. + 28. + 12.) && close(title.2, confirm::WIDTH - 20.), "{title:?}");
        assert!(title.1 >= 20. && title.3 <= 48.5, "one line, on the signal's row: {title:?}");
        // The text in the column beside the signal, as tall as its lines were counted.
        let body = d.at("confirm-body");
        assert!(close(body.0, 60.) && close(body.1, 20. + d.laid.title + confirm::BODY_GAP), "{body:?}");
        assert!(close(body.3 - body.1, d.laid.body - confirm::BODY_GAP), "{body:?} for {}", d.laid.body);
        assert!(body.3 - body.1 >= 2. * confirm::BODY.line - 0.5, "it wraps in a column of 360");
        // The note only while a turn is under way, by its own lines (it was a fixed 60).
        let above_actions = if running {
            let note = d.at("confirm-note");
            assert!(close(note.0, 60.) && close(note.1, body.3 + confirm::NOTE_GAP), "{note:?} under {body:?}");
            assert!(close(note.3 - note.1, d.laid.note - confirm::NOTE_GAP), "{note:?} for {}", d.laid.note);
            note.3
        } else {
            assert!(!d.parts.contains_key("confirm-note") && d.laid.note == 0.);
            body.3
        };
        // Two capsules of 36 side by side at the foot, the pearl at the right margin.
        let (cancel, enable) = (d.at("pm-cancel"), d.at("pm-enable"));
        assert!(!d.laid.stacked);
        assert!(close(cancel.3 - cancel.1, confirm::ACTION) && close(enable.3 - enable.1, confirm::ACTION), "{cancel:?} {enable:?}");
        assert!(close(cancel.1, enable.1) && close(cancel.1, above_actions + confirm::ACTIONS_GAP), "{cancel:?} {enable:?} under {above_actions}");
        assert!(close(enable.2, confirm::WIDTH - 20.) && close(cancel.2 + confirm::ACTION_GAP, enable.0), "{cancel:?} {enable:?}");
        // Under the capsules: the sheet's margin, and nothing else (it was 58 of nothing).
        assert!(close(d.height - enable.3, confirm::PAD), "{} under the capsules of a sheet {} tall", d.height - enable.3, d.height);
        heights.push(d.height);
    }
    assert!(heights[1] > heights[0] + confirm::NOTE_GAP + confirm::NOTE.line - 0.5, "{heights:?}");
    // Never the old guess: 159 and 219 whatever the words.
    assert!(heights[0] != 159. && heights[1] != 219., "{heights:?}");
}

#[gpui::test]
fn a_narrow_sheet_wraps_its_words_and_keeps_its_capsules_inside(cx: &mut gpui::TestAppContext) {
    let state = asking(true);
    let wide = draw(cx, &state, confirm::WIDTH, Theme::flat_dark(), false);
    for width in [340., 300., 260.] {
        let d = draw(cx, &state, width, Theme::flat_dark(), false);
        assert!(d.height > wide.height, "{width}: narrower, taller ({} against {})", d.height, wide.height);
        assert_eq!(d.at("confirm-signal"), (20., 20., 48., 48.));
        let (body, note) = (d.at("confirm-body"), d.at("confirm-note"));
        assert!(close(body.2, width - 20.) && close(note.2, width - 20.), "{width}: {body:?} {note:?} end at the margin");
        assert!(close(body.3 - body.1, d.laid.body - confirm::BODY_GAP) && close(note.3 - note.1, d.laid.note - confirm::NOTE_GAP), "{width}: as tall as counted");
        let (cancel, enable) = (d.at("pm-cancel"), d.at("pm-enable"));
        for capsule in [cancel, enable] {
            assert!(capsule.0 >= 20. - 0.5 && capsule.2 <= width - 20. + 0.5 && close(capsule.3 - capsule.1, confirm::ACTION), "{width}: {capsule:?} inside the margins");
        }
        if d.laid.stacked {
            // One over the other, both at the right margin, 8 apart: «Annulla» first.
            assert!(close(cancel.2, width - 20.) && close(enable.2, width - 20.), "{width}: {cancel:?} {enable:?}");
            assert!(close(enable.1, cancel.3 + confirm::ACTION_GAP), "{width}: {cancel:?} over {enable:?}");
        } else {
            assert!(close(cancel.1, enable.1) && close(cancel.2 + confirm::ACTION_GAP, enable.0), "{width}: {cancel:?} {enable:?}");
        }
        // Whatever the width, nothing under the capsules but the margin.
        assert!(close(d.height - enable.3, confirm::PAD), "{width}: {} under the capsules", d.height - enable.3);
    }
    // 260 has no room for both capsules in any language of the app.
    assert!(draw(cx, &state, 260., Theme::flat_dark(), false).laid.stacked);
}

#[test]
fn without_a_window_the_height_is_still_the_words_own() {
    for running in [false, true] {
        let state = asking(running);
        let picker = PickerState::Permission(state.clone());
        let laid = confirm_laid(&state, confirm::WIDTH, &Estimated);
        assert_eq!(picker.preferred_height(confirm::WIDTH), laid.height);
        assert_eq!(laid.note > 0., running);
        assert!(picker.preferred_height(300.) > picker.preferred_height(confirm::WIDTH), "narrower, more lines");
    }
    // The confirmation is the system's sheet (16); the menu keeps its own corners.
    let theme = Theme::flat_dark();
    assert_eq!(PickerState::Permission(asking(false)).surface_radius(&theme), confirm::RADIUS);
    let menu = PermissionPickerState::new(&ComposerSnapshot::default(), Provider::Claude);
    assert!(!menu.confirming);
    assert_eq!(PickerState::Permission(menu).surface_radius(&theme), 20.);
}

#[gpui::test]
fn annulla_has_the_keyboard_first_and_tab_and_escape_do_what_they_did(cx: &mut gpui::TestAppContext) {
    let mut p = asking(true);
    assert_eq!(p.confirm_focus, ConfirmButton::Cancel, "«Annulla» first");
    // Invio on what has the focus first enables nothing.
    assert_eq!(p.handle_key(&PickerKey::Enter), KeyOutcome::Commit(PermissionCommit::Confirm(false)));
    assert!(!PickerCommit::Permission(PermissionCommit::Confirm(false)).closes());
    for (key, lands) in [(PickerKey::Tab, ConfirmButton::Enable), (PickerKey::BackTab, ConfirmButton::Cancel), (PickerKey::Right, ConfirmButton::Enable), (PickerKey::Left, ConfirmButton::Cancel)] {
        assert_eq!(p.handle_key(&key), KeyOutcome::Handled, "{key:?}");
        assert_eq!(p.confirm_focus, lands, "{key:?}");
    }
    assert_eq!(p.handle_key(&PickerKey::Tab), KeyOutcome::Handled);
    assert_eq!(p.handle_key(&PickerKey::Enter), KeyOutcome::Commit(PermissionCommit::Confirm(true)));
    // Esc says no and closes, wherever the focus is.
    assert_eq!(p.handle_key(&PickerKey::Escape), KeyOutcome::Commit(PermissionCommit::Dismiss));
    assert!(PickerCommit::Permission(PermissionCommit::Dismiss).closes());
    // Asked again, «Annulla» has it again.
    let mut quiet = ComposerSnapshot::default();
    p.sync(&quiet);
    assert!(!p.confirming);
    quiet.confirm_full_access = true;
    p.sync(&quiet);
    assert_eq!(p.confirm_focus, ConfirmButton::Cancel);

    // Drawn: no ring until the keyboard moved in here (`:focus-visible`); then round the capsule
    // with the focus, 2 wide and 2 away.
    let state = asking(false);
    assert!(!draw(cx, &state, confirm::WIDTH, Theme::flat_dark(), false).parts.contains_key("confirm-focus"));
    let d = draw(cx, &state, confirm::WIDTH, Theme::flat_dark(), true);
    let (ring, cancel) = (d.at("confirm-focus"), d.at("pm-cancel"));
    let out = 2. * confirm::RING;
    assert!(close(ring.0, cancel.0 - out) && close(ring.1, cancel.1 - out) && close(ring.2, cancel.2 + out) && close(ring.3, cancel.3 + out), "{ring:?} round {cancel:?}");
    let mut tabbed = state.clone();
    assert_eq!(tabbed.handle_key(&PickerKey::Tab), KeyOutcome::Handled);
    let d = draw(cx, &tabbed, confirm::WIDTH, Theme::flat_dark(), true);
    let (ring, enable) = (d.at("confirm-focus"), d.at("pm-enable"));
    assert!(close(ring.0, enable.0 - out) && close(ring.2, enable.2 + out), "{ring:?} round {enable:?}");
}

#[test]
fn the_pearl_confirms_and_annulla_is_a_neutral_relief_in_every_style_and_mode() {
    let solid = Appearance { menus: Glass { enabled: false, intensity: 50. }, ..Appearance::cadrega() };
    let fume = StyleDoc::certified_one("fume").unwrap();
    for (style, mode) in [(StyleDoc::flat(), Mode::Dark), (StyleDoc::flat(), Mode::Light), (&fume, Mode::Dark), (&fume, Mode::Light)] {
        let t = Theme::new(&solid, style, mode);
        let k = &t.overlay.confirm;
        let said = format!("{} {mode:?}", style.id);
        let (pearl, raised, tile, red) = (confirm::ground(&k.confirm), confirm::ground(&k.cancel), confirm::ground(&k.tile), confirm::ground(&k.destroy));
        // The composer's sheet and the dialogs': the same capsules read on both.
        for sheet in [confirm::ground(&t.menu_sheet), confirm::ground(&t.overlay.dialog.sheet)] {
            // The one that confirms is the one thing of high contrast on the sheet…
            assert!(confirm::contrast(pearl, sheet) >= 7., "{said}: pearl {:.2}", confirm::contrast(pearl, sheet));
            // …«Annulla» a quiet relief of the sheet's own grey.
            assert!(confirm::contrast(raised, sheet) < 1.6, "{said}: raised {:.2}", confirm::contrast(raised, sheet));
            let words = [k.title, k.body, k.note].map(|ink| confirm::contrast(ink, sheet));
            assert!(words[0] >= 7. && words[1] >= 4.5 && words[2] >= 4.5, "{said}: title, text and note on the sheet {words:?} ({sheet:?})");
        }
        // Their words read on them.
        assert!(confirm::contrast(k.confirm_ink, pearl) >= 7., "{said}: {:.2}", confirm::contrast(k.confirm_ink, pearl));
        assert!(confirm::contrast(k.cancel_ink, raised) >= 7., "{said}: {:.2}", confirm::contrast(k.cancel_ink, raised));
        assert!(confirm::contrast(k.destroy_ink, red) >= 4.5, "{said}: {:.2}", confirm::contrast(k.destroy_ink, red));
        // Neither is amber: no brown of amber at 18 % on a dark sheet. Amber stays on the signal,
        // the composer's own (the hand while full access is on), and reads on its tile.
        assert!(pearl.s < 0.05 && raised.s < 0.05, "{said}: {pearl:?} {raised:?}");
        assert_eq!(k.caution, t.composer.full_access, "{said}");
        assert!(k.caution.s > 0.5 && confirm::contrast(k.caution, tile) >= 3., "{said}: amber on its tile {:.2}", confirm::contrast(k.caution, tile));
        assert!(confirm::contrast(k.danger, tile) >= 3., "{said}: red on its tile {:.2}", confirm::contrast(k.danger, tile));
        // Red is for what destroys alone.
        assert!(red.s > 0.5 && (red.h < 0.03 || red.h > 0.96), "{said}: {red:?}");
        // The capsules are capsules (half of 36), the tile the sheet's inner tile.
        assert_eq!((k.confirm.radius, k.cancel.radius, k.destroy.radius, k.tile.radius), (18., 18., 18., 8.), "{said}");
    }
    // Fumé lights its pearl and its relief; Flat keeps them plain.
    let lit = Theme::new(&solid, &fume, Mode::Dark);
    assert!(!lit.overlay.confirm.confirm.shadows.is_empty() && !lit.overlay.confirm.cancel.shadows.is_empty());
    let flat = Theme::new(&solid, StyleDoc::flat(), Mode::Dark);
    assert!(flat.overlay.confirm.confirm.shadows.is_empty() && flat.overlay.confirm.cancel.shadows.is_empty());
}

#[test]
fn the_sheet_stands_8_over_the_composer_and_inside_its_edges() {
    let bounds = Rect { x: 0., y: 0., w: 1200., h: 800. };
    let composer = Rect { x: 100., y: 700., w: 760., h: 52. };
    let anchor = |target: Rect, fit: Rect| Anchor { kind: PopoverKind::Permission, target, fit, align: Align::Within, width: confirm::WIDTH, gap: 8., max_height: 560. };
    // The control at the composer's right end: the sheet's right edge on the composer's.
    let r = anchor(Rect { x: 780., y: 710., w: 36., h: 32. }, composer).place(190., bounds);
    assert_eq!((r.w, r.h), (440., 190.));
    assert_eq!(r.y + r.h, composer.y - 8., "8 clear of the composer's top: never over its rim");
    assert_eq!(r.x + r.w, composer.x + composer.w);
    // At its left end: the left edges together. In its middle: centred on the control.
    assert_eq!(anchor(Rect { x: 110., y: 710., w: 36., h: 32. }, composer).place(190., bounds).x, composer.x);
    assert_eq!(anchor(Rect { x: 462., y: 710., w: 36., h: 32. }, composer).place(190., bounds).x, 480. - 220.);
    // A composer narrower than 440: the sheet is as wide as the composer, edge to edge.
    let narrow = Rect { x: 40., y: 700., w: 340., h: 52. };
    let r = anchor(Rect { x: 300., y: 710., w: 36., h: 32. }, narrow).place(240., bounds);
    assert_eq!((r.x, r.w), (narrow.x, narrow.w));
    assert_eq!(r.y + r.h, narrow.y - 8.);
    // Narrower than a column that reads: 300, centred on the composer, inside the window.
    let thin = Rect { x: 400., y: 700., w: 240., h: 52. };
    let r = anchor(Rect { x: 500., y: 710., w: 36., h: 32. }, thin).place(260., bounds);
    assert_eq!((r.x, r.w), (thin.x - 30., 300.));
    let small = Rect { x: 0., y: 0., w: 280., h: 800. };
    let r = anchor(Rect { x: 200., y: 710., w: 36., h: 32. }, Rect { x: 8., y: 700., w: 264., h: 52. }).place(260., small);
    assert_eq!((r.x, r.w), (8., 264.), "never wider than the window's room");
    // Its height is its words' while the window has the room; over it, the guard.
    assert_eq!(anchor(Rect { x: 780., y: 710., w: 36., h: 32. }, composer).place(900., bounds).h, 560.);
    // A composer with too little above it: the sheet goes under it, 8 clear as well.
    let high = Rect { x: 100., y: 60., w: 760., h: 52. };
    let r = anchor(Rect { x: 780., y: 70., w: 36., h: 32. }, high).place(190., bounds);
    assert_eq!(r.y, high.y + high.h + 8.);
}

fn selected() -> ComposerSnapshot {
    let mut s = ComposerSnapshot::default();
    s.catalog = Some(serde_json::from_value(json!({
        "models": [{"provider": "claude", "model": "opus-5.5", "label": "Opus 5.5", "efforts": ["high", "xhigh"], "effort": "xhigh", "isDefault": true}],
        "accounts": []
    })).unwrap());
    s.draft.selection = Some(ModelSelection { provider: Provider::Claude, provider_instance_id: None, model: "opus-5.5".into(), effort: "xhigh".into(), fast: false });
    s.store_ready = true;
    s
}

#[gpui::test]
fn the_composer_turns_its_menu_into_the_sheet_over_itself(cx: &mut gpui::TestAppContext) {
    use super::render::{ComposerView, FooterFrame};
    use super::state::{ComposerComputer, ComposerPlace, ComposerTarget};
    let target = ComposerTarget { computer: ComposerComputer::Local, place: ComposerPlace::Chat("c1".into()) };
    let theme = Theme::flat_dark();
    let font = theme.font;
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(target, Placement::Main, selected(), theme, window, cx));
    cx.simulate_resize(gpui::size(gpui::px(1440.), gpui::px(900.)));
    cx.run_until_parked();
    for width in [760., 372.] {
        let layout = cx.update(|window, cx| {
            view.update(cx, |v, cx| {
                v.close_popover(cx);
                v.set_snapshot(selected(), cx);
                v.set_frame(FooterFrame { width, container_width: width + 88., column_height: 900. }, cx);
                let layout = v.measure_now(window, cx);
                v.toggle(PopoverKind::Permission, window, cx);
                layout
            })
        });
        cx.run_until_parked();
        let menu = cx.update(|_, cx| view.read(cx).popover_rect()).expect("the permission's menu opens");
        let control = layout.rect(Control::Permission).expect("the permission's control");
        // Where it hangs from: the system's sheet, over the control, inside the composer.
        let anchor = layout.confirm_anchor().unwrap();
        assert_eq!((anchor.align, anchor.width, anchor.gap, anchor.target), (Align::Within, confirm::WIDTH, 8., control));
        assert_eq!((anchor.fit.x, anchor.fit.w, anchor.fit.y + anchor.fit.h), (layout.card.x, layout.card.w, layout.card.y + layout.card.h));
        assert!(anchor.fit.y <= layout.card.y);
        // The store asks: the same popover is now the confirmation.
        let mut asks = selected();
        asks.confirm_full_access = true;
        asks.revision += 1;
        cx.update(|_, cx| view.update(cx, |v, cx| v.set_snapshot(asks, cx)));
        cx.run_until_parked();
        let (sheet, state) = cx.update(|_, cx| (view.read(cx).popover_rect().unwrap(), view.read(cx).picker(cx).unwrap()));
        let PickerState::Permission(p) = &state else { panic!("the permission's") };
        assert!(p.confirming && p.confirm_focus == ConfirmButton::Cancel);
        // 440, or the composer's width where that is less (never under a column that reads).
        assert_eq!(sheet.w, confirm::WIDTH.min(layout.card.w.max(300.)), "{width}");
        // As tall as its words, measured by the window that draws them.
        let laid = cx.update(|window, _| confirm_laid(p, sheet.w, &Shaped { window, font }));
        assert_eq!(sheet.h, laid.height, "{width}");
        // The view is the window's own root here: the footer's coordinates are the window's.
        // The menu hung 8 from its control, on the composer; the sheet stands 8 clear of the
        // composer itself, on the side the window has room (this one has it under the composer).
        assert!(close(menu.y, control.y + control.h + 8.) || close(menu.y + menu.h, control.y - 8.), "{width}: {menu:?} from {control:?}");
        let (top, bottom) = (anchor.fit.y, anchor.fit.y + anchor.fit.h);
        assert!(close(sheet.y, bottom + 8.) || close(sheet.y + sheet.h, top - 8.), "{width}: {sheet:?} clear of {top}..{bottom}");
        // Centred on its control and held inside the composer's edges where the composer is the
        // wider, centred on the composer where not; then inside the window's own margin of 8
        // (this composer stands at the window's very edge, which no column of the app does).
        let wanted = if sheet.w <= layout.card.w {
            (control.x + control.w / 2. - sheet.w / 2.).clamp(layout.card.x, layout.card.x + layout.card.w - sheet.w)
        } else {
            layout.card.x + (layout.card.w - sheet.w) / 2.
        };
        assert!(close(sheet.x, wanted.clamp(8., 1440. - 8. - sheet.w)), "{width}: {sheet:?} over {:?}", layout.card);
    }
}
