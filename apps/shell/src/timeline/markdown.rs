//! An assistant's Markdown as the web build reads it (apps/renderer/src/MarkdownContent.tsx:
//! react-markdown with remark-gfm), read with pulldown-cmark into the blocks the timeline
//! lays out. Both are CommonMark; what pulldown-cmark leaves out of GFM is done here: bare
//! URLs and e-mail addresses become links (remark-gfm's autolink literals), and HTML is
//! written as text, as react-markdown escapes it. The text of each run is what the page
//! shows once CSS has collapsed its white space, so a line break, a caret and a copy all
//! count the same characters. `fixtures/markdown.json` holds what the web build makes of
//! the same cases (scripts/shell/timeline-proto/markdown-fixtures.mjs); the tests compare.
use pulldown_cmark::{Alignment, CodeBlockKind, Event, HeadingLevel, Options, Parser, Tag, TagEnd};

/// The placeholder for an atomic inline in a run's text: a task's checkbox.
pub const ATOM: char = '\u{FFFC}';

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Doc {
    pub blocks: Vec<Block>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Block {
    /// `<p>`.
    Paragraph(Inline),
    /// Text with no element of its own: a tight list item's, or HTML written as a block.
    Plain(Inline),
    /// Laid out in a reply only after the core bound a Markdown image to an attachment.
    Picture { width: u32, height: u32 },
    /// `<h1>`…`<h6>`.
    Heading(u8, Inline),
    /// `<pre><code>`: the text as written, with its last newline.
    Code { lang: Option<String>, text: String },
    Quote(Vec<Block>),
    List(List),
    Table(Table),
    Rule,
    /// The native list's (marked): remark-gfm's footnotes, at the doc's end
    /// (`<section class="footnotes">`): its "Footnotes" heading and an ordered list of the
    /// notes referenced, in the order of their first reference, each with its way back.
    Footnotes(Vec<Note>),
}

/// A footnote as the section lists it: its item's id (`user-content-fn-<label>`) and its
/// blocks, the links back (`↩`) at the end of its last paragraph.
#[derive(Clone, Debug, PartialEq)]
pub struct Note {
    pub id: String,
    pub blocks: Vec<Block>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct List {
    pub ordered: bool,
    /// The first item's number; the others count on from it, as `<ol start>` does.
    pub start: u64,
    pub items: Vec<Item>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Item {
    /// A task's box, ticked or not.
    pub task: Option<bool>,
    pub blocks: Vec<Block>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Align {
    None,
    Left,
    Center,
    Right,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Table {
    pub aligns: Vec<Align>,
    pub head: Vec<Inline>,
    pub rows: Vec<Vec<Inline>>,
}

/// How a run of text is marked. `code` and `link` number their element within the
/// inline, so two neighbours stay two boxes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Mark {
    pub strong: bool,
    pub em: bool,
    pub strike: bool,
    pub code: Option<u16>,
    pub link: Option<u16>,
    /// A supporting web source in a reply. Never changes the text or the destination.
    pub citation: Option<u16>,
    /// A line or column suffix in a file reference.
    pub location: bool,
    /// A checkbox, as `ATOM` in the text.
    pub atom: bool,
    /// The native list's (marked): in a `<sup>` (a footnote's reference, a second way back's
    /// number): `font-size: smaller`, `vertical-align: super`.
    pub sup: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Run {
    pub len: usize,
    pub mark: Mark,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Link {
    /// After MarkdownContent's `urlTransform`: an unsafe one is empty.
    pub href: String,
    pub title: Option<String>,
    /// The native list's (marked): a footnote's reference or its way back.
    pub note: Option<NoteLink>,
}

/// A footnote's links as remark-gfm writes them: the reference (`id`
/// `user-content-fnref-<label>`, `-2` on from its second), and the way back from the note
/// (its `aria-label`, "Back to reference 1").
#[derive(Clone, Debug, PartialEq)]
pub enum NoteLink {
    Ref { id: String },
    Back { label: String },
}

/// One block's inline content: its text after white space has collapsed (a hard break is
/// `\n`), and the runs that cover it, in order.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Inline {
    pub text: String,
    pub runs: Vec<Run>,
    pub links: Vec<Link>,
    pub images: Vec<Embed>,
}

/// The range in the text holds the alternative label, a usable link even without a preview.
#[derive(Clone, Debug, PartialEq)]
pub struct Embed {
    pub range: std::ops::Range<usize>,
    pub src: String,
    pub outer: Option<String>,
}

impl Inline {
    pub fn plain(text: &str) -> Inline {
        let mut inline = Inline::default();
        inline.push(text, Mark::default());
        inline
    }

    /// Appends text as it is (white space already settled).
    pub(super) fn push(&mut self, text: &str, mark: Mark) {
        if text.is_empty() {
            return;
        }
        self.text.push_str(text);
        match self.runs.last_mut() {
            Some(run) if run.mark == mark => run.len += text.len(),
            _ => self.runs.push(Run { len: text.len(), mark }),
        }
    }

    /// The runs with their byte ranges.
    pub fn ranges(&self) -> impl Iterator<Item = (std::ops::Range<usize>, Mark)> + '_ {
        let mut at = 0;
        self.runs.iter().map(move |run| {
            let range = at..at + run.len;
            at += run.len;
            (range, run.mark)
        })
    }
}

/// White space as CSS's `white-space: normal` collapses it across the runs of a block:
/// spaces, tabs and line ends become one space, none at the start of a line or before a
/// hard break, none at the end. No-break spaces stay.
struct Collapsing {
    inline: Inline,
    /// A space waits until something visible follows it.
    space: Option<Mark>,
}

impl Collapsing {
    fn new() -> Self {
        Collapsing { inline: Inline::default(), space: None }
    }
    fn text(&mut self, text: &str, mark: Mark) {
        let mut word = String::new();
        for ch in text.chars() {
            if matches!(ch, ' ' | '\t' | '\n' | '\r' | '\u{c}') {
                if !word.is_empty() {
                    self.flush(&word, mark);
                    word.clear();
                }
                let at_line_start = self.inline.text.is_empty() || self.inline.text.ends_with('\n');
                if !at_line_start && self.space.is_none() {
                    self.space = Some(mark);
                }
            } else {
                word.push(ch);
            }
        }
        if !word.is_empty() {
            self.flush(&word, mark);
        }
    }
    fn flush(&mut self, word: &str, mark: Mark) {
        if let Some(space) = self.space.take() {
            self.inline.push(" ", space);
        }
        self.inline.push(word, mark);
    }
    fn hard_break(&mut self, mark: Mark) {
        self.space = None;
        self.inline.push("\n", mark);
    }
    fn atom(&mut self, mark: Mark) {
        if let Some(space) = self.space.take() {
            self.inline.push(" ", space);
        }
        self.inline.push(&ATOM.to_string(), Mark { atom: true, ..mark });
    }
    fn finish(self) -> Inline {
        self.inline
    }
}

/// MarkdownContent's `urlTransform`: local files and evidence as they are, the rest as
/// react-markdown's `defaultUrlTransform` (a protocol other than http(s), irc(s), mailto
/// and xmpp is dropped).
pub fn url_transform(url: &str) -> String {
    if super::links::local_file_link(url).is_some() || super::links::is_evidence(url)
        || (url.contains(':') && matches!(super::links::destination(url), Some(super::links::Destination::Page(_) | super::links::Destination::Relative(_)))) {
        return url.to_string();
    }
    let colon = url.find(':');
    let question = url.find('?');
    let hash = url.find('#');
    let slash = url.find('/');
    let safe = |protocol: &str| ["http", "https", "ircs", "irc", "mailto", "xmpp"].iter().any(|p| p.eq_ignore_ascii_case(protocol));
    match colon {
        None => url.to_string(),
        Some(c) if slash.is_some_and(|s| c > s) || question.is_some_and(|q| c > q) || hash.is_some_and(|h| c > h) => url.to_string(),
        Some(c) if safe(&url[..c]) => url.to_string(),
        Some(_) => String::new(),
    }
}

fn options() -> Options {
    Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS | Options::ENABLE_FOOTNOTES
}

/// A footnote's label as mdast-util-to-hast puts it in an id: its identifier (white space
/// collapsed, case folded) lower-cased and written as a URI (`normalizeUri`).
fn note_id(label: &str) -> String {
    let folded = label.split_whitespace().collect::<Vec<_>>().join(" ").to_uppercase().to_lowercase();
    let mut out = String::new();
    let bytes = folded.as_bytes();
    for (i, &c) in bytes.iter().enumerate() {
        let escaped = c == b'%' && bytes.get(i + 1).is_some_and(u8::is_ascii_hexdigit) && bytes.get(i + 2).is_some_and(u8::is_ascii_hexdigit);
        if escaped || c.is_ascii_alphanumeric() || b"!#$&'()*+,-./:;=?@_~".contains(&c) {
            out.push(c as char);
        } else {
            out.push_str(&format!("%{c:02X}"));
        }
    }
    out
}

/// What a container is building.
enum Frame {
    Blocks(Vec<Block>),
    Quote(Vec<Block>),
    List { ordered: bool, start: u64, items: Vec<Item> },
    Item { task: Option<bool>, blocks: Vec<Block> },
    Table { aligns: Vec<Align>, head: Vec<Inline>, rows: Vec<Vec<Inline>>, row: Vec<Inline>, in_head: bool },
    /// A footnote's definition, kept apart for the section at the end.
    Note { label: String, blocks: Vec<Block> },
}

/// Inline text being gathered, and what it becomes.
enum Leaf {
    Paragraph,
    Plain,
    Heading(u8),
    Cell,
    Html,
}

struct Builder {
    stack: Vec<Frame>,
    leaf: Option<(Leaf, Collapsing)>,
    marks: Vec<Mark>,
    code: Option<(Option<String>, String)>,
    /// A task's box, until the item's first text takes it.
    task: Option<bool>,
    next_code: u16,
    /// Plain text waiting for the next event: the parser splits text at characters that
    /// could have been markup (`_`, `(`), and an autolink must see it whole.
    pending: Option<(String, Mark)>,
    /// Footnotes: the definitions by label, the labels in the order of their first reference,
    /// and how many references each has had.
    notes: Vec<(String, Vec<Block>)>,
    note_order: Vec<String>,
    note_counts: std::collections::HashMap<String, usize>,
}

impl Builder {
    fn mark(&self) -> Mark {
        self.marks.last().copied().unwrap_or_default()
    }

    fn push_block(&mut self, block: Block) {
        match self.stack.last_mut() {
            Some(Frame::Blocks(blocks) | Frame::Quote(blocks) | Frame::Item { blocks, .. } | Frame::Note { blocks, .. }) => blocks.push(block),
            _ => {}
        }
    }

    /// Text outside a paragraph: a tight item's, or a block of HTML's.
    fn ensure_leaf(&mut self, kind: Leaf) {
        if self.leaf.is_none() {
            self.leaf = Some((kind, Collapsing::new()));
            self.marks.clear();
            self.next_code = 0;
        }
    }

    fn end_leaf(&mut self) {
        self.flush_text();
        let Some((kind, collapsing)) = self.leaf.take() else { return };
        let inline = collapsing.finish();
        let block = match kind {
            Leaf::Paragraph => Block::Paragraph(inline),
            Leaf::Plain | Leaf::Html => Block::Plain(inline),
            Leaf::Heading(level) => Block::Heading(level, inline),
            Leaf::Cell => {
                if let Some(Frame::Table { row, .. }) = self.stack.last_mut() {
                    row.push(inline);
                }
                return;
            }
        };
        // An item's text with nothing in it stays out, as an empty `<li>`.
        if let Block::Plain(inline) = &block
            && inline.text.is_empty()
        {
            return;
        }
        self.push_block(block);
    }

    fn start_leaf(&mut self, kind: Leaf) {
        self.end_leaf();
        self.leaf = Some((kind, Collapsing::new()));
        self.marks.clear();
        self.next_code = 0;
        self.take_task();
    }

    /// A task's box goes first in the item's first text, followed by a space.
    fn take_task(&mut self) {
        if let Some(checked) = self.task.take() {
            let (_, leaf) = self.leaf.as_mut().unwrap();
            leaf.atom(Mark::default());
            leaf.text(" ", Mark::default());
            if let Some(Frame::Item { task, .. }) = self.stack.last_mut() {
                *task = Some(checked);
            }
        }
    }

    fn text(&mut self, text: &str) {
        if self.leaf.is_none() {
            self.ensure_leaf(Leaf::Plain);
            self.take_task();
        }
        let mark = self.mark();
        if mark.code.is_some() || mark.link.is_some() {
            self.flush_text();
            self.leaf.as_mut().unwrap().1.text(text, mark);
            return;
        }
        match &mut self.pending {
            Some((pending, m)) if *m == mark => pending.push_str(text),
            _ => {
                self.flush_text();
                self.pending = Some((text.to_string(), mark));
            }
        }
    }

    fn flush_text(&mut self) {
        if let Some((text, mark)) = self.pending.take()
            && let Some((_, leaf)) = self.leaf.as_mut()
        {
            autolink(leaf, &text, mark);
        }
    }
}

/// remark-gfm's autolink literals: `https://…`, `http://…`, `www.…` and e-mail addresses
/// in plain text become links, their trailing punctuation left out.
fn autolink(leaf: &mut Collapsing, text: &str, mark: Mark) {
    let mut rest = text;
    while let Some((start, end, href)) = find_autolink(rest) {
        leaf.text(&rest[..start], mark);
        let link = leaf.inline.links.len() as u16;
        leaf.inline.links.push(Link { href, title: None, note: None });
        leaf.text(&rest[start..end], Mark { link: Some(link), ..mark });
        rest = &rest[end..];
    }
    leaf.text(rest, mark);
}

/// The first autolink literal in `text`: its byte range and its address.
fn find_autolink(text: &str) -> Option<(usize, usize, String)> {
    let bytes = text.as_bytes();
    let boundary = |i: usize| i == 0 || matches!(bytes[i - 1], b' ' | b'\t' | b'\n' | b'(' | b'*' | b'_' | b'~' | b'"' | b'\'' | b'<');
    let mut i = 0;
    while i < bytes.len() {
        let lower = |n: usize| text.get(i..i + n).map(|s| s.to_ascii_lowercase());
        let found = if boundary(i) && (lower(8).as_deref() == Some("https://") || lower(7).as_deref() == Some("http://")) {
            let scheme = if lower(8).as_deref() == Some("https://") { 8 } else { 7 };
            url_end(text, i + scheme).map(|end| (i, end, text[i..end].to_string()))
        } else if boundary(i) && lower(4).as_deref() == Some("www.") {
            url_end(text, i + 4).filter(|&end| text[i + 4..end].contains(|c: char| c.is_alphanumeric())).map(|end| (i, end, format!("http://{}", &text[i..end])))
        } else if bytes[i] == b'@' {
            email(text, i)
        } else {
            None
        };
        if let Some(found) = found {
            return Some(found);
        }
        i += text[i..].chars().next().map_or(1, char::len_utf8);
    }
    None
}

/// Where a URL starting with its domain at `from` ends: at white space or `<`, less the
/// trailing punctuation GFM leaves out and a `)` with no `(` of its own.
fn url_end(text: &str, from: usize) -> Option<usize> {
    let rest = &text[from..];
    let len = rest.find(|c: char| c.is_whitespace() || c == '<').unwrap_or(rest.len());
    let mut end = from + len;
    // The domain: letters, digits, `-`, `_` and `.`, at least one character.
    let domain = text[from..end].find(|c: char| !(c.is_alphanumeric() || matches!(c, '-' | '_' | '.'))).unwrap_or(end - from);
    if domain == 0 {
        return None;
    }
    loop {
        let tail = &text[from..end];
        let Some(last) = tail.chars().last() else { return None };
        if matches!(last, '?' | '!' | '.' | ',' | ':' | '*' | '_' | '~' | '"' | '\'') {
            end -= last.len_utf8();
        } else if last == ')' && tail.matches('(').count() < tail.matches(')').count() {
            end -= 1;
        } else if last == ';' {
            // `&amp;`-like endings are an entity, not the URL's.
            let amp = tail.rfind('&');
            match amp {
                Some(a) if tail[a + 1..tail.len() - 1].chars().all(|c| c.is_ascii_alphanumeric()) => end = from + a,
                _ => end -= 1,
            }
        } else {
            break;
        }
        if end <= from {
            return None;
        }
    }
    Some(end)
}

/// An e-mail address around the `@` at `at`.
fn email(text: &str, at: usize) -> Option<(usize, usize, String)> {
    let local = text[..at].char_indices().rev().take_while(|(_, c)| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '+')).last()?.0;
    let after = &text[at + 1..];
    let mut end = after.find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))).unwrap_or(after.len());
    while end > 0 && matches!(after.as_bytes()[end - 1], b'.' | b'-' | b'_') {
        end -= 1;
    }
    let domain = &after[..end];
    if !domain.contains('.') || local == at {
        return None;
    }
    let end = at + 1 + end;
    Some((local, end, format!("mailto:{}", &text[local..end])))
}

fn level(level: HeadingLevel) -> u8 {
    match level {
        HeadingLevel::H1 => 1,
        HeadingLevel::H2 => 2,
        HeadingLevel::H3 => 3,
        HeadingLevel::H4 => 4,
        HeadingLevel::H5 => 5,
        HeadingLevel::H6 => 6,
    }
}

/// The whole text, as the web build parses a settled answer.
pub fn parse(text: &str) -> Doc {
    let mut b = Builder { stack: vec![Frame::Blocks(Vec::new())], leaf: None, marks: Vec::new(), code: None, task: None, next_code: 0, pending: None, notes: Vec::new(), note_order: Vec::new(), note_counts: Default::default() };
    let mut next_link: u16 = 0;
    let mut events = Parser::new_ext(text, options());
    while let Some(event) = events.next() {
        if !matches!(event, Event::Text(_) | Event::SoftBreak) {
            b.flush_text();
        }
        match event {
            Event::Start(tag) => match tag {
                Tag::Paragraph => b.start_leaf(Leaf::Paragraph),
                Tag::Heading { level: l, .. } => b.start_leaf(Leaf::Heading(level(l))),
                Tag::BlockQuote(_) => {
                    b.end_leaf();
                    b.stack.push(Frame::Quote(Vec::new()));
                }
                Tag::CodeBlock(kind) => {
                    b.end_leaf();
                    let lang = match kind {
                        CodeBlockKind::Fenced(info) => info.split_whitespace().next().map(str::to_string),
                        CodeBlockKind::Indented => None,
                    };
                    b.code = Some((lang, String::new()));
                }
                Tag::HtmlBlock => b.start_leaf(Leaf::Html),
                Tag::List(start) => {
                    b.end_leaf();
                    b.stack.push(Frame::List { ordered: start.is_some(), start: start.unwrap_or(1), items: Vec::new() });
                }
                Tag::Item => {
                    b.end_leaf();
                    b.stack.push(Frame::Item { task: None, blocks: Vec::new() });
                }
                Tag::Table(aligns) => {
                    b.end_leaf();
                    let aligns = aligns
                        .into_iter()
                        .map(|a| match a {
                            Alignment::None => Align::None,
                            Alignment::Left => Align::Left,
                            Alignment::Center => Align::Center,
                            Alignment::Right => Align::Right,
                        })
                        .collect();
                    b.stack.push(Frame::Table { aligns, head: Vec::new(), rows: Vec::new(), row: Vec::new(), in_head: false });
                }
                Tag::TableHead => {
                    if let Some(Frame::Table { in_head, .. }) = b.stack.last_mut() {
                        *in_head = true;
                    }
                }
                Tag::TableRow => {}
                Tag::TableCell => b.start_leaf(Leaf::Cell),
                Tag::Emphasis | Tag::Strong | Tag::Strikethrough => {
                    // Changed by the work log (marked): a tight item's text box opens on its
                    // first text and clears the marks, so "1. **Corpus.** …" lost its bold;
                    // opened here first, as a link is.
                    if b.leaf.is_none() {
                        b.ensure_leaf(Leaf::Plain);
                        b.take_task();
                    }
                    let mut mark = b.mark();
                    match tag {
                        Tag::Emphasis => mark.em = true,
                        Tag::Strong => mark.strong = true,
                        _ => mark.strike = true,
                    }
                    b.marks.push(mark);
                }
                Tag::Link { dest_url, title, .. } => {
                    if b.leaf.is_none() {
                        b.ensure_leaf(Leaf::Plain);
                        b.take_task();
                    }
                    let (_, leaf) = b.leaf.as_mut().unwrap();
                    let id = leaf.inline.links.len() as u16;
                    leaf.inline.links.push(Link { href: url_transform(&dest_url), title: (!title.is_empty()).then(|| title.to_string()), note: None });
                    next_link = next_link.max(id + 1);
                    b.marks.push(Mark { link: Some(id), ..b.mark() });
                }
                Tag::Image { dest_url, .. } => {
                    // The alt may itself contain formatting. Keep its words, never the nested
                    // controls. A surrounding link is the image's only click target.
                    let mut alt = String::new();
                    let mut depth = 1;
                    for part in events.by_ref() {
                        match part {
                            Event::Start(Tag::Image { .. }) => depth += 1,
                            Event::End(TagEnd::Image) => {
                                depth -= 1;
                                if depth == 0 { break; }
                            }
                            Event::Text(s) | Event::Code(s) => alt.push_str(&s),
                            Event::SoftBreak | Event::HardBreak => alt.push(' '),
                            _ => {}
                        }
                    }
                    b.ensure_leaf(Leaf::Plain);
                    b.take_task();
                    let mut mark = b.mark();
                    let (_, leaf) = b.leaf.as_mut().unwrap();
                    let outer = mark.link.and_then(|id| leaf.inline.links.get(id as usize)).map(|l| l.href.clone());
                    let src = url_transform(&dest_url);
                    if mark.link.is_none() && !src.is_empty() {
                        mark.link = Some(leaf.inline.links.len() as u16);
                        leaf.inline.links.push(Link { href: src.clone(), title: None, note: None });
                    }
                    let start = leaf.inline.text.len();
                    leaf.text(if alt.trim().is_empty() { "Immagine" } else { alt.trim() }, mark);
                    leaf.inline.images.push(Embed { range: start..leaf.inline.text.len(), src, outer });
                }
                Tag::FootnoteDefinition(label) => {
                    b.end_leaf();
                    b.stack.push(Frame::Note { label: note_id(&label), blocks: Vec::new() });
                }
                _ => b.marks.push(b.mark()),
            },
            Event::End(end) => match end {
                TagEnd::Paragraph | TagEnd::Heading(_) | TagEnd::HtmlBlock => b.end_leaf(),
                TagEnd::TableCell => b.end_leaf(),
                TagEnd::CodeBlock => {
                    if let Some((lang, text)) = b.code.take() {
                        b.push_block(Block::Code { lang, text });
                    }
                }
                TagEnd::BlockQuote(_) => {
                    b.end_leaf();
                    if let Some(Frame::Quote(blocks)) = b.stack.pop() {
                        b.push_block(Block::Quote(blocks));
                    }
                }
                TagEnd::Item => {
                    b.end_leaf();
                    b.task = None;
                    if let Some(Frame::Item { task, blocks }) = b.stack.pop()
                        && let Some(Frame::List { items, .. }) = b.stack.last_mut()
                    {
                        items.push(Item { task, blocks });
                    }
                }
                TagEnd::List(_) => {
                    b.end_leaf();
                    if let Some(Frame::List { ordered, start, items }) = b.stack.pop() {
                        b.push_block(Block::List(List { ordered, start, items }));
                    }
                }
                TagEnd::TableHead | TagEnd::TableRow => {
                    if let Some(Frame::Table { head, rows, row, in_head, .. }) = b.stack.last_mut() {
                        let cells = std::mem::take(row);
                        if *in_head {
                            *head = cells;
                            *in_head = false;
                        } else {
                            rows.push(cells);
                        }
                    }
                }
                TagEnd::Table => {
                    if let Some(Frame::Table { aligns, head, rows, .. }) = b.stack.pop() {
                        b.push_block(Block::Table(Table { aligns, head, rows }));
                    }
                }
                TagEnd::FootnoteDefinition => {
                    b.end_leaf();
                    if let Some(Frame::Note { label, blocks }) = b.stack.pop()
                        && !b.notes.iter().any(|(l, _)| *l == label)
                    {
                        b.notes.push((label, blocks));
                    }
                }
                _ => {
                    b.marks.pop();
                }
            },
            Event::Text(text) => {
                if let Some((_, code)) = b.code.as_mut() {
                    code.push_str(&text);
                } else {
                    b.text(&text);
                }
            }
            Event::Code(text) => {
                if b.leaf.is_none() {
                    b.ensure_leaf(Leaf::Plain);
                    b.take_task();
                }
                let id = b.next_code;
                b.next_code += 1;
                let mark = Mark { code: Some(id), ..b.mark() };
                b.leaf.as_mut().unwrap().1.text(&text, mark);
            }
            Event::Html(text) | Event::InlineHtml(text) => {
                if b.leaf.is_none() {
                    b.ensure_leaf(Leaf::Html);
                }
                let mark = b.mark();
                b.leaf.as_mut().unwrap().1.text(&text, mark);
            }
            Event::FootnoteReference(label) => {
                // `<sup><a href="#user-content-fn-1" id="user-content-fnref-1">1</a></sup>`: the
                // number is the note's place among those referenced.
                if b.leaf.is_none() {
                    b.ensure_leaf(Leaf::Plain);
                    b.take_task();
                }
                let id = note_id(&label);
                let n = match b.note_order.iter().position(|l| *l == id) {
                    Some(i) => i + 1,
                    None => {
                        b.note_order.push(id.clone());
                        b.note_order.len()
                    }
                };
                let count = b.note_counts.entry(id.clone()).or_insert(0);
                *count += 1;
                let anchor = if *count > 1 { format!("user-content-fnref-{id}-{count}") } else { format!("user-content-fnref-{id}") };
                let outer = b.mark();
                let (_, leaf) = b.leaf.as_mut().unwrap();
                let link = leaf.inline.links.len() as u16;
                leaf.inline.links.push(Link { href: format!("#user-content-fn-{id}"), title: None, note: Some(NoteLink::Ref { id: anchor }) });
                let mark = Mark { link: Some(link), sup: true, ..outer };
                leaf.text(&n.to_string(), mark);
            }
            Event::SoftBreak => b.text("\n"),
            Event::HardBreak => {
                let mark = b.mark();
                if let Some((_, leaf)) = b.leaf.as_mut() {
                    leaf.hard_break(mark);
                }
            }
            Event::Rule => {
                b.end_leaf();
                b.push_block(Block::Rule);
            }
            Event::TaskListMarker(checked) => {
                b.task = Some(checked);
                // In a loose item the paragraph has opened already: the box goes first in it.
                if b.leaf.as_ref().is_some_and(|(_, l)| l.inline.text.is_empty()) {
                    b.take_task();
                }
            }
            _ => {}
        }
    }
    b.end_leaf();
    let footnotes = footnotes(&mut b);
    match b.stack.pop() {
        Some(Frame::Blocks(mut blocks)) => {
            blocks.extend(footnotes);
            Doc { blocks }
        }
        _ => Doc::default(),
    }
}

/// mdast-util-to-hast's footer: the notes referenced, in order, each with a way back to
/// every reference (`↩`, `↩<sup>2</sup>`…, a space apart) after its last paragraph's text, or
/// after its blocks when the last is not a paragraph. A note never referenced is left out.
fn footnotes(b: &mut Builder) -> Option<Block> {
    let mut notes = Vec::new();
    for (k, id) in b.note_order.iter().enumerate() {
        let Some((_, blocks)) = b.notes.iter().find(|(l, _)| l == id) else { continue };
        let mut blocks = blocks.clone();
        let mut back = Inline::default();
        for i in 1..=b.note_counts.get(id).copied().unwrap_or(0) {
            if i > 1 {
                back.push(" ", Mark::default());
            }
            let link = back.links.len() as u16;
            let href = if i > 1 { format!("#user-content-fnref-{id}-{i}") } else { format!("#user-content-fnref-{id}") };
            let label = if i > 1 { cadrega_i18n::tf("shell.timeline.backToReferenceIndex", &[("value", &(k + 1).to_string()), ("i", &(i).to_string())]) } else { cadrega_i18n::tf("shell.timeline.backToReference", &[("value", &(k + 1).to_string())]) };
            back.links.push(Link { href, title: None, note: Some(NoteLink::Back { label }) });
            back.push("↩", Mark { link: Some(link), ..Mark::default() });
            if i > 1 {
                back.push(&i.to_string(), Mark { link: Some(link), sup: true, ..Mark::default() });
            }
        }
        match blocks.last_mut() {
            Some(Block::Paragraph(p)) => {
                if !p.text.ends_with(' ') {
                    p.push(" ", Mark::default());
                }
                append(p, back);
            }
            _ => blocks.push(Block::Plain(back)),
        }
        notes.push(Note { id: format!("user-content-fn-{id}"), blocks });
    }
    (!notes.is_empty()).then_some(Block::Footnotes(notes))
}

/// One inline after another, the second's links numbered on from the first's.
fn append(to: &mut Inline, from: Inline) {
    let shift = to.links.len() as u16;
    let ranges: Vec<(std::ops::Range<usize>, Mark)> = from.ranges().collect();
    for (range, mut mark) in ranges {
        mark.link = mark.link.map(|l| l + shift);
        to.push(&from.text[range], mark);
    }
    to.links.extend(from.links);
}

/// Markdown while it is written, as `StreamingMarkdown` shows it: each block of
/// `streamingBlocks` parsed on its own, and a fence still open shown as the code so far.
pub fn parse_streaming(text: &str) -> Vec<Doc> {
    let blocks = super::streaming::streaming_blocks(text);
    let last = blocks.len().saturating_sub(1);
    blocks
        .iter()
        .enumerate()
        .map(|(i, block)| match &block.open_fence {
            Some(code) if i == last => Doc { blocks: vec![Block::Code { lang: None, text: code.clone() }] },
            _ => parse(&block.text),
        })
        .collect()
}

/// The doc as react-markdown writes it to HTML, for the tests to hold it to the web's.
#[cfg(test)]
pub fn to_html(doc: &Doc) -> String {
    fn escape(text: &str) -> String {
        text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#x27;")
    }
    fn inline(out: &mut String, inline: &Inline) {
        // Elements open and close as the marks change, outermost link, then strong, em, del, code.
        let mut open: Vec<(&'static str, Mark)> = Vec::new();
        let mut current = Mark::default();
        for (range, mark) in inline.ranges() {
            if mark != current {
                while let Some((tag, _)) = open.pop() {
                    out.push_str(&format!("</{tag}>"));
                }
                // A reference's `<sup>` holds its link; a way back's number is in its link.
                let note_ref = mark.link.is_some_and(|l| matches!(inline.links[l as usize].note, Some(NoteLink::Ref { .. })));
                if mark.sup && note_ref {
                    out.push_str("<sup>");
                    open.push(("sup", mark));
                }
                if let Some(l) = mark.link {
                    let link = &inline.links[l as usize];
                    out.push_str(&format!("<a href=\"{}\"", escape(&link.href)));
                    if let Some(title) = &link.title {
                        out.push_str(&format!(" title=\"{}\"", escape(title)));
                    }
                    match &link.note {
                        Some(NoteLink::Ref { id }) => out.push_str(&format!(" id=\"{id}\" data-footnote-ref=\"true\" aria-describedby=\"footnote-label\"")),
                        Some(NoteLink::Back { label }) => out.push_str(&format!(" data-footnote-backref=\"\" aria-label=\"{label}\" class=\"data-footnote-backref\"")),
                        None => {}
                    }
                    out.push('>');
                    open.push(("a", mark));
                }
                if mark.sup && !note_ref {
                    out.push_str("<sup>");
                    open.push(("sup", mark));
                }
                for (on, tag) in [(mark.strong, "strong"), (mark.em, "em"), (mark.strike, "del"), (mark.code.is_some(), "code")] {
                    if on {
                        out.push_str(&format!("<{tag}>"));
                        open.push((tag, mark));
                    }
                }
                current = mark;
            }
            let text = &inline.text[range];
            if mark.atom {
                continue;
            }
            out.push_str(&escape(text).replace('\n', "<br/>"));
        }
        while let Some((tag, _)) = open.pop() {
            out.push_str(&format!("</{tag}>"));
        }
    }
    fn blocks(out: &mut String, list: &[Block]) {
        for block in list {
            match block {
                Block::Paragraph(i) => {
                    out.push_str("<p>");
                    inline(out, i);
                    out.push_str("</p>");
                }
                Block::Plain(i) => inline(out, i),
                Block::Heading(l, i) => {
                    out.push_str(&format!("<h{l}>"));
                    inline(out, i);
                    out.push_str(&format!("</h{l}>"));
                }
                Block::Code { lang, text } => {
                    match lang {
                        Some(lang) => out.push_str(&format!("<pre><code class=\"language-{}\">", escape(lang))),
                        None => out.push_str("<pre><code>"),
                    }
                    out.push_str(&escape(text));
                    out.push_str("</code></pre>");
                }
                Block::Quote(b) => {
                    out.push_str("<blockquote>");
                    blocks(out, b);
                    out.push_str("</blockquote>");
                }
                Block::Rule => out.push_str("<hr/>"),
                Block::Picture { .. } => unreachable!("a bound preview exists only during layout"),
                Block::Footnotes(notes) => {
                    out.push_str("<section data-footnotes=\"true\" class=\"footnotes\"><h2 class=\"sr-only\" id=\"footnote-label\">Footnotes</h2><ol>");
                    for note in notes {
                        out.push_str(&format!("<li id=\"{}\">", note.id));
                        blocks(out, &note.blocks);
                        out.push_str("</li>");
                    }
                    out.push_str("</ol></section>");
                }
                Block::List(list) => {
                    let tag = if list.ordered { "ol" } else { "ul" };
                    let tasks = list.items.iter().any(|i| i.task.is_some());
                    out.push_str(&format!("<{tag}"));
                    if list.ordered && list.start != 1 {
                        out.push_str(&format!(" start=\"{}\"", list.start));
                    }
                    if tasks {
                        out.push_str(" class=\"contains-task-list\"");
                    }
                    out.push('>');
                    for item in &list.items {
                        out.push_str(if item.task.is_some() { "<li class=\"task-list-item\">" } else { "<li>" });
                        if let Some(checked) = item.task {
                            // The box sits in the item's first text, where the atom is.
                            let input = if checked { "<input type=\"checkbox\" disabled=\"\" checked=\"\"/>" } else { "<input type=\"checkbox\" disabled=\"\"/>" };
                            let mut inner = String::new();
                            blocks(&mut inner, &item.blocks);
                            match inner.strip_prefix("<p>") {
                                Some(rest) => out.push_str(&format!("<p>{input}{rest}")),
                                None => out.push_str(&format!("{input}{inner}")),
                            }
                        } else {
                            blocks(out, &item.blocks);
                        }
                        out.push_str("</li>");
                    }
                    out.push_str(&format!("</{tag}>"));
                }
                Block::Table(t) => {
                    let style = |i: usize| match t.aligns.get(i) {
                        Some(Align::Left) => " style=\"text-align:left\"",
                        Some(Align::Center) => " style=\"text-align:center\"",
                        Some(Align::Right) => " style=\"text-align:right\"",
                        _ => "",
                    };
                    out.push_str("<table><thead><tr>");
                    for (i, cell) in t.head.iter().enumerate() {
                        out.push_str(&format!("<th{}>", style(i)));
                        inline(out, cell);
                        out.push_str("</th>");
                    }
                    out.push_str("</tr></thead>");
                    if !t.rows.is_empty() {
                        out.push_str("<tbody>");
                        for row in &t.rows {
                            out.push_str("<tr>");
                            for (i, cell) in row.iter().enumerate() {
                                out.push_str(&format!("<td{}>", style(i)));
                                inline(out, cell);
                                out.push_str("</td>");
                            }
                            out.push_str("</tr>");
                        }
                        out.push_str("</tbody>");
                    }
                    out.push_str("</table>");
                }
            }
        }
    }
    let mut out = String::new();
    blocks(&mut out, &doc.blocks);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(serde::Deserialize)]
    struct Fixtures {
        cases: Vec<Case>,
        prefixes: Vec<Prefix>,
    }
    #[derive(serde::Deserialize)]
    struct Case {
        name: String,
        markdown: String,
        html: String,
        streaming: Vec<Streamed>,
    }
    #[derive(serde::Deserialize)]
    struct Prefix {
        text: String,
        blocks: Vec<Streamed>,
    }
    #[derive(serde::Deserialize, Debug, PartialEq)]
    struct Streamed {
        text: String,
        #[serde(rename = "openFence")]
        open_fence: Option<String>,
    }

    fn fixtures() -> Fixtures {
        serde_json::from_str(include_str!("fixtures/markdown.json")).unwrap()
    }

    /// The page an HTML string makes, written flat: block elements as tags, inline text as
    /// runs `[marks]text` with white space collapsed as CSS collapses it, so two markups
    /// that draw the same compare equal (nesting order, split runs, newlines between tags).
    fn flatten(html: &str) -> String {
        fn decode(text: &str) -> String {
            text.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#x27;", "'").replace("&amp;", "&")
        }
        let mut out = String::new();
        // The inline runs since the last block boundary: (marks, text).
        let mut runs: Vec<(String, String)> = Vec::new();
        let mut marks: Vec<String> = Vec::new();
        let mut in_pre = false;
        let flush = |runs: &mut Vec<(String, String)>, out: &mut String| {
            let mut collapsed: Vec<(String, String)> = Vec::new();
            let mut space = false;
            let mut started = false;
            for (mark, text) in runs.drain(..) {
                for ch in text.chars() {
                    if ch == ' ' || ch == '\n' || ch == '\t' {
                        space = started;
                        continue;
                    }
                    // A break ends a line: the spaces around it are not drawn.
                    if ch == '\u{1}' {
                        space = false;
                    }
                    if space {
                        match collapsed.last_mut() {
                            Some((m, t)) if *m == mark => t.push(' '),
                            _ => collapsed.push((mark.clone(), " ".into())),
                        }
                        space = false;
                    }
                    match collapsed.last_mut() {
                        Some((m, t)) if *m == mark => t.push(ch),
                        _ => collapsed.push((mark.clone(), ch.to_string())),
                    }
                    started = ch != '\u{1}';
                }
            }
            for (mark, text) in collapsed {
                out.push_str(&format!("[{mark}]{text}"));
            }
        };
        let mut rest = html;
        while !rest.is_empty() {
            if let Some(after) = rest.strip_prefix('<') {
                let close = after.find('>').unwrap();
                let tag = &after[..close];
                rest = &after[close + 1..];
                let name = tag.trim_start_matches('/').split([' ', '/']).next().unwrap_or("").to_string();
                let closing = tag.starts_with('/');
                match name.as_str() {
                    "strong" | "em" | "del" | "a" | "code" if !in_pre => {
                        if closing {
                            marks.pop();
                        } else {
                            let label = if name == "a" { format!("a {}", tag.trim_start_matches('a').trim()) } else { name.clone() };
                            marks.push(label);
                        }
                    }
                    "br" => runs.push((String::new(), "\u{1}".into())),
                    "input" => runs.push((String::new(), format!("<{}>", tag.trim_end_matches('/')))),
                    "code" => {}
                    _ => {
                        flush(&mut runs, &mut out);
                        if name == "pre" {
                            in_pre = !closing;
                        }
                        out.push_str(&format!("<{}>", tag.trim_end_matches('/')));
                    }
                }
                continue;
            }
            let end = rest.find('<').unwrap_or(rest.len());
            let text = decode(&rest[..end]);
            rest = &rest[end..];
            if in_pre {
                out.push_str(&text);
            } else {
                let mut sorted = marks.clone();
                sorted.sort();
                runs.push((sorted.join(";"), text));
            }
        }
        flush(&mut runs, &mut out);
        // A break is a line's end: no space on either side of it.
        out.replace('\u{1}', "<br>")
    }

    /// External image URLs stay links here, unlike the web fixture's automatic preload.
    const SKIPPED: &[&str] = &["images"];

    #[test]
    fn the_web_builds_markup_is_matched() {
        let mut failed = Vec::new();
        for case in fixtures().cases {
            if SKIPPED.contains(&case.name.as_str()) {
                continue;
            }
            let ours = flatten(&to_html(&parse(&case.markdown)));
            let web = flatten(&case.html);
            if ours != web {
                failed.push(format!("{}:\n  web:  {web}\n  ours: {ours}", case.name));
            }
        }
        assert!(failed.is_empty(), "{}", failed.join("\n"));
    }

    #[test]
    fn streaming_blocks_split_as_the_web_does() {
        let f = fixtures();
        for case in &f.cases {
            let ours: Vec<Streamed> = crate::timeline::streaming::streaming_blocks(&case.markdown).into_iter().map(|b| Streamed { text: b.text, open_fence: b.open_fence }).collect();
            assert_eq!(ours, case.streaming, "{}", case.name);
        }
        for prefix in &f.prefixes {
            let ours: Vec<Streamed> = crate::timeline::streaming::streaming_blocks(&prefix.text).into_iter().map(|b| Streamed { text: b.text, open_fence: b.open_fence }).collect();
            assert_eq!(ours, prefix.blocks, "{:?}", prefix.text);
        }
    }

    #[test]
    fn white_space_collapses_as_css_does() {
        let doc = parse("a  b\n  c `  d  ` e\\\n  f");
        let Block::Paragraph(inline) = &doc.blocks[0] else { panic!() };
        assert_eq!(inline.text, "a b c d e\nf");
    }

    #[test]
    fn a_task_box_is_an_atom_and_a_space() {
        let doc = parse("- [x] done");
        let Block::List(list) = &doc.blocks[0] else { panic!() };
        assert_eq!(list.items[0].task, Some(true));
        let Block::Plain(inline) = &list.items[0].blocks[0] else { panic!() };
        assert_eq!(inline.text, format!("{ATOM} done"));
    }

    #[test]
    fn unsafe_links_are_emptied() {
        assert_eq!(url_transform("javascript:alert(1)"), "");
        assert_eq!(url_transform("https://a.b"), "https://a.b");
        assert_eq!(url_transform("docs/a:b.md"), "docs/a:b.md");
        assert_eq!(url_transform("/Users/x/a.ts:12"), "/Users/x/a.ts:12");
    }
}
