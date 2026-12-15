//! The client against the contracts. fixtures/contracts.json is written from the zod schemas
//! and the certified styles by scripts/core-client/write-fixtures.mjs; a contracts test fails when
//! it is older than they are. Here: zod's defaults are the client's, every field of a sample
//! holding every field comes back as it went, every enum value reads, and the styles resolve
//! to the colours the stylesheets get.
use cadrega_core_client::*;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

fn fixtures() -> Value {
    serde_json::from_str(include_str!("../fixtures/contracts.json")).expect("fixtures/contracts.json")
}

/// The first place two values differ, numbers compared as JavaScript does (474 is 474.0).
fn difference(actual: &Value, expected: &Value, path: &str) -> Option<String> {
    match (actual, expected) {
        (Value::Number(a), Value::Number(e)) if a.as_f64() == e.as_f64() => None,
        (Value::Array(a), Value::Array(e)) if a.len() == e.len() => {
            a.iter().zip(e).enumerate().find_map(|(i, (a, e))| difference(a, e, &format!("{path}[{i}]")))
        }
        (Value::Object(a), Value::Object(e)) => {
            let mut keys: Vec<&String> = a.keys().chain(e.keys()).collect();
            keys.sort();
            keys.dedup();
            keys.into_iter().find_map(|key| match (a.get(key), e.get(key)) {
                (Some(a), Some(e)) => difference(a, e, &format!("{path}.{key}")),
                (a, e) => Some(format!("{path}.{key}: the client has {a:?}, the contracts {e:?}")),
            })
        }
        _ if actual == expected => None,
        _ => Some(format!("{path}: the client has {actual}, the contracts {expected}")),
    }
}

fn assert_same(actual: impl Serialize, expected: &Value, what: &str) {
    let actual = serde_json::to_value(actual).unwrap();
    if let Some(difference) = difference(&actual, expected, what) {
        panic!("{difference}");
    }
}

fn read<T: DeserializeOwned>(value: &Value, what: &str) -> T {
    serde_json::from_value(value.clone()).unwrap_or_else(|error| panic!("{what} does not read: {error}"))
}

#[test]
fn defaults_are_zods() {
    let f = fixtures();
    assert_same(WorkspaceState::default(), &f["schemas"]["workspaceState"]["defaults"], "workspaceState");
    assert_same(SidebarState::default(), &f["schemas"]["sidebarState"]["defaults"], "sidebarState");
    assert_same(Appearance::default(), &f["schemas"]["appearance"]["defaults"], "appearance");
    // What the core sends for a file written before a field existed reads as zod would fill it.
    assert_same(read::<Appearance>(&serde_json::json!({}), "{}"), &f["schemas"]["appearance"]["defaults"], "appearance from {}");
}

#[test]
fn every_field_of_the_samples_comes_back() {
    let f = fixtures();
    let sample = &f["schemas"]["workspaceState"]["sample"];
    let workspace: WorkspaceState = read(sample, "workspaceState");
    // Unknown fields would be kept and written back, so they must be none: the client knows them all.
    assert!(workspace.extra.is_empty(), "workspaceState fields the client does not know: {:?}", workspace.extra);
    for tab in &workspace.tabs {
        assert!(tab.extra.is_empty(), "tab fields the client does not know: {:?}", tab.extra);
    }
    for layout in workspace.layouts.iter().flat_map(|layouts| layouts.values()) {
        assert!(layout.extra.is_empty(), "layout fields the client does not know: {:?}", layout.extra);
    }
    assert_same(&workspace, sample, "workspaceState");

    let sample = &f["schemas"]["sidebarState"]["sample"];
    let sidebar: SidebarState = read(sample, "sidebarState");
    assert!(sidebar.extra.is_empty(), "sidebarState fields the client does not know: {:?}", sidebar.extra);
    assert_same(&sidebar, sample, "sidebarState");

    let sample = &f["schemas"]["appearance"]["sample"];
    let appearance: Appearance = read(sample, "appearance");
    assert!(appearance.extra.is_empty(), "appearance fields the client does not know: {:?}", appearance.extra);
    assert_same(&appearance, sample, "appearance");

    let sample = &f["schemas"]["styleDoc"]["sample"];
    assert_same(read::<StyleDoc>(sample, "styleDoc"), sample, "styleDoc");
}

/// An enum value reads, and is written back as it was.
fn reads_as<T: Serialize + DeserializeOwned>(value: &Value) -> Result<(), String> {
    let typed: T = serde_json::from_value(value.clone()).map_err(|error| error.to_string())?;
    let back = serde_json::to_value(typed).unwrap();
    if &back == value { Ok(()) } else { Err(format!("{value} is written back as {back}")) }
}

fn enum_value(schema: &str, path: &str, value: &Value) -> Result<(), String> {
    match (schema, path) {
        ("workspaceState", "view" | "layouts{}.view") => reads_as::<PanelView>(value),
        ("workspaceState", "floating.anchor") => reads_as::<FloatingAnchor>(value),
        ("workspaceState", "tabs[].type") => reads_as::<TabKind>(value),
        ("workspaceState", "tabs[].review.scope") => reads_as::<ReviewScope>(value),
        ("workspaceState", "tabs[].voice.mode") => reads_as::<VoiceTabMode>(value),
        ("sidebarState", "bots") => reads_as::<BotsPlace>(value),
        ("sidebarState", "view.groupBy") => reads_as::<SidebarGroupBy>(value),
        ("sidebarState", "view.sortBy") => reads_as::<SidebarSortBy>(value),
        ("sidebarState", "view.direction") => reads_as::<SortDirection>(value),
        ("sidebarState", "view.filter") => reads_as::<SidebarFilter>(value),
        ("appearance", "theme") => reads_as::<Theme>(value),
        ("appearance", "font") => reads_as::<UiFont>(value),
        ("appearance", "canvasToolbar") => reads_as::<CanvasToolbar>(value),
        ("appearance", "movesetWalk") => reads_as::<MovesetWalk>(value),
        ("appearance", "panoramica.preset") => reads_as::<PanoramicaPreset>(value),
        ("appearance", "transcriptView" | "transcriptViews{}") => reads_as::<TranscriptView>(value),
        ("appearance", "planPlacement") => reads_as::<PlanPlacement>(value),
        // Forward-compatible locale preference kept as Option<String> in Appearance::language.
        ("appearance", "language") => reads_as::<String>(value),
        ("styleDoc", path) if path.ends_with(".material") => reads_as::<MaterialId>(value),
        ("styleDoc", "exceptions{key}") => reads_as::<StyleComponent>(value),
        ("styleDoc", "shapes.run") => reads_as::<RunShape>(value),
        ("styleDoc", "shapes.corners") => reads_as::<Corners>(value),
        ("styleDoc", "shapes.selection") => reads_as::<SelectionShape>(value),
        ("styleDoc", "shapes.views") => reads_as::<ViewsShape>(value),
        ("styleDoc", "kind") => reads_as::<StyleKind>(value),
        ("orchestraSettings", "forkChats") => reads_as::<ForkChats>(value),
        ("orchestraSettings", "deliver") => reads_as::<OrchestraDeliver>(value),
        // The shell reads none of these: kept as they come, in `OrchestraSettings::rest`.
        ("orchestraSettings", "size" | "answers" | "accounts") => Ok(()),
        _ => Err("a new enum: give it a Rust type, and a line here".into()),
    }
}

#[test]
fn every_enum_value_reads() {
    let f = fixtures();
    for (schema, entry) in f["schemas"].as_object().unwrap() {
        for (path, values) in entry["enums"].as_object().unwrap() {
            for value in values.as_array().unwrap() {
                if let Err(error) = enum_value(schema, path, value) {
                    panic!("{schema} {path} = {value}: {error}");
                }
            }
        }
    }
}

/// An enum's id, as the contracts write it.
fn id(value: impl Serialize) -> String {
    serde_json::to_value(value).unwrap().as_str().unwrap().to_owned()
}

#[test]
fn materials_families_and_components_are_the_contracts() {
    let f = fixtures();
    let names = |list: &Value| -> Vec<String> { list.as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_owned()).collect() };
    assert_eq!(MaterialId::ALL.map(id).to_vec(), names(&f["styles"]["materials"]));
    assert_eq!(FamilyId::ALL.map(id).to_vec(), names(&f["styles"]["families"]));
    let components = f["styles"]["components"].as_object().unwrap();
    let mut ours = StyleComponent::ALL.map(id).to_vec();
    ours.sort();
    // Sorted on both sides: in the workspace serde_json keeps insertion order (GPUI asks for
    // `preserve_order`), alone it sorts.
    let mut theirs: Vec<String> = components.keys().cloned().collect();
    theirs.sort();
    assert_eq!(ours, theirs);
    for component in StyleComponent::ALL {
        assert_eq!(Some(id(component.family()).as_str()), components[&id(component)].as_str(), "{}'s family", id(component));
    }
}

#[test]
fn styles_resolve_to_the_stylesheets_colours() {
    let f = fixtures();
    let docs = f["styles"]["docs"].as_array().unwrap();
    // Flat, Fumé, and the sample.
    assert!(docs.len() >= 3);
    for entry in docs {
        let doc: StyleDoc = read(&entry["doc"], "a certified style");
        assert_same(&doc, &entry["doc"], &doc.id);
        for (mode, name) in [(Mode::Dark, "dark"), (Mode::Light, "light")] {
            assert_same(doc.materials(mode), &entry[name]["materials"], &format!("{} {name} materials", doc.id));
            for component in StyleComponent::ALL {
                let id = id(component);
                assert_same(doc.component_material(component, mode), &entry[name]["components"][&id], &format!("{} {name} {id}", doc.id));
            }
        }
    }
}

#[test]
fn fume_paints_the_sidebar_its_own_calm_tone() {
    let f = fixtures();
    let fume: StyleDoc = read(&f["styles"]["docs"][1]["doc"], "Fumé");
    assert_eq!(fume.id, "fume");
    assert_eq!(fume.component_material(StyleComponent::Sidebar, Mode::Dark).fill.solid(), "#161616");
    assert_eq!(fume.component_material(StyleComponent::Sidebar, Mode::Light).fill.solid(), "#f7f7f7");
    assert_eq!(fume.component_elevation(StyleComponent::Composer), 4);
    assert_eq!(hex_rgba(fume.materials(Mode::Dark).page.fill.solid()), Some(0x141414ff));
}

#[test]
fn orchestra_settings_read_what_the_shell_uses_and_keep_the_rest() {
    let f = fixtures();
    let defaults: OrchestraSettings = read(&f["schemas"]["orchestraSettings"]["defaults"], "orchestraSettings defaults");
    assert_eq!((defaults.budget, defaults.fork_chats), (OrchestraSettings::default().budget, OrchestraSettings::default().fork_chats));
    let sample = &f["schemas"]["orchestraSettings"]["sample"];
    let settings: OrchestraSettings = read(sample, "orchestraSettings");
    assert_eq!((settings.budget, settings.fork_chats), (15., ForkChats::Leave));
    assert_same(&settings, sample, "orchestraSettings");
}

/// Orchestra's fields on a chat and in `orchestra.chats` (packages/contracts/src/orchestra.ts):
/// every one the shell shows reads, from samples typed against the TypeScript.
#[test]
fn orchestra_reads_every_field_the_shell_shows() {
    let f = fixtures();
    let first: Conversation = read(&f["orchestra"]["first"], "the first chat of a tree");
    assert_eq!((first.orchestra_budget, first.orchestra_budget_more, first.orchestra_more), (Some(15.), Some(5.), Some(8.)));
    assert!(first.orchestra_over.is_some() && first.orchestra_full.is_some());
    let asks: Vec<(&str, bool, Option<&str>, bool)> = first.orchestra_asks.iter().map(|a| (a.kind.as_str(), a.is_permission(), a.question.as_deref(), a.offered)).collect();
    assert_eq!(asks, [("question", false, Some("Quale branch uso?"), true), ("permission", true, Some("Bash: pnpm test"), false)]);
    assert!(first.orchestra_asks.iter().all(|a| a.approval.is_some() && a.at > 0.));

    let started: Conversation = read(&f["orchestra"]["started"], "a started chat");
    let link = started.orchestra.as_ref().expect("its link reads");
    assert_eq!((link.priority, link.budget, link.copy_of.is_some()), (Some(1.), Some(5.), true));
    assert_eq!(link.over_budget.as_ref().map(|o| o.spent), Some(5.2));
    let report = link.report.as_ref().expect("its report reads");
    let failure = report.failure.as_ref().expect("the report's failure reads");
    assert_eq!((failure.class.as_str(), failure.reset_at), ("usage_limit", Some(1_730_000_600_000.)));
    // A copy a fork brought along that had ended no turn.
    assert_eq!((report.unstarted, report.fork_words()), (true, Some("mai partita")));
    let forked = first.orchestra_forked.as_ref().expect("orchestraForked reads");
    assert_eq!((forked.mode, forked.told, forked.chats[0].copy.is_some(), forked.chats[0].state.as_deref()), (ForkChats::Copy, true, true, Some("running")));
    assert_eq!((forked.chats[1].copy.as_deref(), forked.chats[1].error.as_deref()), (None, Some("its history could not be read")));
    assert_eq!(first.scores[0].tasks[1].skipped_for.as_deref(), Some("a"));

    let tree: OrchestraTreeState = read(&f["orchestra"]["tree"], "a tree's state");
    assert_eq!(tree.chats.map(|c| (c.used, c.limit, c.more)), Some((6., 32., 8.)));
    assert_eq!(tree.spent.map(|s| (s.tokens, s.cost, s.unpriced)), Some((2_400_000., 15.4, Some(3_000.))));
    let budget = tree.budget.as_ref().expect("its budget reads");
    assert_eq!((budget.limit, budget.more, budget.size(), budget.own, budget.reached.is_some()), (20., 5., 15., true, true));
    assert_eq!(tree.asks.len(), 1);
    assert!(tree.full.is_some());
    let work = tree.work.expect("the work's state reads");
    assert_eq!((work.started_at, work.chats, work.at_work, work.ended_at), (1_730_000_000_000., 6., 3., Some(1_730_000_900_000.)));
}

#[test]
fn an_ask_or_a_budget_written_otherwise_costs_only_itself() {
    let mut first = fixtures()["orchestra"]["first"].clone();
    first["orchestraAsks"] = serde_json::json!([{ "chat": 5 }, { "chat": "c", "kind": "question" }, "odd"]);
    first["orchestraBudget"] = serde_json::json!("fifteen");
    let c: Conversation = read(&first, "a chat with an odd ask");
    assert_eq!(c.orchestra_asks.iter().map(|a| a.chat.as_str()).collect::<Vec<_>>(), ["c"]);
    assert_eq!(c.orchestra_budget, None);
    first["orchestraAsks"] = serde_json::json!({ "not": "a list" });
    assert!(read::<Conversation>(&first, "a chat with asks that are no list").orchestra_asks.is_empty());
}
