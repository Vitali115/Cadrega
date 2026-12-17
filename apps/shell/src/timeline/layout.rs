//! A message laid out as the chat column lays it out: an assistant's Markdown as block
//! boxes (margins collapsing as CSS collapses them, lists with their markers outside,
//! quotes, code blocks, tables by the auto table layout), a person's as a bubble on the
//! right. The result is flat: the text boxes in document order (what selection and copy
//! walk) and the decorations under them (fills, edges, rules, markers, checkboxes).
use super::markdown::{Align, Block, Doc, Inline, Mark, parse};
use super::style::*;
use super::text::{BlockText, Face, FontSpec, Paragraph, Shaper, Style, TextAlign, Wrap, itemize, lay_out};
use gpui::Hsla;
use unicode_segmentation::UnicodeSegmentation;

/// What a text box is, for copy and geometry.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    /// A `<p>`: copy puts an empty line after it.
    Paragraph,
    /// Any other block of text: a heading, a tight item's text, a code block's, HTML's.
    Block,
    /// A table cell: copy puts a tab after it, or a newline after a row's last.
    Cell { last: bool },
    /// A list's marker: drawn, never selected or copied.
    Marker,
    /// A person's message.
    User,
}

#[derive(Clone, Debug)]
pub struct TextBox<G> {
    /// Where its text's top-left is in the message.
    pub x: f32,
    pub y: f32,
    /// The width it was laid out at.
    pub width: f32,
    pub para: Paragraph<G>,
    pub role: Role,
    /// The element's tag and its place among its parent's children (`2/0/1`), as the web
    /// probe names them.
    pub tag: &'static str,
    pub path: String,
    /// A code block's box: its text is clipped to it and scrolls sideways in it.
    pub clip: Option<Rect>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Deco {
    /// A fill with rounded corners and an edge (a code block, a bubble).
    Fill { rect: Rect, fill: Hsla, edge: Option<Hsla>, radius: f32 },
    /// A style's surface, painted as the kit paints the chrome's: `true` the bubble, `false` a
    /// code block.
    Surface { rect: Rect, bubble: bool },
    /// A straight rule.
    Rule { rect: Rect, color: Hsla },
    /// A task's box.
    Check { rect: Rect, checked: bool },
}

/// What a block box looks like, for the geometry's resolved styles.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct BoxLook {
    pub size: f32,
    pub line: f32,
    pub weight: u16,
    pub color: Option<Hsla>,
    pub fill: Option<Hsla>,
    /// Border widths (top, right, bottom, left) and their colour.
    pub border: [f32; 4],
    pub border_color: Option<Hsla>,
    pub radius: f32,
    /// Padding: top, right, bottom, left.
    pub pad: [f32; 4],
    /// 0 the prose's family, 1 `"SFMono-Regular",…`, 2 `monospace` (a `pre`'s own).
    pub family: u8,
    pub pre: bool,
    pub align: u8,
}

/// An element of the page that is a block box: its role in the web build's words
/// (`md.paragraph`, `md.list-item`…, as scripts/shell/timeline-corpus/geometry.schema.json names
/// them), its border box, its parent and the text box with its own text.
#[derive(Clone, Debug, PartialEq)]
pub struct BlockBox {
    pub role: &'static str,
    pub rect: Rect,
    pub parent: Option<usize>,
    pub text: Option<usize>,
    pub marker: Option<usize>,
    pub look: BoxLook,
}

/// Puts `container` first among `boxes`, as the parent of those that had none.
fn wrap(boxes: &mut Vec<BlockBox>, container: BlockBox) {
    for b in boxes.iter_mut() {
        b.parent = Some(b.parent.map_or(0, |p| p + 1));
    }
    boxes.insert(0, container);
}

/// Appends a child's texts, decorations and boxes to a parent's, its indices moved along.
fn absorb<G>(texts: &mut Vec<TextBox<G>>, decos: &mut Vec<Deco>, boxes: &mut Vec<BlockBox>, child_texts: Vec<TextBox<G>>, child_decos: Vec<Deco>, child_boxes: Vec<BlockBox>) {
    let (t0, b0) = (texts.len(), boxes.len());
    for mut b in child_boxes {
        b.parent = b.parent.map(|p| p + b0);
        b.text = b.text.map(|t| t + t0);
        b.marker = b.marker.map(|t| t + t0);
        boxes.push(b);
    }
    texts.extend(child_texts);
    decos.extend(child_decos);
}

#[derive(Clone, Debug)]
pub struct Laid<G> {
    pub width: f32,
    pub height: f32,
    pub texts: Vec<TextBox<G>>,
    pub decos: Vec<Deco>,
    pub boxes: Vec<BlockBox>,
    /// The person's bubble, for the geometry.
    pub bubble: Option<Rect>,
    /// The first block's top margin and the last's bottom one: what collapses with the
    /// blocks of the streaming groups around it.
    pub margins: (f32, f32),
}

impl<G> Default for Laid<G> {
    fn default() -> Self {
        Laid { width: 0., height: 0., texts: Vec::new(), decos: Vec::new(), boxes: Vec::new(), bubble: None, margins: (0., 0.) }
    }
}

const SANS: FontSpec = FontSpec { face: Face::Inter, weight: 400, italic: false };
const MONO: FontSpec = FontSpec { face: Face::Menlo, weight: 400, italic: false };

/// What a block's text inherits.
#[derive(Clone, Copy)]
struct Inherit {
    size: f32,
    line_height: f32,
    weight: u16,
    color: Hsla,
}

/// The style of each run of an inline, from its marks and what the block gives it.
fn run_styles(inline: &Inline, base: Inherit, look: &Look) -> (Vec<Style>, Vec<usize>) {
    let mut styles: Vec<Style> = Vec::new();
    let mut map = Vec::new();
    for (_, mark) in inline.ranges() {
        let style = style_of(mark, base, look);
        let ix = styles.iter().position(|s| *s == style).unwrap_or_else(|| {
            styles.push(style);
            styles.len() - 1
        });
        map.push(ix);
    }
    (styles, map)
}

fn style_of(mark: Mark, base: Inherit, look: &Look) -> Style {
    let mut s = Style {
        mono: false,
        weight: base.weight,
        italic: mark.em,
        size: base.size,
        line_height: base.line_height,
        color: base.color,
        underline: mark.link.is_some(),
        strike: mark.strike,
        boxed: None,
        mark,
        face: None,
    };
    if mark.sup {
        // The native list's (marked): `sup { font-size: smaller }`, the parent's over 1.2.
        s.size = base.size / 1.2;
    }
    if mark.strong {
        // `.markdown strong { font-weight: 600; color: #e5e5e5 }`.
        s.weight = 600;
        s.color = look.strong;
    }
    if mark.code.is_some() {
        // `font: 16px/1.4 "SFMono-Regular",Consolas,monospace` resets weight and style;
        // `.markdown strong code { font-weight: 600 }` puts the weight back.
        s.mono = true;
        s.italic = false;
        s.weight = if mark.strong { 600 } else { 400 };
        s.size = look.metrics.code.0;
        s.line_height = look.metrics.code.1;
        s.boxed = Some(look.code_fill);
    }
    if mark.citation.is_some() {
        s.underline = false;
        s.size = 13.;
        s.line_height = 20.;
        s.color = look.quote;
        s.weight = if mark.strong { 600 } else { 500 };
        s.boxed = mark.link.map(|_| look.text.opacity(0.07));
    }
    s
}

/// One block of inline text laid out at a width.
fn paragraph<S: Shaper>(shaper: &mut S, inline: &Inline, base: Inherit, cx: &Ctx, width: Option<f32>, wrap: Wrap, align: TextAlign, strut_font: FontSpec) -> Paragraph<S::Glyphs> {
    let look = cx.look;
    let (mut styles, map) = run_styles(inline, base, look);
    let links: Vec<_> = inline.links.iter().map(|l| l.href.clone()).collect();
    let mut reply_links = Vec::new();
    if cx.reply && !links.is_empty() {
        reply_links.resize(links.len(), super::text::ReplyLink::default());
        for style in &mut styles {
            let mark = style.mark;
            let Some(id) = mark.link.map(usize::from) else { continue };
            let Some(info) = reply_links.get_mut(id) else { continue };
            if mark.citation.is_some() {
                info.icon = (mark.link == mark.citation).then_some(super::citations::ICON);
                info.source = super::citations::tip(&links[id], inline.links[id].title.as_deref());
            } else {
                info.icon = super::links::icon(&links[id]);
                match info.icon {
                    Some("file") => {
                        style.mono = true;
                        style.size = 16.;
                        style.line_height = 22.;
                        style.boxed = None;
                        if mark.location { style.color = look.muted; }
                    }
                    Some("codexPage") => {
                        style.size = 17.;
                        style.line_height = 24.;
                        style.weight = 500;
                    }
                    _ => {}
                }
            }
        }
    }
    let block = BlockText { strut: strut_font, size: base.size, line_height: base.line_height, tracking: TRACKING, wrap, align, scale: shaper.scale() };
    let mut items = itemize(shaper, inline, &styles, &map, &block);
    if !reply_links.is_empty() {
        let mut i = 0;
        while i < items.len() {
            let mark = styles[items[i].style].mark;
            let Some(link) = mark.link else { i += 1; continue };
            let first = i;
            while i < items.len() && styles[items[i].style].mark.link == Some(link) { i += 1; }
            let Some(info) = reply_links.get_mut(link as usize) else { continue };
            let last = i - 1;
            info.label = items[first].range.start..items[last].range.end;
            info.title = inline.links[link as usize].title.clone();
            let icon_item = if info.icon == Some("cxArrowUpRight") { last } else { first };
            items[icon_item].link_icon = info.icon;
            if mark.citation.is_some() {
                super::text::shorten_source(shaper, &inline.text, &mut items[first..i], &styles, block.tracking);
            }
        }
    }
    let strut = shaper.strut(strut_font, base.size);
    let mut p = lay_out(&inline.text, styles, items, &block, width, strut);
    p.links = links;
    p.reply_links = reply_links;
    p.base = Some(style_of(Mark::default(), base, look));
    p
}

/// A line of plain text in one style, as wide as it is: the timeline's small labels (a turn's
/// time, a message's receipt, the live row's numbers and status), in tabular figures where the
/// page asks for them (`font-variant-numeric: tabular-nums`, the work log's `InterTnum`).
#[allow(clippy::too_many_arguments)]
pub fn label<S: Shaper>(shaper: &mut S, look: &Look, text: &str, size: f32, line_height: f32, weight: u16, color: Hsla, tabular: bool) -> Paragraph<S::Glyphs> {
    let base = Inherit { size, line_height, weight, color };
    let inline = Inline::plain(text);
    let (mut styles, map) = run_styles(&inline, base, look);
    if tabular {
        for s in &mut styles {
            s.face = Some(Face::InterTnum);
        }
    }
    let block = BlockText { strut: SANS, size, line_height, tracking: TRACKING, wrap: Wrap::Pre, align: TextAlign::Left, scale: shaper.scale() };
    let items = itemize(shaper, &inline, &styles, &map, &block);
    let strut = shaper.strut(SANS, size);
    let mut p = lay_out(&inline.text, styles, items, &block, None, strut);
    p.base = Some(style_of(Mark::default(), base, look));
    p
}

/// A block as laid out in its flow: its own margins (with what collapsed through it),
/// its border-box height, and what it holds, placed from its top-left.
#[derive(Clone, Debug)]
struct Flowed<G> {
    mt: f32,
    mb: f32,
    height: f32,
    texts: Vec<TextBox<G>>,
    decos: Vec<Deco>,
    boxes: Vec<BlockBox>,
}

impl<G> Flowed<G> {
    fn shift(&mut self, dx: f32, dy: f32) {
        for t in &mut self.texts {
            t.x += dx;
            t.y += dy;
            if let Some(c) = &mut t.clip {
                c.x += dx;
                c.y += dy;
            }
        }
        for d in &mut self.decos {
            let r = match d {
                Deco::Fill { rect, .. } | Deco::Rule { rect, .. } | Deco::Check { rect, .. } | Deco::Surface { rect, .. } => rect,
            };
            r.x += dx;
            r.y += dy;
        }
        for b in &mut self.boxes {
            b.rect.x += dx;
            b.rect.y += dy;
        }
    }
}

/// Children one under the other, their margins collapsing between them, and with the
/// container's edges when nothing (padding, border) stands between.
struct Flow<G> {
    height: f32,
    first_mt: f32,
    last_mb: f32,
    texts: Vec<TextBox<G>>,
    decos: Vec<Deco>,
    boxes: Vec<BlockBox>,
}

fn flow<G>(children: Vec<Flowed<G>>, collapse_top: bool, collapse_bottom: bool) -> Flow<G> {
    let mut out = Flow { height: 0., first_mt: 0., last_mb: 0., texts: Vec::new(), decos: Vec::new(), boxes: Vec::new() };
    let mut y = 0.;
    let mut prev_mb: Option<f32> = None;
    for mut child in children {
        y = match prev_mb {
            None if collapse_top => {
                out.first_mt = child.mt;
                0.
            }
            None => child.mt,
            Some(mb) => y + mb.max(child.mt),
        };
        child.shift(0., y);
        y += child.height;
        prev_mb = Some(child.mb);
        absorb(&mut out.texts, &mut out.decos, &mut out.boxes, std::mem::take(&mut child.texts), std::mem::take(&mut child.decos), std::mem::take(&mut child.boxes));
    }
    match prev_mb {
        Some(mb) if collapse_bottom => {
            out.last_mb = mb;
            out.height = y;
        }
        Some(mb) => out.height = y + mb,
        None => out.height = 0.,
    }
    out
}

struct Ctx<'a> {
    look: &'a Look,
    /// Only the chat's own prose has per-block copy controls, never a tool's output.
    reply: bool,
}

pub const CODE_HEADER: f32 = 36.;

fn language(lang: Option<&str>) -> &str {
    let lang = lang.unwrap_or_default();
    if lang.is_empty() || ["text", "txt", "plain", "plaintext"].iter().any(|t| lang.eq_ignore_ascii_case(t)) {
        cadrega_i18n::t("shell.timeline.plainText")
    } else {
        // A fence's info string can be as long as the answer. Only its short label is shaped.
        &lang[..lang.floor_char_boundary(48)]
    }
}

/// A list of blocks in a container of `width`: each laid out at the container's left.
fn blocks<S: Shaper>(shaper: &mut S, cx: &Ctx, list: &[Block], width: f32, base: Inherit, path: &str) -> Vec<Flowed<S::Glyphs>> {
    blocks_in(shaper, cx, list, width, base, path, true)
}

/// `ends`: whether the list's last block is its parent's last child (`:last-child`).
fn blocks_in<S: Shaper>(shaper: &mut S, cx: &Ctx, list: &[Block], width: f32, base: Inherit, path: &str, ends: bool) -> Vec<Flowed<S::Glyphs>> {
    let count = list.len();
    list.iter()
        .enumerate()
        .map(|(i, block)| {
            let path = if path.is_empty() { i.to_string() } else { format!("{path}/{i}") };
            let mut f = block_box(shaper, cx, block, width, base, &path, ends && i == count - 1);
            if i == 0 && matches!(block, Block::Paragraph(_)) {
                f.mt = 0.;
            }
            f
        })
        .collect()
}

fn text_flowed<G>(para: Paragraph<G>, x: f32, width: f32, role: Role, tag: &'static str, path: &str, mt: f32, mb: f32, block: Option<(&'static str, BoxLook)>) -> Flowed<G> {
    let height = para.height;
    let boxes = block.map(|(role, look)| BlockBox { role, rect: Rect { x, y: 0., w: width, h: height }, parent: None, text: Some(0), marker: None, look }).into_iter().collect();
    Flowed { mt, mb, height, texts: vec![TextBox { x, y: 0., width, para, role, tag, path: path.to_string(), clip: None }], decos: Vec::new(), boxes }
}

/// A surface's `background-color`: none when a gradient paints it (`background-image`).
fn ground(s: &crate::kit::theme::Surface) -> Option<Hsla> {
    match &s.fill {
        crate::kit::css::Paint::Solid(c) => Some(*c),
        crate::kit::css::Paint::Vertical(_) => None,
    }
}

/// The native list's (marked): `gray`, an `hr`'s computed colour (its sides paint lighter).
fn gray() -> Hsla {
    gpui::Rgba { r: 128. / 255., g: 128. / 255., b: 128. / 255., a: 1. }.into()
}

fn text_look(base: Inherit) -> BoxLook {
    BoxLook { size: base.size, line: base.line_height, weight: base.weight, color: Some(base.color), ..Default::default() }
}

fn block_box<S: Shaper>(shaper: &mut S, cx: &Ctx, block: &Block, width: f32, base: Inherit, path: &str, last: bool) -> Flowed<S::Glyphs> {
    let look = cx.look;
    match block {
        Block::Paragraph(inline) => {
            let p = paragraph(shaper, inline, base, cx, Some(width), Wrap::Normal, TextAlign::Left, SANS);
            // `.markdown p:last-child { margin-bottom: 0 }`.
            text_flowed(p, 0., width, Role::Paragraph, "p", path, 0., if last { 0. } else { look.metrics.p_margin }, Some(("md.paragraph", text_look(base))))
        }
        Block::Plain(inline) => {
            let p = paragraph(shaper, inline, base, cx, Some(width), Wrap::Normal, TextAlign::Left, SANS);
            text_flowed(p, 0., width, Role::Block, "div", path, 0., 0., None)
        }
        Block::Picture { width: w, height: h } => {
            let (w, h) = ((*w).max(1) as f32, (*h).max(1) as f32);
            let scale = ((width - 2.).max(1.) / w).min(318. / h).min(1.);
            let rect = Rect { x: 0., y: 0., w: w * scale + 2., h: h * scale + 2. };
            let picture = BlockBox { role: "md.picture", rect, parent: None, text: None, marker: None, look: BoxLook::default() };
            Flowed { mt: 10., mb: if last { 0. } else { look.metrics.p_margin }, height: rect.h, texts: Vec::new(), decos: Vec::new(), boxes: vec![picture] }
        }
        Block::Heading(level, inline) => {
            let (size, line_height, weight, mt, mb) = look.metrics.headings[(*level as usize).clamp(1, 6) - 1];
            let inherit = Inherit { size, line_height, weight, ..base };
            let strut = FontSpec { weight, ..SANS };
            let p = paragraph(shaper, inline, inherit, cx, Some(width), Wrap::Normal, TextAlign::Left, strut);
            const TAGS: [&str; 6] = ["h1", "h2", "h3", "h4", "h5", "h6"];
            const ROLES: [&str; 6] = ["md.heading1", "md.heading2", "md.heading3", "md.heading4", "md.heading5", "md.heading6"];
            let n = (*level as usize).clamp(1, 6) - 1;
            text_flowed(p, 0., width, Role::Block, TAGS[n], path, mt, mb, Some((ROLES[n], text_look(inherit))))
        }
        Block::Code { text, lang } => {
            let (pre_pad_y, pre_pad_x) = if cx.reply { (14., 16.) } else { look.metrics.pre_pad };
            let inner = width - 2. * (PRE_BORDER + pre_pad_x);
            let inline = Inline::plain(text);
            // The pre's own strut is `monospace` at the prose's size and line; its code is 14 on 24.
            let mut styles_base = base;
            styles_base.size = look.metrics.pre_code.0;
            styles_base.line_height = look.metrics.pre_code.1;
            let (mut styles, map) = run_styles(&inline, styles_base, look);
            for s in &mut styles {
                s.mono = true;
                if look.pre_code_fill && !cx.reply {
                    s.boxed = Some(look.code_fill);
                }
            }
            // The chat has no horizontal scroller inside a fence. Soft wrapping leaves every
            // character readable, without inserting a single break into the text copied.
            let wrap = if cx.reply { Wrap::PreWrap } else { Wrap::Pre };
            let strut_style = if cx.reply { styles_base } else { base };
            let block = BlockText { strut: MONO, size: strut_style.size, line_height: strut_style.line_height, tracking: TRACKING, wrap, align: TextAlign::Left, scale: shaper.scale() };
            let items = itemize(shaper, &inline, &styles, &map, &block);
            let strut = shaper.strut(MONO, strut_style.size);
            let para = lay_out(&inline.text, styles, items, &block, cx.reply.then_some(inner.max(1.)), strut);
            // Whole, however tall. The page caps a fence at `PRE_MAX_HEIGHT` and scrolls inside
            // it (`.markdown pre { overflow: auto }`); here nothing scrolls a fence yet, and cut
            // there its lines past the nineteenth could not be read at all, while a press under
            // it landed in the hidden ones (the text box kept its full height). The cap comes
            // back with a scroller of its own, as the work log's fields have.
            let content = para.height;
            let top = if cx.reply { CODE_HEADER + 9. } else { pre_pad_y };
            let height = content + top + pre_pad_y + 2. * PRE_BORDER;
            let rect = Rect { x: 0., y: 0., w: width, h: height };
            let inset = PRE_BORDER + pre_pad_x;
            let clip = Rect { x: PRE_BORDER, y: PRE_BORDER, w: width - 2. * PRE_BORDER, h: height - 2. * PRE_BORDER };
            let text = TextBox { x: inset, y: PRE_BORDER + top, width: inner, para, role: Role::Block, tag: "pre", path: path.to_string(), clip: Some(clip) };
            let mut texts = vec![text];
            let mut decos = vec![Deco::Surface { rect, bubble: false }];
            if cx.reply && inner > 0. {
                let area = Rect { x: inset, y: 0., w: (inner - 84.).max(0.), h: CODE_HEADER };
                let para = label(shaper, look, language(lang.as_deref()), 13., 18., 500, look.muted, false);
                if area.w > 0. {
                    texts.push(TextBox { x: inset, y: (CODE_HEADER - para.height) / 2., width: area.w, para, role: Role::Marker, tag: "code-language", path: path.to_string(), clip: Some(area) });
                }
                decos.push(Deco::Rule { rect: Rect { x: inset, y: CODE_HEADER, w: inner, h: 1. }, color: look.pre_edge });
            }
            let look_box = BoxLook {
                fill: ground(&look.pre),
                border: [PRE_BORDER; 4],
                border_color: Some(look.pre_edge),
                radius: look.pre_radius,
                pad: [top, pre_pad_x, pre_pad_y, pre_pad_x],
                family: 2,
                pre: true,
                ..text_look(base)
            };
            Flowed {
                mt: look.metrics.pre_margin.0,
                mb: look.metrics.pre_margin.1,
                height,
                texts,
                decos,
                boxes: vec![BlockBox { role: "md.code-block", rect, parent: None, text: Some(0), marker: None, look: look_box }],
            }
        }
        Block::Quote(children) => {
            let quote_pad_x = look.metrics.quote_pad_x;
            let inner = width - QUOTE_RULE - 2. * quote_pad_x;
            let quoted = Inherit { color: look.quote, ..base };
            let kids = blocks(shaper, cx, children, inner, quoted, path);
            let mut f = flow(kids, false, false);
            let height = f.height + 2. * QUOTE_PAD_Y;
            let mut inner_flow = Flowed { mt: 0., mb: 0., height: 0., texts: std::mem::take(&mut f.texts), decos: std::mem::take(&mut f.decos), boxes: std::mem::take(&mut f.boxes) };
            inner_flow.shift(QUOTE_RULE + quote_pad_x, QUOTE_PAD_Y);
            let mut decos = vec![Deco::Rule { rect: Rect { x: 0., y: 0., w: QUOTE_RULE, h: height }, color: look.quote_rule }];
            decos.append(&mut inner_flow.decos);
            let mut boxes = inner_flow.boxes;
            let quote_look = BoxLook { border: [0., 0., 0., QUOTE_RULE], border_color: Some(look.quote_rule), pad: [QUOTE_PAD_Y, quote_pad_x, QUOTE_PAD_Y, quote_pad_x], ..text_look(quoted) };
            wrap(&mut boxes, BlockBox { role: "md.quote", rect: Rect { x: 0., y: 0., w: width, h: height }, parent: None, text: None, marker: None, look: quote_look });
            Flowed { mt: look.metrics.quote_margin, mb: look.metrics.quote_margin, height, texts: inner_flow.texts, decos, boxes }
        }
        Block::Footnotes(notes) => {
            // The native list's (marked): `<section class="footnotes">`, a box with nothing of
            // its own, its heading's and its list's margins collapsing through it. The heading
            // is `sr-only`, a class the app's stylesheets do not define: it shows.
            let list = super::markdown::List { ordered: true, start: 1, items: notes.iter().map(|n| super::markdown::Item { task: None, blocks: n.blocks.clone() }).collect() };
            let children = [Block::Heading(2, Inline::plain(cadrega_i18n::t("shell.timeline.footnotes"))), Block::List(list)];
            let kids = blocks(shaper, cx, &children, width, base, path);
            let mut f = flow(kids, true, true);
            wrap(&mut f.boxes, BlockBox { role: "md.footnotes", rect: Rect { x: 0., y: 0., w: width, h: f.height }, parent: None, text: None, marker: None, look: text_look(base) });
            Flowed { mt: f.first_mt, mb: f.last_mb, height: f.height, texts: f.texts, decos: f.decos, boxes: f.boxes }
        }
        Block::Rule => Flowed {
            mt: look.metrics.rule_margin,
            mb: look.metrics.rule_margin,
            height: 2.,
            texts: Vec::new(),
            decos: vec![
                Deco::Rule { rect: Rect { x: 0., y: 0., w: width, h: 1. }, color: look.rule_dark },
                Deco::Rule { rect: Rect { x: 0., y: 1., w: width, h: 1. }, color: look.rule_light },
            ],
            boxes: vec![BlockBox { role: "md.rule", rect: Rect { x: 0., y: 0., w: width, h: 2. }, parent: None, text: None, marker: None, look: BoxLook { border: [1., 1., 1., 1.], border_color: Some(gray()), color: Some(gray()), ..text_look(base) } }],
        },
        Block::List(list) => {
            let (list_pad, item_pad, item_margin) = (look.metrics.list_pad, look.metrics.item_pad, look.metrics.item_margin);
            let item_width = width - list_pad;
            let content_width = item_width - item_pad;
            let depth = path.matches('/').count();
            let _ = depth;
            let mut items = Vec::new();
            for (k, item) in list.items.iter().enumerate() {
                let item_path = format!("{path}/{k}");
                let kids = blocks(shaper, cx, &item.blocks, content_width, base, &item_path);
                let f = flow(kids, true, true);
                // A tight item's text is the item's own: no element of its own holds it.
                let own_text = matches!(item.blocks.first(), Some(Block::Plain(_))).then_some(0);
                let mut flowed = Flowed { mt: item_margin.max(f.first_mt), mb: item_margin.max(f.last_mb), height: f.height.max(if item.blocks.is_empty() { base.line_height } else { 0. }), texts: f.texts, decos: f.decos, boxes: f.boxes };
                flowed.shift(list_pad + item_pad, 0.);
                // The marker, outside: its end at the item's border box, on its first line's baseline.
                let marker = if list.ordered { format!("{}. ", list.start + k as u64) } else { format!("{} ", bullet(path)) };
                // The native list's (marked): in tabular figures, as `::marker` is
                // (`font-variant-numeric: tabular-nums`): a number's marker is wider.
                let mut marker_para = label(shaper, look, &marker, base.size, base.line_height, base.weight, base.color, true);
                marker_para.styles.iter_mut().for_each(|s| s.color = base.color);
                let first = flowed.texts.iter().find(|t| t.role != Role::Marker);
                let (baseline_y, marker_baseline) = match first {
                    Some(t) => (t.y + t.para.lines.first().map_or(0., |l| l.baseline), marker_para.lines.first().map_or(0., |l| l.baseline)),
                    None => (marker_para.lines.first().map_or(0., |l| l.baseline), marker_para.lines.first().map_or(0., |l| l.baseline)),
                };
                let mw = marker_para.max_width;
                // The native list's (marked): where the page puts an outside marker, as the
                // corpus's pictures show it: a number (in tabular figures) ends at the item's
                // border box; a symbol (disc, circle, square) starts its ascent's two thirds
                // (truncated) and 8 px before the item's content (Inter at 18: 19 px), as
                // Chromium's `ListMarker::InlineMarginsForOutside` has it.
                let content = list_pad + item_pad;
                let ascent = marker_para.items.first().map_or(base.size, |i| i.ascent);
                let marker_x = if list.ordered { list_pad - mw } else { content - ((ascent * 2. / 3.).floor() + 8.) };
                // A symbol is painted as Chromium paints it (`ListMarker::RelativeSymbolMarkerRect`),
                // not as a glyph: a disc, a ring or a square (ascent × 2/3 + 1) / 2 px wide, its
                // left the two thirds and 6 px before the item's content (the pictures'), 3/2 of
                // what the two thirds leave of the ascent below the marker's top. The glyph
                // stays for the geometry and the copy, unpainted.
                if !list.ordered {
                    let a = ascent as i32;
                    let two = a * 2 / 3;
                    let w = ((two + 1) / 2) as f32;
                    let rect = Rect { x: content - two as f32 - 6., y: baseline_y - ascent + (3 * (a - two) / 2) as f32, w, h: w };
                    flowed.decos.push(match bullet(path) {
                        '•' => Deco::Fill { rect, fill: base.color, edge: None, radius: w / 2. },
                        // Stroked 1 px on the circle's edge, half in and half out.
                        '◦' => Deco::Fill { rect: Rect { x: rect.x - 0.5, y: rect.y - 0.5, w: w + 1., h: w + 1. }, fill: gpui::transparent_black(), edge: Some(base.color), radius: (w + 1.) / 2. },
                        _ => Deco::Fill { rect, fill: base.color, edge: None, radius: 0. },
                    });
                    marker_para.styles.iter_mut().for_each(|s| s.color = gpui::transparent_black());
                }
                let marker_box = TextBox { x: marker_x, y: baseline_y - marker_baseline, width: mw, para: marker_para, role: Role::Marker, tag: "marker", path: item_path.clone(), clip: None };
                // Last, so the item's own boxes keep their texts' places; copy and selection skip it.
                flowed.texts.push(marker_box);
                let marker_ix = flowed.texts.len() - 1;
                if let Some(checked) = item.task {
                    // The checkbox is the first text's atom: its box from that atom's place.
                    if let Some(t) = flowed.texts.iter().find(|t| t.role != Role::Marker && t.para.text.starts_with(super::markdown::ATOM)) {
                        let line = &t.para.lines[0];
                        let x = t.x + line.x + super::text::BOX_MARGIN_LEFT;
                        // Its border box ends half a pixel under the baseline, as Chromium puts it.
                        let y = t.y + line.top + line.baseline + 0.5 - super::text::BOX_SIZE;
                        let rect = Rect { x, y, w: super::text::BOX_SIZE, h: super::text::BOX_SIZE };
                        flowed.decos.push(Deco::Check { rect, checked });
                        flowed.boxes.insert(0, BlockBox { role: "md.checkbox", rect, parent: None, text: None, marker: None, look: text_look(base) });
                        for b in flowed.boxes.iter_mut().skip(1) {
                            b.parent = b.parent.map(|p| p + 1);
                        }
                    }
                }
                let role = if item.task.is_some() { "md.task-item" } else { "md.list-item" };
                let item_look = BoxLook { pad: [0., 0., 0., item_pad], ..text_look(base) };
                wrap(&mut flowed.boxes, BlockBox { role, rect: Rect { x: list_pad, y: 0., w: width - list_pad, h: flowed.height }, parent: None, text: own_text, marker: Some(marker_ix), look: item_look });
                items.push(flowed);
            }
            let mut f = flow(items, true, true);
            let role = if list.items.iter().any(|i| i.task.is_some()) { "md.task-list" } else if list.ordered { "md.list-ordered" } else { "md.list" };
            wrap(&mut f.boxes, BlockBox { role, rect: Rect { x: 0., y: 0., w: width, h: f.height }, parent: None, text: None, marker: None, look: BoxLook { pad: [0., 0., 0., list_pad], ..text_look(base) } });
            Flowed { mt: look.metrics.list_margin_top.max(f.first_mt), mb: look.metrics.list_margin_bottom.max(f.last_mb), height: f.height, texts: f.texts, decos: f.decos, boxes: f.boxes }
        }
        Block::Table(table) => table_box(shaper, cx, table, width, base, path),
    }
}

/// `disc`, `circle`, `square` by depth among unordered lists, as the browser's own rules.
fn bullet(path: &str) -> char {
    // The path's depth counts lists and items: every two steps is one list deeper.
    match path.matches('/').count() / 2 {
        0 => '•',
        1 => '◦',
        _ => '▪',
    }
}

/// The auto table layout with collapsed borders: the first column 26% of the table, the
/// others their max-content with the rest shared in its proportion (or their min-content
/// and what is left between min and max, when max does not fit).
fn table_box<S: Shaper>(shaper: &mut S, cx: &Ctx, table: &super::markdown::Table, width: f32, base: Inherit, path: &str) -> Flowed<S::Glyphs> {
    let look = cx.look;
    // The native list's (marked): a narrow column's table (style.rs, `Look::narrow`).
    let base = match look.metrics.cell_text {
        Some((size, line_height)) => Inherit { size, line_height, ..base },
        None if look.narrow => Inherit { size: super::style::TABLE_NARROW_SIZE, line_height: super::style::TABLE_NARROW_LINE, ..base },
        None => base,
    };
    let (cell_pad_y, cell_pad_x) = if look.narrow && look.metrics.cell_text.is_none() { (super::style::CELL_NARROW_PAD_Y, super::style::CELL_NARROW_PAD_X) } else { look.metrics.cell_pad };
    let columns = table.head.len().max(table.rows.iter().map(Vec::len).max().unwrap_or(0));
    if columns == 0 {
        return Flowed { mt: 0., mb: 0., height: 0., texts: Vec::new(), decos: Vec::new(), boxes: Vec::new() };
    }
    let rows: Vec<(bool, &Vec<Inline>)> = std::iter::once((true, &table.head)).chain(table.rows.iter().map(|r| (false, r))).collect();
    let cell_base = |head: bool| Inherit { weight: if head { 600 } else { base.weight }, ..base };
    // Each column's half borders: the rule on its right (none on the last), the one on its left.
    // The light theme's rule (`body.synara-light .markdown td, th`) outranks `:last-child`:
    // there the last column and the last row keep theirs.
    let all = look.cell_rules_all;
    let right = |c: usize| c + 1 < columns || all;
    let edges = |c: usize| (if c > 0 { 0.5 } else { 0. }) + (if right(c) { if c + 1 < columns { 0.5 } else { 1. } } else { 0. });
    let mut max = vec![0f32; columns];
    let mut min = vec![0f32; columns];
    for (head, cells) in &rows {
        for (c, cell) in cells.iter().enumerate().take(columns) {
            let p = paragraph(shaper, cell, cell_base(*head), cx, None, Wrap::Normal, TextAlign::Left, SANS);
            max[c] = max[c].max(p.max_width + 2. * cell_pad_x + edges(c));
            // `overflow-wrap: anywhere` lets a cell's text break between any two clusters.
            let widest = p.items.iter().filter_map(|i| i.shaped.as_ref()).flat_map(|s| s.carets.windows(2).map(|w| w[1].x - w[0].x)).fold(0f32, f32::max);
            min[c] = min[c].max(widest + 2. * cell_pad_x + edges(c));
        }
    }
    let mut widths = vec![0f32; columns];
    // Changed by the work log (marked): where the last column keeps its rule (the light
    // theme), half of it lies outside the cells, and the columns share what is left
    // (`178.75` of a 688 table's 26 %, where the dark theme's is `178.88`).
    let width_cells = if all { width - 0.5 } else { width };
    let first = (width_cells * FIRST_COLUMN).max(min[0]);
    if columns == 1 {
        widths[0] = width_cells;
    } else {
        widths[0] = first;
        let rest = width_cells - first;
        let sum_max: f32 = max[1..].iter().sum();
        let sum_min: f32 = min[1..].iter().sum();
        for c in 1..columns {
            widths[c] = if sum_max <= rest && sum_max > 0. {
                max[c] + (rest - sum_max) * max[c] / sum_max
            } else if sum_min <= rest {
                let span: f32 = (1..columns).map(|c| max[c] - min[c]).sum();
                min[c] + if span > 0. { (rest - sum_min) * (max[c] - min[c]) / span } else { (rest - sum_min) / (columns - 1) as f32 }
            } else {
                min[c]
            };
        }
    }
    let mut x_at = vec![0f32; columns + 1];
    for c in 0..columns {
        x_at[c + 1] = x_at[c] + widths[c];
    }
    let mut texts = Vec::new();
    let mut decos = Vec::new();
    // table > thead > tr > th…, tbody > tr > td…: the table's own boxes, in the page's order.
    let mut boxes: Vec<BlockBox> = vec![BlockBox { role: "md.table", rect: Rect::default(), parent: None, text: None, marker: None, look: BoxLook { size: base.size, line: base.line_height, weight: base.weight, color: Some(base.color), ..Default::default() } }];
    let mut body: Option<usize> = None;
    let mut y = 0f32;
    let row_count = rows.len();
    for (r, (head, cells)) in rows.iter().enumerate() {
        let top_edge = if r > 0 { 0.5 } else { 0. };
        let bottom_edge = if r + 1 < row_count { 0.5 } else if all { 1. } else { 0. };
        let mut row_height = 0f32;
        let mut row_texts = Vec::new();
        for c in 0..columns {
            let left = if c > 0 { 0.5 } else { 0. };
            let inner = widths[c] - 2. * cell_pad_x - edges(c);
            let empty = Inline::default();
            let cell = cells.get(c).unwrap_or(&empty);
            let align = match table.aligns.get(c) {
                Some(Align::Center) => TextAlign::Center,
                Some(Align::Right) => TextAlign::Right,
                _ => TextAlign::Left,
            };
            let mut p = paragraph(shaper, cell, cell_base(*head), cx, Some(inner), Wrap::Normal, align, SANS);
            if p.lines.is_empty() || cell.text.is_empty() {
                p.height = p.height.max(base.line_height);
            }
            row_height = row_height.max(p.height);
            let tag = if *head { "th" } else { "td" };
            let cell_path = format!("{path}/{}/{}/{c}", if *head { 0 } else { 1 }, if *head { 0 } else { r - 1 });
            row_texts.push(TextBox {
                x: x_at[c] + left + cell_pad_x,
                y: y + top_edge + cell_pad_y,
                width: inner,
                para: p,
                role: Role::Cell { last: c + 1 == columns },
                tag,
                path: cell_path,
                clip: None,
            });
        }
        let height = top_edge + 2. * cell_pad_y + row_height + bottom_edge;
        let section = if *head {
            boxes.push(BlockBox { role: "md.table-head", rect: Rect { x: 0., y, w: width, h: height }, parent: Some(0), text: None, marker: None, look: boxes[0].look });
            boxes.len() - 1
        } else {
            *body.get_or_insert_with(|| {
                boxes.push(BlockBox { role: "md.table-body", rect: Rect { x: 0., y, w: width, h: 0. }, parent: Some(0), text: None, marker: None, look: boxes[0].look });
                boxes.len() - 1
            })
        };
        boxes.push(BlockBox { role: "md.table-row", rect: Rect { x: 0., y, w: width, h: height }, parent: Some(section), text: None, marker: None, look: boxes[0].look });
        let row_box = boxes.len() - 1;
        for c in 0..row_texts.len() {
            let align = match table.aligns.get(c) {
                Some(Align::Center) => 2,
                Some(Align::Right) => 3,
                _ => 1,
            };
            let last_col = c + 1 == columns;
            let look_cell = BoxLook {
                weight: if *head { 600 } else { base.weight },
                border: [0., if last_col && !all { 0. } else { 1. }, if r + 1 < row_count || all { 1. } else { 0. }, 0.],
                border_color: Some(look.cell_rule),
                pad: [cell_pad_y, cell_pad_x, cell_pad_y, cell_pad_x],
                align,
                ..boxes[0].look
            };
            boxes.push(BlockBox {
                role: if *head { "md.table-header-cell" } else { "md.table-cell" },
                rect: Rect { x: x_at[c], y, w: widths[c], h: height },
                parent: Some(row_box),
                text: Some(texts.len() + c),
                marker: None,
                look: look_cell,
            });
        }
        texts.append(&mut row_texts);
        // The rules: under every row but the last, right of every column but the last (all of
        // them in the light theme).
        if r + 1 < row_count || all {
            let at = if r + 1 < row_count { y + height - 0.5 } else { y + height - 1. };
            decos.push(Deco::Rule { rect: Rect { x: 0., y: at, w: width, h: 1. }, color: look.cell_rule });
        }
        for c in 0..if all { columns } else { columns.saturating_sub(1) } {
            let at = if c + 1 < columns { x_at[c + 1] - 0.5 } else { x_at[c + 1] - 1. };
            decos.push(Deco::Rule { rect: Rect { x: at, y: y - top_edge, w: 1., h: height + top_edge }, color: look.cell_rule });
        }
        y += height;
    }
    boxes[0].rect = Rect { x: 0., y: 0., w: width, h: y };
    if let Some(b) = body {
        boxes[b].rect.h = y - boxes[b].rect.y;
    }
    Flowed { mt: 0., mb: 0., height: y, texts, decos, boxes }
}

/// An assistant's answer, `width` wide (the prose's width), from its blocks.
pub fn assistant<S: Shaper>(shaper: &mut S, look: &Look, docs: &[Doc], width: f32) -> Laid<S::Glyphs> {
    let base = Inherit { size: PROSE_SIZE, line_height: PROSE_LINE, weight: 400, color: look.text };
    let cx = Ctx { look, reply: false };
    // Streaming blocks sit side by side in the same element: their children are its children.
    let all: Vec<Block> = docs.iter().flat_map(|d| d.blocks.iter().cloned()).collect();
    // The last block is laid out as if more could follow: its own bottom margin is what a
    // streaming group below collapses with, and the answer's edge drops it anyway.
    let mut kids = blocks_in(shaper, &cx, &all, width, base, "", false);
    let margins = (kids.first().map_or(0., |k| k.mt), kids.last().map_or(0., |k| k.mb));
    // `.work-prose > :first-child { margin-top: 0 }`, `> :last-child { margin-bottom: 0 }`.
    if let Some(first) = kids.first_mut() {
        first.mt = 0.;
    }
    if let Some(last) = kids.last_mut() {
        last.mb = 0.;
    }
    let f = flow(kids, true, true);
    Laid { width, height: f.height, texts: f.texts, decos: f.decos, boxes: f.boxes, bubble: None, margins }
}

// ── Added by the work log (timeline/worklog), marked ──────────────────────────────────

/// Markdown at another base than the answer's (a plan card's 14 on 24.5, a Bot's 16 on
/// 22.08): `assistant` with the block's size, line height and colour. Also the margins that
/// escape it at the top and the bottom: `> :first-child` and `> :last-child` take the first
/// and last blocks' own margins away, but a list's items' margins still collapse through
/// it, and a grid item (a work row's entry) keeps them as part of its height.
pub fn markdown_at<S: Shaper>(shaper: &mut S, look: &Look, docs: &[Doc], width: f32, size: f32, line_height: f32, color: Hsla) -> (Laid<S::Glyphs>, (f32, f32)) {
    let base = Inherit { size, line_height, weight: 400, color };
    markdown_in(shaper, Ctx { look, reply: false }, docs, width, base)
}

pub fn answer_at<S: Shaper>(shaper: &mut S, look: &Look, docs: &[Doc], width: f32) -> (Laid<S::Glyphs>, (f32, f32)) {
    let base = Inherit { size: PROSE_SIZE, line_height: PROSE_LINE, weight: 400, color: look.text };
    markdown_in(shaper, Ctx { look, reply: true }, docs, width, base)
}

fn markdown_in<S: Shaper>(shaper: &mut S, cx: Ctx, docs: &[Doc], width: f32, base: Inherit) -> (Laid<S::Glyphs>, (f32, f32)) {
    let mut all: Vec<Block> = docs.iter().flat_map(|d| d.blocks.iter().cloned()).collect();
    if cx.reply {
        super::citations::prepare(&mut all, false);
    }
    let kids = blocks_in(shaper, &cx, &all, width, base, "", false);
    markdown_of(kids, all.first(), all.last(), width)
}

/// The Markdown's blocks, laid out, one under the other: `markdown_at`'s end.
fn markdown_of<G>(mut kids: Vec<Flowed<G>>, first: Option<&Block>, last: Option<&Block>, width: f32) -> (Laid<G>, (f32, f32)) {
    let margins = (kids.first().map_or(0., |k| k.mt), kids.last().map_or(0., |k| k.mb));
    if let Some(first) = kids.first_mut() {
        first.mt = 0.;
    }
    if let Some(last) = kids.last_mut() {
        last.mb = 0.;
    }
    let f = flow(kids, true, true);
    let inner = |b: Option<&Block>, top: bool| match b {
        Some(Block::List(list)) => list_inner(list, top),
        // The native list's (marked): the footnotes' list keeps its own margin under the
        // section, which is the answer's last child.
        Some(Block::Footnotes(notes)) if !top => {
            let list = super::markdown::List { ordered: true, start: 1, items: notes.iter().map(|n| super::markdown::Item { task: None, blocks: n.blocks.clone() }).collect() };
            LIST_MARGIN_BOTTOM.max(list_inner(&list, false))
        }
        _ => 0.,
    };
    let escape = (inner(first, true), inner(last, false));
    (Laid { width, height: f.height, texts: f.texts, decos: f.decos, boxes: f.boxes, bubble: None, margins }, escape)
}

/// An answer being written, as it was laid out the last time (`markdown_streaming`): the
/// blocks of all its streaming blocks but the last two, which text written after them no
/// longer changes, and what they were laid out from and for.
#[derive(Clone, Debug)]
pub struct Streamed<G> {
    /// The look (its stamp, its narrow column), the width, the size, the line height, the colour.
    made_for: (u64, bool, f32, f32, f32, Hsla),
    /// The answer's text up to where its next to last streaming block began.
    head: String,
    /// The first and the last of the blocks kept: what escapes the answer at its ends.
    first: Option<Block>,
    last: Option<Block>,
    kids: Vec<Flowed<G>>,
}

/// `markdown_at` of an answer being written (`parse_streaming` of its text), from what the
/// last time left: text only grows at its end while it streams, and a scan of it begun where
/// a streaming block begins reads as one begun at its start (`streaming_cuts`, blocks.rs), so
/// the blocks before the next to last streaming block are neither read nor laid out again;
/// only copied, to be placed. Read and laid out whole each time, an answer cost the more to
/// write the longer it was: 0.11 ms a frame at its first words, 1.78 ms at 17,000 characters
/// (2026-11-13, ten chats writing in the Panoramica). Anything else than text grown (a text
/// replaced, a long one sliding, another width or look) is laid out whole.
pub fn markdown_streaming<S: Shaper>(shaper: &mut S, look: &Look, stamp: u64, text: &str, kept: &mut Option<Streamed<S::Glyphs>>, width: f32, size: f32, line_height: f32, color: Hsla) -> (Laid<S::Glyphs>, (f32, f32)) {
    let base = Inherit { size, line_height, weight: 400, color };
    let cx = Ctx { look, reply: false };
    let made_for = (stamp, look.narrow, width, size, line_height, color);
    if kept.as_ref().is_some_and(|k| k.made_for != made_for || !text.starts_with(k.head.as_str())) {
        *kept = None;
    }
    let from = kept.as_ref().map_or(0, |k| k.head.len());
    let tail = &text[from..];
    let blocks = super::streaming::streaming_blocks(tail);
    let last = blocks.len().saturating_sub(1);
    // The streaming blocks no text written after changes: all but the last two (the last
    // grows, and what it grows into can still join the one before: "-", then "- item").
    let settle = blocks.len().saturating_sub(2);
    let mut index = kept.as_ref().map_or(0, |k| k.kids.len());
    let mut first = kept.as_ref().and_then(|k| k.first.clone());
    let mut end = kept.as_ref().and_then(|k| k.last.clone());
    let mut fresh: Vec<Flowed<S::Glyphs>> = Vec::new();
    // Where the settled ones end: in the text, in the blocks laid out, and their ends.
    let mut settled: Option<(usize, usize, Option<Block>, Option<Block>)> = None;
    let mut pos = 0;
    for (i, block) in blocks.iter().enumerate() {
        // A block is lines of the text: it starts where it is found from the end of the last.
        let at = tail[pos..].find(block.text.as_str()).map_or(pos, |found| pos + found);
        pos = at + block.text.len();
        if settle > 0 && i == settle {
            settled = Some((at, fresh.len(), first.clone(), end.clone()));
        }
        let doc = match &block.open_fence {
            Some(code) if i == last => Doc { blocks: vec![Block::Code { lang: None, text: code.clone() }] },
            _ => parse(&block.text),
        };
        // As `blocks_in` lays out a list that is not its parent's last: each by its number
        // among all the answer's blocks, the first paragraph without its top margin.
        for b in &doc.blocks {
            let mut f = block_box(shaper, &cx, b, width, base, &index.to_string(), false);
            if index == 0 && matches!(b, Block::Paragraph(_)) {
                f.mt = 0.;
            }
            fresh.push(f);
            index += 1;
        }
        if first.is_none() {
            first = doc.blocks.first().cloned();
        }
        if let Some(b) = doc.blocks.last() {
            end = Some(b.clone());
        }
    }
    if let Some((upto, count, first, last)) = settled {
        let k = kept.get_or_insert_with(|| Streamed { made_for, head: String::new(), first: None, last: None, kids: Vec::new() });
        k.head.push_str(&tail[..upto]);
        k.kids.extend(fresh.drain(..count));
        k.first = first;
        k.last = last;
    }
    let mut kids = kept.as_ref().map_or_else(Vec::new, |k| k.kids.clone());
    kids.extend(fresh);
    markdown_of(kids, first.as_ref(), end.as_ref(), width)
}

/// A block's margins as its flow sees them: its own, with what collapses through it.
fn block_margins(block: &Block, first: bool, last: bool) -> (f32, f32) {
    match block {
        Block::Paragraph(_) => (0., if last { 0. } else { P_MARGIN }),
        Block::Plain(_) | Block::Table(_) => (0., 0.),
        Block::Picture { .. } => (10., if last { 0. } else { P_MARGIN }),
        Block::Heading(level, _) => {
            let (_, _, _, mt, mb) = HEADINGS[(*level as usize).clamp(1, 6) - 1];
            (mt, mb)
        }
        Block::Code { .. } => (PRE_MARGIN_TOP, PRE_MARGIN_BOTTOM),
        Block::Quote(_) => (QUOTE_MARGIN, QUOTE_MARGIN),
        Block::Rule => (RULE_MARGIN, RULE_MARGIN),
        Block::Footnotes(notes) => {
            let list = super::markdown::List { ordered: true, start: 1, items: notes.iter().map(|n| super::markdown::Item { task: None, blocks: n.blocks.clone() }).collect() };
            (HEADINGS[1].3, LIST_MARGIN_BOTTOM.max(list_inner(&list, false)))
        }
        Block::List(list) => {
            let _ = first;
            (LIST_MARGIN_TOP.max(list_inner(list, true)), LIST_MARGIN_BOTTOM.max(list_inner(list, false)))
        }
    }
}

/// What a list's first item gives its top, or its last item its bottom.
fn list_inner(list: &super::markdown::List, top: bool) -> f32 {
    let item = if top { list.items.first() } else { list.items.last() };
    let Some(item) = item else { return 0. };
    let n = item.blocks.len();
    let child = if top { item.blocks.first() } else { item.blocks.last() };
    let m = child.map_or(0., |b| {
        let (mt, mb) = block_margins(b, top, !top || n == 1);
        // The first paragraph of an item starts at its top (`blocks_in`).
        if top { if matches!(b, Block::Paragraph(_)) { 0. } else { mt } } else { mb }
    });
    ITEM_MARGIN.max(m)
}
// ── end of the work log's additions ──

/// A person's message: its bubble at the right of a row `row` wide.
pub fn user<S: Shaper>(shaper: &mut S, look: &Look, text: &str, row: f32) -> Laid<S::Glyphs> {
    user_with(shaper, look, text, row, &[])
}

/// `.chat-mention`: an attached chat is at most 460 px wide and never wider than the message's
/// text (`max-width: min(100%, 460px)`), its title 5 px after its mark (`gap`), what follows
/// 6 px after it (`margin-right`).
pub const MENTION_MAX: f32 = 460.;
pub const MENTION_GAP: f32 = 5.;
pub const MENTION_AFTER: f32 = 6.;
/// `.user-text.is-clamped`'s mask: its last 44 px dissolve to 0.18 of themselves.
const USER_FADE: f32 = 44.;
const USER_FADE_END: f32 = 0.18;

/// The native list's (marked): a person's message whose text starts with the chats attached to
/// it (`ChatMention`), inline boxes of these widths (a mark, the gap and a title each), each
/// an `ATOM` before the text. They wrap as the words do, each on the line it fits on, and one
/// wider than the text is as wide as the text; the caller draws them where `mention_boxes`
/// finds them.
pub fn user_with<S: Shaper>(shaper: &mut S, look: &Look, text: &str, row: f32, atoms: &[f32]) -> Laid<S::Glyphs> {
    let max = (row * 0.85).min(720.);
    let inset = USER_PAD_X + USER_BORDER;
    let base = Inherit { size: if look.narrow { super::style::USER_NARROW_SIZE } else { PROSE_SIZE }, line_height: USER_LINE, weight: 400, color: look.user_text };
    let mut inline = Inline::default();
    // A run each: a run is one item, which takes one width (in one run they were one box of
    // the first's width, the chats drawn over each other and the text under the second).
    for _ in atoms {
        inline.text.push(super::markdown::ATOM);
        inline.runs.push(super::markdown::Run { len: super::markdown::ATOM.len_utf8(), mark: Mark { atom: true, ..Mark::default() } });
    }
    if !text.is_empty() {
        inline.text.push_str(text);
        inline.runs.push(super::markdown::Run { len: text.len(), mark: Mark::default() });
    }
    // A chat's box at the width its text has: `None`, unbounded, for max-content.
    let lay = |shaper: &mut S, width: Option<f32>| {
        let (styles, map) = run_styles(&inline, base, look);
        let block = BlockText { strut: SANS, size: base.size, line_height: base.line_height, tracking: TRACKING, wrap: Wrap::PreWrap, align: TextAlign::Left, scale: shaper.scale() };
        let mut items = itemize(shaper, &inline, &styles, &map, &block);
        let mut widths = atoms.iter();
        for item in items.iter_mut().filter(|i| i.atom.is_some()) {
            if let Some(w) = widths.next() {
                // A maximum that is a share of a width not known yet is none (CSS Sizing 3,
                // 5.2.1): the bubble shrinks to the chats as wide as their titles, and then
                // each is cut to its text's width and to 460 px.
                let own = width.map_or(*w, |inner| w.min(inner).min(MENTION_MAX));
                item.atom = Some(own.max(0.) + MENTION_AFTER);
                // As tall as its line and set on its bottom (`vertical-align: bottom`): the
                // line keeps its 26 px (a checkbox's box made one of 16 px type taller).
                item.atom_above = 0.;
            }
        }
        let strut = shaper.strut(SANS, base.size);
        let mut p = lay_out(&inline.text, styles, items, &block, width, strut);
        p.base = Some(style_of(Mark::default(), base, look));
        p
    };
    let unbounded = lay(shaper, None);
    // Shrink to fit: the text's max-content, in Chromium's units (1/64 px).
    let inner = (unbounded.max_width.min(max - 2. * inset) * 64.).ceil() / 64.;
    let para = lay(shaper, Some(inner));
    let clamped = para.lines.len() > USER_MAX_LINES;
    let shown = if clamped { USER_CLAMPED } else { para.height };
    let width = inner + 2. * inset;
    let height = shown + USER_BORDER * 2. + USER_PAD_Y + if clamped { 0. } else { USER_PAD_Y };
    let x = row - width;
    let bubble = Rect { x, y: 0., w: width, h: height };
    let clip = Rect { x: x + inset, y: USER_BORDER + USER_PAD_Y, w: inner, h: shown };
    Laid {
        width: row,
        height,
        texts: vec![TextBox { x: x + inset, y: USER_BORDER + USER_PAD_Y, width: inner, para, role: Role::User, tag: "div", path: String::new(), clip: Some(clip) }],
        decos: vec![Deco::Surface { rect: bubble, bubble: true }],
        boxes: vec![
            BlockBox {
                role: "user-message",
                rect: bubble,
                parent: None,
                text: None,
                marker: None,
                look: BoxLook { fill: ground(&look.bubble), border: [USER_BORDER; 4], border_color: Some(look.bubble_edge), radius: look.bubble_radius, pad: [USER_PAD_Y, USER_PAD_X, if clamped { 0. } else { USER_PAD_Y }, USER_PAD_X], ..text_look(base) },
            },
            BlockBox { role: "user-text", rect: clip, parent: Some(0), text: Some(0), marker: None, look: BoxLook { pre: true, ..text_look(base) } },
        ],
        bubble: Some(bubble),
        margins: (0., 0.),
    }
}

/// How much of itself a line of a person's message shows: 1, but in a message cut at its
/// fourth line (`.user-text.is-clamped`), whose last 44 px dissolve towards the bubble's edge
/// (a mask on the page; here each line at what the mask has at its middle).
pub fn user_fade<G>(t: &TextBox<G>, line: &super::text::Line) -> f32 {
    let Some(clip) = t.clip.filter(|c| t.role == Role::User && c.h + 0.5 < t.para.height) else { return 1. };
    let y = t.y + line.top + line.height / 2. - clip.y;
    1. - ((y - (clip.h - USER_FADE)) / USER_FADE).clamp(0., 1.) * (1. - USER_FADE_END)
}

/// An attached chat's place in a person's message (`.chat-mention`): where its atom came to
/// lie, on whichever line that is.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MentionBox {
    /// Its box on its line, without the margin after it: what answers the pointer, as far as
    /// the bubble shows it.
    pub rect: Rect,
    /// Its mark: 1em, centred on the line.
    pub icon: Rect,
    /// Its title's place, the gap after the mark, and what shows of it: the rest of the box
    /// (`min-width: 0; overflow: hidden`).
    pub title: Rect,
    /// What `user_fade` has for its line.
    pub fade: f32,
}

/// The chats attached to a person's message (`user_with`'s text), in their order: each where
/// its atom is, None for one the bubble does not show (under the line it is cut at).
pub fn mention_boxes<G>(t: &TextBox<G>, em: f32) -> Vec<Option<MentionBox>> {
    let mut out = Vec::new();
    for line in &t.para.lines {
        for frag in line.frags.iter().filter(|f| t.para.items[f.item].atom.is_some()) {
            let (x, y) = (t.x + line.x + frag.x, t.y + line.top);
            let w = (frag.width - MENTION_AFTER).max(0.);
            // The text's box cuts what is under it (`.user-text { overflow: hidden }`).
            let h = t.clip.map_or(line.height, |c| (c.y + c.h - y).min(line.height));
            if h <= 0. {
                out.push(None);
                continue;
            }
            let lead = (em + MENTION_GAP).min(w);
            out.push(Some(MentionBox {
                rect: Rect { x, y, w, h },
                icon: Rect { x, y: y + (line.height - em) / 2., w: em, h: em },
                title: Rect { x: x + lead, y, w: w - lead, h },
                fade: user_fade(t, line),
            }));
        }
    }
    out
}

/// `text-overflow: ellipsis` on a label of one line wider than `room`: the byte its text is cut
/// at and how wide what stays is, the last character that fits whole with the ellipsis (`dots`
/// wide) after it. None when the label fits.
pub fn ellipsis_cut<G>(p: &Paragraph<G>, room: f32, dots: f32) -> Option<(usize, f32)> {
    if p.max_width <= room + 0.01 {
        return None;
    }
    let line = p.lines.first()?;
    let mut cut = (line.range.start, 0.);
    'line: for frag in &line.frags {
        let item = &p.items[frag.item];
        // A right to left piece reads from its other end: cut before it.
        if item.level % 2 == 1 {
            break;
        }
        let from = item.x(frag.range.start);
        for (offset, cluster) in p.text[frag.range.clone()].grapheme_indices(true) {
            let end = frag.range.start + offset + cluster.len();
            let x = frag.x + item.x(end) - from;
            if x + dots > room + 0.01 {
                break 'line;
            }
            cut = (end, x);
        }
    }
    Some(cut)
}

/// The text a copy of `[from, to)` holds, positions being (text box, byte): the text of
/// what is selected, with what Chromium puts between blocks: a newline after a block, an
/// empty line after a paragraph, a tab between cells and a newline after a row; nothing
/// for markers and checkboxes.
pub fn copy_text<G>(texts: &[TextBox<G>], from: (usize, usize), to: (usize, usize)) -> String {
    let mut out = String::new();
    let mut pending: Option<&'static str> = None;
    for (i, t) in texts.iter().enumerate() {
        if i < from.0 || i > to.0 || t.role == Role::Marker {
            continue;
        }
        let start = if i == from.0 { from.1 } else { 0 };
        let end = if i == to.0 { to.1 } else { t.para.text.len() };
        if start >= end && !(i > from.0 && i < to.0) {
            if i == from.0 {
                pending = Some(separator(t.role));
            }
            continue;
        }
        let piece: String = t.para.text[start.min(end)..end].chars().filter(|&c| c != super::markdown::ATOM).collect();
        if let Some(sep) = pending.take()
            && !out.is_empty()
        {
            match sep {
                "\n" if out.ends_with('\n') => {}
                "\n\n" if out.ends_with("\n\n") => {}
                "\n\n" if out.ends_with('\n') => out.push('\n'),
                s => out.push_str(s),
            }
        }
        out.push_str(&piece);
        pending = Some(separator(t.role));
    }
    out
}

fn separator(role: Role) -> &'static str {
    match role {
        Role::Paragraph => "\n\n",
        Role::Cell { last: false } => "\t",
        _ => "\n",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kit::Mode;
    use crate::kit::style::StyleDoc;
    use crate::timeline::markdown::parse;
    use crate::timeline::text::tests::Fixed;

    #[test]
    fn sources_in_replies_match_the_web_for_complete_and_streaming_markdown() {
        let look = Look::new(Mode::Dark, StyleDoc::flat(), None);
        let cases: Vec<serde_json::Value> = serde_json::from_str(include_str!("fixtures/citations.json")).unwrap();
        for case in cases {
            let text = case["text"].as_str().unwrap();
            for docs in [vec![parse(text)], crate::timeline::markdown::parse_streaming(text)] {
                let (laid, _) = answer_at(&mut Fixed, &look, &docs, 248.);
                let tips: Vec<_> = laid.texts.iter().flat_map(|t| &t.para.reply_links).filter_map(|l| l.source.as_deref()).collect();
                assert_eq!(serde_json::json!(tips), case["tips"], "{}", case["case"]);
                let (plain, _) = markdown_at(&mut Fixed, &look, &docs, 248., 18., 30., look.text);
                assert!(plain.texts.iter().all(|t| t.para.reply_links.is_empty()));
            }
        }
    }

    #[test]
    fn grouped_sources_keep_their_own_targets_and_wrap_without_changing_the_selection() {
        let look = Look::new(Mode::Light, StyleDoc::flat(), None);
        let doc = parse("Testo. [W3C](https://www.w3.org/ \"Fonte\") [**MDN**](https://developer.mozilla.org/ \"Source\")");
        for width in [65., 132., 260.] {
            let (laid, _) = answer_at(&mut Fixed, &look, std::slice::from_ref(&doc), width);
            let p = &laid.texts[0].para;
            assert_eq!(p.links, vec!["https://www.w3.org/", "https://developer.mozilla.org/"]);
            assert_eq!(p.items.iter().filter_map(|i| i.link_icon).collect::<Vec<_>>(), vec!["citationQuote"]);
            assert_eq!(copy_text(&laid.texts, (0, 0), (0, p.text.len())), "Testo. W3C MDN");
            assert!(p.max_width <= width);
            if width >= 132. {
                assert!(p.lines.iter().any(|line| p.text[line.range.clone()].contains("W3C MDN")));
            }
        }
    }

    #[test]
    fn long_captions_keep_their_full_label_and_locations_stay_part_of_the_file() {
        let look = Look::new(Mode::Dark, StyleDoc::flat(), None);
        let text = "Decorative Images — Web Accessibility Initiative";
        let doc = parse(&format!("[{text}](https://www.w3.org/ \"Source\") [Apri **qui**](https://www.w3.org/) `README.md:24:7`"));
        let (laid, _) = answer_at(&mut Fixed, &look, &[doc], 380.);
        let p = &laid.texts[0].para;
        assert_eq!(&p.text[p.reply_links[0].label.clone()], text);
        assert!(p.items[0].width() <= 9.75 * 13.);
        let arrow = p.items.iter().find(|i| i.link_icon == Some("cxArrowUpRight")).unwrap();
        assert_eq!(&p.text[arrow.range.clone()], "qui");
        assert_eq!(arrow.leading(arrow.range.start), 0.);
        assert_eq!(arrow.trailing(arrow.range.end), 19.);
        let location = p.items.iter().find(|i| p.styles[i.style].mark.location).unwrap();
        assert_eq!(&p.text[location.range.clone()], ":24:7");
        assert_eq!(p.styles[location.style].color, look.muted);
        assert_eq!(p.links[2], "README.md:24:7");
        assert_eq!(copy_text(&laid.texts, (0, 0), (0, p.text.len())), format!("{text} Apri qui README.md:24:7"));
    }

    #[test]
    fn one_link_icon_per_target_and_none_in_the_clipboard() {
        let look = Look::new(Mode::Dark, StyleDoc::flat(), None);
        let doc = parse("[Fonte **W3C**](https://www.w3.org/) e [manuale](doc.md) in `src/lib.rs`");
        let (laid, _) = answer_at(&mut Fixed, &look, &[doc], 104.);
        let p = &laid.texts[0].para;
        let icons: Vec<_> = p.items.iter().filter_map(|i| i.link_icon).collect();
        assert_eq!(icons, vec!["citationQuote", "file", "file"]);
        assert_eq!(p.links, vec!["https://www.w3.org/", "doc.md", "src/lib.rs"]);
        assert_eq!(p.lines[0].frags[0].x, 27.);
        assert_eq!(copy_text(&laid.texts, (0, 0), (0, p.text.len())), "Fonte W3C e manuale in src/lib.rs");
    }

    fn laid(md: &str) -> Laid<()> {
        let look = Look::new(Mode::Dark, StyleDoc::flat(), None);
        assistant(&mut Fixed, &look, &[parse(md)], 688.)
    }

    #[test]
    fn an_answer_being_written_is_laid_out_from_its_end_as_it_is_whole() {
        let look = Look::new(Mode::Dark, StyleDoc::flat(), None);
        let mut text = String::new();
        for i in 0..5 {
            text.push_str(&format!(
                "## Parte {i}\n\nUna riga di **prosa** e `codice`, lunga quanto basta perché vada a capo più di una volta nella colonna, così.\nE un'altra.\n\n- uno\n- due\n  - tre\n\n1. a\n\n2. b\n\n```rust\nfn f() {{}}\n\n```\n\n> citato\n> ancora\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n[rif]: https://example.com\n\nTesto con [un rimando][rif], è così.\n\n"
            ));
        }
        let whole = |text: &str, stamp_width: f32| format!("{:?}", markdown_at(&mut Fixed, &look, &crate::timeline::markdown::parse_streaming(text), stamp_width, 18., 30., look.text));
        let mut kept = None;
        let mut end = 0;
        while end < text.len() {
            end = (end + 5).min(text.len());
            while !text.is_char_boundary(end) {
                end += 1;
            }
            let prefix = &text[..end];
            let got = markdown_streaming(&mut Fixed, &look, 1, prefix, &mut kept, 420., 18., 30., look.text);
            assert_eq!(format!("{got:?}"), whole(prefix, 420.), "at {end}");
        }
        // Most of it was neither read nor laid out again: kept, up to its next to last block.
        let k = kept.as_ref().expect("blocks kept");
        assert!(k.head.len() > text.len() * 9 / 10 && k.kids.len() > 30, "{} of {} bytes, {} blocks", k.head.len(), text.len(), k.kids.len());
        // Another width, another look, a text that is not the one before grown: whole again.
        let got = markdown_streaming(&mut Fixed, &look, 1, &text, &mut kept, 300., 18., 30., look.text);
        assert_eq!(format!("{got:?}"), whole(&text, 300.));
        let got = markdown_streaming(&mut Fixed, &look, 2, &text, &mut kept, 300., 18., 30., look.text);
        assert_eq!(format!("{got:?}"), whole(&text, 300.));
        let slid = &text[40..];
        let got = markdown_streaming(&mut Fixed, &look, 2, slid, &mut kept, 300., 18., 30., look.text);
        assert_eq!(format!("{got:?}"), whole(slid, 300.));
        let other = "Tutt'altro.\n\nE poi.\n\nE ancora.\n\nFine.";
        let got = markdown_streaming(&mut Fixed, &look, 2, other, &mut kept, 300., 18., 30., look.text);
        assert_eq!(format!("{got:?}"), whole(other, 300.));
        // A fence left open, and one line that joins the block before once it is whole.
        let mut kept = None;
        for text in ["Uno.\n\nDue.\n\nTre.\n\n-", "Uno.\n\nDue.\n\nTre.\n\n- voce", "Uno.\n\nDue.\n\nTre.\n\n- voce\n\n```\ncodice", "Uno.\n\nDue.\n\nTre.\n\n- voce\n\n```\ncodice\n```\n\nFine."] {
            let got = markdown_streaming(&mut Fixed, &look, 1, text, &mut kept, 420., 18., 30., look.text);
            assert_eq!(format!("{got:?}"), whole(text, 420.), "{text:?}");
        }
    }

    #[test]
    fn copy_as_the_web_copies() {
        let cases = [
            ("# Title\n\nA paragraph.\n\nAnother.", "Title\nA paragraph.\n\nAnother."),
            ("- one\n- two\n  - nested\n\nafter", "one\ntwo\nnested\nafter"),
            ("1. a\n\n2. b", "a\n\nb"),
            ("- [x] done\n- [ ] todo", " done\n todo"),
            ("| a | b |\n| - | - |\n| 1 | 2 |\n\nafter", "a\tb\n1\t2\nafter"),
            ("text:\n\n```\ncode\nmore\n```\n\n```\nnext\n```", "text:\n\ncode\nmore\nnext\n"),
            ("> quoted\n>\n> > nested\n\n---\n\nafter", "quoted\n\nnested\n\nafter"),
        ];
        for (md, want) in cases {
            let l = laid(md);
            let last = l.texts.len() - 1;
            let got = copy_text(&l.texts, (0, 0), (last, l.texts[last].para.text.len()));
            assert_eq!(got, want, "{md:?}");
        }
    }

    #[test]
    fn attached_chats_each_take_their_own_width() {
        let look = Look::new(Mode::Dark, StyleDoc::flat(), None);
        let l = user_with(&mut Fixed, &look, "ciao", 688., &[40., 70.]);
        let line = &l.texts[0].para.lines[0];
        // Two boxes one after the other, 6 px after each, then the text after both.
        assert_eq!(line.frags.iter().map(|f| (f.x, f.width)).take(2).collect::<Vec<_>>(), [(0., 46.), (46., 76.)]);
        assert_eq!(line.frags[2].x, 122.);
        let t = &l.texts[0];
        let boxes: Vec<Rect> = mention_boxes(t, 18.).into_iter().map(|m| m.expect("shown").rect).collect();
        assert_eq!(boxes, [Rect { x: t.x, y: t.y, w: 40., h: 26. }, Rect { x: t.x + 46., y: t.y, w: 70., h: 26. }]);
        // The message copies without them.
        let got = copy_text(&l.texts, (0, 0), (0, l.texts[0].para.text.len()));
        assert_eq!(got, "ciao");
    }

    /// The pieces of each line: (x, width, whether a chat's box).
    fn pieces(t: &TextBox<()>) -> Vec<Vec<(f32, f32, bool)>> {
        t.para.lines.iter().map(|l| l.frags.iter().map(|f| (f.x, f.width, t.para.items[f.item].atom.is_some())).collect()).collect()
    }

    #[test]
    fn attached_chats_wrap_onto_the_lines_they_fit_on() {
        let look = Look::new(Mode::Dark, StyleDoc::flat(), None);
        // A row of 688: a bubble of at most 584.8, its text of at most 550.8. Two chats of 300
        // and 320 do not share a line (2026-12-06: the second was drawn on the first's line,
        // past the bubble's edge, and its room left empty on the second).
        let l = user_with(&mut Fixed, &look, "ciao a tutti", 688., &[300., 320.]);
        let t = &l.texts[0];
        let bubble = l.bubble.expect("a bubble");
        let boxes: Vec<MentionBox> = mention_boxes(t, 18.).into_iter().map(|m| m.expect("shown")).collect();
        assert_eq!(boxes.iter().map(|m| m.rect).collect::<Vec<_>>(), [Rect { x: t.x, y: t.y, w: 300., h: 26. }, Rect { x: t.x, y: t.y + 26., w: 320., h: 26. }]);
        for m in &boxes {
            // The mark at the box's start, centred on its line; the title after 5 px, to the
            // box's end; all of it inside the bubble's text.
            assert_eq!(m.icon, Rect { x: m.rect.x, y: m.rect.y + 4., w: 18., h: 18. });
            assert_eq!(m.title, Rect { x: m.rect.x + 23., y: m.rect.y, w: m.rect.w - 23., h: 26. });
            assert!(m.rect.x >= t.x && m.rect.x + m.rect.w <= t.x + t.width, "{m:?} in {}..{}", t.x, t.x + t.width);
            assert!(m.rect.x + m.rect.w <= bubble.x + bubble.w - 17.);
            assert_eq!(m.fade, 1.);
        }
        // The first line holds the first chat alone; the text goes on from the second's end,
        // 6 px after it, with no room kept for a chat that is not there.
        let lines = pieces(t);
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0], [(0., 306., true)]);
        assert_eq!(lines[1][0], (0., 326., true));
        assert_eq!((lines[1][1].0, lines[1][1].2), (326., false));
        assert_eq!(t.para.text[t.para.lines[1].range.clone()].trim_start_matches(crate::timeline::markdown::ATOM), "ciao a tutti");
    }

    #[test]
    fn three_attached_chats_fill_lines_as_words_do() {
        let look = Look::new(Mode::Dark, StyleDoc::flat(), None);
        // Two of 200 share the first line (412 of 550.8); the third opens the second, and the
        // text follows it there.
        let l = user_with(&mut Fixed, &look, "e poi il testo", 688., &[200., 200., 200.]);
        let t = &l.texts[0];
        let at: Vec<(f32, f32)> = mention_boxes(t, 18.).into_iter().map(|m| m.expect("shown").rect).map(|r| (r.x - t.x, r.y - t.y)).collect();
        assert_eq!(at, [(0., 0.), (206., 0.), (0., 26.)]);
        let lines = pieces(t);
        assert_eq!(lines[0], [(0., 206., true), (206., 206., true)]);
        assert_eq!((lines[1][0], lines[1][1].0), ((0., 206., true), 206.));
        // A word too long for what the chat leaves of its line goes to the next, whole.
        let l = user_with(&mut Fixed, &look, &"a".repeat(40), 688., &[200.]);
        let t = &l.texts[0];
        let lines = pieces(t);
        assert_eq!(lines[0], [(0., 206., true)]);
        assert_eq!((lines[1][0].0, lines[1][0].2), (0., false));
        // Chats alone: the bubble is as wide as they are, each with its 6 px after it.
        let l = user_with(&mut Fixed, &look, "", 688., &[40., 70.]);
        assert_eq!(l.texts[0].width, 122.);
        assert_eq!(l.height, 26. + 2. + 18.);
    }

    #[test]
    fn a_long_attached_chat_is_as_wide_as_the_bubble_lets_it() {
        let look = Look::new(Mode::Dark, StyleDoc::flat(), None);
        // A narrow row: 300 leaves the bubble 255 and its text 221. A chat of 500 is 221 wide
        // (`max-width: 100%`), its title cut to what the mark leaves, and the text under it.
        let l = user_with(&mut Fixed, &look, "ciao", 300., &[500.]);
        let t = &l.texts[0];
        let bubble = l.bubble.expect("a bubble");
        assert_eq!((bubble.x, bubble.w, t.width), (45., 255., 221.));
        let m = mention_boxes(t, 18.)[0].expect("shown");
        assert_eq!(m.rect, Rect { x: t.x, y: t.y, w: 221., h: 26. });
        assert_eq!(m.title, Rect { x: t.x + 23., y: t.y, w: 198., h: 26. });
        assert_eq!(m.rect.x + m.rect.w, bubble.x + bubble.w - 17.);
        let lines = pieces(t);
        assert_eq!(lines[0], [(0., 227., true)]);
        assert_eq!((lines[1][0].0, lines[1][0].2), (0., false));
        assert_eq!(l.height, 2. * 26. + 2. + 18.);
        // With room: 460 at most (`.chat-mention`), in a bubble that shrank to its title whole
        // (a maximum in per cent counts for nothing while the width is being found).
        let l = user_with(&mut Fixed, &look, "", 1000., &[600.]);
        let t = &l.texts[0];
        assert_eq!(t.width, 606.);
        assert_eq!(mention_boxes(t, 18.)[0].expect("shown").rect, Rect { x: t.x, y: t.y, w: 460., h: 26. });
        // A row with no room for a mark still lays out, its box inside the text's.
        let l = user_with(&mut Fixed, &look, "ciao", 40., &[500.]);
        let t = &l.texts[0];
        let m = mention_boxes(t, 18.)[0].expect("shown");
        assert!(m.rect.w >= 0. && m.rect.w <= t.width.max(0.) && m.title.w >= 0., "{m:?}");
    }

    #[test]
    fn a_bubble_with_wrapped_chats_keeps_its_height_and_padding() {
        let look = Look::new(Mode::Dark, StyleDoc::flat(), None);
        // Two chats on a line each, then two lines of text: four lines of 26, whole, 9 px
        // above and under them inside the 1 px edge.
        let words = "parola ".repeat(12);
        let l = user_with(&mut Fixed, &look, words.trim_end(), 688., &[400., 400.]);
        let t = &l.texts[0];
        let bubble = l.bubble.expect("a bubble");
        assert_eq!(t.para.lines.iter().map(|l| (l.top, l.height)).collect::<Vec<_>>(), [(0., 26.), (26., 26.), (52., 26.), (78., 26.)]);
        assert_eq!((l.height, bubble.h), (4. * 26. + 2. + 18., 4. * 26. + 2. + 18.));
        let clip = t.clip.expect("its text's box");
        assert_eq!((clip.y - bubble.y, clip.h), (10., 104.));
        assert_eq!(bubble.y + bubble.h - (clip.y + clip.h), 10.);
        assert!(mention_boxes(t, 18.).iter().all(|m| m.is_some_and(|m| m.fade == 1. && m.rect.h == 26.)));
        assert!(t.para.lines.iter().all(|line| user_fade(t, line) == 1.));
        // A fifth line: cut at 99 px with nothing under it (`.user-text.is-clamped`), the last
        // lines dissolving. Five chats on a line each: the fourth is cut with its line, the
        // fifth is not there.
        let l = user_with(&mut Fixed, &look, "", 688., &[400.; 5]);
        let t = &l.texts[0];
        let bubble = l.bubble.expect("a bubble");
        let clip = t.clip.expect("its text's box");
        assert_eq!((l.height, clip.h, bubble.y + bubble.h - (clip.y + clip.h)), (99. + 2. + 9., 99., 1.));
        let boxes = mention_boxes(t, 18.);
        assert_eq!(boxes.len(), 5);
        assert_eq!(boxes.iter().map(|m| m.map(|m| (m.rect.y - t.y, m.rect.h, m.title.h))).collect::<Vec<_>>(), [Some((0., 26., 26.)), Some((26., 26., 26.)), Some((52., 26., 26.)), Some((78., 21., 21.)), None]);
        let fades: Vec<f32> = boxes.iter().flatten().map(|m| m.fade).collect();
        assert_eq!(fades[..2], [1., 1.]);
        // The mask at each line's middle: 10 and 36 px into its 44.
        assert!((fades[2] - (1. - 10. / 44. * 0.82)).abs() < 1e-4 && (fades[3] - (1. - 36. / 44. * 0.82)).abs() < 1e-4, "{fades:?}");
        assert_eq!(t.para.lines.iter().map(|line| user_fade(t, line)).collect::<Vec<_>>()[..4], fades[..]);
        // An answer's text never fades.
        let answer = laid("uno

due");
        assert!(answer.texts.iter().all(|t| t.para.lines.iter().all(|line| user_fade(t, line) == 1.)));
    }

    #[test]
    fn a_title_too_long_is_cut_before_its_ellipsis() {
        let look = Look::new(Mode::Dark, StyleDoc::flat(), None);
        // Ten characters of 10 px less the tracking each: 98.24 wide.
        let title = label(&mut Fixed, &look, "abcdefghij", 18., 26., 400, look.mention, false);
        let unit = title.max_width / 10.;
        assert_eq!(ellipsis_cut(&title, title.max_width, unit), None);
        assert_eq!(ellipsis_cut(&title, 200., unit), None);
        // In 60 px with an ellipsis of one character: five characters and the ellipsis.
        let (at, x) = ellipsis_cut(&title, 60., unit).expect("cut");
        assert_eq!(at, 5);
        assert!((x - 5. * unit).abs() < 1e-3 && x + unit <= 60.);
        // A cluster is never split, and no room is no text.
        let accents = label(&mut Fixed, &look, "e\u{301}e\u{301}e\u{301}e\u{301}", 18., 26., 400, look.mention, false);
        let (at, _) = ellipsis_cut(&accents, 25., unit).expect("cut");
        assert_eq!(at, 3);
        assert_eq!(ellipsis_cut(&title, 5., unit), Some((0, 0.)));
    }

    #[test]
    fn margins_collapse() {
        // p (mb 20) then a list (mt 8): 20 between; the list's last item's 5 inside its 20.
        let l = laid("para\n\n- a\n- b\n\nafter");
        let ys: Vec<f32> = l.texts.iter().filter(|t| t.role != Role::Marker).map(|t| t.y).collect();
        assert_eq!(ys, [0., 50., 85., 135.]);
    }

    #[test]
    fn tables_share_their_width_as_the_web_does() {
        let l = laid("| aaaa | bb |\n| - | - |\n| c | d |");
        let xs: Vec<f32> = l.texts.iter().map(|t| t.x).collect();
        // The first column is 26% of 688; the second has the rest.
        assert_eq!(xs[0], 12.);
        assert!((xs[1] - (688. * 0.26 + 0.5 + 12.)).abs() < 0.01);
    }
}
