//! `cadrega-shell --timeline-proto <file> [--width 760] [--theme dark|light] [--style flat|fume]
//! [--geometry out.json] [--shot out.png] [--stream] [--bench] [--select]`
//!
//! A transcript's messages laid out in the chat column's place, in a window of the column's
//! width: a person's in their bubble, an answer's Markdown. `--geometry` writes their
//! geometry (geometry.rs) from the native layout, computed without drawing, so it works with
//! the screen locked; `--shot` waits for a frame and saves the window's picture; `--bench`
//! times layouts; `--stream` appends the last answer as it would arrive and checks that only
//! its last block is laid out again and nothing above it moves; `--select` runs selections
//! and prints what they copy. With none of these the window stays, to be read, scrolled,
//! selected and copied by hand; a click on a link prints where it goes.
use super::geometry::{self, Transcript};
use super::layout::{Laid, Role, assistant, user};
use super::links::{LinkTarget, route};
use super::markdown::{Doc, parse, parse_streaming};
use super::select::{self, Pos, Selection, Unit};
use super::shaper::{Glyphs, GpuiShaper};
use super::style::{Look, prose_width, row_width};
use super::streaming::streaming_blocks;
use super::view::{Placed, paint_all, selection_color};
use crate::kit::Mode;
use crate::kit::style::StyleDoc;
use gpui::{
    App, Bounds, ClipboardItem, Context, CursorStyle, FocusHandle, Focusable, Hitbox, HitboxBehavior, KeyDownEvent, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, Pixels, Point, Render, ScrollWheelEvent, Window, WindowBounds, WindowOptions, canvas,
    div, point, prelude::*, px, size,
};
use std::time::{Duration, Instant};

pub struct Options {
    pub file: String,
    pub width: f32,
    pub mode: Mode,
    pub style: String,
    pub geometry: Option<String>,
    pub shot: Option<String>,
    pub stream: bool,
    pub bench: bool,
    pub select: bool,
}

impl Options {
    pub fn parse(args: &[String]) -> Option<Options> {
        let i = args.iter().position(|a| a == "--timeline-proto")?;
        let value = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
        Some(Options {
            file: args.get(i + 1).cloned().unwrap_or_default(),
            width: value("--width").and_then(|w| w.parse().ok()).unwrap_or(760.),
            mode: if value("--theme").as_deref() == Some("light") { Mode::Light } else { Mode::Dark },
            style: value("--style").unwrap_or_else(|| "flat".into()),
            geometry: value("--geometry"),
            shot: value("--shot"),
            stream: args.iter().any(|a| a == "--stream"),
            bench: args.iter().any(|a| a == "--bench"),
            select: args.iter().any(|a| a == "--select"),
        })
    }
}

/// The chat column's vertical rhythm around messages (runtime.css): the timeline's top
/// padding, a person's turn's padding and margin, a work row's gap. Only the picture uses it;
/// the geometry is each message's own.
const TOP: f32 = 26. + 12.;
const AFTER_USER: f32 = 22. + 12.;
const AFTER_ANSWER: f32 = 34.;

/// An answer being written: its streaming blocks, each laid out once.
struct Stream {
    text: String,
    groups: Vec<(String, Laid<Glyphs>)>,
    /// How many groups the last append laid out.
    pub laid_out: usize,
}

pub struct Proto {
    pub rows: Vec<Placed>,
    pub(super) look: Look,
    column: f32,
    pub(super) shaper: GpuiShaper,
    pub(super) scroll: f32,
    /// Room left above the content in the window: the corpus mode's pictures keep the
    /// title bar's buttons out of the timeline.
    pub(super) top: f32,
    /// The scroll the last frame was painted at, for pictures taken of a given one.
    pub(super) painted: std::rc::Rc<std::cell::Cell<f32>>,
    viewport: Bounds<Pixels>,
    hitbox: Option<Hitbox>,
    selection: Selection,
    dragging: bool,
    mouse: Point<Pixels>,
    link_down: Option<String>,
    hover_link: bool,
    focus: FocusHandle,
    stream: Option<Stream>,
    autoscrolling: bool,
}

fn style_doc(name: &str) -> StyleDoc {
    StyleDoc::certified_one(name).unwrap_or_else(|| StyleDoc::flat().clone())
}

impl Proto {
    fn new(transcript: &Transcript, column: f32, look: Look, shaper: GpuiShaper, cx: &mut Context<Self>) -> Proto {
        let mut proto = Proto {
            rows: Vec::new(),
            look,
            column,
            shaper,
            scroll: 0.,
            viewport: Bounds::default(),
            hitbox: None,
            selection: Selection::default(),
            dragging: false,
            mouse: Point::default(),
            link_down: None,
            hover_link: false,
            focus: cx.focus_handle(),
            stream: None,
            autoscrolling: false,
            top: 0.,
            painted: Default::default(),
        };
        for m in &transcript.messages {
            let laid = proto.lay(&m.text, m.user);
            proto.push(laid, m.user);
        }
        proto
    }

    /// Rows laid out elsewhere (the corpus mode places them as the reference does).
    pub(super) fn with_rows(rows: Vec<Placed>, column: f32, look: Look, shaper: GpuiShaper, top: f32, cx: &mut Context<Self>) -> Proto {
        Proto {
            rows,
            look,
            column,
            shaper,
            scroll: 0.,
            viewport: Bounds::default(),
            hitbox: None,
            selection: Selection::default(),
            dragging: false,
            mouse: Point::default(),
            link_down: None,
            hover_link: false,
            focus: cx.focus_handle(),
            stream: None,
            autoscrolling: false,
            top,
            painted: Default::default(),
        }
    }

    fn lay(&mut self, text: &str, is_user: bool) -> Laid<Glyphs> {
        if is_user { user(&mut self.shaper, &self.look, text, row_width(self.column)) } else { assistant(&mut self.shaper, &self.look, &[parse(text)], prose_width(self.column)) }
    }

    fn left(&self, is_user: bool) -> f32 {
        let row = row_width(self.column);
        (self.column - row) / 2. + if is_user { 0. } else { 16. }
    }

    fn push(&mut self, laid: Laid<Glyphs>, is_user: bool) {
        let y = match self.rows.last() {
            Some(last) => last.y + last.laid.height + if last.user { AFTER_USER } else { AFTER_ANSWER },
            None => TOP,
        };
        let x = self.left(is_user);
        self.rows.push(Placed { laid: std::sync::Arc::new(laid), user: is_user, x, y });
    }

    fn content_height(&self) -> f32 {
        self.rows.last().map_or(0., |r| r.y + r.laid.height) + 200.
    }

    fn to_content(&self, p: Point<Pixels>) -> (f32, f32) {
        (f32::from(p.x - self.viewport.origin.x), f32::from(p.y - self.viewport.origin.y) + self.scroll - self.top)
    }

    fn scroll_by(&mut self, dy: f32) {
        let max = (self.content_height() - f32::from(self.viewport.size.height)).max(0.);
        self.scroll = (self.scroll + dy).clamp(0., max);
    }

    /// The link under a point, if a link's characters are there.
    fn link_at(&self, x: f32, y: f32) -> Option<String> {
        for row in &self.rows {
            let (lx, ly) = (x - row.x, y - row.y);
            for t in &row.laid.texts {
                if t.role == Role::Marker || ly < t.y || ly > t.y + t.para.height {
                    continue;
                }
                for line in &t.para.lines {
                    if ly < t.y + line.top || ly > t.y + line.top + line.height {
                        continue;
                    }
                    for frag in &line.frags {
                        let fx = t.x + line.x + frag.x;
                        if lx >= fx && lx <= fx + frag.width {
                            let style = &t.para.styles[t.para.items[frag.item].style];
                            let link = style.mark.link?;
                            let _ = link;
                            // The inline's links are by index; find its address in the text box's source.
                            return t.para.links.get(link as usize).cloned();
                        }
                    }
                }
            }
        }
        None
    }

    fn mouse_down(&mut self, event: &MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        window.focus(&self.focus);
        self.press(event.position, event.click_count, event.modifiers.shift);
        cx.notify();
    }

    /// A press of the pointer at a window position: a click places, two take a word, three
    /// a block, shift extends.
    pub(super) fn press(&mut self, position: Point<Pixels>, click_count: usize, shift: bool) {
        let (x, y) = self.to_content(position);
        self.mouse = position;
        self.link_down = if shift { None } else { self.link_at(x, y) };
        let Some(pos) = select::hit(&self.rows, x, y) else { return };
        let t = &self.rows[pos.row].laid.texts[pos.text];
        match click_count {
            2 => {
                let (a, b) = select::word_at(t, pos.at);
                let (a, b) = (Pos { at: a, ..pos }, Pos { at: b, ..pos });
                self.selection = Selection { anchor: Some(a), head: Some(b), unit: Unit::Word, origin: Some((a, b)), goal_x: None };
            }
            n if n >= 3 => {
                let (a, b) = (Pos { at: 0, ..pos }, Pos { at: t.para.text.len(), ..pos });
                self.selection = Selection { anchor: Some(a), head: Some(b), unit: Unit::Block, origin: Some((a, b)), goal_x: None };
            }
            _ if shift && self.selection.anchor.is_some() => self.selection.head = Some(pos),
            _ => self.selection = Selection { anchor: Some(pos), head: Some(pos), ..Default::default() },
        }
        self.dragging = true;
    }

    /// The selection's head follows the pointer, by the gesture's unit.
    pub(super) fn drag_to(&mut self, position: Point<Pixels>) {
        let (x, y) = self.to_content(position);
        let Some(pos) = select::hit(&self.rows, x, y) else { return };
        match (self.selection.unit, self.selection.origin) {
            (Unit::Char, _) | (_, None) => self.selection.head = Some(pos),
            (unit, Some((a, b))) => {
                let t = &self.rows[pos.row].laid.texts[pos.text];
                let (wa, wb) = if unit == Unit::Word { select::word_at(t, pos.at) } else { (0, t.para.text.len()) };
                let (wa, wb) = (Pos { at: wa, ..pos }, Pos { at: wb, ..pos });
                if wa < a {
                    self.selection.anchor = Some(b);
                    self.selection.head = Some(wa);
                } else {
                    self.selection.anchor = Some(a);
                    self.selection.head = Some(wb.max(b));
                }
            }
        }
    }

    fn mouse_move(&mut self, event: &MouseMoveEvent, _: &mut Window, cx: &mut Context<Self>) {
        let (x, y) = self.to_content(event.position);
        let hover = self.link_at(x, y).is_some();
        if hover != self.hover_link {
            self.hover_link = hover;
            cx.notify();
        }
        if !self.dragging || event.pressed_button != Some(MouseButton::Left) {
            return;
        }
        self.mouse = event.position;
        self.link_down = None;
        self.drag_to(event.position);
        self.autoscroll(cx);
        cx.notify();
    }

    /// While a drag is above or below the view, the view scrolls, faster the further out.
    fn autoscroll(&mut self, cx: &mut Context<Self>) {
        if self.autoscrolling {
            return;
        }
        self.autoscrolling = true;
        cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor().timer(Duration::from_millis(16)).await;
                let go = this
                    .update(cx, |this, cx| {
                        let go = this.autoscroll_step();
                        if !go {
                            this.autoscrolling = false;
                        }
                        cx.notify();
                        go
                    })
                    .unwrap_or(false);
                if !go {
                    break;
                }
            }
        })
        .detach();
    }

    /// One frame of autoscroll: false when the pointer is back inside or let go.
    pub(super) fn autoscroll_step(&mut self) -> bool {
        let top = f32::from(self.viewport.origin.y);
        let bottom = top + f32::from(self.viewport.size.height);
        let y = f32::from(self.mouse.y);
        let over = if y < top + 4. { y - top - 4. } else if y > bottom - 4. { y - bottom + 4. } else { 0. };
        if !self.dragging || over == 0. {
            return false;
        }
        self.scroll_by(over.signum() * (over.abs() * 0.5).clamp(2., 60.));
        let mouse = self.mouse;
        self.drag_to(mouse);
        true
    }

    fn mouse_up(&mut self, event: &MouseUpEvent, _: &mut Window, cx: &mut Context<Self>) {
        self.dragging = false;
        let (x, y) = self.to_content(event.position);
        if let Some(href) = self.link_down.take()
            && self.link_at(x, y).as_deref() == Some(href.as_str())
            && self.selection.is_empty()
        {
            on_link(route(&href));
        }
        cx.notify();
    }

    fn key_down(&mut self, event: &KeyDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        let k = &event.keystroke;
        let m = k.modifiers;
        if k.key == "c" && m.platform && !m.shift {
            let text = select::copied(&self.rows, &self.selection);
            if !text.is_empty() {
                cx.write_to_clipboard(ClipboardItem::new_string(text));
            }
            return;
        }
        if self.key(&k.key, m.platform, m.shift, m.alt) {
            cx.notify();
        }
    }

    /// A key on the timeline: ⌘A, shift with the arrows (and ⌥ by word, ⌘ to the ends), Escape.
    pub(super) fn key(&mut self, key: &str, platform: bool, shift: bool, alt: bool) -> bool {
        match (key, platform, shift, alt) {
            ("a", true, false, _) => {
                self.selection = Selection { anchor: Some(select::start_of(&self.rows)), head: Some(select::end_of(&self.rows)), ..Default::default() };
            }
            (key @ ("left" | "right" | "up" | "down"), platform, true, alt) => {
                let Some(head) = self.selection.head else { return false };
                let rows = &self.rows;
                let next = match (key, platform, alt) {
                    ("left", false, false) => select::step(rows, head, false),
                    ("right", false, false) => select::step(rows, head, true),
                    ("left", false, true) => select::step_word(rows, head, false),
                    ("right", false, true) => select::step_word(rows, head, true),
                    ("up", true, _) => select::start_of(rows),
                    ("down", true, _) => select::end_of(rows),
                    ("up" | "down", _, _) => {
                        let t = &rows[head.row].laid.texts[head.text];
                        let line = t.para.lines.iter().find(|l| head.at < l.range.end || l.range.end == t.para.text.len());
                        let x = self.selection.goal_x.unwrap_or_else(|| line.map_or(0., |l| t.x + l.x + super::view::x_at(t, l, head.at)));
                        self.selection.goal_x = Some(x);
                        select::step_line(rows, head, key == "down", x)
                    }
                    _ => head,
                };
                if !matches!(key, "up" | "down") {
                    self.selection.goal_x = None;
                }
                self.selection.head = Some(next);
                self.selection.unit = Unit::Char;
            }
            ("escape", ..) => self.selection.clear(),
            _ => return false,
        }
        true
    }

    /// Appends to the last answer as a stream would: only the streaming block at the
    /// writing edge is parsed and laid out again; the blocks above keep their layout.
    pub fn append(&mut self, chunk: &str) {
        let width = prose_width(self.column);
        let mut stream = self.stream.take().unwrap_or(Stream { text: String::new(), groups: Vec::new(), laid_out: 0 });
        stream.text.push_str(chunk);
        let blocks = streaming_blocks(&stream.text);
        let last = blocks.len().saturating_sub(1);
        stream.groups.truncate(blocks.len());
        let mut laid_out = 0;
        for (i, block) in blocks.iter().enumerate() {
            let key = format!("{}{}", if block.open_fence.is_some() && i == last { "open:" } else { "" }, block.text);
            if stream.groups.get(i).is_some_and(|(k, _)| *k == key) {
                continue;
            }
            let doc = match &block.open_fence {
                Some(code) if i == last => Doc { blocks: vec![super::markdown::Block::Code { lang: None, text: code.clone() }] },
                _ => parse(&block.text),
            };
            let laid = assistant(&mut self.shaper, &self.look, &[doc], width);
            laid_out += 1;
            if i < stream.groups.len() {
                stream.groups[i] = (key, laid);
            } else {
                stream.groups.push((key, laid));
            }
        }
        stream.laid_out = laid_out;
        let laid = compose(&stream.groups.iter().map(|(_, l)| l).collect::<Vec<_>>(), width);
        match self.rows.last_mut() {
            Some(row) if !row.user => row.laid = std::sync::Arc::new(laid),
            _ => self.push(laid, false),
        }
        self.stream = Some(stream);
    }
}

/// Streaming groups one under the other, margins collapsing between them as between the
/// blocks of one answer: each group's first block's top margin and last block's bottom.
fn compose(groups: &[&Laid<Glyphs>], width: f32) -> Laid<Glyphs> {
    let mut out = Laid { width, ..Default::default() };
    let mut y = 0.;
    let mut prev_mb: Option<f32> = None;
    for g in groups {
        let mt = g.margins.0;
        y = match prev_mb {
            None => 0.,
            Some(mb) => y + mb.max(mt),
        };
        for t in &g.texts {
            let mut t = t.clone();
            t.y += y;
            if let Some(c) = &mut t.clip {
                c.y += y;
            }
            out.texts.push(t);
        }
        let (t0, b0) = (out.texts.len() - g.texts.len(), out.boxes.len());
        for b in &g.boxes {
            let mut b = b.clone();
            b.rect.y += y;
            b.parent = b.parent.map(|p| p + b0);
            b.text = b.text.map(|t| t + t0);
            b.marker = b.marker.map(|t| t + t0);
            out.boxes.push(b);
        }
        for d in &g.decos {
            let mut d = d.clone();
            match &mut d {
                super::layout::Deco::Fill { rect, .. } | super::layout::Deco::Rule { rect, .. } | super::layout::Deco::Check { rect, .. } | super::layout::Deco::Surface { rect, .. } => rect.y += y,
            }
            out.decos.push(d);
        }
        y += g.height;
        prev_mb = Some(g.margins.1);
    }
    out.height = y;
    out
}

/// Where a click on a link goes: the shell would route it to the core (files.openLocal,
/// browser.openEvidence, the browser); the prototype says it.
fn on_link(target: LinkTarget) {
    eprintln!("link: {target:?}");
}

impl Focusable for Proto {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl Render for Proto {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let entity = cx.entity();
        let paint_entity = entity.clone();
        div()
            .size_full()
            .bg(self.look.background)
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::key_down))
            .on_mouse_down(MouseButton::Left, cx.listener(Self::mouse_down))
            .on_mouse_move(cx.listener(Self::mouse_move))
            .on_mouse_up(MouseButton::Left, cx.listener(Self::mouse_up))
            .on_mouse_up_out(MouseButton::Left, cx.listener(Self::mouse_up))
            .on_scroll_wheel(cx.listener(|this, event: &ScrollWheelEvent, window, cx| {
                let delta = event.delta.pixel_delta(window.line_height());
                this.scroll_by(-f32::from(delta.y));
                if this.dragging {
                    let mouse = this.mouse;
                    this.drag_to(mouse);
                }
                cx.notify();
            }))
            .child(
                canvas(
                    move |bounds, window, cx| {
                        let hitbox = window.insert_hitbox(bounds, HitboxBehavior::Normal);
                        entity.update(cx, |this, _| {
                            this.viewport = bounds;
                            this.hitbox = Some(hitbox.clone());
                        });
                        hitbox
                    },
                    move |bounds, hitbox, window, cx| {
                        let this = paint_entity.read(cx);
                        window.set_cursor_style(if this.hover_link { CursorStyle::PointingHand } else { CursorStyle::IBeam }, &hitbox);
                        let origin = bounds.origin - point(px(0.), px(this.scroll - this.top));
                        let top = this.scroll - this.top;
                        let visible = (top, top + f32::from(bounds.size.height));
                        let highlight = selection_color(window.is_window_active());
                        window.with_content_mask(Some(gpui::ContentMask { bounds }), |window| {
                            paint_all(&this.rows, origin, visible, &this.selection, highlight, &this.look, window);
                        });
                        this.painted.set(this.scroll);
                    },
                )
                .size_full(),
            )
    }
}

fn rss_mb() -> f64 {
    let out = std::process::Command::new("ps").args(["-o", "rss=", "-p", &std::process::id().to_string()]).output();
    out.ok().and_then(|o| String::from_utf8_lossy(&o.stdout).trim().parse::<f64>().ok()).map_or(0., |kb| kb / 1024.)
}

/// The layout's cost: a whole answer, and appends to it as it streams.
fn bench(proto: &mut Proto, transcript: &Transcript) {
    let Some(longest) = transcript.messages.iter().filter(|m| !m.user).max_by_key(|m| m.text.len()) else { return };
    let text = longest.text.clone();
    let width = prose_width(proto.column);
    let before = rss_mb();
    let mut times = Vec::new();
    for round in 0..6 {
        // A fresh shaper each round but the last: no cache of shaped runs, as on a cold open.
        if round < 5 {
            proto.shaper = GpuiShaper::new(proto.shaper_text());
        }
        let t = Instant::now();
        let doc = parse(&text);
        let parsed = t.elapsed();
        let laid = assistant(&mut proto.shaper, &proto.look, &[doc], width);
        times.push((parsed.as_secs_f64() * 1000., t.elapsed().as_secs_f64() * 1000., laid.texts.len()));
    }
    let after = rss_mb();
    let words = text.split_whitespace().count();
    for (i, (p, total, boxes)) in times.iter().enumerate() {
        eprintln!("bench: layout {} chars, {words} words, {boxes} text boxes: parse {p:.2} ms, parse + layout {total:.2} ms{}", text.len(), if i == 5 { " (shaper warm)" } else { "" });
    }
    // Streaming: the answer written in chunks of ~24 characters, each append timed.
    proto.rows.retain(|r| r.user);
    proto.stream = None;
    let mut appends = Vec::new();
    let mut moved = 0;
    let mut relaid = Vec::new();
    let chars: Vec<char> = text.chars().collect();
    for chunk in chars.chunks(24) {
        let chunk: String = chunk.iter().collect();
        // What the blocks before the one being written hold, and where.
        let settled = |p: &Proto| -> Vec<(String, f32, f32)> {
            let Some(stream) = &p.stream else { return Vec::new() };
            let n: usize = stream.groups.iter().take(stream.groups.len().saturating_sub(1)).map(|(_, l)| l.texts.len()).sum();
            p.rows.last().filter(|r| !r.user).map(|r| r.laid.texts.iter().take(n).map(|t| (t.para.text.clone(), t.x, t.y)).collect()).unwrap_or_default()
        };
        let before = settled(proto);
        let t = Instant::now();
        proto.append(&chunk);
        appends.push(t.elapsed().as_secs_f64() * 1000.);
        relaid.push(proto.stream.as_ref().map_or(0, |s| s.laid_out));
        // Against the whole answer as it is now: a block that merged into the one being
        // written (a chunk ending at a bare `-` splits the stream for one append) is still there.
        let after: Vec<(String, f32, f32)> = proto.rows.last().map(|r| r.laid.texts.iter().map(|t| (t.para.text.clone(), t.x, t.y)).collect()).unwrap_or_default();
        // Every box of the settled blocks keeps its text and its place.
        for (i, b) in before.iter().enumerate() {
            if after.get(i) != Some(b) {
                if moved < 4 && std::env::var_os("CADREGA_STREAM_DEBUG").is_some() {
                    eprintln!("moved {i}: {:?} → {:?}", b, after.get(i));
                }
                moved += 1;
            }
        }
    }
    appends.sort_by(f64::total_cmp);
    let p = |q: f64| appends[((appends.len() as f64 - 1.) * q) as usize];
    let multi = relaid.iter().filter(|&&n| n > 1).count();
    eprintln!(
        "bench: stream {} appends: median {:.3} ms, p95 {:.3} ms, max {:.3} ms; laid out one block {} times, more than one {multi}; boxes above that moved: {moved}",
        appends.len(),
        p(0.5),
        p(0.95),
        p(1.),
        relaid.iter().filter(|&&n| n == 1).count(),
    );
    // At the end the web parses the whole answer once more: so does this.
    let t = Instant::now();
    let whole = assistant(&mut proto.shaper, &proto.look, &[parse(&text)], width);
    let streamed = proto.rows.last().map(|r| r.laid.height).unwrap_or(0.);
    eprintln!("bench: settled {:.2} ms; height streamed {streamed:.1}, settled {:.1}", t.elapsed().as_secs_f64() * 1000., whole.height);
    eprintln!("bench: rss {before:.1} MB before, {after:.1} MB after six layouts; {:.1} MB now", rss_mb());
    let _ = parse_streaming;
}

impl Proto {
    fn shaper_text(&self) -> std::sync::Arc<gpui::WindowTextSystem> {
        self.shaper.text()
    }
}

/// Selections made as the pointer and the keys make them (the view's own handlers, without
/// the system's events), and what each copies.
fn select_check(proto: &mut Proto) {
    // The view as a window of the column's width, 600 tall, at the window's origin.
    proto.viewport = Bounds { origin: point(px(0.), px(0.)), size: size(px(proto.column), px(600.)) };
    let copied = |p: &Proto| select::copied(&p.rows, &p.selection);
    let at = |p: &Proto, row: usize, text: usize, line: usize, frac: f32| -> Point<Pixels> {
        let r = &p.rows[row];
        let t = &r.laid.texts[text];
        let l = &t.para.lines[line.min(t.para.lines.len() - 1)];
        point(px(r.x + t.x + l.x + l.width * frac), px(r.y + t.y + l.top + l.height / 2. - p.scroll + p.top))
    };
    let texts: Vec<(usize, usize)> = proto.rows.iter().enumerate().flat_map(|(r, row)| row.laid.texts.iter().enumerate().filter(|(_, t)| t.role != Role::Marker).map(move |(i, _)| (r, i))).collect();
    let Some(&(r0, t0)) = texts.first() else { return };
    let &(r1, t1) = texts.get(2).unwrap_or(&texts[texts.len() - 1]);
    // A drag from the first block's start to the middle of the third's first line.
    proto.press(at(proto, r0, t0, 0, 0.), 1, false);
    proto.drag_to(at(proto, r1, t1, 0, 0.5));
    proto.dragging = false;
    println!("drag → {:?}", copied(proto));
    proto.press(at(proto, r0, t0, 0, 0.3), 2, false);
    proto.dragging = false;
    println!("double click → {:?}", copied(proto));
    proto.press(at(proto, r0, t0, 0, 0.3), 3, false);
    proto.dragging = false;
    println!("triple click → {:?}", copied(proto));
    proto.press(at(proto, r1, t1, 0, 0.25), 1, true);
    proto.dragging = false;
    println!("shift click → {:?}", copied(proto));
    proto.press(at(proto, r0, t0, 0, 0.), 1, false);
    proto.dragging = false;
    for _ in 0..5 {
        proto.key("right", false, true, false);
    }
    println!("shift → ×5 → {:?}", copied(proto));
    proto.key("down", false, true, false);
    println!("shift ↓ → {:?}", copied(proto));
    proto.key("right", false, true, true);
    println!("shift ⌥→ → {:?}", copied(proto));
    proto.key("a", true, false, false);
    let all = copied(proto);
    println!("⌘A → {} chars, {} lines", all.chars().count(), all.lines().count());
    // Autoscroll: a drag from the top that goes below the view scrolls it and takes the text.
    proto.scroll = 0.;
    proto.press(at(proto, r0, t0, 0, 0.), 1, false);
    proto.mouse = point(px(proto.column / 2.), px(640.));
    proto.drag_to(proto.mouse);
    let before = (proto.scroll, proto.selection.head);
    let mut frames = 0;
    while proto.autoscroll_step() && frames < 120 {
        frames += 1;
    }
    proto.dragging = false;
    println!("autoscroll: {frames} frames, scroll {:.0} → {:.0}, head {:?} → {:?}, {} chars selected", before.0, proto.scroll, before.1, proto.selection.head, copied(proto).chars().count());
    let _ = parse_streaming;
}

pub fn run(options: Options) {
    // The work log's window and its check (marked: added by the work log, timeline/worklog).
    if let Some(o) = super::worklog::view::Options::parse(&std::env::args().collect::<Vec<_>>()) {
        return super::worklog::view::run(o);
    }
    // The work log's corpus run (marked: added by the work log, timeline/worklog).
    if options.file == "--corpus" && std::env::args().any(|a| a == "--worklog") {
        return super::worklog::corpus::run(super::worklog::corpus::Options::parse(&std::env::args().collect::<Vec<_>>()));
    }
    if options.file == "--corpus" {
        return super::corpus::run(super::corpus::Options::parse(&std::env::args().collect::<Vec<_>>()));
    }
    let transcript = match geometry::read(&options.file) {
        Ok(t) => t,
        Err(error) => return eprintln!("--timeline-proto: {error}"),
    };
    // The page's `-webkit-font-smoothing: antialiased` (vendor/CADREGA.md).
    gpui::FONT_SMOOTHING.store(std::env::var("CADREGA_FONT_SMOOTHING").as_deref() == Ok("1"), std::sync::atomic::Ordering::Relaxed);
    let application = crate::shield::application();
    application.run(move |cx: &mut App| {
        crate::kit::init(cx);
        super::fonts::register(cx);
        let width = options.width;
        let look = Look::new(options.mode, &style_doc(&options.style), None);
        let bounds = Bounds::centered(None, size(px(width), px(1000.)), cx);
        let window = cx
            .open_window(WindowOptions { window_bounds: Some(WindowBounds::Windowed(bounds)), focus: true, ..Default::default() }, |window, cx| {
                let shaper = GpuiShaper::new(window.text_system().clone());
                let started = Instant::now();
                let view = cx.new(|cx| Proto::new(&transcript, width, look.clone(), shaper, cx));
                eprintln!("timeline-proto: {} messages laid out in {:.1} ms", transcript.messages.len(), started.elapsed().as_secs_f64() * 1000.);
                if let Some(path) = &options.geometry {
                    let proto = view.read(cx);
                    let rows: Vec<_> = proto.rows.iter().map(|r| geometry::row(&r.laid, r.user, &proto.look)).collect();
                    let json = serde_json::json!({
                        "source": "native",
                        "name": transcript.name,
                        "width": width,
                        "theme": if options.mode == Mode::Dark { "dark" } else { "light" },
                        "style": options.style,
                        "rows": rows,
                    });
                    match std::fs::write(path, serde_json::to_string_pretty(&json).unwrap_or_default()) {
                        Ok(()) => eprintln!("geometry {path}: {} rows", proto.rows.len()),
                        Err(error) => eprintln!("geometry {path}: {error}"),
                    }
                }
                if options.select {
                    view.update(cx, |proto, _| select_check(proto));
                }
                if options.bench {
                    view.update(cx, |proto, _| bench(proto, &transcript));
                }
                window.focus(&view.read(cx).focus);
                view
            })
            .expect("the prototype's window opens");
        cx.activate(true);
        let done = options.shot.is_none() && (options.geometry.is_some() || options.bench || options.select || options.stream);
        if done {
            cx.quit();
            return;
        }
        if let Some(path) = options.shot.clone() {
            let _ = window.update(cx, |_, window, cx| {
                cx.spawn_in(window, async move |_, cx| {
                    cx.background_executor().timer(Duration::from_millis(1500)).await;
                    let _ = cx.update(|window, cx| {
                        use raw_window_handle::{HasWindowHandle, RawWindowHandle};
                        if let Ok(RawWindowHandle::AppKit(h)) = HasWindowHandle::window_handle(window).map(|h| h.as_raw()) {
                            let ok = crate::shot::window(h.ns_view.as_ptr() as cocoa::base::id, &path);
                            eprintln!("shot {path}: {}", if ok { "saved" } else { "nothing drawn (is the screen locked?)" });
                        }
                        cx.quit();
                    });
                })
                .detach();
            });
        }
    });
}
