//! `cadrega-shell --timeline-proto --corpus <chats> --worklog --reference <web> --out <native>
//! [--look <dir>] [--only <chat>,…] [--views compact,…] [--no-shot] [--icons] [--focus <class>]
//! [--press <class>|…]`
//!
//! The corpus's renders with the work log drawn natively, for scripts/shell/timeline-compare.mjs
//! to judge: the chats as the page reads them (scripts/shell/timeline-worklog/corpus-chats.mjs:
//! records, turns, agents), their rows made by `cadrega-transcript` at the corpus's moment,
//! each work row and questionnaire laid out here and a person's message by the prototype,
//! at the reference's width, theme, view and look. Each row is put at the top the reference
//! gives it (the list and its rhythm are the list's); everything inside is native. Written
//! in the geometry schema with a picture of the whole timeline at scale 2.
use super::geometry;
use super::look::WorkLook;
use super::out::Out;
use super::rows::{Data, RowState, Settings};
use crate::kit::Mode;
use crate::kit::style::StyleDoc;
use crate::kit::theme::Appearance;
use crate::timeline::corpus::Styles;
use crate::timeline::layout::Rect;
use crate::timeline::shaper::GpuiShaper;
use crate::timeline::view::Placed;
use cadrega_core_client::{Item, TranscriptView, Turn, TurnStatus};
use cadrega_transcript::disclosure::{Disclosures, row_places};
use cadrega_transcript::{Execution, TranscriptRow, transcript_rows};
use gpui::{App, AppContext, AsyncApp, Bounds, Context, IntoElement, ParentElement, Render, Styled, TitlebarOptions, Window, WindowBounds, WindowOptions, canvas, div, point, px, size};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

const TOP: f32 = 40.;

thread_local! {
    /// What laying the work rows out cost, in ms, for the run's last line.
    static LAID: std::cell::Cell<f64> = const { std::cell::Cell::new(0.) };
}
const TILE: f32 = 900.;

pub struct Options {
    chats: PathBuf,
    reference: PathBuf,
    out: PathBuf,
    look: PathBuf,
    only: Vec<String>,
    views: Vec<String>,
    themes: Vec<String>,
    widths: Vec<String>,
    shot: bool,
    /// Settings › Appearance › timeline icons.
    icons: bool,
    /// The first button of this class (the reference's `focus=` selector) has the keyboard.
    focus: Option<String>,
    /// Buttons of these classes pressed, in order, before the picture (the reference's
    /// `clicks=`): every one of each class.
    press: Vec<String>,
}

impl Options {
    pub fn parse(args: &[String]) -> Options {
        let value = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
        let list = |name: &str| value(name).map(|v| v.split(',').map(str::to_string).collect()).unwrap_or_default();
        Options {
            chats: value("--corpus").unwrap_or_else(|| ".test-data/timeline-worklog/corpus".into()).into(),
            reference: value("--reference").unwrap_or_else(|| ".test-data/timeline-reference/web".into()).into(),
            out: value("--out").unwrap_or_else(|| ".test-data/timeline-worklog/native".into()).into(),
            look: value("--look").unwrap_or_else(|| "scripts/shell/timeline-corpus/look".into()).into(),
            only: list("--only"),
            views: list("--views"),
            themes: list("--themes"),
            widths: list("--widths"),
            shot: !args.iter().any(|a| a == "--no-shot"),
            icons: args.iter().any(|a| a == "--icons"),
            focus: value("--focus"),
            press: value("--press").map(|v| v.split('|').filter(|c| !c.is_empty()).map(str::to_string).collect()).unwrap_or_default(),
        }
    }
}

/// A chat as corpus-chats.mjs wrote it.
pub(super) struct Chat {
    pub now: f64,
    pub items: indexmap::IndexMap<String, Item>,
    pub order: Vec<String>,
    pub turns: indexmap::IndexMap<String, Turn>,
    pub executions: Vec<Execution>,
    pub summaries: super::rows::Summaries,
    pub extra: super::Extra,
    /// The latest delegation row of each started chat (`latest_delegations`).
    pub latest: std::collections::HashMap<String, u64>,
}

pub(super) fn read_chat(path: &Path) -> Option<(String, Chat)> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()?;
    let chat = v["chat"].as_str()?.to_string();
    let mut items = indexmap::IndexMap::new();
    let mut order = Vec::new();
    for raw in v["items"].as_array()? {
        match serde_json::from_value::<Item>(raw.clone()) {
            Ok(item) => {
                order.push(item.id.clone());
                items.insert(item.id.clone(), item);
            }
            Err(e) => eprintln!("worklog corpus {chat}: a record does not read: {e}"),
        }
    }
    let turns = v["turns"].as_array()?.iter().filter_map(|t| serde_json::from_value::<Turn>(t.clone()).ok()).map(|t| (t.run_id.clone(), t)).collect();
    let executions = v["executions"].as_array().map(|a| a.iter().filter_map(|e| serde_json::from_value::<Execution>(e.clone()).ok()).collect()).unwrap_or_default();
    // The turns' diffs and their files, as the page's cells have them.
    let mut extra = super::Extra::default();
    let mut summaries = super::rows::Summaries::new();
    for (run, d) in v["diffs"].as_object().into_iter().flatten() {
        if let Some(diff) = d.get("diff").filter(|x| !x.is_null()) {
            extra.diffs.insert(run.clone(), diff.clone());
        }
        if let Some(summary) = d.get("summary").filter(|x| !x.is_null()) {
            summaries.insert(run.clone(), (d["diff"].get("revision").cloned(), Some(summary.clone())));
        }
    }
    // The pages of history the corpus read (from the start), as a press on "Read from
    // beginning" would bring them.
    for (key, page) in v["history"].as_object().into_iter().flatten() {
        if !page.is_null() {
            extra.history.insert(key.clone(), page.clone());
        }
    }
    // The chats a Bot's message names, and the pictures the records returned, read from the
    // corpus's attachments as the core serves them.
    for c in v["conversations"].as_array().into_iter().flatten() {
        if let Some(id) = c["id"].as_str() {
            extra.chats.insert(id.to_string(), c.clone());
        }
    }
    if let Some(dir) = v["attachments"].as_str() {
        for item in items.values() {
            for f in item.media.iter().flatten() {
                let Some(id) = f["id"].as_str() else { continue };
                // `<attachments>/<id>/content/<name>`, as the core keeps a file.
                let file = Path::new(dir).join(id).join("content").join(f["name"].as_str().unwrap_or(""));
                let Some(image) = std::fs::read(file).ok().and_then(|bytes| image::load_from_memory(&bytes).ok()) else { continue };
                let mut data = image.into_rgba8();
                for px in data.chunks_exact_mut(4) {
                    px.swap(0, 2);
                }
                extra.pictures.insert(id.to_string(), std::sync::Arc::new(gpui::RenderImage::new(smallvec::smallvec![image::Frame::new(data)])));
            }
        }
    }
    let latest = cadrega_transcript::latest_delegations(items.values());
    Some((chat, Chat { now: v["now"].as_f64()?, items, order, turns, executions, summaries, extra, latest }))
}

/// What the picture paints: work rows (native) and a person's messages (the prototype's).
enum Drawn {
    Work { out: Out, x: f32, y: f32, focus: Option<usize> },
    User(Placed),
}

struct Sheet {
    rows: Vec<Drawn>,
    look: WorkLook,
    scroll: f32,
    painted: std::rc::Rc<std::cell::Cell<f32>>,
}

impl Render for Sheet {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let entity = cx.entity();
        div().size_full().bg(self.look.md.background).child(
            canvas(
                |_, _, _| {},
                move |bounds, _, window, cx| {
                    entity.update(cx, |this, cx| {
                    let origin = bounds.origin + point(px(0.), px(TOP - this.scroll));
                    let selection = crate::timeline::select::Selection::default();
                    let none = |_: usize, _: usize| None;
                    let highlight = gpui::transparent_black();
                    window.with_content_mask(Some(gpui::ContentMask { bounds }), |window| {
                        for row in &this.rows {
                            match row {
                                Drawn::Work { out, x, y, focus } => {
                                    let m = super::paint::Moment { origin: origin + point(px(*x), px(*y)), hover: None, row_hover: false, was: super::paint::Hover::SETTLED, focus: *focus, held: None, t: 0., marks_t: 0., frozen: true, selected: &none, highlight, found: None };
                                    super::paint::paint(out, &this.look, &m, window, cx);
                                }
                                Drawn::User(p) => crate::timeline::view::paint_all(std::slice::from_ref(p), origin, (f32::MIN, f32::MAX), &selection, highlight, &this.look.md, window),
                            }
                        }
                    });
                    this.painted.set(this.scroll);
                    });
                },
            )
            .size_full(),
        )
    }
}

fn references(dir: &Path, o: &Options, chats: &HashMap<String, Chat>) -> Vec<(PathBuf, Value)> {
    let mut found = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir) else { return found };
    let mut names: Vec<PathBuf> = entries.filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.extension().is_some_and(|e| e == "json")).collect();
    names.sort();
    for path in names {
        let Ok(text) = std::fs::read_to_string(&path) else { continue };
        let Ok(g) = serde_json::from_str::<Value>(&text) else { continue };
        if g["schema"] != "cadrega.timeline-geometry/1" {
            continue;
        }
        let chat = g["chat"].as_str().unwrap_or_default().to_string();
        let keep = |list: &[String], v: String| list.is_empty() || list.contains(&v);
        if !chats.contains_key(&chat) || !keep(&o.only, chat) || !keep(&o.views, g["view"].as_str().unwrap_or("").into()) || !keep(&o.themes, g["theme"].as_str().unwrap_or("").into()) || !keep(&o.widths, g["width"].to_string()) {
            continue;
        }
        found.push((path, g));
    }
    found
}

pub(super) fn view_of(name: &str) -> TranscriptView {
    match name {
        "compact" => TranscriptView::Compact,
        "detailed" => TranscriptView::Detailed,
        _ => TranscriptView::Reasoning,
    }
}

/// Lays a render out: each row at the reference's top, its geometry, and what to paint.
fn render(shaper: &mut GpuiShaper, look: &WorkLook, chat: &Chat, reference: &Value, focus: Option<&str>, presses: &[String]) -> (Value, Vec<Drawn>) {
    let mut focus = focus;
    let view = view_of(reference["view"].as_str().unwrap_or("reasoning"));
    let items: Vec<&Item> = {
        let mut v: Vec<&Item> = chat.order.iter().filter_map(|id| chat.items.get(id)).collect();
        v.sort_by_key(|i| i.order);
        v
    };
    let rows = transcript_rows(&items, &chat.turns.iter().map(|(k, v)| (k.clone(), v.clone())).collect(), chat.now);
    let live = chat.turns.values().any(|t| t.status == TurnStatus::Running);
    let running = chat.turns.values().find(|t| t.status == TurnStatus::Running).map(|t| t.run_id.clone());
    let places = row_places(&rows, &HashMap::new(), live, running.as_deref());
    let data = Data { items: &chat.items, turns: &chat.turns, executions: &chat.executions, extra: &chat.extra, summaries: &chat.summaries, tint: None, latest: Some(&chat.latest) };
    let viewport = reference["viewport"]["height"].as_f64().unwrap_or(900.) as f32;
    let settings = Settings { view, serves: Default::default(), viewport, reduced_motion: false, frozen: true, activity_at: None, plan_docked: false };
    let mut disclosures = Disclosures::default();
    let mut styles = Styles::default();
    let mut out_rows: Vec<Value> = Vec::new();
    let mut outside: Vec<Value> = Vec::new();
    let mut outside_counts = HashMap::new();
    let mut drawn = Vec::new();
    let by_key: HashMap<&str, (usize, &TranscriptRow)> = rows.iter().enumerate().map(|(i, r)| (r.id(), (i, r))).collect();
    for wrow in reference["rows"].as_array().into_iter().flatten() {
        let key = wrow["key"].as_str().unwrap_or_default();
        let index = wrow["index"].as_i64().unwrap_or(-1);
        if index < 0 {
            continue;
        }
        let index = index as usize;
        let b = &wrow["bounds"];
        let f = |k: &str| b[k].as_f64().unwrap_or(0.) as f32;
        let bounds = Rect { x: f("x"), y: f("y"), w: f("w"), h: f("h") };
        let Some(&(i, row)) = by_key.get(key) else {
            eprintln!("worklog corpus: no row {key} natively");
            continue;
        };
        let kind = wrow["type"].as_str().unwrap_or("work");
        let mut counts = HashMap::new();
        let question = matches!(row, TranscriptRow::User { id } if chat.items.get(id).is_some_and(|it| it.questionnaire.is_some()));
        let mut blocks = Vec::new();
        let height;
        if matches!(row, TranscriptRow::Work(_)) || question {
            let mut state = RowState::default();
            let started = std::time::Instant::now();
            let mut out = super::lay_out(row, places[i], &data, settings, look, &mut disclosures, &mut state, shaper, bounds.w, chat.now);
            for class in presses {
                let hits: Vec<usize> = (0..out.hits.len()).filter(|&h| out.hits[h].focus.as_ref().is_some_and(|f| f.class == class.as_str())).collect();
                if hits.is_empty() {
                    continue;
                }
                for h in hits {
                    super::press(&out, h, &mut disclosures, &mut state);
                }
                out = super::lay_out(row, places[i], &data, settings, look, &mut disclosures, &mut state, shaper, bounds.w, chat.now);
            }
            LAID.with(|l| l.set(l.get() + started.elapsed().as_secs_f64() * 1000.));
            height = out.height;
            // The first button of the class in the page's order has the keyboard.
            let focused = focus.and_then(|class| out.focus_order().into_iter().find(|&h| out.hits[h].focus.as_ref().is_some_and(|f| f.class == class)));
            if focused.is_some() {
                focus = None;
            }
            let seen = focused.map(|h| out.focused(h));
            let (inside, outer) = geometry::blocks(seen.as_ref().unwrap_or(&out), index, bounds.x, bounds.y, &mut styles, &mut counts, &mut outside_counts);
            blocks.push(geometry::row_block(index, bounds.x, bounds.y, bounds.w, height, look.ink, &mut styles));
            blocks.extend(inside);
            outside.extend(outer);
            drawn.push(Drawn::Work { out, x: bounds.x, y: bounds.y, focus: focused });
        } else {
            let TranscriptRow::User { id } = row else { continue };
            let text = chat.items.get(id).map(|i| i.text.clone()).unwrap_or_default();
            let laid = crate::timeline::layout::user(shaper, &look.md, &text, bounds.w);
            // `.user-turn { padding-top: 12px }`; the actions under the bubble are the list's.
            let placed = Placed { laid: std::sync::Arc::new(laid), user: true, x: bounds.x, y: bounds.y + 12. };
            height = bounds.h;
            blocks.push(geometry::row_block(index, bounds.x, bounds.y, bounds.w, bounds.h, look.ink, &mut styles));
            blocks.extend(crate::timeline::corpus::blocks(index, &placed, &mut counts, &mut styles, Some(&format!("r{index}/row#0"))));
            drawn.push(Drawn::User(placed));
        }
        out_rows.push(json!({ "index": index, "key": key, "type": kind, "bounds": { "x": bounds.x, "y": bounds.y, "w": bounds.w, "h": (height * 100.).round() / 100. }, "blocks": blocks }));
    }
    if !outside.is_empty() {
        out_rows.push(json!({ "index": -1, "key": "outside", "type": "outside", "bounds": reference["rows"].as_array().and_then(|r| r.iter().find(|r| r["index"] == -1)).map(|r| r["bounds"].clone()).unwrap_or(json!({ "x": 0, "y": 0, "w": 0, "h": 0 })), "blocks": outside }));
    }
    let mut g = json!({ "schema": "cadrega.timeline-geometry/1", "renderer": "native", "styles": styles.list, "rows": out_rows, "endless": 0 });
    for k in ["chat", "view", "theme", "width", "scale", "now", "timeZone", "imageSize", "viewport", "timeline"] {
        g[k] = reference[k].clone();
    }
    (g, drawn)
}

pub fn run(options: Options) {
    // The corpus's moment is Rome's.
    unsafe {
        std::env::set_var("TZ", "Europe/Rome");
        libc_tzset();
    }
    let mut chats = HashMap::new();
    for entry in std::fs::read_dir(&options.chats).into_iter().flatten().flatten() {
        if let Some((id, chat)) = read_chat(&entry.path()) {
            chats.insert(id, chat);
        }
    }
    let renders = references(&options.reference, &options, &chats);
    let _ = std::fs::create_dir_all(&options.out);
    let appearance: Option<Appearance> = serde_json::from_str(&std::fs::read_to_string(options.look.join("appearance.json")).unwrap_or_default()).ok();
    let style_id = std::fs::read_to_string(options.look.join("styles/active.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v["id"].as_str().map(str::to_string)).unwrap_or_else(|| "flat".into());
    let style = StyleDoc::certified_one(&style_id).unwrap_or_else(|| StyleDoc::flat().clone());
    eprintln!("worklog corpus: {} renders, {} chats, look {style_id}", renders.len(), chats.len());
    gpui::FONT_SMOOTHING.store(std::env::var("CADREGA_FONT_SMOOTHING").as_deref() == Ok("1"), std::sync::atomic::Ordering::Relaxed);
    let chats = std::rc::Rc::new(chats);
    let application = crate::shield::application();
    application.run(move |cx: &mut App| {
        crate::kit::init(cx);
        crate::timeline::fonts::register(cx);
        let chats = chats.clone();
        cx.spawn(async move |cx: &mut AsyncApp| {
            for (path, reference) in renders {
                let name = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
                let width = reference["width"].as_f64().unwrap_or(760.) as f32;
                let height = reference["timeline"]["height"].as_f64().unwrap_or(1000.) as f32;
                let mode = if reference["theme"] == "light" { Mode::Light } else { Mode::Dark };
                let look = WorkLook::new(mode, &style, appearance.as_ref(), options.icons);
                let chat_id = reference["chat"].as_str().unwrap_or_default().to_string();
                let image = format!("{name}.png");
                let out_dir = options.out.clone();
                let shot = options.shot;
                let focus = options.focus.clone();
                let presses = options.press.clone();
                let chats = chats.clone();
                let painted = std::rc::Rc::new(std::cell::Cell::new(-1.));
                let painted2 = painted.clone();
                let window = cx.update(|cx| {
                    let bounds = Bounds::centered(None, size(px(width), px(TILE + TOP)), cx);
                    cx.open_window(
                        WindowOptions { window_bounds: Some(WindowBounds::Windowed(bounds)), titlebar: Some(TitlebarOptions { title: None, appears_transparent: true, traffic_light_position: Some(point(px(8.), px(8.))) }), focus: false, ..Default::default() },
                        |window, cx| {
                            let mut shaper = GpuiShaper::new(window.text_system().clone());
                            shaper.scale = window.scale_factor();
                            let chat = &chats[&chat_id];
                            let (mut g, rows) = render(&mut shaper, &look, chat, &reference, focus.as_deref(), &presses);
                            g["image"] = json!(image.clone());
                            let _ = std::fs::write(out_dir.join(format!("{name}.json")), serde_json::to_string(&g).unwrap_or_default());
                            cx.new(|_| Sheet { rows, look: look.clone(), scroll: 0., painted: painted2 })
                        },
                    )
                });
                let Ok(Ok(window)) = window else { continue };
                cx.background_executor().timer(Duration::from_millis(300)).await;
                let (scale, viewport) = cx.update(|cx| window.update(cx, |_, w, _| (w.scale_factor(), f32::from(w.viewport_size().height))).unwrap_or((2., TILE + TOP))).unwrap_or((2., TILE + TOP));
                let scale = scale as f64;
                let tile_h = (viewport - TOP).floor().max(100.);
                let count = (height / tile_h).ceil().max(1.) as usize;
                let mut tiles = Vec::new();
                for k in 0..if shot { count } else { 0 } {
                    let want = k as f32 * tile_h;
                    let _ = cx.update(|cx| {
                        window.update(cx, |sheet, _, cx| {
                            sheet.scroll = want;
                            cx.notify();
                        })
                    });
                    for _ in 0..40 {
                        cx.background_executor().timer(Duration::from_millis(50)).await;
                        if painted.get() == want {
                            break;
                        }
                    }
                    cx.background_executor().timer(Duration::from_millis(150)).await;
                    let tile = std::env::temp_dir().join(format!("cadrega-worklog-{}-{name}-{k}.png", std::process::id())).to_string_lossy().to_string();
                    // A tile taken before the window has drawn is the bare ground, a file of a
                    // few kilobytes: taken again, a little later (a loaded machine is slow).
                    let mut ok = false;
                    for attempt in 0..4 {
                        if attempt > 0 {
                            cx.background_executor().timer(Duration::from_millis(400)).await;
                        }
                        ok = cx
                            .update(|cx| {
                                window.update(cx, |_, w, _| {
                                    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
                                    match HasWindowHandle::window_handle(w).map(|h| h.as_raw()) {
                                        Ok(RawWindowHandle::AppKit(h)) => crate::shot::window(h.ns_view.as_ptr() as cocoa::base::id, &tile),
                                        _ => false,
                                    }
                                })
                            })
                            .ok()
                            .and_then(Result::ok)
                            .unwrap_or(false);
                        if !ok || std::fs::metadata(&tile).map_or(0, |m| m.len()) <= 24_000 {
                            continue;
                        }
                        // And the frame it shows is the last: two shots in a row agree.
                        cx.background_executor().timer(Duration::from_millis(120)).await;
                        let again = format!("{tile}.again.png");
                        let ok2 = cx
                            .update(|cx| {
                                window.update(cx, |_, w, _| {
                                    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
                                    match HasWindowHandle::window_handle(w).map(|h| h.as_raw()) {
                                        Ok(RawWindowHandle::AppKit(h)) => crate::shot::window(h.ns_view.as_ptr() as cocoa::base::id, &again),
                                        _ => false,
                                    }
                                })
                            })
                            .ok()
                            .and_then(Result::ok)
                            .unwrap_or(false);
                        let same = ok2 && std::fs::read(&again).ok() == std::fs::read(&tile).ok();
                        let _ = std::fs::remove_file(&again);
                        if same {
                            break;
                        }
                    }
                    if ok {
                        let rows = ((height - want).min(tile_h) as f64) * scale;
                        tiles.push((tile, want as f64 * scale, TOP as f64 * scale, rows));
                    }
                }
                let ground = gpui::Rgba::from(look.md.background);
                let picture = options.out.join(&image).to_string_lossy().to_string();
                let ok = !shot || crate::shot::stitch(&tiles, (width as f64 * scale) as usize, (height as f64 * scale) as usize, [ground.r as f64, ground.g as f64, ground.b as f64], &picture);
                for (tile, ..) in &tiles {
                    let _ = std::fs::remove_file(tile);
                }
                eprintln!("worklog {name}: {} tiles{}", tiles.len(), if ok { "" } else { ", no picture" });
                let _ = cx.update(|cx| window.update(cx, |_, w, _| w.remove_window()));
            }
            LAID.with(|l| eprintln!("worklog corpus: work rows laid out in {:.1} ms in all", l.get()));
            let _ = cx.update(|cx| cx.quit());
        })
        .detach();
    });
}

unsafe extern "C" {
    #[link_name = "tzset"]
    fn libc_tzset();
}
