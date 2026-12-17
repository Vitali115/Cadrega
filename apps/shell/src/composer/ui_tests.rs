//! Phase 3's checks: modelFit.ts's thresholds as modelFit.test.tsx states them, the footer's
//! geometry on one line, on its own row, in the floating chat and on the new chat's page, the
//! popovers' keyboards, and the composer's colours in Flat and Fumé, dark and light.
use super::context::{ContextView, Level, tokens};
use super::fit::*;
use super::keys::{KeyOutcome, PickerKey, step};
use super::labels;
use super::layout::*;
use super::models::{ContextUsage, ModelSelection, PermissionMode};
use super::picker::mention::{MentionCandidate, MentionState};
use super::picker::model::{CatalogPage, ModelCommit, ModelFocus, ModelPickerState, ModelRow, ModelStep, PickerContext, ProviderEntry, quando};
use super::picker::permission::{ConfirmButton, PermissionCommit, PermissionPickerState};
use super::picker::stash::{self, StashCommit, StashPanelState};
use super::picker::{KeyRoute, PickerCommit, PickerState, PickerView};
use super::state::ComposerSnapshot;
use super::text::{TextMetrics, TextSpec};
use crate::kit::css::{Mode, color};
use crate::kit::style::StyleDoc;
use crate::kit::theme::{Appearance, Theme};
use cadrega_core_client::composer::{ChatReference, Stash};
use cadrega_core_client::{ModelCatalog, Provider};
use gpui::{Hsla, Keystroke, Modifiers, Rgba};
use serde_json::json;

// ── modelFit.test.tsx, one to one ─────────────────────────────────────────────────────────

/// 16 px Inter averages ~8.4 px a character.
const CHAR: f32 = 8.4;
fn text(s: &str) -> f32 {
    s.chars().count() as f32 * CHAR
}
fn button_width(parts: &ModelParts, fit: ModelFit) -> f32 {
    if fit == ModelFit::Icon {
        return 34.;
    }
    let mut words = vec![parts.name.clone()];
    if fit != ModelFit::Model {
        words.push(parts.effort.clone());
    }
    if fit == ModelFit::Full
        && let Some(a) = &parts.account
    {
        words.push(format!("· {a}"));
    }
    let label: f32 = words.iter().map(|w| text(w)).sum::<f32>() + (words.len() as f32 - 1.) * 4.8;
    9. + 15. + 7. + label + 7. + 13. + 7.
}
fn field_at(width: f32, others: f32, parts: &ModelParts) -> impl Fn(ModelFit) -> f32 + '_ {
    move |fit| width - others - button_width(parts, fit)
}
fn placeholder() -> f32 {
    text("Send follow-up") * (18. / 16.)
}
fn reserve() -> f32 {
    field_reserve(placeholder(), ReserveBounds::default())
}
fn parts(name: &str, effort: &str, account: Option<&str>) -> ModelParts {
    ModelParts { name: name.into(), effort: effort.into(), account: account.map(str::to_string) }
}
fn short() -> ModelParts {
    parts("Opus 5.5", "Alto", None)
}
fn long() -> ModelParts {
    parts("Gemini 4 Neon", "Molto alto", Some("Gemini 3"))
}
fn account() -> ModelParts {
    parts("Opus 5.5", "Molto alto", Some("Claudio"))
}
fn sweep(p: &ModelParts, others: f32, reserve: f32, from: i32, to: i32) -> Vec<(f32, ModelFit, f32)> {
    (to..=from)
        .rev()
        .map(|w| {
            let w = w as f32;
            let field = field_at(w, others, p);
            let fit = choose_fit(&fits_for(p), &field, reserve);
            (w, fit, field(fit))
        })
        .collect()
}

#[test]
fn fit_cuts_the_account_then_the_effort_then_the_name_down_to_the_mark() {
    let steps = sweep(&long(), 200., reserve(), 1100, 260);
    let mut distinct: Vec<ModelFit> = Vec::new();
    for (_, f, _) in &steps {
        if distinct.last() != Some(f) {
            distinct.push(*f);
        }
    }
    assert_eq!(distinct, vec![ModelFit::Full, ModelFit::Effort, ModelFit::Model, ModelFit::Icon]);
    for pair in steps.windows(2) {
        assert!(pair[1].1.order() >= pair[0].1.order(), "never backs up at {}", pair[1].0);
    }
}

#[test]
fn fit_keeps_the_field_its_placeholder_whole_at_every_step_but_the_mark() {
    for p in [short(), long(), account()] {
        for (w, fit, field) in sweep(&p, 200., reserve(), 1100, 260) {
            if fit != ModelFit::Icon {
                assert!(field >= reserve(), "{} at {w}: {field}", p.name);
            }
        }
    }
    assert!(reserve() > placeholder());
}

#[test]
fn fit_shows_the_widest_step_that_leaves_the_room() {
    for p in [short(), long()] {
        let fits = fits_for(&p);
        for (w, fit, _) in sweep(&p, 200., reserve(), 1100, 260) {
            let at = fits.iter().position(|f| *f == fit).unwrap();
            for wider in &fits[..at] {
                assert!(field_at(w, 200., &p)(*wider) < reserve(), "{wider:?} at {w}");
            }
        }
    }
}

#[test]
fn fit_measures_the_real_lengths() {
    let at = |p: &ModelParts, w: f32| choose_fit(&fits_for(p), field_at(w, 200., p), reserve());
    assert_eq!(at(&short(), 540.), ModelFit::Effort);
    assert_eq!(at(&long(), 540.), ModelFit::Model);
    assert_eq!(at(&long(), 1000.), ModelFit::Full);
    assert_eq!(at(&short(), 330.), ModelFit::Icon);
    assert_eq!(at(&long(), 330.), ModelFit::Icon);
}

#[test]
fn fit_has_no_step_that_would_only_repeat_another() {
    assert_eq!(fits_for(&short()), vec![ModelFit::Effort, ModelFit::Model, ModelFit::Icon]);
    assert_eq!(fits_for(&long()), MODEL_FITS.to_vec());
    assert_eq!(fits_for(&parts("GPT-6 Astra", "", Some("Lavoro"))), vec![ModelFit::Full, ModelFit::Model, ModelFit::Icon]);
}

#[test]
fn fit_leaves_room_for_the_microphone_that_comes_with_the_first_letter() {
    let before = choose_fit(&fits_for(&long()), field_at(560., 200., &long()), reserve() + MIC_ROOM);
    let after = choose_fit(&fits_for(&long()), field_at(560., 200. + MIC_ROOM, &long()), reserve());
    assert_eq!(before, after);
}

#[test]
fn fit_bounds_the_reserve() {
    assert_eq!(field_reserve(0., ReserveBounds::default()), 72.);
    assert_eq!(field_reserve(900., ReserveBounds::default()), 232.);
    assert_eq!(js_round(2.5), 3.);
    assert_eq!(js_round(-2.5), -2.);
}

#[test]
fn fit_tries_from_the_widest_down_and_stops_at_the_first_that_fits() {
    let tried = |w: f32| {
        let mut seen = Vec::new();
        let p = long();
        let s = choose_step(&row_steps(&fits_for(&p), false), |s| {
            seen.push(s.fit);
            w - 200. - button_width(&p, s.fit)
        }, reserve());
        (s, seen)
    };
    assert_eq!(tried(540.), (FitStep { fit: ModelFit::Model, permission: PermissionFit::Icon }, vec![ModelFit::Full, ModelFit::Effort, ModelFit::Model]));
    assert_eq!(tried(1000.).1, vec![ModelFit::Full]);
    // The mark alone is kept when nothing fits, without measuring it.
    let (s, seen) = tried(300.);
    assert_eq!(s.fit, ModelFit::Icon);
    assert_eq!(seen, vec![ModelFit::Full, ModelFit::Effort, ModelFit::Model]);
}

#[test]
fn fit_lets_the_permissions_label_go_after_the_account_and_before_the_effort() {
    use PermissionFit::*;
    let s = |fit, permission| FitStep { fit, permission };
    assert_eq!(
        row_steps(&fits_for(&long()), true),
        vec![s(ModelFit::Full, Label), s(ModelFit::Effort, Label), s(ModelFit::Effort, Icon), s(ModelFit::Model, Icon), s(ModelFit::Icon, Icon)]
    );
    assert_eq!(row_steps(&fits_for(&short()), true)[..2], [s(ModelFit::Effort, Label), s(ModelFit::Effort, Icon)]);
    assert!(row_steps(&fits_for(&long()), false).iter().all(|s| s.permission == Icon));
    let perm = |st: FitStep| if st.permission == Label { 9. + 18. + 7. + text("Accesso completo") + 7. + 13. + 11. } else { 34. };
    for p in [short(), long(), account()] {
        for w in (300..=1100).rev() {
            let w = w as f32;
            let st = choose_step(&row_steps(&fits_for(&p), true), |st| w - 160. - perm(st) - button_width(&p, st.fit), 8.);
            if matches!(st.fit, ModelFit::Model | ModelFit::Icon) {
                assert_eq!(st.permission, Icon, "{} at {w}", p.name);
            }
        }
    }
    let st = choose_step(&row_steps(&fits_for(&long()), true), |st| 600. - 160. - perm(st) - button_width(&long(), st.fit), 8.);
    assert_eq!(st, s(ModelFit::Effort, Icon));
}

#[test]
fn fit_never_drops_the_model_in_the_floating_chat() {
    let others = 30. + 28. - 6. + 32. + 30. + 4. * 10. + 20.;
    for p in [short(), long(), account()] {
        let steps = sweep(&p, others, reserve() + MIC_ROOM, 760, 360);
        assert_eq!(steps.last().unwrap().1, ModelFit::Icon);
        assert!(steps.last().unwrap().2 >= placeholder());
    }
}

const LONG_HINT: &str = "Plan, Build, / for skills, @ for context";

#[test]
fn fit_reads_a_long_placeholder_shorter_by_whole_clauses() {
    assert_eq!(placeholder_steps(LONG_HINT), vec![LONG_HINT, "Plan, Build, / for skills", "Plan, Build", "Plan"]);
    assert_eq!(placeholder_steps("Send follow-up"), vec!["Send follow-up"]);
    assert_eq!(
        placeholder_steps("Empty: ↵ deletes the queued message · Esc keeps it"),
        vec!["Empty: ↵ deletes the queued message · Esc keeps it", "Empty: ↵ deletes the queued message"]
    );
    for r in placeholder_steps(LONG_HINT) {
        assert!(LONG_HINT.starts_with(&r));
    }
    let field = |s: &str| s.chars().count() as f32 * 7.;
    let b = ReserveBounds::default();
    assert_eq!(placeholder_reserve(&placeholder_steps("Send follow-up"), field, b), field_reserve(field("Send follow-up"), b));
    let readings = placeholder_steps(LONG_HINT);
    let r = placeholder_reserve(&readings, field, b);
    assert_eq!(r, js_round(field("Plan, Build, / for skills") + 14.));
    let fable = parts("Fable 5.2", "Alto", Some("Claude 4"));
    for w in (300..=1100).rev() {
        let room = field_at(w as f32, 150., &fable);
        let fit = choose_fit(&fits_for(&fable), &room, r + MIC_ROOM);
        let shown = placeholder_for(&readings, room(fit) - 2., field);
        assert!(readings.iter().any(|x| x == shown));
        if fit != ModelFit::Icon {
            assert!(field(shown) <= room(fit) - 2.);
            assert!(readings.iter().position(|x| x == shown).unwrap() <= 1, "at {w}");
        }
    }
}

// ── The labels ────────────────────────────────────────────────────────────────────────────

fn selection(provider: Provider, instance: Option<&str>, model: &str, effort: &str) -> ModelSelection {
    ModelSelection { provider, provider_instance_id: instance.map(str::to_string), model: model.into(), effort: effort.into(), fast: false }
}

fn catalog() -> ModelCatalog {
    serde_json::from_value(json!({
        "models": [
            {"provider": "claude", "model": "opus-5.5", "label": "Opus 5.5", "efforts": ["high", "xhigh"], "effort": "xhigh", "isDefault": true, "fastTier": "priority", "accountName": "Claudio"},
            {"provider": "claude", "model": "sonnet-5.5", "label": "Sonnet 5.5 (high)", "efforts": ["low", "medium", "high"], "effort": "high"},
            {"provider": "claude", "model": "haiku-5.5", "label": "Haiku 5.5 with 1M context", "efforts": [], "secondary": true},
            {"provider": "codex", "providerInstanceId": "codex:work", "model": "gpt-6", "label": "GPT-6 Astra", "efforts": ["low", "medium", "high", "xhigh"], "effort": "high", "isDefault": true}
        ],
        "accounts": [{"id": "codex:work", "name": "Lavoro", "provider": "codex"}, {"id": "grok:default", "name": "Grok", "provider": "grok"}]
    }))
    .unwrap()
}

#[test]
fn labels_split_the_label_into_its_parts_and_name_everything_in_the_tooltip() {
    let c = catalog();
    let s = selection(Provider::Claude, None, "opus-5.5", "xhigh");
    let m = labels::model_for(Some(&c), &s).unwrap();
    assert_eq!(labels::model_label_parts(&s, Some(m), false), parts("Opus 5.5", "Molto alto", Some("Claudio")));
    assert_eq!(labels::model_label_parts(&s, Some(m), true), parts("opus-5.5", "non disponibile", None));
    let mut fast = s.clone();
    fast.fast = true;
    assert_eq!(labels::trigger_tip(&parts("Opus 5.5", "Molto alto", Some("Claudio")), &fast, None), "Opus 5.5 · Molto alto · Speed · Claudio");
    assert_eq!(labels::trigger_tip(&parts("Opus 5.5", "Molto alto", None), &s, Some("Claude personale")), "Opus 5.5 · Molto alto · Claude personale");
    assert_eq!(labels::trigger_tip(&parts("Opus 5.5", "Molto alto", None), &s, None), "Opus 5.5 · Molto alto · Claude");
    assert_eq!(labels::closed_label(&c.models[1]), "Sonnet 5.5");
    assert_eq!(labels::closed_label(&c.models[2]), "Haiku 5.5");
    assert_eq!(labels::PICKER_KEYS, "⌃⇧M");
}

#[test]
fn labels_hue_is_the_accounts_own_colour_else_its_providers() {
    let hex = |h: &str| color(h).unwrap();
    let codex = selection(Provider::Codex, Some("codex:work"), "gpt-6", "high");
    assert_eq!(labels::trigger_hue(&codex, Some("aqua")).unwrap().dark, hex("#3fbfce"));
    let claude = labels::trigger_hue(&selection(Provider::Claude, None, "opus-5.5", "xhigh"), None).unwrap();
    assert_eq!((claude.dark, claude.light), (hex("#c6785c"), hex("#b0603f")));
    assert_eq!(labels::trigger_hue(&selection(Provider::Codex, None, "gpt-6", "high"), None).unwrap().dark, hex("#838aff"));
}

// ── The geometry ──────────────────────────────────────────────────────────────────────────

fn metrics() -> TextMetrics<'static> {
    TextMetrics::fixed(0.525)
}

fn snap(text: &str) -> ComposerSnapshot {
    let mut s = ComposerSnapshot::default();
    s.catalog = Some(catalog());
    s.draft.text = text.into();
    s.draft.selection = Some(selection(Provider::Claude, None, "opus-5.5", "xhigh"));
    s.store_ready = true;
    s
}

fn stash_of(n: usize) -> Stash {
    let entries: Vec<_> = (0..n)
        .map(|i| json!({"id": format!("s{i}"), "text": format!("prompt {i}"), "attachments": [{"id": format!("a{i}"), "name": "shot.png", "size": 10, "type": "image/png"}], "savedAt": 1000 * i as u64, "conversationId": null}))
        .collect();
    serde_json::from_value(json!({"version": 1, "revision": 3, "entries": entries, "archived": []})).unwrap()
}

fn c(width: f32) -> LayoutConstraints {
    LayoutConstraints { width, container_width: width + 88., ..LayoutConstraints::default() }
}

/// The model button as the stylesheet sizes it, from the same measure.
fn css_model_width(p: &ModelParts, fit: ModelFit, size: f32, pad: (f32, f32), gap: f32) -> f32 {
    let m = metrics();
    let spec = TextSpec::new(size, 400.);
    let em = 0.3 * size;
    let mut label = m.width(&p.name, spec);
    if fit.shows_effort() {
        label += em + m.width(&p.effort, spec);
    }
    if fit.shows_account()
        && let Some(a) = &p.account
    {
        label += em + m.width("·", spec) + em + m.width(a, spec);
    }
    pad.0 + 15. + gap + label + gap + 13. + pad.1
}

fn right(r: crate::motion::Rect) -> f32 {
    r.x + r.w
}

#[test]
fn geometry_one_line_in_flat_ring_four_px_outside_the_model_and_every_target_apart() {
    let l = measure(&snap(""), &c(760.), &metrics());
    assert_eq!(l.mode, FrameMode::Compact);
    assert_eq!(l.step.fit, ModelFit::Full);
    assert_eq!(l.card.h, 52.);
    let order: Vec<Control> = l.controls.iter().map(|c| c.0).collect();
    assert_eq!(order, vec![Control::Attach, Control::Field, Control::Ring, Control::Model, Control::Permission, Control::Send]);
    let (ring, model, perm, send) = (l.rect(Control::Ring).unwrap(), l.rect(Control::Model).unwrap(), l.rect(Control::Permission).unwrap(), l.rect(Control::Send).unwrap());
    assert_eq!((ring.w, ring.h), (28., 28.));
    assert!((model.x - right(ring) - 4.).abs() < 0.01, "4 px from the ring to the pill");
    // ±1 px of the stylesheet's own sum.
    let want = css_model_width(&l.parts, ModelFit::Full, 16., (6., 6.), 7.);
    assert!((model.w - want).abs() <= 1., "{} vs {want}", model.w);
    assert!((perm.x - right(model) - 10.).abs() < 0.01 && perm.w == 30.);
    assert_eq!(right(send), 760. - 11.);
    // Centred on the 52 px card's row: 1 + 8 + 2, the card 8 px under the wrapper's top.
    assert_eq!(l.card.y, 8.);
    assert_eq!(model.y, l.card.y + 11.);
    assert!((ring.y + ring.h / 2. - (model.y + 15.)).abs() < 0.01);
    for (i, a) in l.controls.iter().enumerate() {
        for b in &l.controls[i + 1..] {
            assert!(right(a.1) <= b.1.x + 0.01, "{:?} and {:?} overlap", a.0, b.0);
        }
    }
    let centre = |r: crate::motion::Rect| (r.x + r.w / 2., r.y + r.h / 2.);
    assert_eq!(l.hit(centre(ring).0, centre(ring).1), Some(Control::Ring));
    assert_eq!(l.hit(centre(model).0, centre(model).1), Some(Control::Model));
    assert_eq!(l.hit(right(ring) + 2., centre(ring).1), None, "the 4 px between is nobody's");
    assert_eq!(l.placeholder, "Send follow-up");
    assert_eq!(l.send, SendAction::Dictate);
}

#[test]
fn geometry_one_line_joined_the_pill_is_model_permission_stash_and_the_ring_stands_outside() {
    let mut s = snap("");
    s.stash = Some(stash_of(2));
    let l = measure(&s, &LayoutConstraints { joined: true, ..c(760.) }, &metrics());
    let pill = l.pill.clone().expect("joined pill");
    let order: Vec<Control> = pill.segments.iter().map(|s| s.0).collect();
    assert_eq!(order, vec![Control::Model, Control::Permission, Control::Stash]);
    for w in pill.segments.windows(2) {
        assert!((w[1].1.x - right(w[0].1)).abs() < 0.01, "{:?} and {:?} touch", w[0].0, w[1].0);
    }
    assert_eq!(l.rect(Control::Permission).unwrap().w, 32.);
    let ring = l.rect(Control::Ring).unwrap();
    assert!((pill.rect.x - right(ring) - 4.).abs() < 0.01);
    let want = css_model_width(&l.parts, l.step.fit, 16., (9., 7.), 7.);
    assert!((l.rect(Control::Model).unwrap().w - want).abs() <= 1.);
}

#[test]
fn geometry_own_row_joined_ring_is_a_segment_with_no_hole_and_its_own_target() {
    let mut s = snap("first line\nsecond line");
    s.stash = Some(stash_of(3));
    let l = measure(&s, &LayoutConstraints { joined: true, field_height: 52., ..c(760.) }, &metrics());
    assert_eq!(l.mode, FrameMode::Expanded);
    let pill = l.pill.clone().unwrap();
    let order: Vec<Control> = pill.segments.iter().map(|s| s.0).collect();
    assert_eq!(order, vec![Control::Permission, Control::Ring, Control::Model, Control::Stash]);
    for w in pill.segments.windows(2) {
        assert!((w[1].1.x - right(w[0].1)).abs() < 0.01, "no gap between {:?} and {:?}", w[0].0, w[1].0);
    }
    for (_, r) in &pill.segments {
        assert_eq!((r.y, r.h), (pill.rect.y, 30.));
    }
    let ring = l.rect(Control::Ring).unwrap();
    assert_eq!(ring.w, 34.);
    let model = l.rect(Control::Model).unwrap();
    assert_eq!(l.hit(ring.x + 17., ring.y + 15.), Some(Control::Ring));
    assert_eq!(l.hit(model.x + 2., model.y + 15.), Some(Control::Model));
    assert_eq!(l.hit(ring.x + ring.w - 0.5, ring.y + 15.), Some(Control::Ring));
    // The card: border, field (13 + 52 + 3, over its 78 floor), the 51 px row.
    assert_eq!(l.field.h, 78.);
    assert_eq!(l.row.unwrap().h, 51.);
    assert_eq!(l.card.h, 2. + 78. + 51.);
    assert_eq!(l.editor.x, 1. + 16.);
    assert!(l.step.permission == PermissionFit::Label || l.step.fit != ModelFit::Full);
}

#[test]
fn geometry_own_row_flat_ring_two_px_before_the_model() {
    let l = measure(&snap("a\nb"), &c(760.), &metrics());
    assert_eq!(l.mode, FrameMode::Expanded);
    assert!(l.pill.is_none());
    let (ring, model) = (l.rect(Control::Ring).unwrap(), l.rect(Control::Model).unwrap());
    assert_eq!(ring.w, 30.);
    assert!((model.x - right(ring) - 2.).abs() < 0.01);
    assert!(l.spacer.unwrap().w >= l.reserve);
}

#[test]
fn geometry_typing_never_changes_the_step() {
    for w in (360..=900).step_by(7) {
        let a = measure(&snap(""), &c(w as f32), &metrics());
        let b = measure(&snap("h"), &c(w as f32), &metrics());
        assert_eq!(a.step, b.step, "at {w}");
        assert!(b.rect(Control::Mic).is_some());
    }
}

#[test]
fn geometry_the_line_narrows_part_by_part_and_keeps_the_placeholder_whole() {
    let m = metrics();
    let mut last = ModelFit::Full;
    // At one container size: a container query changes the type, and with it the steps.
    for w in (300..=1000).rev() {
        let l = measure(&snap(""), &LayoutConstraints { container_width: 1100., ..c(w as f32) }, &m);
        assert_eq!(l.mode, FrameMode::Compact);
        assert!(l.step.fit.order() >= last.order(), "backs up at {w}");
        last = l.step.fit;
        let field = l.rect(Control::Field).unwrap();
        if l.step.fit != ModelFit::Icon {
            assert!(field.w >= l.reserve, "at {w}: {} < {}", field.w, l.reserve);
            assert!(m.width(&l.placeholder, TextSpec::new(l.type_.field, 400.)) <= field.w - 2.);
        }
    }
    assert_eq!(last, ModelFit::Icon);
}

#[test]
fn geometry_floating_stays_on_one_line_down_to_the_mark_alone() {
    for w in (360..=760).rev() {
        let l = measure(&snap(""), &LayoutConstraints { placement: Placement::Floating, width: w as f32, container_width: w as f32, ..LayoutConstraints::default() }, &metrics());
        assert_eq!(l.mode, FrameMode::Compact, "at {w}");
        assert!(!l.surface);
        assert!(l.rect(Control::Model).is_some() && l.rect(Control::Ring).is_some());
        assert_eq!(l.card.h, 51.);
        assert_eq!(l.type_.gap, 10.);
        if w == 360 {
            assert_eq!(l.step.fit, ModelFit::Icon);
            let field = l.rect(Control::Field).unwrap();
            assert!(metrics().width("Send follow-up", TextSpec::new(l.type_.field, 400.)) <= field.w);
        }
    }
}

#[test]
fn geometry_floating_new_chat_starts_on_one_line_with_its_long_hint_by_whole_clauses() {
    let mut cc = LayoutConstraints { placement: Placement::Floating, started: false, width: 420., container_width: 420., ..LayoutConstraints::default() };
    cc.tray = Some(TraySpec { project: Some("cadrega".into()), machine: Some("Locale".into()), ..TraySpec::default() });
    let l = measure(&snap(""), &cc, &metrics());
    assert_eq!(l.mode, FrameMode::Compact);
    assert!(l.rect(Control::Ring).is_none(), "no ring before the chat exists");
    let readings = placeholder_steps(LONG_HINT);
    assert!(readings.contains(&l.placeholder));
    let (tray, items) = l.tray.clone().unwrap();
    // surfaces.css `.cs-box.is-floating .fc-tray`: 15 px in from the card's sides as on the
    // page, 43 px tall, stopping square at the card's top edge, all of it above the card
    // (offset by 2 px at y = 0 so its 1 px outer ring stays inside the footer clip).
    assert_eq!((tray.x, tray.y, tray.w, tray.h), (15., 2., 420. - 30., 43.));
    assert_eq!(l.card.y, 45.);
    assert_eq!(l.ground_top(), l.card.y, "the card's ground begins under the tray");
    // Where it runs, then its project; no «•••» unless a project of this Mac's is said to have one.
    assert_eq!(items.iter().map(|i| i.0).collect::<Vec<_>>(), vec![TrayItem::Machine, TrayItem::Project]);
}

#[test]
fn geometry_new_chat_page_grows_under_its_tray_tucked_behind_the_card() {
    let mut s = snap("");
    s.stash = Some(stash_of(4));
    let cc = LayoutConstraints { started: false, tray: Some(TraySpec { project: None, machine: Some("Locale".into()), ..TraySpec::default() }), ..c(754.) };
    let l = measure(&s, &cc, &metrics());
    assert_eq!(l.mode, FrameMode::Expanded);
    assert_eq!(l.placeholder, LONG_HINT);
    let (tray, items) = l.tray.clone().unwrap();
    assert_eq!((tray.x, tray.w), (15., 754. - 30.));
    assert_eq!(tray.h, 43. + 24.);
    assert_eq!(l.card.y, tray.y + 43., "the card covers the tray's last 24 px");
    let stash = items.iter().find(|i| i.0 == TrayItem::Stash).unwrap().1;
    assert!((right(stash) - (right(tray) - 6.)).abs() < 0.01, "the stash at the tray's right end");
    assert!(l.rect(Control::Stash).is_none(), "in a new chat the stash is the tray's");
    // Without a project: where it runs, «Scegli progetto», and the Notes at the right end.
    assert_eq!(items.iter().map(|i| i.0).collect::<Vec<_>>(), vec![TrayItem::Machine, TrayItem::Project, TrayItem::Stash]);
    assert_eq!(l.height, l.card.y + l.card.h + 26.);
    let anchor = l.anchor(PopoverKind::Stash).unwrap();
    assert_eq!(anchor.fit, tray);
}

#[test]
fn geometry_frozen_while_the_picker_is_open_then_free() {
    let open = measure(&snap(""), &c(760.), &metrics());
    let frozen = open.freeze();
    let narrow = measure(&snap(""), &LayoutConstraints { frozen: Some(frozen.clone()), ..c(520.) }, &metrics());
    assert_eq!(narrow.step, open.step);
    assert_eq!(narrow.rect(Control::Model).unwrap().w, frozen.model_width);
    assert_eq!(narrow.placeholder, open.placeholder);
    let free = measure(&snap(""), &c(520.), &metrics());
    assert!(free.step.fit.order() > open.step.fit.order());
}

#[test]
fn geometry_grows_for_a_newline_files_chats_or_text_wider_than_the_line() {
    assert_eq!(measure(&snap("one line"), &c(760.), &metrics()).mode, FrameMode::Compact);
    assert_eq!(measure(&snap("a\nb"), &c(760.), &metrics()).mode, FrameMode::Expanded);
    assert_eq!(measure(&snap(&"word ".repeat(60)), &c(760.), &metrics()).mode, FrameMode::Expanded);
    let mut s = snap("");
    s.draft.chats.push(ChatReference { id: "c2".into(), title: "Other chat".into(), computer: None });
    let l = measure(&s, &c(760.), &metrics());
    assert_eq!(l.mode, FrameMode::Expanded);
    assert_eq!(l.chips.len(), 1);
    assert_eq!(l.strip.unwrap().y, l.card.y + 1.);
    assert_eq!(l.field.y, l.strip.unwrap().y + l.strip.unwrap().h);
    let mut s = snap("");
    s.draft.files.push(super::attach::DraftAttachment { token: 7, fingerprint: "f".into(), size: 2048, name: "notes.pdf".into(), mime: "application/pdf".into(), state: super::attach::AttachmentState::Uploading });
    let l = measure(&s, &c(760.), &metrics());
    assert_eq!(l.mode, FrameMode::Expanded);
    assert_eq!(l.chips[0].1.w, 236.);
    assert_eq!(l.field.h, 46., "the field's floor with files");
}

/// Artefatti v3: this Mac's chat draws its attached artifacts as tiles at the pictures' height, in
/// the things' own proportions as the core said them (the kind's until then), a whole canvas as
/// a deck; another Computer's chat keeps their labels.
#[test]
fn geometry_draws_artifacts_as_tiles_of_their_shape_here_and_labels_there() {
    use cadrega_core_client::{ArtifactRef, artifacts::ArtifactThumb};
    let canvas = "00000000-0000-4000-8000-000000000006";
    let board = ArtifactRef::read(&serde_json::json!({ "kind": "canvas", "id": canvas, "title": "Tavole", "pageId": "p", "boardId": "b" })).unwrap();
    let page = ArtifactRef::read(&serde_json::json!({ "kind": "page", "id": "p1", "title": "Note" })).unwrap();
    let whole = ArtifactRef::read(&serde_json::json!({ "kind": "canvas", "id": canvas, "title": "Tavole" })).unwrap();
    let mut s = snap("");
    s.draft.artifacts = vec![board.clone(), page.clone(), whole.clone()];
    let wide: ArtifactThumb = serde_json::from_value(serde_json::json!({ "kind": "canvas", "w": 1600, "h": 900 })).unwrap();
    let here = LayoutConstraints { artifact_tiles: true, artifact_thumbs: [(board.key(), wide)].into_iter().collect(), ..c(760.) };
    let l = measure(&s, &here, &metrics());
    let tiles: Vec<(Chip, f32, f32)> = l.chips.iter().map(|(chip, r)| (*chip, r.w, r.h)).collect();
    assert_eq!(tiles, [
        (Chip::ArtifactTile(0), (82. * 1600. / 900_f32).round(), 82.),
        (Chip::ArtifactTile(1), (82. * 0.75_f32).round(), 82.),
        (Chip::ArtifactTile(2), (78. * 1.6_f32).round() + 4., 82.),
    ]);
    assert_eq!(l.field.h, 46., "the field's floor with pictures");
    let there = measure(&s, &c(760.), &metrics());
    assert!(there.chips.iter().all(|(chip, r)| matches!(chip, Chip::Artifact(_)) && r.h == 30.));
}

#[test]
fn geometry_paired_has_no_microphone_and_no_stash_and_always_sends() {
    let mut s = snap("");
    s.stash = Some(stash_of(2));
    let l = measure(&s, &LayoutConstraints { placement: Placement::Paired, ..c(760.) }, &metrics());
    assert_eq!(l.send, SendAction::Send);
    assert!(l.rect(Control::Stash).is_none() && l.rect(Control::Mic).is_none());
}

#[test]
fn steering_does_not_move_the_composer_or_hide_other_messages_and_failures() {
    let mut s = snap("");
    let idle = measure(&s, &c(760.), &metrics());
    s.held = Some(json!({"ids":{"queueId":"direct"},"content":{"mode":"steer"}}));
    s.held_sending = true;
    for state in ["queued", "sending"] {
        s.footer.rows = vec![serde_json::from_value(json!({
            "id":"direct","conversationId":"c1","text":"follow up","state":state,"revision":1
        })).unwrap()];
        let l = measure(&s, &c(760.), &metrics());
        assert!(l.bands.is_empty());
        assert_eq!(l.card.y, idle.card.y);
    }
    s.footer.rows.push(serde_json::from_value(json!({
        "id":"other","conversationId":"c1","text":"keep","state":"queued","revision":1
    })).unwrap());
    assert_eq!(s.visible_queue().map(|q| q.id.as_str()).collect::<Vec<_>>(), ["other"]);
    s.held_sending = false;
    s.footer.rows[0].state = "uncertain".into();
    assert_eq!(s.visible_queue().count(), 2);
    let l = measure(&s, &c(760.), &metrics());
    assert_eq!(l.bands.iter().map(|b| b.0).collect::<Vec<_>>(), [Band::Queue, Band::Attempt]);
}

#[test]
fn geometry_bands_stand_above_the_card_queue_first() {
    let mut s = snap("");
    s.footer.rows = (0..3)
        .map(|i| serde_json::from_value(json!({"id": format!("q{i}"), "conversationId": "c1", "text": "later", "state": if i == 2 { "uncertain" } else { "queued" }, "revision": 1})).unwrap())
        .collect();
    s.notice = Some("Le note sono disponibili sul Mac che ospita la chat".into());
    let l = measure(&s, &c(760.), &metrics());
    let kinds: Vec<Band> = l.bands.iter().map(|b| b.0).collect();
    assert_eq!(kinds, vec![Band::Queue, Band::Notice]);
    let queue = l.bands[0].1;
    assert_eq!(queue.y, 8.);
    assert_eq!(queue.h, 2. + 12. + 28. + 3. * 40. + 2. * 5.);
    assert!(l.card.y >= right_bottom(l.bands[1].1) + 10.);
    let folded = measure(&s, &LayoutConstraints { queue_folded: true, ..c(760.) }, &metrics());
    assert_eq!(folded.bands[0].1.h, 2. + 12. + 28.);
}

fn right_bottom(r: crate::motion::Rect) -> f32 {
    r.y + r.h
}

#[test]
fn geometry_popovers_hang_from_their_controls_inside_the_window() {
    let mut s = snap("");
    s.stash = Some(stash_of(1));
    let l = measure(&s, &c(760.), &metrics());
    let bounds = crate::motion::Rect { x: -80., y: -600., w: 920., h: 700. };
    let model = l.rect(Control::Model).unwrap();
    let a = l.anchor(PopoverKind::Model).unwrap().place(300., bounds);
    assert_eq!(a.w, 422.);
    let centre = (model.x + model.w / 2.).clamp(bounds.x + 12. + a.w/2., bounds.x + bounds.w - 12. - a.w/2.);
    assert!((a.x + a.w / 2. - centre).abs() < 0.01);
    assert_eq!(a.y + a.h, l.card.y - 8.);
    let st = l.anchor(PopoverKind::Stash).unwrap().place(200., bounds);
    assert_eq!(st.x + st.w, l.card.x + l.card.w);
    assert_eq!(st.w, 440.);
    let cu = l.anchor(PopoverKind::Context).unwrap().place(345., bounds);
    assert_eq!((cu.x, cu.y + cu.h), (l.card.x, l.card.y - 10.));
    // A narrow window clamps the model picker 12 px inside it.
    let tight = crate::motion::Rect { x: 0., y: -600., w: 300., h: 700. };
    let a = l.anchor(PopoverKind::Model).unwrap().place(300., tight);
    assert!(a.x >= 8. && a.x + a.w <= 300. - 8. + 0.01 && a.w == 276.);
}

#[test]
fn geometry_narrow_widths_take_the_stylesheets_smaller_type() {
    assert_eq!(type_for(&LayoutConstraints { container_width: 700., ..c(600.) }, true).model, 14.);
    assert_eq!(type_for(&LayoutConstraints { container_width: 700., ..c(600.) }, true).gap, 7.);
    assert_eq!(mic_room(&type_for(&c(760.), true)), MIC_ROOM);
    let small = LayoutConstraints { container_width: 480., ..c(440.) };
    assert_eq!((type_for(&small, true).field, type_for(&small, true).model, type_for(&small, false).gap), (16., 13., 8.));
    let window = LayoutConstraints { viewport: (700., 800.), ..c(600.) };
    let t = type_for(&window, true);
    assert_eq!((t.field, t.model, t.model_pad, t.model_gap), (16., 13., 4., 5.));
}

// ── The popovers' keyboards ───────────────────────────────────────────────────────────────

fn key(k: &str) -> PickerKey {
    match k {
        "up" => PickerKey::Up,
        "down" => PickerKey::Down,
        "left" => PickerKey::Left,
        "right" => PickerKey::Right,
        "enter" => PickerKey::Enter,
        "esc" => PickerKey::Escape,
        "tab" => PickerKey::Tab,
        "home" => PickerKey::Home,
        "end" => PickerKey::End,
        t => PickerKey::Text(t.into()),
    }
}

#[test]
fn keys_read_from_keystrokes() {
    let k = |key: &str, ch: Option<&str>, m: Modifiers| PickerKey::from_keystroke(&Keystroke { modifiers: m, key: key.into(), key_char: ch.map(str::to_string) });
    let none = Modifiers::default();
    assert_eq!(k("up", None, none), Some(PickerKey::Up));
    assert_eq!(k("up", None, Modifiers { alt: true, ..none }), Some(PickerKey::MoveUp));
    assert_eq!(k("tab", None, Modifiers { shift: true, ..none }), Some(PickerKey::BackTab));
    assert_eq!(k("backspace", None, Modifiers { platform: true, ..none }), Some(PickerKey::Remove));
    assert_eq!(k("s", Some("s"), none), Some(PickerKey::Text("s".into())));
    assert_eq!(k("m", None, Modifiers { control: true, shift: true, ..none }), None, "⌃⇧M is the window's");
    assert_eq!(k("s", None, Modifiers { platform: true, ..none }), None, "⌘S is the window's");
    assert_eq!(step(&[true, false, true], Some(2), 1, true), Some(0));
    assert_eq!(step(&[true, false, true], Some(2), 1, false), Some(2));
    assert_eq!(step(&[true, false, true], None, -1, true), Some(2), "↑ with nothing lit is the last");
    assert_eq!(step(&[false, false], None, 1, true), None);
}

fn model_picker() -> ModelPickerState {
    let mut usage: cadrega_core_client::composer::UsageSnapshot = serde_json::from_value(json!({
        "accounts": [{"instanceId": "claude:default", "provider": "claude", "limits": {"windows": [{"id": "five_hour", "kind": "session", "usedPercent": 80.0}, {"id": "seven_day", "kind": "weekly", "usedPercent": 40.0}], "checkedAt": 1, "source": "live"}}],
        "scanning": false, "timeZone": "Europe/Rome"
    }))
    .unwrap();
    usage.scanned_at = None;
    ModelPickerState::new(Some(&catalog()), Some(&usage), &selection(Provider::Claude, None, "opus-5.5", "xhigh"), &PickerContext::default())
}

fn cli_fixture() -> Vec<super::picker::model::CliVersionHint> {
    super::picker::model::CliVersionHint::parse(&json!({"versions":[
        {"provider":"claude", "label":"Claude Code", "installed":"1.0.0", "latest":"2.0.0", "canUpdate":true, "newer":true},
        {"provider":"codex", "label":"Codex", "installed":"1.0.0", "latest":"3.0.0", "newer":true,
         "alternateBinaries":[{"path":"/old", "newer":false}, {"path":"/new", "newer":true}]},
        {"provider":"grok", "label":"Grok", "installed":"1.0", "latest":"2.0", "newer":true},
        {"provider":"meta", "label":"Meta", "installed":"1.0", "latest":"1.0", "newer":false},
        {"provider":"demo", "label":"Demo", "installed":null, "newer":true}
    ]}), None).unwrap()
}

#[test]
fn cli_snapshots_parse_direct_and_wrapped_versions_without_false_success() {
    use super::picker::model::CliVersionHint;
    let hints = cli_fixture();
    assert_eq!(hints.len(), 4);
    assert_eq!(hints[1].alt_newer_path.as_deref(), Some("/new"));
    assert!(hints[0].dot(Provider::Claude) && !hints[0].dot(Provider::Codex));
    let mut snapshot = json!({"versions":[{"provider":"claude","label":"Claude","installed":"2","newer":false}]});
    let direct = CliVersionHint::parse(&snapshot, Some("claude")).unwrap();
    assert!(direct[0].updated && !direct[0].dot(Provider::Claude));
    assert_eq!(CliVersionHint::parse(&json!({"type":"provider.versions","versions":snapshot}), Some("claude")), Some(direct));
    snapshot["versions"][0]["updateError"] = json!("failed");
    assert!(!CliVersionHint::parse(&snapshot, Some("claude")).unwrap()[0].updated);
    assert!(CliVersionHint::parse(&json!({}), None).is_none());
}

#[test]
fn cli_picker_keys_commit_the_advertised_action_only_in_an_unfiltered_local_list() {
    let mut picker = model_picker();
    picker.cli_hints = cli_fixture().into();
    picker.toggle_models();
    let i = picker.rows.len() - 5;
    assert_eq!(picker.rows[i+3..], [ModelRow::DefaultModel, ModelRow::ManageProviders]);
    picker.focus = ModelFocus::Row(i + 1);
    picker.handle_key(&PickerKey::Up);
    assert_eq!(picker.handle_key(&PickerKey::Enter), KeyOutcome::Commit(ModelCommit::CliUpdate { provider: "claude".into() }));
    let mut hints = cli_fixture();
    hints[0].updating = true;
    picker.cli_hints = hints.into();
    picker.rebuild();
    assert_eq!(picker.handle_key(&PickerKey::Enter), KeyOutcome::Handled);
    picker.handle_key(&PickerKey::Down);
    assert_eq!(picker.handle_key(&PickerKey::Enter), KeyOutcome::Commit(ModelCommit::CliUseBinary { provider: "codex".into(), path: "/new".into() }));
    picker.handle_key(&PickerKey::Down);
    assert_eq!(picker.handle_key(&PickerKey::Enter), KeyOutcome::Commit(ModelCommit::Settings(CatalogPage::ProviderVersions)));
    let mut hints = cli_fixture();
    hints[0].newer = false;
    hints[0].updated = true;
    picker.cli_hints = hints.into();
    picker.rebuild();
    assert!(!picker.rows[i].focusable());
    assert_eq!(picker.activate(i), KeyOutcome::Handled);
    let no_hints = |p: &ModelPickerState| !p.rows.iter().any(|r| matches!(r, ModelRow::CliUpdate { .. }));
    picker.query = "Claude".into();
    picker.rebuild();
    assert!(no_hints(&picker));
    picker.query.clear();
    picker.local = false;
    picker.rebuild();
    assert!(no_hints(&picker));
}

#[gpui::test]
fn cli_picker_mouse_click_commits_without_closing_the_catalog(cx: &mut gpui::TestAppContext) {
    use super::picker::PickerEvent;
    let mut picker = model_picker();
    picker.accounts.clear();
    picker.cli_hints = vec![cli_fixture().remove(0)].into();
    picker.toggle_models();
    let (view, cx) = cx.add_window_view(|_, _| PickerView::new(PickerState::Model(picker), Theme::flat_dark()));
    let sent = std::rc::Rc::new(std::cell::Cell::new(false));
    let heard = sent.clone();
    cx.update(|_, cx| {
        cx.subscribe(&view, move |_, event: &PickerEvent, _| {
            if let PickerEvent::Commit(commit) = event {
                assert_eq!(commit, &PickerCommit::Model(ModelCommit::CliUpdate { provider: "claude".into() }));
                assert!(!commit.closes());
                heard.set(true);
            }
        }).detach();
    });
    cx.run_until_parked();
    click(cx, "mp-row-0");
    assert!(sent.get());
}

#[gpui::test]
fn cli_dot_tracks_the_selected_local_provider_and_disappears_during_update(cx: &mut gpui::TestAppContext) {
    use super::render::ComposerView;
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(chat_target(), Placement::Main, snap(""), Theme::flat_dark(), window, cx));
    let mut hints = cli_fixture();
    for (placement, updating, visible) in [(Placement::Main, false, true), (Placement::Main, true, false), (Placement::Paired, false, false)] {
        hints[0].updating = updating;
        cx.update(|_, cx| view.update(cx, |v, cx| {
            v.set_cli_hints(&hints.clone().into(), cx);
            v.set_placement(placement, cx);
        }));
        cx.run_until_parked();
        cx.update(|window, cx| {
            let v = view.read(cx);
            let constraints = v.constraints(window, cx);
            assert_eq!(constraints.cli_dot, visible);
            let expected = measure(v.snapshot(), &constraints, &TextMetrics::from_window(window, Theme::flat_dark().font));
            assert_eq!(v.layout().unwrap().rect(Control::Model), expected.rect(Control::Model));
        });
        if visible {
            assert_eq!(cx.debug_bounds("cmp-cli-dot").unwrap().size.width, gpui::px(6.));
        }
    }
}

#[test]
fn model_picker_steps_back_a_list_before_it_closes() {
    let mut p = model_picker();
    assert_eq!(p.step, ModelStep::Effort);
    assert_eq!(p.heading(), ("Molto alto".into(), "Opus 5.5".into()));
    assert_eq!(p.levels, vec!["high", "xhigh", "max"]);
    assert_eq!(p.handle_key(&key("enter")), KeyOutcome::Handled);
    assert_eq!(p.step, ModelStep::Catalog);
    // The keyboard lands on the checked model.
    let checked = p.rows.iter().position(|r| matches!(r, ModelRow::Model { checked: true, .. })).unwrap();
    assert_eq!(p.focus, ModelFocus::Row(checked));
    assert_eq!(p.handle_key(&key("esc")), KeyOutcome::Handled);
    assert_eq!(p.step, ModelStep::Effort);
    assert_eq!(p.handle_key(&key("esc")), KeyOutcome::Close);
}

#[test]
fn model_picker_rows_wrap_others_go_back_and_digits_search() {
    let mut p = model_picker();
    p.toggle_models();
    let focusable: Vec<usize> = p.rows.iter().enumerate().filter(|(_, r)| r.focusable()).map(|(i, _)| i).collect();
    p.focus = ModelFocus::Row(*focusable.last().unwrap());
    p.handle_key(&key("down"));
    assert_eq!(p.focus, ModelFocus::Row(focusable[0]), "↓ wraps to the first");
    p.handle_key(&key("up"));
    assert_eq!(p.focus, ModelFocus::Row(*focusable.last().unwrap()));
    assert!(p.rows.contains(&ModelRow::MoreModels));
    let more = p.rows.iter().position(|r| *r == ModelRow::MoreModels).unwrap();
    p.focus = ModelFocus::Row(more);
    p.handle_key(&key("enter"));
    assert!(p.others);
    assert!(matches!(p.rows[1], ModelRow::Model { ref label, .. } if label.contains("Haiku")));
    p.activate(0);
    assert!(!p.others);
    assert_eq!(p.step, ModelStep::Catalog);
    p.handle_key(&key("5"));
    assert_eq!(p.query, "5");
    p.handle_key(&PickerKey::Backspace);
    p.handle_key(&key("down"));
    match p.handle_key(&key("enter")) {
        KeyOutcome::Commit(ModelCommit::Select(s)) => {
            assert_eq!((s.model.as_str(), s.effort.as_str()), ("sonnet-5.5", "high"));
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(p.step, ModelStep::Effort);
}

#[test]
fn model_picker_effort_speed_and_providers() {
    let mut p = model_picker();
    // ← steps the effort down and commits it; → past the model's own top sends its highest.
    match p.handle_key(&key("left")) {
        KeyOutcome::Commit(ModelCommit::Select(s)) => assert_eq!(s.effort, "high"),
        other => panic!("{other:?}"),
    }
    // The step above is the picker's at once (optimistic): the next one reads from «high».
    assert_eq!(p.selection.effort, "high");
    assert_eq!(p.levels[p.effort], "high");
    match p.handle_key(&key("end")) {
        // «max» is the picture's: the model's top («xhigh») goes.
        KeyOutcome::Commit(ModelCommit::Select(s)) => assert_eq!(s.effort, "xhigh"),
        other => panic!("{other:?}"),
    }
    assert_eq!(p.levels[p.effort], "max");
    assert_eq!(p.handle_key(&key("right")), KeyOutcome::Handled, "held at the end");
    p.handle_key(&key("tab"));
    match p.handle_key(&key("enter")) {
        KeyOutcome::Commit(ModelCommit::Select(s)) => assert!(s.fast, "Opus has a fast tier"),
        other => panic!("{other:?}"),
    }
    p.toggle_models();
    assert_eq!(p.step, ModelStep::Catalog);
    let labels: Vec<_> = p.accounts.iter().map(|a| a.entry.name.as_str()).collect();
    assert_eq!(labels, vec!["Claudio", "Lavoro", "Grok"]);
    let active = &p.accounts[p.active().unwrap()];
    assert_eq!(active.left, Some((20, super::picker::model::Headroom::Low)));
    assert_eq!(active.quota(), "20%");
    assert!(active.tip.contains("5 ore") && active.tip.contains("Settimana"));
    let grok = p.accounts.iter().position(|a| a.entry.id == "grok:default").unwrap();
    assert_eq!(p.accounts[grok].note.as_deref(), Some("Accedi"));
    let sign_in = p.rows.iter().position(|r| matches!(r, ModelRow::SignIn { account, .. } if *account == grok)).unwrap();
    assert_eq!(p.activate(sign_in), KeyOutcome::Commit(ModelCommit::Settings(CatalogPage::Providers)));
    let mut q = ModelPickerState::new(Some(&catalog()), None, &selection(Provider::Claude, None, "opus-5.5", "xhigh"), &PickerContext { entries: vec![], other_computer: Some("Mac mini".into()) });
    q.toggle_models();
    assert_eq!(q.accounts[grok].note.as_deref(), Some("Si collega su Mac mini"));
    assert_eq!(q.activate(sign_in), KeyOutcome::Handled);
    assert!(!q.rows.contains(&ModelRow::ManageProviders));
    q.handle_key(&key("grok"));
    let row = q.rows.iter().position(|r| matches!(r, ModelRow::SignIn { account, .. } if *account == grok)).unwrap();
    assert!(!q.rows[row].focusable());
    for _ in 0..6 {
        q.handle_key(&key("down"));
        assert_ne!(q.focus, ModelFocus::Row(row));
    }
    // Settings' entries order and hide the accounts.
    let entries = vec![
        ProviderEntry { id: "codex:work".into(), provider: Provider::Codex, name: "Lavoro".into(), preset: Some("aqua".into()), hidden: false, disabled: false },
        ProviderEntry { id: "claude:default".into(), provider: Provider::Claude, name: "Claudio".into(), preset: None, hidden: true, disabled: false },
    ];
    let mut r = ModelPickerState::new(Some(&catalog()), None, &selection(Provider::Claude, None, "opus-5.5", "xhigh"), &PickerContext { entries, other_computer: None });
    r.toggle_models();
    assert_eq!(r.accounts.len(), 1);
}

#[test]
fn model_picker_reset_times_read_as_the_picker_says_them() {
    let day = 86_400_000.;
    // 2026-12-04 Friday 12:00 UTC, the zone at +60.
    let now = 1_796_385_600_000.;
    assert_eq!(quando(now + 3_600_000., now, 60, 60), "alle 14:00");
    assert_eq!(quando(now + 2. * day, now, 60, 60), "dom 13:00");
    assert_eq!(quando(now + 10. * day, now, 60, 60), "14 dic");
}

fn snap_running(confirm: bool) -> ComposerSnapshot {
    let mut s = snap("");
    s.footer.running = true;
    s.footer.active_permission = Some(PermissionMode::Ask);
    s.footer.next_permission = Some(PermissionMode::AcceptEdits);
    s.confirm_full_access = confirm;
    s
}

#[test]
fn permission_picker_confirms_full_access_explicitly() {
    let mut p = PermissionPickerState::new(&snap_running(false), Provider::Claude);
    assert_eq!(p.rows.len(), 4);
    assert_eq!(p.highlight, Some(0));
    assert!(p.pending(), "a run keeps the mode it started with");
    assert!(p.running_note().unwrap().starts_with("Claude applica"));
    p.handle_key(&key("up"));
    assert_eq!(p.highlight, Some(3), "↑ wraps to the last");
    let full = p.handle_key(&key("enter"));
    assert_eq!(full, KeyOutcome::Commit(PermissionCommit::Choose(PermissionMode::FullAccess)));
    assert!(!PickerCommit::Permission(PermissionCommit::Choose(PermissionMode::FullAccess)).closes(), "it stays for its confirmation");
    // The store asks to confirm: the menu becomes the confirmation, «Annulla» first.
    p.sync(&snap_running(true));
    assert!(p.confirming);
    assert_eq!(p.confirm_title(), "Abilitare Ignora autorizzazioni?");
    assert_eq!(p.confirm_focus, ConfirmButton::Cancel);
    assert_eq!(p.handle_key(&key("enter")), KeyOutcome::Commit(PermissionCommit::Confirm(false)));
    assert_eq!(p.handle_key(&key("tab")), KeyOutcome::Handled);
    assert_eq!(p.handle_key(&key("enter")), KeyOutcome::Commit(PermissionCommit::Confirm(true)));
    assert!(PickerCommit::Permission(PermissionCommit::Confirm(true)).closes());
    assert!(!PickerCommit::Permission(PermissionCommit::Confirm(false)).closes());
    assert_eq!(p.handle_key(&key("esc")), KeyOutcome::Commit(PermissionCommit::Dismiss));
    assert!(PickerCommit::Permission(PermissionCommit::Dismiss).closes());
    // Back to the list: digits pick a row, the others apply at once.
    p.sync(&snap_running(false));
    assert_eq!(p.handle_key(&key("2")), KeyOutcome::Commit(PermissionCommit::Choose(PermissionMode::Ask)));
    assert!(PickerCommit::Permission(PermissionCommit::Choose(PermissionMode::Ask)).closes());
    assert_eq!(p.handle_key(&key("esc")), KeyOutcome::Close);
    // Full access again changes nothing.
    let mut s = snap("");
    s.footer.next_permission = Some(PermissionMode::FullAccess);
    let p = PermissionPickerState::new(&s, Provider::Codex);
    assert_eq!(p.choose(2), KeyOutcome::Close);
    assert_eq!(p.heading(), "Come approvare le azioni di Codex?");
}

#[test]
fn stash_panel_walks_restores_moves_and_says_when_it_is_elsewhere() {
    let mut s = snap("");
    s.stash = Some(stash_of(3));
    let mut p = StashPanelState::new(&s, false);
    assert_eq!(p.count(), 3);
    p.handle_key(&key("up"));
    assert_eq!(p.highlight, Some(2), "↑ with nothing lit is the last");
    p.handle_key(&key("down"));
    assert_eq!(p.highlight, Some(0), "↓ wraps");
    p.missing.insert("a0".into());
    assert_eq!(p.handle_key(&key("enter")), KeyOutcome::Commit(StashCommit::Restore { id: "s0".into(), missing: ["a0".to_string()].into() }));
    assert_eq!(p.handle_key(&PickerKey::MoveDown), KeyOutcome::Commit(StashCommit::Move { from: 0, to: 1 }));
    assert_eq!(p.highlight, Some(1), "the highlight follows its row");
    p.highlight = Some(2);
    assert_eq!(p.handle_key(&PickerKey::MoveDown), KeyOutcome::Handled, "held at the end");
    assert_eq!(p.handle_key(&PickerKey::Remove), KeyOutcome::Commit(StashCommit::Archive(p.entries[2].id.clone())));
    // The store's new list: the highlight stays on its entry.
    let id = p.entries[1].id.clone();
    p.highlight = Some(1);
    let mut s2 = s.clone();
    s2.stash.as_mut().unwrap().entries.retain(|e| e.id != "s2");
    s2.stash.as_mut().unwrap().entries.retain(|e| e.id != "s1" || id == "s1");
    p.sync(&s2, false);
    assert!(p.highlight.is_none_or(|i| p.entries.get(i).is_some()));
    assert_eq!(p.handle_key(&key("esc")), KeyOutcome::Close);
    let paired = StashPanelState::new(&s, true);
    assert_eq!(paired.unavailable.as_deref(), Some(stash::PAIRED));
    assert!(paired.entries.is_empty());
    assert_eq!(stash::age(0, 30_000), "now");
    assert_eq!(stash::age(0, 5 * 60_000), "5m ago");
    assert_eq!(stash::age(0, 26 * 3_600_000), "yesterday");
    assert_eq!(stash::age(0, 19 * 86_400_000), "19d ago");
    assert_eq!(stash::age(0, 40 * 86_400_000), "last mo.");
    assert_eq!(stash::preview(&"word ".repeat(30)).unwrap().chars().count(), 91);
    assert_eq!(stash::preview("  \n "), None);
    assert_eq!(stash::tile_word("report.pdf", "application/pdf").as_deref(), Some("PDF"));
    assert_eq!(stash::tile_word("shot.png", "image/png"), None);
}

#[test]
fn the_notes_are_named_notes_and_a_tile_is_a_picture_only_for_what_a_page_draws() {
    assert_eq!(stash::TITLE, "Notes");
    assert_eq!((stash::count_words(0), stash::count_words(1), stash::count_words(105)), ("Notes".to_string(), "1 note".to_string(), "105 notes".to_string()));
    assert!(stash::EMPTY.contains("⌘S") && stash::EMPTY.contains("nota") && stash::PAIRED.starts_with("Le note"));
    // StashPanel.tsx `IMAGE`: four formats are pictures; anything else is its extension.
    for (name, mime) in [("a.png", "image/png"), ("a.jpg", "image/jpeg"), ("a.gif", "image/gif"), ("a.webp", "image/webp"), ("shot.PNG", ""), ("photo.jpeg", "application/octet-stream")] {
        assert!(stash::is_image(name, mime), "{name} {mime}");
        assert_eq!(stash::tile_word(name, mime), None);
    }
    for (name, mime, word) in [("clip.mov", "video/quicktime", "MOV"), ("clip.mp4", "video/mp4", "MP4"), ("scan.tif", "image/tiff", "TIF"), ("doc.pdf", "application/pdf", "PDF"), ("photo.heic", "image/heic", "HEIC"), ("README", "text/plain", "FILE"), ("archive.tar.gzip2x", "", "FILE")] {
        assert!(!stash::is_image(name, mime), "{name} {mime}");
        assert_eq!(stash::tile_word(name, mime).as_deref(), Some(word));
    }
}

#[test]
fn the_notes_thumbnails_are_wanted_for_the_note_shown_first_then_the_rows_in_sight_then_the_first_notes() {
    let mut notes = stash_of(40);
    // A note with three pictures and a film: its row shows two tiles, its card all of them.
    notes.entries[30].attachments = serde_json::from_value(json!([
        {"id": "p1", "name": "1.png", "size": 10, "type": "image/png"},
        {"id": "p2", "name": "2.png", "size": 10, "type": "image/png"},
        {"id": "p3", "name": "3.png", "size": 10, "type": "image/png"},
        {"id": "film", "name": "clip.mov", "size": 10, "type": "video/quicktime"}
    ]))
    .unwrap();
    let ids = |shown: Option<&str>, sight: usize| stash::thumbs_wanted(&notes.entries, shown, sight).iter().map(|a| a.id.clone()).collect::<Vec<_>>();
    // As the Notes open: the rows in sight are the first, then up to the 25th.
    let opened = ids(None, 0);
    assert_eq!(opened.len(), stash::THUMB_ROWS);
    assert_eq!(&opened[..3], ["a0", "a1", "a2"]);
    assert!(!opened.contains(&"a25".to_string()) && !opened.contains(&"film".to_string()));
    // Scrolled: the rows in sight come first, each asked once.
    let scrolled = ids(None, 28);
    assert_eq!(&scrolled[..5], ["a28", "a29", "p1", "p2", "a31"], "a row's two tiles only");
    assert_eq!(scrolled.len(), stash::SIGHT_ROWS + 1 + stash::THUMB_ROWS);
    // The note under the pointer: every picture of it, before anything else, and never its film.
    let shown = ids(Some("s30"), 0);
    assert_eq!(&shown[..4], ["p1", "p2", "p3", "a0"]);
    assert_eq!(shown.iter().filter(|id| *id == "p1").count(), 1);
}

#[test]
fn the_notes_card_stands_beside_the_list_inside_the_window_at_the_size_its_note_takes() {
    use crate::motion::Rect;
    // A text of three lines and no attachment; with five tiles, three to a row at 432.
    assert_eq!(stash::preview_height(3, 0, 432., 0.), 14. + 3. * 28. + 16.);
    assert_eq!(stash::preview_height(1, 5, 432., 0.), 14. + 28. + 25. + 2. * 115. + 7. + 16.);
    assert_eq!(stash::preview_height(0, 0, 432., 1.), 2. + 14. + 28. + 16., "«(no text)» is a line");
    assert_eq!((stash::preview_width(1440.), stash::preview_width(400.), stash::preview_width(200.)), (432., 376., 240.));
    assert_eq!((stash::preview_max_height(900.), stash::preview_max_height(500.), stash::preview_max_height(120.)), (624., 476., 160.));
    let viewport = (1440., 900.);
    let notes = Rect { x: 900., y: 400., w: 440., h: 366. };
    // 8 px to the list's left, level with its top while it is no taller than the list.
    let (r, left) = stash::preview_place(notes, 200., viewport);
    assert!(left);
    assert_eq!(r, Rect { x: 900. - 8. - 432., y: 400., w: 432., h: 200. });
    // Taller than the list: its foot on the list's, growing upwards; never past 624.
    let (r, _) = stash::preview_place(notes, 500., viewport);
    assert_eq!((r.y, r.h), (400. + 366. - 500., 500.));
    let (r, _) = stash::preview_place(notes, 2000., viewport);
    assert_eq!((r.y, r.h), (400. + 366. - 624., 624.), "never taller than 624: it scrolls inside");
    // Held 12 px inside the window, above and below.
    let (r, _) = stash::preview_place(Rect { y: 100., ..notes }, 2000., viewport);
    assert_eq!((r.y, r.h), (12., 624.));
    let (r, _) = stash::preview_place(Rect { y: 800., ..notes }, 200., viewport);
    assert_eq!(r.y, 900. - 200. - 12.);
    // No room on the left: 8 px to the list's right.
    let (r, left) = stash::preview_place(Rect { x: 300., ..notes }, 200., viewport);
    assert!(!left);
    assert_eq!(r.x, 300. + 440. + 8.);
    // No room on either side (a narrow window): on the left, held inside the window.
    let (r, left) = stash::preview_place(Rect { x: 100., w: 380., ..notes }, 200., (500., 900.));
    assert!(left);
    assert_eq!((r.x, r.w), (12., 432.));
    // Its window's shadow room is cut to the gap on the side that faces the list.
    let pad = crate::popover::CARD_PAD;
    assert_eq!(stash::preview_pad(true), [pad[0], pad[1], stash::PREVIEW_GAP, pad[3]]);
    assert_eq!(stash::preview_pad(false), [stash::PREVIEW_GAP, pad[1], pad[2], pad[3]]);
}

#[test]
fn mention_popup_filters_skips_this_chat_and_the_attached_and_chooses_with_the_keys() {
    let chat = |id: &str, title: &str| MentionCandidate { reference: ChatReference { id: id.into(), title: title.into(), computer: None }, detail: None };
    let all = vec![chat("c1", "Composer nativo"), chat("c2", "Il composer web"), chat("c3", "Note"), chat("c4", "Composer remoto")];
    let span = super::editor::MentionSpan { range: 0..4, query: "com".into() };
    let attached = vec![all[3].reference.clone()];
    let mut m = MentionState::new(span.clone(), &all, &attached, Some("c1"));
    assert_eq!(m.rows.iter().map(|r| r.reference.id.as_str()).collect::<Vec<_>>(), vec!["c2"]);
    let mut m2 = MentionState::new(super::editor::MentionSpan { range: 0..1, query: String::new() }, &all, &[], None);
    assert_eq!(m2.rows.len(), 4);
    m2.handle_key(&key("up"));
    assert_eq!(m2.highlight, Some(3), "↑ wraps");
    match m.handle_key(&key("enter")) {
        KeyOutcome::Commit(c) => assert_eq!((c.span, c.reference.id.as_str()), (span.clone(), "c2")),
        other => panic!("{other:?}"),
    }
    let mut empty = MentionState::new(super::editor::MentionSpan { range: 0..4, query: "zzz".into() }, &all, &[], None);
    assert_eq!(empty.handle_key(&key("enter")), KeyOutcome::Ignored, "↵ goes on to the field");
    assert_eq!(empty.handle_key(&key("esc")), KeyOutcome::Close);
    assert_eq!(empty.handle_key(&key("x")), KeyOutcome::Ignored, "typing stays the field's");
    let full: Vec<ChatReference> = (0..8).map(|i| ChatReference { id: format!("x{i}"), title: "x".into(), computer: None }).collect();
    let m = MentionState::new(span, &all, &full, None);
    assert!(m.rows.is_empty() && m.notice.is_some());
}

#[test]
fn context_ring_levels_and_the_cards_words() {
    let u = |used: f64, cap: f64| ContextUsage { used: Some(used), capacity: Some(cap), categories: Default::default() };
    assert_eq!(ContextView::of(Some(&u(50_000., 200_000.))).level, Level::Normal);
    let high = ContextView::of(Some(&u(150_000., 200_000.)));
    assert_eq!((high.level, high.shows_percent, high.full.as_str()), (Level::High, true, "75% Full"));
    assert_eq!(ContextView::of(Some(&u(210_000., 200_000.))).level, Level::Full);
    assert_eq!(ContextView::of(Some(&u(210_000., 200_000.))).ratio, 100.);
    assert_eq!(ContextView::of(None).label, "Context usage: not reported");
    assert_eq!(tokens(Some(1_500.), false), "1.5K");
    assert_eq!(tokens(Some(200_000.), true), "200K");
    assert_eq!(tokens(Some(1_000_000.), true), "1M");
    assert_eq!(tokens(Some(999.), false), "999");
    let mut cat = u(100_000., 200_000.);
    cat.categories.insert("conversation".into(), 60_000.);
    cat.categories.insert("systemPrompt".into(), 10_000.);
    let v = ContextView::of(Some(&cat));
    assert_eq!(v.segments.len(), 8, "seven categories and what was not attributed");
    assert!((v.segments[7].0 - 0.15).abs() < 1e-9);
}

#[gpui::test]
fn popover_controller_routes_keys_and_closes_on_a_choice(cx: &mut gpui::TestAppContext) {
    use gpui::AppContext as _;
    let theme = Theme::flat_dark();
    let state = PickerState::Permission(PermissionPickerState::new(&snap(""), Provider::Codex));
    let view = cx.update(|cx| cx.new(|_| PickerView::new(state, theme)));
    let mut popovers = super::picker::ComposerPopovers { open: Some(super::picker::OpenPicker { kind: PopoverKind::Permission, handle: None, view, rect: Default::default(), _subscription: None }), ..Default::default() };
    let press = |k: &str, ch: Option<&str>| Keystroke { modifiers: Modifiers::default(), key: k.into(), key_char: ch.map(str::to_string) };
    cx.update(|cx| {
        assert_eq!(popovers.handle_key(&press("down", None), cx), KeyRoute::Handled);
        assert_eq!(popovers.handle_key(&Keystroke { modifiers: Modifiers { control: true, shift: true, ..Default::default() }, key: "m".into(), key_char: None }, cx), KeyRoute::Ignored);
        let route = popovers.handle_key(&press("enter", None), cx);
        assert_eq!(route, KeyRoute::Commit(PickerCommit::Permission(PermissionCommit::Choose(PermissionMode::Auto))));
        assert!(popovers.open.is_none(), "a mode chosen closes the menu");
    });
    let view = cx.update(|cx| cx.new(|_| PickerView::new(PickerState::Context(ContextView::of(None)), Theme::flat_dark())));
    let mut popovers = super::picker::ComposerPopovers { open: Some(super::picker::OpenPicker { kind: PopoverKind::Context, handle: None, view, rect: Default::default(), _subscription: None }), ..Default::default() };
    cx.update(|cx| {
        assert_eq!(popovers.handle_key(&press("a", Some("a")), cx), KeyRoute::Ignored);
        assert_eq!(popovers.handle_key(&press("escape", None), cx), KeyRoute::Closed);
        assert!(popovers.kind().is_none());
    });
}

#[gpui::test]
fn the_view_lays_itself_out_from_the_snapshot_and_its_editor(cx: &mut gpui::TestAppContext) {
    use super::render::{ComposerView, FooterFrame};
    use super::state::{ComposerComputer, ComposerPlace, ComposerTarget};
    let target = ComposerTarget { computer: ComposerComputer::Local, place: ComposerPlace::Chat("c1".into()) };
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(target, Placement::Main, snap(""), Theme::flat_dark(), window, cx));
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            v.set_frame(FooterFrame { width: 760., container_width: 848., column_height: 900. }, cx);
            let l = v.measure_now(window, cx);
            assert_eq!(l.mode, FrameMode::Compact);
            assert_eq!(l.placeholder, "Send follow-up");
            assert!(l.rect(Control::Model).is_some() && l.rect(Control::Ring).is_some());
            let mut s = snap("one\ntwo\nthree");
            s.revision = 2;
            v.set_snapshot(s, cx);
            let l = v.measure_now(window, cx);
            assert_eq!(l.mode, FrameMode::Expanded);
            assert_eq!(v.editor().read(cx).text(), "one\ntwo\nthree");
            assert_eq!(l.field.h, 13. + 3. * 26. + 3., "three lines of 26 and the field's padding");
        });
    });
}

// ── Colours ───────────────────────────────────────────────────────────────────────────────

fn luminance(c: Hsla) -> f32 {
    let Rgba { r, g, b, .. } = Rgba::from(c);
    let lin = |v: f32| if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) };
    0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}
fn over(fg: Hsla, ground: Hsla) -> Hsla {
    let (f, g) = (Rgba::from(fg), Rgba::from(ground));
    let a = f.a;
    Hsla::from(Rgba { r: f.r * a + g.r * (1. - a), g: f.g * a + g.g * (1. - a), b: f.b * a + g.b * (1. - a), a: 1. })
}
fn contrast(fg: Hsla, ground: Hsla) -> f32 {
    let (a, b) = (luminance(over(fg, ground)), luminance(ground));
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

fn themes() -> Vec<(String, Mode, Theme)> {
    let styles: Vec<StyleDoc> = serde_json::from_str(include_str!("../kit/data/certified-styles.json")).unwrap();
    let mut out = Vec::new();
    for style in &styles {
        for mode in [Mode::Dark, Mode::Light] {
            out.push((style.id.to_string(), mode, Theme::new(&Appearance::default(), style, mode)));
        }
    }
    out
}

#[test]
fn colours_read_in_flat_and_fume_dark_and_light() {
    let all = themes();
    assert!(all.iter().any(|t| t.0 == "flat") && all.iter().any(|t| t.0 == "fume"));
    for (style, mode, t) in &all {
        let ink = &t.composer;
        let card = ink.card.fill.solid();
        let name = format!("{style} {mode:?}");
        assert_eq!(ink.light, *mode == Mode::Light, "{name}");
        if *mode == Mode::Light {
            assert!(card.l > 0.85, "{name}: a light card");
        } else {
            assert!(card.l < 0.2, "{name}: a dark card");
        }
        assert!(contrast(ink.text, card) >= 7., "{name}: text {}", contrast(ink.text, card));
        assert!(contrast(ink.placeholder, card) >= 2.4, "{name}: placeholder {}", contrast(ink.placeholder, card));
        // The model's three weights: name 100 %, effort 74 %, account 56 %, each still read.
        let name_c = contrast(ink.model_ink, card);
        let effort = contrast(ink.model_ink.opacity(0.74), card);
        let account = contrast(ink.model_ink.opacity(0.56), card);
        assert!(name_c > effort && effort > account, "{name}: hierarchy");
        // The web's own greys: the account at 56 % reads 2.7:1 on Flat's light card.
        assert!(name_c >= 4.5 && effort >= 3.5 && account >= 2.5, "{name}: {name_c} {effort} {account}");
        assert!(contrast(ink.model_ink_hover, card) >= name_c, "{name}: the label rises under the pointer");
        let primary = ink.primary.fill.solid();
        assert!(contrast(ink.primary_ink, primary) >= 7., "{name}: send");
        assert!(contrast(ink.button_ink, ink.button.fill.solid()) >= 3., "{name}: +");
        for arc in [ink.ring_fill, ink.ring_high, ink.ring_full] {
            assert!(contrast(arc, card) >= 3., "{name}: ring {}", contrast(arc, card));
        }
        assert!(contrast(ink.run_ink, ink.run.fill.solid()) >= 4.5, "{name}: permission");
        assert!(contrast(ink.full_access, ink.run.fill.solid()) >= 3., "{name}: full access");
        assert!(contrast(ink.mention, card) >= 3., "{name}: chat chip");
        assert!(contrast(ink.tray_ink, ink.tray.fill.solid()) >= 7., "{name}: tray");
        // Every account's colour on the mark, as hover shows it.
        for p in crate::timeline::worklog::tint::PRESETS.iter() {
            let hue = labels::Hue::of(p).in_mode(ink.light);
            assert!(contrast(hue, card) >= 3., "{name}: {} {}", p.id, contrast(hue, card));
        }
    }
}

#[test]
fn colours_follow_the_style_flat_separate_fume_joined_and_the_light_card_is_the_styles() {
    let flat_dark = Theme::flat_dark();
    assert!(!flat_dark.composer.joined);
    assert_eq!(flat_dark.composer.card.fill.solid(), color("#1d1d1d").unwrap());
    assert_eq!(flat_dark.composer.card.border.map(|b| b.1), Some(color("#303030").unwrap()));
    assert_eq!(flat_dark.composer.radius(true), 28.);
    assert_eq!(flat_dark.composer.radius(false), 23.);
    let flat_light = Theme::new(&Appearance::default(), StyleDoc::flat(), Mode::Light);
    assert_eq!(flat_light.composer.card.fill.solid(), color("#f0f0f0").unwrap(), "the generated sheet's, not design.css's #f1f1f1");
    assert_eq!(flat_light.composer.card.border.map(|b| b.1), Some(color("#dddddd").unwrap()));
    assert_eq!(flat_light.composer.text, color("#333333").unwrap());
    let fume = StyleDoc::certified_one("fume").unwrap();
    let fume_dark = Theme::new(&Appearance::default(), &fume, Mode::Dark);
    assert!(fume_dark.composer.joined);
    assert!(matches!(fume_dark.composer.run.fill, crate::kit::css::Paint::Vertical(_)), "Fumé's run is a well");
    assert!(Theme::new(&Appearance::default(), &fume, Mode::Light).composer.joined);
}

#[test]
fn colours_the_capsule_and_the_lines_above_read_in_flat_and_fume_dark_and_light() {
    let fume = StyleDoc::certified_one("fume").unwrap();
    let themes = [
        ("flat dark", Theme::flat_dark()),
        ("flat light", Theme::new(&Appearance::default(), StyleDoc::flat(), Mode::Light)),
        ("fumé dark", Theme::new(&Appearance::default(), &fume, Mode::Dark)),
        ("fumé light", Theme::new(&Appearance::default(), &fume, Mode::Light)),
    ];
    for (name, theme) in &themes {
        let ink = &theme.composer;
        let ground = ink.capsule.fill.solid();
        // The capsule: its bars and total on its ground, the round buttons' glyphs on theirs.
        assert!(contrast(ink.capsule_ink, ground) >= 7., "{name}: bars {}", contrast(ink.capsule_ink, ground));
        assert!(contrast(ink.capsule_total, ground) >= 7., "{name}: total");
        assert!(contrast(ink.capsule_cancel_ink, ink.capsule_cancel.fill.solid()) >= 3., "{name}: cancel {}", contrast(ink.capsule_cancel_ink, ink.capsule_cancel.fill.solid()));
        assert!(contrast(ink.capsule_stop_mark, ink.capsule_stop.fill.solid()) >= 7., "{name}: stop");
        assert!(contrast(ink.capsule_done_ink, ink.capsule_done) >= 7., "{name}: tick");
        // The spinner's grey is the web's own in both themes (#9a9a9a): 2.3:1 on the light capsule.
        assert!(contrast(ink.capsule_busy, ground) >= 2., "{name}: busy {}", contrast(ink.capsule_busy, ground));
        // A failure: its words and its alert on its own ground.
        let failed = ink.capsule_failed.fill.solid();
        assert!(contrast(ink.capsule_failed_ink, failed) >= 7., "{name}: failure {}", contrast(ink.capsule_failed_ink, failed));
        assert!(contrast(ink.capsule_failed_icon, failed) >= 3., "{name}: alert");
        assert_ne!(failed, ground, "{name}: a failure is told by its ground too");
        // The capsule has a ring of its own and the stylesheet's corners.
        assert!(ink.capsule.shadows.iter().any(|s| s.inset), "{name}: its ring");
        assert_eq!((ink.capsule.radius, ink.capsule_failed.radius), (17., 17.));
        // The lines above: the attention ink on the card, the counts, the Bot's words.
        let card = ink.band.fill.solid();
        assert!(contrast(ink.attention, card) >= 4.5, "{name}: attention {}", contrast(ink.attention, card));
        assert!(contrast(ink.text, card) >= 7., "{name}: an ask's title");
        let chip = ink.chip.fill.solid();
        assert!(contrast(ink.chip_ink, chip) >= 4.5 && contrast(ink.chip_ink_hover, chip) >= 7., "{name}: live diff words");
        // The counts' green is the generated light sheet's own (#4aa44f): 2.7:1 on the light chip.
        assert!(contrast(ink.diff_added, chip) >= 2.5 && contrast(ink.diff_removed, chip) >= 3., "{name}: counts {} {}", contrast(ink.diff_added, chip), contrast(ink.diff_removed, chip));
        assert!(contrast(ink.working_glow, ink.working_ink) > 1.5, "{name}: the pass of light shows");
    }
    // The stylesheet's literals where no style speaks (Flat), each theme's own.
    let (dark, light) = (&themes[0].1.composer, &themes[1].1.composer);
    assert_eq!(dark.capsule.fill.solid(), color("#181818").unwrap());
    assert_eq!(dark.capsule_ink, color("#e5e5e5").unwrap());
    assert_eq!(dark.capsule_cancel.fill.solid(), color("#262626").unwrap());
    assert_eq!(dark.capsule_stop.fill.solid(), color("#e7e7e7").unwrap());
    assert_eq!(dark.capsule_failed.fill.solid(), color("#261d1b").unwrap());
    assert_eq!(light.capsule.fill.solid(), color("#e9e9e9").unwrap());
    assert_eq!(light.capsule_ink, color("#1f1f1f").unwrap());
    assert_eq!(light.capsule_cancel.fill.solid(), color("#dcdcdc").unwrap());
    assert_eq!(light.capsule_stop.fill.solid(), color("#1f1f1f").unwrap());
    assert_eq!(light.capsule_failed.fill.solid(), color("#f3e3de").unwrap());
    assert_eq!((dark.attention, light.attention), (color("#e9b949").unwrap(), color("#9a6500").unwrap()));
    // Fumé's dark capsule is the style's field (a well), its light one the stylesheet's own.
    let (fume_dark, fume_light) = (&themes[2].1.composer, &themes[3].1.composer);
    assert_ne!(fume_dark.capsule.fill, dark.capsule.fill, "the style's field");
    assert_eq!(fume_light.capsule.fill.solid(), color("#e9e9e9").unwrap());
}

// ── The review's fixes: the field, the cards, the round button, the accounts, the popovers ──

fn chat_target() -> super::state::ComposerTarget {
    use super::state::{ComposerComputer, ComposerPlace, ComposerTarget};
    ComposerTarget { computer: ComposerComputer::Local, place: ComposerPlace::Chat("c1".into()) }
}

#[gpui::test]
fn a_long_draft_scrolls_inside_the_capped_field_and_never_runs_over_the_controls(cx: &mut gpui::TestAppContext) {
    use super::render::{ComposerView, FooterFrame};
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(chat_target(), Placement::Main, snap(""), Theme::flat_dark(), window, cx));
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            v.set_frame(FooterFrame { width: 760., container_width: 848., column_height: 600. }, cx);
            let long = (0..40).map(|i| format!("riga {i}")).collect::<Vec<_>>().join("\n");
            let mut s = snap(&long);
            s.revision = 2;
            v.set_snapshot(s, cx);
            let l = v.measure_now(window, cx);
            assert_eq!(l.mode, FrameMode::Expanded);
            // `min(288, round(.43 × 600) − 100)`: 158, and its text's box inside the padding.
            assert_eq!(l.field.h, 158.);
            assert_eq!(l.editor.h, 158. - 13. - 3.);
            assert!(l.editor.y + l.editor.h <= l.row.unwrap().y, "the text stops above the controls' row");
            let e = v.editor().read(cx);
            assert_eq!(f32::from(e.measured_height()), l.editor.h, "the box shown is the field's");
            assert!(f32::from(e.content_height()) >= 40. * 26., "the layout read the whole text");
            assert!(e.scroll_offset() > gpui::px(0.), "the caret at the end is in sight");
        });
    });
}

/// A composer driven as the window drives it: the view's resolutions go through a store whose
/// snapshot comes back to the view.
fn hosted(cx: &mut gpui::TestAppContext, approvals: serde_json::Value) -> (gpui::Entity<super::render::ComposerView>, &mut gpui::VisualTestContext, std::rc::Rc<std::cell::RefCell<Vec<serde_json::Value>>>) {
    use super::render::{ComposerView, ComposerViewEvent, FooterFrame};
    use super::state::{ComposerIntent, ComposerStore, Effect, FooterSnapshot};
    let t = chat_target();
    let mut store = ComposerStore::default();
    let load = store.dispatch(t.clone(), ComposerIntent::Connect(1)).remove(0);
    store.dispatch(t.clone(), ComposerIntent::Complete(load.operation, Ok(json!({"state": "open", "n": 1, "drafts": {}}))));
    store.dispatch(t.clone(), ComposerIntent::Footer { generation: 1, sequence: 1, snapshot: FooterSnapshot { approvals: serde_json::from_value(approvals).unwrap(), ..Default::default() } });
    let mut first = store.snapshot(&t);
    first.catalog = Some(catalog());
    first.draft.selection = Some(selection(Provider::Claude, None, "opus-5.5", "xhigh"));
    let store = std::rc::Rc::new(std::cell::RefCell::new(store));
    let sent = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let (view, vcx) = cx.add_window_view(|window, cx| ComposerView::new(t.clone(), Placement::Main, first, Theme::flat_dark(), window, cx));
    let (s2, sent2, t2) = (store.clone(), sent.clone(), t.clone());
    vcx.update(|_, cx| {
        cx.subscribe(&view, move |view, e: &ComposerViewEvent, cx| {
            if let ComposerViewEvent::Resolve(r) = e {
                let effects = s2.borrow_mut().dispatch(t2.clone(), ComposerIntent::Resolve(r.clone()));
                for e in effects {
                    if let Effect::Rpc { method: "approval.resolve", params } = e.action {
                        sent2.borrow_mut().push(params);
                    }
                }
                let mut snapshot = s2.borrow().snapshot(&t2);
                snapshot.catalog = Some(catalog());
                snapshot.draft.selection = Some(selection(Provider::Claude, None, "opus-5.5", "xhigh"));
                view.update(cx, |v, cx| v.set_snapshot(snapshot, cx));
            }
        })
        .detach();
        view.update(cx, |v, cx| v.set_frame(FooterFrame { width: 760., container_width: 848., column_height: 900. }, cx));
    });
    vcx.run_until_parked();
    (view, vcx, sent)
}

fn press(k: &str) -> Keystroke {
    Keystroke { modifiers: Modifiers::default(), key: k.into(), key_char: Some(k.into()) }
}

#[gpui::test]
fn a_deferred_question_never_takes_the_keyboard_and_a_permission_preserves_the_choice(cx: &mut gpui::TestAppContext) {
    use super::render::{ComposerView, ComposerViewEvent, FooterFrame};
    let mut snapshot = snap("");
    let mut card: cadrega_core_client::Approval = serde_json::from_value(json!({
        "id":"q", "conversationId":"c1", "runId":"past", "title":"Quale?",
        "questions":[{"id":"q", "question":"Quale?", "options":["Breve","Estesa"]}]
    })).unwrap();
    card.deferred_count = 2;
    snapshot.footer.deferred_id = Some(card.id.clone());
    snapshot.footer.approvals = vec![card];
    let start = snapshot.clone();
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(chat_target(), Placement::Main, start, Theme::flat_dark(), window, cx));
    let result = std::rc::Rc::new(std::cell::RefCell::new(None));
    let sent = result.clone();
    cx.update(|_, cx| {
        cx.subscribe(&view, move |_, event: &ComposerViewEvent, _| {
            if let ComposerViewEvent::Resolve(r) = event {
                sent.borrow_mut().replace(r.clone());
            }
        }).detach();
        view.update(cx, |v, cx| {
            v.set_frame(FooterFrame { width: 760., container_width: 848., column_height: 900. }, cx);
            assert!(v.card_keys().is_none());
        });
    });
    cx.run_until_parked();
    assert!(cx.debug_bounds("q-opt-0-1").is_none());
    for selector in ["q-fold-0", "q-opt-0-1"] {
        let point = cx.debug_bounds(selector).unwrap().center();
        cx.simulate_click(point, Modifiers::default());
        cx.run_until_parked();
    }
    let mut permission = snapshot.clone();
    permission.footer.approvals = serde_json::from_value(json!([{
        "id":"p", "conversationId":"c1", "runId":"now", "title":"Permesso?", "detail":""
    }])).unwrap();
    for next in [permission, snapshot] {
        cx.update(|_, cx| view.update(cx, |v, cx| v.set_snapshot(next, cx)));
        cx.run_until_parked();
    }
    let point = cx.debug_bounds("q-next-0").unwrap().center();
    cx.simulate_click(point, Modifiers::default());
    cx.run_until_parked();
    assert_eq!(json!(result.borrow().as_ref().unwrap().answers)["q"], "Estesa");
}

#[gpui::test]
fn a_questionnaire_card_takes_letters_and_sends_its_answers_and_skips(cx: &mut gpui::TestAppContext) {
    let (view, cx, sent) = hosted(
        cx,
        json!([{"id": "ap1", "conversationId": "c1", "runId": "r1", "title": "Domande", "questions": [
            {"id": "q1", "question": "Quale colore?", "options": ["Rosso", "Blu"]},
            {"id": "q2", "question": "Quante?", "options": ["Una", "Due"], "multiSelect": true},
            {"id": "q3", "question": "Perché?", "options": ["Così"]}
        ]}]),
    );
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            assert_eq!(v.card_keys(), Some("ap1"), "a card over an empty field takes the keyboard");
            let l = v.measure_now(window, cx);
            assert_eq!(l.bands[0].0, Band::Approval(0));
            assert!(l.bands[0].1.h > 200., "the questionnaire's own height: {}", l.bands[0].1.h);
            assert!(v.card_key(&press("enter"), false, window, cx), "Next waits for an answer");
            assert!(v.card_key(&press("b"), false, window, cx));
            assert!(v.card_key(&press("enter"), false, window, cx));
            assert!(v.card_key(&press("a"), false, window, cx));
            assert!(v.card_key(&press("b"), false, window, cx));
            assert!(v.card_key(&press("enter"), false, window, cx));
        });
    });
    cx.run_until_parked();
    assert!(sent.borrow().is_empty(), "two answered, one to go");
    // Skip, drawn and clicked as the person does.
    let skip = cx.debug_bounds("q-skip-0").expect("the card is drawn");
    cx.simulate_click(skip.center(), Modifiers::default());
    cx.run_until_parked();
    let sent = sent.borrow();
    assert_eq!(sent.len(), 1);
    assert_eq!((sent[0]["conversationId"].as_str(), sent[0]["runId"].as_str(), sent[0]["id"].as_str()), (Some("c1"), Some("r1"), Some("ap1")));
    assert_eq!(sent[0]["answers"], json!({"q1": "Blu", "q2": ["Una", "Due"], "q3": []}));
    assert_eq!(sent[0]["skipped"], json!(["q3"]));
    cx.update(|window, cx| view.update(cx, |v, cx| assert!(!v.card_key(&press("x"), false, window, cx))));
}

#[gpui::test]
fn a_permission_card_answers_once_with_its_option_and_remember_asks_first(cx: &mut gpui::TestAppContext) {
    let command = (0..30).map(|i| format!("echo {i}")).collect::<Vec<_>>().join("\n");
    let (view, cx, sent) = hosted(
        cx,
        json!([{"id": "p1", "conversationId": "c1", "runId": "r1", "title": "Eseguire il comando?", "detail": command, "resource": "/Users/me/progetto", "reason": "Serve per la build",
            "options": [{"id": "no", "label": "Nega", "allow": false, "scope": "once"}, {"id": "once", "label": "Consenti una volta", "allow": true, "scope": "once"}, {"id": "rule", "label": "Consenti sempre", "allow": true, "scope": "persistent", "description": "Sempre per echo"}]}]),
    );
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            let l = v.measure_now(window, cx);
            assert!(l.bands[0].1.h > 119. + 100., "the card grows with what it shows: {}", l.bands[0].1.h);
            assert!(l.card.y > l.bands[0].1.y + l.bands[0].1.h, "the composer stands under the whole card");
        });
    });
    // «Consenti sempre» asks first: nothing leaves until its confirmation is clicked.
    let remember = cx.debug_bounds("ap-remember-0").expect("drawn");
    cx.simulate_click(remember.center(), Modifiers::default());
    cx.run_until_parked();
    assert!(sent.borrow().is_empty());
    let sure = cx.debug_bounds("ap-sure-0").expect("the confirmation is drawn");
    // A double click on it: one answer, its option the remembered one.
    cx.simulate_click(sure.center(), Modifiers::default());
    cx.simulate_click(sure.center(), Modifiers::default());
    cx.run_until_parked();
    let allow = cx.debug_bounds("ap-allow-0").expect("drawn");
    cx.simulate_click(allow.center(), Modifiers::default());
    cx.run_until_parked();
    cx.update(|window, cx| view.update(cx, |v, cx| assert!(v.card_key(&press("3"), false, window, cx) || v.card_keys().is_none())));
    let sent = sent.borrow();
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert_eq!((sent[0]["optionId"].as_str(), sent[0]["allow"].as_bool()), (Some("rule"), Some(true)));
}

#[gpui::test]
fn permission_shortcuts_hold_the_keyboard_only_over_an_empty_field(cx: &mut gpui::TestAppContext) {
    let (view, cx, sent) = hosted(cx, json!([{"id": "p1", "conversationId": "c1", "runId": "r1", "title": "Leggere il file?", "detail": "cat a.txt"}]));
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            assert_eq!(v.card_keys(), Some("p1"));
            assert!(v.card_key(&press("3"), true, window, cx), "a held 3 is the card's and decides nothing");
            assert!(v.card_key(&press("1"), false, window, cx));
            // Answered: the card gives the keyboard back; a second 1 is the field's to type.
            assert_eq!(v.card_keys(), None);
            assert!(!v.card_key(&press("1"), false, window, cx));
        });
    });
    cx.run_until_parked();
    let sent = sent.borrow();
    assert_eq!(sent.len(), 1);
    assert_eq!((sent[0]["optionId"].as_str(), sent[0]["allow"].as_bool()), (Some("deny"), Some(false)));
}

/// A snapshot whose catalog says ChatGPT's voice is signed in (dictation can start).
fn voiced(text: &str) -> ComposerSnapshot {
    let mut s = snap(text);
    let mut c = serde_json::to_value(json!({
        "models": [{"provider": "claude", "model": "opus-5.5", "label": "Opus 5.5", "efforts": ["high", "xhigh"], "effort": "xhigh", "isDefault": true}],
        "voice": true
    }))
    .unwrap();
    c["accounts"] = json!([]);
    s.catalog = Some(serde_json::from_value(c).unwrap());
    s
}

/// The events a composer says, as short words, for the checks that press its controls.
fn heard(cx: &mut gpui::VisualTestContext, view: &gpui::Entity<super::render::ComposerView>) -> std::rc::Rc<std::cell::RefCell<Vec<String>>> {
    use super::render::ComposerViewEvent as E;
    use super::state::ComposerIntent as I;
    let events = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let seen = events.clone();
    cx.update(|_, cx| {
        cx.subscribe(view, move |_, e: &E, _| {
            let word = match e {
                E::Submit { from_keyboard } => format!("submit {from_keyboard}"),
                E::Dictate => "dictate".into(),
                E::Dictation(action) => format!("capsule {action:?}"),
                E::DictationSend => "dictation send".into(),
                E::Voice => "voice".into(),
                E::VoiceEnd => "voice end".into(),
                E::OpenAsk { chat, title } => format!("ask {chat} {title}"),
                E::OpenReview { run } => format!("review {run}"),
                E::Intent(I::ToggleMode(mode)) => format!("mode {mode:?}"),
                E::Intent(I::Stop(_)) => "stop".into(),
                E::Intent(I::StopStarted(turn)) => format!("stop started {turn}"),
                E::Intent(I::OrchestraDeliver { turn_id }) => format!("orchestra deliver {}", turn_id.as_deref().unwrap_or("none")),
                E::Intent(I::GoalPause(pause)) => format!("pause {pause}"),
                E::Intent(I::GoalEdit(text)) => format!("edit {text}"),
                E::Intent(I::GoalClear) => "clear".into(),
                E::Intent(I::OrchestraResume) => "orchestra resume".into(),
                E::Intent(I::Resume) => "resume".into(),
                E::OpenOnboarding { provider } => format!("welcome {}", provider.as_deref().unwrap_or("all")),
                E::OpenSettings(page) => format!("settings {page:?}"),
                E::Tray(item) => format!("tray {item:?}"),
                E::TrayChoice(choice) => format!("choice {choice:?}"),
                E::Intent(I::SendRow { id, mode, expected_run_id, .. }) => match expected_run_id {
                    Some(run) => format!("send row {id} {mode:?} {run}"),
                    None => format!("send row {id} {mode:?}"),
                },
                E::Intent(I::EditRow(id)) => format!("edit row {id}"),
                E::Intent(I::RemoveRow { id, .. }) => format!("remove row {id}"),
                _ => return,
            };
            seen.borrow_mut().push(word);
        })
        .detach();
    });
    events
}

fn click(cx: &mut gpui::VisualTestContext, selector: &'static str) {
    let at = cx.debug_bounds(selector).unwrap_or_else(|| panic!("{selector} is drawn")).center();
    cx.simulate_click(at, Modifiers::default());
    cx.run_until_parked();
}

#[gpui::test]
fn the_round_button_is_the_microphone_on_an_empty_draft_and_says_why_when_it_cannot_dictate(cx: &mut gpui::TestAppContext) {
    use super::render::{ComposerView, send_words};
    // Nothing known of the voice yet: the microphone is there, dimmed, and says so.
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(chat_target(), Placement::Main, snap(""), Theme::flat_dark(), window, cx));
    let events = heard(cx, &view);
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            let l = v.measure_now(window, cx);
            assert_eq!(l.send, SendAction::Dictate, "an empty composer's round button is the microphone, never a dead arrow");
            assert!(!v.send_enabled(l.send));
            assert_eq!(v.round_words(l.send), ("Start dictation".to_string(), "Dictation is not available yet".to_string()));
        });
    });
    cx.run_until_parked();
    click(cx, "cmp-send");
    assert!(events.borrow().is_empty(), "where no dictation can start the press does nothing");
    // ChatGPT's voice signed in: the microphone is live, and a press starts the dictation.
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            v.set_snapshot(voiced(""), cx);
            let l = v.measure_now(window, cx);
            assert_eq!(l.send, SendAction::Dictate);
            assert!(v.send_enabled(l.send) && v.dictation_ready());
            assert_eq!(v.round_words(l.send).1, "Dictate");
            assert!(l.rect(Control::Mic).is_none(), "one microphone: the round button");
        });
    });
    cx.run_until_parked();
    click(cx, "cmp-send");
    assert_eq!(events.borrow().as_slice(), ["dictate"]);
    // With text the round button sends and the microphone stands just before it.
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            let mut s = voiced("ciao");
            s.revision = 3;
            v.set_snapshot(s, cx);
            let l = v.measure_now(window, cx);
            assert_eq!(l.send, SendAction::Send);
            assert!(v.send_enabled(l.send));
            let (mic, send) = (l.rect(Control::Mic).expect("beside the send"), l.rect(Control::Send).unwrap());
            assert_eq!((mic.w, mic.h), (22., 28.));
            assert_eq!(send.x - (mic.x + mic.w), l.type_.gap, "immediately to its left");
        });
    });
    cx.run_until_parked();
    click(cx, "cmp-mic");
    click(cx, "cmp-send");
    assert_eq!(events.borrow().as_slice(), ["dictate", "dictate", "submit false"]);
    // The same draft where the voice is not signed in: the microphone stays, dimmed, and a
    // press on it starts nothing.
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            let mut s = snap("ciao");
            s.revision = 4;
            v.set_snapshot(s, cx);
            assert!(v.measure_now(window, cx).rect(Control::Mic).is_some());
            assert_eq!(v.dictation_title(), "Dictation is not available yet");
        });
    });
    cx.run_until_parked();
    click(cx, "cmp-mic");
    assert_eq!(events.borrow().len(), 3);
    // A file still uploading holds the send, as on the web.
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            let mut s = voiced("ciao");
            s.draft.files.push(draft_file(1, "shot.png", "image/png", super::attach::AttachmentState::Uploading));
            v.set_snapshot(s, cx);
            let l = v.measure_now(window, cx);
            assert_eq!(l.send, SendAction::Send);
            assert!(!v.send_enabled(l.send));
        });
    });
    assert_eq!(send_words(SendAction::Send, false, false), ("Send message", "Send message · ↵"));
    assert_eq!(send_words(SendAction::Send, false, true).0, "Sending…");
    assert_eq!(send_words(SendAction::Send, true, false).0, "Update queued message");
    assert_eq!(send_words(SendAction::Dictating, false, false).0, "Ferma e invia");
    assert_eq!(send_words(SendAction::Voice, false, false).0, "Avvia chat vocale");
}

#[gpui::test]
fn another_computers_page_has_no_microphone_and_its_round_button_sends(cx: &mut gpui::TestAppContext) {
    use super::render::ComposerView;
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(chat_target(), Placement::Paired, voiced(""), Theme::flat_dark(), window, cx));
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            let l = v.measure_now(window, cx);
            assert_eq!(l.send, SendAction::Send);
            assert!(!v.send_enabled(l.send) && !v.dictation_ready() && v.capsule().is_none() && !v.realtime());
            let mut s = voiced("ciao");
            s.revision = 2;
            v.set_snapshot(s, cx);
            let l = v.measure_now(window, cx);
            assert!(l.rect(Control::Mic).is_none() && l.rect(Control::Capsule).is_none());
        });
    });
}

#[gpui::test]
fn the_round_button_follows_the_webs_order_stop_before_send_and_one_stop_per_turn(cx: &mut gpui::TestAppContext) {
    use super::above::ChatFacts;
    use super::render::{ComposerView, STOP_WAITS};
    use super::state::FooterSnapshot;
    use cadrega_core_client::StopTarget;
    let run = || -> StopTarget { serde_json::from_value(json!({"kind": "run", "runId": "r1"})).unwrap() };
    let running = |text: &str, stop: bool| {
        let mut s = voiced(text);
        s.footer = FooterSnapshot { running: true, run: Some("r1".into()), stop: stop.then(run), last_turn: Some("t1".into()), ..Default::default() };
        s
    };
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(chat_target(), Placement::Main, running("", true), Theme::flat_dark(), window, cx));
    let events = heard(cx, &view);
    let action = |cx: &mut gpui::VisualTestContext| cx.update(|window, cx| view.update(cx, |v, cx| {
        let l = v.measure_now(window, cx);
        (l.send, v.send_enabled(l.send), v.round_words(l.send).0)
    }));
    // A turn runs: Stop, whatever is typed (↵ queues it), with the microphone beside it.
    assert_eq!(action(cx), (SendAction::Stop, true, "Stop response".to_string()));
    cx.update(|_, cx| view.update(cx, |v, cx| v.set_snapshot(running("anche questo", true), cx)));
    assert_eq!(action(cx).0, SendAction::Stop, "a message typed while it runs does not take the Stop away");
    cx.update(|window, cx| view.update(cx, |v, cx| assert!(v.measure_now(window, cx).rect(Control::Mic).is_some())));
    // One press stops it; asked, it says so and takes no second press.
    cx.run_until_parked();
    click(cx, "cmp-send");
    assert_eq!(events.borrow().as_slice(), ["stop"]);
    assert_eq!(action(cx), (SendAction::Stop, false, "Arresto in corso…".to_string()));
    click(cx, "cmp-send");
    assert_eq!(events.borrow().len(), 1, "one Stop per turn");
    // The next turn's Stop is its own.
    cx.update(|_, cx| view.update(cx, |v, cx| {
        let mut s = running("", true);
        s.footer.run = Some("r2".into());
        v.set_snapshot(s, cx);
    }));
    assert_eq!(action(cx), (SendAction::Stop, true, "Stop response".to_string()));
    // The core is stopping it: under way, whoever asked.
    cx.update(|_, cx| view.update(cx, |v, cx| {
        let mut s = running("", true);
        s.footer.cancelling = true;
        v.set_snapshot(s, cx);
    }));
    assert_eq!(action(cx), (SendAction::Stop, false, "Arresto in corso…".to_string()));
    // Running with nothing named to stop: not armed, and it says what it waits for.
    cx.update(|_, cx| view.update(cx, |v, cx| {
        v.set_snapshot(running("", false), cx);
        assert_eq!(v.round_words(SendAction::Stop).1, STOP_WAITS);
    }));
    assert_eq!(action(cx).1, false);
    // Its own turn over, the chats it started still at work: the same button stops them.
    cx.update(|_, cx| view.update(cx, |v, cx| {
        let mut s = voiced("");
        s.footer.last_turn = Some("t1".into());
        v.set_snapshot(s, cx);
        v.set_chat(ChatFacts { chats_at_work: true, ..Default::default() }, cx);
    }));
    assert_eq!(action(cx), (SendAction::Stop, true, "Ferma le chat avviate".to_string()));
    cx.run_until_parked();
    click(cx, "cmp-send");
    assert_eq!(events.borrow().last().map(String::as_str), Some("stop started t1"));
    // Something typed meanwhile is sent: the chat itself is idle.
    cx.update(|_, cx| view.update(cx, |v, cx| {
        let mut s = voiced("avanti");
        s.footer.last_turn = Some("t1".into());
        v.set_snapshot(s, cx);
    }));
    assert_eq!(action(cx).0, SendAction::Send);
    // An interrupted turn that can continue: Resume.
    cx.update(|_, cx| view.update(cx, |v, cx| {
        v.set_chat(ChatFacts::default(), cx);
        let mut s = voiced("");
        s.footer.resume_turn = Some("t1".into());
        v.set_snapshot(s, cx);
    }));
    assert_eq!(action(cx), (SendAction::Resume, true, "Resume run".to_string()));
    cx.update(|window, cx| view.update(cx, |v, cx| assert!(v.measure_now(window, cx).rect(Control::Mic).is_some(), "the microphone beside a Resume")));
    cx.run_until_parked();
    click(cx, "cmp-send");
    assert_eq!(events.borrow().last().map(String::as_str), Some("resume"));
}

#[gpui::test]
fn a_realtime_voice_starts_from_the_empty_composer_and_a_call_shows_its_state(cx: &mut gpui::TestAppContext) {
    use super::above::ChatFacts;
    use super::render::ComposerView;
    use super::voice::VoiceFacts;
    let mut s = voiced("");
    s.draft.selection = Some(selection(Provider::Codex, None, "gpt-6", "high"));
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(chat_target(), Placement::Main, s.clone(), Theme::flat_dark(), window, cx));
    let events = heard(cx, &view);
    let action = |cx: &mut gpui::VisualTestContext| cx.update(|window, cx| view.update(cx, |v, cx| {
        let l = v.measure_now(window, cx);
        (l.send, v.round_words(l.send).0, l.rect(Control::Mic).is_some(), l.rect(Control::Call).is_some())
    }));
    // No page to hold a call: the microphone, as before.
    assert_eq!(action(cx).0, SendAction::Dictate);
    // The island's page is there: Codex's own voice on a Codex chat signed in with ChatGPT.
    cx.update(|_, cx| view.update(cx, |v, cx| {
        v.voice_host = true;
        v.set_voice_facts(&std::rc::Rc::new(VoiceFacts::default()), cx);
        cx.notify();
    }));
    assert_eq!(action(cx), (SendAction::Voice, "Avvia chat vocale".to_string(), true, false), "the voice, and the microphone beside it");
    cx.run_until_parked();
    click(cx, "cmp-send");
    click(cx, "cmp-mic");
    assert_eq!(events.borrow().as_slice(), ["voice", "dictate"]);
    // A chat of another provider has no Codex voice; a queued message being edited neither.
    cx.update(|_, cx| view.update(cx, |v, cx| v.set_snapshot(voiced(""), cx)));
    assert_eq!(action(cx).0, SendAction::Dictate);
    // The call is on (the call layer's page holds it): its controls where the microphone was,
    // the round button ends it, and nothing stands above the composer (Voce & Chiamate 3.5: the
    // Floating Call Pill is the call's one face).
    cx.update(|_, cx| view.update(cx, |v, cx| {
        v.set_snapshot(s.clone(), cx);
        v.set_chat(ChatFacts { voice: Some("starting".into()), ..Default::default() }, cx);
    }));
    assert_eq!(action(cx), (SendAction::VoiceEnd, "Annulla chat vocale".to_string(), false, true));
    cx.update(|window, cx| view.update(cx, |v, cx| {
        let l = v.measure_now(window, cx);
        assert!(l.bands.is_empty(), "{:?}", l.bands);
        assert_eq!(l.rect(Control::Call).unwrap().w, 62.);
        assert!(l.rect(Control::Capsule).is_none());
    }));
    cx.run_until_parked();
    assert!(cx.debug_bounds("voice-stage").is_none() && cx.debug_bounds("call-banner-panel").is_none() && cx.debug_bounds("call-banner-undock").is_none());
    assert!(cx.debug_bounds("call-speaker").is_some() && cx.debug_bounds("call-mic").is_some());
    click(cx, "cmp-send");
    assert_eq!(events.borrow().last().map(String::as_str), Some("voice end"));
    cx.update(|_, cx| view.update(cx, |v, cx| v.set_chat(ChatFacts { voice: Some("active".into()), ..Default::default() }, cx)));
    assert_eq!(action(cx).1, "Interrompi chat vocale");
    // A Bot's chat: no line over its composer either, and its composer ends the call.
    cx.update(|window, cx| view.update(cx, |v, cx| {
        v.set_chat(ChatFacts { voice: Some("active".into()), bot: Some(super::above::BotFacts { name: "Mia".into(), display: "full".into(), ..Default::default() }), ..Default::default() }, cx);
        let l = v.measure_now(window, cx);
        assert!(l.bands.is_empty());
        assert_eq!(l.send, SendAction::VoiceEnd);
    }));
    // A Bot's chat with no call: the voice starts from its empty composer as any other's.
    cx.update(|_, cx| view.update(cx, |v, cx| {
        v.set_snapshot(s.clone(), cx);
        v.set_chat(ChatFacts { bot: Some(super::above::BotFacts { name: "Mia".into(), display: "full".into(), ..Default::default() }), ..Default::default() }, cx);
    }));
    assert_eq!(action(cx).0, SendAction::Voice, "a Bot can be called");
}

/// Voce & Chiamate 3.5 (Screenshot 05.56.15, Grok's composer): the empty composer of a chat a
/// voice can speak on has TWO separate rounds on its right, side by side and as large: the
/// dictation's microphone on the left, neutral as the «+» is; the call's waveform on the right,
/// filled with the Bot's own colour on a Bot's chat (its glyph white), the theme's elsewhere.
/// Each says its own press: the microphone a dictation, the waveform a call.
#[gpui::test]
fn the_empty_composer_has_two_separate_rounds_the_mic_and_the_bots_call(cx: &mut gpui::TestAppContext) {
    use super::above::{BotFacts, ChatFacts};
    use super::render::ComposerView;
    use super::voice::VoiceFacts;
    let mut s = voiced("");
    s.draft.selection = Some(selection(Provider::Codex, None, "gpt-6", "high"));
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(chat_target(), Placement::Main, s.clone(), Theme::flat_dark(), window, cx));
    let events = heard(cx, &view);
    cx.update(|_, cx| view.update(cx, |v, cx| {
        v.voice_host = true;
        v.set_voice_facts(&std::rc::Rc::new(VoiceFacts::default()), cx);
        v.set_chat(ChatFacts { bot: Some(BotFacts { name: "Nuovo Bot".into(), display: "full".into(), shape: "blob".into(), color: "cyan".into() }), ..Default::default() }, cx);
    }));
    let rounds = |cx: &mut gpui::VisualTestContext| cx.update(|window, cx| view.update(cx, |v, cx| {
        let l = v.measure_now(window, cx);
        (l.send, l.rect(Control::Mic), l.rect(Control::Send), l.rect(Control::Attach))
    }));
    let (send, mic, call, plus) = rounds(cx);
    assert_eq!(send, SendAction::Voice);
    let (mic, call, plus) = (mic.expect("the microphone"), call.expect("the call"), plus.unwrap());
    // Two rounds as large as the «+», the microphone first, apart, on one line.
    assert_eq!((mic.w, mic.h), (call.w, call.h));
    assert_eq!((call.w, call.h), (plus.w, plus.h));
    assert!(mic.x + mic.w < call.x && (mic.y - call.y).abs() < 0.5, "{mic:?} {call:?}");
    cx.run_until_parked();
    // Each its own element, round, the call's on the Bot's own colour.
    let (m, c) = (cx.debug_bounds("cmp-mic").expect("drawn"), cx.debug_bounds("cmp-send").expect("drawn"));
    assert_eq!(m.size, c.size);
    assert!(m.origin.x + m.size.width < c.origin.x);
    let accent = crate::kit::faces::accent("blob", "cyan", crate::kit::Mode::Dark);
    assert!(accent.l > 0.2 && accent.s > 0.2, "a colour, not a grey: {accent:?}");
    assert_eq!(crate::kit::faces::ink_over(accent), gpui::white());
    assert_eq!(crate::kit::faces::ink_over(gpui::Hsla::from(gpui::rgb(0xf4f1e8))), gpui::Hsla::from(gpui::rgb(0x111111)));
    click(cx, "cmp-mic");
    click(cx, "cmp-send");
    assert_eq!(events.borrow().as_slice(), ["dictate", "voice"]);
    // A chat that is not a Bot's: the same two rounds, the call in the theme's own.
    cx.update(|_, cx| view.update(cx, |v, cx| v.set_chat(ChatFacts::default(), cx)));
    let (send, mic, call, _) = rounds(cx);
    assert_eq!(send, SendAction::Voice);
    assert_eq!(mic.map(|r| r.w), call.map(|r| r.w));
    // Something typed: the send takes the round, the microphone goes back to its small glyph.
    cx.update(|_, cx| view.update(cx, |v, cx| v.set_snapshot(voiced("ciao"), cx)));
    let (send, mic, call, _) = rounds(cx);
    assert_eq!(send, SendAction::Send);
    assert!(mic.unwrap().w < call.unwrap().w);
}

#[gpui::test]
fn the_dictation_capsule_takes_the_microphones_place_and_each_press_says_what_it_asks(cx: &mut gpui::TestAppContext) {
    use super::dictation::{DictationTake, Intent, Phase};
    use super::dictation_ui::{Capsule, CapsuleAction};
    use super::editor::EditorEvent;
    use super::render::ComposerView;
    use cadrega_core_client::voice::{FailureKind, VoiceError};
    let take = DictationTake::default();
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(chat_target(), Placement::Main, voiced(""), Theme::flat_dark(), window, cx));
    let events = heard(cx, &view);
    cx.update(|_, cx| view.update(cx, |v, cx| v.set_dictation(take.watch(), cx)));
    // The take changes by itself (its microphone, its requests): the window redraws its
    // composer when it does (host/events.rs `redraw_composer`, and the capsule's own frames).
    let shown = |cx: &mut gpui::VisualTestContext| {
        let now = cx.update(|window, cx| view.update(cx, |v, cx| {
            cx.notify();
            let l = v.measure_now(window, cx);
            (l.send, v.send_enabled(l.send), l.rect(Control::Capsule), l.rect(Control::Mic).is_some())
        }));
        cx.run_until_parked();
        now
    };
    // At rest: the microphone.
    assert_eq!(shown(cx).2, None);
    // The microphone opens: the capsule where it was, its stop not armed yet, the round button
    // «Ferma e invia» not yet either.
    take.set_for_test(|s| s.phase = Phase::Recording);
    let (send, enabled, capsule, mic) = shown(cx);
    let capsule = capsule.expect("the capsule takes the microphone's place");
    assert_eq!((send, enabled, mic), (SendAction::Dictating, false, false));
    assert_eq!((capsule.w, capsule.h), (171., 34.), "cancel, ChatGPT's mark, the bars, the stop");
    cx.update(|_, cx| view.update(cx, |v, _| assert_eq!(v.capsule(), Some(Capsule::Live { engine: Some("codex"), starting: true }))));
    // Recording: the stop writes the text, the cross lets it go, the round button sends it.
    take.set_for_test(|s| {
        s.last_level_at = Some(std::time::Instant::now());
        s.levels.push_back(0.8);
        s.seconds = 4.;
    });
    assert_eq!(shown(cx).1, true);
    cx.run_until_parked();
    let drawn = cx.debug_bounds("dictation-capsule").expect("drawn");
    assert_eq!((f32::from(drawn.size.width), f32::from(drawn.size.height)), (171., 34.));
    click(cx, "dc-stop");
    click(cx, "dc-cancel");
    click(cx, "cmp-send");
    assert_eq!(events.borrow().as_slice(), ["capsule Stop", "capsule Cancel", "dictation send"]);
    // ↵ in the field ends the dictation into the text and sends nothing; Esc lets it go.
    cx.update(|_, cx| view.update(cx, |v, cx| {
        let editor = v.editor().clone();
        editor.update(cx, |_, cx| {
            cx.emit(EditorEvent::Submit);
            cx.emit(EditorEvent::Cancel);
        });
    }));
    cx.run_until_parked();
    assert_eq!(&events.borrow()[3..], ["capsule Stop", "capsule Cancel"]);
    // Stopped: the total while the text comes. Asked to send, it cannot be asked twice.
    take.finish(Intent::Insert);
    cx.update(|_, cx| view.update(cx, |v, _| assert_eq!(v.capsule(), Some(Capsule::Transcribing { engine: Some("codex"), total: "0:04".into(), send: false }))));
    assert_eq!(shown(cx).1, true);
    take.finish(Intent::Send);
    assert_eq!(shown(cx), (SendAction::Dictating, false, Some(capsule), false));
    shown(cx);
    cx.update(|_, cx| view.update(cx, |v, cx| {
        let editor = v.editor().clone();
        editor.update(cx, |_, cx| cx.emit(EditorEvent::Submit));
    }));
    cx.run_until_parked();
    assert_eq!(events.borrow().len(), 5, "nothing leaves while a transcript is on its way");
    // (GPUI's test frames keep the boxes of what earlier frames drew: only presence is read.)
    assert!(cx.debug_bounds("dc-busy").is_some(), "busy while the text comes");
    // The cleanup: its cross lets the words go in as said.
    take.clean_for_test("è sì");
    cx.update(|_, cx| view.update(cx, |v, cx| {
        assert_eq!(v.capsule(), Some(Capsule::Cleaning { send: true }));
        cx.notify();
    }));
    cx.run_until_parked();
    click(cx, "dc-cancel");
    assert_eq!(events.borrow().last().map(String::as_str), Some("capsule SkipCleanup"));
    // A failure stays in the capsule: what went wrong, Riprova, ChatGPT where it can work.
    take.set_for_test(|s| {
        s.phase = Phase::Failed;
        s.retryable = true;
        s.intent = Intent::Insert;
        s.error = Some(VoiceError { kind: FailureKind::Expired, message: "Il login è scaduto".into(), engine: Some("grok".into()) });
    });
    cx.update(|_, cx| view.update(cx, |v, cx| {
        let mut facts = super::voice::VoiceFacts::default();
        facts.dictation(&json!({"engines": [{"engine": "codex", "available": true}]}));
        v.set_voice_facts(&std::rc::Rc::new(facts), cx);
        assert_eq!(v.capsule(), Some(Capsule::Failed { engine: Some("grok"), label: "Accesso scaduto".into(), error: "Il login è scaduto".into(), retry: true, chatgpt: true }));
    }));
    // The dictation is over: the round button is the microphone again, beside the capsule.
    assert_eq!(shown(cx).0, SendAction::Dictate);
    cx.run_until_parked();
    assert!(cx.debug_bounds("dc-label").is_some());
    click(cx, "dc-retry");
    click(cx, "dc-retry-chatgpt");
    click(cx, "dc-cancel");
    assert_eq!(&events.borrow()[6..], ["capsule Retry", "capsule RetryWithChatGpt", "capsule Dismiss"]);
    let _ = CapsuleAction::Keep;
}

#[gpui::test]
fn a_dictations_text_goes_into_the_field_and_originale_gives_back_only_what_it_put(cx: &mut gpui::TestAppContext) {
    use super::dictation::{DictationTake, Intent, Phase};
    use super::dictation_ui::Capsule;
    use super::render::ComposerView;
    let take = DictationTake::default();
    let mut first = voiced("Prima. ");
    first.revision = 1;
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(chat_target(), Placement::Main, first, Theme::flat_dark(), window, cx));
    let events = heard(cx, &view);
    cx.update(|_, cx| view.update(cx, |v, cx| v.set_dictation(take.watch(), cx)));
    let text = |cx: &mut gpui::VisualTestContext| cx.update(|_, cx| view.read(cx).editor().read(cx).text().to_owned());
    // Words as said, nothing to review: in the field, and the capsule closes on the total.
    take.set_for_test(|s| {
        s.phase = Phase::Transcribing;
        s.seconds = 7.;
    });
    take.deliver_for_test("come va", "come va", false);
    cx.update(|_, cx| view.update(cx, |v, cx| {
        assert!(v.receive_dictation(&take, cx));
        assert!(!v.receive_dictation(&take, cx), "delivered once");
        assert!(matches!(v.capsule(), Some(Capsule::Closing { ref total, .. }) if total == "0:07"));
    }));
    cx.run_until_parked();
    assert!(text(cx).ends_with("come va"), "{:?}", text(cx));
    assert!(events.borrow().is_empty(), "inserted, not sent");
    // A cleaned text: its review, and «Originale» puts back the words as said at its range only.
    let before = text(cx);
    take.set_for_test(|s| s.phase = Phase::Cleaning);
    take.deliver_for_test("è sì", "Sì.", true);
    cx.update(|_, cx| view.update(cx, |v, cx| {
        assert!(v.receive_dictation(&take, cx));
        assert_eq!(v.capsule(), Some(Capsule::Review { cleaned: true, reason: None }));
    }));
    cx.run_until_parked();
    assert!(text(cx).ends_with("Sì.") && text(cx).starts_with(&before));
    click(cx, "dc-original");
    assert_eq!(events.borrow().as_slice(), ["capsule Original"]);
    cx.update(|_, cx| view.update(cx, |v, cx| {
        assert!(v.restore_original(&take, cx));
        assert_eq!(v.capsule(), None, "the choice is made: the microphone is back");
    }));
    cx.run_until_parked();
    assert!(text(cx).ends_with("è sì") && text(cx).starts_with(&before), "{:?}", text(cx));
    // A review the person moves on from ends by itself: the tick is not needed.
    take.set_for_test(|s| s.phase = Phase::Cleaning);
    take.deliver_for_test("ok dai", "Ok, dai.", true);
    cx.update(|_, cx| view.update(cx, |v, cx| assert!(v.receive_dictation(&take, cx))));
    cx.run_until_parked();
    click(cx, "dc-keep");
    assert_eq!(events.borrow().last().map(String::as_str), Some("capsule Keep"));
    let kept = events.borrow().len();
    cx.update(|_, cx| view.update(cx, |v, cx| {
        let mut s = voiced("tutt'altro");
        s.revision = 9;
        v.set_snapshot(s, cx);
    }));
    cx.run_until_parked();
    assert_eq!(events.borrow().len(), kept + 1, "the text there is no longer the cleaned one");
    assert_eq!(events.borrow().last().map(String::as_str), Some("capsule Keep"));
    // Sent as soon as written when the round button asked for it.
    take.dismiss_review();
    take.set_for_test(|s| {
        s.phase = Phase::Transcribing;
        s.intent = Intent::Send;
    });
    take.deliver_for_test("manda", "manda", false);
    cx.update(|_, cx| view.update(cx, |v, cx| assert!(v.receive_dictation(&take, cx))));
    cx.run_until_parked();
    assert_eq!(events.borrow().last().map(String::as_str), Some("submit false"));
}

#[gpui::test]
fn the_lines_above_the_composer_stack_in_the_webs_order_and_open_what_they_name(cx: &mut gpui::TestAppContext) {
    use super::above::{AskLine, BotFacts, ChatFacts};
    use super::render::ComposerView;
    use super::state::{FooterSnapshot, LiveDiff};
    let mut s = voiced("");
    s.footer = FooterSnapshot {
        running: true,
        run: Some("r1".into()),
        stop: serde_json::from_value(json!({"kind": "run", "runId": "r1"})).ok(),
        diff: Some(LiveDiff { run: "r1".into(), files: 3, additions: Some(12), deletions: Some(4) }),
        ..Default::default()
    };
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(chat_target(), Placement::Main, s.clone(), Theme::flat_dark(), window, cx));
    let events = heard(cx, &view);
    let asks = vec![
        AskLine { chat: "child".into(), title: "Ricerca".into(), provider: Some("codex"), text: "chiede: Quale branch?".into(), permission: false },
        AskLine { chat: "grand".into(), title: "Chat avviata".into(), provider: None, text: "chiede un permesso".into(), permission: true },
    ];
    cx.update(|window, cx| view.update(cx, |v, cx| {
        v.set_frame(super::render::FooterFrame { width: 760., container_width: 848., column_height: 900. }, cx);
        v.set_chat(ChatFacts { running: true, asks: asks.clone(), ..Default::default() }, cx);
        let l = v.measure_now(window, cx);
        let bands: Vec<Band> = l.bands.iter().map(|(b, _)| *b).collect();
        assert_eq!(bands, vec![Band::Asks, Band::LiveDiff]);
        let (_, a) = l.bands[0];
        assert_eq!((a.y, a.h, a.w), (8., 2. + 8. + 2. * 32. + 4., 760.), "a card of two lines");
        let (_, d) = l.bands[1];
        assert_eq!((d.y, d.h), (a.y + a.h + 8., 36.));
        assert!((d.x + d.w / 2. - 380.).abs() < 0.01 && d.w < 400., "the pill, centred: {d:?}");
        assert_eq!(l.card.y, d.y + d.h + 7.);
    }));
    cx.run_until_parked();
    assert!(cx.debug_bounds("composer-asks").is_some());
    click(cx, "composer-ask-open-1");
    click(cx, "live-diff-pill");
    assert_eq!(events.borrow().as_slice(), ["ask grand Chat avviata", "review r1"]);
    // Another turn's diff, a turn over, another Computer's page: no pill.
    cx.update(|window, cx| view.update(cx, |v, cx| {
        let mut other = s.clone();
        other.footer.run = Some("r2".into());
        v.set_snapshot(other, cx);
        assert!(!v.measure_now(window, cx).bands.iter().any(|(b, _)| *b == Band::LiveDiff));
        let mut over = s.clone();
        over.footer.running = false;
        v.set_snapshot(over, cx);
        assert!(!v.measure_now(window, cx).bands.iter().any(|(b, _)| *b == Band::LiveDiff));
        v.set_snapshot(s.clone(), cx);
        v.set_placement(Placement::Paired, cx);
        assert!(!v.measure_now(window, cx).bands.iter().any(|(b, _)| *b == Band::LiveDiff));
        v.set_placement(Placement::Main, cx);
    }));
    // A Bot shown whole, at work: its line first, the field says who it writes to, and no
    // model, no ring, no pill of changes.
    let mia = BotFacts { name: "Mia".into(), display: "full".into(), shape: "hex".into(), color: "blue".into() };
    cx.update(|window, cx| view.update(cx, |v, cx| {
        v.set_chat(ChatFacts { running: true, bot: Some(mia.clone()), ..Default::default() }, cx);
        let l = v.measure_now(window, cx);
        assert_eq!(l.bands.iter().map(|(b, r)| (*b, r.h)).collect::<Vec<_>>(), vec![(Band::Working, 76.)]);
        assert_eq!(l.placeholder, "Scrivi a Mia");
        assert!(l.rect(Control::Model).is_none());
        assert_eq!(v.chat().working_words(), "Mia sta lavorando…");
    }));
    cx.run_until_parked();
    assert!(cx.debug_bounds("bot-working").is_some() && cx.debug_bounds("bot-stop").is_none(), "its Stop only while it waits for the person");
    cx.update(|_, cx| view.update(cx, |v, cx| v.set_chat(ChatFacts { running: true, waiting: true, bot: Some(mia.clone()), ..Default::default() }, cx)));
    cx.run_until_parked();
    click(cx, "bot-stop");
    assert_eq!(events.borrow().last().map(String::as_str), Some("stop"));
    // A Bot drawn in bubbles has its line in its own page; one at rest has none.
    cx.update(|window, cx| view.update(cx, |v, cx| {
        v.set_chat(ChatFacts { running: true, bot: Some(BotFacts { display: "messages".into(), ..mia.clone() }), ..Default::default() }, cx);
        assert!(v.measure_now(window, cx).bands.is_empty());
        v.set_chat(ChatFacts { bot: Some(mia.clone()), ..Default::default() }, cx);
        assert!(v.measure_now(window, cx).bands.is_empty());
        // An imported chat still being written says so in its field.
        v.set_chat(ChatFacts { importing: true, ..Default::default() }, cx);
        v.set_snapshot(voiced(""), cx);
        assert_eq!(v.measure_now(window, cx).placeholder, "Si sta importando da Codex…");
    }));
}

#[test]
fn geometry_the_capsule_stands_where_the_microphone_was_on_one_line_and_on_its_own_row() {
    let m = metrics();
    // One line: a field, then the capsule (34 px tall, centred on the 30 px controls), then send.
    let s = snap("");
    let c1 = LayoutConstraints { capsule: Some(171.), dictating: true, ..c(760.) };
    let l = measure(&s, &c1, &m);
    assert_eq!((l.mode, l.send), (FrameMode::Compact, SendAction::Dictating));
    let (capsule, send) = (l.rect(Control::Capsule).unwrap(), l.rect(Control::Send).unwrap());
    assert_eq!((capsule.w, capsule.h), (171., 34.));
    assert_eq!(capsule.x + capsule.w + l.type_.gap, send.x);
    assert_eq!(capsule.y + capsule.h / 2., send.y + send.h / 2., "centred on the row");
    assert!(capsule.y >= l.card.y && capsule.y + capsule.h <= l.card.y + l.card.h);
    assert!(l.rect(Control::Mic).is_none());
    // It takes room from the field, never from the model's label beyond its steps.
    let rest = measure(&s, &c(760.), &m);
    assert!(l.rect(Control::Field).unwrap().w < rest.rect(Control::Field).unwrap().w);
    // A line keeps 150 px for it before it grows (Composer.tsx `capsule ? 150 : 0`): text
    // that fitted beside the microphone wraps that much sooner beside the capsule.
    let longest = |capsule: Option<f32>| {
        (1..120)
            .take_while(|n| {
                let mut s = snap("");
                s.draft.text = "x".repeat(*n);
                measure(&s, &LayoutConstraints { capsule, ..c(760.) }, &m).mode == FrameMode::Compact
            })
            .count() as f32
    };
    let (beside_mic, beside_capsule) = (longest(None), longest(Some(171.)));
    assert!(beside_capsule > 0. && beside_mic > beside_capsule, "{beside_mic} vs {beside_capsule}");
    // On the controls' own row: at the end, before the send.
    let mut s = snap("uno\ndue");
    s.draft.text = "uno\ndue".into();
    let l = measure(&s, &LayoutConstraints { capsule: Some(149.), dictating: true, ..c(760.) }, &m);
    assert_eq!(l.mode, FrameMode::Expanded);
    let (capsule, send, row) = (l.rect(Control::Capsule).unwrap(), l.rect(Control::Send).unwrap(), l.row.unwrap());
    assert_eq!(capsule.x + capsule.w + l.type_.gap, send.x);
    assert!(capsule.y >= row.y && capsule.y + capsule.h <= row.y + row.h);
    // A failure's capsule beside a draft: the round button sends, the capsule stays.
    let l = measure(&s, &LayoutConstraints { capsule: Some(260.), dictating: false, ..c(760.) }, &m);
    assert_eq!(l.send, SendAction::Send);
    assert_eq!(l.rect(Control::Capsule).unwrap().w, 260.);
    // Another Computer's page never has one.
    let l = measure(&s, &LayoutConstraints { placement: Placement::Paired, capsule: Some(171.), dictating: true, ..c(760.) }, &m);
    assert!(l.rect(Control::Capsule).is_none());
    assert_eq!(l.send, SendAction::Send);
}

#[test]
fn geometry_a_queued_message_edited_is_saved_or_emptied_deleted_whatever_runs() {
    use super::state::FooterSnapshot;
    let m = metrics();
    let mut s = snap("testo");
    s.editing = Some(("row".into(), 1, Default::default()));
    s.footer = FooterSnapshot { running: true, ..Default::default() };
    assert_eq!(measure(&s, &c(760.), &m).send, SendAction::Send, "saved, even while a turn runs");
    s.draft.text.clear();
    assert_eq!(measure(&s, &c(760.), &m).send, SendAction::Delete);
    // Emptied of text but holding a file: still something to save.
    s.draft.files.push(draft_file(1, "a.txt", "text/plain", stored_file("a1", "a.txt", "text/plain")));
    assert_eq!(measure(&s, &c(760.), &m).send, SendAction::Send);
}

#[gpui::test]
fn settings_accounts_order_the_picker_hide_accounts_and_colour_the_trigger(cx: &mut gpui::TestAppContext) {
    use super::picker::model::provider_entries;
    use super::render::ComposerView;
    let catalog: ModelCatalog = serde_json::from_value(json!({
        "models": [
            {"provider": "claude", "model": "opus", "label": "Opus", "isDefault": true},
            {"provider": "codex", "providerInstanceId": "codex:work", "model": "gpt", "label": "GPT", "accountName": "Lavoro"},
            {"provider": "codex", "model": "gpt", "label": "GPT"}
        ],
        "accounts": [{"id": "codex:off", "name": "Spento", "provider": "codex", "enabled": false}]
    }))
    .unwrap();
    let prefs = cadrega_core_client::ProviderOrder {
        order: vec!["codex:work".into(), "claude:default".into()],
        colors: [("claude:default".to_string(), "aqua".to_string())].into_iter().collect(),
        hidden: vec!["codex:default".into()],
        subagent_tint: false,
    };
    let entries = provider_entries(&catalog, &prefs);
    let ids: Vec<&str> = entries.iter().map(|e| e.id.as_str()).collect();
    assert_eq!(ids, ["codex:work", "claude:default", "codex:off", "codex:default"], "the saved order, then the others after their kind");
    assert!(entries[3].hidden && entries[2].disabled);
    assert_eq!(entries[1].preset.as_deref(), Some("aqua"));
    let ctx = PickerContext { entries: entries.clone(), other_computer: None };
    let mut p = ModelPickerState::new(Some(&catalog), None, &selection(Provider::Claude, None, "opus", ""), &ctx);
    p.toggle_models();
    let shown: Vec<_> = p.accounts.iter().map(|a| a.entry.id.clone()).collect();
    p.handle_key(&key("off"));
    assert!(p.rows.is_empty());
    assert_eq!(shown, ["codex:work", "claude:default"], "hidden and switched-off accounts are out of the picker");
    let mut s = snap("");
    s.catalog = Some(catalog);
    s.draft.selection = Some(selection(Provider::Claude, None, "opus", ""));
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(chat_target(), Placement::Main, s, Theme::flat_dark(), window, cx));
    cx.update(|_, cx| {
        view.update(cx, |v, cx| {
            assert_eq!(v.account_preset(), Some("terracotta".into()), "without Settings, the provider's own");
            v.set_provider_prefs(Some(&prefs), cx);
            assert_eq!(v.account_preset(), Some("aqua".into()));
            let sel = v.snapshot().selection().unwrap();
            let hue = labels::trigger_hue(&sel, v.account_preset().as_deref()).unwrap();
            assert_eq!(hue, labels::Hue::of(labels::preset("aqua").unwrap()), "the trigger's mark takes the account's colour");
            assert_ne!(hue, labels::trigger_hue(&sel, None).unwrap());
        });
    });
}

#[test]
fn popovers_open_under_their_anchor_when_the_room_above_is_short() {
    let l = measure(&snap(""), &c(760.), &metrics());
    let model = l.card;
    let a = l.anchor(PopoverKind::Model).unwrap();
    // The footer 40 px under the window's top: under the model.
    let high = crate::motion::Rect { x: -80., y: -40., w: 920., h: 900. };
    let r = a.place(300., high);
    assert_eq!(r.y, model.y + model.h + 8.);
    assert_eq!(r.h, 300.);
    assert!(a.below(300., high));
    // With the room above, above as before.
    let low = crate::motion::Rect { x: -80., y: -600., w: 920., h: 700. };
    let r = a.place(300., low);
    assert_eq!(r.y + r.h, model.y - 8.);
    assert!(!a.below(300., low));
    // Context Usage from the card's top, or from its bottom.
    let cu = l.anchor(PopoverKind::Context).unwrap().place(345., high);
    assert_eq!(cu.y, l.card.y + l.card.h + 10.);
}

#[gpui::test]
fn popovers_that_hold_the_keyboard_never_let_keys_into_the_field(cx: &mut gpui::TestAppContext) {
    use gpui::AppContext as _;
    let theme = Theme::flat_dark();
    let open = |state: PickerState, kind: PopoverKind, cx: &mut gpui::TestAppContext| {
        let view = cx.update(|cx| cx.new(|_| PickerView::new(state, theme.clone())));
        super::picker::ComposerPopovers { open: Some(super::picker::OpenPicker { kind, handle: None, view, rect: Default::default(), _subscription: None }), ..Default::default() }
    };
    let k = |key: &str, m: Modifiers, ch: Option<&str>| Keystroke { modifiers: m, key: key.into(), key_char: ch.map(str::to_string) };
    let none = Modifiers::default();
    let cmd = Modifiers { platform: true, ..none };
    let mut picker = model_picker();
    picker.toggle_models();
    let mut model = open(PickerState::Model(picker), PopoverKind::Model, cx);
    let mut stash = open(PickerState::Stash(StashPanelState::new(&snap(""), false)), PopoverKind::Stash, cx);
    let mut mention = open(PickerState::Mention(MentionState::new(super::editor::MentionSpan { range: 0..2, query: "a".into() }, &[], &[], None)), PopoverKind::Mention, cx);
    cx.update(|cx| {
        for key in [k("left", none, None), k("right", none, None), k("pageup", none, None), k("pagedown", none, None), k("backspace", cmd, None), k("left", cmd, None), k("x", none, Some("x"))] {
            assert_ne!(model.handle_key(&key, cx), KeyRoute::Ignored, "{key:?} into the model picker");
            assert_ne!(stash.handle_key(&key, cx), KeyRoute::Ignored, "{key:?} into the stash");
        }
        // «@» leaves the field its typing and its caret.
        for key in [k("left", none, None), k("x", none, Some("x")), k("backspace", cmd, None)] {
            assert_eq!(mention.handle_key(&key, cx), KeyRoute::Ignored, "{key:?} for the field");
        }
        // The window's shortcuts still pass.
        assert_eq!(model.handle_key(&k("m", Modifiers { control: true, shift: true, ..none }, None), cx), KeyRoute::Ignored);
    });
}

#[gpui::test]
fn the_pointer_moves_the_highlight_so_one_row_is_lit(cx: &mut gpui::TestAppContext) {
    use gpui::AppContext as _;
    let state = PickerState::Permission(PermissionPickerState::new(&snap(""), Provider::Claude));
    let view = cx.update(|cx| cx.new(|_| PickerView::new(state, Theme::flat_dark())));
    cx.update(|cx| {
        view.update(cx, |v, cx| {
            assert!(matches!(&v.state, PickerState::Permission(p) if p.highlight == Some(0)));
            v.hover_row(2, cx);
            assert!(matches!(&v.state, PickerState::Permission(p) if p.highlight == Some(2)), "the keyboard's row follows the pointer");
        });
    });
    let mut picker = model_picker();
    picker.toggle_models();
    let model_row = picker.rows.iter().position(|r| matches!(r, ModelRow::Model { checked: false, .. })).unwrap();
    let view = cx.update(|cx| cx.new(|_| PickerView::new(PickerState::Model(picker), Theme::flat_dark())));
    cx.update(|cx| {
        view.update(cx, |v, cx| {
            v.hover_row(model_row, cx);
            assert!(matches!(&v.state, PickerState::Model(m) if m.focus == ModelFocus::Row(model_row)));
            v.hover_row(usize::MAX, cx);
            assert!(matches!(&v.state, PickerState::Model(m) if m.focus == ModelFocus::Row(model_row)), "a missing row takes no highlight");
        });
    });
}

#[gpui::test]
fn a_press_in_the_field_closes_the_picker_and_the_last_archived_prompt_closes_the_stash(cx: &mut gpui::TestAppContext) {
    use super::render::ComposerView;
    let mut s = snap("");
    s.stash = Some(stash_of(1));
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(chat_target(), Placement::Main, s, Theme::flat_dark(), window, cx));
    cx.run_until_parked();
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            let l = v.measure_now(window, cx);
            v.toggle(PopoverKind::Model, window, cx);
            assert_eq!(v.popover(), Some(PopoverKind::Model));
            // On the model's own button: its click toggles it.
            let m = l.rect(Control::Model).unwrap();
            v.press_inside(m.x + 2., m.y + 2., cx);
            assert_eq!(v.popover(), Some(PopoverKind::Model));
            let f = l.rect(Control::Field).unwrap();
            v.press_inside(f.x + 4., f.y + 4., cx);
            assert_eq!(v.popover(), None, "typing after a click in the field is the field's");
            v.toggle(PopoverKind::Stash, window, cx);
            assert_eq!(v.popover(), Some(PopoverKind::Stash));
            let mut emptied = v.snapshot().clone();
            emptied.stash = Some(stash_of(0));
            v.set_snapshot(emptied, cx);
            assert_eq!(v.popover(), None, "nothing left to show");
        });
    });
}

#[gpui::test]
fn the_notes_list_keeps_one_line_a_row_and_archive_shows_only_under_the_pointer(cx: &mut gpui::TestAppContext) {
    let mut s = snap("");
    let mut notes = stash_of(3);
    // A note that would wrap onto many lines, and one with breaks of its own.
    notes.entries[0].text = "bug fix remove view affidata funzionalita is broken ".repeat(12);
    notes.entries[1].text = "first line\nsecond line\nthird line".into();
    notes.entries[2].attachments.clear();
    s.stash = Some(notes);
    let (view, cx) = cx.add_window_view(|_, _| PickerView::new(PickerState::Stash(StashPanelState::new(&s, false)), Theme::flat_dark()));
    cx.simulate_resize(gpui::size(gpui::px(440.), gpui::px(200.)));
    cx.run_until_parked();
    let bounds = |cx: &mut gpui::VisualTestContext, selector: String| cx.debug_bounds(Box::leak(selector.into_boxed_str()));
    for i in 0..3 {
        let row = bounds(cx, format!("st-row-{i}")).expect("the row is drawn");
        assert_eq!(f32::from(row.size.height), 33., "row {i} is one line");
        assert!(f32::from(row.size.width) <= 430.5, "row {i} stays inside the list");
        assert!(bounds(cx, format!("st-archive-{i}")).is_none(), "no Archive at rest");
    }
    // The header is one row: the close button at its right, level with the title.
    let close = cx.debug_bounds("st-close").expect("the close button is drawn");
    assert_eq!((f32::from(close.size.width), f32::from(close.size.height)), (26., 26.));
    assert!(f32::from(close.origin.y) < 30. && f32::from(close.origin.x + close.size.width) > 430.);
    let first = bounds(cx, "st-row-0".into()).unwrap();
    assert_eq!(f32::from(first.origin.y), 5. + 30. + 1., "the rows start under the header's one row");
    // Under the pointer the row gains its Archive, and says which note it is.
    let events = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let seen = events.clone();
    cx.update(|_, cx| cx.subscribe(&view, move |_, e: &super::picker::PickerEvent, _| seen.borrow_mut().push(e.clone())).detach());
    let at = bounds(cx, "st-row-1".into()).unwrap().center();
    cx.simulate_mouse_move(at, None, Modifiers::default());
    cx.run_until_parked();
    let archive = bounds(cx, "st-archive-1".into()).expect("Archive under the pointer");
    assert_eq!((f32::from(archive.size.width), f32::from(archive.size.height)), (24., 24.));
    assert!(bounds(cx, "st-archive-0".into()).is_none() && bounds(cx, "st-archive-2".into()).is_none());
    assert_eq!(f32::from(bounds(cx, "st-row-1".into()).unwrap().size.height), 33.);
    // Onto the next row, then off the rows: one row at a time, then none.
    let at = bounds(cx, "st-row-2".into()).unwrap().center();
    cx.simulate_mouse_move(at, None, Modifiers::default());
    cx.run_until_parked();
    cx.simulate_mouse_move(close.center(), None, Modifiers::default());
    cx.run_until_parked();
    use super::picker::PickerEvent::StashRow;
    let rows: Vec<_> = events.borrow().iter().filter(|e| matches!(e, StashRow(_))).cloned().collect();
    assert_eq!(rows, vec![StashRow(Some("s1".into())), StashRow(Some("s2".into())), StashRow(None)]);
    assert!(bounds(cx, "st-archive-2".into()).is_none(), "gone with the pointer");
    // The keyboard's row shows it too.
    cx.update(|_, cx| {
        view.update(cx, |v, cx| {
            if let PickerState::Stash(st) = &mut v.state {
                st.highlight = Some(0);
            }
            v.keyboard_focus = true;
            cx.notify();
        })
    });
    cx.run_until_parked();
    assert!(bounds(cx, "st-archive-0".into()).is_some());
}

#[gpui::test]
fn the_notes_thumbnails_are_read_while_the_notes_are_open_and_freed_when_they_close(cx: &mut gpui::TestAppContext) {
    use super::previews::{PreviewKey, PreviewSource, Read, THUMBS_AT_ONCE, png};
    use super::render::ComposerView;
    let mut s = snap("");
    s.stash = Some(stash_of(6));
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(chat_target(), Placement::Main, s, Theme::flat_dark(), window, cx));
    cx.run_until_parked();
    let thumb = |i: usize| PreviewKey::Thumb(format!("a{i}"));
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            // Nothing of the Notes is read while they are closed.
            v.take_wanted_previews();
            assert!(!v.thumbs_pending() && v.take_wanted_previews().is_empty());
            v.measure_now(window, cx);
            v.toggle(PopoverKind::Stash, window, cx);
            assert!(v.thumbs_pending() && v.previews_pending());
            let wanted = v.take_wanted_previews();
            assert_eq!(wanted, (0..THUMBS_AT_ONCE).map(|i| (thumb(i), PreviewSource::Stored(format!("a{i}")))).collect::<Vec<_>>());
            assert!(!v.thumbs_pending() && v.take_wanted_previews().is_empty(), "asked once");
            // One read ends as a square: the next that waited is asked.
            v.begin_preview(thumb(0));
            v.finish_preview(thumb(0), Read::for_key(&thumb(0), Ok(png(800, 600))), cx);
            assert!(v.thumbs_pending());
            assert_eq!(v.take_wanted_previews(), vec![(thumb(4), PreviewSource::Stored("a4".into()))]);
            assert_eq!(v.thumbs_kept(), (5, 0));
            assert_eq!(v.previews_kept(), (0, 0), "the strip's pictures are another matter");
            // A note archived by another composer: its thumbnail goes.
            let mut fewer = v.snapshot().clone();
            fewer.stash.as_mut().unwrap().entries.remove(0);
            v.set_snapshot(fewer, cx);
            assert_eq!(v.thumbs_kept(), (4, 1));
            // The Notes close: nothing is kept, and a read that ends late keeps nothing.
            v.close_popover(cx);
            assert_eq!(v.thumbs_kept().0, 0);
            assert!(!v.thumbs_pending());
            v.finish_preview(thumb(1), Read::for_key(&thumb(1), Ok(png(800, 600))), cx);
            assert_eq!(v.thumbs_kept().0, 0);
            assert!(!v.thumbs_pending() && v.take_wanted_previews().is_empty());
        });
    });
    // What was let go is freed at the next frame.
    cx.run_until_parked();
    cx.update(|_, cx| view.update(cx, |v, _| assert_eq!(v.thumbs_kept(), (0, 0))));
}

#[gpui::test]
fn the_notes_card_waits_for_a_resting_pointer_changes_at_once_and_goes_with_the_notes(cx: &mut gpui::TestAppContext) {
    use super::render::ComposerView;
    use std::time::Duration;
    let mut s = snap("");
    s.stash = Some(stash_of(4));
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(chat_target(), Placement::Main, s, Theme::flat_dark(), window, cx));
    cx.simulate_resize(gpui::size(gpui::px(1440.), gpui::px(900.)));
    cx.run_until_parked();
    let note = |cx: &mut gpui::VisualTestContext| cx.update(|_, cx| view.read(cx).card_note().map(str::to_owned));
    let wait = |cx: &mut gpui::VisualTestContext, ms: u64| {
        cx.executor().advance_clock(Duration::from_millis(ms));
        cx.run_until_parked();
    };
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            v.measure_now(window, cx);
            v.toggle(PopoverKind::Stash, window, cx);
            v.card_row(Some("s1".into()), window, cx);
            assert_eq!(v.card_note(), None, "not before the pointer rests");
        })
    });
    wait(cx, stash::PREVIEW_OPEN_MS - 10);
    assert_eq!(note(cx), None);
    wait(cx, 20);
    assert_eq!(note(cx).as_deref(), Some("s1"), "380 ms on the row");
    // Beside the list, inside the window.
    cx.update(|_, cx| {
        let v = view.read(cx);
        let (card, notes) = (v.card_rect().unwrap(), v.popover_rect().unwrap());
        assert!(card.x + card.w + stash::PREVIEW_GAP <= notes.x + 0.5 || card.x >= notes.x + notes.w + stash::PREVIEW_GAP - 0.5, "{card:?} beside {notes:?}");
        assert!(card.x >= stash::PREVIEW_MARGIN - 0.5 && card.y >= stash::PREVIEW_MARGIN - 0.5 && card.h >= 14. + 28. + 16.);
    });
    // Open already: the next row's note at once, in the same card.
    cx.update(|window, cx| view.update(cx, |v, cx| v.card_row(Some("s2".into()), window, cx)));
    assert_eq!(note(cx).as_deref(), Some("s2"));
    // The pointer leaves the rows: the card stays 120 ms, and for as long as the pointer is on it.
    cx.update(|window, cx| view.update(cx, |v, cx| v.card_row(None, window, cx)));
    wait(cx, stash::PREVIEW_CLOSE_MS - 20);
    assert_eq!(note(cx).as_deref(), Some("s2"));
    cx.update(|window, cx| view.update(cx, |v, cx| v.card_hover(true, window, cx)));
    wait(cx, 2000);
    assert_eq!(note(cx).as_deref(), Some("s2"), "read at leisure");
    // Whichever comes first of the card's enter and the row's leave, the card stays.
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            v.card_hover(false, window, cx);
            v.card_row(Some("s3".into()), window, cx);
            v.card_hover(true, window, cx);
            v.card_row(None, window, cx);
        })
    });
    wait(cx, 1000);
    assert_eq!(note(cx).as_deref(), Some("s3"));
    cx.update(|window, cx| view.update(cx, |v, cx| v.card_hover(false, window, cx)));
    wait(cx, stash::PREVIEW_CLOSE_MS - 20);
    assert_eq!(note(cx).as_deref(), Some("s3"));
    wait(cx, 40);
    assert_eq!(note(cx), None, "120 ms after the pointer left it");
    // A pointer only passing over a row opens nothing.
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            v.card_row(Some("s0".into()), window, cx);
            v.card_row(None, window, cx);
        })
    });
    wait(cx, 1000);
    assert_eq!(note(cx), None);
    // The Notes closed while a card is due, then while one is open: nothing stays or comes.
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            v.card_row(Some("s0".into()), window, cx);
            v.close_popover(cx);
        })
    });
    wait(cx, 1000);
    assert_eq!(note(cx), None);
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            v.toggle(PopoverKind::Stash, window, cx);
            v.card_row(Some("s0".into()), window, cx);
        })
    });
    wait(cx, stash::PREVIEW_OPEN_MS + 10);
    assert_eq!(note(cx).as_deref(), Some("s0"));
    // Its note taken back by another composer: the card goes with it at the next frame.
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            v.card_row(None, window, cx);
            v.card_hover(true, window, cx);
            let mut fewer = v.snapshot().clone();
            fewer.stash.as_mut().unwrap().entries.retain(|e| e.id != "s0");
            v.set_snapshot(fewer, cx);
        })
    });
    cx.run_until_parked();
    assert_eq!(note(cx), None);
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            v.card_row(Some("s1".into()), window, cx);
        })
    });
    wait(cx, stash::PREVIEW_OPEN_MS + 10);
    assert_eq!(note(cx).as_deref(), Some("s1"));
    cx.update(|_, cx| view.update(cx, |v, cx| v.close_popover(cx)));
    assert_eq!(note(cx), None, "Esc, a press outside, a note taken back: the card goes with the Notes");
    cx.update(|_, cx| view.update(cx, |v, _| assert_eq!(v.popover(), None)));
}

#[gpui::test]
fn the_notes_card_is_as_tall_as_its_note_and_scrolls_inside_when_the_note_is_taller_than_its_room(cx: &mut gpui::TestAppContext) {
    use super::render::ComposerView;
    use std::time::Duration;
    let mut s = snap("");
    let mut notes = stash_of(4);
    // A short note with its picture, a note of several paragraphs with a film beside two
    // pictures, a note with no words, and one far longer than the window.
    notes.entries[1].text = "Solo una cosa qui per comodità che poi metto via cell e riposo.\n\nRiguardo l'agente via whatsapp: con calma, nel weekend.\n- primo punto\n- secondo punto".into();
    notes.entries[1].attachments = serde_json::from_value(json!([
        {"id": "p1", "name": "1.png", "size": 10, "type": "image/png"},
        {"id": "film", "name": "clip.mov", "size": 10, "type": "video/quicktime"},
        {"id": "p2", "name": "2.jpg", "size": 10, "type": "image/jpeg"},
        {"id": "p3", "name": "3.png", "size": 10, "type": "image/png"}
    ]))
    .unwrap();
    notes.entries[2].text = "  ".into();
    notes.entries[3].text = "Sì, allora, per quanto riguarda quel discorso sync eccetera eccetera, cioè con calma. ".repeat(60);
    s.stash = Some(notes);
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(chat_target(), Placement::Main, s, Theme::flat_dark(), window, cx));
    cx.simulate_resize(gpui::size(gpui::px(1440.), gpui::px(900.)));
    cx.run_until_parked();
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            v.measure_now(window, cx);
            v.toggle(PopoverKind::Stash, window, cx);
        })
    });
    // Each note in a card opened for it: a window of the checks keeps the size it was made
    // with (`popover::place` moves and sizes AppKit's), so the one open is let go first.
    let shown = |cx: &mut gpui::VisualTestContext, id: &str| {
        let id = id.to_string();
        cx.update(|window, cx| view.update(cx, |v, cx| v.card_row(None, window, cx)));
        cx.executor().advance_clock(Duration::from_millis(stash::PREVIEW_CLOSE_MS + 10));
        cx.run_until_parked();
        cx.update(|window, cx| view.update(cx, |v, cx| v.card_row(Some(id), window, cx)));
        cx.executor().advance_clock(Duration::from_millis(stash::PREVIEW_OPEN_MS + 10));
        cx.run_until_parked();
        cx.update(|_, cx| {
            let v = view.read(cx);
            (v.card_rect().expect("the card is open"), v.card_view().unwrap().read(cx).overflow())
        })
    };
    // Each note's card is as tall as what it holds: nothing cut, nothing to scroll.
    let mut heights = Vec::new();
    for id in ["s0", "s1", "s2"] {
        let (rect, (over, room)) = shown(cx, id);
        assert!(over < 0.5, "{id}: {over} px run past a card of {}", rect.h);
        assert_eq!((rect.w, room), (432., rect.h), "{id}: drawn at the size it was measured for");
        heights.push(rect.h);
    }
    // One line and one row of tiles; several lines and two rows of tiles; «(no text)» and a tile.
    assert_eq!(heights[0], 14. + 28. + 25. + 115. + 16.);
    assert!(heights[1] >= 14. + 5. * 28. + 25. + 2. * 115. + 7. + 16., "{}", heights[1]);
    assert_eq!(heights[2], heights[0]);
    // Longer than its room: the card stops at 624 and what is left scrolls inside it.
    let (rect, (over, room)) = shown(cx, "s3");
    assert_eq!((rect.h, room), (624., 624.));
    assert!(rect.y >= 12. && rect.y + rect.h <= 900. - 12.);
    assert!(over > 100., "the rest of the note scrolls: {over}");
    // The thumbnails of the note it shows are asked before the rows': every picture, no film.
    cx.update(|_, cx| {
        view.update(cx, |v, _| {
            v.take_wanted_previews();
        })
    });
    let (_, _) = shown(cx, "s1");
    cx.update(|_, cx| {
        view.update(cx, |v, _| {
            let wanted: Vec<_> = v.take_wanted_previews().into_iter().map(|(key, _)| key).collect();
            assert!(wanted.len() <= super::previews::THUMBS_AT_ONCE);
            assert!(!wanted.contains(&super::previews::PreviewKey::Thumb("film".into())));
        })
    });
}

#[test]
fn context_windows_and_three_level_labels_are_chosen_from_the_base() {
    let catalog: ModelCatalog = serde_json::from_value(json!({"models": [
        {"provider": "claude", "model": "sonnet", "label": "Sonnet 4.5", "isDefault": true, "efforts": ["low", "high"]},
        {"provider": "claude", "model": "sonnet-1m", "label": "Sonnet 4.5 with 1M context", "efforts": ["low", "high"]},
        {"provider": "codex", "model": "g-low", "label": "GPT 6 (low)"},
        {"provider": "codex", "model": "g-med", "label": "GPT 6 (medium)", "isDefault": true},
        {"provider": "codex", "model": "g-high", "label": "GPT 6 (high)"}
    ]}))
    .unwrap();
    let mut p = ModelPickerState::new(Some(&catalog), None, &selection(Provider::Claude, None, "sonnet", "high"), &PickerContext::default());
    let words: Vec<&str> = p.variants.iter().map(|v| v.1.as_str()).collect();
    assert_eq!(words, ["Standard", "1M"]);
    assert!(p.context_height() > 0.);
    assert!(PickerState::Model(p.clone()).preferred_height(280.) > super::picker::MODEL_BASE);
    p.toggle_models();
    assert_eq!(p.rows.iter().filter(|r| matches!(r, ModelRow::Model { .. })).count(), 2, "one row per model across providers");
    assert_eq!(p.rows.iter().filter(|r| matches!(r, ModelRow::Model { label, .. } if label == "Sonnet 4.5")).count(), 1);
    p.toggle_models();
    match p.choose_variant(1) {
        KeyOutcome::Commit(ModelCommit::Select(s)) => assert_eq!((s.model.as_str(), s.effort.as_str()), ("sonnet-1m", "high")),
        other => panic!("{other:?}"),
    }
    let mut g = ModelPickerState::new(Some(&catalog), None, &selection(Provider::Codex, None, "g-med", ""), &PickerContext::default());
    assert_eq!(g.levels, ["low", "medium", "high", "max", "ultra"]);
    assert_eq!(g.levels[g.effort], "medium");
    match g.handle_key(&key("right")) {
        KeyOutcome::Commit(ModelCommit::Select(s)) => assert_eq!(s.model, "g-high", "the level picks its sibling"),
        other => panic!("{other:?}"),
    }
    assert_eq!(g.handle_key(&key("right")), KeyOutcome::Handled, "Max is the picture's over the highest");
    assert_eq!(g.levels[g.effort], "max");
    // A snapshot that still says the same keeps the picture's level.
    let held = g.selection.clone();
    g.sync(Some(&catalog), None, &held, &PickerContext::default());
    assert_eq!(g.levels[g.effort], "max");
}

// ── The strip's pictures (previews.rs) ────────────────────────────────────────────────────

fn draft_file(token: u64, name: &str, mime: &str, state: super::attach::AttachmentState) -> super::attach::DraftAttachment {
    super::attach::DraftAttachment { token, fingerprint: format!("fp-{token}"), size: 2048, name: name.into(), mime: mime.into(), state }
}

fn stored_file(id: &str, name: &str, mime: &str) -> super::attach::AttachmentState {
    super::attach::AttachmentState::Ready(cadrega_core_client::composer::Attachment { id: id.into(), name: name.into(), size: 2048, mime: mime.into() })
}

#[test]
fn geometry_a_picture_has_its_tile_from_the_moment_it_is_chosen() {
    use super::attach::AttachmentState;
    let mut s = snap("");
    s.draft.files.push(draft_file(1, "shot.png", "image/png", AttachmentState::Uploading));
    s.draft.files.push(draft_file(2, "photo.jpg", "image/jpeg", stored_file("a2", "photo.jpg", "image/jpeg")));
    s.draft.files.push(draft_file(3, "broken.png", "image/png", AttachmentState::Error("Caricamento non riuscito".into())));
    s.draft.files.push(draft_file(4, "notes.pdf", "application/pdf", AttachmentState::Uploading));
    let l = measure(&s, &c(760.), &metrics());
    let sizes: Vec<(f32, f32)> = l.chips.iter().map(|(_, r)| (r.w, r.h)).collect();
    assert_eq!(sizes, vec![(144., 82.), (144., 82.), (236., 60.), (236., 60.)], "an image uploading is a tile already; a failed one a card that says why");
    // The narrow column's tile.
    let l = measure(&s, &LayoutConstraints { width: 400., container_width: 480., ..LayoutConstraints::default() }, &metrics());
    assert_eq!((l.chips[0].1.w, l.chips[0].1.h), (124., 72.));
    // A file taken away is no content: an empty draft's round button is the microphone again.
    let mut s = snap("");
    s.draft.files.push(draft_file(1, "shot.png", "image/png", AttachmentState::Removed));
    let l = measure(&s, &c(760.), &metrics());
    assert_eq!(l.mode, FrameMode::Compact);
    assert!(l.chips.is_empty());
    assert_ne!(l.send, SendAction::Send);
}

#[gpui::test]
fn a_picture_of_the_strip_draws_itself_opens_the_viewer_and_frees_its_texture(cx: &mut gpui::TestAppContext) {
    use super::attach::AttachmentState;
    use super::previews::{Preview, PreviewKey, PreviewSource, Read, decode, png};
    use super::render::{ComposerView, ComposerViewEvent, FooterFrame};
    use super::state::ComposerIntent;
    let mut s = snap("");
    s.draft.files.push(draft_file(1, "shot.png", "image/png", AttachmentState::Uploading));
    s.draft.files.push(draft_file(2, "photo.jpg", "image/jpeg", stored_file("a2", "photo.jpg", "image/jpeg")));
    s.draft.files.push(draft_file(3, "notes.pdf", "application/pdf", stored_file("a3", "notes.pdf", "application/pdf")));
    s.draft.files.push(draft_file(4, "raw.heic", "image/heic", stored_file("a4", "raw.heic", "image/heic")));
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(chat_target(), Placement::Main, s.clone(), Theme::flat_dark(), window, cx));
    let events = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let seen = events.clone();
    cx.update(|_, cx| {
        cx.subscribe(&view, move |_, e: &ComposerViewEvent, _| match e {
            ComposerViewEvent::OpenImages { images, index } => seen.borrow_mut().push(format!("open {index} {}", serde_json::Value::Array(images.clone()))),
            ComposerViewEvent::Intent(ComposerIntent::RemoveFile(token)) => seen.borrow_mut().push(format!("remove {token}")),
            _ => {}
        })
        .detach();
        view.update(cx, |v, cx| {
            v.set_frame(FooterFrame { width: 760., container_width: 848., column_height: 900. }, cx);
            // The stored pictures are asked once: the uploading one is read from its own file.
            let wanted = v.take_wanted_previews();
            assert_eq!(wanted, vec![(PreviewKey::Stored("a2".into()), PreviewSource::Stored("a2".into())), (PreviewKey::Stored("a4".into()), PreviewSource::Stored("a4".into()))]);
            assert!(v.take_wanted_previews().is_empty());
            assert!(v.preview(1).is_none() && matches!(v.preview(2), Some(Preview::Loading)));
            v.begin_preview(PreviewKey::Local("fp-1".into()));
            v.finish_preview(PreviewKey::Local("fp-1".into()), Read::of(Ok(png(800, 600))), cx);
            v.finish_preview(PreviewKey::Stored("a2".into()), Read::Picture(decode(&png(640, 480)).unwrap()), cx);
            v.finish_preview(PreviewKey::Stored("a4".into()), Read::of(Ok(b"heic".to_vec())), cx);
            assert!(matches!(v.preview(1), Some(Preview::Ready(_))), "the picture is there while it uploads");
            assert!(matches!(v.preview(2), Some(Preview::Ready(_))));
            assert!(matches!(v.preview(4), Some(Preview::Failed)), "no picture: its icon stays");
        });
    });
    cx.run_until_parked();
    let tile = |cx: &mut gpui::VisualTestContext, token: u64| cx.debug_bounds(Box::leak(format!("file-tile-{token}").into_boxed_str())).expect("the tile is drawn");
    // A tile is the strip's 144 × 82 for every image, uploading or stored.
    for token in [1, 2, 4] {
        let b = tile(cx, token);
        assert_eq!((f32::from(b.size.width), f32::from(b.size.height)), (144., 82.));
    }
    assert!(cx.debug_bounds("file-tile-3").is_none(), "a document is a card");
    // Uploading: no viewer yet. Stored: the viewer on the draft's viewable pictures, at it.
    let at = tile(cx, 1).center();
    cx.simulate_click(at, Modifiers::default());
    cx.run_until_parked();
    assert!(events.borrow().is_empty());
    let at = tile(cx, 2).center();
    cx.simulate_click(at, Modifiers::default());
    cx.run_until_parked();
    assert_eq!(events.borrow().as_slice(), [r#"open 0 [{"id":"a2","name":"photo.jpg","size":2048,"type":"image/jpeg"}]"#]);
    // A format the viewer does not read opens nothing.
    let at = tile(cx, 4).center();
    cx.simulate_click(at, Modifiers::default());
    cx.run_until_parked();
    assert_eq!(events.borrow().len(), 1);
    // The × over the picture's corner removes it and never opens the viewer.
    let x = cx.debug_bounds("file-x-2").expect("the remove pill is drawn").center();
    cx.simulate_click(x, Modifiers::default());
    cx.run_until_parked();
    assert_eq!(events.borrow().last().map(String::as_str), Some("remove 2"));
    assert_eq!(events.borrow().len(), 2);
    // The upload ends: the same picture, nothing asked of the core, no blink.
    cx.update(|_, cx| {
        view.update(cx, |v, cx| {
            let mut next = s.clone();
            next.draft.files[0].state = stored_file("a1", "shot.png", "image/png");
            next.draft.files.remove(1);
            v.set_snapshot(next, cx);
            assert!(v.take_wanted_previews().is_empty());
            assert!(matches!(v.preview(1), Some(Preview::Ready(_))));
            // The removed picture and its cut are let go, to be freed in the window.
            let (kept, dropped) = v.previews_kept();
            assert_eq!(kept, 2, "the uploaded picture and the one that is no picture");
            assert!(dropped >= 1);
        });
    });
    cx.run_until_parked();
    cx.update(|_, cx| view.update(cx, |v, _| assert_eq!(v.previews_kept().1, 0, "freed with the frame")));
    // Sent: the draft is empty and so is the cache.
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            v.set_snapshot(snap(""), cx);
            assert_eq!(v.previews_kept().0, 0);
            v.release_previews(window, cx);
            assert_eq!(v.previews_kept(), (0, 0));
        });
    });
}

#[gpui::test]
fn another_computers_picture_draws_and_opens_no_viewer_here(cx: &mut gpui::TestAppContext) {
    use super::previews::{PreviewKey, Read, decode, png};
    use super::render::{ComposerView, ComposerViewEvent, FooterFrame};
    let mut s = snap("");
    s.draft.files.push(draft_file(2, "photo.jpg", "image/jpeg", stored_file("a2", "photo.jpg", "image/jpeg")));
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(chat_target(), Placement::Paired, s, Theme::flat_dark(), window, cx));
    let opened = std::rc::Rc::new(std::cell::Cell::new(0));
    let seen = opened.clone();
    cx.update(|_, cx| {
        cx.subscribe(&view, move |_, e: &ComposerViewEvent, _| if matches!(e, ComposerViewEvent::OpenImages { .. }) { seen.set(seen.get() + 1) }).detach();
        view.update(cx, |v, cx| {
            v.set_frame(FooterFrame { width: 760., container_width: 848., column_height: 900. }, cx);
            assert_eq!(v.take_wanted_previews().len(), 1, "read through its own Computer's connection");
            v.finish_preview(PreviewKey::Stored("a2".into()), Read::Picture(decode(&png(640, 480)).unwrap()), cx);
        });
    });
    cx.run_until_parked();
    let at = cx.debug_bounds("file-tile-2").expect("drawn").center();
    cx.simulate_click(at, Modifiers::default());
    cx.run_until_parked();
    assert_eq!(opened.get(), 0);
}

// ── The new chat's tray (ContextBar.tsx) ──────────────────────────────────────────────────

#[gpui::test]
fn the_new_chats_tray_stands_computer_project_more_and_each_chip_does_its_part(cx: &mut gpui::TestAppContext) {
    use super::render::{ComposerView, FooterFrame};
    use super::state::{ComposerComputer, ComposerPlace, ComposerTarget};
    use crate::kit::assets::Assets;
    use gpui::AssetSource;
    // The sidebar's folder, «Locale», the three dots, the fork of a worktree, the project's «×»
    // and the stash's own.
    for path in ["icons/sidebar/folderClosed.svg", "icons/inline/ctx/local.svg", "icons/more.svg", "icons/fork.svg", "icons/close.svg", "icons/stash.svg"] {
        assert!(Assets.load(path).unwrap().is_some(), "{path}");
    }
    for (chip, icon) in [("branch", "branch"), ("local", "laptop")] {
        assert_eq!(Assets.load(&format!("icons/inline/ctx/{chip}.svg")).unwrap(), Assets.load(&format!("icons/{icon}.svg")).unwrap());
    }
    // Any new chat's page has it, the ones «+» made too.
    let target = ComposerTarget { computer: ComposerComputer::Local, place: ComposerPlace::Launcher("draft-123".into()) };
    let mut s = voiced("");
    s.stash = Some(stash_of(2));
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(target, Placement::Main, s, Theme::flat_dark(), window, cx));
    let events = heard(cx, &view);
    cx.update(|window, cx| view.update(cx, |v, cx| {
        v.set_frame(FooterFrame { width: 754., container_width: 900., column_height: 800. }, cx);
        v.tray = Some(TraySpec { projectless: false, project: Some("cadrega".into()), machine: Some("Locale".into()), branch: Some("feat/native-composer".into()), more: true, worktree: None });
        let l = v.measure_now(window, cx);
        let (tray, chips) = l.tray.clone().expect("the tray, tucked behind the card");
        // Where it runs first, then its project, then «•••»; the Notes at the right end.
        assert_eq!(chips.iter().map(|(i, _)| *i).collect::<Vec<_>>(), vec![TrayItem::Machine, TrayItem::Project, TrayItem::More, TrayItem::Stash]);
        assert!(chips.iter().all(|(_, r)| r.h == 31.), "a chip is 31 px tall");
        // 12 px apart from the tray's 6 px padding; the stash at its right end.
        assert_eq!(chips[0].1.x, tray.x + 6.);
        assert_eq!(chips[1].1.x, chips[0].1.x + chips[0].1.w + 12.);
        assert_eq!(chips[2].1.x, chips[1].1.x + chips[1].1.w + 12.);
        assert_eq!(chips[2].1.w, 31., "«•••» is a round button");
        assert_eq!(chips[3].1.x + chips[3].1.w, tray.x + tray.w - 6.);
        assert_eq!(l.card.y, tray.y + 43., "43 px show above the card");
        assert_eq!(l.mode, FrameMode::Expanded);
    }));
    cx.run_until_parked();
    click(cx, "tray-Machine");
    click(cx, "tray-Project");
    click(cx, "tray-More");
    // Each asks the window for its popover: the window has what they list.
    assert_eq!(events.borrow().as_slice(), ["tray Machine", "tray Project", "tray More"]);
    click(cx, "tray-Stash");
    cx.update(|_, cx| assert_eq!(view.read(cx).popover(), Some(PopoverKind::Stash)));
    // No project chosen yet: it says so, and there is nothing further to set; no stash, no chip.
    cx.update(|window, cx| view.update(cx, |v, cx| {
        v.close_popover(cx);
        v.set_snapshot(voiced(""), cx);
        v.tray = Some(TraySpec { machine: Some("Locale".into()), ..TraySpec::default() });
        let l = v.measure_now(window, cx);
        let (_, chips) = l.tray.unwrap();
        assert_eq!(chips.iter().map(|(i, _)| *i).collect::<Vec<_>>(), vec![TrayItem::Machine, TrayItem::Project]);
    }));
    // Another Computer's page says where and which project, and offers no «•••» either.
    cx.update(|window, cx| view.update(cx, |v, cx| {
        v.tray = Some(TraySpec { projectless: false, project: Some("cadrega".into()), machine: Some("Mac-mini".into()), branch: Some("main".into()), more: false, worktree: None });
        let (_, chips) = v.measure_now(window, cx).tray.unwrap();
        assert_eq!(chips.iter().map(|(i, _)| *i).collect::<Vec<_>>(), vec![TrayItem::Machine, TrayItem::Project]);
    }));
    // Each chip by the stylesheet's numbers (`padding: 0 10px 0 10.5px; gap: 9.5px`, 15 px
    // words), each glyph in its own box: 16 for «Locale» and the folder, 17 for the fork.
    let words = |n: usize| n as f32 * 15. * 0.525;
    let chips_of = |spec: TraySpec, width: f32| measure(&snap(""), &LayoutConstraints { started: false, tray: Some(spec), ..c(width) }, &metrics()).tray.unwrap().1;
    let none = chips_of(TraySpec { machine: Some("Locale".into()), ..TraySpec::default() }, 754.);
    assert_eq!(none[0].1.w, 10.5 + 16. + 9.5 + words(6) + 10.);
    assert_eq!(none[1].1.w, 10.5 + 16. + 9.5 + words(15) + 10., "«Scegli progetto», with no «×» to make room for");
    assert_eq!(TraySpec::default().project_label(), "Scegli progetto");
    // A project chosen: its name, and the room of its «×» (2 px after the name, 20 px, 5 px
    // inside the chip's end) whether or not the pointer is on it, so nothing moves when it shows.
    let project = TraySpec { projectless: false, project: Some("cadrega".into()), machine: Some("Locale".into()), branch: Some("main".into()), more: true, worktree: None };
    let chosen = chips_of(project.clone(), 754.);
    assert_eq!(chosen[1].1.w, 10.5 + 16. + 9.5 + words(7) + 2. + 20. + 5.);
    let clear = tray_project_clear(&project, chosen[1].1).expect("the room of its «×»");
    assert_eq!((clear.w, clear.h), (20., 20.));
    assert!((right(clear) - (right(chosen[1].1) - 5.)).abs() < 0.01 && right(clear) + 12. <= chosen[2].1.x + 0.01, "inside its chip, never over «•••»");
    assert!(tray_project_clear(&TraySpec::default(), none[1].1).is_none(), "nothing to clear without a project");
    // A worktree armed: «•••» is a pill that says so, with the branch it starts from while the
    // row has the room for it whole.
    let armed = TraySpec { worktree: Some(TrayWorktree { base: Some("main".into()) }), ..project.clone() };
    assert_eq!((armed.more_label(true).as_deref(), armed.more_label(false).as_deref()), (Some("Worktree · main"), Some("Worktree")));
    assert_eq!(project.more_label(true), None);
    let wide = chips_of(armed.clone(), 754.);
    assert_eq!(wide[2].1.w, 10.5 + 17. + 9.5 + words(15) + 10.);
    assert_eq!(wide[2].1.x, chosen[2].1.x, "armed, it grows from where «•••» stood");
    let tight = chips_of(armed.clone(), 440.);
    let more = tight.iter().find(|c| c.0 == TrayItem::More).expect("still said on a narrow row").1;
    assert_eq!(more.w, 10.5 + 17. + 9.5 + words(8) + 10., "without its branch where the row is short");
    let unnamed = chips_of(TraySpec { worktree: Some(TrayWorktree::default()), ..project }, 754.);
    assert_eq!(unnamed[2].1.w, 10.5 + 17. + 9.5 + words(8) + 10.);
}

#[test]
fn flex_shrink_gives_up_room_as_css_does() {
    // In proportion to each base: 30 px over a 100 and a 50.
    assert_eq!(flex_shrink(&[100., 50.], &[0., 0.], 120.), vec![80., 40.]);
    // One held at its least, the other gives the rest.
    assert_eq!(flex_shrink(&[100., 50.], &[95., 0.], 120.), vec![95., 25.]);
    // Room enough: nothing moves.
    assert_eq!(flex_shrink(&[100., 50.], &[0., 0.], 400.), vec![100., 50.]);
}

/// The tray of the split column's recording (`crop_v3_split.png`): «Locale», «Cadrega-3», a
/// worktree armed from `feat/native-composer-orchestra` and 98 notes.
fn split_tray() -> (ComposerSnapshot, TraySpec) {
    let mut s = snap("");
    s.stash = Some(stash_of(98));
    let worktree = Some(TrayWorktree { base: Some("feat/native-composer-orchestra".into()) });
    (s, TraySpec { projectless: false, project: Some("Cadrega-3".into()), machine: Some("Locale".into()), branch: Some("feat/native-composer-orchestra".into()), more: true, worktree })
}

#[test]
fn the_trays_chips_shrink_as_css_does_and_never_reach_the_stash() {
    let (s, armed) = split_tray();
    let rest = TraySpec { worktree: None, ..armed.clone() };
    let m = metrics();
    for spec in [&armed, &rest] {
        for placement in [Placement::Main, Placement::Floating] {
            for w in [1100., 754., 640., 560., 480., 420., 360., 300., 240., 180., 140.] {
                let cc = LayoutConstraints { placement, started: false, width: w, container_width: w, tray: Some(spec.clone()), ..LayoutConstraints::default() };
                let l = measure(&s, &cc, &m);
                let (tray, chips) = l.tray.clone().unwrap();
                let stash = chips.iter().find(|c| c.0 == TrayItem::Stash).expect("the stash's chip").1;
                assert!((right(stash) - (right(tray) - 6.)).abs() < 0.01, "{w}: the stash at the right end");
                let others: Vec<_> = chips.iter().filter(|c| c.0 != TrayItem::Stash).collect();
                assert!(others.iter().any(|c| c.0 == TrayItem::Project), "{w}: the project is always there");
                // In their order, whichever are left: where it runs, the project, «•••».
                let order: Vec<usize> = others.iter().map(|c| [TrayItem::Machine, TrayItem::Project, TrayItem::More].iter().position(|i| *i == c.0).unwrap()).collect();
                assert!(order.windows(2).all(|p| p[0] < p[1]), "{w}: {order:?}");
                // «•••» is the first to go, then where it runs.
                assert!(others.iter().any(|c| c.0 == TrayItem::More) <= others.iter().any(|c| c.0 == TrayItem::Machine), "{w}: «•••» never outlasts the Computer");
                assert_eq!(others[0].1.x, tray.x + 6.);
                for pair in others.windows(2) {
                    assert!((pair[1].1.x - right(pair[0].1) - 12.).abs() < 0.01, "{w}: 12 px apart");
                }
                for (item, r) in &others {
                    // «•••» at rest is its round button; every other chip keeps its icon.
                    let least = if *item == TrayItem::More && spec.worktree.is_none() { 31. } else { 10. + 10.5 + tray_icon(*item) };
                    assert!(r.w + 0.01 >= least, "{w}: never narrower than its icon");
                }
                let last = others.last().unwrap().1;
                assert!(others.len() == 1 || right(last) + 12. <= stash.x + 0.01, "{w} {placement:?}: {:?} reaches the stash at {}", others.last(), stash.x);
                // The project's «×» only where its chip still has the room, and never past it.
                let project = others.iter().find(|c| c.0 == TrayItem::Project).unwrap().1;
                if let Some(clear) = tray_project_clear(spec, project) {
                    assert!(clear.x >= project.x + 10.5 + 16. && right(clear) <= right(project), "{w}: {clear:?} in {project:?}");
                }
            }
        }
    }
    // Wide: each chip has its own width, the pill with its branch.
    let wide = measure(&s, &LayoutConstraints { started: false, tray: Some(armed.clone()), ..c(1100.) }, &m);
    let (_, chips) = wide.tray.unwrap();
    assert_eq!(chips[0].1.w, tray_chip_natural(TrayItem::Machine, "Locale", &m));
    assert_eq!(chips[1].1.w, tray_project_natural(&armed, &m));
    assert_eq!(chips[2].1.w, tray_chip_natural(TrayItem::More, "Worktree · feat/native-composer-orchestra", &m));
    // The split column: the pill lets its branch go first («Worktree» alone) and every chip
    // keeps its own width; narrower still, all three shrink, each in proportion to its own
    // width (CSS's `flex-shrink: 1`), and none is left out.
    let split = measure(&s, &LayoutConstraints { started: false, tray: Some(armed.clone()), ..c(560.) }, &m);
    let (_, chips) = split.tray.unwrap();
    assert_eq!(chips[2].1.w, tray_chip_natural(TrayItem::More, "Worktree", &m));
    assert_eq!(chips[1].1.w, tray_project_natural(&armed, &m));
    let narrow = measure(&s, &LayoutConstraints { started: false, tray: Some(armed.clone()), ..c(330.) }, &m);
    let (_, chips) = narrow.tray.unwrap();
    let naturals = [tray_chip_natural(TrayItem::Machine, "Locale", &m), tray_project_natural(&armed, &m), tray_chip_natural(TrayItem::More, "Worktree", &m)];
    let shrunk: Vec<f32> = chips
        .iter()
        .filter(|c| c.0 != TrayItem::Stash)
        .zip(naturals)
        .map(|((item, r), natural)| {
            assert!(r.w < natural, "{item:?} shrinks");
            (natural - r.w) / natural
        })
        .collect();
    assert_eq!(shrunk.len(), 3);
    assert!(shrunk.windows(2).all(|p| (p[0] - p[1]).abs() < 1e-4), "{shrunk:?}");
    // At rest «•••» keeps its round shape whatever the row does to the others.
    let narrow = measure(&s, &LayoutConstraints { started: false, tray: Some(rest), ..c(330.) }, &m);
    let (_, chips) = narrow.tray.unwrap();
    assert_eq!(chips.iter().find(|c| c.0 == TrayItem::More).map(|c| c.1.w), Some(31.));
}

#[test]
fn on_the_floating_card_the_chats_bands_float_over_it_and_its_title_row_opens_under_them() {
    let mut s = snap("");
    s.footer.running = true;
    let cc = LayoutConstraints {
        placement: Placement::Floating,
        width: 791.,
        container_width: 791.,
        above: Above { diff: Some(220.), ..Above::default() },
        ..LayoutConstraints::default()
    };
    let l = measure(&s, &cc, &metrics());
    let diff = l.bands.iter().find(|b| b.0 == Band::LiveDiff).unwrap().1;
    // `.live-diff-pill`: centred, 7 px over the composer, outside the card's ground.
    assert_eq!((diff.x, diff.y, diff.w, diff.h), ((791. - 220.) / 2., 0., 220., 36.));
    assert_eq!(l.ground_top(), l.card.y);
    assert_eq!(diff.y + diff.h + 7., l.card.y);
    assert!(!l.surface, "the card's ground is the floating card's");
    // The title row half open: as much room between the pill and the card, the pill where it was.
    let opened = measure(&s, &LayoutConstraints { float_gap: 26., ..cc.clone() }, &metrics());
    let diff2 = opened.bands.iter().find(|b| b.0 == Band::LiveDiff).unwrap().1;
    assert_eq!(diff2, diff);
    assert_eq!(opened.card.y, l.card.y + 26.);
    assert_eq!(opened.height, l.height + 26.);
    assert_eq!(opened.ground_top(), opened.card.y);
    // The gap is the floating card's alone.
    let column = measure(&s, &LayoutConstraints { placement: Placement::Main, float_gap: 26., ..cc.clone() }, &metrics());
    let main = measure(&s, &LayoutConstraints { placement: Placement::Main, ..cc.clone() }, &metrics());
    assert_eq!(column.card.y, main.card.y);
    // The composer's own bands (its queue) are in the card, as in `.fc-foot`.
    let mut queued = s.clone();
    queued.footer.rows = vec![serde_json::from_value(json!({"id": "a", "conversationId": "c1", "revision": 3, "state": "queued", "text": "dopo"})).unwrap()];
    let q = measure(&queued, &cc, &metrics());
    let queue = q.bands.iter().find(|b| b.0 == Band::Queue).unwrap().1;
    assert_eq!(q.ground_top(), queue.y);
    assert!(queue.y > diff.y + diff.h, "the pill still floats over the card");
}

// ── The steering queue's rows (SteeringQueue.tsx) ─────────────────────────────────────────

#[gpui::test]
fn a_queued_rows_buttons_follow_what_can_be_done_with_it_now(cx: &mut gpui::TestAppContext) {
    use super::render::{ComposerView, FooterFrame};
    use super::state::FooterSnapshot;
    let row = |id: &str, state: &str, text: &str, extra: serde_json::Value| -> cadrega_core_client::QueuedMessage {
        let mut r = json!({"id": id, "conversationId": "c1", "revision": 3, "state": state, "text": text});
        for (k, v) in extra.as_object().unwrap() {
            r[k] = v.clone();
        }
        serde_json::from_value(r).unwrap()
    };
    let queue = |running: bool, can_steer: bool, stop: Option<serde_json::Value>| {
        let mut s = voiced("");
        s.footer = FooterSnapshot {
            running,
            can_steer,
            run: running.then(|| "r1".to_string()),
            stop: stop.and_then(|v| serde_json::from_value(v).ok()),
            rows: vec![
                row("a", "queued", "primo messaggio", json!({})),
                row("b", "sending", "", json!({"sendingRevision": 3, "attachments": [{"id": "f", "name": "schema.png", "size": 9, "type": "image/png"}]})),
                row("c", "uncertain", "forse arrivato", json!({})),
            ],
            ..Default::default()
        };
        s
    };
    let admission = json!({"kind": "admission", "queueId": "b", "sendingRevision": 3});
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(chat_target(), Placement::Main, queue(false, false, Some(admission.clone())), Theme::flat_dark(), window, cx));
    let events = heard(cx, &view);
    cx.update(|window, cx| view.update(cx, |v, cx| {
        v.set_frame(FooterFrame { width: 760., container_width: 848., column_height: 900. }, cx);
        let l = v.measure_now(window, cx);
        assert_eq!(l.bands.iter().map(|(b, _)| *b).collect::<Vec<_>>(), vec![Band::Queue]);
    }));
    cx.run_until_parked();
    // The chat is idle: a queued row is sent as the next turn, edited, or removed.
    click(cx, "q-send-0");
    click(cx, "q-edit-0");
    click(cx, "q-remove-0");
    assert_eq!(events.borrow().as_slice(), ["send row a NextTurn", "edit row a", "remove row a"]);
    // A row being sent: only its own Stop, the admission as it was drawn.
    click(cx, "q-send-1");
    click(cx, "q-edit-1");
    click(cx, "q-remove-1");
    assert_eq!(events.borrow().len(), 3, "nothing else acts on a row on its way");
    click(cx, "q-stop-1");
    assert_eq!(events.borrow().last().map(String::as_str), Some("stop"));
    // Unconfirmed: sent again by its own button, never edited.
    click(cx, "q-edit-2");
    assert_eq!(events.borrow().len(), 4);
    click(cx, "q-send-2");
    assert_eq!(events.borrow().last().map(String::as_str), Some("send row c NextTurn"));
    // A turn runs that takes no message now: Steer waits; one that does: Steer goes.
    let before = events.borrow().len();
    cx.update(|_, cx| view.update(cx, |v, cx| v.set_snapshot(queue(true, false, None), cx)));
    cx.run_until_parked();
    click(cx, "q-send-0");
    assert_eq!(events.borrow().len(), before, "blocked while the running turn cannot be steered");
    cx.update(|_, cx| view.update(cx, |v, cx| v.set_snapshot(queue(true, true, None), cx)));
    cx.run_until_parked();
    click(cx, "q-send-0");
    assert_eq!(events.borrow().last().map(String::as_str), Some("send row a Steer r1"));
    // While one row is edited in the composer no other can be.
    cx.update(|_, cx| view.update(cx, |v, cx| {
        let mut s = queue(false, false, None);
        s.editing = Some(("a".into(), 3, Default::default()));
        v.set_snapshot(s, cx);
    }));
    cx.run_until_parked();
    let before = events.borrow().len();
    click(cx, "q-edit-0");
    assert_eq!(events.borrow().len(), before);
}


// ── Model picker pointer interaction, resize, and KeyTip geometry ──────────────────────────

#[test]
fn effort_slider_maps_pointer_x_across_discrete_levels() {
    use super::picker::effort_level_for_x;
    // 256 px wide slider starting at x = 12, 4 levels (indices 0..=3): usable travel is [24, 256].
    assert_eq!(effort_level_for_x(0., 12., 256., 4), 0);
    assert_eq!(effort_level_for_x(24., 12., 256., 4), 0);
    assert_eq!(effort_level_for_x(101., 12., 256., 4), 1);
    assert_eq!(effort_level_for_x(179., 12., 256., 4), 2);
    assert_eq!(effort_level_for_x(256., 12., 256., 4), 3);
    assert_eq!(effort_level_for_x(400., 12., 256., 4), 3);
}

#[gpui::test]
fn model_picker_effort_slider_clicks_drags_resizes_and_hides_empty_list(cx: &mut gpui::TestAppContext) {
    use super::picker::{MODEL_BASE, PickerCommit, PickerEvent, PickerState, PickerView};
    use super::picker::model::{ModelCommit, ModelStep};
    use std::cell::RefCell;
    use std::rc::Rc;

    let state = PickerState::Model(model_picker());
    let (view, cx) = cx.add_window_view(|_, _| PickerView::new(state, Theme::flat_dark()));
    let events: Rc<RefCell<Vec<PickerEvent>>> = Rc::new(RefCell::new(Vec::new()));
    let heard = events.clone();
    cx.update(|_, cx| {
        cx.subscribe(&view, move |_, event: &PickerEvent, _| {
            heard.borrow_mut().push(event.clone());
        })
        .detach();
    });
    cx.run_until_parked();

    // Opening with the pointer keeps keyboard focus rings off and does not mount an empty mp-list.
    cx.read(|cx| {
        let v = view.read(cx);
        assert!(!v.keyboard_focus, "mouse open must not draw a persistent focus ring on the heading");
        assert_eq!(v.state.preferred_height(280.), MODEL_BASE);
    });
    assert!(cx.debug_bounds("mp-list").is_none(), "Effort view must not render empty mp-list padding");

    // Clicking and dragging along mp-range updates effort and emits PickerCommit::Model live.
    let slider = cx.debug_bounds("mp-range").expect("mp-range rendered");
    let left_tick = gpui::point(slider.origin.x + gpui::px(14.), slider.center().y);
    let right_tick = gpui::point(slider.origin.x + slider.size.width - gpui::px(14.), slider.center().y);
    cx.simulate_mouse_down(left_tick, gpui::MouseButton::Left, gpui::Modifiers::none());
    cx.run_until_parked();
    cx.read(|cx| {
        let PickerState::Model(m) = &view.read(cx).state else { unreachable!() };
        assert_eq!(m.effort, 0, "mouse down on left edge selects first effort level");
    });
    assert!(
        events.borrow().iter().any(|e| matches!(e, PickerEvent::Commit(PickerCommit::Model(ModelCommit::Select(_))))),
        "slider click must commit the updated effort selection"
    );

    events.borrow_mut().clear();
    // Drag even slightly outside the slider vertically while holding left button.
    let outside_right = gpui::point(right_tick.x, slider.origin.y + slider.size.height + gpui::px(18.));
    cx.simulate_mouse_move(outside_right, Some(gpui::MouseButton::Left), gpui::Modifiers::none());
    cx.run_until_parked();
    cx.read(|cx| {
        let PickerState::Model(m) = &view.read(cx).state else { unreachable!() };
        assert_eq!(m.effort, m.levels.len() - 1, "dragging right selects the highest effort level even outside slider vertical bounds");
    });
    cx.simulate_mouse_up(outside_right, gpui::MouseButton::Left, gpui::Modifiers::none());
    cx.run_until_parked();
    cx.read(|cx| assert!(!view.read(cx).dragging_effort, "mouse up ends slider drag"));

    // Clicking mp-heading toggles Models view and emits PickerEvent::Resized so the popover grows.
    events.borrow_mut().clear();
    click(cx, "mp-heading");
    cx.read(|cx| {
        let v = view.read(cx);
        let PickerState::Model(m) = &v.state else { unreachable!() };
        assert!(matches!(m.step, ModelStep::Catalog));
        assert!(v.state.preferred_height(280.) > MODEL_BASE);
    });
    assert!(cx.debug_bounds("mp-list").is_some(), "Models view renders mp-list");
    assert!(events.borrow().contains(&PickerEvent::Resized), "clicking heading must emit PickerEvent::Resized");

    assert!(cx.debug_bounds("mp-islands").is_none());
    assert!(cx.debug_bounds("mp-lens").is_some() && cx.debug_bounds("mp-query").is_some());
    cx.update(|_, cx| view.update(cx, |v, cx| {
        v.state.handle_key(&key("astr"));
        cx.notify();
    }));
    cx.run_until_parked();
    click(cx, "mp-clear");
    cx.read(|cx| assert!(matches!(&view.read(cx).state, PickerState::Model(m) if m.step == ModelStep::Catalog && m.query.is_empty())));
    click(cx, "mp-toggle");
    cx.read(|cx| assert!(matches!(&view.read(cx).state, PickerState::Model(m) if m.step == ModelStep::Effort)));
    click(cx, "mp-heading");
    click(cx, "mp-row-2");
    cx.read(|cx| assert!(matches!(&view.read(cx).state, PickerState::Model(m) if !m.supports_speed())));
    cx.read(|cx| assert!(matches!(&view.read(cx).state, PickerState::Model(m) if m.step == ModelStep::Effort && m.selection.provider == Provider::Codex)));
    assert!(!events.borrow().contains(&PickerEvent::Close));
}

#[gpui::test]
fn key_tip_stays_horizontal_and_never_collapses_to_single_character_column(cx: &mut gpui::TestAppContext) {
    use gpui::{InteractiveElement, ParentElement, Styled};
    struct TipHost(gpui::AnyView);
    impl gpui::Render for TipHost {
        fn render(&mut self, _: &mut gpui::Window, _: &mut gpui::Context<Self>) -> impl gpui::IntoElement {
            gpui::div().size_full().flex().items_start().child(gpui::div().debug_selector(|| "key-tip-box".into()).child(self.0.clone()))
        }
    }
    let (_, cx) = cx.add_window_view(|_, cx| {
        let tip = super::render::key_tip("Gemini 4 Neon · Alto · Gemini 3".into(), "⌃⇧M", &Theme::flat_dark(), cx);
        TipHost(tip)
    });
    cx.run_until_parked();
    let b = cx.debug_bounds("key-tip-box").expect("key-tip rendered");
    let w = f32::from(b.size.width);
    let h = f32::from(b.size.height);
    assert!(w > 180. && h < 48., "KeyTip must render as a single horizontal bar, got {w}x{h}");
}

#[gpui::test]
fn orchestra_banner_renders_above_composer_and_emits_deliver_resume_and_stop_started(cx: &mut gpui::TestAppContext) {
    use super::above::{ChatFacts, OrchestraBannerFacts};
    use super::render::ComposerView;

    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(chat_target(), Placement::Main, snap(""), Theme::flat_dark(), window, cx));
    let events = heard(cx, &view);

    // Paused with active child + held unread answers -> shows «Ferma anche le chat» and «Consegna ora».
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            v.set_chat(
                ChatFacts {
                    orchestra_banner: Some(OrchestraBannerFacts {
                        paused: true,
                        held_count: 2,
                        reason: Some("paused".into()),
                        retry_at: None,
                        active_children: 1,
                        last_turn_id: Some("turn-9".into()),
                        running: false,
                    }),
                    ..Default::default()
                },
                cx,
            );
            let l = v.measure_now(window, cx);
            assert!(l.bands.iter().any(|(b, _)| *b == Band::OrchestraBanner));
        });
    });
    cx.run_until_parked();
    assert!(cx.debug_bounds("orchestra-banner").is_some());
    assert!(cx.debug_bounds("orchestra-banner-stop").is_some());
    assert!(cx.debug_bounds("orchestra-banner-deliver").is_some());
    assert!(cx.debug_bounds("orchestra-banner-resume").is_none());
    click(cx, "orchestra-banner-stop");
    click(cx, "orchestra-banner-deliver");
    assert_eq!(
        *events.borrow(),
        vec!["stop started turn-9".to_string(), "orchestra deliver turn-9".to_string()]
    );

    // Paused without held answers -> shows «Riprendi consegne».
    events.borrow_mut().clear();
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            v.set_chat(
                ChatFacts {
                    orchestra_banner: Some(OrchestraBannerFacts {
                        paused: true,
                        held_count: 0,
                        reason: None,
                        retry_at: None,
                        active_children: 0,
                        last_turn_id: Some("turn-9".into()),
                        running: false,
                    }),
                    ..Default::default()
                },
                cx,
            );
            v.measure_now(window, cx);
        });
    });
    cx.run_until_parked();
    assert!(cx.debug_bounds("orchestra-banner-resume").is_some());
    click(cx, "orchestra-banner-resume");
    assert_eq!(*events.borrow(), vec!["orchestra resume".to_string()]);
}

#[gpui::test]
fn antigravity_queue_row_emits_interrupt_and_send_with_expected_run_id_only_for_matching_target(cx: &mut gpui::TestAppContext) {
    use super::render::ComposerView;
    use cadrega_core_client::{Provider, QueuedMessage};

    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(chat_target(), Placement::Main, snap(""), Theme::flat_dark(), window, cx));
    let events = heard(cx, &view);

    let mut s = snap("");
    s.footer.running = true;
    s.footer.can_steer = false;
    s.footer.can_interrupt_and_send = true;
    s.footer.running_provider = Some(Provider::Antigravity);
    s.footer.running_provider_instance_id = Some("antigravity:acc1".into());
    s.footer.run = Some("run-42".into());
    s.footer.rows = vec![
        serde_json::from_value::<QueuedMessage>(serde_json::json!({
            "id": "q-same",
            "conversationId": "c1",
            "text": "Urgent follow-up",
            "state": "queued",
            "revision": 3,
            "selection": { "provider": "antigravity", "providerInstanceId": "antigravity:acc1", "model": "gemini-3", "effort": "", "fast": false }
        })).unwrap(),
        serde_json::from_value::<QueuedMessage>(serde_json::json!({
            "id": "q-other",
            "conversationId": "c1",
            "text": "Different provider",
            "state": "queued",
            "revision": 4,
            "selection": { "provider": "codex", "model": "gpt-5", "effort": "", "fast": false }
        })).unwrap(),
    ];

    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            v.set_snapshot(s, cx);
            v.measure_now(window, cx);
        });
    });
    cx.run_until_parked();
    click(cx, "q-send-0");
    click(cx, "q-send-1");
    assert_eq!(
        *events.borrow(),
        vec!["send row q-same InterruptAndSend run-42".to_string()],
        "matching Antigravity row emits InterruptAndSend with expectedRunId; mismatched provider row stays blocked"
    );
}

#[test]
fn model_picker_distinguishes_loading_from_loaded_empty_catalog_and_guides_to_providers() {
    let sel = selection(Provider::Codex, None, "", "");
    // Before catalog arrives: still loading.
    let loading = ModelPickerState::new(None, None, &sel, &PickerContext::default());
    assert!(loading.loading);
    assert_eq!(loading.heading().1, "Catalogo in caricamento…");

    // After catalog finishes with 0 CLI providers/models: never stuck loading forever.
    let empty: ModelCatalog = serde_json::from_value(serde_json::json!({
        "models": [],
        "errors": { "codex": "Catalogo Codex non disponibile." },
        "accounts": []
    }))
    .unwrap();
    let mut ready_empty = ModelPickerState::new(Some(&empty), None, &sel, &PickerContext::default());
    assert!(!ready_empty.loading);
    assert_eq!(ready_empty.heading().1, "Nessun provider pronto");
    // Clicking the heading opens Providers with «Gestisci provider» instead of an empty model list.
    ready_empty.toggle_models();
    assert_eq!(ready_empty.step, ModelStep::Catalog);
    assert!(ready_empty.rows.contains(&ModelRow::ManageProviders));
    let manage = ready_empty.rows.iter().position(|r| matches!(r, ModelRow::ManageProviders)).unwrap();
    assert_eq!(ready_empty.activate(manage), KeyOutcome::Commit(ModelCommit::Settings(CatalogPage::Providers)));
}

// ── The new chat's tray: its popovers ─────────────────────────────────────────────────────

use super::picker::tray::{self, BranchFoot, BranchMenuState, Branches, GitFacts, MachineMenuState, MachineRow, MoreMenuState, MoreRow, ProjectMenuState, ProjectRow, ProjectTarget, TrayCommit};

fn projects(n: usize) -> Vec<ProjectRow> {
    (0..n).map(|i| ProjectRow { cwd: format!("/work/p{i}"), name: format!("progetto-{i}"), place: "/work".into(), pinned: i < 2 }).collect()
}

/// A repository as the reference's: `main`, the branch checked out with 228 files not
/// committed, three of a feature, and `more` others.
fn repository(more: usize) -> Branches {
    let mut all: Vec<String> = ["main", "codex/founder-taxonomy-v7", "feat/ren-rodini", "feat/ren-testa-animata", "feat/ren-accensione-new"].map(str::to_string).into();
    all.extend((0..more).map(|i| format!("chore/ramo-{i}")));
    Branches { current: Some("codex/founder-taxonomy-v7".into()), all, dirty: 228 }
}

fn renteq(worktree: bool, more: usize) -> MoreMenuState {
    let mut m = MoreMenuState::new("Renteq".into(), "/w/Renteq".into(), worktree, None);
    m.git = GitFacts::Ready(repository(more));
    m
}

fn typed(state: &mut PickerState, words: &str) {
    for c in words.chars() {
        assert_eq!(state.handle_key(&PickerKey::Text(c.to_string())), KeyOutcome::Handled, "{c:?} is the search's");
    }
}

fn tray_choice(c: TrayCommit) -> KeyOutcome<PickerCommit> {
    KeyOutcome::Commit(PickerCommit::Tray(c))
}

/// A drawn thing's edges: left, top, right, bottom.
fn edges(b: gpui::Bounds<gpui::Pixels>) -> (f32, f32, f32, f32) {
    let (x, y) = (f32::from(b.origin.x), f32::from(b.origin.y));
    (x, y, x + f32::from(b.size.width), y + f32::from(b.size.height))
}

#[test]
fn lavora_in_lists_this_mac_and_the_computers_offered_and_switches_only_to_another() {
    let pin = cadrega_core_client::Pin::new(&"K".repeat(43)).unwrap();
    let rows = vec![MachineRow { pin: None, name: "Locale".into(), checked: true }, MachineRow { pin: Some(pin.clone()), name: "Mac-mini".into(), checked: false }];
    let mut state = PickerState::Machine(MachineMenuState::new(rows));
    assert_eq!(state.kind(), PopoverKind::Machine);
    assert_eq!(state.preferred_height(264.), 2. * 6. + 30. + 2. * 36.);
    let PickerState::Machine(m) = &state else { unreachable!() };
    assert_eq!(m.highlight, Some(0), "where it runs now");
    // ↵ on where it runs already changes nothing; ↓ ↵ switches.
    assert_eq!(state.handle_key(&key("enter")), KeyOutcome::Close);
    assert_eq!(state.handle_key(&key("down")), KeyOutcome::Handled);
    assert_eq!(state.handle_key(&key("enter")), tray_choice(TrayCommit::Machine(Some(pin.clone()))));
    assert!(PickerCommit::Tray(TrayCommit::Machine(None)).closes());
    // Typing filters the Computers; with none found there is nothing to choose.
    typed(&mut state, "mini");
    let PickerState::Machine(m) = &state else { unreachable!() };
    assert_eq!(m.rows().iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), ["Mac-mini"]);
    assert_eq!(state.handle_key(&key("enter")), tray_choice(TrayCommit::Machine(Some(pin))));
    typed(&mut state, "zz");
    assert_eq!(state.handle_key(&key("enter")), KeyOutcome::Handled);
    assert_eq!(state.handle_key(&PickerKey::Remove), KeyOutcome::Handled);
    let PickerState::Machine(m) = &state else { unreachable!() };
    assert_eq!(m.rows().len(), 2, "⌘⌫ empties the search");
    assert_eq!(state.handle_key(&key("esc")), KeyOutcome::Close);
    // Many Computers: the list scrolls inside its bounds.
    let many = (0..30).map(|i| MachineRow { pin: None, name: format!("Mac {i}"), checked: false }).collect();
    assert_eq!(MachineMenuState::new(many).height(), 2. * 6. + 30. + tray::MACHINES_MAX);
}

#[test]
fn cerca_progetti_filters_as_it_is_typed_walks_into_its_foot_and_chooses_with_enter() {
    let mut all = projects(40);
    all[3] = ProjectRow { cwd: "/work/p3".into(), name: "Renteq".into(), place: "~/Documents".into(), pinned: false };
    all[7].name = "renteq-cms".into();
    let mut state = PickerState::Project(ProjectMenuState::new(all, Some("/work/p3".into()), false, true));
    let project = |state: &PickerState| match state {
        PickerState::Project(p) => p.clone(),
        _ => unreachable!(),
    };
    let p = project(&state);
    assert_eq!(p.rows().len(), 40);
    assert_eq!(p.highlight, Some(3), "the project chosen is lit, and in sight as the list opens");
    assert_eq!(p.foot(), vec![ProjectTarget::New, ProjectTarget::Projectless]);
    // Bounded: forty projects are as tall as seven and a part of the eighth, under the search
    // and over a foot of two rows.
    assert_eq!(p.list_height(), tray::PROJECTS_MAX);
    assert_eq!(state.preferred_height(340.), 2. * 6. + 40. + 9. + 264. + 9. + 2. * 36.);
    assert!(tray::PROJECTS_MAX / tray::ROW > 7. && tray::PROJECTS_MAX / tray::ROW < 8.);
    // Typed: by name or by place, in any case; the first found is lit.
    typed(&mut state, "REN");
    let p = project(&state);
    assert_eq!((p.rows(), p.highlight), (vec![3, 7], Some(0)));
    assert_eq!(state.preferred_height(340.), 2. * 6. + 40. + 9. + 2. * 36. + 9. + 2. * 36., "as tall as what it lists");
    // ↓ walks the projects, then the foot, and comes round.
    let walk: Vec<_> = (0..4)
        .map(|_| {
            state.handle_key(&key("down"));
            let p = project(&state);
            p.targets()[p.highlight.unwrap()].clone()
        })
        .collect();
    assert_eq!(walk, vec![ProjectTarget::Row(7), ProjectTarget::New, ProjectTarget::Projectless, ProjectTarget::Row(3)]);
    assert_eq!(project(&state).highlighted_row(), Some(0));
    // ↵ on the project chosen already changes nothing; on another, it is chosen.
    assert_eq!(state.handle_key(&key("enter")), KeyOutcome::Close);
    state.handle_key(&key("down"));
    assert_eq!(state.handle_key(&key("enter")), tray_choice(TrayCommit::Project("/work/p7".into())));
    // The foot: a new project, or none.
    state.handle_key(&key("down"));
    assert_eq!(project(&state).highlighted_row(), None, "on the foot, nothing of the list is scrolled to");
    assert_eq!(state.handle_key(&key("enter")), tray_choice(TrayCommit::NewProject));
    state.handle_key(&key("down"));
    assert_eq!(state.handle_key(&key("enter")), tray_choice(TrayCommit::Projectless));
    for c in [TrayCommit::Project("/x".into()), TrayCommit::NewProject, TrayCommit::Projectless] {
        assert!(PickerCommit::Tray(c).closes());
    }
    // Nothing found: «Nessun progetto», one row tall; ↵ chooses nothing, and ↓ still reaches the foot.
    typed(&mut state, "zzz");
    let p = project(&state);
    assert!(p.rows().is_empty() && p.highlight.is_none());
    assert_eq!(p.list_height(), tray::ROW);
    assert_eq!(state.handle_key(&key("enter")), KeyOutcome::Handled);
    state.handle_key(&key("down"));
    assert_eq!(state.handle_key(&key("enter")), tray_choice(TrayCommit::NewProject));
    // ⌫ gives the projects back; Esc closes with nothing chosen.
    for _ in 0..3 {
        assert_eq!(state.handle_key(&PickerKey::Backspace), KeyOutcome::Handled);
    }
    assert_eq!(project(&state).rows(), vec![3, 7]);
    assert_eq!(state.handle_key(&key("esc")), KeyOutcome::Close);
    // Another Computer's page offers no folder of this Mac's; with no project now, «Lavora
    // senza progetto» is the one checked and choosing it changes nothing.
    let p = ProjectMenuState::new(projects(2), None, true, false);
    assert_eq!(p.foot(), vec![ProjectTarget::Projectless]);
    assert_eq!(p.choose(2), KeyOutcome::Close);
    assert_eq!(p.height(), 2. * 6. + 40. + 9. + 2. * 36. + 9. + 36.);
}

#[test]
fn impostazioni_aggiuntive_switches_the_worktree_in_place_and_says_when_the_folder_is_no_repository() {
    let mut state = PickerState::More(MoreMenuState::new("Renteq".into(), "/w/Renteq".into(), false, None));
    let more = |state: &PickerState| match state {
        PickerState::More(m) => m.clone(),
        _ => unreachable!(),
    };
    // Before Git answers there is nothing to press.
    assert!(!more(&state).usable() && more(&state).refusal().is_none());
    for k in ["down", "enter", "right"] {
        assert_eq!(state.handle_key(&key(k)), KeyOutcome::Handled);
    }
    assert!(!more(&state).worktree);
    let rest = state.preferred_height(304.);
    assert_eq!(rest, 2. * 6. + 30. + 2. * 36.);
    if let PickerState::More(m) = &mut state {
        m.git = GitFacts::Ready(repository(0));
    }
    assert_eq!(more(&state).branch(), Some("codex/founder-taxonomy-v7"), "the project's own branch");
    // ↓ to the switch, ↵: armed. The card stays, and says when the worktree is made.
    state.handle_key(&key("down"));
    assert_eq!(more(&state).focus, Some(MoreRow::Worktree));
    assert_eq!(state.handle_key(&key("enter")), tray_choice(TrayCommit::Worktree(true)));
    assert!(more(&state).worktree);
    assert!(!PickerCommit::Tray(TrayCommit::Worktree(true)).closes(), "the card stays open");
    assert_eq!(state.preferred_height(304.), rest + 19. + 3., "its hint under the switch");
    assert_eq!(MoreMenuState::WORKTREE_HINT, "Creato all'invio del primo messaggio");
    // The branch it starts from: the project's own until another is chosen.
    assert_eq!(more(&state).branch(), Some("codex/founder-taxonomy-v7"));
    if let PickerState::More(m) = &mut state {
        m.base = Some("main".into());
    }
    assert_eq!(more(&state).branch(), Some("main"));
    // Off again (the space bar too): the branch chosen for it goes with it.
    assert_eq!(state.handle_key(&key(" ")), tray_choice(TrayCommit::Worktree(false)));
    assert_eq!((more(&state).worktree, more(&state).base.clone(), more(&state).branch()), (false, None, Some("codex/founder-taxonomy-v7")));
    // ↓ to «Branch»: ↵ or → asks for its list, and the card stays.
    state.handle_key(&key("down"));
    assert_eq!(more(&state).focus, Some(MoreRow::Branch));
    assert_eq!(state.handle_key(&key("enter")), tray_choice(TrayCommit::Branches));
    assert_eq!(state.handle_key(&key("right")), tray_choice(TrayCommit::Branches));
    assert!(!PickerCommit::Tray(TrayCommit::Branches).closes());
    assert_eq!(state.handle_key(&key("x")), KeyOutcome::Handled, "a letter goes nowhere, never into the field");
    assert_eq!(state.handle_key(&key("esc")), KeyOutcome::Close);
    // A folder that is no repository: said in the rows' place, nothing to switch on.
    if let PickerState::More(m) = &mut state {
        m.git = GitFacts::NotGit;
    }
    assert_eq!(more(&state).refusal(), Some("Questa cartella non è un repository Git"));
    assert_eq!(state.handle_key(&key("down")), KeyOutcome::Handled);
    assert_eq!(state.handle_key(&key("enter")), KeyOutcome::Handled);
    if let PickerState::More(m) = &mut state {
        assert_eq!(m.toggle(), KeyOutcome::Handled);
        assert_eq!(m.branches(), KeyOutcome::Handled);
        assert!(!m.worktree);
        assert!(BranchMenuState::new(m).is_none(), "no list of branches without a repository");
    }
    assert_eq!(state.preferred_height(304.), 2. * 6. + 30. + 36.);
}

#[test]
fn the_branches_list_is_bounded_filters_and_switches_or_creates_with_no_worktree_armed() {
    let current = "codex/founder-taxonomy-v7";
    let mut state = PickerState::Branches(BranchMenuState::new(&renteq(false, 200)).unwrap());
    let branches = |state: &PickerState| match state {
        PickerState::Branches(b) => b.clone(),
        _ => unreachable!(),
    };
    let b = branches(&state);
    assert_eq!(state.kind(), PopoverKind::Branches);
    assert_eq!(b.search_words(), "Cerca nei rami di Renteq");
    assert_eq!(b.rows().len(), 205);
    // Two hundred branches: the list is seven rows tall, the card as tall as with eight.
    assert_eq!(b.list_height(), tray::BRANCHES_MAX);
    assert_eq!(state.preferred_height(352.), 2. * 6. + 40. + 30. + 248. + 9. + 36.);
    assert!(tray::BRANCHES_MAX / tray::ROW > 6.5 && tray::BRANCHES_MAX / tray::ROW < 8.);
    // The branch checked out: checked, lit as the list opens, with its uncommitted files.
    assert_eq!((b.checked(), b.highlight), (Some(current), Some(1)));
    assert_eq!(b.dirty_words(current).as_deref(), Some("Non confermati: 228 file"));
    assert_eq!(b.dirty_words("main"), None);
    assert_eq!((b.row_height(current), b.row_height("main")), (54., 36.));
    assert_eq!((b.foot(), b.foot_label().as_str()), (BranchFoot::NewBranch, "Crea il nuovo ramo ed eseguine il checkout…"));
    // Typed: the branches that hold it, in the core's order, the first lit.
    typed(&mut state, "REN-");
    let b = branches(&state);
    assert_eq!(b.rows(), ["feat/ren-rodini", "feat/ren-testa-animata", "feat/ren-accensione-new"]);
    assert_eq!(b.highlight, Some(0));
    assert_eq!(state.preferred_height(352.), 2. * 6. + 40. + 30. + 3. * 36. + 9. + 36.);
    // ↓ walks them and the foot; ↵ on a branch switches the project to it.
    state.handle_key(&key("down"));
    assert_eq!(state.handle_key(&key("enter")), tray_choice(TrayCommit::Checkout { branch: "feat/ren-testa-animata".into(), create: false }));
    assert!(!PickerCommit::Tray(TrayCommit::Checkout { branch: "x".into(), create: false }).closes(), "it stays until Git answers");
    // On its way: nothing else is chosen meanwhile.
    assert!(branches(&state).busy);
    for k in ["enter", "down", "x"] {
        assert_eq!(state.handle_key(&key(k)), KeyOutcome::Handled);
    }
    assert_eq!(branches(&state).query, "REN-");
    // Git refuses (changes a switch would overwrite): said in the card, which stays usable.
    if let PickerState::Branches(b) = &mut state {
        b.refused("Error: error: Your local changes to the following files would be overwritten by checkout:\n\tsrc/a.rs\nPlease commit your changes or stash them before you switch branches.");
    }
    let b = branches(&state);
    assert!(!b.busy);
    assert_eq!(b.error.as_deref(), Some("Your local changes to the following files would be overwritten by checkout: src/a.rs"));
    assert!(state.preferred_height(352.) > 2. * 6. + 40. + 30. + 3. * 36. + 9. + 36.);
    // Typing takes the refusal away. A name Git takes and no branch has: the foot offers to
    // create it, and with no branch found ↵ creates it and checks it out.
    state.handle_key(&PickerKey::Remove);
    assert_eq!(branches(&state).error, None);
    typed(&mut state, "feat/nuovo");
    let b = branches(&state);
    assert!(b.rows().is_empty());
    assert_eq!((b.foot(), b.foot_label().as_str()), (BranchFoot::Create("feat/nuovo".into()), "Crea «feat/nuovo» ed eseguine il checkout"));
    assert_eq!(b.highlight, b.foot_index());
    assert_eq!(b.list_height(), tray::ROW, "«Nessun ramo»");
    assert_eq!(state.handle_key(&key("enter")), tray_choice(TrayCommit::Checkout { branch: "feat/nuovo".into(), create: true }));
    // A name that exists is found, not offered again; one Git refuses is not offered at all.
    let mut state = PickerState::Branches(BranchMenuState::new(&renteq(false, 0)).unwrap());
    typed(&mut state, "main");
    assert_eq!((branches(&state).rows(), branches(&state).foot()), (vec!["main"], BranchFoot::NewBranch));
    assert_eq!(state.handle_key(&key("enter")), tray_choice(TrayCommit::Checkout { branch: "main".into(), create: false }));
    let mut state = PickerState::Branches(BranchMenuState::new(&renteq(false, 0)).unwrap());
    typed(&mut state, "a..b");
    assert_eq!(branches(&state).foot(), BranchFoot::NewBranch);
    assert_eq!(state.handle_key(&key("enter")), KeyOutcome::Handled, "nothing found, nothing to create");
    // The branch it is on already: nothing to switch, the list goes.
    let mut state = PickerState::Branches(BranchMenuState::new(&renteq(false, 0)).unwrap());
    assert_eq!(state.handle_key(&key("enter")), KeyOutcome::Close);
    // «Crea il nuovo ramo…»: the search line takes the new name. ↵ there never switches to a
    // branch that exists; Esc leaves the name first, then the list.
    state.handle_key(&key("end"));
    assert_eq!(branches(&state).highlight, branches(&state).foot_index());
    assert_eq!(state.handle_key(&key("enter")), KeyOutcome::Handled);
    let b = branches(&state);
    assert!(b.creating);
    assert_eq!(b.search_words(), "Nome del nuovo ramo…");
    assert_eq!(b.foot(), BranchFoot::Hint(BranchMenuState::NAME_HINT));
    assert_eq!(state.handle_key(&key("enter")), KeyOutcome::Handled);
    typed(&mut state, "main");
    assert_eq!(branches(&state).foot(), BranchFoot::Hint(BranchMenuState::NAME_TAKEN));
    assert_eq!(state.handle_key(&key("enter")), KeyOutcome::Handled, "never a switch to the branch of that name");
    state.handle_key(&PickerKey::Remove);
    typed(&mut state, "due parole");
    assert_eq!(branches(&state).foot(), BranchFoot::Hint(BranchMenuState::NAME_INVALID));
    assert_eq!(state.handle_key(&key("enter")), KeyOutcome::Handled);
    state.handle_key(&PickerKey::Remove);
    typed(&mut state, "fix/login");
    assert_eq!(branches(&state).foot(), BranchFoot::Create("fix/login".into()));
    assert_eq!(state.handle_key(&key("down")), KeyOutcome::Handled);
    assert_eq!(state.handle_key(&key("enter")), tray_choice(TrayCommit::Checkout { branch: "fix/login".into(), create: true }));
    if let PickerState::Branches(b) = &mut state {
        b.refused("fatal: a branch named 'fix/login' already exists");
    }
    assert_eq!(state.handle_key(&key("esc")), KeyOutcome::Handled);
    let b = branches(&state);
    assert!(!b.creating && b.query.is_empty() && b.rows().len() == 5);
    assert_eq!(state.handle_key(&key("esc")), KeyOutcome::Close);
}

#[test]
fn with_a_worktree_armed_a_branch_is_where_it_starts_from_and_never_a_checkout() {
    let current = "codex/founder-taxonomy-v7";
    let mut state = PickerState::Branches(BranchMenuState::new(&renteq(true, 60)).unwrap());
    let branches = |state: &PickerState| match state {
        PickerState::Branches(b) => b.clone(),
        _ => unreachable!(),
    };
    let b = branches(&state);
    // The project's own branch until another is chosen; its checkout is not what a choice
    // touches, so its uncommitted files are not said.
    assert_eq!((b.checked(), b.dirty_words(current), b.row_height(current)), (Some(current), None, 36.));
    assert_eq!((b.foot(), b.foot_index()), (BranchFoot::Hint("Ramo di partenza per il nuovo worktree"), None));
    assert_eq!(b.list_height(), tray::BRANCHES_MAX, "bounded here too");
    // Every row, and the foot's place: a base, never a checkout.
    for i in 0..=b.rows().len() {
        let mut each = b.clone();
        assert!(!matches!(each.activate(i), KeyOutcome::Commit(TrayCommit::Checkout { .. })), "row {i}");
        assert!(!each.busy);
    }
    typed(&mut state, "main");
    assert_eq!(state.handle_key(&key("enter")), tray_choice(TrayCommit::Base("main".into())));
    assert!(PickerCommit::Tray(TrayCommit::Base("main".into())).closes(), "the list goes, the card stays");
    assert_eq!(branches(&state).checked(), Some("main"));
    // A name no branch has: nothing is offered, nothing is created.
    state.handle_key(&PickerKey::Remove);
    typed(&mut state, "nuovo-ramo");
    assert_eq!(branches(&state).foot(), BranchFoot::Hint(BranchMenuState::BASE_HINT));
    assert_eq!(state.handle_key(&key("enter")), KeyOutcome::Handled);
    // The switch put off while the list is open: the list is the checkout's again.
    state.handle_key(&PickerKey::Remove);
    if let PickerState::Branches(b) = &mut state {
        b.sync(&renteq(false, 60));
        assert_eq!((b.foot(), b.checked(), b.base.clone()), (BranchFoot::NewBranch, Some(current), None));
        assert!(b.dirty_words(current).is_some());
        // Armed again while a new branch was being named: the name is let go.
        b.creating = true;
        b.sync(&renteq(true, 60));
        assert!(!b.creating && b.foot() == BranchFoot::Hint(BranchMenuState::BASE_HINT));
    }
}

#[test]
fn the_branches_card_stands_beside_impostazioni_aggiuntive_inside_the_window() {
    use crate::motion::Rect;
    let window = (1440., 900.);
    let card = Rect { x: 240., y: 500., w: 304., h: 114. };
    // On its right, its foot level with the card's.
    let (r, left) = tray::branches_place(card, 400., window);
    assert!(!left);
    assert_eq!((r.x, r.w, r.h), (card.x + card.w + tray::SIDE_GAP, tray::BRANCHES_WIDTH, 400.));
    assert_eq!(r.y + r.h, card.y + card.h);
    // No room on the right: on its left.
    let near = Rect { x: 1000., ..card };
    let (r, left) = tray::branches_place(near, 400., window);
    assert!(left);
    assert_eq!(r.x + r.w, near.x - tray::SIDE_GAP);
    // A card high in its window: held inside it, never above its top.
    let high = Rect { y: 40., ..card };
    let (r, _) = tray::branches_place(high, 400., window);
    assert_eq!(r.y, tray::SIDE_MARGIN);
    // A window too small for it whole: as tall and as wide as the window leaves.
    let (r, _) = tray::branches_place(Rect { x: 10., y: 120., w: 304., h: 114. }, 400., (360., 300.));
    assert!(r.x >= tray::SIDE_MARGIN && r.x + r.w <= 360. - tray::SIDE_MARGIN + 0.5 && r.y >= tray::SIDE_MARGIN && r.y + r.h <= 300. - tray::SIDE_MARGIN + 0.5, "{r:?}");
    // Its window's shadow room never lies over the card it stands beside.
    assert_eq!(tray::branches_pad(false)[0], tray::SIDE_GAP);
    assert_eq!(tray::branches_pad(true)[2], tray::SIDE_GAP);
    assert_eq!(tray::branches_pad(false)[2], crate::popover::CARD_PAD[2]);
}

#[gpui::test]
fn the_project_card_keeps_its_search_and_its_foot_in_place_while_its_list_scrolls(cx: &mut gpui::TestAppContext) {
    let state = PickerState::Project(ProjectMenuState::new(projects(40), Some("/work/p30".into()), false, true));
    let height = state.preferred_height(340.);
    let (view, cx) = cx.add_window_view(|_, _| PickerView::new(state, Theme::flat_dark()));
    cx.simulate_resize(gpui::size(gpui::px(340.), gpui::px(height)));
    cx.run_until_parked();
    let at = |cx: &mut gpui::VisualTestContext, selector: String| edges(cx.debug_bounds(Box::leak(selector.into_boxed_str())).unwrap_or_else(|| panic!("drawn")));
    let list = at(cx, "tp-list".into());
    assert!(list.3 - list.1 <= tray::PROJECTS_MAX + 0.5, "forty projects in {} px", list.3 - list.1);
    // The search over the list, the foot under it, all of it inside the card.
    let (search, new, none) = (at(cx, "tp-search".into()), at(cx, "tp-new".into()), at(cx, "tp-projectless".into()));
    assert!(search.3 <= list.1 + 0.5 && new.1 >= list.3 - 0.5 && none.1 >= new.3 - 0.5 && none.3 <= height + 0.5, "{search:?} {list:?} {new:?} {none:?}");
    // The project chosen is in sight as the list opens; the first rows are scrolled away.
    let chosen = at(cx, "tp-row-30".into());
    assert!(chosen.1 >= list.1 - 0.5 && chosen.3 <= list.3 + 0.5, "{chosen:?} in {list:?}");
    assert!(at(cx, "tp-row-0".into()).3 <= list.1 + 0.5);
    // The keyboard walks to the top: the first row comes into sight, the foot has not moved.
    cx.update(|_, cx| {
        view.update(cx, |v, cx| {
            assert_eq!(v.state.handle_key(&PickerKey::Home), KeyOutcome::Handled);
            cx.notify();
        })
    });
    cx.run_until_parked();
    let first = at(cx, "tp-row-0".into());
    assert!(first.1 >= list.1 - 0.5 && first.3 <= list.3 + 0.5, "{first:?} in {list:?}");
    assert_eq!((at(cx, "tp-new".into()), at(cx, "tp-projectless".into()), at(cx, "tp-search".into())), (new, none, search), "sticky");
    // The pointer lights a row; a press chooses it. The foot's rows are pressed the same.
    let events = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let seen = events.clone();
    cx.update(|_, cx| cx.subscribe(&view, move |_, e: &super::picker::PickerEvent, _| seen.borrow_mut().push(e.clone())).detach());
    let row = cx.debug_bounds("tp-row-2").unwrap().center();
    cx.simulate_mouse_move(row, None, Modifiers::default());
    cx.run_until_parked();
    cx.update(|_, cx| assert!(matches!(&view.read(cx).state, PickerState::Project(p) if p.highlight == Some(2))));
    cx.simulate_click(row, Modifiers::default());
    click(cx, "tp-new");
    click(cx, "tp-projectless");
    use super::picker::PickerEvent::Commit;
    assert_eq!(*events.borrow(), vec![Commit(PickerCommit::Tray(TrayCommit::Project("/work/p2".into()))), Commit(PickerCommit::Tray(TrayCommit::NewProject)), Commit(PickerCommit::Tray(TrayCommit::Projectless))]);
}

#[gpui::test]
fn the_branches_card_stays_compact_with_two_hundred_branches_and_says_what_git_refused_inside_it(cx: &mut gpui::TestAppContext) {
    let state = PickerState::Branches(BranchMenuState::new(&renteq(false, 200)).unwrap());
    let height = state.preferred_height(tray::BRANCHES_WIDTH);
    assert!(height <= 2. * 6. + 40. + 30. + tray::BRANCHES_MAX + 9. + 36. + 0.5);
    let (view, cx) = cx.add_window_view(|_, _| PickerView::new(state, Theme::flat_dark()));
    cx.simulate_resize(gpui::size(gpui::px(tray::BRANCHES_WIDTH), gpui::px(height)));
    cx.run_until_parked();
    let at = |cx: &mut gpui::VisualTestContext, selector: &'static str| edges(cx.debug_bounds(selector).unwrap_or_else(|| panic!("{selector} is drawn")));
    let list = at(cx, "tb-list");
    assert!(list.3 - list.1 <= tray::BRANCHES_MAX + 0.5, "two hundred branches in {} px", list.3 - list.1);
    let (search, foot) = (at(cx, "tb-search"), at(cx, "tb-foot"));
    assert!(search.3 <= list.1 + 0.5 && foot.1 >= list.3 - 0.5 && foot.3 <= height + 0.5, "{search:?} {list:?} {foot:?}");
    // The branch checked out: two lines (its uncommitted files), inside the list and the card.
    let (main, current) = (at(cx, "tb-row-0"), at(cx, "tb-row-1"));
    assert_eq!((main.3 - main.1, current.3 - current.1), (36., 54.));
    assert!(current.1 >= list.1 - 0.5 && current.3 <= list.3 + 0.5 && current.2 <= tray::BRANCHES_WIDTH - 6. + 0.5);
    // A press on a branch asks for the switch; what Git refuses is said over the foot, which
    // is still inside the card at the height the card now asks.
    let events = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let seen = events.clone();
    cx.update(|_, cx| cx.subscribe(&view, move |_, e: &super::picker::PickerEvent, _| seen.borrow_mut().push(e.clone())).detach());
    click(cx, "tb-row-0");
    assert_eq!(*events.borrow(), vec![super::picker::PickerEvent::Commit(PickerCommit::Tray(TrayCommit::Checkout { branch: "main".into(), create: false }))]);
    let taller = cx.update(|_, cx| {
        view.update(cx, |v, cx| {
            if let PickerState::Branches(b) = &mut v.state {
                b.refused("error: Your local changes to the following files would be overwritten by checkout:\n\tsrc/a.rs");
            }
            cx.notify();
            v.state.preferred_height(tray::BRANCHES_WIDTH)
        })
    });
    assert!(taller > height);
    cx.simulate_resize(gpui::size(gpui::px(tray::BRANCHES_WIDTH), gpui::px(taller)));
    cx.run_until_parked();
    let (error, foot, list) = (at(cx, "tb-error"), at(cx, "tb-foot"), at(cx, "tb-list"));
    assert!(error.1 >= list.3 - 0.5 && error.3 <= foot.1 + 0.5 && foot.3 <= taller + 0.5 && error.2 <= tray::BRANCHES_WIDTH, "{list:?} {error:?} {foot:?}");
    // With a worktree armed the foot only says what a choice means.
    cx.update(|_, cx| {
        view.update(cx, |v, cx| {
            if let PickerState::Branches(b) = &mut v.state {
                b.sync(&renteq(true, 200));
            }
            cx.notify();
        })
    });
    cx.run_until_parked();
    let hint = at(cx, "tb-hint");
    assert!(hint.3 <= taller + 0.5);
}

fn launcher_view<'a>(cx: &'a mut gpui::TestAppContext, spec: TraySpec) -> (gpui::Entity<super::render::ComposerView>, &'a mut gpui::VisualTestContext) {
    use super::render::{ComposerView, FooterFrame};
    use super::state::{ComposerComputer, ComposerPlace, ComposerTarget};
    let target = ComposerTarget { computer: ComposerComputer::Local, place: ComposerPlace::Launcher("new".into()) };
    let (view, cx) = cx.add_window_view(|window, cx| ComposerView::new(target, Placement::Main, voiced(""), Theme::flat_dark(), window, cx));
    cx.simulate_resize(gpui::size(gpui::px(1440.), gpui::px(900.)));
    cx.update(|_, cx| {
        view.update(cx, |v, cx| {
            v.set_frame(FooterFrame { width: 754., container_width: 900., column_height: 800. }, cx);
            v.tray = Some(spec);
            cx.notify();
        })
    });
    cx.run_until_parked();
    (view, cx)
}

#[test]
fn zero_provider_layout_centres_the_whole_launcher_and_reserves_the_editor() {
    use super::host::{footer_span, launcher_top};
    let mut empty = snap("");
    empty.catalog.as_mut().unwrap().models.clear();
    let populated = snap("");
    let m = metrics();
    for viewport in (240..=1440).step_by(8) {
        let w = viewport as f32;
        let width = footer_span(Placement::Main, true, w, w).1;
        let mut frame = LayoutConstraints { local_launcher: true, started: false, tray: Some(renteq_tray()), viewport: (w, 700.), column_height: 620., ..c(width) };
        let layout = measure(&empty, &frame, &m);
        let invite = layout.invitation.unwrap();
        assert_eq!(invite.height, invite.content_height);
        assert!(invite.height <= layout.tray.unwrap().0.y);
        let room = width - 24.;
        let art = invite.illustration;
        assert_eq!(art.w, room.min(300.));
        assert!((art.h - 164. * (art.w / 300.)).abs() < 0.001);
        assert_eq!(invite.subtitle.w, room.min(390.));
        assert_eq!(invite.subtitle.h, 42.);
        assert_eq!(invite.connect.h, 36.);
        if room >= 390. {
            assert_eq!((art.w, art.h, invite.title.h), (300., 164., 28.));
        }
        let mut bottom = 0.;
        for rect in [art, invite.title, invite.subtitle, invite.connect] {
            assert_eq!(rect.x + rect.w / 2., width / 2.);
            assert!(rect.x >= 0. && right(rect) <= width && rect.y >= bottom);
            bottom = rect.y + rect.h;
        }
        assert!(bottom <= invite.height);
        let top = launcher_top(frame.column_height, layout.height, frame.viewport);
        assert!(top >= 0. && top + layout.height <= frame.column_height);
        frame.column_height = 320.;
        let small = measure(&empty, &frame, &m);
        assert!(small.height <= 320. && small.editor.y + small.editor.h <= 320.);
        let normal = measure(&populated, &frame, &m);
        frame.local_launcher = false;
        assert_eq!(normal, measure(&populated, &frame, &m));
        assert!(measure(&empty, &frame, &m).invitation.is_none());
        frame.local_launcher = true;
        for placement in [Placement::Paired, Placement::Floating] {
            frame.placement = placement;
            assert!(measure(&empty, &frame, &m).invitation.is_none());
        }
    }
}

#[test]
fn zero_provider_assets_are_embedded_transparent_retina_pngs() {
    use crate::kit::Assets;
    use gpui::AssetSource as _;
    let dark = Theme::flat_dark();
    let light = Theme::new(&Appearance::default(), StyleDoc::flat(), Mode::Light);
    let listed = Assets.list("brands/").unwrap();
    for (theme, name) in [(&dark, "brands/no-provider-dark.png"), (&light, "brands/no-provider-light.png")] {
        let path = super::render::invitation_image(theme);
        assert_eq!(path, name);
        assert!(listed.iter().any(|entry| entry.as_ref() == path));
        let gpui::ImageSource::Resource(gpui::Resource::Embedded(key)) = gpui::ImageSource::from(path) else {
            panic!("GPUI should load {path} from the shell's assets");
        };
        let bytes = Assets.load(&key).unwrap().unwrap();
        assert_eq!(Assets.load(&format!("{key}?stroke=2")).unwrap().unwrap(), bytes);
        let image = image::load_from_memory_with_format(&bytes, image::ImageFormat::Png).unwrap().into_rgba8();
        assert_eq!(image.dimensions(), (600, 328));
        assert_eq!(image.get_pixel(0, 0)[3], 0);
        assert!(image.pixels().any(|p| p[3] == 255));
    }
}

#[gpui::test]
fn zero_provider_invitation_waits_for_catalog_and_preserves_the_typed_draft(cx: &mut gpui::TestAppContext) {
    use gpui::Focusable as _;
    let (view, cx) = launcher_view(cx, renteq_tray());
    let events = heard(cx, &view);
    let mut draft = snap("");
    draft.catalog = None;
    cx.update(|_, cx| view.update(cx, |v, cx| v.set_snapshot(draft.clone(), cx)));
    cx.run_until_parked();
    assert!(cx.debug_bounds("invite-connect").is_none());
    draft.catalog = Some(serde_json::from_value(json!({"models":[], "accounts":[], "errors":{}})).unwrap());
    cx.update(|window, cx| view.update(cx, |v, cx| {
        v.set_snapshot(draft, cx);
        v.editor().read(cx).focus_handle(cx).focus(window);
    }));
    cx.run_until_parked();
    cx.simulate_keystrokes("b o z z a");
    cx.run_until_parked();
    let art = cx.debug_bounds("invite-illustration").unwrap();
    assert_eq!(art.size, gpui::size(gpui::px(300.), gpui::px(164.)));
    for selector in ["invite-settings", "invite-codex", "invite-claude", "invite-antigravity"] {
        assert!(cx.debug_bounds(selector).is_none());
    }
    let old = cx.debug_bounds("invite-connect").unwrap().center();
    assert_eq!(old.x, art.center().x);
    click(cx, "invite-connect");
    assert_eq!(*events.borrow(), ["welcome all"]);
    cx.update(|_, cx| view.update(cx, |v, cx| {
        let text = v.editor().read(cx).text();
        assert_eq!(text, "bozza");
        v.set_snapshot(snap(text), cx);
    }));
    cx.run_until_parked();
    cx.read(|cx| {
        let v = view.read(cx);
        assert!(v.layout().unwrap().invitation.is_none());
        assert_eq!(v.editor().read(cx).text(), "bozza");
    });
    // GPUI retains old debug bounds. Check the live hit target at its former position.
    cx.simulate_click(old, Modifiers::default());
    cx.run_until_parked();
    assert_eq!(events.borrow().len(), 1, "the old button can no longer open Welcome");
}

fn renteq_tray() -> TraySpec {
    TraySpec { projectless: false, project: Some("Renteq".into()), machine: Some("Locale".into()), branch: Some("codex/founder-taxonomy-v7".into()), more: true, worktree: None }
}

#[gpui::test]
fn the_project_chips_cross_shows_under_the_pointer_and_goes_without_a_project_with_no_menu(cx: &mut gpui::TestAppContext) {
    let (view, cx) = launcher_view(cx, renteq_tray());
    let events = heard(cx, &view);
    assert!(cx.debug_bounds("tray-Project-clear").is_none(), "no «×» at rest");
    let chip = cx.debug_bounds("tray-Project").expect("the project's chip");
    let more = cx.debug_bounds("tray-More").expect("«•••»");
    // Under the pointer: the «×», in the chip's own room at its end. Nothing moved to make it.
    cx.simulate_mouse_move(chip.center(), None, Modifiers::default());
    cx.run_until_parked();
    let clear = cx.debug_bounds("tray-Project-clear").expect("the «×» under the pointer");
    assert_eq!((cx.debug_bounds("tray-Project").unwrap(), cx.debug_bounds("tray-More").unwrap()), (chip, more), "no chip moved");
    let (c, p, m) = (edges(clear), edges(chip), edges(more));
    assert_eq!((c.2 - c.0, c.3 - c.1), (20., 20.));
    assert!(c.0 >= p.0 + 10.5 + 16. && c.2 <= p.2 && c.1 >= p.1 && c.3 <= p.3, "{c:?} inside {p:?}");
    assert!(c.2 <= m.0, "never over «•••»");
    // A press on the chip itself asks for its menu; a press on the «×» does not: the chat goes
    // without a project, at once.
    cx.simulate_click(gpui::point(chip.origin.x + gpui::px(20.), chip.center().y), Modifiers::default());
    cx.run_until_parked();
    assert_eq!(events.borrow().as_slice(), ["tray Project"]);
    events.borrow_mut().clear();
    cx.simulate_mouse_move(clear.center(), None, Modifiers::default());
    cx.run_until_parked();
    cx.simulate_click(clear.center(), Modifiers::default());
    cx.run_until_parked();
    assert_eq!(events.borrow().as_slice(), ["choice Projectless"], "the project's menu is not asked for");
    cx.update(|_, cx| assert_eq!(view.read(cx).popover(), None));
    // With its menu open the «×» still clears, and the menu goes.
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            v.open_tray(PickerState::Project(ProjectMenuState::new(projects(3), Some("/work/p0".into()), false, true)), window, cx);
            assert_eq!(v.popover(), Some(PopoverKind::Project));
            v.clear_project(cx);
            assert_eq!(v.popover(), None);
        })
    });
    cx.run_until_parked();
    assert_eq!(events.borrow().as_slice(), ["choice Projectless", "choice Projectless"]);
    // No project: «Scegli progetto» has nothing to clear.
    events.borrow_mut().clear();
    cx.update(|_, cx| {
        view.update(cx, |v, cx| {
            v.tray = Some(TraySpec { machine: Some("Locale".into()), ..TraySpec::default() });
            v.clear_project(cx);
        })
    });
    cx.run_until_parked();
    assert!(events.borrow().is_empty());
}

#[gpui::test]
fn the_trays_popovers_have_the_keyboard_and_say_each_choice_to_the_window(cx: &mut gpui::TestAppContext) {
    let (view, cx) = launcher_view(cx, renteq_tray());
    let events = heard(cx, &view);
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            // «Cerca progetti», from the project's chip: bounded, whatever it lists.
            let chip = v.measure_now(window, cx).tray_chip(TrayItem::Project).unwrap();
            v.open_tray(PickerState::Project(ProjectMenuState::new(projects(40), Some("/work/p3".into()), false, true)), window, cx);
            assert_eq!(v.popover(), Some(PopoverKind::Project));
            let whole = v.popover_rect().unwrap();
            assert_eq!((whole.x, whole.w), (chip.x, 340.));
            assert!(whole.h <= 2. * 6. + 40. + 9. + tray::PROJECTS_MAX + 9. + 2. * 36. + 0.5, "{whole:?}");
            // What is typed is the search's, never the field's.
            for k in ["p", "r", "o", "g", "e", "t", "t", "o", "-", "7"] {
                assert_ne!(v.handle_key(&press(k), window, cx), KeyRoute::Ignored, "{k}");
            }
            assert_eq!(v.editor().read(cx).text(), "");
            assert!(matches!(v.picker(cx), Some(PickerState::Project(p)) if p.query == "progetto-7" && p.rows() == vec![7]));
            assert!(v.popover_rect().unwrap().h < whole.h, "as tall as what it lists");
            // ⌘V types the clipboard's first line into the search, not into the field; any
            // other ⌘ chord is still the window's.
            let cmd = |k: &str| Keystroke { modifiers: Modifiers { platform: true, ..Modifiers::default() }, key: k.into(), key_char: None };
            assert_eq!(v.handle_key(&cmd("backspace"), window, cx), KeyRoute::Handled);
            cx.write_to_clipboard(gpui::ClipboardItem::new_string("\n  progetto-7  \nseconda riga".into()));
            assert_eq!(v.handle_key(&cmd("v"), window, cx), KeyRoute::Handled);
            assert_eq!(v.editor().read(cx).text(), "");
            assert!(matches!(v.picker(cx), Some(PickerState::Project(p)) if p.query == "progetto-7" && p.rows() == vec![7]));
            assert_eq!(v.handle_key(&cmd("k"), window, cx), KeyRoute::Ignored);
            // ↵ chooses and the card goes.
            assert!(matches!(v.handle_key(&press("enter"), window, cx), KeyRoute::Commit(_)));
            assert_eq!(v.popover(), None);
            // Esc closes with nothing chosen; the chip that opened a card puts it away.
            v.open_tray(PickerState::Project(ProjectMenuState::new(projects(4), None, true, true)), window, cx);
            assert_eq!(v.handle_key(&press("escape"), window, cx), KeyRoute::Closed);
            v.open_tray(PickerState::Project(ProjectMenuState::new(projects(4), None, true, true)), window, cx);
            v.press_inside(chip.x + 4., chip.y + 4., cx);
            assert_eq!(v.popover(), Some(PopoverKind::Project), "its own chip's click is what closes it");
            v.tray_press(TrayItem::Project, window, cx);
            assert_eq!(v.popover(), None);
            // A press elsewhere on the composer closes it.
            v.open_tray(PickerState::Project(ProjectMenuState::new(projects(4), None, true, true)), window, cx);
            let field = v.measure_now(window, cx).rect(Control::Field).unwrap();
            v.press_inside(field.x + 4., field.y + 4., cx);
            assert_eq!(v.popover(), None);
            // «Lavora in», from its own chip.
            let pin = cadrega_core_client::Pin::new(&"K".repeat(43)).unwrap();
            let rows = vec![MachineRow { pin: None, name: "Locale".into(), checked: true }, MachineRow { pin: Some(pin), name: "Mac-mini".into(), checked: false }];
            v.open_tray(PickerState::Machine(MachineMenuState::new(rows)), window, cx);
            assert_eq!(v.popover(), Some(PopoverKind::Machine));
            let machine = v.measure_now(window, cx).tray_chip(TrayItem::Machine).unwrap();
            assert_eq!(v.popover_rect().unwrap().x, machine.x);
            v.handle_key(&press("down"), window, cx);
            v.handle_key(&press("enter"), window, cx);
            assert_eq!(v.popover(), None);
            // Nothing but the tray's own is opened this way.
            v.open_tray(PickerState::Context(ContextView::of(None)), window, cx);
            assert_eq!(v.popover(), None);
        })
    });
    cx.run_until_parked();
    assert_eq!(events.borrow().len(), 2, "{:?}", events.borrow());
    assert_eq!(events.borrow()[0], "choice Project(\"/work/p7\")");
    assert!(events.borrow()[1].starts_with("choice Machine(Some("), "{:?}", events.borrow());
}

#[gpui::test]
fn the_worktrees_switch_keeps_its_card_open_and_the_branches_list_opens_beside_it(cx: &mut gpui::TestAppContext) {
    use std::time::Duration;
    let (view, cx) = launcher_view(cx, renteq_tray());
    let events = heard(cx, &view);
    let open = |v: &mut super::render::ComposerView, worktree: bool, window: &mut gpui::Window, cx: &mut gpui::Context<super::render::ComposerView>| {
        v.open_tray(PickerState::More(MoreMenuState::new("Renteq".into(), "/w/Renteq".into(), worktree, None)), window, cx);
        v.tray_git("/w/Renteq", GitFacts::Ready(repository(200)), window, cx);
    };
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            v.open_tray(PickerState::More(MoreMenuState::new("Renteq".into(), "/w/Renteq".into(), false, None)), window, cx);
            assert_eq!(v.popover(), Some(PopoverKind::More));
            // Git has not answered: nothing to press. Another folder's answer is not this card's.
            v.handle_key(&press("down"), window, cx);
            v.handle_key(&press("enter"), window, cx);
            v.tray_git("/w/Altro", GitFacts::NotGit, window, cx);
            assert!(v.tray_more(cx).is_some_and(|m| m.git == GitFacts::Loading && !m.worktree));
            v.tray_git("/w/Renteq", GitFacts::Ready(repository(200)), window, cx);
            let rest = v.popover_rect().unwrap();
            assert_eq!(rest.w, 304.);
            // ↓ ↵: armed. The card stays where it is, taller by its hint.
            v.handle_key(&press("down"), window, cx);
            assert!(matches!(v.handle_key(&press("enter"), window, cx), KeyRoute::Commit(PickerCommit::Tray(TrayCommit::Worktree(true)))));
            assert_eq!(v.popover(), Some(PopoverKind::More));
            assert!(v.tray_more(cx).unwrap().worktree);
            let armed = v.popover_rect().unwrap();
            assert_eq!((armed.x, armed.w, armed.h), (rest.x, rest.w, rest.h + 22.));
            // ↓ ↵: the branches, beside the card, inside the window, bounded.
            v.handle_key(&press("down"), window, cx);
            v.handle_key(&press("enter"), window, cx);
            let side = v.side_rect().expect("the branches beside the card");
            assert!(v.tray_more(cx).unwrap().branches_open);
            assert!(side.x >= armed.x + armed.w + tray::SIDE_GAP - 0.5 || side.x + side.w + tray::SIDE_GAP <= armed.x + 0.5, "{side:?} beside {armed:?}");
            assert!(side.y >= tray::SIDE_MARGIN - 0.5 && side.y + side.h <= 900. - tray::SIDE_MARGIN + 0.5 && side.x + side.w <= 1440. - tray::SIDE_MARGIN + 0.5);
            assert_eq!((side.w, side.h), (tray::BRANCHES_WIDTH, 2. * 6. + 40. + 30. + tray::BRANCHES_MAX + 9. + 36.));
            assert!(v.popover_holds(side.x + 4., side.y + 4.) && v.popover_holds(armed.x + 4., armed.y + 4.) && !v.popover_holds(side.x + side.w + 40., side.y));
            // The keyboard is the list's now: what is typed filters it, and it is as tall as what it lists.
            for k in ["m", "a", "i", "n"] {
                assert_eq!(v.handle_key(&press(k), window, cx), KeyRoute::Handled);
            }
            assert_eq!(v.editor().read(cx).text(), "");
            assert!(matches!(v.side_picker(cx), Some(PickerState::Branches(b)) if b.rows() == vec!["main"] && b.worktree));
            assert!(v.side_rect().unwrap().h < side.h);
            // ↵: where the worktree starts from. The list goes, the card stays and names it.
            assert!(matches!(v.handle_key(&press("enter"), window, cx), KeyRoute::Commit(PickerCommit::Tray(TrayCommit::Base(_)))));
            assert!(v.side_rect().is_none());
            assert_eq!(v.popover(), Some(PopoverKind::More));
            let more = v.tray_more(cx).unwrap();
            assert_eq!((more.branch(), more.branches_open), (Some("main"), false));
            // Off: the keyboard is the card's again (↑ from «Branch» is the switch).
            v.handle_key(&press("up"), window, cx);
            assert!(matches!(v.handle_key(&press("enter"), window, cx), KeyRoute::Commit(PickerCommit::Tray(TrayCommit::Worktree(false)))));
            assert_eq!(v.popover_rect().unwrap().h, rest.h);
            // «•••» pressed again puts the card away.
            v.tray_press(TrayItem::More, window, cx);
            assert_eq!(v.popover(), None);
        })
    });
    cx.run_until_parked();
    assert_eq!(events.borrow().as_slice(), ["choice Worktree(true)", "choice Base(\"main\")", "choice Worktree(false)"], "armed, based, put off: never a checkout");
    events.borrow_mut().clear();
    // Not armed: a branch chosen is a switch of the project, asked of the window; the card and
    // its list stay until Git answers.
    cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            open(v, false, window, cx);
            v.handle_key(&press("up"), window, cx);
            v.handle_key(&press("enter"), window, cx);
            assert!(v.side_rect().is_some());
            // Esc closes the list alone; the card has the keyboard again.
            assert_eq!(v.handle_key(&press("escape"), window, cx), KeyRoute::Handled);
            assert!(v.side_rect().is_none() && v.popover() == Some(PopoverKind::More));
            v.handle_key(&press("enter"), window, cx);
            let whole = v.side_rect().unwrap();
            for k in ["r", "o", "d", "i", "n", "i"] {
                v.handle_key(&press(k), window, cx);
            }
            assert!(matches!(v.handle_key(&press("enter"), window, cx), KeyRoute::Commit(PickerCommit::Tray(TrayCommit::Checkout { create: false, .. }))));
            assert!(v.side_rect().is_some() && v.popover() == Some(PopoverKind::More), "open until Git answers");
            // Refused: said in the list, which grows for it and stays. Another project's refusal is not its.
            assert!(!v.tray_checkout_refused("/w/Altro", "no", window, cx));
            let before = v.side_rect().unwrap();
            assert!(v.tray_checkout_refused("/w/Renteq", "Error: Your local changes would be overwritten by checkout", window, cx));
            assert!(matches!(v.side_picker(cx), Some(PickerState::Branches(b)) if !b.busy && b.error.as_deref() == Some("Your local changes would be overwritten by checkout")));
            assert!(v.side_rect().unwrap().h > before.h && before.h < whole.h);
            // Done: the card and its list go. Another project's is not this card's.
            v.tray_switched("/w/Altro", cx);
            assert_eq!(v.popover(), Some(PopoverKind::More));
            v.tray_switched("/w/Renteq", cx);
            assert!(v.popover().is_none() && v.side_rect().is_none());
            // The list closed meanwhile: a refusal has nowhere to be said here (the window says it).
            open(v, false, window, cx);
            assert!(!v.tray_checkout_refused("/w/Renteq", "no", window, cx));
            // A folder that is no repository after all: the list goes, the card says why.
            v.handle_key(&press("up"), window, cx);
            v.handle_key(&press("enter"), window, cx);
            assert!(v.side_rect().is_some());
            v.tray_git("/w/Renteq", GitFacts::NotGit, window, cx);
            assert!(v.side_rect().is_none());
            assert!(v.tray_more(cx).is_some_and(|m| m.refusal().is_some()));
            v.close_popover(cx);
        })
    });
    cx.run_until_parked();
    assert_eq!(events.borrow().as_slice(), ["choice Checkout { branch: \"feat/ren-rodini\", create: false }"]);
    // The pointer resting on «Branch» opens its list by itself; only crossing it opens nothing.
    let wait = |cx: &mut gpui::VisualTestContext, ms: u64| {
        cx.executor().advance_clock(Duration::from_millis(ms));
        cx.run_until_parked();
    };
    let card = cx.update(|window, cx| {
        view.update(cx, |v, cx| {
            open(v, false, window, cx);
            v.picker_view().unwrap()
        })
    });
    cx.update(|_, cx| {
        card.update(cx, |p, cx| {
            p.branch_hover(true, cx);
            p.branch_hover(false, cx);
        })
    });
    wait(cx, 1000);
    cx.update(|_, cx| assert!(view.read(cx).side_rect().is_none(), "a pointer on its way to the switch"));
    cx.update(|_, cx| card.update(cx, |p, cx| p.branch_hover(true, cx)));
    wait(cx, tray::BRANCHES_DWELL_MS - 20);
    cx.update(|_, cx| assert!(view.read(cx).side_rect().is_none()));
    wait(cx, 40);
    cx.update(|_, cx| assert!(view.read(cx).side_rect().is_some(), "after it rests there"));
    // The card closed: its list goes with it.
    cx.update(|_, cx| {
        view.update(cx, |v, cx| {
            v.close_popover(cx);
            assert!(v.side_rect().is_none() && v.popover().is_none());
        })
    });
}

#[gpui::test]
fn the_permission_menu_wraps_a_long_description_inside_its_card(cx: &mut gpui::TestAppContext) {
    use super::picker::{estimated_lines, permission_row_height, permission_words_width, shaped_lines};
    // OpenCode's and Antigravity's «Accesso completo» says more than one line holds.
    let state = PermissionPickerState::new(&snap(""), Provider::Opencode);
    let long = state.rows.iter().position(|r| r.mode == PermissionMode::FullAccess).unwrap();
    assert_eq!(state.rows[long].description, "Accetta gli strumenti senza richieste di approvazione; le domande richiedono sempre una risposta");
    assert_eq!(labels::picker_permission_modes(Provider::Antigravity, None).len(), 0, "Antigravity lists what its runtime reports");
    // A row is 55 px on one line of description, 18.9 more for each line it wraps onto.
    for row in &state.rows[..long] {
        assert_eq!(permission_row_height(row.description, 600., &estimated_lines), 55., "{}", row.description);
    }
    assert_eq!(permission_row_height(state.rows[long].description, 600., &estimated_lines), 6. + 20.8 + 2. * 18.9 + 6.);
    assert!(permission_row_height(state.rows[long].description, 320., &estimated_lines) > permission_row_height(state.rows[long].description, 600., &estimated_lines), "narrower, more lines");
    assert_eq!((estimated_lines("", 100.), estimated_lines("una parola", 400.), estimated_lines("una parola", 40.)), (1, 1, 2));
    // Measured by the window, a row is as tall as the lines the window says.
    assert_eq!(permission_words_width(600.), 600. - 16. - 22. - 18. - 24. - 16. - 4.);
    assert_eq!(permission_row_height("x", 600., &|_, column| if column == permission_words_width(600.) { 3 } else { 9 }), 6. + 20.8 + 3. * 18.9 + 6.);
    let picker = PickerState::Permission(state.clone());
    let height = picker.preferred_height(600.);
    assert_eq!(height, 16. + 32. + 2. * 55. + (6. + 20.8 + 2. * 18.9 + 6.));
    // The menus whose descriptions fit a line are as tall as they were.
    assert_eq!(PickerState::Permission(PermissionPickerState::new(&snap(""), Provider::Claude)).preferred_height(600.), 16. + 32. + 4. * 55.);
    // Drawn: the card as tall as its words measured by the window that draws them (as the
    // composer opens it). The words wrap inside their column (never under the check, never past
    // the card), and every row ends inside the card.
    let theme = Theme::flat_dark();
    let (_, cx) = cx.add_window_view(|_, _| PickerView::new(picker.clone(), Theme::flat_dark()));
    let height = cx.update(|window, _| picker.height_with(600., &|text, column| shaped_lines(text, 14., column, theme.font, window)));
    assert!(height >= 16. + 32. + 2. * 55. + (6. + 20.8 + 2. * 18.9 + 6.), "{height}");
    cx.simulate_resize(gpui::size(gpui::px(600.), gpui::px(height)));
    cx.run_until_parked();
    let at = |cx: &mut gpui::VisualTestContext, selector: String| edges(cx.debug_bounds(Box::leak(selector.into_boxed_str())).expect("drawn"));
    let row = at(cx, format!("pm-row-{long}"));
    let words = at(cx, format!("pm-words-{long}"));
    assert!(row.2 <= 600. - 8. + 0.5 && row.3 <= height - 8. + 0.5, "{row:?} inside a card of {height}");
    assert!(words.2 <= row.2 - 11. - 16. - 12. + 0.5, "{words:?} stops before the check of {row:?}");
    assert!(words.3 - words.1 >= 20.8 + 2. * 18.9 - 0.5, "the description takes two lines: {words:?}");
    assert!(words.1 >= row.1 && words.3 <= row.3 + 0.5, "{words:?} inside {row:?}");
    for i in 0..state.rows.len() {
        let (row, words) = (at(cx, format!("pm-row-{i}")), at(cx, format!("pm-words-{i}")));
        assert!(row.3 <= height - 8. + 0.5 && words.2 <= row.2 - 39. + 0.5 && words.3 <= row.3 + 0.5, "row {i}: {words:?} in {row:?} of {height}");
    }
}

#[test]
fn vetro_pins_the_range_above_the_tray_or_the_started_chat_control() {
    for tray in [None, Some(renteq_tray())] {
        let started = tray.is_none();
        let l = measure(&snap("one\ntwo\nthree"), &LayoutConstraints { started, tray, ..c(760.) }, &metrics());
        let anchor = l.anchor(PopoverKind::Model).unwrap();
        let horizontal = if started { l.rect(Control::Model).unwrap() } else { l.card };
        let top = l.tray.as_ref().map_or(l.card.y, |(tray, _)| tray.y);
        for space in [270., 640.] {
            let bounds = crate::motion::Rect { x: -300., y: top - space, w: 1360., h: 1100. };
            for h in [110., 382., 167., 451., 110.] {
                let r = anchor.place(h, bounds);
                assert!((r.x + r.w/2. - horizontal.x - horizontal.w/2.).abs() < 0.01);
                assert_eq!(r.y + r.h, top - 8.);
                assert!(r.y >= bounds.y + 12.);
            }
        }
    }
}

#[gpui::test]
fn vetro_owns_editing_before_the_focused_editor_bindings(app: &mut gpui::TestAppContext) {
    use super::render::ComposerView;
    use gpui::Focusable as _;
    app.update(|cx| cx.bind_keys(super::editor::bindings()));
    let (view, cx) = app.add_window_view(|window, cx| {
        ComposerView::new(chat_target(), Placement::Main, snap("bozza"), Theme::flat_dark(), window, cx)
    });
    cx.run_until_parked();
    cx.update(|window, cx| view.update(cx, |v, cx| {
        v.editor().read(cx).focus_handle(cx).focus(window);
        v.toggle(PopoverKind::Model, window, cx);
    }));
    cx.run_until_parked();
    for (keys, query) in [
        ("o p u s", "opus"), ("left backspace", "ops"), ("delete", "op"),
        ("cmd-a x", "x"), ("cmd-a backspace", ""), ("a c cmd-backspace", ""), ("n e o n escape", ""),
    ] {
        cx.simulate_keystrokes(keys);
        cx.read(|cx| {
            let v = view.read(cx);
            let Some(PickerState::Model(m)) = v.picker(cx) else { panic!("closed after {keys}") };
            assert_eq!(m.query, query, "{keys}");
            assert_eq!(v.editor().read(cx).text(), "bozza");
        });
    }
    cx.simulate_keystrokes("escape cmd-right backspace");
    cx.read(|cx| {
        assert_eq!(view.read(cx).popover(), None);
        assert_eq!(view.read(cx).editor().read(cx).text(), "bozz");
    });
}

#[test]
fn vetro_search_crosses_providers_and_escapes_one_step_at_a_time() {
    let mut s = model_picker();
    assert_eq!(s.width(), 422.);
    s.handle_key(&key("/"));
    assert_eq!(s.width(), 422.);
    assert!(s.step == ModelStep::Catalog && s.query.is_empty());
    let first = s.focus;
    s.handle_key(&key("down"));
    assert_ne!(first, s.focus);
    s.handle_key(&key("up"));
    assert_eq!(first, s.focus);
    s.handle_key(&key("lvro cdx astra"));
    assert_eq!(s.rows.len(), 1);
    s.handle_key(&key("esc"));
    assert_eq!(s.step, ModelStep::Effort);
    assert!(s.query.is_empty());
    assert_eq!(s.handle_key(&key("esc")), KeyOutcome::Close);
    s.toggle_models();
    s.handle_key(&key("haiku"));
    assert!(matches!(s.rows[0], ModelRow::Model { index: 2, .. }));
    s.handle_key(&PickerKey::Remove);
    s.handle_key(&key("gpt-6"));
    assert!(matches!(s.handle_key(&key("enter")), KeyOutcome::Commit(ModelCommit::Select(ref m)) if m.provider == Provider::Codex && m.model == "gpt-6"));
    assert!(s.query.is_empty() && s.step == ModelStep::Effort);
    assert!(!s.supports_speed());
    assert_eq!(s.handle_key(&key("s")), KeyOutcome::Handled);
    assert!(!s.speed());
    assert_eq!(s.query, "s");
}

fn many_accounts() -> ModelPickerState {
    let mut c = catalog();
    for i in 0..14 {
        let mut m = c.models[0].clone();
        m.provider_instance_id = Some(format!("claude:{i}"));
        m.account_name = Some(format!("Team {i}"));
        c.models.push(m);
    }
    let mut s = ModelPickerState::new(Some(&c), None, &selection(Provider::Claude, Some("claude:7"), "opus-5.5", "high"), &PickerContext::default());
    s.toggle_models();
    s
}

#[gpui::test]
fn vetro_account_area_brand_and_back_do_not_commit_a_model(cx: &mut gpui::TestAppContext) {
    let s = many_accounts();
    let active = s.active().unwrap();
    assert_eq!(s.accounts[active].quota(), "—");
    let (view, cx) = cx.add_window_view(|_, _| PickerView::new(PickerState::Model(s), Theme::flat_dark()));
    cx.run_until_parked();
    let range = cx.debug_bounds("mp-range").unwrap();
    let list = cx.debug_bounds("mp-list").unwrap();
    assert_eq!(list.size, gpui::size(gpui::px(385.), gpui::px(6. * 43.)));
    assert_eq!(cx.debug_bounds("mp-row-0").unwrap().size.height, gpui::px(43.));
    click(cx, "mp-account-0");
    assert!(cx.debug_bounds("mp-back").unwrap().bottom() <= cx.debug_bounds("mp-list").unwrap().top());
    assert_eq!(range, cx.debug_bounds("mp-range").unwrap());
    cx.read(|cx| assert!(matches!(&view.read(cx).state, PickerState::Model(m)
        if m.active() == Some(active) && m.scope.is_some() && m.rows.len() == 15)));
    click(cx, "mp-back");
    cx.read(|cx| assert!(matches!(&view.read(cx).state, PickerState::Model(m) if m.scope.is_none() && m.focus == ModelFocus::Row(0))));
    click(cx, "mp-toggle");
    click(cx, "mp-brand");
    cx.read(|cx| assert!(matches!(&view.read(cx).state, PickerState::Model(m) if m.scope.is_some() && m.active() == Some(active))));
    click(cx, "mp-row-1");
    cx.read(|cx| assert!(matches!(&view.read(cx).state, PickerState::Model(m)
        if m.step == ModelStep::Effort && m.active() != Some(active) && m.selection.model == "opus-5.5")));
}

#[gpui::test]
fn vetro_scroll_follows_the_keyboard_and_a_new_search(cx: &mut gpui::TestAppContext) {
    let mut s = many_accounts();
    s.open_accounts(0);
    let (view, cx) = cx.add_window_view(|_, _| PickerView::new(PickerState::Model(s), Theme::flat_dark()));
    cx.simulate_resize(gpui::size(gpui::px(320.), gpui::px(306.)));
    cx.run_until_parked();
    let list = cx.debug_bounds("mp-list").unwrap();
    let range = cx.debug_bounds("mp-range").unwrap();
    for (key, selector) in [(PickerKey::PageDown, "mp-row-5"), (PickerKey::End, "mp-row-14"), (key("team 1"), "mp-row-0")] {
        cx.update(|_, cx| view.update(cx, |v, cx| {
            assert_eq!(v.state.handle_key(&key), KeyOutcome::Handled);
            cx.notify();
        }));
        cx.run_until_parked();
        let row = cx.debug_bounds(selector).unwrap();
        assert!(list.top() <= row.top() && row.bottom() <= list.bottom(), "{selector} {row:?} in {list:?}");
        assert_eq!(range, cx.debug_bounds("mp-range").unwrap());
    }
}

#[gpui::test]
fn vetro_scrolled_account_filter_and_clear_keep_rows_aligned(cx: &mut gpui::TestAppContext) {
    use gpui::{ScrollDelta, ScrollWheelEvent, TouchPhase, point, px, size};
    let mut s = many_accounts();
    s.open_accounts(0);
    let (view, cx) = cx.add_window_view(|_, _| PickerView::new(PickerState::Model(s), Theme::flat_dark()));
    cx.simulate_resize(size(px(320.), px(345.)));
    cx.run_until_parked();
    let range = cx.debug_bounds("mp-range").unwrap();
    let list = cx.debug_bounds("mp-list").unwrap();
    cx.simulate_mouse_move(list.center(), None, Modifiers::default());
    for dy in [-64., -211., 26., -440.] {
        cx.simulate_event(ScrollWheelEvent { position: list.center(),
            delta: ScrollDelta::Pixels(point(px(0.), px(dy))), modifiers: Default::default(), touch_phase: TouchPhase::Moved });
        cx.run_until_parked();
        let last = cx.debug_bounds("mp-row-14").unwrap();
        assert_eq!(cx.debug_bounds("mp-row-13").unwrap().bottom(), last.top());
        assert_eq!(cx.debug_bounds("mp-range").unwrap(), range);
    }
    assert_eq!(cx.debug_bounds("mp-row-14").unwrap().bottom(), list.bottom());
    cx.update(|_, cx| view.update(cx, |v, cx| {
        v.state.handle_key(&key("nessuna corrispondenza"));
        cx.notify();
    }));
    cx.run_until_parked();
    cx.read(|cx| assert!(matches!(&view.read(cx).state, PickerState::Model(m) if m.rows.is_empty())));
    assert_eq!(cx.debug_bounds("mp-list").unwrap().size.height, px(43.));
    assert!(cx.debug_bounds("mp-clear").unwrap().size.width >= px(32.));
    click(cx, "mp-clear");
    cx.read(|cx| assert!(matches!(&view.read(cx).state, PickerState::Model(m)
        if m.query.is_empty() && m.cursor == 0 && m.scope.is_some() && m.focused_row() == Some(0))));
    assert_eq!(cx.debug_bounds("mp-row-0").unwrap().top(), list.top());
    assert_eq!(cx.debug_bounds("mp-range").unwrap(), range);
}

#[gpui::test]
fn vetro_close_search_stays_put_and_returns_to_effort_even_from_a_filtered_account(cx: &mut gpui::TestAppContext) {
    use super::picker::PickerEvent;
    use gpui::{px, size};
    let mut state = many_accounts();
    state.open_accounts(0);
    let selection = state.selection.clone();
    let effort = state.effort;
    let (view, cx) = cx.add_window_view(|_, _| PickerView::new(PickerState::Model(state), Theme::flat_dark()));
    cx.simulate_resize(size(px(276.), px(418.)));
    cx.run_until_parked();
    let toggle = cx.debug_bounds("mp-toggle").unwrap();
    let query = cx.debug_bounds("mp-query").unwrap();
    let range = cx.debug_bounds("mp-range").unwrap();
    assert!(toggle.left() >= query.right() && toggle.right() <= cx.debug_bounds("mp-speed").unwrap().left());
    assert!(toggle.size.width >= px(32.) && toggle.size.height >= px(32.));
    let events = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let heard = events.clone();
    cx.update(|_, cx| {
        cx.subscribe(&view, move |_, event: &PickerEvent, _| heard.borrow_mut().push(event.clone())).detach();
        view.update(cx, |v, cx| {
            v.state.handle_key(&key("nessuna corrispondenza"));
            v.state.handle_key(&PickerKey::SelectAll);
            cx.notify();
        });
    });
    cx.run_until_parked();
    assert_eq!(cx.debug_bounds("mp-query").unwrap(), query);
    assert_eq!(cx.debug_bounds("mp-toggle").unwrap(), toggle);
    assert!(cx.debug_bounds("mp-clear").unwrap().right() <= query.left());
    let card = cx.debug_bounds("mp-catalog").unwrap();
    assert_eq!(card.top(), cx.debug_bounds("mp-back").unwrap().top());
    assert_eq!(card.bottom(), cx.debug_bounds("mp-list").unwrap().bottom());
    click(cx, "mp-toggle");
    assert_eq!(*events.borrow(), vec![PickerEvent::Resized]);
    assert!(cx.debug_bounds("mp-heading").is_some());
    assert_eq!(cx.debug_bounds("mp-range").unwrap(), range);
    cx.read(|cx| {
        let PickerState::Model(m) = &view.read(cx).state else { unreachable!() };
        assert_eq!(m.selection, selection);
        assert_eq!(m.effort, effort);
        assert_eq!(m.step, ModelStep::Effort);
        assert!(m.query.is_empty() && m.cursor == 0 && !m.selected_all && m.scope.is_none() && !m.others);
    });
    click(cx, "mp-heading");
    cx.read(|cx| assert!(matches!(&view.read(cx).state, PickerState::Model(m)
        if m.step == ModelStep::Catalog && m.scope.is_none() && m.query.is_empty())));
    assert_eq!(cx.debug_bounds("mp-toggle").unwrap(), toggle);
    click(cx, "mp-toggle");
    cx.read(|cx| assert!(matches!(&view.read(cx).state, PickerState::Model(m)
        if m.step == ModelStep::Effort && m.selection == selection && m.effort == effort)));
}

#[gpui::test]
fn vetro_keyboard_routes_search_editing_and_account_scope(cx: &mut gpui::TestAppContext) {
    use gpui::AppContext as _;
    let mut s = many_accounts();
    s.toggle_models();
    let view = cx.update(|cx| cx.new(|_| PickerView::new(PickerState::Model(s), Theme::flat_dark())));
    let mut picker = super::picker::ComposerPopovers { open: Some(super::picker::OpenPicker {
        kind: PopoverKind::Model, handle: None, view, rect: Default::default(), _subscription: None,
    }), ..Default::default() };
    cx.update(|cx| {
        let state = |picker: &super::picker::ComposerPopovers, cx: &gpui::App| {
            let Some(PickerState::Model(m)) = picker.state(cx) else { panic!("picker lost focus") };
            (m.query.clone(), m.scope.is_some(), m.focused_row(), m.step.clone())
        };
        let press = |picker: &mut super::picker::ComposerPopovers, key: &str, cx: &mut gpui::App| {
            let k = Keystroke { key: key.trim_start_matches("alt-").into(),
                key_char: (key.chars().count() == 1).then(|| key.to_string()),
                modifiers: Modifiers { alt: key.starts_with("alt-"), ..Default::default() } };
            assert_eq!(picker.handle_key(&k, cx), KeyRoute::Handled, "{key}");
        };
        for key in ["s", "backspace", "right"] { press(&mut picker, key, cx); }
        assert!(state(&picker, cx).1);
        press(&mut picker, "left", cx);
        assert!(!state(&picker, cx).1);
        for key in ["o", "p", "s", "left", "u", "right", "alt-right", "t", "e"] { press(&mut picker, key, cx); }
        assert_eq!(state(&picker, cx), ("te".into(), true, Some(0), ModelStep::Catalog));
        press(&mut picker, "alt-left", cx);
        assert_eq!(state(&picker, cx), ("opus".into(), false, Some(0), ModelStep::Catalog));
        for key in ["alt-right", "x", "escape"] { press(&mut picker, key, cx); }
        assert_eq!(state(&picker, cx), ("opus".into(), false, Some(0), ModelStep::Catalog));
        press(&mut picker, "escape", cx);
        assert_eq!(state(&picker, cx).3, ModelStep::Effort);
    });
}

#[gpui::test]
fn vetro_geometry_and_outside_click_in_light_and_dark(cx: &mut gpui::TestAppContext) {
    use super::picker::PickerEvent;
    use gpui::px;
    for (style, mode, blur) in [("flat", Mode::Dark, false), ("fume", Mode::Light, true), ("flat", Mode::Light, false), ("fume", Mode::Dark, true)] {
        let mut appearance = Appearance::default();
        appearance.menus.enabled = blur;
        let theme = Theme::new(&appearance, &StyleDoc::certified_one(style).unwrap(), mode);
        assert_eq!(theme.glass.menus.is_some(), blur);
        let paper = super::picker::vetro_paper(&theme);
        assert_eq!(paper.a, if !blur { 1. } else if mode == Mode::Light { 0.84 } else { 0.76 });
        assert!(contrast(theme.text, theme.bg.blend(paper)) > 4.5);
        let state = PickerState::Model(many_accounts());
        let h = state.preferred_height(276.);
        let (view, cx) = cx.add_window_view(|_, _| PickerView::new(state, theme));
        let closed = std::rc::Rc::new(std::cell::Cell::new(false));
        let watch = closed.clone();
        cx.update(|_, cx| cx.subscribe(&view, move |_, event: &PickerEvent, _| {
            if matches!(event, PickerEvent::Close) { watch.set(true); }
        }).detach());
        cx.simulate_resize(gpui::size(px(276.), px(h)));
        cx.run_until_parked();
        let range = cx.debug_bounds("mp-range").unwrap();
        let list = cx.debug_bounds("mp-list").unwrap();
        let query = cx.debug_bounds("mp-query").unwrap();
        assert_eq!(range.size.width, px(276.));
        assert_eq!(range.bottom(), px(h));
        assert!(list.top() >= px(0.) && list.bottom() < query.top() && query.bottom() < range.top(), "{list:?}, {query:?}");
        assert!(list.left() >= range.left() && list.right() <= range.right(), "{list:?}");
        assert!(cx.debug_bounds("mp-speed").unwrap().right() <= range.right());
        click(cx, "mp-speed");
        assert!(!closed.get());
        cx.read(|cx| assert!(matches!(&view.read(cx).state, PickerState::Model(m) if m.speed())));
        cx.simulate_click(gpui::point(px(2.), list.bottom() + px(6.)), Modifiers::default());
        cx.run_until_parked();
        assert!(closed.get());
    }
}

#[test]
fn main_and_side_cards_share_the_same_bottom_and_goal_placeholder_respects_plan() {
    use cadrega_core_client::composer::TurnMode;
    for text in ["", "one\ntwo"] {
        let mut s = snap(text);
        s.draft.modes = vec![TurnMode::Goal];
        for (placement, width) in [(Placement::Main, 820.), (Placement::Side, 390.)] {
            let frame = LayoutConstraints { placement, started: true, ..c(width) };
            assert_eq!(placeholder_text(&s, &frame), cadrega_i18n::t("composer.goal.placeholder"));
            let l = measure(&s, &frame, &metrics());
            assert_eq!(l.height - l.card.y - l.card.h, 18.);
        }
        s.draft.modes.push(TurnMode::Plan);
        assert_ne!(placeholder_text(&s, &c(820.)), cadrega_i18n::t("composer.goal.placeholder"));
    }
}

#[gpui::test]
fn goal_band_controls_and_editing_are_independent_of_the_draft(app: &mut gpui::TestAppContext) {
    use super::{above::ChatFacts, render::ComposerView};
    app.update(|cx| cx.bind_keys(super::editor::bindings()));
    let (view, cx) = app.add_window_view(|window, cx| ComposerView::new(chat_target(), Placement::Main, snap("draft"), Theme::flat_dark(), window, cx));
    let events = heard(cx, &view);
    let set = |cx: &mut gpui::VisualTestContext, status: &str| {
        let row = serde_json::from_value(json!({"id":"c","title":"C","cwd":"","provider":"demo","state":"idle","updatedAt":1000,
            "goal":{"status":status,"objective":"Ship","createdAt":1000,"updatedAt":2000,"timeUsedSeconds":42}})).unwrap();
        cx.update(|window, cx| view.update(cx, |v, cx| {
            v.set_chat(ChatFacts::of(&row, &[], true), cx);
            let l = v.measure_now(window, cx);
            assert_eq!(l.bands.iter().any(|(b, _)| *b == Band::Goal), status != "complete");
            if status != "complete" {
                let r = l.bands.iter().find(|(b, _)| *b == Band::Goal).unwrap().1;
                assert_eq!(r.y + r.h, l.card.y);
            }
        }));
        cx.run_until_parked();
    };
    set(cx, "active");
    click(cx, "goal-pause");
    set(cx, "paused");
    click(cx, "goal-resume");
    click(cx, "goal-edit");
    click(cx, "goal-cancel");
    click(cx, "goal-edit");
    cx.simulate_keystrokes("cmd-right x cmd-enter");
    cx.run_until_parked();
    click(cx, "goal-edit");
    cx.simulate_keystrokes("escape");
    cx.run_until_parked();
    click(cx, "goal-edit");
    click(cx, "goal-save");
    click(cx, "goal-delete");
    assert_eq!(&*events.borrow(), &["pause true", "pause false", "edit Shipx", "edit Ship", "clear"]);
    set(cx, "complete");
    cx.read(|cx| assert!(view.read(cx).chat().goal.is_none()));
}

#[test]
fn both_modes_fit_after_the_model_before_send() {
    use cadrega_core_client::composer::TurnMode;
    for text in ["hello", "one\ntwo"] {
        let mut s = snap(text);
        s.draft.modes = vec![TurnMode::Plan, TurnMode::Goal];
        for width in [320., 400., 539., 540., 650., 900.] {
            let layout = measure(&s, &c(width), &metrics());
            let mut end = 0.;
            for control in [Control::Model, Control::Plan, Control::Goal, Control::Mic, Control::Send] {
                let r = layout.rect(control).unwrap();
                if control.mode().is_some() {
                    assert!(r.x >= end + 5.);
                    assert_eq!(r.h, 30.);
                }
                assert!(r.x >= end - 0.1, "{width} {control:?}");
                end = r.x + r.w;
            }
            assert!(end <= width, "{width} {end}");
        }
    }
}

#[test]
fn command_picker_filters_localized_modes_and_routes_editor_typing() {
    use super::picker::commands::{Choice, Commands};
    let mut picker = Commands {
        all: std::rc::Rc::new(serde_json::from_value(json!([
            {"id":"plan","mode":"plan","title":"Plan","kind":"mode","description":"","command":"/plan"},
            {"id":"goal","mode":"goal","title":"Goal","kind":"mode","description":"","command":"/goal"},
            {"id":"compact","title":"compact","kind":"native","description":"","command":"/compact"}
        ])).unwrap()),
        provider: "Claude".into(),
        modes: vec![],
        context: ContextView::of(None),
        query: String::new(),
        slash: true,
        highlight: 0,
        loading: false,
    };
    assert_eq!(picker.handle(&PickerKey::Text("p".into())), KeyOutcome::Ignored);
    assert_eq!(picker.handle(&PickerKey::Up), KeyOutcome::Handled);
    assert!(matches!(picker.handle(&PickerKey::Enter), KeyOutcome::Commit(Choice::Command(c,_)) if c.id == "compact"));
    picker.highlight = 0;
    for (q,id) in [("pla","plan"), ("ob","goal"), ("go","goal"), ("comp","compact")] {
        picker.query = q.into();
        assert_eq!(picker.height(), 49.);
        assert!(matches!(picker.handle(&PickerKey::Tab), KeyOutcome::Commit(Choice::Command(c,_)) if c.id == id));
    }
    picker.slash = false;
    picker.query.clear();
    picker.handle(&PickerKey::Text("allega".into()));
    assert_eq!(picker.handle(&PickerKey::Enter), KeyOutcome::Commit(Choice::Attach));
    assert_eq!(picker.handle(&PickerKey::Escape), KeyOutcome::Close);
}

#[gpui::test]
fn command_picker_uses_the_real_editor_without_submitting(app: &mut gpui::TestAppContext) {
    use super::render::ComposerView;
    use gpui::Focusable as _;
    app.update(|cx| cx.bind_keys(super::editor::bindings()));
    let (view, cx) = app.add_window_view(|window, cx| {
        ComposerView::new(chat_target(), Placement::Main, snap(""), Theme::flat_dark(), window, cx)
    });
    let events = heard(cx, &view);
    cx.run_until_parked();
    cx.update(|window, cx| view.update(cx, |v, cx| {
        v.command_rows = std::rc::Rc::new(serde_json::from_value(json!([
            {"id":"plan","mode":"plan","title":"Plan","kind":"mode","description":"","command":"/plan"},
            {"id":"compact","title":"compact","kind":"native","description":"","command":"/compact"}
        ])).unwrap());
        v.editor().read(cx).focus_handle(cx).focus(window);
    }));
    cx.simulate_keystrokes("/ p l a enter");
    cx.read(|cx| {
        assert_eq!(view.read(cx).editor().read(cx).text(), "");
        assert_eq!(view.read(cx).popover(), None);
    });
    assert!(events.borrow().iter().any(|e| e == "mode Plan"), "{events:?}");
    cx.update(|window, cx| view.update(cx, |v, cx| v.click(Control::Attach, window, cx)));
    cx.simulate_keystrokes("c o m p tab");
    cx.read(|cx| assert_eq!(view.read(cx).editor().read(cx).text(), "/compact "));
    assert!(!events.borrow().iter().any(|e| e.starts_with("submit")));
}

pub(super) fn progressive_models(full: bool) -> serde_json::Value {
    let mut catalog = json!({"models":[{"provider":"grok","model":"grok","label":"Grok"}]});
    if full {
        catalog["models"].as_array_mut().unwrap().extend([
            json!({"provider":"antigravity","model":"gemini-4-neon","label":"Gemini 4 Neon","efforts":["low","medium","high","xhigh"]}),
            json!({"provider":"antigravity","model":"gemini-4-pro","label":"Gemini 4 Pro"}),
        ]);
    }
    catalog
}

#[test]
fn partial_catalog_keeps_antigravity_selection_and_recovers_in_place() {
    let sel = selection(Provider::Antigravity, None, "gemini-4-neon", "xhigh");
    let partial = serde_json::from_value(progressive_models(false)).unwrap();
    let full = serde_json::from_value(progressive_models(true)).unwrap();
    let ctx = PickerContext::default();
    let mut p = ModelPickerState::new(Some(&partial), None, &sel, &ctx);
    assert!(p.current().is_none() && p.levels.is_empty());
    assert_eq!(p.heading().0, "Molto alto");
    assert_eq!(p.set_effort(0), KeyOutcome::Handled);
    assert_eq!(p.selection, sel);
    p.sync(Some(&full), None, &sel, &ctx);
    assert_eq!(p.step, ModelStep::Effort);
    assert_eq!(p.heading(), ("Molto alto".into(), "Gemini 4 Neon".into()));
    assert_eq!(p.levels, ["low", "medium", "high", "xhigh"]);
    assert_eq!(p.effort, 3);
    assert_eq!(p.selection, sel);
}

#[test]
fn catalog_update_preserves_open_search() {
    let sel = selection(Provider::Antigravity, None, "gemini-4-neon", "xhigh");
    let partial = serde_json::from_value(progressive_models(false)).unwrap();
    let full = serde_json::from_value(progressive_models(true)).unwrap();
    let ctx = PickerContext::default();
    let mut p = ModelPickerState::new(Some(&partial), None, &sel, &ctx);
    p.toggle_models();
    p.handle_key(&PickerKey::Text("gemini".into()));
    let before = PickerState::Model(p.clone()).preferred_height(360.);
    p.sync(Some(&full), None, &sel, &ctx);
    assert_eq!(p.query, "gemini");
    assert_eq!(p.step, ModelStep::Catalog);
    assert_eq!(p.rows.iter().filter(|r| matches!(r, ModelRow::Model { .. })).count(), 2);
    assert!(PickerState::Model(p).preferred_height(360.) > before);
}

#[test]
fn demo_only_catalog_and_unconfigured_errors_never_fake_ready_or_sign_in_rows() {
    assert_eq!(labels::provider_label(Provider::Antigravity), "Gemini");
    assert_eq!(labels::provider_label(Provider::Meta), "Muse");

    let demo_only: ModelCatalog = serde_json::from_value(json!({
        "models": [
            {"provider": "demo", "model": "diagnostic", "label": "Diagnostic", "efforts": [], "effort": "", "isDefault": true}
        ],
        "accounts": [
            {"id": "claude:default", "name": "Claude", "provider": "claude", "managed": false, "state": "unavailable", "enabled": true},
            {"id": "codex:default", "name": "Codex", "provider": "codex", "managed": false, "state": "unavailable", "enabled": true},
            {"id": "antigravity:work", "name": "Gemini Lavoro", "provider": "antigravity", "managed": true, "state": "signedOut", "enabled": true}
        ],
        "errors": {
            "grok": "Grok non installato",
            "meta": "Muse non installato",
            "opencode": "OpenCode non installato"
        }
    })).unwrap();

    assert!(!labels::has_real_models(&demo_only));

    let mut s = snap("");
    s.catalog = Some(demo_only.clone());
    s.draft.selection = Some(selection(Provider::Codex, None, "", ""));
    let frame = LayoutConstraints { local_launcher: true, started: false, tray: Some(renteq_tray()), viewport: (900., 700.), column_height: 620., ..c(700.) };
    let layout = measure(&s, &frame, &metrics());
    assert!(layout.invitation.is_some(), "demo-only catalog still shows the zero-provider invitation");
    assert_eq!(layout.parts.name, "Collega un provider");

    let mut p = ModelPickerState::new(Some(&demo_only), None, &selection(Provider::Codex, None, "", ""), &PickerContext::default());
    assert_eq!(p.heading().1, "Nessun provider pronto");
    p.toggle_models();
    let sign_in_ids: Vec<&str> = p.rows.iter().filter_map(|r| match r {
        ModelRow::SignIn { account, .. } => Some(p.accounts[*account].entry.id.as_str()),
        _ => None,
    }).collect();
    assert_eq!(sign_in_ids, vec!["antigravity:work"], "only real managed signed-out accounts get SignIn rows");
}
