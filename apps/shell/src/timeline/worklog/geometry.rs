//! A laid out row in the corpus's geometry (scripts/shell/timeline-corpus/geometry.schema.json),
//! as the web's probe (timeline-reference.mjs) writes the page's: its blocks in document order
//! with their roles, bounds, resolved styles, text, lines and runs. Markdown blocks are the
//! prototype's, written by its own geometry (timeline/corpus.rs). What the probe cannot see
//! is left out as it leaves it out: a rolling number's digits (a shadow root), and blocks
//! inside a group's virtual list, which the probe files under the "outside" row.
use super::out::{Block, Out, St};
use crate::timeline::corpus::{Styles, collapse, node_text, own_text, text_geometry};
use crate::timeline::layout::TextBox;
use crate::timeline::shaper::Glyphs;
use crate::timeline::style::TRACKING;
use gpui::Hsla;
use serde_json::{Value, json};
use std::collections::HashMap;

fn r2(v: f32) -> f64 {
    ((v as f64) * 100.).round() / 100.
}

fn rgb(c: Option<Hsla>) -> String {
    let Some(c) = c else { return "rgba(0, 0, 0, 0)".into() };
    let c = gpui::Rgba::from(c);
    let v = |f: f32| (f * 255.).round() as u8;
    if c.a < 1. { format!("rgba({}, {}, {}, {})", v(c.r), v(c.g), v(c.b), (c.a * 100.).round() / 100.) } else { format!("rgb({}, {}, {})", v(c.r), v(c.g), v(c.b)) }
}

fn pxs(v: f32) -> String {
    format!("{}px", r2(v))
}

pub fn style(st: &St, styles: &mut Styles) -> usize {
    let border = |i: usize| pxs(st.border[i]);
    let bc = rgb(Some(st.border_color));
    let top = st.border_top.map_or(bc.clone(), |c| rgb(Some(c)));
    styles.add(json!({
        "fontFamily": st.fam.css(),
        "fontSize": pxs(st.size),
        "fontWeight": st.weight.to_string(),
        "fontStyle": if st.italic { "italic" } else { "normal" },
        "lineHeight": st.line.map_or("normal".to_string(), pxs),
        "letterSpacing": pxs(TRACKING),
        "color": rgb(Some(st.color)),
        "backgroundColor": rgb(st.bg),
        "borderTopWidth": border(0), "borderRightWidth": border(1), "borderBottomWidth": border(2), "borderLeftWidth": border(3),
        "borderTopColor": top, "borderRightColor": bc, "borderBottomColor": bc, "borderLeftColor": bc,
        "borderTopLeftRadius": pxs(st.radius), "borderTopRightRadius": pxs(st.radius), "borderBottomRightRadius": pxs(st.radius), "borderBottomLeftRadius": pxs(st.radius),
        "paddingTop": pxs(st.pad[0]), "paddingRight": pxs(st.pad[1]), "paddingBottom": pxs(st.pad[2]), "paddingLeft": pxs(st.pad[3]),
        "opacity": format!("{}", st.opacity),
        "textDecorationLine": st.decoration,
        "textAlign": st.align,
        "whiteSpace": st.white_space,
    }))
}

/// A text box of the work log's own: its lines, its runs, the text the page's nodes hold,
/// leaving out what the probe does not see (runs with no role).
fn own_geometry(t: &TextBox<Glyphs>, roles: &[&'static str], sts: &[St], shimmers: &[std::ops::Range<usize>], block: (&str, &St), ox: f32, oy: f32, styles: &mut Styles) -> (String, Value, Value) {
    let p = &t.para;
    // A shimmering element's text is transparent (`color: transparent`), the gradient behind.
    let item_range = |style: usize| p.items.iter().filter(|i| i.style == style).fold(None::<(usize, usize)>, |r, i| Some(r.map_or((i.range.start, i.range.end), |(a, b)| (a.min(i.range.start), b.max(i.range.end)))));
    let shimmering = |style: usize| item_range(style).is_some_and(|(a, b)| shimmers.iter().any(|s| s.start <= a && b <= s.end));
    let seen = |style: usize| roles.get(style).is_some_and(|r| !r.is_empty());
    let mut lines = Vec::new();
    let mut runs: Vec<(usize, String, Vec<Value>)> = Vec::new();
    for line in &p.lines {
        let baseline = oy + t.y + line.top + line.baseline;
        let (mut x0, mut x1, mut top, mut bottom) = (f32::INFINITY, f32::NEG_INFINITY, f32::INFINITY, f32::NEG_INFINITY);
        let mut text = String::new();
        for frag in &line.frags {
            let item = &p.items[frag.item];
            if !seen(item.style) {
                continue;
            }
            let s = &p.text[frag.range.clone()];
            let a = crate::timeline::view::frag_x(t, frag, frag.range.start);
            let b = crate::timeline::view::frag_x(t, frag, frag.range.end);
            let (fx0, fx1) = (ox + t.x + line.x + a.min(b), ox + t.x + line.x + a.max(b));
            let (ft, fb) = (baseline - item.ascent, baseline + item.descent);
            x0 = x0.min(fx0);
            x1 = x1.max(fx1);
            top = top.min(ft);
            bottom = bottom.max(fb);
            text.push_str(s);
            let fragment = json!({ "x": r2(fx0), "y": r2(ft), "w": r2(fx1 - fx0), "h": r2(fb - ft), "baseline": r2(baseline), "start": frag.range.start, "end": frag.range.end, "text": s });
            match runs.last_mut() {
                Some((st, t, f)) if *st == item.style => {
                    t.push_str(s);
                    f.push(fragment);
                }
                _ => runs.push((item.style, s.to_string(), vec![fragment])),
            }
        }
        if x0.is_finite() {
            lines.push(json!({ "x": r2(x0), "y": r2(top), "w": r2(x1 - x0), "h": r2(bottom - top), "baseline": r2(baseline), "text": collapse(&text) }));
        }
    }
    let all: String = runs.iter().map(|r| r.1.as_str()).collect();
    let runs: Vec<Value> = runs
        .into_iter()
        .map(|(style, text, fragments)| {
            // A text node in the block itself has the block's style; one in an inline
            // element its own, which inherits the font and colour but no box.
            let role = roles.get(style).copied().unwrap_or("");
            let id = sts.get(style).map_or(0, |s| {
                let mut st = if role == block.0 {
                    St { fam: s.fam, size: s.size, weight: s.weight, italic: s.italic, color: s.color, ..block.1.clone() }
                } else {
                    St { bg: None, border: [0.; 4], border_top: None, radius: 0., pad: [0.; 4], opacity: 1., ..s.clone() }
                };
                // `.work-verb` comes after `.work-shimmer`: it keeps its colour and only its
                // fill is transparent.
                if shimmering(style) && role != "work-verb" {
                    st.color = gpui::transparent_black();
                }
                self::style(&st, styles)
            });
            json!({ "style": id, "role": roles.get(style).copied().unwrap_or(""), "text": text, "fragments": fragments })
        })
        .collect();
    (collapse(&all), json!(lines), json!(runs))
}

/// One row's blocks, from (ox, oy) in the timeline: `(row blocks, outside blocks)`.
pub fn blocks(out: &Out, row: usize, ox: f32, oy: f32, styles: &mut Styles, counts: &mut HashMap<String, usize>, outside: &mut HashMap<String, usize>) -> (Vec<Value>, Vec<Value>) {
    let row_key = format!("r{row}/row#0");
    let mut keys: Vec<String> = Vec::with_capacity(out.blocks.len());
    let mut inside = Vec::new();
    let mut out_blocks = Vec::new();
    for b in &out.blocks {
        let (role, outer) = match b.role.strip_prefix('\u{1}') {
            Some(r) => (r.to_string(), true),
            None => (b.role.clone(), false),
        };
        let (prefix, counter) = if outer { ("out".to_string(), &mut *outside) } else { (format!("r{row}"), &mut *counts) };
        let n = counter.entry(role.clone()).or_insert(0);
        let key = format!("{prefix}/{role}#{n}");
        *n += 1;
        keys.push(key.clone());
        let parent = b.parent.map(|p| keys[p].clone()).unwrap_or_else(|| row_key.clone());
        let bounds = b.shown.unwrap_or(b.rect);
        let mut block = json!({
            "key": key,
            "role": role,
            "parent": parent,
            "bounds": { "x": r2(ox + bounds.x), "y": r2(oy + bounds.y), "w": r2(bounds.w), "h": r2(bounds.h) },
            "visible": b.visible,
        });
        write_style_and_text(&mut block, b, &role, out, ox, oy, styles);
        if outer { out_blocks.push(block) } else { inside.push(block) }
    }
    (inside, out_blocks)
}

fn write_style_and_text(block: &mut Value, b: &Block, role: &str, out: &Out, ox: f32, oy: f32, styles: &mut Styles) {
    match &b.proto {
        Some(look) => {
            block["style"] = json!(styles.block(look));
            match b.text {
                Some(t) => {
                    let tb = &out.texts[t];
                    let (lines, runs, inlines) = text_geometry(tb, ox, oy, role, look, styles);
                    block["text"] = json!(own_text(&node_text(tb), role == "md.code-block"));
                    block["lines"] = lines;
                    block["runs"] = runs;
                    if inlines.as_array().is_some_and(|a| !a.is_empty()) {
                        block["inlines"] = inlines;
                    }
                }
                None => block["text"] = json!(""),
            }
            if let Some(m) = b.marker {
                let mt = &out.texts[m];
                let style = mt.para.styles.first().map(|s| styles.run(s, look)).unwrap_or(0);
                block["marker"] = json!({ "text": mt.para.text.trim(), "style": style });
            }
        }
        None => {
            let mut st = b.st.clone();
            // The block that shimmers itself: all its text in shimmers.
            if let Some(t) = b.text {
                let meta = &out.metas[t];
                let len = out.texts[t].para.text.len();
                if len > 0 && role != "work-verb" && meta.shimmers.iter().any(|s| s.start == 0 && s.end >= len) && meta.roles.iter().all(|r| *r == role || r.is_empty()) {
                    st.color = gpui::transparent_black();
                }
            }
            block["style"] = json!(style(&st, styles));
            match b.text {
                Some(t) => {
                    let meta = &out.metas[t];
                    let (text, lines, runs) = own_geometry(&out.texts[t], &meta.roles, &meta.sts, &meta.shimmers, (role, &b.st), ox, oy, styles);
                    block["text"] = json!(text);
                    block["lines"] = lines;
                    block["runs"] = runs;
                }
                None => block["text"] = json!(""),
            }
        }
    }
}

/// The row block itself (`[data-index]`), first in its row as the probe has it.
pub fn row_block(row: usize, x: f32, y: f32, w: f32, h: f32, text: Hsla, styles: &mut Styles) -> Value {
    let st = St::new(super::out::Font::sans(16.), Some(22.4), text);
    json!({ "key": format!("r{row}/row#0"), "role": "row", "parent": Value::Null, "bounds": { "x": r2(x), "y": r2(y), "w": r2(w), "h": r2(h) }, "style": style(&st, styles), "visible": true, "text": "" })
}
