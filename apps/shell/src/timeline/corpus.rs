//! `cadrega-shell --timeline-proto --corpus <transcripts> --reference <web> --out <native>
//! [--look <dir>] [--only <chat>,…] [--no-shot]`
//!
//! The corpus's renders (docs/shell.md, "The timeline: the corpus and the judge") drawn by
//! the prototype, for `scripts/shell/timeline-compare.mjs` to judge: for each render of the
//! reference whose chat has a transcript (scripts/shell/timeline-proto/corpus-transcripts.mjs),
//! the same width, theme and look; each row the transcript has, laid out natively; written in
//! the geometry schema (scripts/shell/timeline-corpus/geometry.schema.json) with a picture of
//! the whole timeline at scale 2.
//!
//! The prototype draws a person's messages and the answers' Markdown, not the work log, the
//! rows' actions or the timeline's own rhythm. So each row is put where the reference has it:
//! a person's at its row's place, an answer where the reference's first Markdown block of
//! that answer is. Everything inside is the native layout's own.
use super::check::Proto;
use super::layout::{BoxLook, Rect, TextBox};
use super::markdown::{ATOM, Mark, parse};
use super::shaper::{Glyphs, GpuiShaper};
use super::style::{Look, TRACKING};
use super::text::Style;
use super::view::{Placed, frag_x};
use crate::kit::Mode;
use crate::kit::style::StyleDoc;
use crate::kit::theme::Appearance;
use gpui::{App, AsyncApp, Bounds, Hsla, TitlebarOptions, WindowBounds, WindowOptions, point, prelude::*, px, size};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub struct Options {
    transcripts: PathBuf,
    reference: PathBuf,
    out: PathBuf,
    look: Option<PathBuf>,
    only: Vec<String>,
    shot: bool,
}

impl Options {
    pub fn parse(args: &[String]) -> Options {
        let value = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
        Options {
            transcripts: value("--corpus").unwrap_or_else(|| ".test-data/timeline-proto/corpus".into()).into(),
            reference: value("--reference").unwrap_or_else(|| ".test-data/timeline-reference/web".into()).into(),
            out: value("--out").unwrap_or_else(|| ".test-data/timeline-proto/native".into()).into(),
            look: value("--look").map(PathBuf::from).or_else(|| Some("scripts/shell/timeline-corpus/look".into())),
            only: value("--only").map(|v| v.split(',').map(str::to_string).collect()).unwrap_or_default(),
            shot: !args.iter().any(|a| a == "--no-shot"),
        }
    }
}

/// The page's ground behind the timeline's text, and where a window's picture starts.
const TOP: f32 = 40.;
const TILE: f32 = 900.;
const SANS_FAMILY: &str = "\"Inter Variable\", -apple-system, \"system-ui\", \"Segoe UI\", Arial, sans-serif";
const MONO_FAMILY: &str = "SFMono-Regular, Consolas, monospace";

pub(super) fn r2(v: f32) -> f64 {
    ((v as f64) * 100.).round() / 100.
}

pub(super) fn rgb(c: Option<Hsla>) -> String {
    let Some(c) = c else { return "rgba(0, 0, 0, 0)".into() };
    let c = gpui::Rgba::from(c);
    let v = |f: f32| (f * 255.).round() as u8;
    if c.a < 1. { format!("rgba({}, {}, {}, {})", v(c.r), v(c.g), v(c.b), (c.a * 100.).round() / 100.) } else { format!("rgb({}, {}, {})", v(c.r), v(c.g), v(c.b)) }
}

fn pxs(v: f32) -> String {
    format!("{}px", r2(v))
}

/// The resolved styles, each once. (Shared with the work log's geometry, marked: was private.)
#[derive(Default)]
pub(crate) struct Styles {
    pub(crate) list: Vec<Value>,
    index: HashMap<String, usize>,
}

impl Styles {
    pub(crate) fn add(&mut self, style: Value) -> usize {
        let key = style.to_string();
        if let Some(&i) = self.index.get(&key) {
            return i;
        }
        self.list.push(style);
        self.index.insert(key, self.list.len() - 1);
        self.list.len() - 1
    }

    pub(crate) fn block(&mut self, b: &BoxLook) -> usize {
        let border = |i: usize| pxs(b.border[i]);
        self.add(json!({
            "fontFamily": match b.family { 1 => MONO_FAMILY, 2 => "monospace", _ => SANS_FAMILY },
            "fontSize": pxs(b.size),
            "fontWeight": b.weight.to_string(),
            "fontStyle": "normal",
            "lineHeight": pxs(b.line),
            "letterSpacing": pxs(TRACKING),
            "color": rgb(b.color),
            "backgroundColor": rgb(b.fill),
            "borderTopWidth": border(0), "borderRightWidth": border(1), "borderBottomWidth": border(2), "borderLeftWidth": border(3),
            "borderTopColor": rgb(b.border_color.or(b.color)), "borderRightColor": rgb(b.border_color.or(b.color)),
            "borderBottomColor": rgb(b.border_color.or(b.color)), "borderLeftColor": rgb(b.border_color.or(b.color)),
            "borderTopLeftRadius": pxs(b.radius), "borderTopRightRadius": pxs(b.radius), "borderBottomRightRadius": pxs(b.radius), "borderBottomLeftRadius": pxs(b.radius),
            "paddingTop": pxs(b.pad[0]), "paddingRight": pxs(b.pad[1]), "paddingBottom": pxs(b.pad[2]), "paddingLeft": pxs(b.pad[3]),
            "opacity": "1",
            "textDecorationLine": "none",
            "textAlign": match b.align { 2 => "center", 3 => "right", _ => "start" },
            "whiteSpace": if b.pre { if b.family == 2 { "pre" } else { "pre-wrap" } } else { "normal" },
        }))
    }

    pub(crate) fn run(&mut self, s: &Style, block: &BoxLook) -> usize {
        // Text with no element of its own is its block's: the block's box, its font.
        if s.mark == Mark::default() && block.family != 2 {
            return self.block(&BoxLook { size: s.size, line: s.line_height, weight: s.weight, color: Some(s.color), ..*block });
        }
        // A code block's text is its `code` element's: the code's family, its 4 px corners
        // (`.markdown code`), no ground and no padding (`.markdown pre code`).
        if block.family == 2 {
            return self.add(json!({
                "fontFamily": MONO_FAMILY,
                "fontSize": pxs(s.size), "fontWeight": s.weight.to_string(), "fontStyle": "normal", "lineHeight": pxs(s.line_height), "letterSpacing": pxs(TRACKING),
                "color": rgb(Some(s.color)), "backgroundColor": rgb(s.boxed),
                "borderTopWidth": "0px", "borderRightWidth": "0px", "borderBottomWidth": "0px", "borderLeftWidth": "0px",
                "borderTopColor": rgb(Some(s.color)), "borderRightColor": rgb(Some(s.color)), "borderBottomColor": rgb(Some(s.color)), "borderLeftColor": rgb(Some(s.color)),
                "borderTopLeftRadius": "4px", "borderTopRightRadius": "4px", "borderBottomRightRadius": "4px", "borderBottomLeftRadius": "4px",
                "paddingTop": "0px", "paddingRight": "0px", "paddingBottom": "0px", "paddingLeft": "0px",
                "opacity": "1", "textDecorationLine": "none", "textAlign": "start", "whiteSpace": "pre",
            }));
        }
        let code = s.boxed.is_some();
        let decoration = match (s.underline, s.strike) {
            (true, true) => "underline line-through",
            (true, false) => "underline",
            (false, true) => "line-through",
            _ => "none",
        };
        let pad = if code { (super::text::CODE_PAD_Y, super::text::CODE_PAD_X) } else { (0., 0.) };
        let radius = if code { super::style::CODE_RADIUS } else { 0. };
        self.add(json!({
            "fontFamily": if s.mono { if block.family == 2 { "monospace" } else { MONO_FAMILY } } else { SANS_FAMILY },
            "fontSize": pxs(s.size),
            "fontWeight": s.weight.to_string(),
            "fontStyle": if s.italic { "italic" } else { "normal" },
            "lineHeight": pxs(s.line_height),
            "letterSpacing": pxs(TRACKING),
            "color": rgb(Some(s.color)),
            "backgroundColor": rgb(s.boxed),
            "borderTopWidth": "0px", "borderRightWidth": "0px", "borderBottomWidth": "0px", "borderLeftWidth": "0px",
            "borderTopColor": rgb(Some(s.color)), "borderRightColor": rgb(Some(s.color)), "borderBottomColor": rgb(Some(s.color)), "borderLeftColor": rgb(Some(s.color)),
            "borderTopLeftRadius": pxs(radius), "borderTopRightRadius": pxs(radius), "borderBottomRightRadius": pxs(radius), "borderBottomLeftRadius": pxs(radius),
            "paddingTop": pxs(pad.0), "paddingRight": pxs(pad.1), "paddingBottom": pxs(pad.0), "paddingLeft": pxs(pad.1),
            "opacity": "1",
            "textDecorationLine": decoration,
            "textAlign": match block.align { 2 => "center", 3 => "right", _ => "start" },
            "whiteSpace": if block.pre { if block.family == 2 { "pre" } else { "pre-wrap" } } else { "normal" },
        }))
    }
}

/// The innermost element a run's text is in, in react-markdown's nesting.
fn run_role(mark: Mark, block: &str) -> String {
    if block == "md.code-block" {
        "md.code-block-text"
    } else if mark.code.is_some() {
        "md.code-inline"
    } else if mark.strike {
        "md.del"
    } else if mark.em {
        "md.em"
    } else if mark.strong {
        "md.strong"
    } else if mark.link.is_some() {
        "md.link"
    } else {
        return block.to_string();
    }
    .to_string()
}

/// The text of a box without the runs of plain white space between two marked runs: the
/// reference reads a block's own text from its text nodes and leaves those out.
pub(crate) fn node_text(t: &TextBox<Glyphs>) -> String {
    let p = &t.para;
    let mut runs: Vec<(Mark, String)> = Vec::new();
    for item in &p.items {
        let mark = p.styles[item.style].mark;
        let text = &p.text[item.range.clone()];
        match runs.last_mut() {
            Some((m, s)) if *m == mark => s.push_str(text),
            _ => runs.push((mark, text.to_string())),
        }
    }
    let n = runs.len();
    runs.iter()
        .enumerate()
        .filter(|(i, (m, s))| !(*m == Mark::default() && s.trim().is_empty() && *i > 0 && *i + 1 < n))
        .map(|(_, (_, s))| s.as_str())
        .collect()
}

/// A block's own text as the page's text nodes give it, white space collapsed: a hard break
/// (`<br>`) holds no text, a person's newline is white space.
pub(crate) fn own_text(text: &str, pre: bool) -> String {
    if pre { collapse(text) } else { collapse(&text.replace('\n', "")) }
}

pub(crate) fn collapse(text: &str) -> String {
    text.chars().filter(|&c| c != ATOM).map(|c| if c.is_whitespace() && c != '\u{a0}' { ' ' } else { c }).collect::<String>().split(' ').filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

/// One text box's lines, runs and inline boxes, from `(ox, oy)` in the timeline.
pub(crate) fn text_geometry(t: &TextBox<Glyphs>, ox: f32, oy: f32, role: &str, block: &BoxLook, styles: &mut Styles) -> (Value, Value, Value) {
    let p = &t.para;
    let mut lines = Vec::new();
    // Each run (a stretch of one style) cut by the lines it crosses.
    let mut runs: Vec<(usize, Mark, String, Vec<Value>)> = Vec::new();
    let mut inlines: Vec<(String, usize, Mark, Vec<Value>)> = Vec::new();
    for line in &p.lines {
        let baseline = oy + t.y + line.top + line.baseline;
        let (mut x0, mut x1, mut top, mut bottom) = (f32::INFINITY, f32::NEG_INFINITY, f32::INFINITY, f32::NEG_INFINITY);
        // The pieces of the line by style, for the runs and the inlines.
        let mut pieces: Vec<(usize, usize, usize, f32, f32, f32, f32)> = Vec::new();
        for frag in &line.frags {
            let item = &p.items[frag.item];
            let text = &p.text[frag.range.clone()];
            if item.atom.is_some() {
                continue;
            }
            let lead = text.len() - text.trim_start().len();
            let trail = text.trim_end().len();
            let (a, b) = (frag_x(t, frag, frag.range.start + lead), frag_x(t, frag, frag.range.start + trail));
            let (fx0, fx1) = (ox + t.x + line.x + a.min(b), ox + t.x + line.x + a.max(b));
            // The native list's (marked): a superscript's box, raised.
            let up = super::text::rise(&p.styles[item.style]);
            let (ft, fb) = (baseline - up - item.ascent, baseline - up + item.descent);
            if !text.trim().is_empty() {
                x0 = x0.min(fx0);
                x1 = x1.max(fx1);
                top = top.min(ft);
                bottom = bottom.max(fb);
            }
            pieces.push((item.style, frag.range.start, frag.range.end, fx0, fx1, ft, fb));
        }
        let shown = collapse(&p.text[line.range.clone()]);
        if x0.is_finite() {
            lines.push(json!({ "x": r2(x0), "y": r2(top), "w": r2(x1 - x0), "h": r2(bottom - top), "baseline": r2(baseline), "text": shown }));
        } else if block.pre {
            // A blank line of preformatted text is a line box of its own, holding nothing.
            let item = line.frags.first().map(|f| &p.items[f.item]);
            let (a, d) = item.map_or((0., 0.), |i| (i.ascent, i.descent));
            lines.push(json!({ "x": r2(ox + t.x + line.x), "y": r2(baseline - a), "w": 0, "h": r2(a + d), "baseline": r2(baseline), "text": "" }));
        }
        for (style, start, end, fx0, fx1, ft, fb) in pieces {
            let s = &p.styles[style];
            let fragment = json!({ "x": r2(fx0), "y": r2(ft), "w": r2(fx1 - fx0), "h": r2(fb - ft), "baseline": r2(baseline), "start": start, "end": end, "text": p.text[start..end].replace(ATOM, "") });
            match runs.last_mut() {
                Some((st, m, text, frags)) if *st == style && *m == s.mark => {
                    text.push_str(&p.text[start..end]);
                    frags.push(fragment);
                }
                _ => runs.push((style, s.mark, p.text[start..end].to_string(), vec![fragment])),
            }
            // Inline code, links and struck text paint: a rectangle per line.
            let inline = if s.mark.code.is_some() { Some("md.code-inline") } else if s.mark.link.is_some() { Some("md.link") } else if s.mark.strike { Some("md.del") } else { None };
            if let Some(role) = inline {
                let (pad_x, pad_y) = if role == "md.code-inline" { (super::text::CODE_PAD_X, super::text::CODE_PAD_Y) } else { (0., 0.) };
                let rect = json!({ "x": r2(fx0 - pad_x), "y": r2(ft - pad_y), "w": r2(fx1 - fx0 + 2. * pad_x), "h": r2(fb - ft + 2. * pad_y) });
                match inlines.last_mut() {
                    Some((r, _, m, rects)) if r == role && *m == s.mark => {
                        if rects.len() < lines.len() {
                            rects.push(rect);
                        } else if let Some(last) = rects.last_mut() {
                            // The same element further along the line: one rectangle.
                            let x = last["x"].as_f64().unwrap_or(0.);
                            last["w"] = json!(r2((fx1 + pad_x) - x as f32));
                        }
                    }
                    _ => inlines.push((role.to_string(), style, s.mark, vec![rect])),
                }
            }
        }
    }
    let runs: Vec<Value> = runs
        .into_iter()
        .map(|(style, mark, text, fragments)| json!({ "style": styles.run(&p.styles[style], block), "role": run_role(mark, role), "text": text.replace(ATOM, ""), "fragments": fragments }))
        .collect();
    let inlines: Vec<Value> = inlines.into_iter().map(|(role, style, _, rects)| json!({ "role": role, "style": styles.run(&p.styles[style], block), "rects": rects })).collect();
    (json!(lines), json!(runs), json!(inlines))
}

/// A placed message's blocks, keyed `r<row>/<role>#<n>` as the reference keys them.
pub(crate) fn blocks(row: usize, placed: &Placed, counts: &mut HashMap<String, usize>, styles: &mut Styles, parent_key: Option<&str>) -> Vec<Value> {
    let laid = &placed.laid;
    let (ox, oy) = (placed.x, placed.y);
    let mut keys: Vec<String> = Vec::new();
    let mut out = Vec::new();
    for b in &laid.boxes {
        let n = counts.entry(b.role.to_string()).or_insert(0);
        let key = format!("r{row}/{}#{n}", b.role);
        *n += 1;
        keys.push(key.clone());
        let parent = b.parent.map(|p| keys[p].clone()).or(parent_key.map(str::to_string));
        let mut block = json!({
            "key": key,
            "role": b.role,
            "parent": parent,
            "bounds": { "x": r2(ox + b.rect.x), "y": r2(oy + b.rect.y), "w": r2(b.rect.w), "h": r2(b.rect.h) },
            "style": styles.block(&b.look),
            "visible": true,
        });
        if let Some(t) = b.text {
            let tb = &laid.texts[t];
            let (lines, runs, inlines) = text_geometry(tb, ox, oy, b.role, &b.look, styles);
            block["text"] = json!(own_text(&node_text(tb), b.role == "user-text" || b.role == "md.code-block"));
            block["lines"] = lines;
            block["runs"] = runs;
            if inlines.as_array().is_some_and(|a| !a.is_empty()) {
                block["inlines"] = inlines;
            }
        } else {
            block["text"] = json!("");
        }
        if let Some(m) = b.marker {
            let mt = &laid.texts[m];
            // The native list's (marked): a symbol's glyph is not painted (its shape is): its colour is the item's.
            let style = mt.para.styles.first().map(|s| styles.run(&super::text::Style { color: b.look.color.unwrap_or(s.color), ..s.clone() }, &b.look)).unwrap_or(0);
            block["marker"] = json!({ "text": mt.para.text.trim(), "style": style });
        }
        out.push(block);
    }
    out
}

fn row_box(r: &Value) -> Rect {
    let b = &r["bounds"];
    let f = |k: &str| b[k].as_f64().unwrap_or(0.) as f32;
    Rect { x: f("x"), y: f("y"), w: f("w"), h: f("h") }
}

/// The reference's renders, by file.
fn references(dir: &Path, only: &[String], chats: &HashMap<String, Value>) -> Vec<(PathBuf, Value)> {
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
        if !chats.contains_key(&chat) || (!only.is_empty() && !only.contains(&chat)) {
            continue;
        }
        found.push((path, g));
    }
    found
}

/// Lays a render's rows out where the reference has them.
fn place(proto_shaper: &mut GpuiShaper, look: &Look, reference: &Value, transcript: &Value) -> Vec<(usize, String, String, Rect, Placed)> {
    let mut placed = Vec::new();
    let rows: HashMap<&str, &Value> = transcript["rows"].as_array().map(|a| a.iter().filter_map(|r| Some((r["key"].as_str()?, r))).collect()).unwrap_or_default();
    for wrow in reference["rows"].as_array().into_iter().flatten() {
        let key = wrow["key"].as_str().unwrap_or_default();
        let Some(trow) = rows.get(key) else { continue };
        let index = wrow["index"].as_i64().unwrap_or(-1) as usize;
        let kind = wrow["type"].as_str().unwrap_or_default().to_string();
        let bounds = row_box(wrow);
        let messages = trow["messages"].as_array().cloned().unwrap_or_default();
        if kind == "user" {
            let Some(text) = messages.first().and_then(|m| m["text"].as_str()) else { continue };
            let laid = super::layout::user(proto_shaper, look, text, bounds.w);
            // `.user-turn { padding-top: 12px }`.
            placed.push((index, key.to_string(), kind, bounds, Placed { laid: std::sync::Arc::new(laid), user: true, x: bounds.x, y: bounds.y + 12. }));
            continue;
        }
        // The answers in order, each where its first top-level Markdown block is on the web.
        let row_key = format!("r{index}/row#0");
        let tops: Vec<&Value> = wrow["blocks"].as_array().into_iter().flatten().filter(|b| b["parent"].as_str() == Some(row_key.as_str()) && b["role"].as_str().is_some_and(|r| r.starts_with("md."))).collect();
        let mut next = 0;
        for m in &messages {
            let Some(text) = m["text"].as_str() else { continue };
            let width = bounds.w - 32.;
            // A running answer is Markdown being written: StreamingMarkdown's blocks.
            let docs = if m["status"] == "running" { super::markdown::parse_streaming(text) } else { vec![parse(text)] };
            let laid = super::layout::assistant(proto_shaper, look, &docs, width);
            let own = laid.boxes.iter().filter(|b| b.parent.is_none()).count();
            let first = laid.boxes.iter().find(|b| b.parent.is_none()).map_or(0., |b| b.rect.y);
            let y = tops.get(next).map(|b| row_box(b).y).unwrap_or(bounds.y) - first;
            next += own;
            placed.push((index, key.to_string(), kind.clone(), bounds, Placed { laid: std::sync::Arc::new(laid), user: false, x: bounds.x + 16., y }));
        }
    }
    placed
}

fn geometry(reference: &Value, placed: &[(usize, String, String, Rect, Placed)], image: &str) -> Value {
    let mut styles = Styles::default();
    let mut rows: Vec<Value> = Vec::new();
    let mut counts: HashMap<usize, HashMap<String, usize>> = HashMap::new();
    for (index, key, kind, bounds, p) in placed {
        let c = counts.entry(*index).or_default();
        let blocks = blocks(*index, p, c, &mut styles, Some(&format!("r{index}/row#0")));
        match rows.iter_mut().find(|r| r["index"] == json!(index)) {
            Some(row) => row["blocks"].as_array_mut().unwrap().extend(blocks),
            None => rows.push(json!({ "index": index, "key": key, "type": kind, "bounds": { "x": bounds.x, "y": bounds.y, "w": bounds.w, "h": bounds.h }, "blocks": blocks })),
        }
    }
    let mut g = json!({
        "schema": "cadrega.timeline-geometry/1",
        "renderer": "native",
        "styles": styles.list,
        "rows": rows,
        "image": image,
        "endless": 0,
    });
    for k in ["chat", "view", "theme", "width", "scale", "now", "timeZone", "imageSize", "viewport", "timeline"] {
        g[k] = reference[k].clone();
    }
    g
}

pub fn run(options: Options) {
    let mut transcripts = HashMap::new();
    for entry in std::fs::read_dir(&options.transcripts).into_iter().flatten().flatten() {
        if let Ok(text) = std::fs::read_to_string(entry.path())
            && let Ok(t) = serde_json::from_str::<Value>(&text)
            && let Some(chat) = t["chat"].as_str()
        {
            transcripts.insert(chat.to_string(), t);
        }
    }
    let renders = references(&options.reference, &options.only, &transcripts);
    let _ = std::fs::create_dir_all(&options.out);
    let look_dir = options.look.clone();
    let appearance: Option<Appearance> = look_dir.as_ref().and_then(|d| serde_json::from_str(&std::fs::read_to_string(d.join("appearance.json")).ok()?).ok());
    let style_id = look_dir
        .as_ref()
        .and_then(|d| std::fs::read_to_string(d.join("styles/active.json")).ok())
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| v["id"].as_str().map(str::to_string))
        .unwrap_or_else(|| "flat".into());
    let style = StyleDoc::certified_one(&style_id).unwrap_or_else(|| StyleDoc::flat().clone());
    eprintln!("corpus: {} renders, look {style_id}", renders.len());
    // The page's `-webkit-font-smoothing: antialiased`: no stem darkening
    // (`CADREGA_FONT_SMOOTHING=1` draws as GPUI does, for the comparison).
    gpui::FONT_SMOOTHING.store(std::env::var("CADREGA_FONT_SMOOTHING").as_deref() == Ok("1"), std::sync::atomic::Ordering::Relaxed);
    let application = crate::shield::application();
    application.run(move |cx: &mut App| {
        crate::kit::init(cx);
        super::fonts::register(cx);
        cx.spawn(async move |cx: &mut AsyncApp| {
            for (path, reference) in renders {
                let name = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
                let width = reference["width"].as_f64().unwrap_or(760.) as f32;
                let height = reference["timeline"]["height"].as_f64().unwrap_or(1000.) as f32;
                let mode = if reference["theme"] == "light" { Mode::Light } else { Mode::Dark };
                let look = Look::new(mode, &style, appearance.as_ref());
                let chat = reference["chat"].as_str().unwrap_or_default().to_string();
                let transcript = transcripts[&chat].clone();
                let image = format!("{name}.png");
                let out = options.out.clone();
                let shot = options.shot;
                let window = cx.update(|cx| {
                    let bounds = Bounds::centered(None, size(px(width), px(TILE + TOP)), cx);
                    cx.open_window(
                        WindowOptions {
                            window_bounds: Some(WindowBounds::Windowed(bounds)),
                            titlebar: Some(TitlebarOptions { title: None, appears_transparent: true, traffic_light_position: Some(point(px(8.), px(8.))) }),
                            focus: false,
                            ..Default::default()
                        },
                        |window, cx| {
                            let mut shaper = GpuiShaper::new(window.text_system().clone());
                            shaper.scale = window.scale_factor();
                            let placed = place(&mut shaper, &look, &reference, &transcript);
                            let g = geometry(&reference, &placed, &image);
                            let _ = std::fs::write(out.join(format!("{name}.json")), serde_json::to_string(&g).unwrap_or_default());
                            let rows = placed.into_iter().map(|(.., p)| p).collect();
                            cx.new(|cx| Proto::with_rows(rows, width, look.clone(), shaper, TOP, cx))
                        },
                    )
                });
                let Ok(Ok(window)) = window else { continue };
                cx.background_executor().timer(Duration::from_millis(300)).await;
                let (scale, viewport) = cx.update(|cx| window.update(cx, |_, w, _| (w.scale_factor(), f32::from(w.viewport_size().height))).unwrap_or((2., TILE + TOP))).unwrap_or((2., TILE + TOP));
                let scale = scale as f64;
                // The timeline in pictures of the window, one per screenful, stitched. The window
                // may be shorter than asked (a window fits its screen): a tile is what it shows.
                let tile_h = (viewport - TOP).floor().max(100.);
                let mut tiles = Vec::new();
                let count = (height / tile_h).ceil().max(1.) as usize;
                for k in 0..if shot { count } else { 0 } {
                    let _ = cx.update(|cx| {
                        window.update(cx, |proto, _, cx| {
                            proto.scroll = k as f32 * tile_h;
                            cx.notify();
                        })
                    });
                    // The frame with this scroll painted, then presented.
                    let want = k as f32 * tile_h;
                    for _ in 0..40 {
                        cx.background_executor().timer(Duration::from_millis(50)).await;
                        let painted = cx.update(|cx| window.update(cx, |proto, _, _| proto.painted.get()).unwrap_or(want)).unwrap_or(want);
                        if painted == want {
                            break;
                        }
                    }
                    cx.background_executor().timer(Duration::from_millis(150)).await;
                    let tile = std::env::temp_dir().join(format!("cadrega-proto-{}-{name}-{k}.png", std::process::id())).to_string_lossy().to_string();
                    let ok = cx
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
                    if ok {
                        let rows = ((height - k as f32 * tile_h).min(tile_h) as f64) * scale;
                        tiles.push((tile, k as f64 * tile_h as f64 * scale, TOP as f64 * scale, rows));
                    }
                }
                let ground = gpui::Rgba::from(look.background);
                let picture = options.out.join(&image).to_string_lossy().to_string();
                let ok = crate::shot::stitch(&tiles, (width as f64 * scale) as usize, (height as f64 * scale) as usize, [ground.r as f64, ground.g as f64, ground.b as f64], &picture);
                if std::env::var_os("CADREGA_KEEP_TILES").is_none() {
                    for (tile, ..) in &tiles {
                        let _ = std::fs::remove_file(tile);
                    }
                }
                eprintln!("corpus {name}: {} tiles of {tile_h} px (viewport {viewport}){}", tiles.len(), if ok { "" } else { ", no picture" });
                let _ = cx.update(|cx| window.update(cx, |_, w, _| w.remove_window()));
            }
            let _ = cx.update(|cx| cx.quit());
        })
        .detach();
    });
}
