//! The native layers: which kinds are the shell's and which the overlay page's, that the
//! page is never opened at the window's start nor for a native layer, ⌘K's rows, filter and
//! keys, the viewer's zoom and its ways out, the dialogs' decisions, and what each is drawn
//! with in Flat and Fumé, light and dark.
use super::dialog::{self, Decision, Dialog, Tone};
use super::palette::{self, Category, Filter, Palette, Run};
use super::viewer::{self, Viewer};
use super::*;
use crate::kit::css::{self, Mode, Paint};
use crate::kit::style::StyleDoc;
use crate::kit::theme::{Appearance, Glass};
use crate::protocol::SurfaceQuery;
use crate::shell::OVERLAY;
use gpui::{TestAppContext, VisualTestContext};
use std::io::Read as _;
use std::os::unix::net::UnixStream;

fn chat(id: &str, title: &str, cwd: &str, at: f64) -> Conversation {
    serde_json::from_value(json!({ "id": id, "title": title, "provider": "demo", "cwd": cwd, "state": "completed", "updatedAt": at })).unwrap()
}

fn bot(id: &str, name: &str, group: bool) -> Conversation {
    let mut value = json!({ "id": id, "title": "Bot chat", "provider": "demo", "cwd": "/bots/x", "state": "completed", "updatedAt": 5, "bot": { "name": name } });
    if group {
        value["group"] = json!({ "members": [], "createdBy": "user", "budget": 0 });
    }
    serde_json::from_value(value).unwrap()
}

fn chats() -> Vec<Conversation> {
    let mut started: Conversation = chat("started", "Started by an agent", "/work/app", 90.);
    started.orchestra = serde_json::from_value(json!({ "parent": "alpha", "shown": false })).ok();
    let mut deleted = bot("gone", "Gone", false);
    deleted.bot_deleted_at = Some(4.);
    vec![chat("alpha", "Alpha plan", "/work/app", 10.), chat("beta", "Béta città", "/work/site", 30.), bot("bot", "Ada", false), started, deleted]
}

// ── Which layer is whose ────────────────────────────────────────────────────────

#[test]
fn overlay_routing_native_kinds_are_the_shells_and_every_other_is_the_pages() {
    for kind in ["search", "image", "rename", "bot.rename", "bot.delete", "later.when", "later.note", "confirm", "error"] {
        assert!(is_native_overlay(&json!({ "kind": kind, "args": {} })), "{kind}");
    }
    // The rare ones stay the overlay page's, opened on demand.
    for kind in ["usage", "browser", "widget", "bot.create", "fork", "test", ""] {
        assert!(!is_native_overlay(&json!({ "kind": kind, "args": {} })), "{kind}");
    }
    assert!(!is_native_overlay(&json!({})));
    assert!(!is_native_overlay(&json!({ "kind": 3 })));
    assert!(!is_native_overlay(&serde_json::Value::Null));
    // Every kind OverlaySurface.tsx draws is on one side or the other, none on both.
    let page = ["search", "rename", "later.when", "later.note", "bot.rename", "bot.delete", "bot.create", "image", "widget", "usage", "browser", "fork"];
    let native: Vec<&str> = page.iter().copied().filter(|kind| NATIVE_KINDS.contains(kind)).collect();
    assert_eq!(native, ["search", "rename", "later.when", "later.note", "bot.rename", "bot.delete", "image"]);
    // `CADREGA_WEB_OVERLAY=1` gives «Per dopo»'s forms back to the page with the rest, and a Bot
    // form in their place leaves no native layer; the shell's own two stay its own.
    for kind in ["later.when", "later.note", "search", "rename"] {
        let layer = json!({ "kind": kind, "args": { "conversationId": "alpha" } });
        assert!(drawn_natively(&layer, false, None) && drawn_natively(&layer, false, Some("0")), "{kind}");
        assert!(!drawn_natively(&layer, false, Some("1")), "{kind}: the page's with the switch");
        assert!(!drawn_natively(&layer, true, None), "{kind}: a Bot form");
    }
    for kind in ["confirm", "error"] {
        assert!(drawn_natively(&json!({ "kind": kind }), false, Some("1")), "{kind}");
    }
    assert!(!drawn_natively(&json!({ "kind": "fork", "args": { "conversationId": "alpha" } }), false, None), "the fork stays the page's");
}

// ── ⌘K ──────────────────────────────────────────────────────────────────────────

#[test]
fn the_palette_lists_the_chats_newest_first_then_the_actions_and_the_settings() {
    let items = palette::items(&chats(), true, 100_000.);
    let ids: Vec<&str> = items.iter().map(|i| i.id.as_str()).collect();
    // A chat an agent started and a deleted Bot are not rows; the rest newest first.
    assert_eq!(&ids[..3], ["agent:beta", "agent:alpha", "agent:bot"]);
    assert_eq!(ids[3], "new-chat");
    assert!(ids.contains(&"open-imagine") && ids.contains(&"archived-chats"));
    // Artefatti (Artefatti v3) is always there, under its key.
    let artifacts = palette::items(&chats(), false, 0.).into_iter().find(|i| i.id == "open-artifacts").expect("Apri Artefatti");
    assert_eq!((artifacts.shortcut, artifacts.run), (&["⌥", "⌘", "A"][..], palette::Run::Artifacts));
    assert!(!ids.iter().any(|id| id.contains("started") || id.contains("gone")));
    let beta = &items[0];
    assert_eq!((beta.category, beta.project.as_deref(), beta.run.clone()), (Category::Agents, Some("site"), Run::Chat("beta".into())));
    assert_eq!(items[2].project.as_deref(), Some("Bot"));
    assert_eq!(items[3].shortcut, ["⌘", "N"]);
    // Immagini off: its row is not there.
    assert!(!palette::items(&chats(), false, 0.).iter().any(|i| i.id == "open-imagine"));
    // A chat an agent started that the person put in the sidebar is a row.
    let mut shown = chats();
    shown[3].orchestra.as_mut().unwrap().shown = true;
    assert_eq!(palette::items(&shown, true, 0.)[0].id, "agent:started");
}

#[test]
fn the_palette_folds_accents_case_and_punctuation() {
    assert_eq!(palette::fold("  Béta — CITTÀ!  "), "beta citta");
    assert_eq!(palette::fold("e\u{301}cole"), "ecole");
    assert_eq!(palette::fold("New-Chat_2"), "new chat 2");
    assert_eq!(palette::fold("…"), "");
}

#[test]
fn the_palette_filters_by_every_term_and_orders_each_group_by_how_the_title_matches() {
    let items = palette::items(&chats(), true, 0.);
    let labels = |groups: &[palette::Group]| -> Vec<(&'static str, Vec<String>)> {
        groups.iter().map(|g| (g.label, g.rows.iter().map(|at| items[*at].label.clone()).collect())).collect()
    };
    // Idle: every row, under the idle headings.
    let idle = palette::groups(&items, "", Filter::All);
    assert_eq!(idle.iter().map(|g| g.label).collect::<Vec<_>>(), ["Recent Agents", "Agent", "Settings"]);
    assert_eq!(idle.iter().map(|g| g.rows.len()).sum::<usize>(), items.len());
    // A term in the keywords alone finds a row; accents do not matter.
    assert_eq!(labels(&palette::groups(&items, "citta", Filter::All)), [("Agents", vec!["Béta città".to_string()])]);
    assert_eq!(labels(&palette::groups(&items, "wallet", Filter::All)), [("Settings", vec!["Connect".to_string()])]);
    // Every term must be somewhere: label, project or keywords.
    assert!(palette::groups(&items, "alpha site", Filter::All).is_empty());
    assert_eq!(labels(&palette::groups(&items, "alpha app", Filter::All)), [("Agents", vec!["Alpha plan".to_string()])]);
    // The title that is the query, then one that begins with it, then one that holds it, then
    // a match in the keywords only.
    let canvas = labels(&palette::groups(&items, "canvas", Filter::All));
    assert_eq!(canvas, [("Agent", vec!["Open Canvas".to_string(), "New Canvas".to_string()])]);
    let chat = labels(&palette::groups(&items, "new chat", Filter::Only(Category::Actions)));
    assert_eq!(chat[0].1[..2], ["New Chat".to_string(), "New Chat Without a Project".to_string()]);
    // A filter keeps its kind alone.
    let settings = palette::groups(&items, "", Filter::Only(Category::Settings));
    assert_eq!(settings.len(), 1);
    assert!(settings[0].rows.iter().all(|at| items[*at].category == Category::Settings));
    assert!(palette::groups(&items, "", Filter::Only(Category::Files)).is_empty());
}

#[test]
#[allow(clippy::single_range_in_vec_init)] // `highlight` gives the ranges it marks: one is a list of one.
fn the_palette_marks_each_term_in_the_label() {
    assert_eq!(palette::highlight("New Chat Without a Project", "chat pro"), [4..8, 19..22]);
    assert_eq!(palette::highlight("Alpha", "ALP"), [0..3]);
    // A term twice, and overlapping terms once.
    assert_eq!(palette::highlight("aba aba", "aba"), [0..3, 4..7]);
    assert_eq!(palette::highlight("abcd", "abc bcd"), [0..3]);
    // On characters' boundaries, whatever the letters weigh.
    let label = "Città è qui";
    for range in palette::highlight(label, "è qui") {
        assert!(label.is_char_boundary(range.start) && label.is_char_boundary(range.end));
    }
    assert!(palette::highlight("Alpha", "").is_empty());
    assert!(palette::highlight("Alpha", "zzz").is_empty());
}

#[test]
fn the_palette_keys_walk_the_rows_round_and_the_filters_round() {
    let mut p = Palette::new(palette::items(&chats(), true, 0.));
    let count = p.count();
    assert_eq!((p.active, p.chosen().map(|i| i.id.as_str())), (0, Some("agent:beta")));
    p.move_active(1, 400.);
    assert_eq!(p.chosen().map(|i| i.id.as_str()), Some("agent:alpha"));
    p.move_active(-2, 400.);
    assert_eq!(p.active, count - 1, "↑ from the first is the last");
    p.move_active(1, 400.);
    assert_eq!(p.active, 0, "↓ from the last is the first");
    // A new query puts the first row in front again, at the top.
    p.move_active(3, 400.);
    p.set_query("settings");
    assert_eq!((p.active, p.scroll), (0, 0.));
    // The filters, round both ways; a change of filter is a new first row too.
    p.set_query("");
    p.move_active(2, 400.);
    p.move_filter(1);
    assert_eq!((p.filter, p.active), (Filter::Only(Category::Agents), 0));
    assert_eq!(p.count(), 3);
    p.move_filter(-2);
    assert_eq!(p.filter, Filter::Only(Category::Settings));
    p.move_filter(1);
    assert_eq!(p.filter, Filter::All);
    // Nothing to walk: nothing in front, nothing chosen.
    p.set_query("no such thing anywhere");
    p.move_active(1, 400.);
    assert_eq!((p.count(), p.chosen()), (0, None));
}

#[test]
fn the_palette_keeps_the_row_in_front_in_sight_and_its_thumb_in_the_panel() {
    let many: Vec<Conversation> = (0..60).map(|n| chat(&format!("c{n}"), &format!("Chat {n}"), "/w", n as f64)).collect();
    let mut p = Palette::new(palette::items(&many, true, 0.));
    let height = 300.;
    assert!(p.thumb(height).is_some_and(|(top, h)| top == 0. && h >= 32.));
    for _ in 0..20 {
        p.move_active(1, height);
        let y = p.laid().into_iter().find_map(|l| match l {
            palette::Laid::Row { row, y, .. } if row == p.active => Some(y),
            _ => None,
        }).unwrap();
        assert!(y - p.scroll >= 3. - 0.01 && y + palette::ROW - p.scroll <= height - 3. + 0.01, "row {} at {} scrolled {}", p.active, y, p.scroll);
    }
    // ↑ from the first: the last, three points from the panel's foot (the room under the last
    // row stays below it), and the thumb near its end, inside the panel.
    p.active = 0;
    p.scroll = 0.;
    p.move_active(-1, height);
    assert_eq!(p.active, p.count() - 1);
    assert!((p.scroll - (p.content_height() - palette::BOTTOM - height + 3.)).abs() < 0.01);
    let (top, thumb) = p.thumb(height).unwrap();
    assert!(top > height / 2. && top + thumb <= height + 0.01);
    // Two fingers to the very end: the thumb at the panel's foot.
    p.scroll_by(-1e6, height);
    let (top, thumb) = p.thumb(height).unwrap();
    assert!((top + thumb - height).abs() < 0.01);
    assert!(!p.scroll_by(-10., height), "already at the end");
    p.scroll_by(1e6, height);
    assert_eq!(p.scroll, 0.);
    // Two fingers: within the rows, and said only when they moved.
    assert!(!p.scroll_by(10., height), "already at the top");
    assert!(p.scroll_by(-40., height));
    assert_eq!(p.scroll, 40.);
    assert!(!Palette::new(palette::items(&[], true, 0.)).scroll_by(-10., 2000.));
    // The rows fit: no thumb.
    assert_eq!(Palette::new(palette::items(&[], false, 0.)).thumb(4000.), None);
}

#[test]
fn the_palette_sheet_is_centred_with_its_offsets_and_gives_way_in_a_small_window() {
    assert_eq!(palette::sheet_rect((1450., 950.)), [((1450f32 - 794.) / 2. + 3.5).round(), ((950f32 - 646.) / 2. + 17.).round(), 794., 646.]);
    // No taller than the window less its margins; no offset then.
    let [_, y, _, h] = palette::sheet_rect((1450., 700.));
    assert_eq!((y, h), (16., 668.));
    // Narrower than the sheet: the window less its margins, no sideways offset.
    let [x, _, w, _] = palette::sheet_rect((800., 950.));
    assert_eq!((x, w), (16., 768.));
    let [x, _, w, _] = palette::sheet_rect((500., 950.));
    assert_eq!((x, w), (10., 480.));
}

// ── The viewer ──────────────────────────────────────────────────────────────────

fn viewer_of(natural: (f32, f32), count: usize) -> Viewer {
    let images = (0..count).map(|n| json!({ "id": format!("img-{n}"), "name": format!("shot {n}.png"), "type": "image/png", "origin": if n == 1 { "agent" } else { "user" } })).collect::<Vec<_>>();
    let (images, index) = viewer::images(&json!({ "images": images, "index": 0 })).unwrap();
    let mut viewer = Viewer::new(images, index);
    viewer.natural = Some(natural);
    viewer
}

const WINDOW: (f32, f32) = (1450., 950.);

#[test]
fn the_viewer_reads_its_images_and_names_them() {
    assert_eq!(viewer::images(&json!({ "images": [], "index": 0 })), None);
    assert_eq!(viewer::images(&json!({ "index": 0 })), None);
    assert_eq!(viewer::images(&json!({ "images": [{ "name": "no id" }] })), None);
    let (images, index) = viewer::images(&json!({ "images": [{ "id": "a", "name": "a.jpg", "type": "image/jpeg", "media": { "origin": "agent" } }, { "id": "b" }], "index": 9 })).unwrap();
    assert_eq!(index, 1, "an index past the list is its last");
    assert_eq!((images[0].agent, images[1].agent, images[1].name.as_str(), images[1].kind.as_str()), (true, false, "Immagine", "image/png"));
    let mut v = viewer_of((800., 600.), 2);
    assert_eq!(v.title(), "Allegato dell'utente");
    v.go(1);
    assert_eq!(v.title(), "shot 1.png");
    assert_eq!(super::file_name("../evil/na:me", gpui::ImageFormat::Webp), "_evil_na_me.webp");
    assert_eq!(super::file_name("photo.JPG", gpui::ImageFormat::Jpeg), "photo.JPG");
}

#[test]
fn the_viewer_fits_a_large_picture_and_never_enlarges_a_small_one() {
    let [sx, sy, sw, sh] = Viewer::stage(WINDOW);
    assert_eq!((sx, sy, sw, sh), (80., 53., 1290., 844.));
    // Larger than the stage: fitted inside it, centred.
    let large = viewer_of((3456., 2234.), 1);
    let (w, h) = large.fitted(WINDOW).unwrap();
    assert!(w <= sw + 0.01 && h <= sh + 0.01 && ((w / h) - (3456. / 2234.)).abs() < 0.001);
    assert_eq!(large.percent(WINDOW), Some((w / 3456. * 100.).round() as u32));
    let [x, y, pw, ph] = large.picture(WINDOW).unwrap();
    assert!(((x + pw / 2.) - (sx + sw / 2.)).abs() < 0.01 && ((y + ph / 2.) - (sy + sh / 2.)).abs() < 0.01);
    // Smaller: its own size, at 100%.
    let small = viewer_of((400., 300.), 1);
    assert_eq!((small.fitted(WINDOW), small.percent(WINDOW)), (Some((400., 300.)), Some(100)));
    // Not read yet: nothing to fit, nothing to zoom.
    let mut unread = viewer_of((1., 1.), 1);
    unread.natural = None;
    assert_eq!((unread.fitted(WINDOW), unread.percent(WINDOW), unread.picture(WINDOW)), (None, None, None));
    unread.step(1, WINDOW);
    assert_eq!(unread.zoom, viewer::FIT);
}

#[test]
fn the_viewer_zoom_steps_in_and_out_and_resets() {
    let mut v = viewer_of((400., 300.), 1);
    assert_eq!(v.percent(WINDOW), Some(100));
    v.step(1, WINDOW);
    assert_eq!((v.percent(WINDOW), v.zoom.manual), (Some(110), true));
    for _ in 0..30 {
        v.step(1, WINDOW);
    }
    assert_eq!(v.percent(WINDOW), Some(500), "no further in than five times its own size");
    assert!((v.zoom.scale - viewer::MAX_SCALE).abs() < 0.001);
    for _ in 0..40 {
        v.step(-1, WINDOW);
    }
    assert_eq!(v.percent(WINDOW), Some(25), "no further out than the first step");
    v.zoom_to(None, WINDOW);
    assert_eq!(v.zoom, viewer::FIT);
    // A fitted large picture steps from what it shows, not from 100.
    let mut large = viewer_of((3456., 2234.), 1);
    let fit = large.percent(WINDOW).unwrap() as f32;
    large.step(1, WINDOW);
    let next = large.percent(WINDOW).unwrap() as f32;
    assert_eq!(Some(next), viewer::STEPS.iter().copied().find(|s| *s > fit));
    // A percent below what the limits allow is the least they allow.
    large.zoom_to(Some(1.), WINDOW);
    assert!(large.percent(WINDOW).unwrap() >= 10);
}

#[test]
fn the_viewer_pans_only_a_larger_picture_and_keeps_it_in_reach() {
    let mut v = viewer_of((3456., 2234.), 1);
    assert!(!v.pan_by(50., 50., WINDOW), "a fitted picture does not move");
    v.zoom_to(Some(200.), WINDOW);
    assert!(v.pan_by(40., -40., WINDOW));
    assert_eq!((v.zoom.x, v.zoom.y), (40., -40.));
    v.pan_by(1e6, 1e6, WINDOW);
    let (w, h) = v.fitted(WINDOW).unwrap();
    let [_, _, sw, sh] = Viewer::stage(WINDOW);
    let (mx, my) = ((w * v.zoom.scale - sw) / 2. + viewer::PAN_SLACK, (h * v.zoom.scale - sh) / 2. + viewer::PAN_SLACK);
    assert!((v.zoom.x - mx).abs() < 0.01 && (v.zoom.y - my).abs() < 0.01);
    // Back to its fit: where it was fitted.
    v.zoom_to(None, WINDOW);
    assert_eq!((v.zoom.x, v.zoom.y), (0., 0.));
}

#[test]
fn the_viewer_zoom_at_the_pointer_keeps_what_is_under_it() {
    let mut v = viewer_of((3456., 2234.), 1);
    v.zoom_to(Some(100.), WINDOW);
    let pointer = (700., 400.);
    let [x, y, w, h] = v.picture(WINDOW).unwrap();
    let under = ((pointer.0 - x) / w, (pointer.1 - y) / h);
    v.zoom_at(-30., pointer, WINDOW);
    let [x, y, w, h] = v.picture(WINDOW).unwrap();
    assert!(v.zoom.manual && w > 3456. * 0.99);
    assert!(((pointer.0 - x) / w - under.0).abs() < 0.002 && ((pointer.1 - y) / h - under.1).abs() < 0.002);
    // Out again, never past the least the limits allow.
    for _ in 0..200 {
        v.zoom_at(60., pointer, WINDOW);
    }
    assert!(v.percent(WINDOW).unwrap() >= 10);
}

#[test]
fn the_viewer_keys_close_zoom_pan_and_walk_the_images() {
    let mut v = viewer_of((400., 300.), 3);
    assert_eq!(viewer::key(&v, "escape"), Some(viewer::Key::Close));
    assert_eq!((viewer::key(&v, "+"), viewer::key(&v, "="), viewer::key(&v, "-"), viewer::key(&v, "0")), (Some(viewer::Key::Step(1)), Some(viewer::Key::Step(1)), Some(viewer::Key::Step(-1)), Some(viewer::Key::Fit)));
    // Fitted: ← and → are the images before and after; ↑ and ↓ nothing.
    assert_eq!((viewer::key(&v, "left"), viewer::key(&v, "right"), viewer::key(&v, "up")), (Some(viewer::Key::Go(-1)), Some(viewer::Key::Go(1)), None));
    // Larger than its fit: the arrows move it.
    v.zoom_to(Some(300.), WINDOW);
    assert_eq!((viewer::key(&v, "left"), viewer::key(&v, "down")), (Some(viewer::Key::Pan(1, 0)), Some(viewer::Key::Pan(0, -1))));
    // A new image starts fitted, and round.
    v.go(-1);
    assert_eq!((v.index, v.zoom, v.natural), (2, viewer::FIT, None));
    v.go(1);
    assert_eq!(v.index, 0);
    // One image: the arrows are nobody's.
    let one = viewer_of((400., 300.), 1);
    assert_eq!((viewer::key(&one, "left"), viewer::key(&one, "a")), (None, None));
    // A press on the picture is not one on nothing.
    let [x, y, w, h] = one.picture(WINDOW).unwrap();
    assert!(one.on_picture((x + w / 2., y + h / 2.), WINDOW) && !one.on_picture((x - 5., y), WINDOW));
}

// ── Dialogs ─────────────────────────────────────────────────────────────────────

#[test]
fn a_rename_dialog_saves_only_a_title_that_changed() {
    let all = chats();
    let d = dialog::of("rename", &json!({ "conversationId": "alpha" }), &all).unwrap();
    assert_eq!((d.title.as_str(), d.action.as_str(), d.tone, d.cancel.as_deref()), ("Rinomina la chat", "Salva", Tone::Primary, Some("Annulla")));
    let field = d.field.as_ref().unwrap();
    assert_eq!((field.value.as_str(), field.max), ("Alpha plan", 200));
    // Unchanged (spaces round it do not count): closed, nothing asked.
    assert_eq!(d.decide("  Alpha plan "), Decision::Close);
    // Empty: the action cannot be pressed.
    assert!(!d.can_confirm("   "));
    assert_eq!(d.decide("   "), Decision::Nothing);
    assert_eq!(
        d.decide(" Beta plan "),
        Decision::Send(dialog::Call { method: "conversation.rename".into(), params: json!({ "conversationId": "alpha", "title": "Beta plan" }) })
    );
    // `maxLength`, in characters.
    assert_eq!(d.limited(&"è".repeat(201)).map(|t| t.chars().count()), Some(200));
    assert_eq!(d.limited("short"), None);
    // A chat this Mac's core does not have: no dialog.
    assert!(dialog::of("rename", &json!({ "conversationId": "nobody" }), &all).is_none());
    assert!(dialog::of("rename", &json!({}), &all).is_none());
}

#[test]
fn the_bot_dialogs_rename_and_delete_only_a_bot() {
    let all = vec![chat("alpha", "Alpha", "/w", 1.), bot("bot", "Ada", false), bot("group", "Team", true), bot("unnamed", "", false)];
    let rename = dialog::of("bot.rename", &json!({ "conversationId": "bot" }), &all).unwrap();
    assert_eq!((rename.title.as_str(), rename.field.as_ref().unwrap().value.as_str(), rename.field.as_ref().unwrap().max), ("Rinomina Bot", "Ada", 160));
    assert_eq!(rename.decide("Ada"), Decision::Close);
    assert_eq!(rename.decide("Grace"), Decision::Send(dialog::Call { method: "bot.update".into(), params: json!({ "conversationId": "bot", "patch": { "name": "Grace" } }) }));
    assert_eq!(dialog::of("bot.rename", &json!({ "conversationId": "group" }), &all).unwrap().title, "Rinomina chat");
    // A Bot with no name of its own goes by its chat's title.
    assert_eq!(dialog::of("bot.rename", &json!({ "conversationId": "unnamed" }), &all).unwrap().field.unwrap().value, "Bot chat");
    let delete = dialog::of("bot.delete", &json!({ "conversationId": "bot" }), &all).unwrap();
    assert_eq!((delete.title.as_str(), delete.tone, delete.action_label()), ("Elimina “Ada”", Tone::Danger, "Elimina"));
    assert!(delete.body.as_deref().unwrap().starts_with("Potrai ripristinarlo"));
    assert_eq!(delete.decide(""), Decision::Send(dialog::Call { method: "bot.delete".into(), params: json!({ "conversationId": "bot" }) }));
    assert!(dialog::of("bot.delete", &json!({ "conversationId": "group" }), &all).unwrap().body.unwrap().starts_with("I Bot che contiene"));
    // On its way: its words say so, nothing is pressed, Esc does nothing.
    let busy = Dialog { busy: true, ..delete };
    assert_eq!((busy.action_label(), busy.can_confirm(""), busy.can_cancel(), busy.decide("")), ("Eliminazione…", false, false, Decision::Nothing));
    // A chat that is no Bot has neither dialog.
    assert!(dialog::of("bot.rename", &json!({ "conversationId": "alpha" }), &all).is_none());
    assert!(dialog::of("bot.delete", &json!({ "conversationId": "alpha" }), &all).is_none());
}

#[test]
fn the_shells_own_confirm_and_error_dialogs_say_what_they_are_given() {
    let confirm = dialog::of("confirm", &json!({ "title": "Svuotare?", "body": "Non si torna indietro.", "action": "Svuota", "danger": true, "request": { "method": "x.clear", "params": { "a": 1 } } }), &[]).unwrap();
    assert_eq!((confirm.title.as_str(), confirm.body.as_deref(), confirm.action.as_str(), confirm.tone, confirm.cancel.as_deref()), ("Svuotare?", Some("Non si torna indietro."), "Svuota", Tone::Danger, Some("Annulla")));
    assert_eq!(confirm.decide(""), Decision::Close, "JSON cannot supply an executable request");
    // Without a request it only answers; without a title it is no dialog.
    let plain = dialog::of("confirm", &json!({ "title": "Sicuro?" }), &[]).unwrap();
    assert_eq!((plain.action.as_str(), plain.tone, plain.decide("")), ("Conferma", Tone::Primary, Decision::Close));
    assert!(dialog::of("confirm", &json!({ "body": "no title" }), &[]).is_none());
    let error = dialog::of("error", &json!({ "message": "Il core non risponde." }), &[]).unwrap();
    assert_eq!((error.title.as_str(), error.body.as_deref(), error.cancel.as_deref(), error.action.as_str()), ("Qualcosa non ha funzionato", Some("Il core non risponde."), None, "OK"));
    assert_eq!(error.decide(""), Decision::Close);
    let named = dialog::of("error", &json!({ "title": "Archivio", "detail": "pieno" }), &[]).unwrap();
    assert_eq!((named.title.as_str(), named.body.as_deref()), ("Archivio", Some("pieno")));
    assert_eq!(Dialog::failed("no").title, "Operazione non riuscita");
    assert!(dialog::of("usage", &json!({}), &[]).is_none());
}

// ── What they are drawn with ────────────────────────────────────────────────────

fn themes() -> Vec<(&'static str, Theme)> {
    let fume = StyleDoc::certified_one("fume").unwrap();
    let solid = Appearance { menus: Glass { enabled: false, intensity: 50. }, ..Appearance::cadrega() };
    vec![
        ("flat dark", Theme::new(&solid, StyleDoc::flat(), Mode::Dark)),
        ("flat light", Theme::new(&solid, StyleDoc::flat(), Mode::Light)),
        ("fumé dark", Theme::new(&solid, &fume, Mode::Dark)),
        ("fumé light", Theme::new(&solid, &fume, Mode::Light)),
    ]
}

fn luma(c: gpui::Hsla) -> f32 {
    let c = c.to_rgb();
    0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
}

#[test]
fn overlay_styling_flat_dark_is_the_stylesheets_as_written() {
    let t = &themes()[0].1.overlay;
    let color = |text: &str| css::color(text).unwrap();
    // search-palette.css.
    assert_eq!(t.search.sheet.fill, Paint::Solid(color("rgb(22 22 22 / 84%)")));
    assert_eq!(t.search.sheet.border, Some((1., color("rgb(255 255 255 / 10%)"))));
    assert_eq!(t.search.sheet.radius, 16.);
    assert_eq!((t.search.sheet.shadows.len(), t.search.sheet.shadows.iter().filter(|s| s.inset).count()), (3, 1));
    assert_eq!(t.search.scrim, color("rgb(0 0 0 / 36%)"));
    assert_eq!((t.search.blur, t.search.saturate), (24., 1.05));
    assert_eq!((t.search.text, t.search.text_active, t.search.muted, t.search.matched), (color("#b8b8b8"), color("#eeeeee"), color("#919191"), color("#75b8ff")));
    assert_eq!((t.search.highlight, t.search.placeholder, t.search.caret), (color("rgb(255 255 255 / 6%)"), color("#535353"), color("#d6d6d6")));
    // cx.css `.cx-dialog`.
    assert_eq!(t.dialog.sheet.fill, Paint::Solid(color("#282928")));
    assert_eq!((t.dialog.sheet.radius, t.dialog.sheet.border, t.dialog.blur), (16., None, None));
    assert_eq!(t.dialog.scrim, color("rgba(0, 0, 0, 0.45)"));
    assert_eq!((t.dialog.title, t.dialog.body), (color("#fafbfa"), color("#b4b4b4")));
    assert_eq!(t.dialog.field.fill, Paint::Solid(color("#1e1f1e")));
    assert_eq!((t.dialog.field.border, t.dialog.field.radius, t.dialog.field_focus), (Some((1., color("#444444"))), 9., color("#6b6b6b")));
    assert_eq!(t.dialog.button.fill, Paint::Solid(color("#3a3a3a")));
    assert_eq!((t.dialog.primary, t.dialog.primary_text, t.dialog.danger, t.dialog.danger_text), (color("#fafbfa"), color("#151515"), color("#cf2b35"), color("#fff")));
    // media/image-viewer.css.
    assert_eq!((t.viewer.scrim, t.viewer.text), (color("rgba(0, 0, 0, 0.5)"), color("#ececec")));
    assert_eq!(t.viewer.control.fill, Paint::Solid(color("#383838")));
    assert_eq!(t.viewer.picture_shadow.len(), 1);
}

#[test]
fn overlay_styling_the_light_theme_mirrors_the_sheets_and_keeps_scrims_and_the_viewer_dark() {
    let all = themes();
    let (dark, light) = (&all[0].1.overlay, &all[1].1.overlay);
    // Mirrored: a light sheet with dark words, as the generated light theme has them.
    assert!(luma(light.search.sheet.fill.solid()) > 0.8 && luma(light.search.text_active) < 0.25);
    assert!(luma(light.dialog.sheet.fill.solid()) > 0.8 && luma(light.dialog.title) < 0.25);
    assert!(luma(light.dialog.field.fill.solid()) > 0.8);
    assert!(luma(light.dialog.primary) < 0.25 && luma(light.dialog.primary_text) > 0.8);
    assert_ne!(light.search.matched, dark.search.matched);
    // The sheet keeps how much of what is beneath it shows.
    assert!((light.search.sheet.fill.solid().a - 0.84).abs() < 0.001);
    // Scrims and shadows stay dark; the red stays the red; the viewer is the dark one's.
    assert_eq!((light.search.scrim, light.dialog.scrim), (dark.search.scrim, dark.dialog.scrim));
    assert_eq!((light.dialog.danger, light.dialog.danger_text), (dark.dialog.danger, dark.dialog.danger_text));
    assert_eq!(light.viewer, dark.viewer);
    assert!(light.search.sheet.shadows.iter().filter(|s| !s.inset).all(|s| luma(s.color) < 0.05));
}

#[test]
fn overlay_styling_fume_gives_the_sheets_its_panel_in_both_modes() {
    let all = themes();
    let (flat_dark, flat_light, fume_dark, fume_light) = (&all[0].1.overlay, &all[1].1.overlay, &all[2].1.overlay, &all[3].1.overlay);
    for (name, flat, fume) in [("dark", flat_dark, fume_dark), ("light", flat_light, fume_light)] {
        // The style's panel in place of the stylesheet's literal: ⌘K and the dialogs alike.
        assert_ne!(fume.search.sheet, flat.search.sheet, "{name}");
        assert_ne!(fume.dialog.sheet, flat.dialog.sheet, "{name}");
        assert_eq!(fume.search.sheet.fill, fume.dialog.sheet.fill, "{name}: one panel");
        // What is written on them is the stylesheets' in both.
        assert_eq!((fume.search.text, fume.search.matched, fume.dialog.title), (flat.search.text, flat.search.matched, flat.dialog.title), "{name}");
        assert_eq!(fume.search.scrim, flat.search.scrim, "{name}");
    }
    // Fumé's panel is lit from above in the dark, and light in the light.
    assert!(matches!(&fume_dark.search.sheet.fill, Paint::Vertical(stops) if stops.len() >= 2));
    assert!(luma(fume_light.search.sheet.fill.at(0.5)) > luma(fume_dark.search.sheet.fill.at(0.5)) + 0.4);
    assert!(luma(fume_dark.search.sheet.fill.at(0.5)) < 0.25);
}

#[test]
fn overlay_styling_a_dialog_takes_the_menus_glass_and_the_palette_keeps_its_own() {
    let fume = StyleDoc::certified_one("fume").unwrap();
    for (style, mode) in [(StyleDoc::flat(), Mode::Dark), (StyleDoc::flat(), Mode::Light), (&fume, Mode::Dark), (&fume, Mode::Light)] {
        let glass = Theme::new(&Appearance::default(), style, mode);
        let solid = Theme::new(&Appearance { menus: Glass { enabled: false, intensity: 50. }, ..Appearance::default() }, style, mode);
        let menus = glass.glass.menus.unwrap();
        // theme.css `body.glass-menus .cx-dialog`: the tint at its part, blurred as the menus.
        assert_eq!(glass.overlay.dialog.sheet.fill, Paint::Solid(menus.tint.opacity(menus.fill)));
        assert_eq!(glass.overlay.dialog.blur, Some(menus.blur));
        assert!(glass.overlay.dialog.sheet.rim.is_none());
        assert_eq!(solid.overlay.dialog.blur, None);
        // `.glass-search` is not among the menus: its own tint and blur either way.
        assert_eq!(glass.overlay.search, solid.overlay.search);
    }
}

// ── In a window ─────────────────────────────────────────────────────────────────

/// What the layer asked of the window, in order.
type Asked = std::rc::Rc<std::cell::RefCell<Vec<LayerEvent>>>;

/// A layer alone in a window of its own, as its sheet's window shows it.
fn layer_in_window(app: &mut TestAppContext, content: Content, theme: Theme) -> (Entity<Layer>, &mut VisualTestContext, Asked) {
    let (layer, cx) = app.add_window_view(|window, cx| Layer::new(content, theme, (f32::from(window.viewport_size().width), f32::from(window.viewport_size().height)), None, cx));
    let asked: Asked = Default::default();
    let heard = asked.clone();
    cx.update(|_, cx| cx.subscribe(&layer, move |_, event: &LayerEvent, _| heard.borrow_mut().push(event.clone())).detach());
    cx.run_until_parked();
    (layer, cx, asked)
}

fn at(x: f32, y: f32) -> gpui::Point<gpui::Pixels> {
    gpui::point(px(x), px(y))
}

#[test]
fn overlay_styling_every_layer_draws_in_flat_and_fume_light_and_dark_at_every_zoom() {
    let mut app = TestAppContext::single();
    app.update(crate::kit::init);
    for (name, theme) in themes().into_iter().chain([("flat dark glass", Theme::new(&Appearance::default(), StyleDoc::flat(), Mode::Dark))]) {
        for zoom in [1., 1.2, 0.8] {
            let contents = [
                Content::Palette(Palette::new(palette::items(&chats(), true, 0.))),
                Content::Dialog(dialog::of("rename", &json!({ "conversationId": "alpha" }), &chats()).unwrap()),
                Content::Dialog(dialog::of("bot.delete", &json!({ "conversationId": "bot" }), &chats()).unwrap()),
                Content::Dialog(Dialog::failed("Il core ha rifiutato.")),
                Content::Viewer(viewer_of((3456., 2234.), 3)),
            ];
            for content in contents {
                let (layer, cx, _) = layer_in_window(&mut app, content, theme.clone());
                cx.update(|window, _| window.set_zoom(zoom));
                // A picture, a failure, a query with matches and one with none: all drawn.
                layer.update(cx, |layer, cx| {
                    match &mut layer.content {
                        Content::Palette(palette) => palette.set_query("chat"),
                        Content::Viewer(_) => layer.picture = Picture::Ready(Arc::new(RenderImage::new(smallvec::smallvec![image::Frame::new(image::RgbaImage::new(8, 6))]))),
                        Content::Dialog(dialog) => dialog.error = Some("Titolo già usato".into()),
                        Content::Form(form) => form.problem = Some((Some(0), "Questo giorno non esiste".into())),
                    }
                    cx.notify();
                });
                cx.run_until_parked();
                layer.update(cx, |layer, cx| {
                    match &mut layer.content {
                        Content::Palette(palette) => palette.set_query("nothing matches this"),
                        Content::Viewer(viewer) => {
                            viewer.zoom_to(Some(300.), layer.size);
                            layer.picture = Picture::Failed;
                        }
                        Content::Dialog(dialog) => dialog.busy = true,
                        Content::Form(form) => form.refused("Rifiutato."),
                    }
                    cx.notify();
                });
                cx.run_until_parked();
                assert_eq!(layer.read_with(cx, |layer, _| layer.theme.mode), theme.mode, "{name} at {zoom}");
            }
        }
    }
    app.quit();
}

#[test]
fn the_palette_in_its_window_chooses_by_a_press_and_lets_go_by_a_press_beside_it() {
    let mut app = TestAppContext::single();
    app.update(crate::kit::init);
    let theme = Theme::flat_dark();
    let (layer, cx, asked) = layer_in_window(&mut app, Content::Palette(Palette::new(palette::items(&chats(), true, 0.))), theme);
    let size = layer.read_with(cx, |layer, _| layer.size);
    let [x, y, w, h] = palette::sheet_rect(size);
    // The pointer over the second row puts it in front; a press on it chooses it.
    let second = at(x + w / 2., y + palette::FIELD + palette::FILTERS_BAND + palette::LABEL + palette::ROW * 1.5);
    cx.simulate_mouse_move(second, None, Default::default());
    assert_eq!(layer.read_with(cx, |layer, _| match &layer.content { Content::Palette(p) => p.active, _ => 99 }), 1);
    cx.simulate_click(second, Default::default());
    assert_eq!(asked.borrow().as_slice(), [LayerEvent::Run(Run::Chat("alpha".into()))]);
    asked.borrow_mut().clear();
    // A press on a filter is the filter's, not a row's and not a way out.
    let filters_y = y + palette::FIELD + palette::FILTERS_BAND / 2.;
    cx.simulate_click(at(x + 10. + 60., filters_y), Default::default());
    let filter = layer.read_with(cx, |layer, _| match &layer.content { Content::Palette(p) => p.filter, _ => Filter::All });
    assert_ne!(filter, Filter::All);
    assert!(asked.borrow().is_empty());
    // A press inside the sheet lets nothing go; one beside it does.
    cx.simulate_click(at(x + w / 2., y + h - 10.), Default::default());
    assert!(asked.borrow().is_empty());
    cx.simulate_click(at(x / 2., y + h / 2.), Default::default());
    assert_eq!(asked.borrow().as_slice(), [LayerEvent::Close]);
    app.quit();
}

#[test]
fn the_palette_scrolls_under_two_fingers_and_shows_its_thumb_for_a_moment() {
    let mut app = TestAppContext::single();
    app.update(crate::kit::init);
    let many: Vec<Conversation> = (0..80).map(|n| chat(&format!("c{n}"), &format!("Chat {n}"), "/w", n as f64)).collect();
    let (layer, cx, _) = layer_in_window(&mut app, Content::Palette(Palette::new(palette::items(&many, true, 0.))), Theme::flat_dark());
    let size = layer.read_with(cx, |layer, _| layer.size);
    let [x, y, w, _] = palette::sheet_rect(size);
    let over = at(x + w / 2., y + palette::FIELD + palette::FILTERS_BAND + 100.);
    cx.simulate_event(gpui::ScrollWheelEvent { position: over, delta: gpui::ScrollDelta::Pixels(gpui::point(px(0.), px(-120.))), modifiers: Default::default(), touch_phase: gpui::TouchPhase::Moved });
    let (scroll, thumb) = layer.read_with(cx, |layer, _| (match &layer.content { Content::Palette(p) => p.scroll, _ => 0. }, layer.scrolled.is_some()));
    assert_eq!((scroll, thumb), (120., true));
    cx.executor().advance_clock(THUMB + Duration::from_millis(50));
    cx.run_until_parked();
    assert!(layer.read_with(cx, |layer, _| layer.scrolled.is_none()));
    app.quit();
}

#[test]
fn a_dialog_in_its_window_answers_its_buttons_and_a_press_on_its_backdrop() {
    let mut app = TestAppContext::single();
    app.update(crate::kit::init);
    // «Annulla» and the backdrop let go; the action of a dialog with nothing to ask closes it.
    for press in ["cancel", "backdrop", "action"] {
        let content = Content::Dialog(dialog::of("confirm", &json!({ "title": "Sicuro?", "body": "Una riga." }), &[]).unwrap());
        let (layer, cx, asked) = layer_in_window(&mut app, content, Theme::flat_dark());
        let size = layer.read_with(cx, |layer, _| layer.size);
        match press {
            "backdrop" => cx.simulate_click(at(20., 20.), Default::default()),
            // A press in the dialog, away from its buttons, is nobody's.
            _ => {
                cx.simulate_click(at(size.0 / 2. - 150., size.1 / 2. - 20.), Default::default());
                assert!(asked.borrow().is_empty(), "{press}");
                layer.update(cx, |layer, cx| if press == "cancel" { layer.cancel(cx) } else { layer.confirm(cx) });
            }
        }
        cx.run_until_parked();
        assert_eq!(asked.borrow().as_slice(), [LayerEvent::Close], "{press}");
    }
    // On its way: neither Esc nor the backdrop lets it go; the core's refusal is said.
    let content = Content::Dialog(dialog::of("rename", &json!({ "conversationId": "alpha" }), &chats()).unwrap());
    let (layer, cx, asked) = layer_in_window(&mut app, content, Theme::flat_dark());
    assert_eq!(layer.read_with(cx, |layer, cx| layer.text(cx)), "Alpha plan");
    layer.update(cx, |layer, _| if let Content::Dialog(d) = &mut layer.content { d.busy = true });
    cx.simulate_click(at(20., 20.), Default::default());
    layer.update(cx, |layer, cx| layer.cancel(cx));
    assert!(asked.borrow().is_empty());
    layer.update(cx, |layer, cx| layer.answered(Some("Titolo non valido".into()), cx));
    let (busy, error) = layer.read_with(cx, |layer, _| match &layer.content { Content::Dialog(d) => (d.busy, d.error.clone()), _ => (true, None) });
    assert_eq!((busy, error.as_deref()), (false, Some("Titolo non valido")));
    assert!(asked.borrow().is_empty(), "a field to correct: the dialog stays");
    layer.update(cx, |layer, cx| layer.answered(None, cx));
    cx.run_until_parked();
    assert_eq!(asked.borrow().as_slice(), [LayerEvent::Close]);
    // A deletion the core refused: what went wrong in its place, one button.
    let content = Content::Dialog(dialog::of("bot.delete", &json!({ "conversationId": "bot" }), &chats()).unwrap());
    let (layer, cx, asked) = layer_in_window(&mut app, content, Theme::flat_dark());
    layer.update(cx, |layer, cx| layer.answered(Some("Il Bot è al lavoro".into()), cx));
    let (title, body, cancel) = layer.read_with(cx, |layer, _| match &layer.content { Content::Dialog(d) => (d.title.clone(), d.body.clone(), d.cancel.clone()), _ => Default::default() });
    assert_eq!((title.as_str(), body.as_deref(), cancel), ("Operazione non riuscita", Some("Il Bot è al lavoro"), None));
    assert!(asked.borrow().is_empty());
    app.quit();
}

#[test]
fn the_viewer_in_its_window_zooms_by_its_bar_and_closes_by_a_press_on_nothing() {
    let mut app = TestAppContext::single();
    app.update(crate::kit::init);
    let (layer, cx, asked) = layer_in_window(&mut app, Content::Viewer(viewer_of((400., 300.), 2)), Theme::flat_dark());
    let size = layer.read_with(cx, |layer, _| layer.size);
    // No core in this window: nothing to read, and said so.
    assert!(matches!(layer.read_with(cx, |layer, _| layer.picture.clone()), Picture::Failed));
    layer.update(cx, |layer, cx| {
        if let Content::Viewer(viewer) = &mut layer.content {
            viewer.natural = Some((400., 300.));
        }
        layer.picture = Picture::Ready(Arc::new(RenderImage::new(smallvec::smallvec![image::Frame::new(image::RgbaImage::new(4, 3))])));
        cx.notify();
    });
    cx.run_until_parked();
    let zoom = |layer: &Entity<Layer>, cx: &mut VisualTestContext| layer.read_with(cx, |layer, _| match &layer.content { Content::Viewer(v) => (v.percent(layer.size), v.zoom.manual), _ => (None, false) });
    // «×» is the last control of the bar; before it download, copy, «Apri», then the zoom.
    let bar_y = viewer::BAR / 2.;
    let close_x = size.0 - 9. - viewer::CONTROL / 2.;
    layer.update(cx, |layer, cx| layer.viewer_key(viewer::Key::Step(1), cx));
    assert_eq!(zoom(&layer, cx), (Some(110), true));
    layer.update(cx, |layer, cx| layer.viewer_key(viewer::Key::Fit, cx));
    assert_eq!(zoom(&layer, cx), (Some(100), false));
    // A press on the picture keeps the viewer; one on a control is the control's.
    cx.simulate_click(at(size.0 / 2., viewer::BAR + (size.1 - viewer::BAR - viewer::FOOT) / 2.), Default::default());
    assert!(asked.borrow().is_empty());
    // A drag across the stage is not a click on nothing.
    cx.simulate_mouse_down(at(100., 300.), gpui::MouseButton::Left, Default::default());
    cx.simulate_mouse_up(at(160., 360.), gpui::MouseButton::Left, Default::default());
    assert!(asked.borrow().is_empty());
    // A press on nothing closes; so does «×».
    cx.simulate_click(at(40., size.1 - 20.), Default::default());
    assert_eq!(asked.borrow().as_slice(), [LayerEvent::Close]);
    asked.borrow_mut().clear();
    cx.simulate_click(at(close_x, bar_y), Default::default());
    assert_eq!(asked.borrow().as_slice(), [LayerEvent::Close]);
    app.quit();
}

// ── In the shell's window ───────────────────────────────────────────────────────

/// Every line the shell has written to its helper since the last read.
fn said(wire: &mut UnixStream) -> Vec<Value> {
    wire.set_nonblocking(true).unwrap();
    let mut bytes = Vec::new();
    let mut chunk = [0u8; 65536];
    loop {
        match wire.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => bytes.extend_from_slice(&chunk[..n]),
        }
    }
    String::from_utf8_lossy(&bytes).lines().filter_map(|line| serde_json::from_str(line).ok()).collect()
}

/// The overlay page's opens among what was said.
fn overlay_opens(lines: &[Value]) -> usize {
    lines.iter().filter(|v| v["type"] == "surface.open" && v["id"].as_str().is_some_and(|id| id.split('#').next() == Some(OVERLAY))).count()
}

/// The shell's real root in a window, with a helper on a socket pair (what it is told is read
/// as it gets it) and a core's chats, as a window that has its core.
fn shell_window(app: &mut TestAppContext) -> (Entity<Shell>, &mut VisualTestContext, UnixStream) {
    app.update(|cx| {
        crate::app::init_test(cx);
        // The window's keys and a field's, as the app binds them at its start (main.rs).
        cx.bind_keys(crate::app::bindings());
        cx.bind_keys(crate::textfield::bindings());
    });
    let (helper, wire) = crate::helper::Helper::piped();
    let (shell, cx) = app.add_window_view(|_, cx| {
        let mut shell = Shell::new(helper, cx);
        let fixture = serde_json::from_value(json!({
            "bootstrap": { "conversations": [
                { "id": "alpha", "title": "Alpha plan", "cwd": "/work/app", "provider": "demo", "state": "completed", "updatedAt": 10 },
                { "id": "beta", "title": "Beta notes", "cwd": "/work/site", "provider": "demo", "state": "completed", "updatedAt": 30 },
                { "id": "bot", "title": "Bot chat", "cwd": "/bots/ada", "provider": "demo", "state": "completed", "updatedAt": 5, "bot": { "name": "Ada" } }
            ], "approvals": [], "providers": [], "defaultCwd": "/work/app" },
            "selected": "alpha"
        }))
        .unwrap();
        shell.load_fixture(fixture);
        // As a window whose helper has said where its core is: the pages' frame runs.
        shell.core = Some(("http://127.0.0.1:9".into(), "test".into()));
        shell
    });
    // As the app's window has it from its start: the window's own focus, where its keys begin.
    cx.update(|window, cx| window.focus(&shell.read(cx).focus));
    (shell, cx, wire)
}

fn frames(cx: &mut VisualTestContext, shell: &Entity<Shell>, count: usize) {
    for _ in 0..count {
        shell.update(cx, |_, cx| cx.notify());
        cx.executor().advance_clock(Duration::from_millis(16));
        cx.run_until_parked();
    }
}

fn kind_of(shell: &Entity<Shell>, cx: &mut VisualTestContext) -> Option<&'static str> {
    shell.read_with(cx, |shell, cx| {
        shell.native_overlay.layer().map(|layer| match layer.read(cx).content {
            Content::Palette(_) => "palette",
            Content::Viewer(_) => "viewer",
            Content::Dialog(_) => "dialog",
            Content::Form(_) => "form",
        })
    })
}

#[test]
fn overlay_startup_opens_no_overlay_page_and_no_native_layer() {
    let mut app = TestAppContext::single();
    let (shell, cx, mut wire) = shell_window(&mut app);
    frames(cx, &shell, 6);
    let lines = said(&mut wire);
    // The frame ran with its core (the helper was told the chat in front; a layer only the page
    // draws does open it in this same window: `a_web_only_layer_opens_the_page_on_demand`)...
    assert!(lines.iter().any(|v| v["type"] == "shell.front"), "the frame ran: {lines:?}");
    // ...and the overlay's page was not asked for: not opened, not placed, not told.
    assert_eq!(overlay_opens(&lines), 0);
    assert!(!lines.iter().any(|v| v["id"].as_str().is_some_and(|id| id.split('#').next() == Some(OVERLAY))), "nothing is said to a page that is not there");
    shell.read_with(cx, |shell, _| {
        assert!(!shell.surfaces.has(OVERLAY));
        assert!(shell.overlay.is_none() && shell.native_overlay.layer().is_none() && shell.native_overlay.window().is_none());
    });
    app.quit();
}

#[test]
fn overlay_cmd_k_opens_the_native_palette_filters_as_it_is_typed_and_chooses_with_the_keys() {
    let mut app = TestAppContext::single();
    let (shell, cx, mut wire) = shell_window(&mut app);
    frames(cx, &shell, 3);
    said(&mut wire);
    cx.simulate_keystrokes("cmd-k");
    frames(cx, &shell, 3);
    assert_eq!(kind_of(&shell, cx), Some("palette"));
    // In a window of its own over the shell's, and no page for it.
    shell.read_with(cx, |shell, _| {
        assert!(shell.native_overlay.window().is_some());
        assert!(shell.overlay.as_ref().is_some_and(|o| o["kind"] == "search" && o["args"]["conversationId"] == "alpha"));
        assert!(!shell.surfaces.has(OVERLAY) && shell.surfaces.focused.is_none(), "no page has the keys under a layer");
    });
    assert_eq!(overlay_opens(&said(&mut wire)), 0);
    let layer = shell.read_with(cx, |shell, _| shell.native_overlay.layer().cloned().unwrap());
    let palette = |cx: &mut VisualTestContext| layer.read_with(cx, |layer, _| match &layer.content { Content::Palette(p) => p.clone(), _ => panic!("not ⌘K") });
    // The keys are the layer's: its field has the window's focus, and what is typed filters.
    cx.update(|window, cx| assert!(layer.read(cx).focus_target(cx).is_focused(window)));
    assert_eq!(palette(cx).chosen().map(|i| i.id.clone()).as_deref(), Some("agent:beta"));
    cx.simulate_input("notes");
    let p = palette(cx);
    assert_eq!((p.query.as_str(), p.count(), p.chosen().map(|i| i.id.as_str())), ("notes", 1, Some("agent:beta")));
    cx.simulate_keystrokes("backspace backspace backspace backspace backspace");
    assert_eq!(palette(cx).query, "");
    // ↓ ↑ walk the rows; ⌥→ ⌥← and ⌃⇥ the filters, and never move the Bots.
    cx.simulate_keystrokes("down down");
    assert_eq!(palette(cx).active, 2);
    cx.simulate_keystrokes("up");
    assert_eq!(palette(cx).chosen().map(|i| i.id.clone()).as_deref(), Some("agent:alpha"));
    cx.simulate_keystrokes("alt-right");
    assert_eq!(palette(cx).filter, Filter::Only(Category::Agents));
    cx.simulate_keystrokes("alt-left ctrl-tab ctrl-shift-tab");
    assert_eq!(palette(cx).filter, Filter::All);
    // A setting, by its name and Invio: the palette closes, then Settings opens there.
    cx.simulate_input("appearance");
    assert_eq!(palette(cx).chosen().map(|i| i.id.clone()).as_deref(), Some("appearance"));
    cx.simulate_keystrokes("enter");
    frames(cx, &shell, 3);
    shell.read_with(cx, |shell, _| {
        assert!(shell.overlay.is_none() && shell.native_overlay.layer().is_none());
        assert_eq!(shell.settings.as_deref(), Some("appearance"));
    });
    assert_eq!(overlay_opens(&said(&mut wire)), 0);
    app.quit();
}

#[test]
fn overlay_cmd_k_again_and_escape_close_the_palette_and_a_chat_chosen_comes_in_front() {
    let mut app = TestAppContext::single();
    let (shell, cx, mut wire) = shell_window(&mut app);
    frames(cx, &shell, 3);
    // ⌘K again closes it; Esc too; the keys go back to the window.
    for close in ["cmd-k", "escape"] {
        cx.simulate_keystrokes("cmd-k");
        frames(cx, &shell, 2);
        assert_eq!(kind_of(&shell, cx), Some("palette"), "{close}");
        let layer = shell.read_with(cx, |shell, _| shell.native_overlay.layer().cloned().unwrap());
        cx.simulate_keystrokes(close);
        frames(cx, &shell, 3);
        shell.read_with(cx, |shell, _| assert!(shell.overlay.is_none() && shell.native_overlay.layer().is_none() && shell.native_overlay.window().is_none(), "{close}"));
        cx.update(|window, cx| assert!(!layer.read(cx).focus_target(cx).is_focused(window), "{close}: the layer's focus is given back"));
    }
    // A chat by its name and Invio: it comes in front, as its row in the sidebar brings it.
    cx.simulate_keystrokes("cmd-k");
    frames(cx, &shell, 2);
    cx.simulate_input("beta");
    cx.simulate_keystrokes("enter");
    frames(cx, &shell, 4);
    let beta = crate::front::Front::here("beta").unwrap();
    shell.read_with(cx, |shell, _| {
        assert!(shell.overlay.is_none());
        assert!(shell.current == beta || shell.pending.as_ref().is_some_and(|p| p.to == beta) || shell.switch.is_some(), "beta is coming in front");
    });
    assert_eq!(overlay_opens(&said(&mut wire)), 0);
    app.quit();
}

#[test]
fn overlay_the_image_viewer_is_native_zooms_with_its_keys_and_closes_with_escape() {
    let mut app = TestAppContext::single();
    let (shell, cx, mut wire) = shell_window(&mut app);
    frames(cx, &shell, 3);
    said(&mut wire);
    let image = |n: u32| json!({ "id": format!("0000000{n}-0000-4000-8000-000000000000"), "name": format!("prova {n}.png"), "size": 1, "type": "image/png" });
    shell.update(cx, |shell, cx| {
        shell.show_overlay(json!({ "kind": "image", "args": { "images": [image(1), image(2)], "index": 0 } }));
        cx.notify();
    });
    frames(cx, &shell, 3);
    assert_eq!(kind_of(&shell, cx), Some("viewer"));
    assert_eq!(overlay_opens(&said(&mut wire)), 0);
    shell.read_with(cx, |shell, _| assert!(!shell.surfaces.has(OVERLAY) && shell.native_overlay.window().is_some()));
    let layer = shell.read_with(cx, |shell, _| shell.native_overlay.layer().cloned().unwrap());
    // As if the core had given the picture.
    layer.update(cx, |layer, cx| {
        if let Content::Viewer(viewer) = &mut layer.content {
            viewer.natural = Some((400., 300.));
        }
        cx.notify();
    });
    let read = |cx: &mut VisualTestContext| layer.read_with(cx, |layer, _| match &layer.content { Content::Viewer(v) => (v.index, v.percent(layer.size), v.zoom.manual), _ => panic!("not the viewer") });
    assert_eq!(read(cx), (0, Some(100), false));
    cx.simulate_keystrokes("+");
    assert_eq!(read(cx), (0, Some(110), true));
    cx.simulate_keystrokes("= -");
    assert_eq!(read(cx), (0, Some(110), true));
    cx.simulate_keystrokes("0");
    assert_eq!(read(cx), (0, Some(100), false));
    // ⌘+ and ⌘0 are the picture's while the viewer shows, not the window's zoom.
    let zoom = shell.read_with(cx, |shell, _| shell.zoom);
    cx.simulate_keystrokes("cmd-=");
    frames(cx, &shell, 1);
    assert_eq!((read(cx).1, shell.read_with(cx, |shell, _| shell.zoom)), (Some(110), zoom));
    cx.simulate_keystrokes("cmd-0");
    frames(cx, &shell, 1);
    assert_eq!(read(cx), (0, Some(100), false));
    // → the image after: fitted again, to be read again.
    cx.simulate_keystrokes("right");
    assert_eq!(read(cx), (1, None, false));
    cx.simulate_keystrokes("escape");
    frames(cx, &shell, 3);
    shell.read_with(cx, |shell, _| assert!(shell.overlay.is_none() && shell.native_overlay.layer().is_none()));
    // No image to show: the layer is let go, and no page is asked for it either.
    shell.update(cx, |shell, cx| {
        shell.show_overlay(json!({ "kind": "image", "args": { "images": [], "index": 0 } }));
        cx.notify();
    });
    frames(cx, &shell, 3);
    shell.read_with(cx, |shell, _| assert!(shell.overlay.is_none() && shell.native_overlay.layer().is_none()));
    assert_eq!(overlay_opens(&said(&mut wire)), 0);
    app.quit();
}

#[test]
fn overlay_the_common_dialogs_are_native_and_answer_enter_and_escape() {
    let mut app = TestAppContext::single();
    let (shell, cx, mut wire) = shell_window(&mut app);
    frames(cx, &shell, 3);
    said(&mut wire);
    let dialog_of = |shell: &Entity<Shell>, cx: &mut VisualTestContext| {
        let layer = shell.read_with(cx, |shell, _| shell.native_overlay.layer().cloned().unwrap());
        (layer.clone(), layer.read_with(cx, |layer, _| match &layer.content { Content::Dialog(d) => d.clone(), _ => panic!("not a dialog") }))
    };
    // «Rinomina» from the chat's menu: the title in a field, all of it selected, typed over.
    shell.update(cx, |shell, cx| shell.sidebar_event(crate::sidebar::Event::Overlay(json!({ "kind": "rename", "args": { "conversationId": "alpha" } })), cx));
    frames(cx, &shell, 3);
    assert_eq!(kind_of(&shell, cx), Some("dialog"));
    let (layer, d) = dialog_of(&shell, cx);
    assert_eq!((d.title.as_str(), layer.read_with(cx, |layer, cx| layer.text(cx)).as_str()), ("Rinomina la chat", "Alpha plan"));
    cx.update(|window, cx| assert!(layer.read(cx).focus_target(cx).is_focused(window)));
    cx.simulate_input("Alpha plan");
    assert_eq!(layer.read_with(cx, |layer, cx| layer.text(cx)), "Alpha plan", "typing replaces the selection");
    // The same title: Invio closes it and asks the core nothing.
    cx.simulate_keystrokes("enter");
    frames(cx, &shell, 3);
    shell.read_with(cx, |shell, _| assert!(shell.overlay.is_none() && shell.native_overlay.layer().is_none()));
    // An empty title cannot be saved; Esc lets the dialog go.
    shell.update(cx, |shell, cx| {
        shell.show_overlay(json!({ "kind": "rename", "args": { "conversationId": "beta" } }));
        cx.notify();
    });
    frames(cx, &shell, 3);
    cx.simulate_keystrokes("backspace enter");
    frames(cx, &shell, 2);
    let (layer, d) = dialog_of(&shell, cx);
    assert_eq!((layer.read_with(cx, |layer, cx| layer.text(cx)).as_str(), d.busy), ("", false));
    cx.simulate_keystrokes("escape");
    frames(cx, &shell, 3);
    shell.read_with(cx, |shell, _| assert!(shell.overlay.is_none()));
    // «Elimina» on a Bot: a confirmation that destroys; Esc cancels it.
    shell.update(cx, |shell, cx| {
        shell.show_overlay(json!({ "kind": "bot.delete", "args": { "conversationId": "bot" } }));
        cx.notify();
    });
    frames(cx, &shell, 3);
    let (_, d) = dialog_of(&shell, cx);
    assert_eq!((d.title.as_str(), d.tone, d.field.is_none()), ("Elimina “Ada”", Tone::Danger, true));
    cx.simulate_keystrokes("escape");
    frames(cx, &shell, 3);
    shell.read_with(cx, |shell, _| assert!(shell.overlay.is_none()));
    // On a chat that is no Bot there is nothing to ask: the layer is let go.
    shell.update(cx, |shell, cx| {
        shell.show_overlay(json!({ "kind": "bot.delete", "args": { "conversationId": "alpha" } }));
        cx.notify();
    });
    frames(cx, &shell, 3);
    shell.read_with(cx, |shell, _| assert!(shell.overlay.is_none() && shell.native_overlay.layer().is_none()));
    // The shell's own: what went wrong (Invio and Esc both press its one button), a confirmation.
    for key in ["enter", "escape"] {
        shell.update(cx, |shell, cx| {
            shell.alert("Archivio", "Non si apre.");
            cx.notify();
        });
        frames(cx, &shell, 3);
        let (_, d) = dialog_of(&shell, cx);
        assert_eq!((d.title.as_str(), d.body.as_deref(), d.cancel), ("Archivio", Some("Non si apre."), None));
        cx.simulate_keystrokes(key);
        frames(cx, &shell, 3);
        shell.read_with(cx, |shell, _| assert!(shell.overlay.is_none(), "{key}"));
    }
    shell.update(cx, |shell, cx| {
        shell.confirm("Sicuro?", Some("Una riga."), "Procedi", false, None);
        cx.notify();
    });
    frames(cx, &shell, 3);
    assert_eq!(dialog_of(&shell, cx).1.action, "Procedi");
    cx.simulate_keystrokes("enter");
    frames(cx, &shell, 3);
    shell.read_with(cx, |shell, _| assert!(shell.overlay.is_none()));
    // Through all of it, never the overlay's page.
    assert_eq!(overlay_opens(&said(&mut wire)), 0);
    shell.read_with(cx, |shell, _| assert!(!shell.surfaces.has(OVERLAY)));
    app.quit();
}

#[test]
fn overlay_a_web_only_layer_opens_the_page_on_demand_and_lets_it_go_after() {
    let mut app = TestAppContext::single();
    let (shell, cx, mut wire) = shell_window(&mut app);
    frames(cx, &shell, 3);
    assert_eq!(overlay_opens(&said(&mut wire)), 0);
    // The Usage panel is the page's: opened now, told its layer, and no native layer.
    shell.update(cx, |shell, cx| {
        shell.show_overlay(json!({ "kind": "usage", "args": { "at": [10, 10, 30, 30] } }));
        cx.notify();
    });
    frames(cx, &shell, 3);
    let lines = said(&mut wire);
    assert_eq!(overlay_opens(&lines), 1, "{lines:?}");
    let open = lines.iter().find(|v| v["type"] == "surface.open" && v["id"].as_str().is_some_and(|id| id.starts_with(OVERLAY))).unwrap();
    assert_eq!(open["query"], serde_json::to_value(SurfaceQuery::Overlay).unwrap());
    let told = lines.iter().rfind(|v| v["type"] == "surface.context" && v["id"].as_str().is_some_and(|id| id.starts_with(OVERLAY)) && !v["context"]["overlay"].is_null()).expect("its layer is told");
    assert_eq!((told["context"]["overlay"]["kind"].as_str(), told["context"]["visible"].as_bool()), (Some("usage"), Some(true)));
    shell.read_with(cx, |shell, _| {
        assert!(shell.surfaces.has(OVERLAY) && shell.native_overlay.layer().is_none() && shell.native_overlay.window().is_none());
        assert!(shell.web_overlay().is_some() && shell.native_overlay().is_none());
    });
    // A native layer over the page still there: the page is told it shows none, the shell draws.
    cx.simulate_keystrokes("cmd-k");
    frames(cx, &shell, 3);
    assert_eq!(kind_of(&shell, cx), Some("palette"));
    let lines = said(&mut wire);
    assert_eq!(overlay_opens(&lines), 0);
    let told = lines.iter().rfind(|v| v["type"] == "surface.context" && v["id"].as_str().is_some_and(|id| id.starts_with(OVERLAY))).expect("the page is told");
    assert_eq!((told["context"]["visible"].as_bool(), told["context"]["overlay"].is_null()), (Some(false), true));
    cx.simulate_keystrokes("escape");
    frames(cx, &shell, 3);
    // With no layer of its own for a while, the page is let go.
    let away = crate::surface_policy::policy().settings_away;
    cx.executor().advance_clock(away + Duration::from_secs(1));
    frames(cx, &shell, 4);
    let lines = said(&mut wire);
    assert!(lines.iter().any(|v| v["type"] == "surface.close" && v["id"].as_str().is_some_and(|id| id.split('#').next() == Some(OVERLAY))), "{lines:?}");
    // And opened again when the next one is asked for.
    shell.update(cx, |shell, cx| {
        shell.show_overlay(json!({ "kind": "fork", "args": { "conversationId": "alpha" } }));
        cx.notify();
    });
    cx.executor().advance_clock(Duration::from_secs(5));
    frames(cx, &shell, 4);
    shell.read_with(cx, |shell, _| assert!(shell.web_overlay().is_some_and(|o| o["kind"] == "fork") && shell.native_overlay.layer().is_none()));
    app.quit();
}

#[test]
fn overlay_a_key_right_after_a_layer_is_asked_is_the_layers_and_focus_goes_back_after() {
    let mut app = TestAppContext::single();
    let (shell, cx, _wire) = shell_window(&mut app);
    frames(cx, &shell, 3);
    let before = cx.update(|window, cx| window.focused(cx));
    assert!(before.is_some(), "the window's own focus");
    // Asked for and typed at with no frame between: GPUI draws the window that changed before
    // it gives it the key, and the layer has the keys from that frame.
    shell.update(cx, |shell, cx| shell.sidebar_event(crate::sidebar::Event::Overlay(json!({ "kind": "search" })), cx));
    cx.simulate_input("be");
    let layer = shell.read_with(cx, |shell, _| shell.native_overlay.layer().cloned().expect("the layer is there for its first key"));
    assert_eq!(layer.read_with(cx, |layer, cx| layer.text(cx)), "be");
    // Another native layer in its place (a rename from the palette's chat): the keys are the
    // new layer's, and what had them before the first is still remembered.
    shell.update(cx, |shell, cx| {
        shell.show_overlay(json!({ "kind": "rename", "args": { "conversationId": "beta" } }));
        cx.notify();
    });
    cx.simulate_input("Gamma");
    let dialog = shell.read_with(cx, |shell, _| shell.native_overlay.layer().cloned().unwrap());
    assert_ne!(dialog.entity_id(), layer.entity_id());
    assert_eq!(dialog.read_with(cx, |layer, cx| layer.text(cx)), "Gamma", "the title, selected whole, typed over");
    assert_eq!(layer.read_with(cx, |layer, cx| layer.text(cx)), "be", "nothing more went to the layer replaced");
    frames(cx, &shell, 2);
    shell.read_with(cx, |shell, _| assert!(shell.native_overlay.window().is_some()));
    cx.simulate_keystrokes("escape");
    frames(cx, &shell, 3);
    // Closed: the window's focus is where it was before any layer, on neither layer's.
    cx.update(|window, cx| {
        assert!(!dialog.read(cx).focus_target(cx).is_focused(window) && !layer.read(cx).focus_target(cx).is_focused(window));
        assert_eq!(window.focused(cx), before);
    });
    shell.read_with(cx, |shell, _| assert!(shell.overlay.is_none() && shell.native_overlay.layer().is_none() && shell.native_overlay.window().is_none()));
    app.quit();
}

#[test]
fn overlay_the_palette_follows_the_chats_while_it_shows() {
    let mut app = TestAppContext::single();
    app.update(crate::kit::init);
    let (layer, cx, _) = layer_in_window(&mut app, Content::Palette(Palette::new(palette::items(&chats(), true, 0.))), Theme::flat_dark());
    let read = |cx: &mut VisualTestContext| layer.read_with(cx, |layer, _| match &layer.content { Content::Palette(p) => (p.query.clone(), p.filter, p.count(), p.chosen().map(|i| i.id.clone())), _ => panic!("not ⌘K") });
    layer.update(cx, |layer, cx| {
        layer.set_filter(Filter::Only(Category::Agents), cx);
        if let Content::Palette(palette) = &mut layer.content {
            palette.move_active(1, 400.);
        }
    });
    assert_eq!(read(cx), (String::new(), Filter::Only(Category::Agents), 3, Some("agent:alpha".into())));
    // A chat more, newer than all: a row more, the filter and the row in front as they were.
    let mut more = chats();
    more.push(chat("gamma", "Gamma", "/work/app", 99.));
    layer.update(cx, |layer, cx| layer.set_chats(&more, 0., cx));
    assert_eq!(read(cx), (String::new(), Filter::Only(Category::Agents), 4, Some("agent:alpha".into())));
    // The chat in front gone: the first row in front, never a row that is not there.
    more.retain(|c| c.id != "alpha");
    layer.update(cx, |layer, cx| layer.set_chats(&more, 0., cx));
    assert_eq!(read(cx), (String::new(), Filter::Only(Category::Agents), 3, Some("agent:gamma".into())));
    app.quit();
}

#[test]
fn overlay_a_native_layer_takes_the_pointer_from_every_page_under_it() {
    let mut app = TestAppContext::single();
    let (shell, cx, _wire) = shell_window(&mut app);
    frames(cx, &shell, 3);
    shell.update(cx, |shell, cx| {
        // A page of the chat in front, ready and placed over the workspace.
        shell.surfaces.test_open(&shell.helper, "chat:alpha", SurfaceQuery::Overlay);
        shell.surfaces.test_place_at("chat:alpha", Some(crate::surfaces::Place::at_home(0., 0., 2000., 2000.)));
        assert!(shell.surfaces.takes("chat:alpha", 600., 400.));
        shell.show_overlay(json!({ "kind": "error", "args": { "message": "x" } }));
        assert_eq!(shell.surface_at(600., 400.), None, "no page under a native layer takes a press");
        assert!(shell.modal(), "and the window is a layer's, as with the page's");
        shell.overlay = None;
        cx.notify();
    });
    app.quit();
}

#[test]
fn viewer_write_failure_keeps_the_destination_and_removes_partial_output() {
    use std::io::Write;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("photo.png");
    std::fs::write(&path, b"old").unwrap();
    assert!(atomic_save(&path, |f| {
        f.write_all(b"partial")?;
        Err(std::io::Error::other("disk full"))
    }).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), b"old");
    assert_eq!(dir.path().read_dir().unwrap().count(), 1);
    atomic_save(&path, |f| f.write_all(b"complete")).unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), b"complete");
    assert_eq!(file_name("photo.command", gpui::ImageFormat::Png), "photo.png");
    let a = private_picture(dir.path(), gpui::ImageFormat::Gif, b"first").unwrap();
    let b = private_picture(dir.path(), gpui::ImageFormat::Gif, b"second").unwrap();
    assert_eq!(a.parent(), Some(dir.path()));
    assert_eq!(a.extension().unwrap(), "gif");
    assert_ne!(a, b);
    assert_eq!(std::fs::read(a).unwrap(), b"first");
}

#[test]
fn quitting_waits_for_an_accepted_viewer_save() {
    let app = TestAppContext::single();
    let (release, wait) = std::sync::mpsc::channel();
    let (_barrier, mut done) = app.update(|cx| start_save(cx, move || {
        wait.recv().unwrap();
        std::thread::sleep(Duration::from_millis(25));
        Ok(())
    }).unwrap());
    assert!(done.try_recv().unwrap().is_none());
    release.send(()).unwrap();
    app.quit();
    assert!(done.try_recv().unwrap().unwrap().is_ok());
}

#[test]
fn image_limits_apply_before_frame_allocation() {
    let svg = br#"<svg xmlns="http://www.w3.org/2000/svg" width="1000000" height="500000"><rect width="1" height="1"/></svg>"#;
    let (image, natural) = decode_picture(svg, "image/svg+xml").unwrap();
    assert_eq!(natural, (1000000., 500000.));
    assert_eq!((image.size(0).width.0, image.size(0).height.0), (2048, 1024));
    assert!(decode_picture(svg, "image/png").is_none());
    fn gif(w: u16, count: usize) -> Vec<u8> {
        let mut bytes = b"GIF89a".to_vec();
        bytes.extend(w.to_le_bytes());
        bytes.extend(w.to_le_bytes());
        bytes.extend([0x80, 0, 0, 0, 0, 0, 255, 255, 255]);
        for _ in 0..count {
            bytes.extend([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0]);
        }
        bytes.push(0x3b);
        bytes
    }
    assert_eq!(decode_picture(&gif(1, 2), "image/gif").unwrap().0.frame_count(), 2);
    for bytes in [gif(u16::MAX, 1), gif(4096, 2), gif(1, MAX_GIF_FRAMES + 1)] {
        assert!(gif_budget(&bytes).is_none());
        assert!(decode_picture(&bytes, "image/gif").is_none());
    }
}

#[test]
fn web_overlay_escape_before_first_placement_releases_input() {
    let mut app = TestAppContext::single();
    let (shell, cx, _wire) = shell_window(&mut app);
    for pointer in [false, true] {
        shell.update(cx, |shell, cx| {
            shell.show_overlay(json!({ "kind": "usage" }));
            cx.notify();
        });
        frames(cx, &shell, 2);
        shell.read_with(cx, |shell, _| assert!(shell.web_overlay().is_some() && !shell.surfaces.is_ready(OVERLAY)));
        if pointer { cx.simulate_click(at(500., 200.), Default::default()); }
        else { cx.simulate_keystrokes("escape"); }
        frames(cx, &shell, 1);
        shell.read_with(cx, |shell, _| assert!(!shell.modal()));
    }
    app.quit();
}

#[test]
fn page_overlay_requests_cannot_create_or_replace_a_shell_confirmation() {
    let mut app = TestAppContext::single();
    let (shell, cx, _wire) = shell_window(&mut app);
    let call = dialog::Call { method: "example".into(), params: json!({"own":true}) };
    cx.update(|window, cx| shell.update(cx, |shell, cx| {
        shell.confirm("Continuare?", None, "Continua", false, Some(call.clone()));
        let wanted = shell.overlay.clone().unwrap();
        assert!(wanted["args"]["request"].is_null());
        for kind in ["confirm", "error"] {
            shell.request("chat:alpha", crate::protocol::Request::OverlayOpen {
                kind: kind.into(), args: Some(json!({"title":"Other","request":{"method":"other.call"}})),
            }, window, cx);
            assert_eq!(shell.overlay.as_ref(), Some(&wanted));
        }
        let Some(Content::Dialog(d)) = shell.native_content(&wanted) else { panic!("missing confirmation") };
        assert_eq!(d.decide(""), Decision::Send(call));
    }));
    app.quit();
}

#[test]
fn mirror_viewer_refuses_local_open_and_save_before_handoff() {
    let mut app = TestAppContext::single();
    app.update(crate::kit::init);
    for save in [false, true] {
        let (layer, cx, _events) = layer_in_window(&mut app, Content::Viewer(viewer_of((16., 16.), 1)), Theme::flat_dark());
        layer.update(cx, |layer, cx| {
            layer.local_files = false;
            if save { layer.save_picture(cx); } else { layer.open_picture(cx); }
            let Content::Dialog(ref d) = layer.content else { panic!("missing local-file refusal") };
            assert!(d.body.as_deref().unwrap().contains("questo computer"));
        });
    }
    app.quit();
}

// ── «Per dopo»'s forms ──────────────────────────────────────────────────────────

/// The form that shows in the shell's window, and its layer.
fn form_of(shell: &Entity<Shell>, cx: &mut VisualTestContext) -> (Entity<Layer>, Form) {
    let layer = shell.read_with(cx, |shell, _| shell.native_overlay.layer().cloned().expect("a native layer"));
    let form = layer.read_with(cx, |layer, _| match &layer.content { Content::Form(f) => f.clone(), _ => panic!("not a form") });
    (layer, form)
}

/// Which of the layer's fields has the shell's window's keys.
fn keys_in(layer: &Entity<Layer>, cx: &mut VisualTestContext) -> Option<usize> {
    cx.update(|window, cx| layer.read(cx).fields.iter().position(|f| gpui::Focusable::focus_handle(f.read(cx), cx).is_focused(window)))
}

fn texts(layer: &Entity<Layer>, cx: &mut VisualTestContext) -> Vec<String> {
    layer.read_with(cx, |layer, cx| layer.texts(cx))
}

fn ask_later(shell: &Entity<Shell>, cx: &mut VisualTestContext, kind: &str, id: &str) {
    shell.update(cx, |shell, cx| shell.sidebar_event(crate::sidebar::Event::Overlay(json!({ "kind": kind, "args": { "conversationId": id } })), cx));
}

fn saved_later(shell: &Entity<Shell>, cx: &mut VisualTestContext, id: &str) -> Option<cadrega_core_client::Later> {
    shell.read_with(cx, |shell, _| cadrega_sidebar::later_of(&shell.sidebar.replica.doc, id).cloned())
}

#[test]
fn overlay_the_later_forms_are_native_open_no_page_and_walk_their_fields_with_tab() {
    let mut app = TestAppContext::single();
    let (shell, cx, mut wire) = shell_window(&mut app);
    frames(cx, &shell, 3);
    said(&mut wire);
    let before = cx.update(|window, cx| window.focused(cx));
    for kind in ["later.when", "later.note"] {
        ask_later(&shell, cx, kind, "alpha");
        frames(cx, &shell, 3);
        assert_eq!(kind_of(&shell, cx), Some("form"), "{kind}");
        shell.read_with(cx, |shell, _| assert!(shell.native_overlay().is_some() && shell.web_overlay().is_none() && shell.native_overlay.window().is_some(), "{kind}"));
        cx.simulate_keystrokes("escape");
        frames(cx, &shell, 3);
        shell.read_with(cx, |shell, _| assert!(shell.overlay.is_none() && shell.native_overlay.layer().is_none(), "{kind}"));
    }
    // «Scegli…»: the day, the time and the note, the day's keys first; ⇥ and ⇧⇥ walk them
    // round, typing goes where the keys are, and no ⇥ goes into a field as text.
    ask_later(&shell, cx, "later.when", "alpha");
    frames(cx, &shell, 3);
    let (layer, form) = form_of(&shell, cx);
    assert_eq!((form.title.as_str(), form.chat_title.as_str(), form.fields.len()), ("Ricordamelo", "Alpha plan", 3));
    let (day, time) = form::remind_start(None, form.now());
    assert_eq!(texts(&layer, cx), [day.clone(), time.clone(), String::new()]);
    assert_eq!(keys_in(&layer, cx), Some(form::DAY));
    let mut walked = Vec::new();
    for key in ["tab", "tab", "tab", "shift-tab", "shift-tab", "shift-tab"] {
        cx.simulate_keystrokes(key);
        walked.push(keys_in(&layer, cx).unwrap());
    }
    assert_eq!(walked, [1, 2, 0, 2, 1, 0]);
    frames(cx, &shell, 2);
    assert_eq!(keys_in(&layer, cx), Some(0), "the window's frame keeps the field ⇥ chose");
    cx.simulate_keystrokes("tab tab");
    cx.simulate_input("perché sì");
    assert_eq!(texts(&layer, cx), [day, time, "perché sì".to_string()]);
    assert!(texts(&layer, cx).iter().all(|t| !t.contains('\t')));
    // Esc from the note: the form goes, the window's focus where it was before it.
    cx.simulate_keystrokes("escape");
    frames(cx, &shell, 3);
    shell.read_with(cx, |shell, _| assert!(shell.overlay.is_none() && shell.native_overlay.window().is_none()));
    assert_eq!(cx.update(|window, cx| window.focused(cx)), before);
    assert_eq!(overlay_opens(&said(&mut wire)), 0, "never the overlay's page");
    shell.read_with(cx, |shell, _| assert!(!shell.surfaces.has(OVERLAY)));
    // A fork is still the page's, from a turn or from a message.
    for args in [json!({ "conversationId": "alpha", "turn": { "id": "t" } }), json!({ "conversationId": "alpha", "item": { "id": "i" } })] {
        shell.update(cx, |shell, cx| {
            shell.show_overlay(json!({ "kind": "fork", "args": args }));
            cx.notify();
        });
        frames(cx, &shell, 3);
        shell.read_with(cx, |shell, _| assert!(shell.web_overlay().is_some_and(|o| o["kind"] == "fork") && shell.native_overlay.layer().is_none()));
        shell.update(cx, |shell, cx| {
            shell.overlay = None;
            cx.notify();
        });
        frames(cx, &shell, 2);
    }
    app.quit();
}

#[test]
fn overlay_a_later_form_says_a_wrong_field_under_it_and_saves_the_reminder_and_the_note() {
    let mut app = TestAppContext::single();
    let (shell, cx, mut wire) = shell_window(&mut app);
    frames(cx, &shell, 3);
    said(&mut wire);
    ask_later(&shell, cx, "later.when", "alpha");
    frames(cx, &shell, 3);
    let (layer, form) = form_of(&shell, cx);
    // A day that does not exist: said under the day, which keeps the keys; nothing saved.
    let year = 1970 + (form.now() / 31_556_952_000.) as i32 + 2;
    cx.simulate_input(&format!("31/02/{year}"));
    cx.simulate_keystrokes("enter");
    frames(cx, &shell, 3);
    let (_, form) = form_of(&shell, cx);
    assert_eq!(form.problem, Some((Some(form::DAY), "Questo giorno non esiste".to_string())));
    assert_eq!(keys_in(&layer, cx), Some(form::DAY));
    assert!(saved_later(&shell, cx, "alpha").is_none());
    // Edited, the day's error goes.
    cx.simulate_keystrokes("cmd-a");
    cx.simulate_input(&form::day_words(form.now()));
    let (_, form) = form_of(&shell, cx);
    assert_eq!(form.problem, None);
    // Today at midnight: past, said under the time, which takes the keys.
    cx.simulate_keystrokes("tab");
    cx.simulate_input("0:00");
    cx.simulate_keystrokes("shift-tab");
    assert_eq!(keys_in(&layer, cx), Some(form::DAY));
    cx.simulate_keystrokes("enter");
    frames(cx, &shell, 3);
    let (_, form) = form_of(&shell, cx);
    assert_eq!(form.problem, Some((Some(form::TIME), "Quest'ora è già passata".to_string())));
    assert_eq!(keys_in(&layer, cx), Some(form::TIME), "the keys back in the wrong field");
    // Right: tomorrow at nine with a note. Saved, the form goes, never through the page.
    let (tomorrow, nine) = form::remind_start(None, form.now());
    cx.simulate_keystrokes("shift-tab");
    cx.simulate_input(&tomorrow);
    cx.simulate_keystrokes("tab");
    cx.simulate_input(&nine);
    cx.simulate_keystrokes("tab");
    cx.simulate_input("Riprendere il piano");
    cx.simulate_keystrokes("enter");
    frames(cx, &shell, 3);
    shell.read_with(cx, |shell, _| assert!(shell.overlay.is_none() && shell.native_overlay.layer().is_none()));
    let saved = saved_later(&shell, cx, "alpha").expect("saved for later");
    assert_eq!((form::day_words(saved.until.unwrap()), form::time_words(saved.until.unwrap()), saved.note.as_deref()), (tomorrow, nine, Some("Riprendere il piano")));
    assert_eq!(overlay_opens(&said(&mut wire)), 0);
    app.quit();
}

#[test]
fn overlay_a_refused_later_save_keeps_the_form_open_as_written() {
    let mut app = TestAppContext::single();
    let (shell, cx, _wire) = shell_window(&mut app);
    frames(cx, &shell, 3);
    // Already 500 chats saved for later, none of them this one.
    shell.update(cx, |shell, _| {
        shell.sidebar.replica.doc.later = (0..cadrega_sidebar::LATER_LIMIT).map(|n| cadrega_core_client::Later { id: format!("x{n}"), at: 1., until: None, note: None }).collect();
    });
    ask_later(&shell, cx, "later.when", "alpha");
    frames(cx, &shell, 3);
    let (layer, _) = form_of(&shell, cx);
    cx.simulate_keystrokes("tab tab");
    cx.simulate_input("da non perdere");
    let written = texts(&layer, cx);
    cx.simulate_keystrokes("enter");
    frames(cx, &shell, 3);
    // Refused: the core's words in the form, the form open and as it was written.
    let (still, form) = form_of(&shell, cx);
    assert_eq!(still.entity_id(), layer.entity_id());
    assert_eq!(form.problem, Some((None, crate::sidebar::refusal_word("later_full").to_string())));
    assert_eq!(texts(&layer, cx), written);
    shell.read_with(cx, |shell, _| {
        assert!(shell.overlay.is_some() && shell.sidebar.notice.is_none(), "said in the form, not in the sidebar");
        assert_eq!(shell.sidebar.replica.doc.later.len(), cadrega_sidebar::LATER_LIMIT);
    });
    assert!(saved_later(&shell, cx, "alpha").is_none());
    // One let go meanwhile: the same form saves, and closes.
    shell.update(cx, |shell, _| {
        shell.sidebar.replica.doc.later.pop();
    });
    cx.simulate_keystrokes("enter");
    frames(cx, &shell, 3);
    shell.read_with(cx, |shell, _| assert!(shell.overlay.is_none()));
    assert_eq!(saved_later(&shell, cx, "alpha").and_then(|l| l.note).as_deref(), Some("da non perdere"));
    app.quit();
}

#[test]
fn overlay_the_note_form_takes_one_line_cuts_at_its_maximum_and_an_empty_note_takes_it_away() {
    let mut app = TestAppContext::single();
    let (shell, cx, _wire) = shell_window(&mut app);
    frames(cx, &shell, 3);
    shell.update(cx, |shell, _| {
        shell.sidebar.replica.doc.later = vec![cadrega_core_client::Later { id: "alpha".into(), at: 1., until: None, note: Some("vecchia".into()) }];
    });
    // Asked and typed at with no frame between: the form has the keys from its first.
    ask_later(&shell, cx, "later.note", "alpha");
    let (layer, form) = form_of(&shell, cx);
    assert_eq!((form.title.as_str(), texts(&layer, cx)), ("Nota", vec!["vecchia".to_string()]));
    // Lines pasted over the note, selected whole: one line.
    cx.write_to_clipboard(gpui::ClipboardItem::new_string("riga uno\r\nriga due\u{2028}tre".into()));
    cx.simulate_keystrokes("cmd-v");
    assert_eq!(texts(&layer, cx), ["riga uno riga due tre"]);
    // Past its maximum: cut there.
    cx.simulate_keystrokes("cmd-a");
    cx.simulate_input(&"n".repeat(cadrega_sidebar::LATER_NOTE + 40));
    assert_eq!(texts(&layer, cx)[0].len(), cadrega_sidebar::LATER_NOTE);
    // ⇥ with one field stays in it.
    cx.simulate_keystrokes("tab");
    assert_eq!(keys_in(&layer, cx), Some(0));
    // Emptied and saved: the note taken away, the chat still saved.
    cx.simulate_keystrokes("cmd-a backspace enter");
    frames(cx, &shell, 3);
    shell.read_with(cx, |shell, _| assert!(shell.overlay.is_none()));
    let saved = saved_later(&shell, cx, "alpha").expect("still saved");
    assert_eq!(saved.note, None);
    app.quit();
}

#[test]
fn overlay_each_later_field_lies_in_the_shells_window_where_the_sheet_shows_it() {
    use gpui::EntityInputHandler as _;
    let mut app = TestAppContext::single();
    let (shell, cx, _wire) = shell_window(&mut app);
    frames(cx, &shell, 3);
    ask_later(&shell, cx, "later.when", "alpha");
    frames(cx, &shell, 3);
    // Text in every field (an empty one lays out its placeholder, no character to find).
    cx.simulate_keystrokes("tab tab");
    cx.simulate_input("nota");
    cx.simulate_keystrokes("tab");
    frames(cx, &shell, 2);
    let (layer, form) = form_of(&shell, cx);
    let size = layer.read_with(cx, |layer, _| layer.size);
    let rects = form::text_rects(&form, size);
    assert_eq!(rects.len(), 3);
    // Each field's text in the shell's window is where the sheet draws its box: a point inside
    // its own box is a place in it (where the input method opens), one in another's is not.
    for (at, field) in layer.read_with(cx, |layer, _| layer.fields.clone()).into_iter().enumerate() {
        for (other, [x, y, w, h]) in rects.iter().enumerate() {
            // Its first character: where the line starts in the box.
            let inside = gpui::point(px(x + 3_f32.min(*w)), px(y + h / 2.));
            let found = cx.update(|window, cx| field.update(cx, |f, cx| f.character_index_for_point(inside, window, cx)));
            assert_eq!(found.is_some(), at == other, "field {at} at the box of {other}");
        }
    }
    // An error under the row moves the note down: its field follows on the next frame.
    cx.simulate_input("99/99");
    cx.simulate_keystrokes("enter");
    frames(cx, &shell, 3);
    let (_, form) = form_of(&shell, cx);
    let [x, y, w, h] = form::text_rects(&form, size)[form::NOTE];
    let note = layer.read_with(cx, |layer, _| layer.fields[form::NOTE].clone());
    let found = cx.update(|window, cx| note.update(cx, |f, cx| f.character_index_for_point(gpui::point(px(x + 3_f32.min(w)), px(y + h / 2.)), window, cx)));
    assert!(found.is_some(), "the note's field moved with its box");
    app.quit();
}

#[test]
fn overlay_styling_the_later_forms_draw_in_flat_and_fume_light_and_dark_at_100_110_125() {
    let mut app = TestAppContext::single();
    app.update(crate::kit::init);
    let state = cadrega_core_client::SidebarState::default();
    for (name, theme) in themes().into_iter().chain([("flat dark glass", Theme::new(&Appearance::default(), StyleDoc::flat(), Mode::Dark))]) {
        for zoom in [1., 1.1, 1.25] {
            for kind in ["later.when", "later.note"] {
                let made = form::of(kind, &json!({ "conversationId": "alpha" }), &chats(), &state, form::wall_ms(), true).unwrap();
                let (layer, cx, asked) = layer_in_window(&mut app, Content::Form(made), theme.clone());
                cx.update(|window, _| window.set_zoom(zoom));
                cx.run_until_parked();
                // A wrong field, a refusal on two lines, the keys in another field: all drawn,
                // every field inside the sheet.
                layer.update(cx, |layer, cx| {
                    if let Content::Form(form) = &mut layer.content {
                        form.problem = Some((Some(0), "Quest'ora non c'è quel giorno: cambia l'ora legale".into()));
                    }
                    cx.notify();
                });
                cx.run_until_parked();
                layer.update(cx, |layer, cx| {
                    layer.refused(crate::sidebar::refusal_word("later_unsaveable"), cx);
                    let last = layer.fields.len() - 1;
                    layer.focus_field(last, true, cx);
                });
                cx.run_until_parked();
                layer.read_with(cx, |layer, _| {
                    let Content::Form(form) = &layer.content else { panic!("a form") };
                    let [x, y, w, h] = form.sheet_rect(layer.size);
                    for [fx, fy, fw, fh] in form.field_boxes(layer.size) {
                        assert!(fx >= x && fy >= y && fx + fw <= x + w && fy + fh <= y + h, "{name} {kind} at {zoom}");
                    }
                    assert_eq!(layer.theme.mode, theme.mode, "{name} {kind} at {zoom}");
                });
                assert!(asked.borrow().is_empty(), "drawing asks nothing: {name} {kind} at {zoom}");
            }
        }
    }
    app.quit();
}

#[test]
fn overlay_cmd_k_open_artifacts_is_idempotent_and_brings_artifacts_in_front() {
    let mut app = TestAppContext::single();
    let (shell, cx, _) = shell_window(&mut app);
    frames(cx, &shell, 3);
    // 1. From a chat, ⌘K → «Apri Artefatti» opens Artefatti on the new chat page.
    cx.simulate_keystrokes("cmd-k");
    frames(cx, &shell, 2);
    cx.simulate_input("apri artefatti");
    cx.simulate_keystrokes("enter");
    frames(cx, &shell, 4);
    shell.read_with(cx, |shell, _| {
        assert!(shell.overlay.is_none());
        assert!(shell.sidebar.artifacts, "first ⌘K → Apri Artefatti opens Artefatti");
        assert!(shell.current == crate::front::Front::new_chat() || shell.pending.as_ref().is_some_and(|p| p.to == crate::front::Front::new_chat()));
    });
    // Settle on new_chat with Artefatti active.
    shell.update(cx, |shell, cx| {
        shell.current = crate::front::Front::new_chat();
        shell.pending = None;
        shell.sidebar.artifacts = true;
        cx.notify();
    });
    frames(cx, &shell, 2);
    // 2. While Artefatti is already open, ⌘K → «Apri Artefatti» keeps it open (never closes it).
    cx.simulate_keystrokes("cmd-k");
    frames(cx, &shell, 2);
    cx.simulate_input("apri artefatti");
    cx.simulate_keystrokes("enter");
    frames(cx, &shell, 3);
    shell.read_with(cx, |shell, _| {
        assert!(shell.overlay.is_none());
        assert!(shell.sidebar.artifacts, "⌘K → Apri Artefatti must stay idempotent when already open");
        assert_eq!(shell.current, crate::front::Front::new_chat());
    });
    // 3. The web overlay's idempotent `artifacts.open` request keeps Artefatti open and dismisses Settings.
    shell.update(cx, |shell, cx| {
        shell.open_settings(Some("appearance".into()), cx);
    });
    frames(cx, &shell, 2);
    shell.update(cx, |shell, cx| {
        shell.shortcut("artifacts.open", false, false, false, false, cx);
    });
    frames(cx, &shell, 2);
    shell.read_with(cx, |shell, _| {
        assert!(shell.settings.is_none(), "Apri Artefatti dismisses Settings to bring Artefatti in front");
        assert!(shell.sidebar.artifacts, "web overlay artifacts.open keeps Artefatti open");
        assert_eq!(shell.current, crate::front::Front::new_chat());
    });
    // 4. Direct ⌥⌘A still toggles Artefatti back to New Chat when unobstructed in front.
    cx.simulate_keystrokes("alt-cmd-a");
    frames(cx, &shell, 2);
    shell.read_with(cx, |shell, _| {
        assert!(!shell.sidebar.artifacts, "⌥⌘A toggles Artefatti off when already in front");
    });
    app.quit();
}

// ── The dialogs as the confirmation sheet (kit/confirm.rs) ───────────────────────

/// A drawn thing's edges: left, top, right, bottom.
fn drawn(cx: &mut VisualTestContext, part: &'static str) -> Option<(f32, f32, f32, f32)> {
    cx.debug_bounds(part).map(|b| {
        let (x, y) = (f32::from(b.origin.x), f32::from(b.origin.y));
        (x, y, x + f32::from(b.size.width), y + f32::from(b.size.height))
    })
}

#[test]
fn a_dialog_is_the_confirmation_sheet_as_tall_as_its_words() {
    use crate::kit::confirm;
    let near = |a: f32, b: f32| (a - b).abs() <= 0.5;
    let mut app = TestAppContext::single();
    app.update(crate::kit::init);
    let long = "Le 4 chat del progetto vanno nel Cestino. I file su disco non vengono toccati, e il progetto si può ripristinare dal Cestino finché non lo si svuota.";
    let cases = [
        // What destroys: the red signal, a red capsule.
        (dialog::of("confirm", &json!({ "title": "Eliminare il progetto?", "body": long, "action": "Elimina progetto", "danger": true }), &[]).unwrap(), Some((confirm::Tone::Danger, "alert"))),
        // A Bot's deletion: the bin.
        (dialog::of("bot.delete", &json!({ "conversationId": "bot" }), &chats()).unwrap(), Some((confirm::Tone::Danger, "trash"))),
        // A plain choice: neutral, the pearl confirms.
        (dialog::of("confirm", &json!({ "title": "Sicuro?" }), &[]).unwrap(), Some((confirm::Tone::Neutral, "info"))),
        // What went wrong: amber, one capsule.
        (dialog::of("error", &json!({ "message": "Il core non risponde." }), &[]).unwrap(), Some((confirm::Tone::Caution, "alert"))),
    ];
    for (dialog, signal) in cases {
        assert_eq!(dialog.signal(), signal, "{}", dialog.title);
        let (said, has_body, has_cancel) = (dialog.title.clone(), dialog.body.is_some(), dialog.cancel.is_some());
        let (layer, cx, _) = layer_in_window(&mut app, Content::Dialog(dialog), Theme::flat_dark());
        let window = layer.read_with(cx, |layer, _| layer.size);
        let sheet = drawn(cx, "dialog-sheet").expect("the sheet");
        // 440 wide (or the window less its margins), in the middle of the window.
        let width = confirm::WIDTH.min(window.0 - 32.);
        assert!(near(sheet.2 - sheet.0, width) && near((sheet.0 + sheet.2) / 2., window.0 / 2.) && near((sheet.1 + sheet.3) / 2., window.1 / 2.), "{said}: {sheet:?} in {window:?}");
        // The signal: 28 square in the margin of 20; the title beside it.
        let tile = drawn(cx, "confirm-signal").expect("the signal");
        assert!(near(tile.0, sheet.0 + 20.) && near(tile.1, sheet.1 + 20.) && near(tile.2 - tile.0, 28.) && near(tile.3 - tile.1, 28.), "{said}: {tile:?}");
        let title = drawn(cx, "confirm-title").expect("the title");
        assert!(near(title.0, sheet.0 + 60.) && title.1 >= tile.1 - 0.5, "{said}: {title:?}");
        // The capsules: 36 high, the one that confirms at the right margin, «Annulla» 8 before it.
        let action = drawn(cx, "dialog-action").expect("the action");
        assert!(near(action.3 - action.1, 36.) && near(action.2, sheet.2 - 20.), "{said}: {action:?}");
        match drawn(cx, "dialog-cancel") {
            Some(cancel) => {
                assert!(has_cancel && near(cancel.1, action.1) && near(cancel.3 - cancel.1, 36.) && near(cancel.2 + 8., action.0), "{said}: {cancel:?} {action:?}");
            }
            None => assert!(!has_cancel, "{said}"),
        }
        // As tall as its words: under the capsules the margin, over them the gap of 20 and
        // what the words came to. No height of its own.
        assert!(near(sheet.3 - action.3, 20.), "{said}: {} under the capsules", sheet.3 - action.3);
        let over = match drawn(cx, "confirm-body") {
            Some(body) => {
                assert!(has_body && near(body.0, sheet.0 + 60.) && near(body.2, sheet.2 - 20.) && near(body.1, title.1.max(tile.3).max(title.3) + 6.), "{said}: {body:?} under {title:?}");
                body.3
            }
            None => {
                assert!(!has_body, "{said}");
                tile.3.max(title.3)
            }
        };
        assert!(near(action.1, over + 20.), "{said}: the capsules {action:?} 20 under {over}");
    }
}

#[test]
fn a_dialog_with_a_field_keeps_the_field_where_the_shell_s_window_has_it() {
    use crate::kit::confirm;
    let near = |a: f32, b: f32| (a - b).abs() <= 0.5;
    let mut app = TestAppContext::single();
    app.update(crate::kit::init);
    let renamed = dialog::of("rename", &json!({ "conversationId": "alpha" }), &chats()).unwrap();
    assert_eq!(renamed.signal(), None, "a form, not a confirmation: no signal");
    for error in [None, Some("Titolo non valido".to_string())] {
        let (layer, cx, _) = layer_in_window(&mut app, Content::Dialog(Dialog { error: error.clone(), ..renamed.clone() }), Theme::flat_dark());
        let field = layer.read_with(cx, |layer, _| super::view::field_rect(layer)).expect("its field");
        let sheet = drawn(cx, "dialog-sheet").expect("the sheet");
        assert!(drawn(cx, "confirm-signal").is_none());
        assert!(near(sheet.2 - sheet.0, confirm::WIDTH.min(layer.read_with(cx, |layer, _| layer.size.0) - 32.)));
        // The field's text band: under the margin, the title's line of 22 and its gap of 14,
        // inside the field's border and padding.
        assert!(near(field[0], sheet.0 + 20. + 12.) && near(field[1], sheet.1 + 20. + 22. + 14.) && near(field[3], dialog::FIELD), "{field:?} in {sheet:?}");
        // The sheet drawn is the one the field was laid for: the capsules 20 under the field
        // (and what went wrong), the margin under them.
        let (cancel, action) = (drawn(cx, "dialog-cancel").expect("«Annulla»"), drawn(cx, "dialog-action").expect("«Salva»"));
        let under_field = field[1] + field[3] + if error.is_some() { 8. + 18. } else { 0. };
        assert!(near(action.1, under_field + 20.) && near(cancel.1, action.1), "{action:?} under {under_field}");
        assert!(near(action.3 - action.1, 36.) && near(action.2, sheet.2 - 20.) && near(cancel.2 + 8., action.0) && near(sheet.3 - action.3, 20.), "{cancel:?} {action:?} in {sheet:?}");
    }
}
