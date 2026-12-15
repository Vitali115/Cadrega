//! Contract T1: the style THIS window shows, told to the pages of another Computer drawn in it
//! (`Shell::tell_window_look`, `surfaceContextSchema.style`), never that Computer's.
use super::*;
use std::io::Read;

/// The styles that ship with the app, as the TypeScript writes them (contracts `CERTIFIED_STYLES`).
fn certified_json() -> Vec<serde_json::Value> {
    serde_json::from_str(include_str!("../kit/data/certified-styles.json")).unwrap()
}

/// Two JSON values alike, a number being the same number whether written 0 or 0.0.
fn same(a: &serde_json::Value, b: &serde_json::Value) -> bool {
    use serde_json::Value::*;
    match (a, b) {
        (Number(x), Number(y)) => x.as_f64() == y.as_f64(),
        (Array(x), Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(x, y)| same(x, y)),
        (Object(x), Object(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w))),
        _ => a == b,
    }
}

fn doc(value: &serde_json::Value) -> cadrega_core_client::StyleDoc {
    serde_json::from_value(value.clone()).unwrap()
}

/// A custom style of this Mac's: Fumé copied, its chat's ground darker, by the person.
fn custom() -> serde_json::Value {
    let mut custom = certified_json()[1].clone();
    custom["id"] = json!("custom-notte");
    custom["name"] = json!("Notte");
    custom["kind"] = json!("custom");
    custom["basedOn"] = json!("fume");
    custom["revision"] = json!(3);
    custom["updatedBy"] = json!({ "kind": "agent", "conversationId": "c1" });
    custom["materials"]["page"]["fill"] = json!({ "top": "#0e0e0e" });
    custom
}

#[test]
fn the_style_a_remote_page_is_told_is_the_document_the_contract_reads() {
    // What the shell holds is the core's document read into Rust and written back: it must come out
    // as the TypeScript wrote it (the page's schema is strict), keys, optional words and all.
    for written in certified_json().into_iter().chain([custom()]) {
        let told = serde_json::to_value(doc(&written)).unwrap();
        assert!(same(&told, &written), "{}:\n{told}\n{written}", written["id"]);
    }
    // A certified style says no `basedOn`: none is written (the schema has no null for it).
    let fume = serde_json::to_value(doc(&certified_json()[1])).unwrap();
    assert!(fume.get("basedOn").is_none());
}

#[test]
fn a_remote_page_is_told_this_windows_style_once_and_again_when_it_changes() {
    let mut cx = gpui::TestAppContext::single();
    cx.update(crate::app::init_test);
    let (local, mut wire) = Helper::piped();
    let (fume, notte) = (certified_json()[1].clone(), custom());
    let handle = cx.add_window(|_, cx| {
        let mut shell = Shell::new(local, cx);
        let fixture = serde_json::from_value(json!({
            "bootstrap": { "conversations": [], "approvals": [], "providers": [], "defaultCwd": "/test" },
            "style": fume,
        }))
        .unwrap();
        shell.load_fixture(fixture);
        shell
    });
    let pin = crate::front::Pin::new(&"K".repeat(43)).unwrap();
    let page = crate::computer_helpers::page_of(&pin);
    handle
        .update(&mut cx, |shell, window, _| {
            // The window's first frame built the theme (`restyle`, each frame): the style in use is said.
            assert!(same(shell.window_style(), &fume), "Fumé, as the core's document");
            shell.restyle(window);
            assert!(same(shell.window_style(), &fume), "unchanged, the same");
            shell.surfaces.open(&shell.helper, &page, crate::protocol::SurfaceQuery::Composer, (500., 400.));
            let tell = |shell: &mut Shell| {
                let mut context = json!({ "visible": true });
                shell.tell_window_look(&mut context);
                assert_eq!(context["theme"], json!(shell.window_theme()));
                shell.surfaces.context(&shell.helper, &page, context);
            };
            tell(shell);
            // Each frame tells it again: unchanged, nothing is sent.
            tell(shell);
            tell(shell);
            // Settings › Stili: a custom style, then none (Flat).
            shell.model.as_mut().unwrap().style = Some(doc(&notte));
            shell.restyle(window);
            assert!(same(shell.window_style(), &notte));
            tell(shell);
            tell(shell);
            shell.model.as_mut().unwrap().style = None;
            shell.restyle(window);
            assert_eq!(shell.window_style(), &serde_json::Value::Null);
            tell(shell);
        })
        .unwrap();
    let mut data = String::new();
    wire.set_nonblocking(true).unwrap();
    if let Err(e) = wire.read_to_string(&mut data) {
        assert_eq!(e.kind(), std::io::ErrorKind::WouldBlock);
    }
    let styles: Vec<serde_json::Value> = data
        .lines()
        .map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap())
        .filter(|m| m["type"] == "surface.context" && m["id"].as_str().is_some_and(|id| id.starts_with(page.as_str())))
        .filter_map(|m| m["context"].get("style").cloned())
        .collect();
    assert_eq!(styles.len(), 3, "{styles:?}");
    assert!(same(&styles[0], &fume));
    assert!(same(&styles[1], &notte));
    assert_eq!(styles[2], serde_json::Value::Null);
    cx.quit();
}

/// This Mac's appearance as the core keeps it: the dark palette set by hand (a darker ground than
/// Cadrega's), the light one a preset, the menus' glass, a view and a provider's colour.
fn appearance_doc(surface: &str) -> serde_json::Value {
    json!({
        "theme": "dark",
        "sidebar": { "enabled": false, "intensity": 100 },
        "center": { "enabled": false, "intensity": 100 },
        "panels": { "enabled": false, "intensity": 100 },
        "menus": { "enabled": true, "intensity": 50 },
        "font": "inter",
        "themes": {
            "dark": { "preset": "custom", "accent": "#339cff", "surface": surface, "ink": "#dedede", "contrast": 50 },
            "light": { "preset": "vercel", "accent": "#006aff", "surface": "#ffffff", "ink": "#171717", "contrast": 40 }
        },
        "timelineIcons": false,
        "transcriptView": "reasoning",
        "providers": { "order": [], "colors": { "claude:a": "coral" }, "hidden": [] }
    })
}

#[test]
fn the_appearance_a_remote_page_is_told_is_the_look_alone() {
    let mut doc = appearance_doc("#0d0d0d");
    doc["language"] = json!("en");
    let read: cadrega_core_client::Appearance = serde_json::from_value(doc.clone()).unwrap();
    let look = window_look(&serde_json::to_value(&read).unwrap());
    let keys: Vec<&str> = look.as_object().unwrap().keys().map(String::as_str).collect();
    assert_eq!(keys.len(), 8, "{keys:?}");
    for key in ["language", "sidebar", "center", "panels", "menus", "font", "themes", "timelineIcons"] {
        assert!(same(&look[key], &doc[key]), "{key}: {} against {}", look[key], doc[key]);
    }
    // Its light or dark is the context's `theme`; the views, the providers are no look.
    for key in ["theme", "transcriptView", "transcriptViews", "providers", "doubleCommand", "panoramica"] {
        assert!(look.get(key).is_none(), "{key} told");
    }
    assert_eq!(window_look(&json!(null)), serde_json::Value::Null);
}

#[test]
fn a_remote_page_is_told_this_windows_appearance_once_and_again_when_it_changes() {
    let mut cx = gpui::TestAppContext::single();
    cx.update(crate::app::init_test);
    let (local, mut wire) = Helper::piped();
    let (notte, nera) = (appearance_doc("#0d0d0d"), appearance_doc("#050505"));
    let handle = cx.add_window(|_, cx| {
        let mut shell = Shell::new(local, cx);
        let fixture = serde_json::from_value(json!({
            "bootstrap": { "conversations": [], "approvals": [], "providers": [], "defaultCwd": "/test" },
            "appearance": notte,
        }))
        .unwrap();
        shell.load_fixture(fixture);
        shell
    });
    let pin = crate::front::Pin::new(&"K".repeat(43)).unwrap();
    let page = crate::computer_helpers::page_of(&pin);
    handle
        .update(&mut cx, |shell, window, _| {
            shell.restyle(window);
            assert!(same(&shell.window_appearance()["themes"], &notte["themes"]), "this Mac's palettes, as the core's document");
            shell.surfaces.open(&shell.helper, &page, crate::protocol::SurfaceQuery::Composer, (500., 400.));
            let tell = |shell: &mut Shell| {
                let mut context = json!({ "visible": true });
                shell.tell_window_look(&mut context);
                shell.surfaces.context(&shell.helper, &page, context);
            };
            tell(shell);
            // Each frame tells it again: unchanged, nothing is sent.
            tell(shell);
            // Settings › Appearance › Theme: a darker ground still.
            shell.model.as_mut().unwrap().appearance = Some(serde_json::from_value(nera.clone()).unwrap());
            shell.restyle(window);
            tell(shell);
            tell(shell);
            // A view chosen elsewhere is no look: nothing is told again for it.
            let mut viewed = nera.clone();
            viewed["transcriptView"] = json!("detailed");
            shell.model.as_mut().unwrap().appearance = Some(serde_json::from_value(viewed).unwrap());
            shell.restyle(window);
            tell(shell);
            // Language alone changes the window context once.
            shell.model.as_mut().unwrap().appearance.as_mut().unwrap().language = Some("en".into());
            shell.restyle(window);
            tell(shell);
            tell(shell);
            // None (no appearance read): null, Cadrega's own on the page.
            shell.model.as_mut().unwrap().appearance = None;
            shell.restyle(window);
            tell(shell);
        })
        .unwrap();
    let mut data = String::new();
    wire.set_nonblocking(true).unwrap();
    if let Err(e) = wire.read_to_string(&mut data) {
        assert_eq!(e.kind(), std::io::ErrorKind::WouldBlock);
    }
    let told: Vec<serde_json::Value> = data
        .lines()
        .map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap())
        .filter(|m| m["type"] == "surface.context" && m["id"].as_str().is_some_and(|id| id.starts_with(page.as_str())))
        .filter_map(|m| m["context"].get("appearance").cloned())
        .collect();
    assert_eq!(told.len(), 4, "{told:?}");
    assert!(same(&told[0]["themes"], &notte["themes"]));
    assert_eq!(told[0]["themes"]["dark"]["surface"], json!("#0d0d0d"));
    assert_eq!(told[1]["themes"]["dark"]["surface"], json!("#050505"));
    assert!(told[0].get("transcriptView").is_none());
    assert_eq!(told[2]["language"], "en");
    assert_eq!(told[3], serde_json::Value::Null);
    cx.quit();
}
