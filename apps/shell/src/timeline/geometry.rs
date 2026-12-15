//! Transcripts in, geometry out: what `--timeline-proto` reads and writes, so the native
//! layout can be held to the web build's (scripts/shell/timeline-proto/web.mjs writes the
//! same shape from the page). A row is a message; a block is an element holding text, with
//! its box, its style and its line boxes (each line's text and the box its visible
//! characters make, as the page's character rects make it). Positions are from the row's
//! own box: the prose's for an answer, the bubble's for a person's message.
use super::layout::{Laid, Role, TextBox, copy_text};
use super::markdown::ATOM;
use super::shaper::Glyphs;
use super::style::Look;
use serde_json::{Value, json};

#[derive(Clone, Debug)]
pub struct Message {
    pub user: bool,
    pub text: String,
}

#[derive(Clone, Debug)]
pub struct Transcript {
    pub name: String,
    pub messages: Vec<Message>,
}

/// `{ messages: [{ role, text }] }`, a list of them, or a Markdown file as one answer.
/// The corpus's transcripts (`codex/ccui-corpus`) give items with `kind` and `text`.
pub fn read(path: &str) -> Result<Transcript, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("{path}: {e}"))?;
    let stem = std::path::Path::new(path).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    if !path.ends_with(".json") {
        return Ok(Transcript { name: stem, messages: vec![Message { user: false, text }] });
    }
    let json: Value = serde_json::from_str(&text).map_err(|e| format!("{path}: {e}"))?;
    let name = json.get("name").and_then(Value::as_str).map(str::to_string).unwrap_or(stem);
    // The corpus's transcripts (corpus-transcripts.mjs): rows, each with its messages.
    if let Some(rows) = json.get("rows").and_then(Value::as_array).filter(|r| r.iter().any(|r| r.get("messages").is_some())) {
        let messages = rows
            .iter()
            .flat_map(|r| r["messages"].as_array().cloned().unwrap_or_default())
            .filter_map(|m| Some(Message { user: m["role"] == "user", text: m["text"].as_str()?.to_string() }))
            .collect();
        return Ok(Transcript { name, messages });
    }
    let list = json.get("messages").or_else(|| json.get("items")).or_else(|| json.get("rows")).unwrap_or(&json);
    let messages = list
        .as_array()
        .ok_or_else(|| format!("{path}: no messages"))?
        .iter()
        .filter_map(|m| {
            let role = m.get("role").or_else(|| m.get("kind")).or_else(|| m.get("type")).and_then(Value::as_str).unwrap_or("assistant");
            let text = m.get("text").and_then(Value::as_str)?.to_string();
            match role {
                "user" => Some(Message { user: true, text }),
                "assistant" => Some(Message { user: false, text }),
                _ => None,
            }
        })
        .collect();
    Ok(Transcript { name, messages })
}

fn rgb(c: gpui::Hsla) -> String {
    let c = gpui::Rgba::from(c);
    let v = |f: f32| (f * 255.).round() as u8;
    format!("rgb({}, {}, {})", v(c.r), v(c.g), v(c.b))
}

fn r2(v: f32) -> f64 {
    ((v as f64) * 100.).round() / 100.
}

fn tag_style(t: &TextBox<Glyphs>, look: &Look) -> Value {
    let base = t.para.base.as_ref().or(t.para.styles.first());
    let (size, weight, line, color) = match base {
        Some(s) => (s.size, s.weight, s.line_height, s.color),
        None => (0., 400, 0., look.text),
    };
    // A code block's own size is its strut's: `pre` at the prose's 18 on 30.
    let (size, line) = if t.tag == "pre" { (super::style::PROSE_SIZE, super::style::PROSE_LINE) } else { (size, line) };
    json!({
        "fontSize": format!("{}px", r2(size)),
        "fontWeight": weight.to_string(),
        "lineHeight": format!("{}px", r2(line)),
        "letterSpacing": format!("{}px", super::style::TRACKING),
        "color": rgb(color),
    })
}

/// A text box's lines: each line's text, and the box of its visible characters.
fn lines(t: &TextBox<Glyphs>) -> Vec<Value> {
    let p = &t.para;
    p.lines
        .iter()
        .map(|line| {
            let mut x0 = f32::INFINITY;
            let mut x1 = f32::NEG_INFINITY;
            let mut top = f32::INFINITY;
            let mut bottom = f32::NEG_INFINITY;
            for frag in &line.frags {
                let item = &p.items[frag.item];
                let text = &p.text[frag.range.clone()];
                if item.atom.is_some() || text.trim().is_empty() {
                    continue;
                }
                // The visible part: no spaces at either end.
                let lead = text.len() - text.trim_start().len();
                let trail = text.trim_end().len();
                let a = super::view::frag_x(t, frag, frag.range.start + lead);
                let b = super::view::frag_x(t, frag, frag.range.start + trail);
                x0 = x0.min(line.x + a.min(b));
                x1 = x1.max(line.x + a.max(b));
                top = top.min(line.baseline - item.ascent);
                bottom = bottom.max(line.baseline + item.descent);
            }
            let text: String = p.text[line.range.clone()].chars().filter(|&c| c != ATOM).collect();
            if x0.is_infinite() {
                return json!({ "rect": [r2(t.x + line.x), r2(t.y + line.top), 0, r2(line.height)], "text": text });
            }
            json!({
                "rect": [r2(t.x + x0), r2(t.y + line.top + top), r2(x1 - x0), r2(bottom - top)],
                "box": [r2(t.y + line.top), r2(line.height)],
                "text": text,
            })
        })
        .collect()
}

/// One message's row.
pub fn row(laid: &Laid<Glyphs>, user: bool, look: &Look) -> Value {
    let (ox, oy) = laid.bubble.map_or((0., 0.), |b| (b.x, b.y));
    let mut blocks = Vec::new();
    for t in &laid.texts {
        if t.role == Role::Marker {
            continue;
        }
        let mut lines = lines(t);
        for l in &mut lines {
            if let Some(rect) = l.get_mut("rect").and_then(Value::as_array_mut) {
                rect[0] = json!(r2(rect[0].as_f64().unwrap_or(0.) as f32 - ox));
                rect[1] = json!(r2(rect[1].as_f64().unwrap_or(0.) as f32 - oy));
            }
        }
        blocks.push(json!({
            "path": t.path,
            "tag": t.tag,
            "rect": [r2(t.x - ox), r2(t.y - oy), r2(t.width), r2(t.para.height)],
            "style": tag_style(t, look),
            "lines": lines,
        }));
    }
    let markers: Vec<Value> = laid
        .texts
        .iter()
        .filter(|t| t.role == Role::Marker)
        .map(|t| json!({ "path": t.path, "text": t.para.text, "rect": [r2(t.x), r2(t.y), r2(t.width), r2(t.para.height)] }))
        .collect();
    let last = laid.texts.len().saturating_sub(1);
    let copied = if laid.texts.is_empty() { String::new() } else { copy_text(&laid.texts, (0, 0), (last, laid.texts[last].para.text.len())) };
    let rect = match laid.bubble {
        Some(b) => [r2(0.), r2(0.), r2(b.w), r2(b.h)],
        None => [0., 0., r2(laid.width), r2(laid.height)],
    };
    json!({ "kind": if user { "user" } else { "assistant" }, "rect": rect, "blocks": blocks, "markers": markers, "copied": copied })
}
