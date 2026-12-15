//! `cadrega-shell --timeline-list [--data .test-data/timeline-corpus] [--reference <web>]
//! [--out .test-data/timeline-list/native] [--only <chat>,…] [--views <v>,…] [--widths <w>,…]
//! [--themes dark,light] [--bench [--bench-chat <chat>] [--bench-out <file.json>]]`
//!
//! The native list itself on the corpus (docs/shell.md, "The timeline: the native list"):
//! a core started alone on a copy of the corpus's data (`CADREGA_FROZEN_RUNS=1`, its clock
//! and time zone the corpus's), read by the native timeline as the window reads it (its own
//! connection, `Feed`, the rows, the blocks, the list), and every render the reference has
//! written in the geometry schema for `scripts/shell/timeline-compare.mjs`. Unlike the
//! prototype's corpus mode, nothing is placed where the reference has it: rows, their gaps
//! and the blocks inside are the list's own; the window around the column is the reference's
//! (`window`), as the shell would give it. Computed from the layout, not drawn, so it works
//! with the screen locked; the picture is the page's ground only.
//!
//! `--bench`: the list in a window of 760 × 900 on a long chat: two fingers scrolling it to
//! its end and back, frame by frame, then an answer of 25,000 characters streamed into it as
//! `item.delta` events (the core's own) in 24-character pieces, one a frame; each frame's
//! cost (the timeline's work, its painting) and the gaps between frames, as bench.rs reads
//! the shell's.
use super::corpus::{Styles, blocks, r2, rgb};
use super::layout::{BoxLook, Rect};
use super::native::{self, Frame, NativeTimeline};
use super::worklog::WorkLook;
use super::view::Placed;
use crate::kit::Mode;
use crate::kit::style::StyleDoc;
use cadrega_core_client::{Appearance, Endpoint, Push, TranscriptView};
use gpui::{App, AppContext, AsyncApp, Bounds, Context, Entity, IntoElement, Render, Window, WindowBounds, WindowOptions, div, prelude::*, px, size};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

pub struct Options {
    data: PathBuf,
    reference: PathBuf,
    out: PathBuf,
    only: Vec<String>,
    views: Vec<String>,
    widths: Vec<String>,
    themes: Vec<String>,
    bench: bool,
    bench_chat: String,
    bench_out: Option<PathBuf>,
}

impl Options {
    pub fn parse(args: &[String]) -> Option<Options> {
        args.iter().position(|a| a == "--timeline-list")?;
        let value = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
        let list = |name: &str| value(name).map(|v| v.split(',').map(str::to_string).collect()).unwrap_or_default();
        Some(Options {
            data: value("--data").unwrap_or_else(|| ".test-data/timeline-corpus".into()).into(),
            reference: value("--reference").unwrap_or_else(|| ".test-data/timeline-reference/web".into()).into(),
            out: value("--out").unwrap_or_else(|| ".test-data/timeline-list/native".into()).into(),
            only: list("--only"),
            views: list("--views"),
            widths: list("--widths"),
            themes: list("--themes"),
            bench: args.iter().any(|a| a == "--bench"),
            bench_chat: value("--bench-chat").unwrap_or_else(|| "corpus-markdown".into()),
            bench_out: value("--bench-out").map(PathBuf::from),
        })
    }
}

/// A core alone on a copy of the corpus's data; gone with the check.
pub(crate) struct CoreProcess {
    child: Child,
    dir: PathBuf,
}

impl Drop for CoreProcess {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

pub(crate) fn start_core(corpus: &Path) -> Result<(CoreProcess, Endpoint), String> {
    if crate::shield::enabled() {
        crate::shield::fail("the timeline corpus core needs a launcher-provisioned profile");
    }
    let dir = std::env::temp_dir().join(format!("cadrega-timeline-list-{}", std::process::id()));
    let data = dir.join("data");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // A clone of the data (APFS), so the corpus is never written.
    let copied = Command::new("cp").args(["-c", "-R"]).arg(corpus.join("data")).arg(&data).status().map_err(|e| e.to_string())?;
    if !copied.success() {
        return Err("could not copy the corpus's data".into());
    }
    let mut child = Command::new("node")
        .arg("dist/core/core.mjs")
        .env("CADREGA_DATA_DIR", &data)
        .env("CADREGA_WORKSPACE", &data)
        .env("CADREGA_DEMO", "1")
        .env("CADREGA_FROZEN_RUNS", "1")
        .env("CADREGA_USAGE", "0")
        .env("CADREGA_PULL_REQUESTS", "0")
        .env_remove("ELECTRON_RUN_AS_NODE")
        .env_remove("CADREGA_DESKTOP_LINK")
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("node dist/core/core.mjs: {e}"))?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let mut lines = BufReader::new(stdout).lines();
    let process = CoreProcess { child, dir };
    let started = Instant::now();
    while started.elapsed() < Duration::from_secs(30) {
        let Some(Ok(line)) = lines.next() else { break };
        if line.starts_with("Cadrega 3:") {
            let endpoint = Endpoint::parse(&line).map_err(|e| e.to_string())?;
            // Its output is read on, so it never blocks on a full pipe.
            std::thread::spawn(move || for _ in lines {});
            return Ok((process, endpoint));
        }
    }
    Err("the core did not say where it is".into())
}

/// What a render is: the chat, the view, the theme, the width; from the reference's files.
#[derive(Clone, Debug)]
struct Render_ {
    name: String,
    chat: String,
    view: TranscriptView,
    theme: Mode,
    width: f32,
    reference: Value,
}

fn view_named(name: &str) -> TranscriptView {
    match name {
        "compact" => TranscriptView::Compact,
        "detailed" => TranscriptView::Detailed,
        _ => TranscriptView::Reasoning,
    }
}

fn renders(options: &Options) -> Vec<Render_> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(&options.reference) else { return out };
    let mut paths: Vec<PathBuf> = entries.filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.extension().is_some_and(|e| e == "json")).collect();
    paths.sort();
    for path in paths {
        let Ok(g) = std::fs::read_to_string(&path).map_err(|_| ()).and_then(|t| serde_json::from_str::<Value>(&t).map_err(|_| ())) else { continue };
        if g["schema"] != "cadrega.timeline-geometry/1" {
            continue;
        }
        let chat = g["chat"].as_str().unwrap_or_default().to_string();
        let view = g["view"].as_str().unwrap_or("reasoning").to_string();
        let theme = g["theme"].as_str().unwrap_or("dark").to_string();
        let width = g["width"].as_f64().unwrap_or(760.);
        let keep = |list: &Vec<String>, v: &str| list.is_empty() || list.iter().any(|x| x == v);
        if !keep(&options.only, &chat) || !keep(&options.views, &view) || !keep(&options.themes, &theme) || !keep(&options.widths, &format!("{width}")) {
            continue;
        }
        let name = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        out.push(Render_ { name, chat, view: view_named(&view), theme: if theme == "light" { Mode::Light } else { Mode::Dark }, width: width as f32, reference: g });
    }
    out
}

/// The window the check draws in: the native timeline for one chat, as the shell places it.
struct Host {
    timeline: Entity<NativeTimeline>,
    chat: String,
    width: f32,
    height: f32,
    /// The shell's window the column is in (the reference's `window`): media queries and the
    /// in-flow viewport units are its.
    window: (f32, f32),
    now: Option<f64>,
    appearance: Appearance,
    look: WorkLook,
    look_key: String,
    /// The bench's: what a frame does before it is drawn, and the times between frames.
    step: Option<Box<dyn FnMut(&mut NativeTimeline, usize) -> bool>>,
    /// The display at its highest rate while the bench runs, as the shell asks it while
    /// something moves (refresh.rs).
    rate: Option<crate::refresh::HighRate>,
    frames: usize,
    last: Option<Instant>,
    pub gaps: Vec<f64>,
    pub works: Vec<f64>,
}

impl Host {
    /// The shell's frame for the timeline, without drawing: what `render` does first.
    fn drive(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let rect = Rect { x: 0., y: 0., w: self.width, h: self.height };
        let places = vec![(self.chat.clone(), rect, (0., self.width, 0.))];
        let look = self.look.clone();
        let make_look = move || look.clone();
        let now = self.now.unwrap_or_else(native::epoch_ms);
        let appearance = self.appearance.clone();
        let chat = self.chat.clone();
        let look_key = self.look_key.clone();
        let shell_window = self.window;
        self.timeline.update(cx, |t, cx| t.prepare(Frame { front: &chat, run: None, activity: Default::default(), approvals: &[], labels_on_screen: true, appearance: Some(&appearance), look_key: &look_key, make_look: &make_look, neighbours: &[], places: &places, clips: &[], unders: &[], window: shell_window, now, moving: false, ahead: &[], chats_rev: (0, 0), accounts_rev: 0, accounts: &Default::default, docked: &[], underlaps: &[], footers: &[] }, window, cx))
    }
}

impl Render for Host {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let started = Instant::now();
        if let Some(last) = self.last {
            self.gaps.push(last.elapsed().as_secs_f64() * 1000.);
        }
        self.last = Some(started);
        let mut more = false;
        if self.step.is_some() && self.rate.is_none() {
            use raw_window_handle::{HasWindowHandle, RawWindowHandle};
            if let Ok(RawWindowHandle::AppKit(h)) = HasWindowHandle::window_handle(window).map(|h| h.as_raw()) {
                let mut rate = crate::refresh::HighRate::new(h.ns_view.as_ptr() as cocoa::base::id);
                rate.set(true);
                self.rate = Some(rate);
            }
        }
        if let Some(step) = self.step.as_mut() {
            let n = self.frames;
            more |= self.timeline.update(cx, |t, _| step(t, n));
            self.frames += 1;
        }
        more |= self.drive(window, cx);
        let rect = Rect { x: 0., y: 0., w: self.width, h: self.height };
        if more || self.step.is_some() {
            window.request_animation_frame();
        }
        self.works.push(started.elapsed().as_secs_f64() * 1000.);
        let bg = self.look.md.background;
        div().size_full().bg(bg).child(NativeTimeline::element(&self.timeline, &self.chat, rect, 1., None::<crate::timeline::native::Watch<String>>, cx))
    }
}

pub(crate) fn appearance_of(data: &Path, view: TranscriptView) -> (Appearance, Option<crate::kit::Appearance>, StyleDoc) {
    let text = std::fs::read_to_string(data.join("data/appearance.json")).unwrap_or_else(|_| "{}".into());
    let mut core: Appearance = serde_json::from_str(&text).unwrap_or_default();
    core.transcript_view = view;
    let kit: Option<crate::kit::Appearance> = serde_json::from_str(&text).ok();
    let style_id = std::fs::read_to_string(data.join("data/styles/active.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v["id"].as_str().map(str::to_string)).unwrap_or_else(|| "flat".into());
    let style = StyleDoc::certified_one(&style_id).unwrap_or_else(|| StyleDoc::flat().clone());
    (core, kit, style)
}

/// A box's style as the page computes it for one that paints no text of its own: what it
/// inherits (the body's font, at its size), its ink, how it wraps and aligns.
fn plain(styles: &mut Styles, size: f32, line: f32, color: gpui::Hsla, white_space: &str, align: &str) -> usize {
    let c = rgb(Some(color));
    let px = |v: f32| if v.fract() == 0. { format!("{v}px") } else { format!("{}px", (v * 100.).round() / 100.) };
    styles.add(json!({
        "fontFamily": "\"Inter Variable\", -apple-system, \"system-ui\", \"Segoe UI\", Arial, sans-serif",
        "fontSize": px(size), "fontWeight": "400", "fontStyle": "normal", "lineHeight": px(line), "letterSpacing": "-0.176px",
        "color": c, "backgroundColor": "rgba(0, 0, 0, 0)",
        "borderTopWidth": "0px", "borderRightWidth": "0px", "borderBottomWidth": "0px", "borderLeftWidth": "0px",
        "borderTopColor": c, "borderRightColor": c, "borderBottomColor": c, "borderLeftColor": c,
        "borderTopLeftRadius": "0px", "borderTopRightRadius": "0px", "borderBottomRightRadius": "0px", "borderBottomLeftRadius": "0px",
        "paddingTop": "0px", "paddingRight": "0px", "paddingBottom": "0px", "paddingLeft": "0px",
        "opacity": "1", "textDecorationLine": "none", "textAlign": align, "whiteSpace": white_space,
    }))
}

/// A chat's list as the geometry schema has it: each row with its blocks, keyed as the
/// reference keys them, from the column's left and the timeline's top.
fn geometry(timeline: &NativeTimeline, render: &Render_, chat: &str) -> Option<Value> {
    let view = timeline.view(chat)?;
    let look = &timeline.look.as_ref()?.md;
    let (rect, left) = *timeline.drawn_at.get(chat)?;
    let left = left - rect.x;
    let feed = timeline.feed.as_ref()?;
    let mut styles = Styles::default();
    let mut rows: Vec<Value> = Vec::new();
    // What the work log files outside the rows (a group's items in its own scroller), as the
    // probe files them.
    let mut outside: Vec<Value> = Vec::new();
    let mut outside_counts: HashMap<String, usize> = HashMap::new();
    let mut cursor = view.list.top_pad;
    let row_count = feed.rows.len();
    for r in 0..row_count {
        let row = &feed.rows[r];
        let blocks_of: Vec<usize> = (0..view.list.items.len()).filter(|&i| view.list.items[i].data.spec.row == r).collect();
        let user = matches!(row, cadrega_transcript::TranscriptRow::User { .. });
        let start = cursor;
        let end = match blocks_of.last() {
            Some(&i) => view.list.items[i].bottom() + if user { 0. } else { super::blocks::WORK_END },
            None => start + if user { 0. } else { super::blocks::WORK_END },
        };
        cursor = end;
        let key = row.id().to_string();
        let row_key = format!("r{r}/row#0");
        let row_style = plain(&mut styles, 16., 22.4, look.ink, "normal", "start");
        let mut out = vec![json!({ "key": row_key, "role": "row", "parent": null, "bounds": { "x": r2(left), "y": r2(start), "w": r2(view.row_width), "h": r2(end - start) }, "style": row_style, "visible": true, "text": "" })];
        let mut counts: HashMap<String, usize> = HashMap::new();
        for &i in &blocks_of {
            let item = &view.list.items[i];
            let Some(drawn) = &item.data.drawn else { continue };
            // The work log's pieces write their own geometry (worklog/geometry.rs).
            if let Some(o) = &drawn.out {
                let (inside, outer) = super::worklog::geometry::blocks(o, r, left, item.y, &mut styles, &mut counts, &mut outside_counts);
                out.extend(inside);
                outside.extend(outer);
                continue;
            }
            let placed = Placed { laid: drawn.laid.clone(), user, x: left, y: item.y };
            let shows = drawn.hover_always;
            let emitted = blocks(r, &placed, &mut counts, &mut styles, Some(&row_key));
            // Each box's text, by the box: what it is decides where it goes and whether it shows.
            let text_of: Vec<Option<usize>> = drawn.laid.boxes.iter().map(|b| b.text).collect();
            let in_attachment = |t: usize| drawn.attachments.iter().position(|a| a.texts.contains(&t));
            let is_mention = |t: usize| drawn.mentions.iter().any(|m| m.title == t);
            let icon_block = |counts: &mut HashMap<String, usize>, styles: &mut Styles, icon: &super::blocks::Icon, style: usize| {
                let n = counts.entry("icon".into()).or_insert(0);
                let key = format!("r{r}/icon#{n}");
                *n += 1;
                let _ = styles;
                json!({
                    "key": key, "role": "icon", "parent": row_key,
                    "bounds": { "x": r2(left + icon.rect.x), "y": r2(item.y + icon.rect.y), "w": r2(icon.rect.w), "h": r2(icon.rect.h) },
                    "style": style, "visible": !icon.hover || shows, "text": "",
                })
            };
            // A person's attachments first, as the page has them above the bubble: a picture's
            // frame and its picture, or a file's card, its icon, its name, its kind and size.
            for (k, a) in drawn.attachments.iter().enumerate() {
                let r_ = a.rect;
                let bounds = |x: f32, y: f32, w: f32, h: f32| json!({ "x": r2(left + x), "y": r2(item.y + y), "w": r2(w), "h": r2(h) });
                if a.picture {
                    let n = counts.entry("attachment-preview".into()).or_insert(0);
                    let key = format!("r{r}/attachment-preview#{n}");
                    *n += 1;
                    let st = plain(&mut styles, 16., 22.4, look.ink, "normal", "left");
                    out.push(json!({ "key": key, "role": "attachment-preview", "parent": row_key, "bounds": bounds(r_.x, r_.y, r_.w, r_.h), "style": st, "visible": true, "text": "" }));
                    let n = counts.entry("img".into()).or_insert(0);
                    let img = format!("r{r}/img#{n}");
                    *n += 1;
                    out.push(json!({ "key": img, "role": "img", "parent": key, "bounds": bounds(r_.x + 1., r_.y + 1., r_.w - 2., r_.h - 2.), "style": st, "visible": true, "text": "" }));
                } else {
                    let n = counts.entry("attachment-file".into()).or_insert(0);
                    let key = format!("r{r}/attachment-file#{n}");
                    *n += 1;
                    let st = plain(&mut styles, 13., 20., look.ink, "normal", "left");
                    out.push(json!({ "key": key, "role": "attachment-file", "parent": row_key, "bounds": bounds(r_.x, r_.y, r_.w, r_.h), "style": st, "visible": true, "text": "" }));
                    if let Some(icon) = a.icon.and_then(|i| drawn.icons.get(i)) {
                        let st = plain(&mut styles, 13., 20., icon.color, "normal", "left");
                        out.push(icon_block(&mut counts, &mut styles, icon, st));
                    }
                    for (bi, t) in text_of.iter().enumerate() {
                        if t.and_then(in_attachment) == Some(k) {
                            out.push(emitted[bi].clone());
                        }
                    }
                }
            }
            // The action row's pieces (labels and icons) in the page's order: left to right.
            let mut actions: Vec<(f64, Value)> = Vec::new();
            let mut mentions: Vec<Value> = Vec::new();
            for (bi, b) in emitted.iter().enumerate() {
                let t = text_of.get(bi).copied().flatten();
                if t.is_some_and(|t| in_attachment(t).is_some()) {
                    continue;
                }
                let role = b["role"].as_str().unwrap_or_default();
                if t.is_some_and(is_mention) {
                    mentions.push(b.clone());
                    continue;
                }
                let label = t.is_some_and(|t| drawn.laid.texts[t].role == super::layout::Role::Marker);
                if label {
                    let mut b = b.clone();
                    // A message's receipt does not wrap (`.user-actions__receipt`).
                    if role == "span" {
                        let style = plain(&mut styles, 15., 21., look.muted, "nowrap", "start");
                        b["style"] = json!(style);
                        for run in b["runs"].as_array_mut().into_iter().flatten() {
                            run["style"] = json!(style);
                        }
                    }
                    // Under the pointer only, but the latest turn's.
                    let hover = t.is_some_and(|t| t >= drawn.hover_from);
                    b["visible"] = json!(!hover || shows);
                    actions.push((b["bounds"]["x"].as_f64().unwrap_or(0.), b));
                } else {
                    out.push(b.clone());
                }
            }
            // An attached chat's mark and title, in the bubble's text.
            for m in &drawn.mentions {
                if let Some(icon) = drawn.icons.get(m.icon) {
                    // In the message's type: its mark is 1em.
                    let st = plain(&mut styles, icon.rect.w, 26., icon.color, "pre-wrap", "start");
                    out.push(icon_block(&mut counts, &mut styles, icon, st));
                }
            }
            out.extend(mentions);
            for (ii, icon) in drawn.icons.iter().enumerate() {
                if drawn.attachments.iter().any(|a| a.icon == Some(ii)) || drawn.mentions.iter().any(|m| m.icon == ii) {
                    continue;
                }
                // In a message's actions, 15 px (the receipt's own icon does not wrap); in a
                // turn's, the work log's 16 px; a button's text aligns left.
                let style = match (user, icon.name) {
                    (true, "checkDouble") => plain(&mut styles, 15., 21., icon.color, "nowrap", "start"),
                    (true, _) => plain(&mut styles, 15., 21., icon.color, "normal", "left"),
                    (false, _) => plain(&mut styles, 16., 22.4, icon.color, "normal", "left"),
                };
                actions.push((left as f64 + icon.rect.x as f64, icon_block(&mut counts, &mut styles, icon, style)));
            }
            actions.sort_by(|a, b| a.0.total_cmp(&b.0));
            out.extend(actions.into_iter().map(|(_, b)| b));
            // A page an agent showed: its island's frame (`.visual-live`, the page's own box), and
            // the button over its corner the page draws (`.visual-open`, under the pointer).
            if let Some(v) = drawn.visual {
                let (x, y) = (left + v.x, item.y + v.y);
                let mut key = |role: &str| {
                    let n = counts.entry(role.to_string()).or_insert(0);
                    *n += 1;
                    format!("r{r}/{role}#{}", *n - 1)
                };
                let st = plain(&mut styles, 16., 22.4, look.ink, "normal", "start");
                let (live, open, icon) = (key("visual-live"), key("visual-open"), key("icon.is-codex"));
                out.push(json!({ "key": live, "role": "visual-live", "parent": row_key, "bounds": { "x": r2(x), "y": r2(y), "w": r2(v.w), "h": r2(v.h) }, "style": st, "visible": true, "text": "" }));
                out.push(json!({ "key": open, "role": "visual-open", "parent": row_key, "bounds": { "x": r2(x + v.w - 34.), "y": r2(y + 8.), "w": 26, "h": 26 }, "style": st, "visible": false, "text": "" }));
                out.push(json!({ "key": icon, "role": "icon.is-codex", "parent": format!("r{r}/visual-open#0"), "bounds": { "x": r2(x + v.w - 29.), "y": r2(y + 13.), "w": 16, "h": 16 }, "style": st, "visible": false, "text": "" }));
            }
            if let Some(p) = drawn.placeholder {
                out.push(json!({ "key": format!("r{r}/placeholder#{i}"), "role": "native-placeholder", "parent": row_key, "bounds": { "x": r2(left + p.x), "y": r2(item.y + p.y), "w": r2(p.w), "h": r2(p.h) }, "style": styles.block(&BoxLook::default()), "visible": true, "text": "" }));
            }
        }
        rows.push(json!({ "index": r, "key": key, "type": if user { "user" } else { "work" }, "bounds": { "x": r2(left), "y": r2(start), "w": r2(view.row_width), "h": r2(end - start) }, "blocks": out }));
    }
    let height = view.list.content;
    // What is outside the rows: the fade into the composer and the button back to the latest,
    // hidden at the end; on the rows' end, `.timeline-foot`'s place.
    let end = height - super::list::PAD_BOTTOM;
    let fade = plain(&mut styles, 16., 22.4, look.ink, "normal", "start");
    let (jump_ink, mode_dark) = (if look.mode == Mode::Dark { gpui::rgb(0xcfcfcf) } else { gpui::rgb(0x272727) }, look.mode == Mode::Dark);
    let _ = mode_dark;
    let jump_icon = plain(&mut styles, 12., 16.8, jump_ink.into(), "normal", "left");
    // `.jump-latest`: a round chip with a 1 px edge the style paints.
    let mut chip = styles.list[jump_icon].clone();
    for side in ["Top", "Right", "Bottom", "Left"] {
        chip[format!("border{side}Width")] = json!("1px");
        chip[format!("border{side}Color")] = json!("rgba(0, 0, 0, 0)");
    }
    for corner in ["TopLeft", "TopRight", "BottomRight", "BottomLeft"] {
        chip[format!("border{corner}Radius")] = json!("50%");
    }
    let jump = styles.add(chip);
    let jx = left + view.row_width / 2. - 18. - 5.;
    let foot = json!([
        { "key": "out/timeline-fade#0", "role": "timeline-fade", "parent": null, "bounds": { "x": r2(left - 14.), "y": r2(end - 96.), "w": r2(view.row_width + 28.), "h": 96 }, "style": fade, "visible": false, "text": "" },
        { "key": "out/jump-latest#0", "role": "jump-latest", "parent": null, "bounds": { "x": r2(jx), "y": r2(end - 3. - 36.), "w": 36, "h": 36 }, "style": jump, "visible": false, "text": "" },
        { "key": "out/icon#0", "role": "icon", "parent": "out/jump-latest#0", "bounds": { "x": r2(jx + 9.5), "y": r2(end - 3. - 36. + 9.5), "w": 17, "h": 17 }, "style": jump_icon, "visible": false, "text": "" },
    ]);
    outside.extend(foot.as_array().cloned().unwrap_or_default());
    rows.push(json!({ "index": -1, "key": "outside", "type": "outside", "bounds": { "x": r2(left), "y": 0, "w": r2(view.row_width), "h": r2(height) }, "blocks": outside }));
    let mut g = json!({
        "schema": "cadrega.timeline-geometry/1",
        "renderer": "native",
        "chat": render.chat,
        "view": render.reference["view"],
        "theme": render.reference["theme"],
        "width": render.width,
        "window": render.reference["window"],
        "scale": 2,
        "now": render.reference["now"],
        "timeZone": render.reference["timeZone"],
        "image": format!("{}.png", render.name),
        "imageSize": { "width": (render.width * 2.) as i64, "height": (height * 2.).round() as i64 },
        "viewport": { "width": render.width, "height": height },
        "timeline": { "x": 0, "y": 0, "width": render.width, "height": r2(height) },
        "styles": styles.list,
        "rows": rows,
        "endless": 0,
    });
    if g["now"].is_null() {
        g["now"] = json!(0);
    }
    Some(g)
}

pub fn run(options: Options) {
    let corpus: Value = std::fs::read_to_string(options.data.join("corpus.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
    let now = corpus["now"].as_f64();
    // The corpus's time zone, for every time the rows say.
    if let Some(tz) = corpus["timeZone"].as_str() {
        // SAFETY: set before any thread of ours reads the environment or the local time.
        unsafe {
            std::env::set_var("TZ", tz);
        }
        unsafe extern "C" {
            fn tzset();
        }
        // SAFETY: tzset reads TZ and has no other effect.
        unsafe { tzset() };
    }
    let renders = renders(&options);
    if renders.is_empty() && !options.bench {
        return eprintln!("timeline-list: no render of the reference in {} matches", options.reference.display());
    }
    let (core, endpoint) = match start_core(&options.data) {
        Ok(started) => started,
        Err(error) => return eprintln!("timeline-list: {error}"),
    };
    // A Bot's chat in bubbles keeps its own web timeline (column.rs): not the native list's.
    let bots: Vec<String> = cadrega_core_client::Client::new(endpoint.clone())
        .call_blocking("bootstrap", Value::Null)
        .ok()
        .and_then(|b| b["conversations"].as_array().cloned())
        .into_iter()
        .flatten()
        .filter(|c| c["bot"].is_object() && c["bot"]["display"].as_str() != Some("full"))
        .filter_map(|c| c["id"].as_str().map(str::to_string))
        .collect();
    let renders: Vec<Render_> = renders.into_iter().filter(|r| !bots.contains(&r.chat)).collect();
    eprintln!("timeline-list: core at {}, {} renders", endpoint.origin(), renders.len());
    gpui::FONT_SMOOTHING.store(std::env::var("CADREGA_FONT_SMOOTHING").as_deref() == Ok("1"), std::sync::atomic::Ordering::Relaxed);
    let _ = std::fs::create_dir_all(&options.out);
    let application = crate::shield::application();
    let url = endpoint.origin();
    let token = endpoint.token().to_string();
    application.run(move |cx: &mut App| {
        crate::kit::init(cx);
        super::fonts::register(cx);
        let core = core;
        cx.spawn(async move |cx: &mut AsyncApp| {
            let _core = core;
            let mut summary: Vec<Value> = Vec::new();
            for render in &renders {
                let (appearance, kit, style) = appearance_of(&options.data, render.view);
                let look = WorkLook::new(render.theme, &style, kit.as_ref(), appearance.timeline_icons);
                let look_key = format!("{:?}|{}", render.theme, render.name);
                let started = Instant::now();
                let (window, timeline) = match open(cx, &url, &token, render.chat.clone(), render.width, 20_000., window_of(render, 20_000.), now, appearance, look, look_key, 0.) {
                    Some(opened) => opened,
                    None => continue,
                };
                // Read, made into blocks and laid out: until nothing changes for a while.
                let mut settled = 0;
                let mut last_count = (0usize, 0f32);
                for _ in 0..200 {
                    cx.background_executor().timer(Duration::from_millis(30)).await;
                    let state = cx
                        .update(|cx| {
                            // Driven as the shell drives it each frame, drawn or not (the screen may be locked).
                            let _ = window.update(cx, |host, w, cx| host.drive(w, cx));
                            timeline.update(cx, |t, _| {
                                let at = now.unwrap_or_else(native::epoch_ms);
                                t.lay_out_all(&render.chat, at);
                                let loaded = t.feed.as_ref().is_some_and(|f| f.timeline.selected() == render.chat && !f.timeline.loading() && !f.rows.is_empty()) && t.pictures_settled();
                                let view = t.view(&render.chat);
                                (loaded, view.map_or(0, |v| v.list.items.len()), view.map_or(0., |v| v.list.content))
                            })
                        })
                        .unwrap_or((false, 0, 0.));
                    if state.0 && state.1 > 1 && (state.1, state.2) == last_count {
                        settled += 1;
                        if settled >= 4 {
                            break;
                        }
                    } else {
                        settled = 0;
                    }
                    last_count = (state.1, state.2);
                }
                let g = cx.update(|cx| timeline.read(cx).view(&render.chat).is_some().then(|| geometry(timeline.read(cx), render, &render.chat)).flatten()).ok().flatten();
                match g {
                    Some(g) => {
                        let height = g["timeline"]["height"].as_f64().unwrap_or(100.);
                        let _ = std::fs::write(options.out.join(format!("{}.json", render.name)), serde_json::to_string(&g).unwrap_or_default());
                        let ground = cx.update(|cx| gpui::Rgba::from(timeline.read(cx).look.as_ref().map_or(gpui::black(), |l| l.md.background))).unwrap_or_default();
                        let picture = options.out.join(format!("{}.png", render.name)).to_string_lossy().to_string();
                        crate::shot::stitch(&[], (render.width * 2.) as usize, (height * 2.).round() as usize, [ground.r as f64, ground.g as f64, ground.b as f64], &picture);
                        let rows = g["rows"].as_array().map_or(0, |r| r.len());
                        eprintln!("timeline-list {}: {rows} rows, {:.0} px, {:.0} ms", render.name, height, started.elapsed().as_secs_f64() * 1000.);
                        summary.push(json!({ "name": render.name, "rows": rows, "height": height, "ms": started.elapsed().as_secs_f64() * 1000. }));
                    }
                    None => eprintln!("timeline-list {}: not read", render.name),
                }
                let _ = cx.update(|cx| window.update(cx, |_, w, _| w.remove_window()));
            }
            if !renders.is_empty() {
                // Every render in the folder, this run's and earlier ones'.
                let mut names: Vec<String> = std::fs::read_dir(&options.out).into_iter().flatten().flatten().filter_map(|e| e.file_name().to_str().and_then(|n| n.strip_suffix(".json")).filter(|n| *n != "manifest").map(str::to_string)).collect();
                names.sort();
                let manifest = json!({ "schema": "cadrega.timeline-native/1", "renderer": "native", "renders": names.iter().map(|n| json!({ "name": n, "geometry": format!("{n}.json"), "image": format!("{n}.png") })).collect::<Vec<_>>(), "last": summary });
                let _ = std::fs::write(options.out.join("manifest.json"), serde_json::to_string_pretty(&manifest).unwrap_or_default());
            }
            if options.bench {
                bench(cx, &options, &url, &token).await;
            }
            let _ = cx.update(|cx| cx.quit());
        })
        .detach();
    });
}

/// The shell's window a reference was drawn in (its `window`); one written before it said
/// was drawn in a window of the column's own size, `height` tall.
fn window_of(render: &Render_, height: f32) -> (f32, f32) {
    match render.reference["window"].as_array().map(|w| w.iter().filter_map(Value::as_f64).collect::<Vec<_>>()) {
        Some(w) if w.len() == 2 => (w[0] as f32, w[1] as f32),
        _ => (render.width, height),
    }
}

/// Opens a window with the native timeline reading `chat`.
#[allow(clippy::too_many_arguments)]
fn open(cx: &mut AsyncApp, url: &str, token: &str, chat: String, width: f32, height: f32, shell_window: (f32, f32), now: Option<f64>, appearance: Appearance, look: WorkLook, look_key: String, alpha: f64) -> Option<(gpui::WindowHandle<Host>, Entity<NativeTimeline>)> {
    let (url, token) = (url.to_string(), token.to_string());
    cx.update(|cx| {
        let shown = height.min(900.);
        let bounds = Bounds::centered(None, size(px(width), px(shown)), cx);
        let mut made: Option<Entity<NativeTimeline>> = None;
        let window = cx
            .open_window(WindowOptions { window_bounds: Some(WindowBounds::Windowed(bounds)), focus: false, ..Default::default() }, |_, cx| {
                let timeline = cx.new(|cx| {
                    let mut t = NativeTimeline::new(cx);
                    t.connect(&url, &token, cx);
                    // The corpus's pictures: endless motion at its first frame, transitions done.
                    t.frozen = now.is_some();
                    t
                });
                made = Some(timeline.clone());
                cx.new(|_| Host { timeline, chat, width, height, window: shell_window, now, appearance, look, look_key, step: None, rate: None, frames: 0, last: None, gaps: Vec::new(), works: Vec::new() })
            })
            .ok()?;
        let _ = window.update(cx, |_, w, _| quiet(w, alpha));
        Some((window, made?))
    })
    .ok()
    .flatten()
}

/// The check's window at the shield's level, never the focus or the pointer, at
/// `alpha` (0 for the geometry, which needs no frame; a little for the bench, whose frames
/// macOS runs only for a window it takes as seen).
pub(crate) fn quiet(window: &Window, alpha: f64) {
    if !crate::shield::enabled() {
        return;
    }
    let alpha = alpha.clamp(0., 0.02);
    use cocoa::base::{YES, id};
    use objc::{msg_send, sel, sel_impl};
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    let Ok(RawWindowHandle::AppKit(h)) = HasWindowHandle::window_handle(window).map(|h| h.as_raw()) else { return };
    let view = h.ns_view.as_ptr() as id;
    // SAFETY: the view is the window's own, alive while the window is.
    unsafe {
        let ns: id = msg_send![view, window];
        if ns.is_null() {
            return;
        }
        let _: () = msg_send![ns, setIgnoresMouseEvents: YES];
        let _: () = msg_send![ns, setAlphaValue: alpha];
        if alpha > 0. {
            let _: () = msg_send![ns, orderFrontRegardless];
        }
    }
}

fn stats(values: &[f64]) -> Value {
    if values.is_empty() {
        return json!({ "n": 0 });
    }
    let mut v = values.to_vec();
    v.sort_by(f64::total_cmp);
    let q = |p: f64| v[((v.len() as f64 - 1.) * p).round() as usize];
    json!({ "n": v.len(), "median": (q(0.5) * 100.).round() / 100., "p95": (q(0.95) * 100.).round() / 100., "p99": (q(0.99) * 100.).round() / 100., "max": (q(1.) * 100.).round() / 100. })
}

/// The scroll and streaming frames, in a window on screen.
async fn bench(cx: &mut AsyncApp, options: &Options, url: &str, token: &str) {
    let (appearance, kit, style) = appearance_of(&options.data, TranscriptView::Reasoning);
    let look = WorkLook::new(Mode::Dark, &style, kit.as_ref(), appearance.timeline_icons);
    let alpha = std::env::var("CADREGA_BENCH_ALPHA").ok().and_then(|a| a.parse::<f64>().ok()).unwrap_or(0.02);
    let Some((window, timeline)) = open(cx, url, token, options.bench_chat.clone(), 760., 900., (1440., 900.), None, appearance, look, "bench".into(), alpha) else { return };
    // Read and laid out first.
    for _ in 0..100 {
        cx.background_executor().timer(Duration::from_millis(50)).await;
        let ready = cx.update(|cx| timeline.read(cx).view(&options.bench_chat).is_some_and(|v| v.list.items.len() > 2 && v.list.items.iter().all(|b| b.data.drawn.is_some()))).unwrap_or(false);
        if ready {
            break;
        }
    }
    let chat = options.bench_chat.clone();
    // Opening it: the frames' work until it was read and laid out (the timeline's own, ms).
    let (open_costs, open_blocks) = cx.update(|cx| (timeline.read(cx).costs.clone(), timeline.read(cx).view(&chat).map_or(0, |v| v.list.items.len()))).unwrap_or_default();
    // Two fingers: 600 frames down then up, 14 px a frame, as a steady swipe.
    let scroll_frames = 600;
    let c = chat.clone();
    let _ = cx.update(|cx| {
        window.update(cx, |host, _, cx| {
            cx.notify();
            host.gaps.clear();
            host.works.clear();
            host.frames = 0;
            host.last = None;
            host.step = Some(Box::new(move |t: &mut NativeTimeline, n: usize| {
                let now = native::epoch_ms();
                if n == 0 {
                    if let Some(v) = t.view_mut(&c) {
                        v.list.scroll_to(0.);
                    }
                    t.wheel(gpui::TouchPhase::Started, 0., now);
                }
                let dy = if n < scroll_frames / 2 { -14. } else { 14. };
                t.wheel(gpui::TouchPhase::Moved, dy, now);
                n < scroll_frames
            }));
        })
    });
    let started = Instant::now();
    loop {
        cx.background_executor().timer(Duration::from_millis(100)).await;
        let done = cx.update(|cx| window.update(cx, |h, _, _| h.frames >= scroll_frames).unwrap_or(true)).unwrap_or(true);
        if done || started.elapsed() > Duration::from_secs(30) {
            break;
        }
    }
    let (scroll_gaps, scroll_works, painted) = cx
        .update(|cx| {
            window
                .update(cx, |h, _, cx| {
                    h.step = None;
                    let painted = h.timeline.read(cx).paint_costs.borrow().clone();
                    h.timeline.read(cx).paint_costs.borrow_mut().clear();
                    (std::mem::take(&mut h.gaps), std::mem::take(&mut h.works), painted)
                })
                .unwrap_or_default()
        })
        .unwrap_or_default();
    let scrolled_frames = scroll_gaps.len();
    // Streaming: a turn started and an answer written into it, 24 characters a frame.
    let text = bench_answer();
    let pieces: Vec<String> = text.chars().collect::<Vec<_>>().chunks(24).map(|c| c.iter().collect()).collect();
    let total = pieces.len();
    let c = chat.clone();
    let _ = cx.update(|cx| {
        window.update(cx, |host, _, cx| {
            cx.notify();
            host.timeline.update(cx, |t, _| t.parts.iter_mut().for_each(Vec::clear));
            host.frames = 0;
            host.last = None;
            let mut seq = 0u64;
            host.step = Some(Box::new(move |t: &mut NativeTimeline, n: usize| {
                let Some(feed) = t.feed.as_mut() else { return false };
                if n == 0 {
                    seq = feed.timeline.items.values().map(|i| i.seq).max().unwrap_or(0) + 1000;
                    let at = native::epoch_ms();
                    let start = json!({ "type": "events", "events": [
                        { "type": "turn.started", "conversationId": c, "turn": { "id": "bench-turn", "conversationId": c, "runId": "bench-run", "selection": { "provider": "codex", "model": "", "effort": "", "fast": false }, "status": "running", "startedAt": at, "endedAt": null, "native": {}, "checkpoint": null, "legacy": false }, "context": { "turnId": "bench-turn", "runId": "bench-run" }, "schemaVersion": 2, "eventId": "bench-0", "occurredAt": at, "seq": seq },
                        { "type": "item.start", "item": { "id": "bench-user", "conversationId": c, "runId": "bench-run", "turnId": "bench-turn", "kind": "user", "title": "You", "text": "Scrivimi una risposta lunga.", "status": "completed", "provider": "codex", "native": {}, "createdAt": at }, "context": { "turnId": "bench-turn", "runId": "bench-run", "scope": "root" }, "schemaVersion": 2, "eventId": "bench-1", "occurredAt": at, "seq": seq + 1 },
                        { "type": "item.start", "item": { "id": "bench-answer", "conversationId": c, "runId": "bench-run", "turnId": "bench-turn", "kind": "assistant", "title": "", "text": "", "status": "running", "provider": "codex", "native": {}, "createdAt": at }, "context": { "turnId": "bench-turn", "runId": "bench-run", "scope": "root" }, "schemaVersion": 2, "eventId": "bench-2", "occurredAt": at, "seq": seq + 2 },
                    ] });
                    seq += 3;
                    feed.timeline.push(Push::from_value(start));
                    if let Some(v) = t.view_mut(&c) {
                        v.list.jump_to_end();
                    }
                    return true;
                }
                let Some(piece) = pieces.get(n - 1) else { return false };
                let at = native::epoch_ms();
                let delta = json!({ "type": "events", "events": [
                    { "type": "item.delta", "conversationId": c, "itemId": "bench-answer", "text": piece, "context": { "turnId": "bench-turn", "runId": "bench-run", "scope": "root" }, "schemaVersion": 2, "eventId": format!("bench-d{n}"), "occurredAt": at, "seq": seq },
                ] });
                seq += 1;
                feed.timeline.push(Push::from_value(delta));
                true
            }));
        })
    });
    let started = Instant::now();
    loop {
        cx.background_executor().timer(Duration::from_millis(100)).await;
        let done = cx.update(|cx| window.update(cx, |h, _, _| h.frames > total).unwrap_or(true)).unwrap_or(true);
        if done || started.elapsed() > Duration::from_secs(60) {
            break;
        }
    }
    let (stream_gaps, stream_works, stream_painted, behind, blocks, content) = cx
        .update(|cx| {
            window
                .update(cx, |h, _, cx| {
                    h.step = None;
                    let t = h.timeline.read(cx);
                    let painted = t.paint_costs.borrow().clone();
                    let view = t.view(&chat);
                    let behind = view.map_or(0., |v| v.list.max() - v.list.scroll);
                    let blocks = view.map_or(0, |v| v.list.items.iter().filter(|b| b.key.starts_with("prose:bench-answer")).count());
                    let content = view.map_or(0., |v| v.list.content);
                    let names = ["drain", "smooth", "blocks", "layout", "rest"];
                    for (k, part) in t.parts.iter().enumerate() {
                        // Whether a frame's work grows with the answer: its first fifth against its last.
                        let fifth = part.len() / 5;
                        eprintln!("timeline-list bench: stream {}: {} (first fifth {}, last fifth {})", names[k], stats(part), stats(&part[..fifth]), stats(&part[part.len() - fifth..]));
                    }
                    (std::mem::take(&mut h.gaps), std::mem::take(&mut h.works), painted, behind, blocks, content)
                })
                .unwrap_or_default()
        })
        .unwrap_or_default();
    let rss = {
        let out = std::process::Command::new("ps").args(["-o", "rss=", "-p", &std::process::id().to_string()]).output();
        out.ok().and_then(|o| String::from_utf8_lossy(&o.stdout).trim().parse::<f64>().ok()).map_or(0., |kb| kb / 1024.)
    };
    let report = json!({
        "chat": chat,
        "open": { "blocks": open_blocks, "work": stats(&open_costs) },
        "scroll": { "frames": scrolled_frames, "gaps": stats(&scroll_gaps), "work": stats(&scroll_works), "paint": stats(&painted) },
        "stream_growth": { "first_fifth": stats(&stream_works[..stream_works.len() / 5]), "last_fifth": stats(&stream_works[stream_works.len() - stream_works.len() / 5..]) },
        "stream": { "pieces": total, "chars": text.chars().count(), "frames": stream_gaps.len(), "gaps": stats(&stream_gaps), "work": stats(&stream_works), "paint": stats(&stream_painted), "blocks": blocks, "content": content, "behind_at_end": behind },
        "rss_mb": rss,
        "period_ms": crate::refresh::PERIOD_US.load(std::sync::atomic::Ordering::Relaxed) as f64 / 1000.,
    });
    eprintln!("timeline-list bench: {}", serde_json::to_string_pretty(&report).unwrap_or_default());
    if let Some(path) = &options.bench_out {
        let _ = std::fs::write(path, serde_json::to_string_pretty(&report).unwrap_or_default());
    }
    let _ = cx.update(|cx| window.update(cx, |_, w, _| w.remove_window()));
}

/// A long answer of every kind of block, about 25,000 characters.
fn bench_answer() -> String {
    let mut out = String::new();
    let mut i = 0;
    while out.len() < 25_000 {
        i += 1;
        out.push_str(&format!("## Parte {i}\n\nUna riga di prosa che scorre come scorre una risposta vera, con **parole in grassetto**, `codice in linea` e un [collegamento](https://example.com/{i}). Poi un'altra frase per riempire la riga e andare a capo almeno una volta.\n\n"));
        out.push_str("- primo punto della lista\n- secondo punto, un po' più lungo del primo\n  - un punto annidato\n\n");
        out.push_str(&format!("```rust\nfn parte_{i}() -> usize {{\n    let mut n = 0;\n    for x in 0..{i} {{ n += x; }}\n    n\n}}\n```\n\n"));
        out.push_str("| Colonna | Valore |\n| - | - |\n| a | 1 |\n| b | 2 |\n\n");
    }
    out
}

#[allow(unused)]
fn _unused(_: &Entity<Host>) {}
