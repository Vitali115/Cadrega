//! The prototype's timeline on screen: the messages laid out one under the other in the
//! chat column's place, painted glyph by glyph from their layout, scrolled, selected and
//! copied as the page is. One element draws everything (`paint`), and the view holds what
//! the pointer and the keys do to it (`select.rs`).
use super::layout::{Deco, Laid, Rect, Role, TextBox};
use super::select::{Pos, Selection};
use super::shaper::Glyphs;
use super::style::{CODE_RADIUS, Look};
use super::text::{CODE_PAD_X, CODE_PAD_Y};
use gpui::{Bounds, Corners, Edges, Hsla, Pixels, Point, Window, point, px, quad, size};

/// A message placed in the column.
pub struct Placed {
    pub laid: std::sync::Arc<Laid<Glyphs>>,
    pub user: bool,
    /// Its top-left in the timeline's content.
    pub x: f32,
    pub y: f32,
}

impl Placed {
    pub fn rect(&self) -> Rect {
        Rect { x: self.x, y: self.y, w: self.laid.width, h: self.laid.height }
    }
}

fn bounds(r: Rect, origin: Point<Pixels>) -> Bounds<Pixels> {
    Bounds { origin: origin + point(px(r.x), px(r.y)), size: size(px(r.w), px(r.h)) }
}

/// The selection's colour, as Chromium takes it on a Mac: the system's text highlight,
/// the unemphasized one when the window is not key.
pub fn selection_color(active: bool) -> Hsla {
    use cocoa::base::{id, nil};
    use objc::{class, msg_send, sel, sel_impl};
    unsafe {
        let color: id = if active { msg_send![class!(NSColor), selectedTextBackgroundColor] } else { msg_send![class!(NSColor), unemphasizedSelectedTextBackgroundColor] };
        let space: id = msg_send![class!(NSColorSpace), sRGBColorSpace];
        let rgb: id = msg_send![color, colorUsingColorSpace: space];
        if rgb == nil {
            return gpui::rgb(0x3f638b).into();
        }
        let (r, g, b, a): (f64, f64, f64, f64) = (msg_send![rgb, redComponent], msg_send![rgb, greenComponent], msg_send![rgb, blueComponent], msg_send![rgb, alphaComponent]);
        gpui::Rgba { r: r as f32, g: g as f32, b: b as f32, a: a as f32 }.into()
    }
}

/// Paints one text box: code boxes, the selection, glyphs, underlines and strikes.
pub fn paint_text(t: &TextBox<Glyphs>, origin: Point<Pixels>, selected: Option<(usize, usize)>, highlight: Hsla, window: &mut Window) {
    paint_text_found(t, origin, selected, highlight, None, None, window)
}

/// Where a hit's part of a line is marked, from the line's own origin (left, top, width,
/// height): over the glyphs of its bytes on this line, as high as its text (never the whole
/// line box: two lines' marks do not run into one another), a little wider than they are. None
/// where the hit has nothing on this line, or is not of this layout (read from the one before,
/// a frame ago).
pub fn mark_box(t: &TextBox<Glyphs>, line: &super::text::Line, hit: &std::ops::Range<usize>) -> Option<(f32, f32, f32, f32)> {
    const PAD_X: f32 = 1.5;
    const PAD_Y: f32 = 1.5;
    let p = &t.para;
    if hit.end <= line.range.start || hit.start >= line.range.end || hit.end > p.text.len() || !p.text.is_char_boundary(hit.start) || !p.text.is_char_boundary(hit.end) {
        return None;
    }
    let (mut x0, mut x1, mut up, mut down) = (f32::INFINITY, f32::NEG_INFINITY, 0f32, 0f32);
    for frag in &line.frags {
        let (from, to) = (hit.start.max(frag.range.start), hit.end.min(frag.range.end));
        if from >= to {
            continue;
        }
        let (a, b) = (frag_x(t, frag, from), frag_x(t, frag, to));
        x0 = x0.min(a.min(b));
        x1 = x1.max(a.max(b));
        let item = &p.items[frag.item];
        up = up.max(item.ascent);
        down = down.max(item.descent);
    }
    if x1 <= x0 {
        return None;
    }
    let top = (line.baseline - up - PAD_Y).max(0.);
    let bottom = (line.baseline + down + PAD_Y).min(line.height).max(top + 1.);
    Some((x0 - PAD_X, top, x1 - x0 + 2. * PAD_X, bottom - top))
}

/// The search's marks on one line of a text box (find.rs): a rounded box behind the glyphs of
/// each hit's part of the line (`mark_box`), the hit stood on in its own colour. `index`: the
/// box's place among its block's texts, which a hit names.
pub fn paint_marks(t: &TextBox<Glyphs>, line: &super::text::Line, line_origin: Point<Pixels>, marks: &super::find::Marks, index: usize, alpha: f32, window: &mut Window) {
    const RADIUS: f32 = 2.5;
    for hit in marks.hits.iter().filter(|h| h.text == index) {
        let Some((x, y, w, h)) = mark_box(t, line, &hit.range) else { continue };
        let color = if marks.active == Some(hit) { marks.lit } else { marks.fill };
        let mark = Bounds { origin: line_origin + point(px(x), px(y)), size: size(px(w), px(h)) };
        window.paint_quad(quad(mark, Corners::all(px(RADIUS)), Hsla { a: color.a * alpha, ..color }, Edges::default(), gpui::transparent_black(), gpui::BorderStyle::Solid));
    }
}

/// `paint_text`, with the search's marks of this box under its glyphs (`found`: its block's
/// marks, and its place among the block's texts).
pub fn paint_text_found(t: &TextBox<Glyphs>, origin: Point<Pixels>, selected: Option<(usize, usize)>, highlight: Hsla, found: Option<(&super::find::Marks, usize)>, hot: Option<(u16, Hsla)>, window: &mut Window) {
    let p = &t.para;
    let paint = |window: &mut Window| {
        // What the frame cuts away is not painted. A block far taller than its view (an answer
        // written as one long paragraph, a long listing) put every glyph of it in the scene at
        // each frame, those above and below the view too: 5 ms a frame for 25,000 characters
        // streaming beside the chat in front (2026-11-13), growing with the text. A line's
        // glyphs and its code boxes stay within a line's height of it.
        let mask = window.content_mask().bounds;
        let (top, bottom) = (f32::from(mask.origin.y), f32::from(mask.origin.y + mask.size.height));
        for line in &p.lines {
            let line_origin = origin + point(px(t.x + line.x), px(t.y + line.top));
            let y = f32::from(line_origin.y);
            let slack = line.height + 8.;
            if y + line.height + slack < top || y - slack > bottom {
                continue;
            }
            // Code spans and source groups are beneath the selection. Their
            // icons and dividers do not add characters to the copied text.
            let mut i = 0;
            while i < line.frags.len() {
                let style = &p.styles[p.items[line.frags[i].item].style];
                let Some(fill) = style.boxed else {
                    i += 1;
                    continue;
                };
                let mut j = i;
                let mark_at = |k: usize| p.styles[p.items[line.frags[k].item].style].mark;
                if let Some(group) = style.mark.citation {
                    while j + 1 < line.frags.len() && mark_at(j + 1).citation == Some(group) { j += 1; }
                    let mut left = f32::INFINITY;
                    let mut right = f32::NEG_INFINITY;
                    for frag in &line.frags[i..=j] {
                        let item = &p.items[frag.item];
                        if p.styles[item.style].mark.link.is_none() { continue; }
                        left = left.min(frag.x - item.leading(frag.range.start) - super::citations::PAD);
                        right = right.max(frag.x + frag.width + super::citations::PAD);
                    }
                    let top = line.baseline - 18.;
                    let pill = Bounds { origin: line_origin + point(px(left), px(top)), size: size(px(right - left), px(24.)) };
                    window.paint_quad(quad(pill, Corners::all(px(12.)), fill, Edges::default(), gpui::transparent_black(), gpui::BorderStyle::Solid));
                    if let Some((id, color)) = hot
                        && line.frags[i..=j].iter().any(|f| p.styles[p.items[f.item].style].mark.link == Some(id))
                        && let Some((a, b)) = super::text::link_bounds(p, line, id)
                    {
                        let l = px(if a <= left { 12. } else { 0. });
                        let r = px(if b >= right { 12. } else { 0. });
                        let corners = Corners { top_left: l, bottom_left: l, top_right: r, bottom_right: r };
                        let bounds = Bounds { origin: line_origin + point(px(a), px(top)), size: size(px(b - a), px(24.)) };
                        window.paint_quad(quad(bounds, corners, color.opacity(0.07), Edges::default(), gpui::transparent_black(), gpui::BorderStyle::Solid));
                    }
                    for k in i + 1..j {
                        if mark_at(k).link.is_some() { continue; }
                        let gap = &line.frags[k];
                        let x = gap.x + gap.width / 2.;
                        window.paint_quad(gpui::fill(Bounds { origin: line_origin + point(px(x), px(top + 6.)), size: size(px(1.), px(12.)) }, style.color.opacity(0.25)));
                    }
                    i = j + 1;
                    continue;
                }
                while j + 1 < line.frags.len() && mark_at(j + 1).citation.is_none() && mark_at(j + 1).code == style.mark.code {
                    j += 1;
                }
                let item = &p.items[line.frags[i].item];
                let left = line.frags[i].x - CODE_PAD_X;
                let right = line.frags[j].x + line.frags[j].width + CODE_PAD_X;
                let top = line.baseline - item.ascent - CODE_PAD_Y;
                let height = item.ascent + item.descent + 2. * CODE_PAD_Y;
                window.paint_quad(quad(Bounds { origin: line_origin + point(px(left), px(top)), size: size(px(right - left), px(height)) }, Corners::all(px(CODE_RADIUS)), fill, Edges::default(), gpui::transparent_black(), gpui::BorderStyle::Solid));
                i = j + 1;
            }
            // The selection: the line box's height, over the selected characters, piece by
            // piece (a right to left piece is highlighted from its right).
            if let Some((a, b)) = selected {
                for frag in &line.frags {
                    let from = a.max(frag.range.start);
                    let to = b.min(frag.range.end);
                    if from >= to {
                        continue;
                    }
                    let (x0, x1) = (frag_x(t, frag, from), frag_x(t, frag, to));
                    let (x0, x1) = (x0.min(x1), x0.max(x1));
                    window.paint_quad(gpui::fill(Bounds { origin: line_origin + point(px(x0), px(0.)), size: size(px(x1 - x0), px(line.height)) }, highlight));
                }
                // A selected line end shows as a space's width, as Chromium shows a newline.
                if b > line.range.end && a <= line.range.end && t.role != Role::Marker {
                    let end = line.frags.iter().map(|f| f.x + f.width).fold(0f32, f32::max);
                    let hang = &p.text[line.range.clone()];
                    let visible = x_at(t, line, line.range.start + hang.trim_end_matches([' ', '\n']).len());
                    let x = visible.min(end);
                    window.paint_quad(gpui::fill(Bounds { origin: line_origin + point(px(x), px(0.)), size: size(px((end - x).max(0.) + 5.), px(line.height)) }, highlight));
                }
            }
            if let Some((marks, index)) = found {
                paint_marks(t, line, line_origin, marks, index, 1., window);
            }
            // A person's message cut at its fourth line dissolves towards the cut.
            let fade = super::layout::user_fade(t, line);
            for frag in &line.frags {
                let item = &p.items[frag.item];
                let style = &p.styles[item.style];
                let Some(shaped) = &item.shaped else { continue };
                let over = hot.filter(|(id, _)| Some(*id) == style.mark.link);
                let ink = over.map_or(style.color, |(_, color)| color);
                let ink = if fade < 1. { ink.opacity(fade) } else { ink };
                let start = item.x(frag.range.start);
                let local = (frag.range.start - item.range.start)..(frag.range.end - item.range.start);
                // The piece's glyphs from its own left: a line broken inside a run takes part of it.
                let left = shaped.glyphs.0.iter().filter(|g| local.contains(&g.index)).map(|g| g.x).fold(f32::INFINITY, f32::min);
                if &p.text[frag.range.clone()] == "\t" {
                    continue;
                }
                // The native list's (marked): a superscript's baseline, raised.
                let up = super::text::rise(style);
                for g in shaped.glyphs.0.iter() {
                    if !local.contains(&g.index) {
                        continue;
                    }
                    let at = line_origin + point(px(frag.x + g.x - left), px(line.baseline - up + g.y));
                    let _ = if g.emoji { window.paint_emoji(at, g.font, g.id, px(style.size)) } else { window.paint_glyph(at, g.font, g.id, px(style.size), ink) };
                }
                if style.underline || style.strike {
                    let visible = p.text[frag.range.clone()].trim_end_matches([' ', '\n']).len();
                    let width = item.x(frag.range.start + visible) - start;
                    let thickness = (style.size / 18.).round().max(1.);
                    // `text-underline-offset: 3px` from the baseline; the strike at Inter's
                    // strikeout, about a third of the size above the baseline.
                    let link = style.mark.link.and_then(|id| p.reply_links.get(id as usize));
                    let offset = if link.is_some() { 4. } else { 3. };
                    let y = if style.underline { line.baseline - up + offset } else { line.baseline - up - style.size * 0.3 };
                    let color = if style.underline && link.is_some() && over.is_none() { ink.opacity(0.5) } else { ink };
                    if over.is_none() && matches!(link.and_then(|l| l.icon), Some("file" | "codexPage")) {
                        let line = Bounds { origin: line_origin + point(px(frag.x), px(y - 2.)), size: size(px(width), px(2. + thickness)) };
                        window.paint_quad(quad(line, Corners::default(), gpui::transparent_black(), Edges { bottom: px(thickness), ..Default::default() }, color, gpui::BorderStyle::Dashed));
                    } else {
                        window.paint_quad(gpui::fill(Bounds { origin: line_origin + point(px(frag.x), px(y)), size: size(px(width), px(thickness)) }, color));
                    }
                    if style.underline && style.strike {
                        let y = line.baseline - style.size * 0.3;
                        window.paint_quad(gpui::fill(Bounds { origin: line_origin + point(px(frag.x), px(y)), size: size(px(width), px(thickness)) }, ink));
                    }
                }
            }
        }
    };
    text_layer(t, origin, window, |window| match t.clip {
        Some(clip) => window.with_content_mask(Some(gpui::ContentMask { bounds: bounds(clip, origin) }), paint),
        None => paint(window),
    })
}

/// A text box as one layer of the scene: what it paints (its code boxes, its selection, its
/// glyphs, its lines) shares one order. Each primitive outside a layer is put in GPUI's bounds
/// tree, searched for what it overlaps; for every glyph (and every one-pixel strip of a
/// shimmering one) that search was the frame's largest cost while chats moved (2026-11-07).
/// In a layer, boxes draw under the glyphs, as they are meant to; what is painted after the box
/// over it still draws above. The box has room for code boxes and overhangs.
pub fn text_layer<R>(t: &TextBox<Glyphs>, origin: Point<Pixels>, window: &mut Window, f: impl FnOnce(&mut Window) -> R) -> R {
    const ROOM: f32 = 8.;
    let layer = Bounds { origin: origin + point(px(t.x - ROOM), px(t.y - ROOM)), size: size(px(t.width + 2. * ROOM), px(t.para.height + 2. * ROOM)) };
    window.paint_layer(layer, f)
}

/// x of a byte within a piece, from the line's start: mirrored in a right to left piece.
pub fn frag_x(t: &TextBox<Glyphs>, frag: &super::text::Frag, at: usize) -> f32 {
    let item = &t.para.items[frag.item];
    let along = item.x(at) - item.x(frag.range.start);
    if item.level % 2 == 1 { frag.x + frag.width - along } else { frag.x + along }
}

/// x of a byte on a line, from the line's start.
pub fn x_at(t: &TextBox<Glyphs>, line: &super::text::Line, at: usize) -> f32 {
    for frag in &line.frags {
        if at >= frag.range.start && at <= frag.range.end {
            return frag_x(t, frag, at);
        }
    }
    if at <= line.range.start { 0. } else { line.frags.last().map_or(0., |f| f.x + f.width) }
}

pub fn paint_decos(decos: &[Deco], origin: Point<Pixels>, look: &Look, window: &mut Window) {
    for d in decos {
        match d {
            Deco::Fill { rect, fill, edge, radius } => {
                window.paint_quad(quad(bounds(*rect, origin), Corners::all(px(*radius)), *fill, Edges::all(px(if edge.is_some() { 1. } else { 0. })), edge.unwrap_or(gpui::transparent_black()), gpui::BorderStyle::Solid));
            }
            Deco::Rule { rect, color } => window.paint_quad(gpui::fill(bounds(*rect, origin), *color)),
            Deco::Surface { rect, bubble } => crate::kit::elements::paint_surface(bounds(*rect, origin), if *bubble { &look.bubble } else { &look.pre }, look.corners, window),
            Deco::Check { rect, checked } => {
                // A disabled checkbox as AppKit draws one in a dark page: a dim rounded square,
                // ticked with the text's colour.
                let dark = look.mode == crate::kit::Mode::Dark;
                let (fill, edge) = if dark { (gpui::rgb(0x3a3a3a), gpui::rgb(0x4a4a4a)) } else { (gpui::rgb(0xffffff), gpui::rgb(0xb5b5b5)) };
                window.paint_quad(quad(bounds(*rect, origin), Corners::all(px(3.)), fill, Edges::all(px(0.5)), edge, gpui::BorderStyle::Solid));
                if *checked {
                    let o = origin + point(px(rect.x), px(rect.y));
                    let mut path = gpui::PathBuilder::stroke(px(1.6));
                    path.move_to(o + point(px(3.), px(6.8)));
                    path.line_to(o + point(px(5.6), px(9.4)));
                    path.line_to(o + point(px(10.), px(3.8)));
                    if let Ok(path) = path.build() {
                        window.paint_path(path, if dark { gpui::rgba(0xd0d0d0ff) } else { gpui::rgba(0x555555ff) });
                    }
                }
            }
        }
    }
}

/// Every message, from the timeline's content origin, those in `visible` only.
pub fn paint_all(rows: &[Placed], origin: Point<Pixels>, visible: (f32, f32), selection: &Selection, highlight: Hsla, look: &Look, window: &mut Window) {
    for (r, row) in rows.iter().enumerate() {
        if row.y > visible.1 || row.y + row.laid.height < visible.0 {
            continue;
        }
        let at = origin + point(px(row.x), px(row.y));
        paint_decos(&row.laid.decos, at, look, window);
        for (i, t) in row.laid.texts.iter().enumerate() {
            let range = selection.range_in(Pos { row: r, text: i, at: 0 }, t.para.text.len());
            paint_text(t, at, range, highlight, window);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::timeline::find::{Hit, Marks, colors, fold, ranges};
    use crate::timeline::shaper::GpuiShaper;
    use gpui::{IntoElement, Styled};

    /// A window that paints one text box with the search's marks under it.
    struct Host {
        text: Option<(TextBox<Glyphs>, Vec<Hit>, Option<usize>)>,
        painted: std::rc::Rc<std::cell::Cell<usize>>,
    }
    impl gpui::Render for Host {
        fn render(&mut self, _: &mut Window, _: &mut gpui::Context<Self>) -> impl IntoElement {
            let (text, painted) = (self.text.clone(), self.painted.clone());
            gpui::canvas(
                |_, _, _| (),
                move |bounds, _, window, _| {
                    let Some((text, hits, active)) = &text else { return };
                    for dark in [true, false] {
                        let (fill, lit) = colors(dark);
                        let marks = Marks { hits, active: active.and_then(|i| hits.get(i)), fill, lit };
                        paint_text_found(text, bounds.origin, None, gpui::black(), Some((&marks, 0)), None, window);
                    }
                    painted.set(painted.get() + 1);
                },
            )
            .size_full()
        }
    }

    #[test]
    fn a_hit_is_marked_over_its_own_glyphs_accents_and_all() {
        let mut app = gpui::TestAppContext::single();
        app.update(crate::timeline::fonts::register);
        let painted = std::rc::Rc::new(std::cell::Cell::new(0));
        let (host, cx) = app.add_window_view(|_, _| Host { text: None, painted: painted.clone() });
        let look = crate::timeline::worklog::WorkLook::new(crate::kit::Mode::Dark, crate::kit::style::StyleDoc::flat(), None, false);
        let words = "Perché la città è così? Più CITTÀ, più Città: 日本 😀 città.";
        let text = cx.update(|window, _| {
            let mut shaper = GpuiShaper::new(window.text_system().clone());
            let para = super::super::layout::label(&mut shaper, &look.md, words, 15., 24., 400, look.md.ink, false);
            TextBox { x: 12., y: 8., width: para.max_width, para, role: Role::Paragraph, tag: "p", path: String::new(), clip: None }
        });
        let line = text.para.lines[0].clone();
        assert_eq!(text.para.lines.len(), 1);
        assert_eq!(text.para.text, words, "the laid out text is the words' own bytes");
        let found = ranges(&text.para.text, &fold("CITTÀ"));
        assert_eq!(found.iter().map(|r| &words[r.clone()]).collect::<Vec<_>>(), ["città", "CITTÀ", "Città", "città"]);
        // Each hit's box: where its first byte and the byte after its last are on the line,
        // a little wider; within the line's height; and the hits in order, none over another.
        let mut last_right = f32::NEG_INFINITY;
        for hit in &found {
            let (x, y, w, h) = mark_box(&text, &line, hit).expect("on the line");
            let (from, to) = (x_at(&text, &line, hit.start), x_at(&text, &line, hit.end));
            assert!(to > from + 10., "five letters wide: {from}..{to}");
            assert!((x - (from - 1.5)).abs() < 0.01 && (x + w - (to + 1.5)).abs() < 0.01, "{hit:?}: {x} {w} for {from}..{to}");
            assert!(y >= 0. && h > 10. && y + h <= line.height + 0.01, "{y} {h} in {}", line.height);
            assert!(x >= last_right - 0.01, "{hit:?} starts at {x}, the one before ends at {last_right}");
            last_right = x + w;
        }
        // One accented letter, two bytes: marked as wide as the letter is.
        let accent = ranges(&text.para.text, &fold("È"));
        assert_eq!(accent.iter().map(|r| &words[r.clone()]).collect::<Vec<_>>(), ["è"]);
        let (_, _, w, _) = mark_box(&text, &line, &accent[0]).unwrap();
        assert!(w > 3. + 3. && w < 3. + 15., "{w}");
        // Longer characters before a hit move nothing: the last «città» is after the emoji.
        let after = found.last().unwrap();
        assert!(x_at(&text, &line, after.start) > x_at(&text, &line, words.find('😀').unwrap()));
        // A range that is not of this text (another layout's, or inside a character): no box, no panic.
        assert_eq!(mark_box(&text, &line, &(words.len() + 4..words.len() + 9)), None);
        assert_eq!(&words[5..7], "é");
        assert_eq!(mark_box(&text, &line, &(6..8)), None, "from inside «é»");
        assert_eq!(mark_box(&text, &line, &(4..6)), None, "to inside «é»");
        assert_eq!(mark_box(&text, &line, &(3..3)), None);
        // Painted in a window, in both themes, with one hit stood on and with none: no panic.
        let hits: Vec<Hit> = found.iter().chain(&accent).map(|r| Hit { row: 0, text: 0, range: r.clone() }).chain([Hit { row: 0, text: 0, range: 6..8 }, Hit { row: 0, text: 0, range: 900..905 }, Hit { row: 0, text: 3, range: 0..2 }]).collect();
        for active in [Some(1), None] {
            host.update(cx, |host, cx| {
                host.text = Some((text.clone(), hits.clone(), active));
                cx.notify();
            });
            cx.run_until_parked();
        }
        assert!(painted.get() >= 2, "painted {} times", painted.get());
        app.quit();
    }
}
