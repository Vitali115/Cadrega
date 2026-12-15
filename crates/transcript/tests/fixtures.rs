//! The native timeline against the web build's. fixtures/*.json is what the TypeScript answered
//! (scripts/shell/transcript-fixtures.ts); here the same questions, the same answers.
//!
//! Answers are compared as JSON with two allowances, both of JavaScript's making: numbers are
//! numbers (5 and 5.0 are one), and a field set to null is a field absent (this crate reads a
//! JSON null as absent; the TypeScript tests both alike everywhere the timeline looks).
use cadrega_core_client::{Item, Turn};
use cadrega_transcript::*;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;

fn fixture(name: &str) -> Value {
    let path = format!("{}/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"))).unwrap()
}

/// Where two answers differ, or None.
pub fn differ(path: &str, ours: &Value, theirs: &Value) -> Option<String> {
    match (ours, theirs) {
        (Value::Number(a), Value::Number(b)) if a.as_f64() == b.as_f64() => None,
        (Value::Object(a), Value::Object(b)) => {
            let mut keys: Vec<&String> = a.keys().chain(b.keys()).collect();
            keys.sort();
            keys.dedup();
            keys.into_iter().find_map(|k| differ(&format!("{path}.{k}"), a.get(k).unwrap_or(&Value::Null), b.get(k).unwrap_or(&Value::Null)))
        }
        (Value::Array(a), Value::Array(b)) if a.len() == b.len() => a.iter().zip(b).enumerate().find_map(|(i, (x, y))| differ(&format!("{path}[{i}]"), x, y)),
        (a, b) if a == b => None,
        (a, b) => Some(format!("{path}: ours {} ≠ theirs {}", short(a), short(b))),
    }
}

fn short(value: &Value) -> String {
    let text = value.to_string();
    if text.chars().count() > 400 { format!("{}…", text.chars().take(400).collect::<String>()) } else { text }
}

/// Collects every difference, so one run says all that is wrong.
#[derive(Default)]
struct Check {
    failures: Vec<String>,
    count: usize,
}

impl Check {
    fn same(&mut self, what: &str, ours: impl serde::Serialize, theirs: &Value) {
        self.count += 1;
        let ours = serde_json::to_value(ours).unwrap();
        if let Some(diff) = differ(what, &ours, theirs) {
            self.failures.push(diff);
        }
    }

    fn done(self, area: &str) {
        eprintln!("{area}: {} answers compared", self.count);
        if !self.failures.is_empty() {
            let shown: Vec<_> = self.failures.iter().take(25).cloned().collect();
            panic!("{area}: {} of {} answers differ:\n{}", self.failures.len(), self.count, shown.join("\n"));
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RowsCase {
    name: String,
    items: Vec<Item>,
    turns: Vec<Turn>,
    now: f64,
    #[serde(default)]
    live: Option<HashMap<String, bool>>,
    rows: Value,
    lanes: Vec<Value>,
    groups: Vec<Value>,
    runs: Vec<Value>,
    words: Vec<Value>,
    /// The window the rows are drawn in, when not the whole chat following its tail (§7 r).
    #[serde(default)]
    window: Option<Window>,
}

#[derive(Deserialize)]
struct Window {
    cut: Vec<(String, disclosure::CutSide)>,
    live: bool,
}

fn lane_row(row: &LaneRow) -> Value {
    match row {
        LaneRow::Entry(entry) => json!({ "type": "entry", "entry": entry }),
        LaneRow::Event(item) => json!({ "type": "event", "item": item.id }),
    }
}

#[test]
fn rows_are_the_web_builds() {
    let fixture = fixture("rows.json");
    let mut check = Check::default();
    let cases: Vec<RowsCase> = serde_json::from_value(fixture["cases"].clone()).unwrap();
    for case in &cases {
        let name = &case.name;
        let items: Vec<&Item> = case.items.iter().collect();
        let turns: HashMap<String, Turn> = case.turns.iter().map(|t| (t.run_id.clone(), t.clone())).collect();
        check.same(&format!("{name}: rows"), transcript_rows(&items, &turns, case.now), &case.rows);
        for lane in &case.lanes {
            let agent = lane["agent"].as_str().unwrap();
            let own: Vec<&Item> = case.items.iter().filter(|i| i.agent.as_ref().is_some_and(|a| a.id == agent)).collect();
            let live = case.live.clone();
            let told = live.map(|live| move |id: &str| live.get(id).copied());
            let blocks = lane_blocks(&own, told.as_ref().map(|f| f as &dyn Fn(&str) -> Option<bool>));
            let blocks: Vec<Value> = blocks
                .iter()
                .map(|b| {
                    json!({
                        "activationId": b.activation_id,
                        "rows": b.rows.iter().map(lane_row).collect::<Vec<_>>(),
                        "tail": b.tail.iter().map(lane_row).collect::<Vec<_>>(),
                        "thinking": b.thinking.map(|i| i.id.clone()),
                        "live": b.live,
                    })
                })
                .collect();
            check.same(&format!("{name}: lane {agent}"), blocks, &lane["blocks"]);
        }
        let by_id: HashMap<&str, &Item> = case.items.iter().map(|i| (i.id.as_str(), i)).collect();
        let rows = transcript_rows(&items, &turns, case.now);
        let mut entries = rows.iter().flat_map(|row| match row {
            TranscriptRow::Work(work) => work.entries.iter().chain(work.tail.iter()).filter(|e| e.ids.len() > 1 || e.kind.is_some()).collect::<Vec<_>>(),
            TranscriptRow::User { .. } | TranscriptRow::Messages(_) => Vec::new(),
        });
        for group in &case.groups {
            let entry = entries.next().unwrap();
            let members: Vec<&Item> = entry.ids.iter().filter_map(|id| by_id.get(id.as_str()).copied()).collect();
            check.same(
                &format!("{name}: group {}", entry.id),
                json!({ "id": entry.id, "live": group_phrase(&members, true), "done": group_phrase(&members, false), "summary": activity_summary(&members) }),
                group,
            );
        }
        for run in &case.runs {
            let run_id = run["runId"].as_str().unwrap();
            let own: Vec<&Item> = case.items.iter().filter(|i| i.run_id == run_id).collect();
            let turn = turns.get(run_id);
            check.same(
                &format!("{name}: run {run_id}"),
                json!({
                    "runId": run_id,
                    "status": run_status(&own, turn),
                    "tokens": run_output_tokens(&own),
                    "checklist": latest_checklist(&own).map(|i| i.id.clone()),
                    "duration": work_duration(turn, case.now),
                    "eligible": [work_section_eligible(turn, true, case.now), work_section_eligible(turn, false, case.now)],
                }),
                run,
            );
        }
        for (item, words) in case.items.iter().zip(&case.words) {
            check.same(
                &format!("{name}: words of {}", item.id),
                json!({ "id": item.id, "headline": [activity_headline(item, false), activity_headline(item, true)], "phrase": [activity_phrase(item, false), activity_phrase(item, true)] }),
                words,
            );
        }
    }
    for t in fixture["tokens"].as_array().unwrap() {
        check.same(&format!("tokens {}", t["count"]), format_tokens(t["count"].as_f64().unwrap()), &t["text"]);
    }
    for d in fixture["durations"].as_array().unwrap() {
        let ms = d["ms"].as_f64().unwrap();
        check.same(&format!("duration {ms}"), json!({ "ms": ms, "duration": format_duration(ms), "elapsed": format_elapsed(ms) }), d);
    }
    for r in fixture["relative"].as_array().unwrap() {
        check.same(&format!("relative {}", r["at"]), relative_time(r["at"].as_f64().unwrap(), r["now"].as_f64().unwrap()), &r["text"]);
    }
    for c in fixture["commands"].as_array().unwrap() {
        check.same(&format!("command {}", c["command"]), command_preview(c["command"].as_str().unwrap()), &c["preview"]);
    }
    for n in fixture["names"].as_array().unwrap() {
        let names: Vec<String> = serde_json::from_value(n["names"].clone()).unwrap();
        check.same(&format!("names {names:?}"), join_names(&names), &n["text"]);
    }
    let executions: Vec<Execution> = serde_json::from_value(fixture["executions"]["list"].clone()).unwrap();
    for (e, expected) in executions.iter().zip(fixture["executions"]["natures"].as_array().unwrap()) {
        check.same(&format!("execution {}", e.id), json!({ "id": e.id, "nature": execution_nature(e), "name": execution_name(e) }), expected);
    }
    check.same("wait order", wait_order(&executions).iter().map(|e| e.id.clone()).collect::<Vec<_>>(), &fixture["executions"]["order"]);
    for m in fixture["executions"]["marks"].as_array().unwrap() {
        check.same("marks", json!({ "total": m["total"], "shown": wait_marks_shown(m["total"].as_u64().unwrap() as usize) }), m);
    }
    eprintln!("rows: {} chats", cases.len());
    check.done("rows");
}

#[test]
fn markdown_splits_as_the_web_builds() {
    let fixture = fixture("markdown.json");
    let mut check = Check::default();
    for doc in fixture["docs"].as_array().unwrap() {
        let text = doc["text"].as_str().unwrap();
        for prefix in doc["prefixes"].as_array().unwrap() {
            let end = prefix["end"].as_u64().unwrap() as usize;
            let cut: String = text.chars().take(end).collect();
            check.same(&format!("{:?} to {end}", text.chars().take(30).collect::<String>()), streaming_blocks(&cut), &prefix["blocks"]);
        }
    }
    check.done("markdown");
}

#[test]
fn views_are_kept_as_the_web_keeps_them() {
    use cadrega_core_client::{Appearance, TranscriptView};
    use cadrega_transcript::views::*;
    let fixture = fixture("views.json");
    let mut check = Check::default();
    for v in fixture["views"].as_array().unwrap() {
        let view: TranscriptView = serde_json::from_value(v["view"].clone()).unwrap();
        check.same("view", json!({ "view": view, "label": label(view), "next": next_view(view) }), v);
    }
    for trace in fixture["traces"].as_array().unwrap() {
        let name = trace["name"].as_str().unwrap();
        let start = &trace["start"];
        let mut appearance = Appearance { transcript_view: serde_json::from_value(start["transcriptView"].clone()).unwrap(), ..Appearance::default() };
        for pair in start["transcriptViews"].as_array().unwrap() {
            appearance.transcript_views.insert(pair[0].as_str().unwrap().to_owned(), serde_json::from_value(pair[1].clone()).unwrap());
        }
        let mut views = Views { appearance, nudge: None, stored: start["stored"].as_str().map(str::to_owned) };
        let open: Vec<String> = serde_json::from_value(trace["open"].clone()).unwrap();
        for (n, step) in trace["steps"].as_array().unwrap().iter().enumerate() {
            let s = &step["step"];
            let view = || serde_json::from_value::<TranscriptView>(s["view"].clone()).unwrap();
            match s["op"].as_str().unwrap() {
                "chat" => views.choose_chat(s["id"].as_str().unwrap(), view()),
                "cycle" => views.cycle_chat(s["id"].as_str().unwrap()),
                "default" => views.choose_default(view()),
                "decline" => views.decline(view()),
                op => panic!("{op}"),
            }
            let after = &step["after"];
            // The declined list is compared as what it says, not as it is spelled.
            let stored = |text: Option<&str>| text.map(|t| serde_json::from_str::<Value>(t).unwrap_or(Value::String(t.into())));
            check.same(
                &format!("{name}, step {n}"),
                json!({
                    "transcriptView": views.appearance.transcript_view,
                    "transcriptViews": views.appearance.transcript_views.iter().map(|(k, v)| json!([k, v])).collect::<Vec<_>>(),
                    "nudge": views.nudge,
                    "stored": stored(views.stored.as_deref()),
                    "open": open.iter().map(|id| view_of(&views.appearance, Some(id))).collect::<Vec<_>>(),
                }),
                &json!({
                    "transcriptView": after["transcriptView"],
                    "transcriptViews": after["transcriptViews"],
                    "nudge": after["nudge"],
                    "stored": stored(after["stored"].as_str()),
                    "open": after["open"],
                }),
            );
        }
    }
    check.done("views");
}

fn cases_by_name() -> HashMap<String, RowsCase> {
    let cases: Vec<RowsCase> = serde_json::from_value(fixture("rows.json")["cases"].clone()).unwrap();
    cases.into_iter().map(|c| (c.name.clone(), c)).collect()
}

const VIEWS: [cadrega_core_client::TranscriptView; 3] =
    [cadrega_core_client::TranscriptView::Compact, cadrega_core_client::TranscriptView::Reasoning, cadrega_core_client::TranscriptView::Detailed];

#[test]
fn disclosures_open_as_the_web_opens_them() {
    use cadrega_transcript::disclosure::*;
    let fixture = fixture("disclosure.json");
    let cases = cases_by_name();
    let mut check = Check::default();
    for shapes in fixture["shapes"].as_array().unwrap() {
        let name = shapes["name"].as_str().unwrap();
        let case = &cases[name];
        let items: Vec<&Item> = case.items.iter().collect();
        let turns: HashMap<String, Turn> = case.turns.iter().map(|t| (t.run_id.clone(), t.clone())).collect();
        let rows = transcript_rows(&items, &turns, case.now);
        let by_id: HashMap<&str, &Item> = case.items.iter().map(|i| (i.id.as_str(), i)).collect();
        let executions: Vec<Execution> = shapes["executions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| Execution { id: e["id"].as_str().unwrap().into(), kind: "agent".into(), name: e["name"].as_str().unwrap().into(), status: String::new(), start_seq: 0.0, tool: None, task_id: None, task_type: None, started_at: None, tokens: None, provider: None, chat: None })
            .collect();
        let mut keys: Vec<String> = disclosure_keys(&rows).into_iter().collect();
        keys.sort();
        check.same(&format!("{name}: keys"), keys, &shapes["keys"]);
        let last_run = case.items.last().map(|i| i.run_id.clone());
        let first_work = rows.iter().find_map(|r| match r {
            TranscriptRow::Work(w) => Some(w.run_id.clone()),
            _ => None,
        });
        let cut: HashMap<String, CutSide> = last_run.iter().map(|r| (r.clone(), CutSide::Head)).collect();
        // The case's own window, when it has one.
        let (window_cut, window_live): (HashMap<String, CutSide>, bool) = match &case.window {
            Some(w) => (w.cut.iter().cloned().collect(), w.live),
            None => (HashMap::new(), true),
        };
        let mut places = vec![json!(row_places(&rows, &HashMap::new(), true, last_run.as_deref())), json!(row_places(&rows, &cut, false, first_work.as_deref()))];
        if case.window.is_some() {
            places.push(json!(row_places(&rows, &window_cut, window_live, last_run.as_deref())));
        }
        check.same(&format!("{name}: places"), json!(places), &shapes["places"]);
        // Each work row at the run's true end or not (`RowPlace.edge`), in the case's window.
        let tails = row_places(&rows, &window_cut, window_live, last_run.as_deref());
        let works = rows.iter().zip(&tails).filter_map(|(r, place)| match r {
            TranscriptRow::Work(w) => Some((w, place.is_some_and(|p| p.edge))),
            _ => None,
        });
        for ((row, last), expected) in works.zip(shapes["rows"].as_array().unwrap()) {
            let turn = turns.get(&row.run_id);
            let entries: Vec<Value> = row
                .entries
                .iter()
                .chain(&row.tail)
                .map(|entry| {
                    let members: Vec<&Item> = entry.ids.iter().filter_map(|id| by_id.get(id.as_str()).copied()).collect();
                    let live = turn.is_some_and(|t| t.status == cadrega_core_client::TurnStatus::Running);
                    let base = group_disclosure(entry, VIEWS[0], false, false);
                    json!({
                        "id": entry.id,
                        "shape": VIEWS.iter().map(|v| entry_shape(entry, *v)).collect::<Vec<_>>(),
                        "disclosure": {
                            "key": base.key,
                            "aliases": base.aliases,
                            "fallback": VIEWS.iter().flat_map(|v| [false, true].into_iter().flat_map(move |open| [false, true].map(move |seen| (open, seen))).map(|(open, seen)| group_disclosure(entry, *v, open, seen).fallback).collect::<Vec<_>>()).collect::<Vec<_>>(),
                        },
                        "group": ([false, true].map(|seen| {
                            let g = group_shape(&members, live, seen);
                            json!({ "active": g.active.map(|i| i.id.clone()), "icon": g.icon.map(|i| i.id.clone()), "seenLive": g.seen_live, "phrase": g.phrase, "liveId": g.live_id })
                        })),
                        "agents": entry.kind.map(|_| agents_row_shape(entry, &members, &executions)),
                    })
                })
                .collect();
            let again_at = |now: f64| eligible_again_in(turn, now);
            check.same(
                &format!("{name}: row {}", row.id),
                json!({
                    "id": row.id,
                    "key": row.disclosure_key(),
                    "fallback": work_fallback(row, turn),
                    "last": last,
                    "shapes": VIEWS.iter().flat_map(|v| [false, true].map(|expanded| work_log_shape_at(row, turn, *v, expanded, case.now, last))).collect::<Vec<_>>(),
                    "again": match turn {
                        Some(t) => vec![again_at(t.started_at + 1000.0), again_at(t.started_at + 6000.0), again_at(case.now)],
                        None => vec![again_at(case.now); 3],
                    },
                    "early": turn.map(|t| [false, true].map(|expanded| work_log_shape_at(row, Some(t), VIEWS[0], expanded, t.started_at + 1000.0, last)).to_vec()).unwrap_or_default(),
                    "entries": entries,
                }),
                expected,
            );
        }
        for (item, expected) in case.items.iter().zip(shapes["items"].as_array().unwrap()) {
            let view: cadrega_core_client::TranscriptView = serde_json::from_value(expected["view"].clone()).unwrap();
            let base = item.created_at.unwrap_or(T0);
            let shown: String = {
                // `text.slice(0, -1)`: one UTF-16 unit off the end (a pair's high half drawn as U+FFFD).
                let units: Vec<u16> = item.text.encode_utf16().collect();
                String::from_utf16_lossy(&units[..units.len().saturating_sub(1)])
            };
            check.same(
                &format!("{name}: item {}", item.id),
                json!({
                    "id": item.id,
                    "view": view,
                    "disclosure": { "key": item_disclosure(item, view).key, "fallback": item_disclosure(item, view).fallback },
                    "shapes": ([(true, false), (true, true), (false, false)].map(|(live, open)| work_item_shape(item, live, view, open))),
                    "fresh": VIEWS.iter().flat_map(|v| [0.0, 1199.0, 1200.0].map(|ago| is_fresh(item.created_at, *v, base + ago))).collect::<Vec<_>>(),
                    "prose": [prose_shape(item, &item.text), prose_shape(item, &shown)],
                }),
                expected,
            );
        }
    }
    for t in fixture["thoughts"].as_array().unwrap() {
        check.same(&format!("thought {}", t["ms"]), format_thought(t["ms"].as_f64().unwrap()), &t["text"]);
    }
    for trace in fixture["traces"].as_array().unwrap() {
        let name = trace["name"].as_str().unwrap();
        let items: Vec<Item> = serde_json::from_value(trace["items"].clone()).unwrap();
        let turns: Vec<Turn> = serde_json::from_value(trace["turns"].clone()).unwrap();
        let turns: HashMap<String, Turn> = turns.into_iter().map(|t| (t.run_id.clone(), t)).collect();
        let now = trace["now"].as_f64().unwrap();
        let mut disclosures = Disclosures::default();
        let mut seen: HashMap<String, bool> = HashMap::new();
        let mut drawn: Vec<(String, Vec<String>, bool)> = Vec::new();
        for (n, step) in trace["steps"].as_array().unwrap().iter().enumerate() {
            let s = &step["step"];
            for press in s["press"].as_array().into_iter().flatten() {
                let (key, aliases, open) = drawn.iter().find(|(k, _, _)| k == press["key"].as_str().unwrap()).unwrap().clone();
                disclosures.toggle(&key, &aliases, open);
            }
            let view: cadrega_core_client::TranscriptView = serde_json::from_value(s["view"].clone()).unwrap();
            let from = s["from"].as_u64().unwrap() as usize;
            let to = s["to"].as_u64().map_or(items.len(), |t| t as usize);
            let window: Vec<&Item> = items[from..to].iter().collect();
            let by_id: HashMap<&str, &Item> = window.iter().map(|i| (i.id.as_str(), *i)).collect();
            let rows = transcript_rows(&window, &turns, now);
            drawn.clear();
            let mut groups = std::collections::HashSet::new();
            for row in &rows {
                let TranscriptRow::Work(row) = row else { continue };
                let turn = turns.get(&row.run_id);
                let open = disclosures.resolve(&row.id, &[], work_fallback(row, turn));
                drawn.push((row.id.clone(), Vec::new(), open));
                for entry in row.entries.iter().chain(&row.tail) {
                    let members: Vec<&Item> = entry.ids.iter().map(|id| by_id[id.as_str()]).collect();
                    if entry_shape(entry, view) == EntryShape::Group {
                        let key = format!("group:{}", entry.id);
                        let live = turn.is_some_and(|t| t.status == cadrega_core_client::TurnStatus::Running);
                        let shape = group_shape(&members, live, seen.get(&key).copied().unwrap_or(false));
                        seen.insert(key.clone(), shape.seen_live);
                        groups.insert(key);
                        let d = group_disclosure(entry, view, false, shape.seen_live);
                        let open = disclosures.resolve(&d.key, &d.aliases, d.fallback);
                        drawn.push((d.key, d.aliases, open));
                    }
                    for item in members {
                        let d = item_disclosure(item, view);
                        let open = disclosures.resolve(&d.key, &[], d.fallback);
                        drawn.push((d.key, Vec::new(), open));
                    }
                }
            }
            seen.retain(|key, _| groups.contains(key));
            disclosures.prune(&rows);
            let mut state: Vec<(String, bool)> = disclosures.state.iter().map(|(k, v)| (k.clone(), *v)).collect();
            state.sort();
            check.same(
                &format!("{name}, step {n}"),
                json!({
                    "rows": rows.iter().map(|r| r.id().to_owned()).collect::<Vec<_>>(),
                    "opens": drawn.iter().map(|(k, _, open)| json!([k, open])).collect::<Vec<_>>(),
                    "state": state.iter().map(|(k, v)| json!([k, v])).collect::<Vec<_>>(),
                }),
                &json!({ "rows": step["rows"], "opens": step["opens"], "state": step["state"] }),
            );
        }
    }
    let chats = &fixture["chats"];
    let mut kept = ChatDisclosures::default();
    for (visit, order) in chats["visits"].as_array().unwrap().iter().zip(chats["order"].as_array().unwrap()) {
        let id = visit.as_str();
        let state = kept.chat(id);
        if let Some(id) = id.filter(|id| !id.is_empty()) {
            state.state.insert(format!("seen:{id}"), true);
        }
        check.same(&format!("chats after {visit}"), kept.chats.keys().collect::<Vec<_>>(), order);
    }
    check.same("chats kept", kept.chats.iter().map(|(id, d)| json!([id, d.state.keys().collect::<Vec<_>>()])).collect::<Vec<_>>(), &chats["kept"]);
    check.done("disclosure");
}

/// Monday 2 November 2026, 10:00 UTC, as the fixtures count.
const T0: f64 = 1_793_613_600_000.0;

#[test]
fn smoothed_text_rolls_as_the_web_rolls_it() {
    use cadrega_transcript::smooth::*;
    let fixture = fixture("smooth.json");
    let mut check = Check::default();
    let mut carries = 0;
    for trace in fixture["traces"].as_array().unwrap() {
        let name = trace["name"].as_str().unwrap();
        let start = trace["start"].as_str().unwrap();
        let period = trace["period"].as_f64().unwrap();
        let commit_delay = trace["commitDelay"].as_f64().unwrap();
        let arrivals = trace["arrivals"].as_array().unwrap();
        let mut driver = SmoothDriver::new(start, trace["reduced"].as_bool().unwrap());
        let (mut text, mut active, mut next) = (start.to_owned(), true, 0);
        let (mut rendered_text, mut rendered_active) = (text.clone(), active);
        let mut ticks = Vec::new();
        for n in 1..=trace["frames"].as_u64().unwrap() {
            let t = n as f64 * period;
            while next < arrivals.len() && arrivals[next]["at"].as_f64().unwrap() <= t {
                let a = &arrivals[next];
                next += 1;
                if let Some(replace) = a["replace"].as_str() {
                    text = replace.to_owned();
                }
                if let Some(append) = a["append"].as_str() {
                    text.push_str(append);
                }
                if let Some(value) = a["active"].as_bool() {
                    active = value;
                }
            }
            let frame = driver.frame(t);
            let render = text != rendered_text || active != rendered_active || frame.is_some_and(|f| f.painted);
            if render {
                driver.render(&text, active);
                rendered_text.clone_from(&text);
                rendered_active = active;
                driver.commit(t + commit_delay);
            }
            if frame.is_some() || render {
                ticks.push((n, frame, render, cadrega_transcript::js::utf16_len(driver.text.shown(&text)), cadrega_transcript::js::utf16_len(&text), driver.text.hidden, driver.text.carry, driver.rolling));
            }
        }
        let expected = trace["ticks"].as_array().unwrap();
        check.same(&format!("{name}: ticks"), ticks.len(), &json!(expected.len()));
        for ((n, frame, render, shown, length, hidden, carry, rolling), e) in ticks.into_iter().zip(expected) {
            check.same(
                &format!("{name}, frame {n}"),
                json!({ "n": n, "frame": frame.map(|f| json!({ "painted": f.painted, "more": f.more })), "render": render, "shown": shown, "length": length, "hidden": hidden, "rolling": rolling }),
                &json!({ "n": e["n"], "frame": e["frame"], "render": e["render"], "shown": e["shown"], "length": e["length"], "hidden": e["hidden"], "rolling": e["rolling"] }),
            );
            // Math.exp and Rust's exp may differ in the last bit: the carry within a billionth.
            carries += 1;
            if (carry - e["carry"].as_f64().unwrap()).abs() > 1e-9 {
                check.failures.push(format!("{name}, frame {n}: carry {carry} ≠ {}", e["carry"]));
            }
        }
    }
    eprintln!("smooth: {carries} carries compared");
    check.done("smooth");
}

/// Records whose JSON changed since the last look, by id, and the new look.
fn changes<'a>(items: impl Iterator<Item = (&'a String, &'a Item)>, seen: &mut HashMap<String, Value>) -> (Vec<String>, serde_json::Map<String, Value>) {
    let mut keys = Vec::new();
    let mut changed = serde_json::Map::new();
    let mut next = HashMap::new();
    for (id, item) in items {
        let value = serde_json::to_value(item).unwrap();
        keys.push(id.clone());
        if seen.get(id) != Some(&value) {
            changed.insert(id.clone(), value.clone());
        }
        next.insert(id.clone(), value);
    }
    *seen = next;
    (keys, changed)
}

#[test]
fn the_window_fills_as_the_web_fills_it() {
    use cadrega_core_client::Push;
    use cadrega_transcript::timeline::Timeline;
    let fixture = fixture("window.json");
    let mut check = Check::default();
    let mut steps = 0;
    for trace in fixture["traces"].as_array().unwrap() {
        let name = trace["name"].as_str().unwrap();
        let mut timeline = Timeline::new(Some("client-1".into()));
        let mut clock = T0 + 100_000.0;
        let mut seen: HashMap<String, Value> = HashMap::new();
        let mut lanes_seen: HashMap<String, HashMap<String, Value>> = HashMap::new();
        for (n, step) in trace["steps"].as_array().unwrap().iter().enumerate() {
            steps += 1;
            let s = &step["step"];
            let text = |key: &str| s[key].as_str().unwrap().to_owned();
            match s["do"].as_str().unwrap() {
                "select" => timeline.select(&text("id")),
                "latest" => timeline.latest(),
                "older" => timeline.older(),
                "newer" => timeline.newer(),
                "answer" => {
                    let answer = match s["error"].as_str() {
                        Some(error) => Err(error.to_owned()),
                        None => Ok(s["value"].clone()),
                    };
                    timeline.answer(s["n"].as_u64().unwrap(), answer, clock);
                }
                "push" => timeline.push(Push::from_value(s["push"].clone())),
                "repeat" => {
                    for _ in 0..s["count"].as_u64().unwrap() {
                        timeline.push(Push::from_value(s["push"].clone()));
                    }
                }
                "big" => {
                    let big = &s["big"];
                    let mut event = json!({
                        "type": "item.delta", "conversationId": big["conversationId"], "itemId": big["itemId"],
                        "text": big["unit"].as_str().unwrap().repeat(big["count"].as_u64().unwrap() as usize), "seq": big["seq"],
                    });
                    if let Some(scope) = big["scope"].as_str() {
                        event["context"] = json!({ "turnId": "t", "runId": "r", "scope": scope });
                    }
                    timeline.push(Push::from_value(json!({ "type": "events", "events": [event] })));
                }
                "drain" => timeline.drain(),
                "warm" => timeline.warm(&serde_json::from_value::<Vec<String>>(s["ids"].clone()).unwrap(), clock),
                "lane" => timeline.lane(&text("scope")),
                "closeLane" => timeline.close_lane(&text("scope")),
                "laneOlder" => timeline.lane_older(&text("scope")),
                "follow" => timeline.follow_tail = s["value"].as_bool().unwrap(),
                "window" => timeline.window = s["size"].as_u64().unwrap() as usize,
                "clock" => clock = s["now"].as_f64().unwrap(),
                other => panic!("{other}"),
            }
            let after = &step["after"];
            let what = format!("{name}, step {n} ({})", s["do"].as_str().unwrap());
            let requests: Vec<Value> = timeline
                .take_requests()
                .into_iter()
                .map(|r| {
                    let mut value = r.command.to_json();
                    value["n"] = json!(r.id);
                    value
                })
                .collect();
            let (keys, changed) = changes(timeline.items.iter(), &mut seen);
            let lanes: Vec<Value> = timeline
                .lanes
                .iter()
                .map(|(scope, lane)| {
                    let (keys, changed) = changes(lane.items.iter(), lanes_seen.entry(scope.clone()).or_default());
                    json!({ "scope": scope, "ids": lane.ids, "keys": keys, "changed": changed, "before": lane.before, "after": lane.after, "live": lane.live,
                            "cut": lane.cut.iter().map(|(k, v)| json!([k, v])).collect::<Vec<_>>(), "layout": lane.layout, "error": lane.error })
                })
                .collect();
            let turns: HashMap<String, Turn> = timeline.turns.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
            let rows = transcript_rows(&timeline.records(), &turns, clock);
            let thrown = std::mem::take(&mut timeline.thrown);
            check.same(
                &what,
                json!({
                    "requests": requests,
                    "ids": timeline.ids,
                    "keys": keys,
                    "changed": changed,
                    "turns": timeline.turns.iter().map(|(k, v)| json!([k, v])).collect::<Vec<_>>(),
                    "diffs": timeline.diffs.iter().map(|(k, v)| json!([k, v])).collect::<Vec<_>>(),
                    "before": timeline.before,
                    "after": timeline.after,
                    "live": timeline.live,
                    "cut": timeline.cut.iter().map(|(k, v)| json!([k, v])).collect::<Vec<_>>(),
                    "executions": timeline.executions,
                    "layout": timeline.layout,
                    "mediaRevision": timeline.media_revision,
                    "followTail": timeline.follow_tail,
                    "error": timeline.error,
                    "thrown": thrown,
                    "lanes": lanes,
                    "rows": rows,
                }),
                after,
            );
        }
    }
    eprintln!("window: {steps} steps");
    check.done("window");
}

#[test]
fn cards_are_shaped_as_the_web_shapes_them() {
    let fixture = fixture("cards.json");
    let mut check = Check::default();
    for (kind, label) in fixture["labels"].as_object().unwrap() {
        check.same(&format!("label {kind}"), message_kind_label(kind), label);
    }
    for e in fixture["essence"].as_array().unwrap() {
        let text = e["text"].as_str().unwrap();
        check.same(&format!("essence {:?}", text.chars().take(40).collect::<String>()), message_essence(text), &json!({ "title": e["title"], "rest": e["rest"] }));
    }
    for k in fixture["kinds"].as_array().unwrap() {
        let status = k.get("status").cloned().filter(|s| !s.is_null()).unwrap_or(json!("completed"));
        let item: Item = serde_json::from_value(json!({ "id": k["id"], "conversationId": "c", "runId": "r", "order": 0, "kind": "user", "status": status, "text": "", "title": "", "provider": "claude", "seq": 0, "botMessage": k["botMessage"] })).unwrap();
        check.same(
            &format!("kind of {}", k["id"]),
            json!({ "kind": message_kind(&item), "card": [card_kind(&item, false), card_kind(&item, true)], "dropped": card_dropped(&item) }),
            &json!({ "kind": k["kind"], "card": k["card"], "dropped": k["dropped"] }),
        );
    }
    for l in fixture["layouts"].as_array().unwrap() {
        let (width, n) = (l["width"].as_f64().unwrap(), l["n"].as_u64().unwrap() as usize);
        // serde_json reads a decimal to within an ulp or two of JavaScript's double: the width to 1e-9.
        let ours = band_layout(width, n);
        let card = if (ours.card - l["card"].as_f64().unwrap()).abs() < 1e-9 { l["card"].clone() } else { json!(ours.card) };
        check.same(&format!("band {width} × {n}"), json!({ "perLine": ours.per_line, "card": card, "gap": ours.gap, "lines": ours.lines }), &json!({ "perLine": l["perLine"], "card": l["card"], "gap": l["gap"], "lines": l["lines"] }));
    }
    for o in fixture["open"].as_array().unwrap() {
        let width = o["width"].as_f64().unwrap();
        let ours = open_width(width);
        check.same(&format!("open {width}"), if (ours - o["open"].as_f64().unwrap()).abs() < 1e-9 { o["open"].clone() } else { json!(ours) }, &o["open"]);
    }
    for t in fixture["texts"].as_array().unwrap() {
        let item: Item = serde_json::from_value(json!({ "id": "t", "conversationId": "c", "runId": "r", "order": 0, "kind": "user", "status": "completed", "text": t["text"], "length": t["length"], "title": "", "provider": "claude", "seq": 0, "botMessage": t["botMessage"] })).unwrap();
        let (text, more, line) = card_text(&item);
        check.same(&format!("text of {:?}", t["text"].as_str().unwrap_or("").chars().take(30).collect::<String>()), json!({ "text": text, "more": more, "line": line }), &t["card"]);
    }
    for f in fixture["fresh"].as_array().unwrap() {
        let now = 1_793_613_600_000.0;
        let created = f["ago"].as_f64().map(|ago| now - ago);
        check.same(&format!("fresh {}", f["ago"]), is_fresh_card(created, now), &f["fresh"]);
    }
    check.done("cards");
}
