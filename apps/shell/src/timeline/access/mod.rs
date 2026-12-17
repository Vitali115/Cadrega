//! The native timeline as a screen reader reads it (docs/shell.md, "The timeline:
//! accessibility"), stage 6.4c. With the web timeline VoiceOver reads the chat's page through
//! the graft (accessibility.rs); drawn natively, the timeline answers for itself here.
//!
//! - **A document, not a picture** (this file). Each block of a chat's list (blocks.rs) is read
//!   from what it is, not from what is on screen: an answer's Markdown from its block boxes
//!   (headings with their level, paragraphs and their links, lists and their items, tasks,
//!   quotes, code, tables with their rows and cells, rules), a person's message (its pictures
//!   and files, its text, the attached chats, its actions), the work log's pieces from what the
//!   work log laid out (worklog/out.rs: its texts, its Markdown, and every hit that does
//!   something as a button or a link, with its expanded state), the turn's actions as the page
//!   groups them ("Azioni della risposta"). Every element has an id that is its block's key and
//!   its place in the block (`prose:<item>:0/md.list-item#2`), so it is the same element from
//!   frame to frame and across a page prepended; its frame is in its block (`Node::frame`), so
//!   scrolling moves no element, only the block's place, published once a frame. Text keeps
//!   where each character is (`Lines`), for the reader's ranges.
//! - **Every block of the window, on screen or not**: a reader walking the timeline reaches
//!   rows out of view; moving to one scrolls the list to it (`AXScrollToVisible`), and near the
//!   top the list reads the older page, as the web's virtual list does when Chromium scrolls a
//!   row into view. A block not laid out yet reads as an empty group of its estimated place
//!   until the idle layout reaches it.
//! - **Live** (`Live`): what the web's live regions say, said once: the run's status when it
//!   changes and holds (never its clock, which the page's region repeats twice a second), an
//!   answer once it has settled (never a token), "Copiato" after a copy, "Loading earlier
//!   activity" while the history's edge loads.
//! - `ax.rs`: the elements AppKit reads (an `NSAccessibilityElement` per node, the timeline's
//!   root among the window's children, in the chat's order before the composer), the presses,
//!   scrolls, focus and selection they ask for, and the announcements.
//! - `check.rs`: `--timeline-a11y`, the corpus's chats read through the AX API on this process
//!   and written beside the web's tree (scripts/shell/timeline-a11y/).
//!
//! **Web islands** (islands.rs: a page an agent showed) are grafted where their block is: a
//! block whose island is live reads as that page's own tree (`Kind::Island`, the surface's
//! remote element, its frames the helper's), in document order; one whose page is not live
//! (the web's gate keeps three, and six used) reads as the page's `figure` does, a group named
//! by its title, until it is.
pub mod ax;
pub mod check;

use super::blocks::{Action, Icon, Kind as BlockKind};
use super::feed::Feed;
use super::layout::{Deco, Laid, Rect, TextBox};
use super::native::ChatView;
use super::text::Line;
use super::worklog::{HitKind, Out, Piece, RowState};
use std::collections::HashMap;
use std::ops::Range;
use std::sync::Arc;

/// The timeline's own label, as the page's scroller has it (Transcript.tsx).
pub fn timeline_label() -> &'static str { cadrega_i18n::t("shell.timeline.conversationTimeline") }

/// What an element is: the role Chromium gives the same thing in the web timeline, which
/// decides how AppKit names it (`ax_role`) and what the comparison calls it (`web_role`).
#[derive(Clone, Debug, PartialEq)]
pub enum Kind {
    /// The chat's timeline: the root.
    Timeline,
    /// Text read as it is.
    Text,
    /// A paragraph with links: its text and its links, in order, as its children.
    Paragraph,
    Heading(u8),
    /// A link: its address is `Node::href`.
    Link,
    List,
    ListItem,
    /// A task's box (disabled, as the page's).
    Checkbox(bool),
    Quote,
    /// A code block: its text a child.
    Code,
    Table { rows: usize, cols: usize },
    Row(usize),
    Cell { row: usize, col: usize, header: bool },
    Separator,
    Button,
    /// Elements that belong together under a name: a message's actions, a turn's.
    Group,
    /// A picture: its name.
    Image,
    /// A web island's page, the surface's id (widgets, previews): grafted, not read here.
    Island(String),
    /// A page an agent showed whose island is not live: the page's `figure`, by its title.
    Figure,
    /// A named part of the page (a questionnaire's answers).
    Region,
    /// A `<details>`' summary: pressed, it opens or closes what follows.
    Disclosure,
    /// A questionnaire's answers: questions and what was answered.
    DescriptionList,
    Term,
    Definition,
}

impl Kind {
    /// AppKit's role and subrole for it.
    pub fn ax_role(&self) -> (&'static str, Option<&'static str>) {
        match self {
            Kind::Timeline | Kind::Paragraph | Kind::ListItem | Kind::Quote | Kind::Island(_) | Kind::Figure => ("AXGroup", None),
            Kind::Group => ("AXGroup", None),
            Kind::Text => ("AXStaticText", None),
            Kind::Heading(_) => ("AXHeading", None),
            Kind::Link => ("AXLink", None),
            Kind::List => ("AXList", Some("AXContentList")),
            Kind::Checkbox(_) => ("AXCheckBox", None),
            Kind::Code => ("AXGroup", Some("AXCodeStyleGroup")),
            Kind::Table { .. } => ("AXTable", None),
            Kind::Row(_) => ("AXRow", None),
            Kind::Cell { .. } => ("AXCell", None),
            Kind::Separator => ("AXSplitter", None),
            Kind::Button => ("AXButton", None),
            Kind::Image => ("AXImage", None),
            Kind::Region => ("AXGroup", Some("AXLandmarkRegion")),
            Kind::Disclosure => ("AXDisclosureTriangle", None),
            Kind::DescriptionList => ("AXList", Some("AXDescriptionList")),
            Kind::Term => ("AXGroup", Some("AXTerm")),
            Kind::Definition => ("AXGroup", Some("AXDefinition")),
        }
    }

    /// Chromium's name for the same role (the DevTools protocol's), for the comparison.
    pub fn web_role(&self) -> &'static str {
        match self {
            Kind::Timeline => "generic",
            Kind::Text => "StaticText",
            Kind::Paragraph => "paragraph",
            Kind::Heading(_) => "heading",
            Kind::Link => "link",
            Kind::List => "list",
            Kind::ListItem => "listitem",
            Kind::Checkbox(_) => "checkbox",
            Kind::Quote => "blockquote",
            Kind::Code => "code",
            Kind::Table { .. } => "table",
            Kind::Row(_) => "row",
            Kind::Cell { header: true, .. } => "columnheader",
            Kind::Cell { .. } => "cell",
            Kind::Separator => "separator",
            Kind::Button => "button",
            Kind::Group => "group",
            Kind::Image => "image",
            Kind::Island(_) => "Iframe",
            Kind::Figure => "figure",
            Kind::Region => "region",
            Kind::Disclosure => "DisclosureTriangle",
            Kind::DescriptionList => "DescriptionList",
            Kind::Term => "term",
            Kind::Definition => "definition",
        }
    }

    /// Whether it is text a reader reads by character, word and line.
    pub fn is_text(&self) -> bool {
        matches!(self, Kind::Text | Kind::Heading(_) | Kind::Link)
    }
}

/// What a press on an element does, done by the timeline as the pointer's press does it.
#[derive(Clone, Debug, PartialEq)]
pub enum Press {
    /// A hit of the block's work log (its index in `Out.hits`).
    Hit(usize),
    /// A button a block draws itself (a person's message: copy, fork, an attached chat).
    Button(Action),
    /// A link of the block's text: its address, routed as a click on it.
    Link(String),
    /// A person's picture, in the image viewer: the record, the attachment.
    Picture(String, String),
    /// The button back to the latest.
    Jump,
    /// A person's message that opened a turn: opened in place in its editor ("Edit message").
    Edit(String),
}

/// Where a text's characters are: each line's first character (counted in the node's
/// characters), its box, and the x of each of its characters' start, then its end (in the
/// block's coordinates); and which text box of the block it is, from which byte.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Lines {
    pub lines: Vec<TextLine>,
    pub text_box: usize,
    pub start: usize,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct TextLine {
    pub from: usize,
    pub rect: Rect,
    pub xs: Vec<f32>,
}

/// An element of the document.
#[derive(Clone, Debug, PartialEq)]
pub struct Node {
    /// Its block's key and its place in it: the same element from frame to frame.
    pub id: String,
    pub kind: Kind,
    /// What it is called (a button's words, a heading's or a text's text).
    pub label: String,
    /// Said after a pause (the page's `title`).
    pub help: Option<String>,
    pub expanded: Option<bool>,
    pub disabled: bool,
    pub href: Option<String>,
    /// Its box in its block: x from the rows' left, y from the block's top.
    pub frame: Rect,
    /// A text's characters, where they are.
    pub lines: Option<Arc<Lines>>,
    pub press: Option<Press>,
    /// Its custom actions (`accessibilityCustomActions`): a card's menu's acts, by their words.
    pub actions: Vec<(String, Press)>,
    /// What its «show menu» does (`AXShowMenu`, and ⌃Return or ⇧F10 with the keyboard on it).
    pub menu: Option<Press>,
    pub children: Vec<Node>,
}

impl Node {
    pub fn new(id: impl Into<String>, kind: Kind, label: impl Into<String>, frame: Rect) -> Node {
        Node { id: id.into(), kind, label: label.into(), help: None, expanded: None, disabled: false, href: None, frame, lines: None, press: None, actions: Vec::new(), menu: None, children: Vec::new() }
    }

    fn with_children(mut self, children: Vec<Node>) -> Node {
        if self.frame == Rect::default() {
            self.frame = span(children.iter().map(|c| c.frame));
        }
        self.children = children;
        self
    }

    /// Every node of the subtree, depth first.
    pub fn walk<'a>(&'a self, f: &mut impl FnMut(&'a Node, usize)) {
        fn go<'a>(n: &'a Node, depth: usize, f: &mut impl FnMut(&'a Node, usize)) {
            f(n, depth);
            for c in &n.children {
                go(c, depth + 1, f);
            }
        }
        go(self, 0, f);
    }

    /// As the web's tree is written for the comparison (scripts/shell/timeline-a11y): Chromium's
    /// role names, the name, the states.
    pub fn web_json(&self) -> serde_json::Value {
        self.json(false)
    }

    /// `inline`: inside a paragraph, where Chromium's text runs sit side by side; elsewhere a
    /// text is a block of its own (a `div` or a `p` around it).
    fn json(&self, inline: bool) -> serde_json::Value {
        let mut props = serde_json::Map::new();
        match &self.kind {
            Kind::Heading(level) => _ = props.insert("level".into(), (*level).into()),
            Kind::Checkbox(checked) => _ = props.insert("checked".into(), (if *checked { "true" } else { "false" }).into()),
            _ => {}
        }
        if let Some(e) = self.expanded {
            props.insert("expanded".into(), e.into());
        }
        if self.disabled {
            props.insert("disabled".into(), true.into());
        }
        if let Some(h) = &self.href {
            props.insert("url".into(), h.clone().into());
        }
        let children: Vec<serde_json::Value> = self.children.iter().map(|c| c.json(matches!(self.kind, Kind::Paragraph | Kind::Row(_)))).collect();
        // Chromium's code block is a generic holding a `code` (MarkdownContent's `pre > code`).
        if self.kind == Kind::Code {
            return serde_json::json!({ "role": "generic", "name": "", "props": {}, "children": [{ "role": "code", "name": "", "props": {}, "children": children }] });
        }
        let mut v = serde_json::json!({ "role": self.kind.web_role(), "name": self.label, "props": props, "children": children });
        if let Some(help) = &self.help {
            v["description"] = help.clone().into();
        }
        if self.kind == Kind::Text && !inline {
            return serde_json::json!({ "role": "generic", "name": "", "props": {}, "children": [v] });
        }
        v
    }
}

/// The smallest box around these.
fn span(rects: impl Iterator<Item = Rect>) -> Rect {
    rects.filter(|r| r.w > 0. || r.h > 0.).fold(None, |acc: Option<Rect>, r| {
        Some(acc.map_or(r, |a| {
            let (x, y) = (a.x.min(r.x), a.y.min(r.y));
            Rect { x, y, w: (a.x + a.w).max(r.x + r.w) - x, h: (a.y + a.h).max(r.y + r.h) - y }
        }))
    })
    .unwrap_or_default()
}

fn inside(r: &Rect, x: f32, y: f32) -> bool {
    x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h
}

/// White space as a reader is given it: runs of it one space, none at the ends.
pub fn tidy(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

// ── Text ─────────────────────────────────────────────────────────────────────────────────

/// x of a byte on a line, from the text box's left (view.rs `x_at`, for any shaper).
fn x_of<G>(t: &TextBox<G>, line: &Line, at: usize) -> f32 {
    for frag in &line.frags {
        if at >= frag.range.start && at <= frag.range.end {
            let item = &t.para.items[frag.item];
            let along = item.x(at) - item.x(frag.range.start);
            let x = if item.level % 2 == 1 { frag.x + frag.width - along } else { frag.x + along };
            return line.x + x;
        }
    }
    line.x + if at <= line.range.start { 0. } else { line.frags.last().map_or(0., |f| f.x + f.width) }
}

/// The characters of `range` of a text box, where they are: in the block's coordinates.
fn lines_of<G>(t: &TextBox<G>, index: usize, range: Range<usize>) -> Lines {
    let text = &t.para.text;
    let mut lines = Vec::new();
    let mut count = 0;
    for line in &t.para.lines {
        let (a, b) = (line.range.start.max(range.start), line.range.end.min(range.end));
        if a >= b {
            continue;
        }
        let mut xs = Vec::new();
        let from = count;
        for (at, _) in text[a..b].char_indices() {
            xs.push(t.x + x_of(t, line, a + at));
            count += 1;
        }
        xs.push(t.x + x_of(t, line, b));
        let (lo, hi) = xs.iter().fold((f32::INFINITY, f32::NEG_INFINITY), |(lo, hi), x| (lo.min(*x), hi.max(*x)));
        lines.push(TextLine { from, rect: Rect { x: lo, y: t.y + line.top, w: (hi - lo).max(0.), h: line.height }, xs });
    }
    Lines { lines, text_box: index, start: range.start }
}

/// A text box as a reader reads it: its text, or, with links, a paragraph of its text and
/// its links in order. A task's box (`ATOM`) is its own element; empty text is nothing.
fn text_node<G>(id: &str, t: &TextBox<G>, index: usize, kind: Kind) -> Option<Node> {
    let text = &t.para.text;
    let mut start = 0;
    if text.starts_with(super::markdown::ATOM) {
        start = super::markdown::ATOM.len_utf8();
    }
    while text[start..].starts_with(' ') {
        start += 1;
    }
    if tidy(&text[start..]).is_empty() {
        return None;
    }
    // The runs of the text by their link.
    let mut runs: Vec<(Range<usize>, Option<u16>)> = Vec::new();
    for item in &t.para.items {
        let r = item.range.start.max(start)..item.range.end;
        if r.is_empty() {
            continue;
        }
        let link = t.para.styles.get(item.style).and_then(|s| s.mark.link);
        match runs.last_mut() {
            Some((last, l)) if *l == link && last.end == r.start => last.end = r.end,
            _ => runs.push((r, link)),
        }
    }
    let whole = start..text.len();
    let leaf = |id: String, range: Range<usize>, kind: Kind| {
        let lines = lines_of(t, index, range.clone());
        let frame = span(lines.lines.iter().map(|l| l.rect));
        let mut n = Node::new(id, kind, text[range].trim_end_matches('\n').to_string(), frame);
        n.lines = Some(Arc::new(lines));
        n
    };
    if runs.iter().all(|(_, l)| l.is_none()) || kind != Kind::Text {
        return Some(leaf(id.to_string(), whole, kind));
    }
    let mut children = Vec::new();
    for (k, (range, link)) in runs.into_iter().enumerate() {
        match link {
            Some(l) => {
                let mut n = leaf(format!("{id}/link#{k}"), range, Kind::Link);
                n.href = t.para.links.get(l as usize).cloned();
                if let Some(tip) = t.para.reply_links.get(l as usize).and_then(|l| l.source.as_deref()) {
                    n.help = Some(cadrega_i18n::tf("shell.timeline.source", &[("title", tip)]));
                }
                n.press = n.href.clone().map(Press::Link);
                children.push(n);
            }
            None if tidy(&text[range.clone()]).is_empty() => {}
            None => children.push(leaf(format!("{id}/text#{k}"), range, Kind::Text)),
        }
    }
    Some(Node::new(id, Kind::Paragraph, "", Rect::default()).with_children(children))
}

// ── Markdown, from the boxes the layout made ────────────────────────────────────────────

/// A block box as both layouts keep them (the prototype's `BlockBox`, the work log's `Block`).
struct Boxed<'a> {
    role: &'a str,
    rect: Rect,
    parent: Option<usize>,
    text: Option<usize>,
}

/// Reads the boxes `roots` and what they hold as a reader's elements, ids under `prefix`.
struct Walker<'a, G> {
    prefix: &'a str,
    boxes: &'a [Boxed<'a>],
    kids: Vec<Vec<usize>>,
    texts: &'a [TextBox<G>],
    checks: &'a [(Rect, bool)],
    /// The chat's copy controls by the code's text box. Other Markdown has none.
    code: HashMap<usize, (Rect, Action)>,
    pictures: HashMap<usize, Node>,
    counts: HashMap<&'static str, usize>,
    /// The text boxes read.
    claimed: Vec<bool>,
}

impl<'a, G> Walker<'a, G> {
    fn new(prefix: &'a str, boxes: &'a [Boxed<'a>], texts: &'a [TextBox<G>], checks: &'a [(Rect, bool)]) -> Self {
        let mut kids = vec![Vec::new(); boxes.len()];
        for (i, b) in boxes.iter().enumerate() {
            if let Some(p) = b.parent.filter(|p| *p < boxes.len() && *p != i) {
                kids[p].push(i);
            }
        }
        Walker { prefix, boxes, kids, texts, checks, code: HashMap::new(), pictures: HashMap::new(), counts: HashMap::new(), claimed: vec![false; texts.len()] }
    }

    fn id(&mut self, what: &'static str) -> String {
        let n = self.counts.entry(what).or_insert(0);
        *n += 1;
        format!("{}/{what}#{}", self.prefix, *n - 1)
    }

    fn text(&mut self, t: Option<usize>, kind: Kind, what: &'static str) -> Option<Node> {
        let t = t.filter(|t| *t < self.texts.len())?;
        self.claimed[t] = true;
        let id = self.id(what);
        text_node(&id, &self.texts[t], t, kind)
    }

    fn children(&mut self, i: usize) -> Vec<Node> {
        let kids = self.kids[i].clone();
        kids.into_iter().flat_map(|k| self.read(k)).collect()
    }

    /// What box `i` is to a reader: none, one element, or its children lifted.
    fn read(&mut self, i: usize) -> Vec<Node> {
        let boxes = self.boxes;
        let b = &boxes[i];
        let (role, rect, text) = (b.role, b.rect, b.text);
        if let Some(level) = role.strip_prefix("md.heading").and_then(|l| l.parse::<u8>().ok()) {
            let label_kind = Kind::Heading(level);
            return self.text(text, label_kind, "heading").into_iter().collect();
        }
        match role {
            "md.paragraph" | "user-text" => self.text(text, Kind::Text, "text").into_iter().collect(),
            "md.picture" => self.pictures.remove(&i).into_iter().collect(),
            "md.code-block" => {
                let id = self.id("code");
                let mut children = Vec::new();
                if let Some((hit, action)) = text.and_then(|t| self.code.remove(&t)) {
                    let mut button = Node::new(format!("{id}/copy"), Kind::Button, cadrega_i18n::t("shell.timeline.copyBlock"), hit);
                    button.press = Some(Press::Button(action));
                    children.push(button);
                }
                let code = self.text(text, Kind::Text, "text");
                children.extend(code);
                vec![Node::new(id, Kind::Code, "", rect).with_children(children)]
            }
            "md.quote" => {
                let id = self.id("quote");
                let children = self.children(i);
                vec![Node::new(id, Kind::Quote, "", rect).with_children(children)]
            }
            "md.rule" => vec![Node::new(self.id("rule"), Kind::Separator, "", rect)],
            "md.list" | "md.list-ordered" | "md.task-list" => {
                let id = self.id("list");
                let children = self.children(i);
                vec![Node::new(id, Kind::List, "", rect).with_children(children)]
            }
            "md.list-item" | "md.task-item" => {
                let id = self.id("item");
                let kids = self.kids[i].clone();
                // The task's box first, then the item's own text, then what it holds.
                let mut children: Vec<Node> = Vec::new();
                for &k in kids.iter().filter(|k| boxes[**k].role == "md.checkbox") {
                    children.extend(self.read(k));
                }
                children.extend(self.text(text, Kind::Text, "text"));
                for &k in kids.iter().filter(|k| boxes[**k].role != "md.checkbox") {
                    children.extend(self.read(k));
                }
                vec![Node::new(id, Kind::ListItem, "", rect).with_children(children)]
            }
            "md.checkbox" => {
                let checked = self.checks.iter().find(|(r, _)| (r.x - rect.x).abs() < 1. && (r.y - rect.y).abs() < 1.).is_some_and(|(_, c)| *c);
                vec![Node::new(self.id("checkbox"), Kind::Checkbox(checked), "", rect)]
            }
            "md.table" => {
                let id = self.id("table");
                let mut rows = Vec::new();
                self.rows_of(i, &mut rows);
                let cols = rows.iter().map(|r: &Node| r.children.len()).max().unwrap_or(0);
                let n = rows.len();
                vec![Node::new(id, Kind::Table { rows: n, cols }, "", rect).with_children(rows)]
            }
            "md.footnotes" => {
                let mut out = self.children(i);
                // The notes' ways back, as remark-gfm labels them: "Back to reference 1", and
                // a second way back to the same note "Back to reference 1-2".
                if let Some(list) = out.iter_mut().find(|n| n.kind == Kind::List) {
                    for (k, item) in list.children.iter_mut().enumerate() {
                        let mut nth = 0;
                        relabel(item, &mut |n| {
                            if n.kind == Kind::Link && n.href.as_deref().is_some_and(|h| h.starts_with("#user-content-fnref-")) {
                                nth += 1;
                                n.label = if nth == 1 { cadrega_i18n::tf("shell.timeline.backToReference", &[("value", &(k + 1).to_string())]) } else { cadrega_i18n::tf("shell.timeline.backToNthReference", &[("value", &(k + 1).to_string()), ("nth", &(nth).to_string())]) };
                                // Its characters' places were the arrow's, not these words'.
                                n.lines = None;
                            }
                        });
                    }
                }
                out
            }
            "md.table-head" | "md.table-body" | "user-message" => self.children(i),
            _ => {
                let mut out: Vec<Node> = self.text(text, Kind::Text, "text").into_iter().collect();
                out.extend(self.children(i));
                out
            }
        }
    }

    /// A table's rows, through its head and body, each with its cells.
    fn rows_of(&mut self, i: usize, rows: &mut Vec<Node>) {
        let boxes = self.boxes;
        for k in self.kids[i].clone() {
            match boxes[k].role {
                "md.table-row" => {
                    let r = rows.len();
                    let id = self.id("row");
                    let rect = boxes[k].rect;
                    let mut cells = Vec::new();
                    for (c, cell) in self.kids[k].clone().into_iter().enumerate() {
                        let header = boxes[cell].role == "md.table-header-cell";
                        let cid = self.id("cell");
                        let crect = boxes[cell].rect;
                        let text = self.text(boxes[cell].text, Kind::Text, "text");
                        let label = text.as_ref().map_or(String::new(), |t| plain(t));
                        let mut node = Node::new(cid, Kind::Cell { row: r, col: c, header }, label, crect);
                        node.children = text.into_iter().collect();
                        cells.push(node);
                    }
                    rows.push(Node::new(id, Kind::Row(r), "", rect).with_children(cells));
                }
                _ => self.rows_of(k, rows),
            }
        }
    }
}

/// Every node of a subtree, changed in place.
fn relabel(n: &mut Node, f: &mut impl FnMut(&mut Node)) {
    f(n);
    for c in &mut n.children {
        relabel(c, f);
    }
}

/// A node's text, its children's joined.
pub fn plain(n: &Node) -> String {
    // The control is discoverable in the tree. Reading the answer aloud skips its label.
    if matches!(n.press, Some(Press::Button(Action::CopyCode { .. }))) {
        return String::new();
    }
    if n.children.is_empty() {
        return n.label.clone();
    }
    tidy(&n.children.iter().map(plain).collect::<Vec<_>>().join(" "))
}

/// The tasks' boxes a layout drew, and whether each is ticked.
fn checks(decos: impl Iterator<Item = Deco>) -> Vec<(Rect, bool)> {
    decos.filter_map(|d| if let Deco::Check { rect, checked } = d { Some((rect, checked)) } else { None }).collect()
}

/// An answer's piece (or any Markdown the prototype laid out) as a reader reads it.
pub fn laid_nodes<G>(prefix: &str, laid: &Laid<G>) -> Vec<Node> {
    prose_nodes(prefix, laid, &[])
}

pub(super) fn prose_nodes<G>(prefix: &str, laid: &Laid<G>, icons: &[Icon]) -> Vec<Node> {
    reply_nodes(prefix, laid, icons, "", &[])
}

pub(super) fn reply_nodes<G>(prefix: &str, laid: &Laid<G>, icons: &[Icon], record: &str, pictures: &[super::blocks::Attachment]) -> Vec<Node> {
    let boxes: Vec<Boxed> = laid.boxes.iter().map(|b| Boxed { role: b.role, rect: b.rect, parent: b.parent, text: b.text }).collect();
    let checks = checks(laid.decos.iter().cloned());
    let mut w = Walker::new(prefix, &boxes, &laid.texts, &checks);
    for ((i, b), a) in boxes.iter().enumerate().filter(|(_, b)| b.role == "md.picture").zip(pictures) {
        let id = format!("{prefix}/picture#{i}");
        let mut node = if let Some(href) = &a.href {
            let mut link = Node::new(&id, Kind::Link, &a.alt, b.rect);
            link.href = Some(href.clone());
            link.press = Some(Press::Link(href.clone()));
            link
        } else {
            let mut button = Node::new(&id, Kind::Button, cadrega_i18n::tf("shell.timeline.enlarge", &[("image", &a.alt)]), b.rect);
            button.press = Some(Press::Picture(record.into(), a.id.clone()));
            button
        };
        node.children.push(Node::new(format!("{id}/image"), Kind::Image, &a.alt, b.rect));
        w.pictures.insert(i, node);
    }
    for icon in icons {
        if let Some((hit, action @ Action::CopyCode { index, .. })) = &icon.button {
            w.code.insert(*index, (*hit, action.clone()));
        }
    }
    let roots: Vec<usize> = (0..boxes.len()).filter(|i| boxes[*i].parent.is_none_or(|p| p >= boxes.len())).collect();
    roots.into_iter().flat_map(|r| w.read(r)).collect()
}

// ── A person's message ───────────────────────────────────────────────────────────────────

/// Labels of a message's fork button (UserMessageActions.tsx).
pub fn fork_message_label() -> &'static str { cadrega_i18n::t("shell.timeline.fork") }
pub fn fork_steer_label() -> &'static str { cadrega_i18n::t("shell.timeline.forkSteer") }

/// A person's message: its pictures and files (the page's "Preview <name>" buttons), its
/// text with the attached chats in it, then its actions as the page groups them.
/// `edits`: its message may open in its editor here (never a paired Computer's reader's).
fn user_nodes(key: &str, record: &str, drawn: &super::blocks::Drawn, feed: &Feed, edits: bool) -> Vec<Node> {
    let laid = &drawn.laid;
    let item = feed.item(record);
    let file = |id: &str| item.and_then(|i| i.attachments.iter().flatten().find(|f| f.get("id").and_then(|v| v.as_str()) == Some(id)).cloned());
    let mut out = Vec::new();
    for (k, a) in drawn.attachments.iter().enumerate() {
        // An artifact's tile (Artefatti v3): a button that opens it, named by its kind and title.
        if let Some(tile) = &a.artifact {
            let r = &tile.reference;
            let mut b = Node::new(format!("{key}/artifact-tile#{k}"), Kind::Button, cadrega_i18n::tf("shell.timeline.open", &[("value", &crate::artifact_thumbs::kind_label(r).to_lowercase()), ("second", &crate::artifact_thumbs::label(r))]), a.rect);
            b.press = Some(Press::Button(super::blocks::Action::OpenArtifact(r.clone())));
            out.push(b);
            continue;
        }
        let name = file(&a.id).and_then(|f| f.get("name").and_then(|n| n.as_str()).map(str::to_string)).unwrap_or_default();
        let mut b = Node::new(format!("{key}/attachment#{k}"), Kind::Button, cadrega_i18n::tf("shell.timeline.preview", &[("name", &(name).to_string())]), a.rect);
        if a.picture {
            b.press = Some(Press::Picture(record.to_string(), a.id.clone()));
            b.children.push(Node::new(format!("{key}/attachment#{k}/image"), Kind::Image, name, a.rect));
        } else {
            for (n, t) in a.texts.iter().enumerate() {
                if let Some(t) = laid.texts.get(*t).and_then(|tb| text_node(&format!("{key}/attachment#{k}/text#{n}"), tb, *t, Kind::Text)) {
                    b.children.push(t);
                }
            }
        }
        out.push(b);
    }
    // The bubble's text, the attached chats at the head of its line.
    let mentions: Vec<usize> = drawn.mentions.iter().map(|m| m.title).collect();
    for (k, m) in drawn.mentions.iter().enumerate() {
        let title = laid.texts.get(m.title).map(|t| t.para.text.clone()).unwrap_or_default();
        let icon = drawn.icons.get(m.icon);
        // An artifact's pill (Artefatti v3) opens nothing here: read as its words.
        if m.artifact {
            out.push(Node::new(format!("{key}/artifact#{k}"), Kind::Text, title, icon.map(|i| i.rect).unwrap_or_default()));
            continue;
        }
        let rect = icon.and_then(|i| i.button.as_ref().map(|b| b.0)).unwrap_or_default();
        let mut b = Node::new(format!("{key}/chat#{k}"), Kind::Button, title, rect);
        b.press = icon.and_then(|i| i.button.as_ref().map(|b| Press::Button(b.1.clone())));
        out.push(b);
    }
    // A message that opened a turn is, as on the page, a button that opens it in its editor
    // ("Edit message", its text presentational inside it); a steer or an answer is its text.
    let editable = edits && item.is_some_and(|i| i.user_input.is_none() && i.questionnaire.is_none() && i.rest.get("botMessage").is_none_or(|b| b.is_null()));
    for (i, b) in laid.boxes.iter().enumerate() {
        if b.role == "user-text"
            && let Some(t) = b.text.filter(|t| !mentions.contains(t))
            && let Some(n) = laid.texts.get(t).and_then(|tb| text_node(&format!("{key}/text#{i}"), tb, t, Kind::Text))
        {
            if editable && let Some(bubble) = laid.bubble {
                let mut e = Node::new(format!("{key}/edit"), Kind::Button, cadrega_i18n::t("shell.timeline.editMessage"), bubble);
                e.press = Some(Press::Edit(record.to_string()));
                out.push(e);
            } else {
                out.push(n);
            }
        }
    }
    // The actions: the receipt's words, then copy and fork, as `.user-actions` reads them.
    let mut actions = Vec::new();
    for t in drawn.hover_from..laid.texts.len() {
        if let Some(n) = text_node(&format!("{key}/actions/text#{t}"), &laid.texts[t], t, Kind::Text) {
            actions.push(n);
        }
    }
    for (k, icon) in drawn.icons.iter().enumerate() {
        let node = match (icon.name, &icon.button) {
            ("copy" | "check", Some((rect, action))) => {
                let label = if icon.name == "check" { cadrega_i18n::t("shell.timeline.copied") } else { cadrega_i18n::t("shell.timeline.copyMessage") };
                let mut n = Node::new(format!("{key}/actions/copy"), Kind::Button, label, *rect);
                n.press = Some(Press::Button(action.clone()));
                n
            }
            ("forkChat", Some((rect, action))) => {
                let mut n = Node::new(format!("{key}/actions/fork"), Kind::Button, fork_message_label(), *rect);
                n.press = Some(Press::Button(action.clone()));
                n.expanded = Some(false);
                n
            }
            ("forkChat", None) => {
                let mut n = Node::new(format!("{key}/actions/fork"), Kind::Button, fork_steer_label(), icon.rect);
                n.disabled = true;
                n.expanded = Some(false);
                n
            }
            _ => continue,
        };
        let _ = k;
        actions.push(node);
    }
    // Left to right, as the page reads its row: the receipt, copy, fork.
    actions.sort_by(|a, b| a.frame.x.total_cmp(&b.frame.x));
    if !actions.is_empty() {
        out.push(Node::new(format!("{key}/actions"), Kind::Group, cadrega_i18n::t("shell.timeline.messageActions"), Rect::default()).with_children(actions));
    }
    out
}

// ── The work log ─────────────────────────────────────────────────────────────────────────

/// Labels of a turn's fork button (ForkTurnAction.tsx).
pub fn fork_turn_label(turn: Option<&cadrega_core_client::Turn>, forkable: bool) -> &'static str {
    let completed = turn.is_some_and(|t| t.status == cadrega_core_client::TurnStatus::Completed);
    let provider = turn.and_then(|t| t.rest.get("selection")).and_then(|s| s.get("provider")).and_then(|p| p.as_str());
    match (forkable, completed) {
        (true, true) => cadrega_i18n::t("shell.timeline.continueInANewChat"),
        (true, false) => cadrega_i18n::t("shell.timeline.continueHere"),
        (false, _) if provider == Some("antigravity") => cadrega_i18n::t("shell.timeline.thisTurnsHistoryIsntFinal"),
        (false, true) => cadrega_i18n::t("shell.timeline.forkingRequiresASessionCheckpoint"),
        (false, false) => cadrega_i18n::t("shell.timeline.theProviderHasntConfirmedWhere"),
    }
}

/// A part's or a `<details>`' default, as `worklog::press` toggles it.
fn local_open(state: Option<&RowState>, key: &str, plan: bool) -> bool {
    let default = !plan && key.starts_with("part:") && !key.contains(":input") && !key.contains(":metadata");
    state.and_then(|s| s.local.get(key).copied()).unwrap_or(default)
}

/// What the work log laid out for a piece, as a reader reads it: its Markdown as Markdown,
/// every hit that does something as a button (an address as a link) named by the words inside
/// it, its other text as text, in the order the row was built; the turn's actions grouped.
fn out_nodes(key: &str, out: &Out, piece: Option<&Piece>, row: &str, cx: &Cx) -> Vec<Node> {
    let state = cx.view.and_then(|v| v.row_state(key));
    let feed = cx.feed;
    // Where each text box sits among the row's blocks: the reading order.
    let text_block: Vec<Option<usize>> = (0..out.texts.len()).map(|t| out.blocks.iter().position(|b| b.text == Some(t))).collect();
    let is_md = |b: usize| out.blocks.get(b).is_some_and(|b| b.role.starts_with("md."));
    // Controls: what a press does something with.
    let controls: Vec<usize> = (0..out.hits.len()).filter(|h| {
        let hit = &out.hits[*h];
        !matches!(hit.kind, HitKind::Scroll(_) | HitKind::Region(_)) && (hit.focus.is_some() || hit.hand) && hit.rect.w > 0. && hit.rect.h > 0.
    }).collect();
    // Each text box inside a control (the smallest that holds its first line's middle).
    let mut owner: Vec<Option<usize>> = vec![None; out.texts.len()];
    for (t, tb) in out.texts.iter().enumerate() {
        if text_block[t].is_some_and(is_md) {
            continue;
        }
        let Some(line) = tb.para.lines.first() else { continue };
        let (x, y) = (tb.x + line.x + line.width.min(tb.width) / 2., tb.y + line.top + line.height / 2.);
        owner[t] = controls.iter().copied().filter(|h| {
            let hit = &out.hits[*h];
            inside(&hit.rect, x, y) && hit.clip.as_ref().is_none_or(|c| inside(c, x, y))
        }).min_by(|a, b| (out.hits[*a].rect.w * out.hits[*a].rect.h).total_cmp(&(out.hits[*b].rect.w * out.hits[*b].rect.h)));
    }
    // (order, y, x, node, what it belongs to: a turn's actions "action", a questionnaire's
    // answers "header", "dt", "dd")
    let mut atoms: Vec<(usize, f32, f32, Node, &str)> = Vec::new();
    // The Markdown the row holds (thoughts, plan cards, answers in Compatta's details).
    let boxes: Vec<Boxed> = out.blocks.iter().map(|b| Boxed { role: b.role.as_str(), rect: b.rect, parent: b.parent, text: b.text }).collect();
    let checks = checks(out.ops.iter().filter_map(|op| if let super::worklog::out::Paint::Deco(d) = &op.paint { Some(d.clone()) } else { None }));
    let mut walker = Walker::new(key, &boxes, &out.texts, &checks);
    for b in 0..boxes.len() {
        if is_md(b) && boxes[b].parent.is_none_or(|p| !is_md(p)) {
            for n in walker.read(b) {
                atoms.push((b, n.frame.y, n.frame.x, n, ""));
            }
        }
    }
    let claimed = walker.claimed.clone();
    // The controls, named by their words (or by the page's own label where it has one).
    // A control's words, left to right: apart where the page leaves room between them, joined
    // where it draws them one by one (a rolling number, letters coming in).
    let words = |h: usize| {
        let mut texts: Vec<usize> = (0..out.texts.len()).filter(|t| owner[*t] == Some(h)).collect();
        texts.sort_by(|a, b| {
            let (ta, tb) = (&out.texts[*a], &out.texts[*b]);
            (ta.y + ta.para.lines.first().map_or(0., |l| l.top)).total_cmp(&(tb.y + tb.para.lines.first().map_or(0., |l| l.top))).then(ta.x.total_cmp(&tb.x))
        });
        let mut said = String::new();
        let mut end: Option<(f32, f32)> = None;
        for t in texts {
            let tb = &out.texts[t];
            let line = tb.para.lines.first();
            let (x, y) = (tb.x + line.map_or(0., |l| l.x), tb.y + line.map_or(0., |l| l.top));
            let w = line.map_or(tb.width, |l| l.width);
            if let Some((ex, ey)) = end
                && ((ey - y).abs() > 2. || x - ex > 2.)
            {
                said.push(' ');
            }
            said.push_str(&tb.para.text);
            end = Some((x + w, y));
        }
        tidy(&said)
    };
    for &h in &controls {
        let hit = &out.hits[h];
        let class = hit.focus.as_ref().map_or("", |f| f.class);
        let inner = words(h);
        // Said after a pause: a card's sheet its title (the words inside it), its head who and
        // where it stands (its state gives way to «Apri la chat» under the pointer).
        let help = match &hit.kind {
            HitKind::Card { label: Some(_), .. } => Some(inner.clone()).filter(|w| !w.is_empty()),
            HitKind::CardHead { help, .. } => Some(help.clone()),
            _ => None,
        };
        let (kind, label, expanded) = match &hit.kind {
            HitKind::CopyAnswer(_) => (Kind::Button, cadrega_i18n::t("shell.timeline.copyResponse").to_string(), None),
            HitKind::Fork(run) => (Kind::Button, fork_turn_label(feed.turn(run), true).to_string(), Some(false)),
            HitKind::CopyPlan(_) => (Kind::Button, cadrega_i18n::t("shell.timeline.copyPlan").to_string(), None),
            HitKind::PlanExpand(k) => {
                let open = local_open(state, k, true);
                (Kind::Button, if open { cadrega_i18n::t("shell.timeline.collapsePlan") } else { cadrega_i18n::t("shell.timeline.expandPlan") }.to_string(), Some(open))
            }
            HitKind::Toggle { open, .. } => (Kind::Button, inner, Some(*open)),
            // A card between chats (v7): its sheet extends or reduces it («Estendi il messaggio»),
            // extended or not; its head opens its chat («Apri la chat …»).
            HitKind::Card { open, label, .. } => (Kind::Button, label.clone().unwrap_or(inner), Some(*open)),
            HitKind::CardHead { label, .. } => (Kind::Button, label.clone(), None),
            // A part's heading and a `<details>`' summary are disclosures; "Mostra altri N file" is not.
            HitKind::Local(k) if class == "summary" => (Kind::Disclosure, inner, Some(local_open(state, k, false))),
            HitKind::Local(k) if class == "activity-part-heading" => (Kind::Button, inner, Some(local_open(state, k, false))),
            HitKind::Url(url) => (Kind::Link, if inner.is_empty() { url.clone() } else { inner }, None),
            HitKind::Picture(id) | HitKind::Thumb { id, .. } => {
                let name = feed.timeline.items.values().flat_map(|i| i.media.iter().flatten()).find(|m| m.get("id").and_then(|v| v.as_str()) == Some(id.as_str())).and_then(|m| m.get("name").and_then(|n| n.as_str()).map(str::to_string)).unwrap_or_default();
                (Kind::Button, cadrega_i18n::tf("shell.timeline.preview", &[("name", &(name).to_string())]), None)
            }
            HitKind::Agent(id) if class == "wait-mark" => {
                let name = feed.timeline.executions.iter().find(|e| e.get("id").and_then(|v| v.as_str()) == Some(id.as_str())).and_then(|e| serde_json::from_value::<cadrega_transcript::Execution>(e.clone()).ok()).map(|e| cadrega_transcript::execution_name(&e)).unwrap_or(inner);
                (Kind::Button, name, None)
            }
            HitKind::Agents if class == "wait-more" => (Kind::Button, cadrega_i18n::tf("shell.timeline.moreTasks", &[("value", &(inner.trim_start_matches('+')).to_string())]), None),
            _ => (Kind::Button, inner, None),
        };
        if label.is_empty() {
            continue;
        }
        // A card's controls by their record (§6 h): the focus stays on the same card after a
        // reflow, whatever its band's key or the hits before it.
        let id = match &hit.kind {
            HitKind::Card { item, .. } => format!("card:{item}"),
            HitKind::CardHead { item, .. } => format!("card-head:{item}"),
            _ => format!("{key}/hit#{h}"),
        };
        let mut node = Node::new(id, kind, label, hit.rect);
        node.expanded = expanded;
        node.help = help;
        // A card's head and sheet: its menu (⌃Return, ⇧F10, VoiceOver's «show menu») and its acts
        // as custom actions, in the menu's order: to each chat here, extend or reduce, copy.
        if let HitKind::CardHead { item, .. } | HitKind::Card { item, .. } = &hit.kind {
            node.menu = out.hits.iter().position(|x| matches!(&x.kind, HitKind::CardMenu { item: i, .. } if i == item)).map(Press::Hit);
            let acts = |go: bool| out.hits.iter().enumerate().filter_map(move |(k, x)| match &x.kind {
                HitKind::CardAction { item: i, label, go: g } if i == item && g.is_some() == go => Some((label.clone(), Press::Hit(k))),
                _ => None,
            });
            node.actions.extend(acts(true));
            if let Some((k, open)) = out.hits.iter().enumerate().find_map(|(k, x)| match &x.kind {
                HitKind::Card { item: i, open, .. } if i == item && x.rect.w > 0. => Some((k, *open)),
                _ => None,
            }) {
                node.actions.push((if open { cadrega_i18n::t("shell.header.collapse") } else { cadrega_i18n::t("shell.header.expand") }.to_string(), Press::Hit(k)));
            }
            node.actions.extend(acts(false));
        }
        node.press = Some(Press::Hit(h));
        if let HitKind::Url(url) = &hit.kind {
            node.href = Some(url.clone());
        }
        let order = hit.focus.as_ref().map(|f| f.block_at).or_else(|| (0..out.texts.len()).filter(|t| owner[*t] == Some(h)).filter_map(|t| text_block[t]).min()).unwrap_or(usize::MAX);
        atoms.push((order, hit.rect.y, hit.rect.x, node, if class == "turn-action" { "action" } else { "" }));
    }
    // The rest of the text, as text. A list's markers are not read (the list says its
    // items), nor what the page hides from readers (the live row's separators); the run's
    // glyph says the run is running (its own label); a rolling number's digits, drawn one by
    // one, read as the number.
    let markers: std::collections::HashSet<usize> = out.blocks.iter().filter_map(|b| b.marker).collect();
    let mut digits: Option<(usize, Node)> = None;
    let flush_digits = |digits: &mut Option<(usize, Node)>, atoms: &mut Vec<(usize, f32, f32, Node, &str)>| {
        if let Some((_, n)) = digits.take() {
            atoms.push((usize::MAX, n.frame.y, n.frame.x, n, ""));
        }
    };
    for (t, tb) in out.texts.iter().enumerate() {
        if claimed[t] || owner[t].is_some() || text_block[t].is_some_and(is_md) || markers.contains(&t) {
            continue;
        }
        let role = text_block[t].map_or("", |b| out.blocks[b].role.as_str());
        if role == "flow-footer-sep" {
            continue;
        }
        let Some(mut n) = text_node(&format!("{key}/text#{t}"), tb, t, Kind::Text) else { continue };
        if role == "cadrega-run-progress-glyph__layer" {
            n = Node::new(format!("{key}/running"), Kind::Text, cadrega_i18n::t("shell.timeline.running"), n.frame);
        }
        if text_block[t].is_none() {
            // A digit of a rolling number: joined to the one before on its line.
            match &mut digits {
                Some((_, d)) if (d.frame.y - n.frame.y).abs() < 2. && n.frame.x - (d.frame.x + d.frame.w) < 12. => {
                    let gap = n.frame.x - (d.frame.x + d.frame.w);
                    d.label = format!("{}{}{}", d.label, if gap > 2. { " " } else { "" }, n.label);
                    d.frame = span([d.frame, n.frame].into_iter());
                    d.lines = None;
                }
                _ => {
                    flush_digits(&mut digits, &mut atoms);
                    n.lines = None;
                    digits = Some((t, n));
                }
            }
            continue;
        }
        flush_digits(&mut digits, &mut atoms);
        // The run's header while it cannot fold: the page's disabled button.
        if role == "cadrega-run-work-section__title" {
            n = Node { kind: Kind::Button, disabled: true, lines: None, ..n };
        }
        let parent = text_block[t].and_then(|b| out.blocks[b].parent).map_or("", |p| out.blocks[p].role.as_str());
        let after_mark = text_block[t].is_some_and(|b| (1..=2).any(|k| b >= k && out.blocks[b - k].role == "plan-step-mark"));
        let tag = match role {
            "turn-actions__time" => "action",
            "dt" | "dd" => role,
            "header" if parent == "question-summary" => "header",
            "flow-diff-n" | "flow-diff-text" => "diff",
            "span" if after_mark => "step",
            _ => "",
        };
        atoms.push((text_block[t].unwrap_or(usize::MAX), n.frame.y, n.frame.x, n, tag));
    }
    flush_digits(&mut digits, &mut atoms);
    // What has no block of its own reads where it sits: after what is left of it on its line.
    let known: Vec<(usize, f32, f32)> = atoms.iter().filter(|a| a.0 != usize::MAX).map(|a| (a.0, a.1, a.2)).collect();
    for a in atoms.iter_mut().filter(|a| a.0 == usize::MAX) {
        if let Some(k) = known.iter().filter(|k| (k.1 - a.1).abs() < 8. && k.2 < a.2).max_by(|x, y| x.2.total_cmp(&y.2)) {
            a.0 = k.0;
        }
    }
    atoms.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)).then(a.2.total_cmp(&b.2)));
    let mut nodes: Vec<Node> = Vec::new();
    // The turn's actions, as the page groups them: copy, fork (disabled without a checkpoint
    // to fork from, with the page's reason), the time.
    let mut group: Option<usize> = None;
    let actions_piece = matches!(piece, Some(Piece::Actions { .. }));
    // A questionnaire's answers, as QuestionSummary marks them up: a region named by its
    // header, the questions and answers as a description list.
    let mut answers: Option<usize> = None;
    let mut terms: Option<(usize, Option<usize>)> = None;
    for (_, _, _, node, tag) in atoms {
        match tag {
            "action" if actions_piece => {
                let g = *group.get_or_insert_with(|| {
                    nodes.push(Node::new(format!("{key}/actions"), Kind::Group, cadrega_i18n::t("shell.timeline.responseActions"), Rect::default()));
                    nodes.len() - 1
                });
                nodes[g].children.push(node);
            }
            "header" => {
                nodes.push(Node::new(format!("{key}/answers"), Kind::Region, node.label.clone(), node.frame).with_children(vec![node]));
                answers = Some(nodes.len() - 1);
            }
            "dt" | "dd" => {
                let (holder, list) = match terms {
                    Some(t) => t,
                    None => {
                        let list = Node::new(format!("{key}/answers/list"), Kind::DescriptionList, "", node.frame);
                        let t = match answers {
                            Some(a) => {
                                nodes[a].children.push(list);
                                (a, Some(nodes[a].children.len() - 1))
                            }
                            None => {
                                nodes.push(list);
                                (nodes.len() - 1, None)
                            }
                        };
                        terms = Some(t);
                        t
                    }
                };
                let list = match list {
                    Some(l) => &mut nodes[holder].children[l],
                    None => &mut nodes[holder],
                };
                let kind = if tag == "dt" { Kind::Term } else { Kind::Definition };
                let label = if tag == "dt" { node.label.clone() } else { String::new() };
                list.children.push(Node::new(format!("{}/{tag}", node.id), kind, label, node.frame).with_children(vec![node]));
                list.frame = span(list.children.iter().map(|c| c.frame));
            }
            // A to-do list's steps (`.plan-steps`): a list of its items.
            "step" => {
                let list = match nodes.last_mut() {
                    Some(l) if l.kind == Kind::List && l.id.ends_with("/steps") => l,
                    _ => {
                        nodes.push(Node::new(format!("{}/steps", node.id), Kind::List, "", node.frame));
                        nodes.last_mut().unwrap()
                    }
                };
                list.children.push(Node::new(format!("{}/item", node.id), Kind::ListItem, "", node.frame).with_children(vec![node]));
                list.frame = span(list.children.iter().map(|c| c.frame));
            }
            // A diff's lines (`.flow-diff`, a table of rows): its gutter and its text a row.
            "diff" => {
                let table = match nodes.last_mut() {
                    Some(t) if matches!(t.kind, Kind::Table { .. }) && t.id.ends_with("/diff") => t,
                    _ => {
                        nodes.push(Node::new(format!("{}/diff", node.id), Kind::Table { rows: 0, cols: 2 }, "", node.frame));
                        nodes.last_mut().unwrap()
                    }
                };
                let same_row = table.children.last().is_some_and(|r| (r.frame.y - node.frame.y).abs() < 1.);
                if !same_row {
                    let r = table.children.len();
                    table.children.push(Node::new(format!("{}/row", node.id), Kind::Row(r), "", node.frame));
                    table.kind = Kind::Table { rows: r + 1, cols: 2 };
                }
                let row = table.children.last_mut().unwrap();
                row.children.push(node);
                row.frame = span(row.children.iter().map(|c| c.frame));
                table.frame = span(table.children.iter().map(|c| c.frame));
            }
            _ => nodes.push(node),
        }
    }
    if let Some(a) = answers {
        nodes[a].frame = span(nodes[a].children.iter().map(|c| c.frame));
    }
    if let Some(g) = group {
        let run = feed.rows.iter().find(|r| r.id() == row).and_then(|r| match r {
            cadrega_transcript::TranscriptRow::Work(w) => Some(w.run_id.clone()),
            _ => None,
        });
        let turn = run.as_deref().and_then(|r| feed.turn(r));
        let children = &mut nodes[g].children;
        if !children.iter().any(|c| matches!(c.press, Some(Press::Hit(h)) if matches!(out.hits[h].kind, HitKind::Fork(_)))) {
            let copy = children.iter().position(|c| matches!(c.press, Some(Press::Hit(h)) if matches!(out.hits[h].kind, HitKind::CopyAnswer(_))));
            let at = copy.map_or(0, |c| c + 1);
            let x = copy.map_or(0., |c| children[c].frame.x + 35.);
            let y = children.first().map_or(0., |c| c.frame.y);
            let mut fork = Node::new(format!("{key}/actions/fork"), Kind::Button, fork_turn_label(turn, false), Rect { x, y, w: 30., h: 30. });
            fork.disabled = true;
            fork.expanded = Some(false);
            children.insert(at, fork);
        }
        let frame = span(nodes[g].children.iter().map(|c| c.frame));
        nodes[g].frame = frame;
    }
    nodes
}

// ── A chat ───────────────────────────────────────────────────────────────────────────────

/// What a block's elements are read with.
pub struct Cx<'a> {
    pub feed: &'a Feed,
    /// The chat's list (its rows' own state: a part opened, a plan expanded).
    pub view: Option<&'a ChatView>,
    /// The records whose island is live and has its page's element (islands.rs).
    pub live: &'a [String],
}

/// A block of the chat's list as a reader reads it, ids under its key. A block not laid
/// out yet is nothing here (the caller stands an empty group in its place).
pub fn block_nodes(block: &super::native::Block, key: &str, cx: &Cx) -> Vec<Node> {
    let serves = cx.view.map_or_else(Default::default, |v| v.serves);
    let mut nodes = block_nodes_served(block, key, cx, serves);
    if serves.reading() {
        reading_only(&mut nodes, serves, block.drawn.as_ref().and_then(|d| d.out.as_deref()));
    }
    nodes
}

fn block_nodes_served(block: &super::native::Block, key: &str, cx: &Cx, serves: super::reader::Serves) -> Vec<Node> {
    let Some(drawn) = &block.drawn else { return Vec::new() };
    match &block.spec.kind {
        // Edited in place: the editor's own tree (the Composer's page), where the bubble was.
        BlockKind::User { item } if drawn.edit.is_some() => {
            vec![Node::new(format!("{key}/editor"), Kind::Island(super::islands::edit_surface(item)), "", drawn.edit.unwrap_or_default())]
        }
        BlockKind::User { item } => user_nodes(key, item, drawn, cx.feed, serves.edit()),
        BlockKind::Prose { item, .. } => reply_nodes(key, &drawn.laid, &drawn.icons, item, &drawn.attachments),
        BlockKind::Log { row, piece } => match &drawn.out {
            Some(out) => out_nodes(key, out, piece.as_ref(), row, cx),
            None => Vec::new(),
        },
        // A page an agent showed: its island's own tree while it is live, else its figure.
        BlockKind::Visual { item } => {
            let frame = drawn.visual.unwrap_or(Rect { x: 0., y: 0., w: drawn.laid.width, h: drawn.laid.height });
            if cx.live.iter().any(|l| l == item) {
                return vec![Node::new(format!("{key}/island"), Kind::Island(super::islands::surface_id(item)), "", frame)];
            }
            let title = cx.feed.item(item).and_then(|i| i.rest.get("visual")).and_then(|v| v.get("title")).and_then(|t| t.as_str()).unwrap_or(cadrega_i18n::t("shell.panel.widgets"));
            vec![Node::new(format!("{key}/figure"), Kind::Figure, title, frame)]
        }
        BlockKind::Stand { .. } | BlockKind::End => Vec::new(),
    }
}

/// Whether a press is one the timeline serves (reader.rs, its one allow-list): everything for
/// this Mac's chat; for a paired Computer's reader only what reads here (a disclosure, a copy,
/// an attached or started chat, an anchor), never a file's or an evidence's link, a fork, a
/// picture, a part's history or a message's editor. `out`: the block's work log, for its hits.
pub fn served(serves: super::reader::Serves, press: &Press, out: Option<&Out>) -> bool {
    match press {
        Press::Hit(h) => out.and_then(|o| o.hits.get(*h)).is_some_and(|hit| serves.hit(&hit.kind)) || !serves.reading(),
        Press::Button(action) => serves.button(action),
        Press::Link(href) => serves.link(&super::links::route(href)),
        Press::Picture(..) => serves.media(),
        Press::Jump => true,
        Press::Edit(_) => serves.edit(),
    }
}

/// A reader's elements: what its timeline does not serve reads as what it is, pressing nothing
/// and pointing nowhere (a link's address is another Computer's).
fn reading_only(nodes: &mut [Node], serves: super::reader::Serves, out: Option<&Out>) {
    for n in nodes.iter_mut() {
        if n.press.as_ref().is_some_and(|press| !served(serves, press, out)) {
            n.press = None;
            n.href = None;
            n.disabled = true;
        }
        n.actions.retain(|(_, press)| served(serves, press, out));
        if n.menu.as_ref().is_some_and(|press| !served(serves, press, out)) {
            n.menu = None;
        }
        reading_only(&mut n.children, serves, out);
    }
}

/// The whole chat as a reader reads it, for the checks: the timeline and every block's
/// elements in order, each frame in the content (from the rows' left and the content's top).
pub fn document(view: &ChatView, feed: &Feed) -> Node {
    let cx = Cx { feed, view: Some(view), live: &[] };
    let mut children = Vec::new();
    for item in &view.list.items {
        for mut n in block_nodes(&item.data, &item.key, &cx) {
            offset(&mut n, item.y);
            children.push(n);
        }
    }
    Node::new("timeline", Kind::Timeline, timeline_label(), Rect { x: 0., y: 0., w: view.row_width, h: view.list.content }).with_children(children)
}

fn offset(n: &mut Node, dy: f32) {
    n.frame.y += dy;
    for c in &mut n.children {
        offset(c, dy);
    }
}

// ── Live ─────────────────────────────────────────────────────────────────────────────────

/// What is said without the reader moving: the web's live regions, said once.
#[derive(Default)]
pub struct Live {
    /// The run's status as last seen, since when, and as last said.
    status: Option<(String, f64)>,
    said_status: Option<String>,
    said_at: f64,
    /// Answers seen running in front, by record.
    running: HashMap<String, ()>,
    /// Copies seen (by record, until).
    copied: HashMap<String, f64>,
    loading: bool,
    chat: String,
}

/// An announcement and how urgent it is.
#[derive(Clone, Debug, PartialEq)]
pub struct Said {
    pub text: String,
    /// A status is said when the reader is quiet; an answer or a copy after what is being said.
    pub polite: bool,
}

/// A status holds this long before it is said, and is said at most this often.
const STATUS_HOLD_MS: f64 = 1200.;
const STATUS_EVERY_MS: f64 = 3000.;
/// An answer is said up to this many characters.
const ANSWER_CHARS: usize = 1500;

impl Live {
    /// What the chat in front says this frame. `status`: the live row's words (None when no
    /// run runs); `answers`: each answer in front, its record and whether it runs; `text_of`:
    /// an answer's text as the document reads it (asked only to say it); `copied`, `loading`:
    /// the chat's.
    #[allow(clippy::too_many_arguments)]
    pub fn frame(&mut self, chat: &str, status: Option<&str>, answers: &[(String, bool)], text_of: &dyn Fn(&str) -> String, copied: &HashMap<String, f64>, loading: bool, now: f64) -> Vec<Said> {
        let mut out = Vec::new();
        if self.chat != chat {
            // Another chat: what it already shows is not news.
            self.chat = chat.to_string();
            self.status = status.map(|s| (s.to_string(), now));
            self.said_status = status.map(str::to_string);
            self.running = answers.iter().filter(|a| a.1).map(|a| (a.0.clone(), ())).collect();
            self.copied = copied.clone();
            self.loading = loading;
            return out;
        }
        match status {
            Some(s) => {
                if self.status.as_ref().is_none_or(|(t, _)| t != s) {
                    self.status = Some((s.to_string(), now));
                }
                let (text, since) = self.status.clone().unwrap_or_default();
                if self.said_status.as_deref() != Some(text.as_str()) && now - since >= STATUS_HOLD_MS && now - self.said_at >= STATUS_EVERY_MS {
                    self.said_status = Some(text.clone());
                    self.said_at = now;
                    out.push(Said { text, polite: true });
                }
            }
            None => {
                self.status = None;
                self.said_status = None;
            }
        }
        for (id, running) in answers {
            if *running {
                self.running.insert(id.clone(), ());
                continue;
            }
            if self.running.remove(id).is_none() {
                continue;
            }
            let text = text_of(id);
            if !text.trim().is_empty() {
                let mut said: String = text.chars().take(ANSWER_CHARS).collect();
                if text.chars().count() > ANSWER_CHARS {
                    said.push('…');
                }
                out.push(Said { text: said, polite: false });
            }
        }
        for (id, until) in copied {
            if *until > now && self.copied.get(id) != Some(until) {
                out.push(Said { text: cadrega_i18n::t("shell.timeline.copied").into(), polite: false });
            }
        }
        self.copied = copied.clone();
        if loading && !self.loading {
            out.push(Said { text: cadrega_i18n::t("shell.timeline.loadingEarlierActivity").into(), polite: true });
        }
        self.loading = loading;
        out
    }
}

/// The live row's words in a chat's list: its status (`flow-footer-status`), or what it
/// waits for.
pub fn status_of(view: &ChatView) -> Option<String> {
    let block = view.list.items.iter().rev().find(|b| matches!(&b.data.spec.kind, BlockKind::Log { piece: Some(Piece::Footer), .. }))?;
    let out = block.data.drawn.as_ref()?.out.as_ref()?;
    let status = out.blocks.iter().find(|b| b.role == "flow-footer-status").and_then(|b| b.text).and_then(|t| out.texts.get(t)).map(|t| tidy(&t.para.text));
    status.or_else(|| {
        // Waiting for agents: the wait's words.
        let words: Vec<String> = out.blocks.iter().filter(|b| b.role.starts_with("wait-")).filter_map(|b| b.text).filter_map(|t| out.texts.get(t)).map(|t| tidy(&t.para.text)).filter(|t| !t.is_empty()).collect();
        (!words.is_empty()).then(|| words.join(" "))
    })
}

// ── In the window ────────────────────────────────────────────────────────────────────────

/// The timeline's accessibility, kept by the native timeline (native.rs `access`).
#[derive(Default)]
pub struct Access {
    /// The elements, once made (the first frame with a chat in front).
    pub tree: Option<ax::Tree>,
    /// What readers asked since the last frame.
    pub queue: Vec<ax::Asked>,
    pub live: Live,
    /// The control VoiceOver's cursor gave the keyboard: (chat, element, the tree's generation
    /// it was given in). It holds only while the tree is still of that chat and generation
    /// (`focused_target`), as a reader's request does (ax.rs `Tree::admits`).
    pub focus: Option<(String, String, u64)>,
    /// VoiceOver or Switch Control, as last asked, and when.
    assistive: (f64, bool),
}

impl Access {
    /// Whether the timeline is read this frame: forced (`CADREGA_SHELL_ACCESSIBILITY=1`), a
    /// reader walked into it within `READ_FOR_MS` (as the chrome's tree is built), or VoiceOver
    /// or Switch Control is on (asked every two seconds).
    /// `CADREGA_SHELL_ACCESSIBILITY=0` turns it off, as it does Chromium's tree.
    fn on(&mut self, now: f64) -> bool {
        match crate::switches::accessibility() {
            Some("1") => return true,
            Some("0") => return false,
            _ => {}
        }
        if self.tree.as_ref().is_some_and(|t| (now as u64).saturating_sub(t.wanted.load(std::sync::atomic::Ordering::Relaxed)) < ax::READ_FOR_MS) {
            return true;
        }
        if now - self.assistive.0 > 2000. {
            self.assistive = (now, ax::assistive());
        }
        self.assistive.1
    }

    /// The control VoiceOver gave the keyboard, in `front` with the feed showing `shown`, as the
    /// one rule holds it (ax.rs `Tree::resolve`): given in that chat and the tree's generation.
    fn focused_target(&self, front: &str, shown: &str) -> Option<&ax::Target> {
        let (chat, id, generation) = self.focus.as_ref()?;
        self.tree.as_ref()?.resolve((chat, *generation), front, shown, id)
    }

    /// The control with the keyboard in a chat, for its ring: (block index, hit).
    pub fn ring(&self, chat: &str, shown: &str, view: &ChatView) -> Option<(usize, usize)> {
        let target = self.focused_target(chat, shown)?;
        let Some(Press::Hit(h)) = target.press else { return None };
        Some((view.list.position(&target.block)?, h))
    }

    /// The id of the element VoiceOver gave the keyboard (a card's head is `card-head:<item>`).
    pub fn focused_id(&self) -> Option<&str> {
        self.focus.as_ref().map(|(_, id, _)| id.as_str())
    }

    /// What Return or Space does with the control VoiceOver gave the keyboard: its block, the press.
    pub fn focused_press(&self, front: &str, shown: &str) -> Option<(String, Press)> {
        let target = self.focused_target(front, shown)?;
        Some((target.block.clone(), target.press.clone()?))
    }

    /// What ⌃Return or ⇧F10 does with the control with the keyboard: its menu (a card's).
    pub fn focused_menu(&self, front: &str, shown: &str) -> Option<(String, Press)> {
        let target = self.focused_target(front, shown)?;
        Some((target.block.clone(), target.menu.clone()?))
    }
}

/// The text of an answer as the document reads it (its pieces' elements), for saying it.
fn answer_text(view: &ChatView, feed: &Feed, item: &str) -> String {
    let cx = Cx { feed, view: Some(view), live: &[] };
    let mut parts = Vec::new();
    for b in &view.list.items {
        if matches!(&b.data.spec.kind, BlockKind::Prose { item: i, .. } if i == item) {
            parts.extend(block_nodes(&b.data, &b.key, &cx).iter().map(plain));
        }
    }
    parts.join("\n")
}

/// The NSView of a GPUI window.
pub(crate) fn ns_view(window: &gpui::Window) -> cocoa::base::id {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    match HasWindowHandle::window_handle(window).map(|h| h.as_raw()) {
        Ok(RawWindowHandle::AppKit(h)) => h.ns_view.as_ptr() as cocoa::base::id,
        _ => std::ptr::null_mut(),
    }
}

/// What the window lists for the timeline this frame: its root, its rectangle in the window,
/// and the element with the keyboard when the timeline has it.
pub struct Filled {
    pub root: objc::rc::StrongPtr,
    pub rect: Rect,
    pub focused: Option<objc::rc::StrongPtr>,
}

/// One frame of the timeline's accessibility, after the timeline's own (`prepare`): what
/// readers asked done, the chat in front's elements brought up to date (only the blocks laid
/// out again since), where everything is published, and what is live said. `island` gives a
/// surface's page element (Surfaces::accessible). None while no chat of the list is in front.
pub fn frame(t: &mut super::native::NativeTimeline, window: &mut gpui::Window, cx: &mut gpui::Context<super::native::NativeTimeline>, island: &dyn Fn(&str) -> Option<objc::rc::StrongPtr>) -> Option<Filled> {
    use futures::StreamExt;
    if crate::switches::accessibility() == Some("0") {
        return None;
    }
    let now = super::native::epoch_ms();
    if t.access.tree.is_none() {
        let mut tree = ax::Tree::new();
        if let Some(mut requests) = tree.receiver.take() {
            cx.spawn(async move |this, cx| {
                while let Some(r) = requests.next().await {
                    if this.update(cx, |t, cx| {
                        t.access.queue.push(r);
                        cx.notify();
                    }).is_err() {
                        break;
                    }
                }
            })
            .detach();
        }
        t.access.tree = Some(tree);
    }
    let front = t.front.clone();
    let (rect, left) = *t.drawn_at.get(&front)?;
    // What readers asked, first: a scroll shows in this frame's publish.
    for request in std::mem::take(&mut t.access.queue) {
        asked(t, &front, request, window, cx, now);
    }
    let on = t.access.on(now);
    let zoom = window.zoom();
    let view_ns = ns_view(window);
    let has_keyboard = t.focus.is_focused(window);
    let preview = t.diff.shown_in_window();
    let (Some(view), Some(feed), Some(tree)) = (t.chats.get(&front), t.feed.as_ref(), t.access.tree.as_mut()) else { return None };
    if !on || feed.timeline.selected() != front {
        tree.set_children(&[], &[], &[]);
        tree.publish(view_ns, zoom, (left, rect.y), rect, &[], None, None);
        return Some(Filled { root: tree.root.clone(), rect, focused: None });
    }
    if tree.chat != front {
        tree.begin(&front);
    }
    // The blocks laid out again since they were read, read again; a page's block also when its
    // island comes or goes.
    let live: Vec<String> = t.islands.slots.iter().filter(|s| island(&s.id).is_some()).map(|s| s.item.clone()).collect();
    let doc = Cx { feed, view: Some(view), live: &live };
    let width = (view.row_width * 4.).round() as i32;
    let mut keys = std::collections::HashSet::new();
    for item in &view.list.items {
        keys.insert(item.key.as_str());
        let is_live = matches!(&item.data.spec.kind, BlockKind::Visual { item } if live.contains(item));
        let drawn = item.data.drawn.as_ref().map_or(0, |d| Arc::as_ptr(d) as usize) ^ is_live as usize;
        if tree.is_current(&item.key, drawn, width) {
            continue;
        }
        let nodes = match &item.data.drawn {
            Some(_) => block_nodes(&item.data, &item.key, &doc),
            // Not laid out yet: its place, until the idle layout reaches it.
            None if !matches!(item.data.spec.kind, BlockKind::End) => vec![Node::new(format!("{}/pending", item.key), Kind::Group, "", Rect { x: 0., y: 0., w: view.row_width, h: item.height.max(1.) })],
            None => Vec::new(),
        };
        tree.set_block(&item.key, drawn, width, &nodes, island);
    }
    tree.retain_blocks(&keys);
    // The history's edge while earlier records load, and the button back to the latest away
    // from the end, as the page has them.
    let edge_id = format!("{front}/history-edge");
    let before = if view.loading_older {
        let n = Node::new(edge_id.clone(), Kind::Text, cadrega_i18n::t("shell.timeline.loadingEarlierActivity"), Rect { x: 0., y: super::list::PAD_TOP, w: view.row_width, h: super::list::HISTORY_EDGE });
        vec![tree.set_extra(&n)]
    } else {
        tree.drop_extra(&edge_id);
        Vec::new()
    };
    let jump_id = format!("{front}/jump-latest");
    let shown = view.list.shown();
    let after = if view.foot > 0.5 {
        let end = view.list.items.last().map_or(view.list.content, |l| l.bottom()) - shown;
        let bottom = end.min(rect.h);
        let mut n = Node::new(jump_id.clone(), Kind::Button, cadrega_i18n::t("shell.timeline.scrollToLatest"), Rect { x: view.row_width / 2. - 23., y: bottom - 39. + shown, w: 36., h: 36. });
        n.press = Some(Press::Jump);
        vec![tree.set_extra(&n)]
    } else {
        tree.drop_extra(&jump_id);
        Vec::new()
    };
    // The diff card's preview while it shows: its island's own tree (a tooltip), after the rows,
    // as the page's portal comes after its content.
    let mut after = after;
    if let Some(b) = preview {
        let n = Node::new(format!("{front}/diff-preview"), Kind::Island(super::islands::DIFF_SURFACE.to_string()), "", Rect { x: b.x - left, y: b.y - rect.y + shown, w: b.w, h: b.h });
        after.extend(tree.set_extra_island(&n, island));
    }
    let order: Vec<&str> = view.list.items.iter().map(|i| i.key.as_str()).collect();
    tree.set_children(&order, &before, &after);
    let places: Vec<(&str, f32, f32)> = view.list.items.iter().map(|i| (i.key.as_str(), i.y, i.height)).collect();
    let focused = t.access.focus.as_ref().and_then(|(chat, id, generation)| tree.resolved_element((chat, *generation), &front, feed.timeline.selected(), id)).or_else(|| has_keyboard.then(|| tree.root.clone()));
    let selection = view.selection.ordered().filter(|(a, b)| a != b).map(|(a, b)| ((a.row, a.text, a.at), (b.row, b.text, b.at)));
    tree.publish(view_ns, zoom, (left, rect.y - shown), rect, &places, focused.clone(), selection);
    // What is live, said once.
    let status = status_of(view);
    let answers: Vec<(String, bool)> = feed.timeline.items.values().filter(|i| i.kind == cadrega_core_client::ItemKind::Assistant && i.questionnaire.is_none()).map(|i| (i.id.clone(), i.status == cadrega_core_client::ItemStatus::Running)).collect();
    let text_of = |id: &str| answer_text(view, feed, id);
    for said in t.access.live.frame(&front, status.as_deref(), &answers, &text_of, &view.copied, view.loading_older, now) {
        ax::announce(&said.text, said.polite);
    }
    Some(Filled { root: t.access.tree.as_ref()?.root.clone(), rect, focused })
}

/// Moves the list so that `top..bottom` of its content is in view, 24 px clear of its edges
/// (its top first when it is taller than the view), as the reader's own hand moves it: a move
/// up lets go of the tail, and near the top the list asks for the older page (`List::wants`).
pub fn scroll_into_view<T>(list: &mut super::list::List<T>, top: f32, bottom: f32, now: f64) {
    let (scroll, height) = (list.scroll, list.viewport);
    let dy = if top < scroll + 24. {
        top - scroll - 24.
    } else if bottom > scroll + height - 24. {
        (bottom - scroll - height + 24.).min(top - scroll - 24.)
    } else {
        0.
    };
    if dy != 0. {
        list.read(now);
        list.scroll_by(dy, now);
    }
}

/// Set by the checks: a press that copies is not done (the clipboard is the person's).
pub static NO_CLIPBOARD: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Whether a press copies something (an answer, a message, a plan).
fn copies(t: &super::native::NativeTimeline, front: &str, block: &str, press: &Press) -> bool {
    match press {
        Press::Button(Action::CopyAnswer(_) | Action::CopyMessage(_) | Action::CopyCode { .. }) => true,
        Press::Hit(h) => t.chats.get(front).and_then(|v| v.list.get(block)).and_then(|b| b.data.drawn.as_ref()?.out.as_ref()?.hits.get(*h).map(|hit| matches!(hit.kind, HitKind::CopyAnswer(_) | HitKind::CopyPlan(_) | HitKind::CardAction { go: None, .. }))).unwrap_or(true),
        _ => false,
    }
}

/// What a reader asked, done as the pointer or the keyboard would do it.
/// Done only while the request names what the person saw (ax.rs `Tree::resolve`, the one rule):
/// its element's chat in front and shown by the feed, its tree's generation still the tree's,
/// whatever it asks: a press, a scroll, a focus, a selection. Else it ends here.
fn asked(t: &mut super::native::NativeTimeline, front: &str, asked: ax::Asked, window: &mut gpui::Window, cx: &mut gpui::Context<super::native::NativeTimeline>, now: f64) {
    let ax::Asked { from, request } = asked;
    // `Wanted` (a reader listed the children) names no element: the frame builds the tree.
    let Some(id) = request.id() else {
        cx.notify();
        return;
    };
    let Some((chat, generation)) = from else { return };
    let shown = t.feed.as_ref().map_or("", |feed| feed.timeline.selected());
    let Some(target) = t.access.tree.as_ref().and_then(|tree| tree.resolve((&chat, generation), front, shown, id)).cloned() else { return };
    // A press, one of its custom actions, its «show menu»: each a press of the element's.
    let named = id.to_string();
    let pressed = match &request {
        ax::Request::Press(_) => Some(target.press.clone()),
        ax::Request::Action(_, k) => Some(target.actions.get(*k).cloned()),
        ax::Request::Menu(_) => Some(target.menu.clone()),
        _ => None,
    };
    match request {
        ax::Request::Wanted => {}
        ax::Request::Press(_) | ax::Request::Action(..) | ax::Request::Menu(_) => {
            if let Some(Some(press)) = pressed {
                let block = target.block;
                // A reader's tree offers nothing else; a press is checked again where it acts.
                let out = t.chats.get(front).and_then(|v| v.list.get(&block)).and_then(|b| b.data.drawn.as_ref()).and_then(|d| d.out.clone());
                if !served(t.serves, &press, out.as_deref()) {
                    return;
                }
                if NO_CLIPBOARD.load(std::sync::atomic::Ordering::Relaxed) && copies(t, front, &block, &press) {
                    eprintln!("timeline-a11y: a press that copies ({named}) is not done in a check");
                    return;
                }
                t.access_press(front, &block, press, cx);
            }
        }
        // VoiceOver moved onto it: into view, 24 px clear of the edges, as the reader's own
        // hand moves the list (a move up lets go of the tail); near the top, the older page.
        ax::Request::Scroll(_) => {
            let Some(view) = t.chats.get_mut(front) else { return };
            let Some(block) = view.list.get(&target.block) else { return };
            let (top, bottom) = (block.y + target.frame.y, block.y + target.frame.y + target.frame.h);
            scroll_into_view(&mut view.list, top, bottom, now);
        }
        ax::Request::Focus(id) => {
            if target.press.is_some() {
                // Resolved: given in this tree's generation, for this chat.
                t.access.focus = Some((front.to_string(), id, generation));
                window.focus(&t.focus);
                cx.emit(super::native::Event::Focused);
            }
        }
        ax::Request::Select(_, range) => {
            let ax::Target { block, lines: Some(lines), text: Some(text), .. } = target else { return };
            let Some(view) = t.chats.get_mut(front) else { return };
            let Some(row) = view.list.position(&block) else { return };
            // The range is of the text as the reader last read it. Its block may have been laid
            // out again since (an answer still arriving), so its ends are kept within the text
            // as it is now, on its characters: a copy cuts the text by them.
            let Some(current) = view.list.items[row].data.drawn.as_ref().and_then(|d| d.laid.texts.get(lines.text_box)).map(|t| t.para.text.as_str()) else { return };
            let (a, b) = ax::bytes_of(&text, lines.start, range);
            let at = |at: usize| super::select::Pos { row, text: lines.text_box, at: current.floor_char_boundary(at) };
            view.selection = super::select::Selection { anchor: Some(at(a)), head: Some(at(b)), ..Default::default() };
        }
    }
    cx.notify();
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A card between chats as cards.rs lays it out (v7): two controls that say what they do, by
    /// its record: its head «Apri la chat …» (who and where it stands after a pause), its sheet
    /// «Estendi il messaggio» (its title after a pause), extended or not. Both open the card's menu
    /// (⌃Return, ⇧F10, VoiceOver's «show menu») and offer its acts as custom actions, in the menu's
    /// order; the menu's box and its acts are no control of their own.
    #[test]
    fn a_card_s_two_targets_say_what_they_do_and_reach_its_menu() {
        use super::super::worklog::cards::layout_tests::{band_of, item_to};
        let out = band_of(&[item_to("m1", 1, "out", &["pra"], "task", "Accorcia i giri del catalogo.\n\nCarica le righe a blocchi.")], cadrega_transcript::Direction::Out, 760., &mut Default::default(), &mut Default::default());
        let feed = Feed::new("", "test");
        let nodes = out_nodes("log:band", &out, None, "band", &Cx { feed: &feed, view: None, live: &[] });
        let pressing: Vec<&Node> = nodes.iter().filter(|n| n.press.is_some()).collect();
        assert_eq!(pressing.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(), ["card-head:m1", "card:m1"]);
        let (head, sheet) = (pressing[0], pressing[1]);
        assert_eq!((head.kind.clone(), head.label.as_str(), head.expanded), (Kind::Button, "Apri la chat PR-A · Catalogo BC UPRENT: giri lunghi", None));
        assert!(head.help.as_deref().is_some_and(|h| h.starts_with("Inviato a PR-A · Catalogo BC UPRENT: giri lunghi, inviato · ")), "{:?}", head.help);
        assert_eq!((sheet.kind.clone(), sheet.label.as_str(), sheet.expanded), (Kind::Button, "Estendi il messaggio", Some(false)));
        assert!(sheet.help.as_deref().is_some_and(|h| h.starts_with("Accorcia i giri")), "{:?}", sheet.help);
        for n in [head, sheet] {
            assert!(matches!(n.menu, Some(Press::Hit(h)) if matches!(&out.hits[h].kind, HitKind::CardMenu { item, .. } if item == "m1")), "{}: its menu", n.id);
            let acts: Vec<&str> = n.actions.iter().map(|(name, _)| name.as_str()).collect();
            assert_eq!(acts, ["Vai alla chat", "Estendi", "Copia il messaggio"], "{}", n.id);
            let does: Vec<Option<HitKind>> = n.actions.iter().map(|(_, p)| match p { Press::Hit(h) => Some(out.hits[*h].kind.clone()), _ => None }).collect();
            assert!(matches!(&does[0], Some(HitKind::CardAction { go: Some(peer), .. }) if peer == "pra"));
            assert!(matches!(&does[1], Some(HitKind::Card { open: false, .. })));
            assert!(matches!(&does[2], Some(HitKind::CardAction { go: None, .. })));
        }
    }

    /// ⌃Return and ⇧F10 open the focused control's menu (native.rs `opens_menu`, `focused_menu`):
    /// a card's head's, in the chat and generation its focus was given in.
    #[test]
    fn the_menu_keys_open_the_focused_card_s_menu() {
        let key = |k: &str| super::super::native::opens_menu(&gpui::Keystroke::parse(k).unwrap());
        assert!(key("ctrl-enter") && key("shift-f10"));
        assert!(!key("enter") && !key("cmd-enter") && !key("f10") && !key("ctrl-shift-enter") && !key("space"));
        let mut head = Node::new("card-head:m1", Kind::Button, "Apri la chat PR-A", Rect { x: 0., y: 0., w: 80., h: 20. });
        head.press = Some(Press::Hit(0));
        head.menu = Some(Press::Hit(2));
        let mut access = Access::default();
        let mut tree = ax::Tree::new();
        tree.begin("A");
        tree.set_block("log:band", 1, 600, &[head], &|_| None);
        access.focus = Some(("A".into(), "card-head:m1".into(), tree.generation));
        access.tree = Some(tree);
        assert_eq!(access.focused_menu("A", "A"), Some(("log:band".to_string(), Press::Hit(2))));
        assert_eq!(access.focused_press("A", "A"), Some(("log:band".to_string(), Press::Hit(0))));
        assert_eq!(access.focused_menu("B", "B"), None, "A's focus in B");
    }

    #[test]
    fn a_reader_presses_only_what_its_timeline_serves() {
        use super::super::reader::Serves;
        let link = |href: &str| {
            let mut n = Node::new(href, Kind::Link, href, Rect::default());
            n.href = Some(href.into());
            n.press = Some(Press::Link(href.into()));
            n
        };
        let button = |id: &str, press: Press| {
            let mut n = Node::new(id, Kind::Button, id, Rect::default());
            n.press = Some(press);
            n
        };
        let nodes = || vec![
            button("copy", Press::Button(Action::CopyMessage("m".into()))),
            button("fork", Press::Button(Action::Fork("m".into()))),
            button("chat", Press::Button(Action::OpenChatReference(crate::references::Chip::test("c")))),
            button("edit", Press::Edit("m".into())),
            button("picture", Press::Picture("m".into(), "a".into())),
            button("jump", Press::Jump),
            Node::new("para", Kind::Paragraph, "", Rect::default()).with_children(vec![link("#turn-2"), link("/Users/someone/file.rs"), link("https://example.com")]),
        ];
        let pressing = |nodes: &[Node]| {
            let mut out = Vec::new();
            for n in nodes { n.walk(&mut |n, _| if n.press.is_some() { out.push(n.id.clone()) }); }
            out
        };
        let mut all = nodes();
        reading_only(&mut all, Serves::All, None);
        assert_eq!(pressing(&all), ["copy", "fork", "chat", "edit", "picture", "jump", "#turn-2", "/Users/someone/file.rs", "https://example.com"]);
        let mut read = nodes();
        reading_only(&mut read, Serves::Reading, None);
        assert_eq!(pressing(&read), ["copy", "chat", "jump", "#turn-2"]);
        let mut gone = Vec::new();
        for n in &read { n.walk(&mut |n, _| if n.disabled { gone.push((n.id.clone(), n.href.clone())) }); }
        assert_eq!(gone.iter().map(|g| g.0.as_str()).collect::<Vec<_>>(), ["fork", "edit", "picture", "/Users/someone/file.rs", "https://example.com"]);
        assert!(gone.iter().all(|g| g.1.is_none()), "an address not followed is not said either");
    }

    /// Astra's fourth reading (review-tests/guscio-fourth-focus.py `stale-return`): a focus given
    /// on A; B in front, its tree made with an element of the same id; A back before A's frame
    /// came (the tree still B's). Return on A must not press B's control, nor, once A's tree is
    /// made again, a control of a later generation.
    #[test]
    fn return_presses_the_focused_control_only_in_the_chat_and_generation_it_was_given_in() {
        let mention = |chat: &str| {
            let mut n = Node::new("user:m7/chat", Kind::Button, "Apri la chat allegata", Rect { x: 0., y: 0., w: 80., h: 20. });
            n.press = Some(Press::Button(Action::OpenChatReference(crate::references::Chip::test(&format!("linked-from-{chat}")))));
            n
        };
        let opens = |chat: &str| Some(Press::Button(Action::OpenChatReference(crate::references::Chip::test(&format!("linked-from-{chat}")))));
        let mut access = Access::default();
        let mut tree = ax::Tree::new();
        tree.begin("A");
        tree.set_block("user:m7", 1, 600, &[mention("A")], &|_| None);
        access.focus = Some(("A".into(), "user:m7/chat".into(), tree.generation));
        access.tree = Some(tree);
        // Return in `front`, the feed showing `shown`.
        let pressed = |access: &Access, front: &str, shown: &str| access.focused_press(front, shown).map(|(_, p)| p);
        assert_eq!(pressed(&access, "A", "A"), opens("A"));
        assert_eq!(pressed(&access, "B", "B"), None, "A's focus pressed in B");
        assert_eq!(pressed(&access, "A", "B"), None, "A in front, the feed on B");
        // B in front: its tree made, the same element id.
        let tree = access.tree.as_mut().unwrap();
        tree.begin("B");
        tree.set_block("user:m7", 1, 600, &[mention("B")], &|_| None);
        // A in front again, its frame not come yet (frame() returns before `begin`): the feed
        // still on B, the tree B's.
        assert_eq!(pressed(&access, "A", "B"), None, "Return on A resolved a control from B");
        assert_eq!(pressed(&access, "A", "A"), None, "the feed on A, the tree still B's");
        // A's tree made again: the focus was of an earlier generation, VoiceOver gives it again.
        let tree = access.tree.as_mut().unwrap();
        tree.begin("A");
        tree.set_block("user:m7", 1, 600, &[mention("A")], &|_| None);
        assert_eq!(pressed(&access, "A", "A"), None, "a focus from an older tree of A");
        access.focus = Some(("A".into(), "user:m7/chat".into(), access.tree.as_ref().unwrap().generation));
        assert_eq!(pressed(&access, "A", "A"), opens("A"));
    }

    /// Every road by which an id of the tree becomes an act, listed (Astra's fourth reading:
    /// the fifth road was Return on a focus kept as (chat, id)). Each resolves through
    /// `Tree::resolve`, the one rule; `targets` and `element` are private to ax.rs, so a road can
    /// only be written through it, and a road not listed here fails this test until it is.
    /// - AppKit's press, scroll, focus and selection: `asked`, one `resolve`;
    /// - Return and Space on the focused control (native.rs `focused_press`), ⌃Return and ⇧F10
    ///   on it (native.rs `focused_menu`), and its ring
    ///   (native.rs `ring`): `focused_target`, one `resolve`;
    /// - the element said focused to AppKit: `frame`, one `resolved_element`.
    /// A press is done by `access_press`, called from `asked` and from Return/Space alone.
    #[test]
    fn every_road_from_a_tree_id_to_an_act_goes_through_the_one_rule() {
        fn sources(dir: &std::path::Path, out: &mut Vec<(String, String)>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    sources(&path, out);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    let text = std::fs::read_to_string(&path).unwrap();
                    // The code, not its tests (a file's tests come after its first cfg(test)).
                    let code = text.split("#[cfg(test)]").next().unwrap().to_string();
                    let name = path.strip_prefix(concat!(env!("CARGO_MANIFEST_DIR"), "/src/")).unwrap().display().to_string();
                    out.push((name, code));
                }
            }
        }
        let mut files = Vec::new();
        sources(std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/src")), &mut files);
        let uses = |needle: &str| {
            let mut found: Vec<(String, usize)> = files.iter().map(|(name, code)| (name.clone(), code.matches(needle).count())).filter(|(_, n)| *n > 0).collect();
            found.sort();
            found
        };
        let at = |list: &[(&str, usize)]| list.iter().map(|(f, n)| (f.to_string(), *n)).collect::<Vec<_>>();
        assert_eq!(uses(".resolve(("), at(&[("timeline/access/mod.rs", 2)]), "a road resolving an id of the tree, not listed");
        assert_eq!(uses(".resolved_element(("), at(&[("timeline/access/mod.rs", 1)]));
        assert_eq!(uses(".focused_press("), at(&[("timeline/native.rs", 1)]), "Return and Space alone press the focused control");
        assert_eq!(uses(".focused_menu("), at(&[("timeline/native.rs", 1)]), "⌃Return and ⇧F10 alone open the focused control's menu");
        assert_eq!(uses(".ring("), at(&[("timeline/native.rs", 1)]));
        assert_eq!(uses(".access_press("), at(&[("timeline/access/mod.rs", 1), ("timeline/native.rs", 1)]), "a press done from another road");
        // The table and the elements, only through the rule.
        let ax = &files.iter().find(|(n, _)| n == "timeline/access/ax.rs").unwrap().1;
        assert!(!ax.contains("pub targets") && !ax.contains("pub fn element("), "the tree's table read around the rule");
        assert!(uses(".targets.").iter().all(|(f, _)| f == "timeline/access/ax.rs"), "the tree's table read outside ax.rs");
    }

    use crate::kit::Mode;
    use crate::kit::style::StyleDoc;
    use crate::timeline::markdown::parse;
    use crate::timeline::style::Look;
    use crate::timeline::text::tests::Fixed;

    fn nodes(md: &str) -> Vec<Node> {
        let look = Look::new(Mode::Dark, StyleDoc::flat(), None);
        let (laid, _) = super::super::layout::markdown_at(&mut Fixed, &look, &[parse(md)], 600., 18., 30., look.text);
        laid_nodes("prose:a:0", &laid)
    }

    fn outline(nodes: &[Node]) -> Vec<String> {
        let mut out = Vec::new();
        for n in nodes {
            n.walk(&mut |n, d| out.push(format!("{}{} {:?}", "  ".repeat(d), n.kind.web_role(), n.label)));
        }
        out
    }

    #[test]
    fn markdown_reads_as_the_page_reads_it() {
        let n = nodes("# Title\n\nSome **bold** and a [link](https://example.com) here.\n\n- one\n- two\n  - nested\n\n1. first\n\n> quoted\n\n---\n\n```rust\nfn f() {}\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n- [x] done\n- [ ] todo");
        let o = outline(&n);
        assert_eq!(o[0], "heading \"Title\"");
        assert_eq!(n[0].kind, Kind::Heading(1));
        // A paragraph with a link: its text and the link, in order.
        assert_eq!(o[1], "paragraph \"\"");
        assert_eq!(o[2], "  StaticText \"Some bold and a \"");
        assert_eq!(o[3], "  link \"link\"");
        assert_eq!(n[1].children[1].href.as_deref(), Some("https://example.com"));
        assert_eq!(n[1].children[1].press, Some(Press::Link("https://example.com".into())));
        assert_eq!(o[4], "  StaticText \" here.\"");
        // A list, its items, a nested list inside the second.
        assert_eq!(o[5], "list \"\"");
        assert_eq!(o[6], "  listitem \"\"");
        assert_eq!(o[7], "    StaticText \"one\"");
        assert_eq!(o[9], "    StaticText \"two\"");
        assert_eq!(o[10], "    list \"\"");
        assert!(o.contains(&"blockquote \"\"".to_string()));
        assert!(o.contains(&"separator \"\"".to_string()));
        assert!(o.contains(&"code \"\"".to_string()), "{o:#?}");
        assert!(o.contains(&"  StaticText \"fn f() {}\"".to_string()), "{o:#?}");
        // A table: two rows of two, the first of headers.
        let table = n.iter().find(|n| matches!(n.kind, Kind::Table { .. })).unwrap();
        assert_eq!(table.kind, Kind::Table { rows: 2, cols: 2 });
        assert_eq!(table.children[0].children[0].kind, Kind::Cell { row: 0, col: 0, header: true });
        assert_eq!(table.children[1].children[1].label, "2");
        // Tasks: the box, ticked or not, then the text without the box's character.
        let tasks = n.last().unwrap();
        assert_eq!(tasks.children[0].children[0].kind, Kind::Checkbox(true));
        assert_eq!(tasks.children[0].children[1].label, "done");
        assert_eq!(tasks.children[1].children[0].kind, Kind::Checkbox(false));
    }

    #[test]
    fn ids_stay_when_text_is_added_after() {
        let a = nodes("# T\n\nOne.\n\n- x");
        let b = nodes("# T\n\nOne.\n\n- x\n\nTwo more.");
        let ids = |n: &[Node]| {
            let mut v = Vec::new();
            for n in n {
                n.walk(&mut |n, _| v.push(n.id.clone()));
            }
            v
        };
        let (ia, ib) = (ids(&a), ids(&b));
        assert_eq!(ib[..ia.len()], ia[..]);
        assert!(ia.iter().all(|i| i.starts_with("prose:a:0/")));
        // Unique within the block.
        let set: std::collections::HashSet<_> = ib.iter().collect();
        assert_eq!(set.len(), ib.len());
    }

    #[test]
    fn text_knows_where_each_character_is() {
        let n = nodes("Hello there");
        let lines = n[0].lines.as_ref().unwrap();
        assert_eq!(lines.lines.len(), 1);
        let line = &lines.lines[0];
        // One x per character and one for the end; the Fixed shaper's characters are 10 wide.
        assert_eq!(line.xs.len(), "Hello there".chars().count() + 1);
        assert!(line.xs.windows(2).all(|w| w[1] >= w[0]));
        assert!((line.rect.w - (line.xs[11] - line.xs[0])).abs() < 0.01);
        assert_eq!(n[0].frame, line.rect);
    }

    #[test]
    fn moving_to_an_element_out_of_view_scrolls_to_it_and_near_the_top_reads_the_older_page() {
        use crate::timeline::list::{Item, List, PAD_TOP, Page};
        let mut list: List<()> = List::default();
        list.viewport = 600.;
        list.replace((0..20).map(|i| Item::new(format!("b{i}"), 0., 300., ())).collect(), PAD_TOP);
        assert!(list.pinned && list.scroll == list.max());
        // An element in view: nothing moves.
        let s = list.scroll;
        scroll_into_view(&mut list, s + 100., s + 130., 1_000.);
        assert_eq!(list.scroll, s);
        // The tenth block's text, above the view: it comes 24 px under the top, the tail let go.
        let top = list.get("b10").unwrap().y + 40.;
        scroll_into_view(&mut list, top, top + 30., 2_000.);
        assert_eq!(list.scroll, top - 24.);
        assert!(!list.pinned);
        assert_eq!(list.wants(true, false, 2_000.), None, "far from the top");
        // The first block: near the top, the older page is asked for, as the reader's scroll asks.
        scroll_into_view(&mut list, PAD_TOP, PAD_TOP + 30., 3_000.);
        assert_eq!(list.scroll, PAD_TOP - 24.);
        assert_eq!(list.wants(true, false, 3_000.), Some(Page::Older));
        // Below the view: its bottom 24 px over the view's.
        let b = list.get("b5").unwrap().bottom();
        scroll_into_view(&mut list, b - 30., b, 4_000.);
        assert_eq!(list.scroll, b + 24. - 600.);
    }

    #[test]
    fn live_says_a_status_once_it_holds_and_an_answer_once_it_settles() {
        let mut live = Live::default();
        let none = HashMap::new();
        let text = |_: &str| "Hello world!".to_string();
        let running = [("a".to_string(), true)];
        // Coming in front says nothing of what is there.
        assert!(live.frame("c", Some("Thinking"), &running, &text, &none, false, 0.).is_empty());
        // The same status again: nothing; a new one, only once it has held.
        assert!(live.frame("c", Some("Thinking"), &running, &text, &none, false, 500.).is_empty());
        assert!(live.frame("c", Some("Writing"), &running, &text, &none, false, 3_100.).is_empty());
        let said = live.frame("c", Some("Writing"), &running, &text, &none, false, 4_400.);
        assert_eq!(said, vec![Said { text: "Writing".into(), polite: true }]);
        assert!(live.frame("c", Some("Writing"), &running, &text, &none, false, 9_000.).is_empty());
        // A status that flickers past is never said.
        assert!(live.frame("c", Some("Running ls"), &running, &text, &none, false, 9_100.).is_empty());
        assert!(live.frame("c", Some("Writing"), &running, &text, &none, false, 9_200.).is_empty());
        // The answer settles: said once, whole.
        let done = [("a".to_string(), false)];
        let said = live.frame("c", None, &done, &text, &none, false, 10_000.);
        assert_eq!(said, vec![Said { text: "Hello world!".into(), polite: false }]);
        assert!(live.frame("c", None, &done, &text, &none, false, 10_100.).is_empty());
        // An answer that was done when it came is not news.
        assert!(live.frame("c", None, &[("b".to_string(), false)], &text, &none, false, 10_200.).is_empty());
        // A copy, and the older page loading.
        let copied: HashMap<String, f64> = [("a".to_string(), 12_000.)].into();
        assert_eq!(live.frame("c", None, &[], &text, &copied, true, 11_000.), vec![Said { text: "Copiato".into(), polite: false }, Said { text: "Loading earlier activity".into(), polite: true }]);
        assert!(live.frame("c", None, &[], &text, &copied, true, 11_100.).is_empty());
    }
}
