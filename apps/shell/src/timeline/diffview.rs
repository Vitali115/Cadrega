//! The diff card's hover preview, drawn natively. The web build shows it from a page of its own
//! over the column (`DiffIsland.tsx`, `island:diff`, the web's DiffPreviewCard with Pierre's
//! code); the native timeline draws its own card instead (shell/native_islands.rs) and opens no
//! page for it.
//!
//! What stays as the web has it (WorkspaceDiffCard's `usePreview`, previewGeometry.ts): the
//! list says the card and the file row the pointer moved onto (islands.rs `DiffPreview`: a real
//! move, never the content moving under a still pointer); 700 ms on a row opens its file's
//! preview, 120 ms prepares its patch, onto another row while open it follows after 40 ms, the
//! pointer in the preview keeps it, 300 ms away from the rows and the preview closes it, as do
//! Escape and what only the list sees (a scroll that moves the card, another chat, the window
//! losing the focus: `dismiss`). It shows above the row, centred on the card and 48 px wider
//! each side while that fits, below only when it fits better there, never past 480 px.
//!
//! This module is what can be said without a window: the patch read into lines (`parse`), their
//! words coloured (`tokens`), the card's place (`place`) and the hover's timing (`Hover`).
use super::layout::Rect;
use std::ops::Range;
use std::time::{Duration, Instant};

pub const OPEN: Duration = Duration::from_millis(700);
pub const SWITCH: Duration = Duration::from_millis(40);
pub const CLOSE: Duration = Duration::from_millis(300);
pub const INTENT: Duration = Duration::from_millis(120);

/// The card (diff-preview.css, previewGeometry.ts): its header band and the rule under it, its
/// border, its most, its distance from the row, how much wider than the diff card it is each
/// side, what it keeps free at the column's edges, its corners.
pub const HEADER: f32 = 36.;
pub const RULE: f32 = 1.;
pub const BORDER: f32 = 1.;
pub const MAX_HEIGHT: f32 = 480.;
pub const OFFSET: f32 = 2.;
pub const OVERHANG: f32 = 48.;
pub const MARGIN: f32 = 8.;
pub const RADIUS: f32 = 11.;
/// A row of code: its pitch, the code's size, the change bar at its left edge and each line
/// number's cell, the sign's.
pub const LINE: f32 = 20.;
pub const CODE_SIZE: f32 = 12.5;
pub const BAR_W: f32 = 3.;
pub const NUMBER_W: f32 = 40.;
pub const SIGN_W: f32 = 16.;

/// What surrounds the code: border, header and rule.
pub fn chrome() -> f32 {
    BORDER * 2. + HEADER + RULE
}

// ── The patch ───────────────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// A hunk's header (`@@ -a,b +c,d @@ context`).
    Hunk,
    Context,
    Added,
    Removed,
    /// Git's «\ No newline at end of file».
    Note,
}

/// The words of a line, coloured.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Token {
    Keyword,
    String,
    Comment,
    Number,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Line {
    pub kind: Kind,
    pub old: Option<u32>,
    pub new: Option<u32>,
    pub text: String,
    pub tokens: Vec<(Range<usize>, Token)>,
}

/// A file's patch (`review.patch`'s `text`, unified, three lines of context) as rows: each hunk
/// its header, then its lines with their numbers on each side; what comes before the first hunk
/// (`diff --git`, `index`, `---`, `+++`, modes) is not shown. Tabs are four spaces.
pub fn parse(patch: &str, lang: Lang) -> Vec<Line> {
    let mut out = Vec::new();
    let (mut old, mut new) = (0u32, 0u32);
    let mut in_hunk = false;
    let mut block = false;
    for raw in patch.split('\n') {
        let raw = raw.strip_suffix('\r').unwrap_or(raw);
        if let Some(rest) = raw.strip_prefix("@@") {
            let (o, n) = hunk_starts(rest).unwrap_or((1, 1));
            (old, new, in_hunk, block) = (o, n, true, false);
            out.push(Line { kind: Kind::Hunk, old: None, new: None, text: raw.to_string(), tokens: Vec::new() });
            continue;
        }
        if !in_hunk {
            continue;
        }
        if raw.starts_with("diff --git ") {
            // Another file's patch: this one ended.
            in_hunk = false;
            continue;
        }
        let (kind, body) = match raw.as_bytes().first() {
            Some(b'+') => (Kind::Added, &raw[1..]),
            Some(b'-') => (Kind::Removed, &raw[1..]),
            Some(b' ') => (Kind::Context, &raw[1..]),
            Some(b'\\') => (Kind::Note, raw.trim_start_matches('\\').trim_start()),
            // An empty line in a hunk is an empty context line whose space was lost.
            None => (Kind::Context, ""),
            Some(_) => continue,
        };
        let text = body.replace('\t', "    ");
        let tokens = if kind == Kind::Note { Vec::new() } else { tokens(lang, &text, &mut block) };
        let (o, n) = match kind {
            Kind::Added => (None, Some(new)),
            Kind::Removed => (Some(old), None),
            Kind::Context => (Some(old), Some(new)),
            _ => (None, None),
        };
        match kind {
            Kind::Added => new += 1,
            Kind::Removed => old += 1,
            Kind::Context => {
                old += 1;
                new += 1;
            }
            _ => {}
        }
        out.push(Line { kind, old: o, new: n, text, tokens });
    }
    // The patch's own last newline leaves an empty "line" after the last hunk: not one.
    if out.last().is_some_and(|l| l.kind == Kind::Context && l.text.is_empty() && patch.ends_with('\n')) {
        out.pop();
    }
    out
}

/// `-a,b +c,d @@`: the first line of each side.
fn hunk_starts(rest: &str) -> Option<(u32, u32)> {
    let mut parts = rest.split_whitespace();
    let side = |s: Option<&str>, sign: char| -> Option<u32> { s?.strip_prefix(sign)?.split(',').next()?.parse().ok() };
    let o = side(parts.next(), '-')?;
    let n = side(parts.next(), '+')?;
    Some((o, n))
}

/// The body's height: a row each.
pub fn body_height(lines: usize) -> f32 {
    lines.max(1) as f32 * LINE
}

/// How far the body scrolls, kept inside its text.
pub fn clamp_scroll(offset: f32, lines: usize, body: f32) -> f32 {
    offset.clamp(0., (body_height(lines) - body).max(0.))
}

/// The rows a body `body` tall shows, scrolled by `offset`: the first and one past the last.
pub fn visible(offset: f32, lines: usize, body: f32) -> Range<usize> {
    let first = (offset / LINE).floor().max(0.) as usize;
    let last = ((offset + body) / LINE).ceil().max(0.) as usize;
    first.min(lines)..last.min(lines)
}

/// The path split for the header: its folder (muted) and its name.
pub fn split_path(path: &str) -> (&str, &str) {
    match path.rfind('/') {
        Some(i) => (&path[..=i], &path[i + 1..]),
        None => ("", path),
    }
}

// ── The card's place ────────────────────────────────────────────────────────────

/// Where the card goes (previewGeometry.ts `placePreview`), in the window: above the row,
/// centred on the diff card, as wide as it plus 48 px a side while that fits in `bounds` (the
/// column from the timeline's top), narrowing around the card's centre near an edge; below only
/// when it does not fit above and fits better there; shorter (its body scrolling) when neither
/// side has the room. Answers its frame and whether it is above.
pub fn place(card: Rect, row: Rect, body: f32, bounds: Rect) -> (Rect, bool) {
    let chrome = chrome();
    let centre = card.x + card.w / 2.;
    let half = (centre - bounds.x).min(bounds.x + bounds.w - centre) - MARGIN;
    let width = (card.w + OVERHANG * 2.).min(half * 2.).max(0.);
    let left = centre - width / 2.;
    let wanted = MAX_HEIGHT.min(chrome + body);
    let above = row.y - bounds.y - OFFSET - MARGIN;
    let below = bounds.y + bounds.h - MARGIN - (row.y + row.h + OFFSET);
    let up = wanted <= above || above >= below;
    let height = (chrome + LINE).max(wanted.min(if up { above } else { below }));
    let top = if up { row.y - OFFSET - height } else { row.y + row.h + OFFSET };
    (Rect { x: left, y: top, w: width, h: height }, up)
}

// ── The words coloured ──────────────────────────────────────────────────────────

/// The languages whose words are coloured, by the file's extension; the rest plain.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lang {
    Rust,
    Script,
    Python,
    Go,
    Swift,
    CLike,
    Shell,
    Json,
    Css,
    Toml,
    Plain,
}

pub fn lang_of(path: &str) -> Lang {
    let name = path.rsplit('/').next().unwrap_or(path);
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "rs" => Lang::Rust,
        "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "mts" | "cts" => Lang::Script,
        "py" | "pyi" => Lang::Python,
        "go" => Lang::Go,
        "swift" => Lang::Swift,
        "c" | "h" | "cc" | "cpp" | "hpp" | "m" | "mm" | "java" | "kt" | "kts" | "cs" | "scala" | "dart" | "zig" | "wgsl" | "glsl" | "metal" => Lang::CLike,
        "sh" | "bash" | "zsh" | "fish" => Lang::Shell,
        "json" | "jsonc" | "json5" => Lang::Json,
        "css" | "scss" | "less" => Lang::Css,
        "toml" | "yaml" | "yml" | "ini" | "conf" | "cfg" => Lang::Toml,
        _ if name == "Makefile" || name == "Dockerfile" => Lang::Shell,
        _ => Lang::Plain,
    }
}

struct Syntax {
    line: &'static [&'static str],
    block: Option<(&'static str, &'static str)>,
    quotes: &'static [u8],
    keywords: &'static [&'static str],
}

const RUST: &[&str] = &[
    "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum", "extern", "false", "fn", "for", "if", "impl", "in", "let", "loop",
    "match", "mod", "move", "mut", "pub", "ref", "return", "self", "Self", "static", "struct", "super", "trait", "true", "type", "unsafe", "use", "where",
    "while", "Some", "None", "Ok", "Err",
];
const SCRIPT: &[&str] = &[
    "as", "async", "await", "break", "case", "catch", "class", "const", "continue", "default", "delete", "do", "else", "enum", "export", "extends", "false",
    "finally", "for", "from", "function", "if", "implements", "import", "in", "instanceof", "interface", "let", "new", "null", "of", "private", "protected",
    "public", "readonly", "return", "static", "super", "switch", "this", "throw", "true", "try", "type", "typeof", "undefined", "var", "void", "while",
    "yield",
];
const PYTHON: &[&str] = &[
    "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else", "except", "False", "finally", "for", "from",
    "global", "if", "import", "in", "is", "lambda", "None", "nonlocal", "not", "or", "pass", "raise", "return", "self", "True", "try", "while", "with",
    "yield",
];
const GO: &[&str] = &[
    "break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough", "false", "for", "func", "go", "goto", "if", "import",
    "interface", "map", "nil", "package", "range", "return", "select", "struct", "switch", "true", "type", "var",
];
const SWIFT: &[&str] = &[
    "actor", "as", "async", "await", "break", "case", "catch", "class", "continue", "default", "defer", "do", "else", "enum", "extension", "false",
    "fileprivate", "for", "func", "guard", "if", "import", "in", "init", "internal", "is", "let", "nil", "private", "protocol", "public", "repeat",
    "return", "self", "Self", "static", "struct", "super", "switch", "throw", "throws", "true", "try", "var", "where", "while",
];
const CLIKE: &[&str] = &[
    "auto", "bool", "break", "case", "catch", "char", "class", "const", "continue", "default", "delete", "do", "double", "else", "enum", "extends", "false",
    "final", "float", "for", "fun", "if", "import", "int", "interface", "long", "namespace", "new", "null", "nullptr", "override", "package", "private",
    "protected", "public", "return", "short", "signed", "sizeof", "static", "struct", "switch", "template", "this", "throw", "true", "try", "typedef",
    "unsigned", "val", "var", "virtual", "void", "while",
];
const SHELL: &[&str] = &[
    "case", "do", "done", "elif", "else", "esac", "export", "fi", "for", "function", "if", "in", "local", "readonly", "return", "set", "then", "until",
    "while",
];
const JSON: &[&str] = &["true", "false", "null"];
const TOML: &[&str] = &["true", "false", "null", "yes", "no"];

fn syntax(lang: Lang) -> Option<Syntax> {
    let c = Some(("/*", "*/"));
    Some(match lang {
        Lang::Rust => Syntax { line: &["//"], block: c, quotes: b"\"", keywords: RUST },
        Lang::Script => Syntax { line: &["//"], block: c, quotes: b"\"'`", keywords: SCRIPT },
        Lang::Python => Syntax { line: &["#"], block: None, quotes: b"\"'", keywords: PYTHON },
        Lang::Go => Syntax { line: &["//"], block: c, quotes: b"\"`", keywords: GO },
        Lang::Swift => Syntax { line: &["//"], block: c, quotes: b"\"", keywords: SWIFT },
        Lang::CLike => Syntax { line: &["//"], block: c, quotes: b"\"'", keywords: CLIKE },
        Lang::Shell => Syntax { line: &["#"], block: None, quotes: b"\"'", keywords: SHELL },
        Lang::Json => Syntax { line: &["//"], block: c, quotes: b"\"", keywords: JSON },
        Lang::Css => Syntax { line: &[], block: c, quotes: b"\"'", keywords: &[] },
        Lang::Toml => Syntax { line: &["#"], block: None, quotes: b"\"'", keywords: TOML },
        Lang::Plain => return None,
    })
}

/// A line's coloured words (byte ranges): comments, strings, numbers, the language's keywords.
/// `block` is whether a block comment is open at its start, and is left as it is at its end.
/// A string ends at its line's end; a lifetime (`'a`) is not one.
pub fn tokens(lang: Lang, text: &str, block: &mut bool) -> Vec<(Range<usize>, Token)> {
    let Some(s) = syntax(lang) else { return Vec::new() };
    let b = text.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    if *block {
        let close = s.block.map_or("*/", |(_, c)| c);
        match text.find(close) {
            Some(at) => {
                out.push((0..at + close.len(), Token::Comment));
                i = at + close.len();
                *block = false;
            }
            None => {
                if !text.is_empty() {
                    out.push((0..text.len(), Token::Comment));
                }
                return out;
            }
        }
    }
    while i < b.len() {
        let rest = &text[i..];
        if s.line.iter().any(|l| rest.starts_with(l)) && (lang != Lang::Shell || i == 0 || b[i - 1].is_ascii_whitespace()) {
            out.push((i..b.len(), Token::Comment));
            break;
        }
        if let Some((open, close)) = s.block.filter(|(o, _)| rest.starts_with(o)) {
            match rest[open.len()..].find(close) {
                Some(at) => {
                    let end = i + open.len() + at + close.len();
                    out.push((i..end, Token::Comment));
                    i = end;
                }
                None => {
                    out.push((i..b.len(), Token::Comment));
                    *block = true;
                    break;
                }
            }
            continue;
        }
        let c = b[i];
        if s.quotes.contains(&c) && !(c == b'\'' && lang == Lang::Rust && is_lifetime(b, i)) {
            let mut j = i + 1;
            while j < b.len() && b[j] != c {
                j += if b[j] == b'\\' { 2 } else { 1 };
            }
            let end = (j + 1).min(b.len());
            out.push((i..end, Token::String));
            i = end;
            continue;
        }
        if c.is_ascii_digit() && (i == 0 || !is_word(b[i - 1])) {
            let mut j = i;
            while j < b.len() && (b[j].is_ascii_alphanumeric() || b[j] == b'_' || b[j] == b'.') {
                j += 1;
            }
            out.push((i..j, Token::Number));
            i = j;
            continue;
        }
        if is_word(c) && !c.is_ascii_digit() {
            let mut j = i;
            while j < b.len() && is_word(b[j]) {
                j += 1;
            }
            let word = &text[i..j];
            if s.keywords.contains(&word) && (i == 0 || b[i - 1] != b'.') {
                out.push((i..j, Token::Keyword));
            }
            i = j;
            continue;
        }
        // Past one character, whole (never inside a UTF-8 sequence).
        i += rest.chars().next().map_or(1, char::len_utf8);
    }
    out
}

fn is_word(c: u8) -> bool {
    c.is_ascii_alphanumeric() || c == b'_'
}

/// `'a` or `'static`, not `'a'` nor `'\n'`.
fn is_lifetime(b: &[u8], i: usize) -> bool {
    let mut j = i + 1;
    if j >= b.len() || !(b[j].is_ascii_alphabetic() || b[j] == b'_') {
        return false;
    }
    while j < b.len() && is_word(b[j]) {
        j += 1;
    }
    b.get(j) != Some(&b'\'')
}

// ── The hover's timing ──────────────────────────────────────────────────────────

/// The file the preview shows: its card's run, its path, and where its card and row are.
#[derive(Clone, Debug, PartialEq)]
pub struct Target {
    pub run: String,
    pub path: String,
    pub card: Rect,
    pub row: Rect,
}

/// What the list says this frame (islands.rs `DiffPreview`), and whether the pointer is in the
/// preview (its own hover: over it, the list is not under the pointer).
#[derive(Clone, Copy, Debug)]
pub struct Pointed<'a> {
    pub chat: &'a str,
    pub run: Option<&'a str>,
    pub card: Option<Rect>,
    pub row: Option<(&'a str, Rect)>,
    pub moves: u64,
    pub dismiss: u64,
    pub escape: u64,
    pub over: bool,
}

/// What a step decided: whether what shows changed, the files whose patches to fetch now (the
/// intent's, the one opened), and when to look again.
#[derive(Debug, Default, PartialEq)]
pub struct Step {
    pub changed: bool,
    pub wanted: Vec<String>,
    pub next: Option<Instant>,
}

#[derive(Debug, Default)]
pub struct Hover {
    pub target: Option<Target>,
    /// The chat whose card it is.
    pub chat: String,
    /// The last real move heard: its row and the list's count of moves (the page's own
    /// dedupe), and the row the hover holds as under the pointer (`usePreview`'s `hovered`):
    /// a dismissal forgets it, so the next real move on it opens the preview again; Escape
    /// keeps it, so only another row does.
    heard: Option<(String, u64)>,
    hovered: Option<String>,
    open_at: Option<(String, Rect, Instant)>,
    switch_at: Option<(String, Rect, Instant)>,
    intent_at: Option<(String, Instant)>,
    close_at: Option<Instant>,
    seen: Option<(u64, u64)>,
    over: bool,
    /// The card last pointed at: its run and frame.
    card: Option<(String, Rect)>,
}

impl Hover {
    pub fn open(&self) -> bool {
        self.target.is_some()
    }

    fn close(&mut self) -> bool {
        self.open_at = None;
        self.switch_at = None;
        self.intent_at = None;
        self.close_at = None;
        self.target.take().is_some()
    }

    /// One frame: what the list said, at `now`.
    pub fn step(&mut self, now: Instant, p: &Pointed) -> Step {
        let mut step = Step::default();
        // Another chat in front: nothing of the last one's stays.
        if self.chat != p.chat {
            self.chat = p.chat.to_string();
            self.heard = None;
            self.hovered = None;
            self.card = None;
            step.changed |= self.close();
        }
        // What the list saw close it. A closing it counted (a scroll that moved the card, the
        // window's focus, another chat) forgets the row under the pointer, so the next real
        // move on it opens it again; Escape keeps it, as Radix does.
        match self.seen.replace((p.dismiss, p.escape)) {
            Some((d, _)) if d != p.dismiss => {
                self.hovered = None;
                step.changed |= self.close();
            }
            Some((_, e)) if e != p.escape => step.changed |= self.close(),
            _ => {}
        }
        if let (Some(run), Some(card)) = (p.run, p.card) {
            self.card = Some((run.to_string(), card));
            if let Some(t) = self.target.as_mut().filter(|t| t.run == run && t.card != card) {
                t.card = card;
                step.changed = true;
            }
        }
        // The pointer in the preview keeps it, and crossing into it over another row does not
        // switch it; leaving it with no row under the pointer closes it after a while.
        if p.over {
            self.close_at = None;
            self.switch_at = None;
        } else if self.over && self.target.is_some() && p.row.is_none() {
            self.close_at.get_or_insert(now + CLOSE);
        }
        self.over = p.over;
        match p.row {
            Some((path, rect)) => {
                // Where the row is now, for what follows it.
                if let Some(t) = self.target.as_mut().filter(|t| t.path == path && t.row != rect) {
                    t.row = rect;
                    step.changed = true;
                }
                let heard = (path.to_string(), p.moves);
                if self.heard.as_ref() != Some(&heard) && !p.over {
                    self.heard = Some(heard);
                    // A real move onto a row (`moveRow`): none on the row already held.
                    if self.hovered.as_deref() != Some(path) {
                        self.hovered = Some(path.to_string());
                        self.close_at = None;
                        self.intent_at = None;
                        if self.target.is_some() {
                            self.switch_at = Some((path.to_string(), rect, now + SWITCH));
                        } else {
                            self.intent_at = Some((path.to_string(), now + INTENT));
                            self.open_at = Some((path.to_string(), rect, now + OPEN));
                        }
                    }
                } else if let Some(open) = self.open_at.as_mut().filter(|o| o.0 == path) {
                    open.1 = rect;
                }
            }
            None => {
                // Off the rows (`leaveRow`).
                if self.heard.take().is_some() {
                    self.hovered = None;
                    self.intent_at = None;
                    self.open_at = None;
                    self.switch_at = None;
                    if self.target.is_some() && !p.over {
                        self.close_at.get_or_insert(now + CLOSE);
                    }
                }
            }
        }
        let heard_path = self.hovered.clone();
        if let Some((path, _)) = self.intent_at.clone().filter(|(_, at)| now >= *at) {
            self.intent_at = None;
            step.wanted.push(path);
        }
        let card = self.card.clone().filter(|(run, _)| p.run.is_none_or(|r| r == run));
        if let Some((path, row, _)) = self.open_at.clone().filter(|(_, _, at)| now >= *at) {
            self.open_at = None;
            if heard_path.as_deref() == Some(path.as_str())
                && let Some((run, card)) = card.clone()
            {
                self.target = Some(Target { run, path: path.clone(), card, row });
                step.changed = true;
                if !step.wanted.contains(&path) {
                    step.wanted.push(path);
                }
            }
        }
        if let Some((path, row, _)) = self.switch_at.clone().filter(|(_, _, at)| now >= *at) {
            self.switch_at = None;
            if let (Some(t), Some((run, card))) = (self.target.as_mut(), card) {
                if t.path != path || t.run != run {
                    *t = Target { run, path: path.clone(), card, row };
                    step.changed = true;
                    if !step.wanted.contains(&path) {
                        step.wanted.push(path);
                    }
                }
            }
        }
        if self.close_at.is_some_and(|at| now >= at) {
            step.changed |= self.close();
            self.close_at = None;
        }
        step.next = [self.intent_at.as_ref().map(|i| i.1), self.open_at.as_ref().map(|o| o.2), self.switch_at.as_ref().map(|s| s.2), self.close_at]
            .into_iter()
            .flatten()
            .min();
        step
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PATCH: &str = "diff --git a/src/a.rs b/src/a.rs\nindex 1..2 100644\n--- a/src/a.rs\n+++ b/src/a.rs\n@@ -10,4 +10,5 @@ fn main() {\n     let a = 1;\n-    let b = \"due\";\n+    let b = \"tre\"; // nuovo\n+    let c = 3;\n \n@@ -40,2 +41,2 @@\n-old\n+new\n\\ No newline at end of file\n";

    #[test]
    fn a_patch_reads_as_hunks_and_numbered_lines() {
        let lines = parse(PATCH, Lang::Rust);
        let kinds: Vec<Kind> = lines.iter().map(|l| l.kind).collect();
        use Kind::*;
        assert_eq!(kinds, [Hunk, Context, Removed, Added, Added, Context, Hunk, Removed, Added, Note]);
        assert_eq!(lines[0].text, "@@ -10,4 +10,5 @@ fn main() {");
        assert_eq!((lines[1].old, lines[1].new), (Some(10), Some(10)));
        assert_eq!((lines[2].old, lines[2].new), (Some(11), None));
        assert_eq!((lines[3].old, lines[3].new), (None, Some(11)));
        assert_eq!((lines[4].old, lines[4].new), (None, Some(12)));
        assert_eq!((lines[5].old, lines[5].new), (Some(12), Some(13)));
        assert_eq!(lines[5].text, "");
        assert_eq!((lines[7].old, lines[8].new), (Some(40), Some(41)));
        assert_eq!(lines[9].text, "No newline at end of file");
        assert!(lines[1].text.starts_with("    let"));
    }

    #[test]
    fn tabs_become_spaces_and_a_bare_header_still_counts() {
        let lines = parse("@@ -1 +1 @@\n-\tx\n+\ty\n", Lang::Plain);
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[1].text, "    x");
        assert_eq!((lines[1].old, lines[2].new), (Some(1), Some(1)));
    }

    #[test]
    fn words_are_coloured_by_language() {
        let mut block = false;
        let line = "    let b = \"tre\"; // nuovo 42";
        let t = tokens(Lang::Rust, line, &mut block);
        let said: Vec<(&str, Token)> = t.iter().map(|(r, k)| (&line[r.clone()], *k)).collect();
        assert_eq!(said, [("let", Token::Keyword), ("\"tre\"", Token::String), ("// nuovo 42", Token::Comment)]);
        let line = "fn f<'a>(x: &'a str) -> u8 { 0x1f }";
        let said: Vec<&str> = tokens(Lang::Rust, line, &mut block).iter().map(|(r, _)| &line[r.clone()]).collect();
        assert_eq!(said, ["fn", "0x1f"]);
        let line = "const s = `x` + 'y'; obj.default";
        let said: Vec<(&str, Token)> = tokens(Lang::Script, line, &mut block).iter().map(|(r, k)| (&line[r.clone()], *k)).collect();
        assert_eq!(said, [("const", Token::Keyword), ("`x`", Token::String), ("'y'", Token::String)]);
        assert!(tokens(Lang::Plain, "let x = 1", &mut block).is_empty());
    }

    #[test]
    fn a_block_comment_runs_across_lines() {
        let mut block = false;
        let a = tokens(Lang::Script, "x /* uno", &mut block);
        assert!(block);
        assert_eq!(a, [(2..8, Token::Comment)]);
        let b = tokens(Lang::Script, "due */ return", &mut block);
        assert!(!block);
        assert_eq!(b, [(0..6, Token::Comment), (7..13, Token::Keyword)]);
        let mut block = false;
        assert_eq!(tokens(Lang::Shell, "echo $# # nota", &mut block), [(8..14, Token::Comment)]);
        assert_eq!(tokens(Lang::Python, "s = 'è' # ok", &mut block).len(), 2);
    }

    #[test]
    fn languages_by_extension() {
        assert_eq!(lang_of("apps/shell/src/main.rs"), Lang::Rust);
        assert_eq!(lang_of("a/B.TSX"), Lang::Script);
        assert_eq!(lang_of("x/Makefile"), Lang::Shell);
        assert_eq!(lang_of("README.md"), Lang::Plain);
        assert_eq!(lang_of("noext"), Lang::Plain);
        assert_eq!(split_path("src/timeline/edit.rs"), ("src/timeline/", "edit.rs"));
        assert_eq!(split_path("Cargo.toml"), ("", "Cargo.toml"));
    }

    fn r(x: f32, y: f32, w: f32, h: f32) -> Rect {
        Rect { x, y, w, h }
    }

    #[test]
    fn the_card_goes_above_the_row_centred_and_wider_while_it_fits() {
        let bounds = r(0., 50., 1000., 900.);
        let card = r(200., 600., 600., 200.);
        let row = r(200., 650., 600., 28.);
        let (p, up) = place(card, row, 10. * LINE, bounds);
        assert!(up);
        assert_eq!((p.x, p.w), (200. - OVERHANG, 600. + 2. * OVERHANG));
        assert_eq!(p.h, chrome() + 10. * LINE);
        assert_eq!(p.y + p.h, row.y - OFFSET);
        // A long file: never past 480.
        assert_eq!(place(card, row, 400. * LINE, bounds).0.h, MAX_HEIGHT);
    }

    #[test]
    fn near_the_top_it_goes_below_and_near_an_edge_it_narrows_round_the_card() {
        let bounds = r(0., 50., 1000., 900.);
        let card = r(40., 60., 300., 200.);
        let row = r(40., 80., 300., 28.);
        let (p, up) = place(card, row, 10. * LINE, bounds);
        assert!(!up);
        assert_eq!(p.y, row.y + row.h + OFFSET);
        // Centred on the card, MARGIN from the column's left.
        assert_eq!(p.x, MARGIN);
        assert!((p.x + p.w / 2. - (card.x + card.w / 2.)).abs() < 0.01);
        // Neither side has the room: the larger one, scrolling.
        let tight = r(0., 0., 1000., 300.);
        let (p, up) = place(r(0., 100., 1000., 100.), r(0., 140., 1000., 20.), 100. * LINE, tight);
        assert!(up == (140. - OFFSET - MARGIN >= 300. - MARGIN - 160. - OFFSET));
        assert!(p.h < MAX_HEIGHT && p.h >= chrome() + LINE);
    }

    #[test]
    fn scrolling_stays_inside_the_text_and_shows_only_its_rows() {
        assert_eq!(clamp_scroll(-5., 100, 200.), 0.);
        assert_eq!(clamp_scroll(10_000., 100, 200.), 100. * LINE - 200.);
        assert_eq!(clamp_scroll(50., 3, 200.), 0.);
        assert_eq!(visible(0., 100, 200.), 0..10);
        assert_eq!(visible(30., 100, 200.), 1..12);
        assert_eq!(visible(0., 4, 200.), 0..4);
    }

    struct Clock(Instant);
    impl Clock {
        fn at(&self, ms: u64) -> Instant {
            self.0 + Duration::from_millis(ms)
        }
    }

    fn on<'a>(row: Option<&'a str>, moves: u64) -> Pointed<'a> {
        Pointed { chat: "c", run: Some("r"), card: Some(r(0., 0., 600., 200.)), row: row.map(|p| (p, r(0., 50., 600., 28.))), moves, dismiss: 0, escape: 0, over: false }
    }

    #[test]
    fn a_still_pointer_on_a_row_opens_its_file_after_700_ms_and_prepares_it_at_120() {
        let c = Clock(Instant::now());
        let mut h = Hover::default();
        let s = h.step(c.at(0), &on(Some("a.rs"), 1));
        assert_eq!(s.next, Some(c.at(120)));
        assert!(!h.open());
        let s = h.step(c.at(130), &on(Some("a.rs"), 1));
        assert_eq!(s.wanted, ["a.rs"]);
        assert_eq!(s.next, Some(c.at(700)));
        let s = h.step(c.at(701), &on(Some("a.rs"), 1));
        assert!(s.changed && h.open());
        assert_eq!(h.target.as_ref().unwrap().path, "a.rs");
        assert_eq!(h.target.as_ref().unwrap().run, "r");
    }

    #[test]
    fn passing_over_a_row_opens_nothing() {
        let c = Clock(Instant::now());
        let mut h = Hover::default();
        h.step(c.at(0), &on(Some("a.rs"), 1));
        let s = h.step(c.at(50), &on(None, 1));
        assert_eq!(s, Step::default());
        assert_eq!(h.step(c.at(800), &on(None, 1)), Step::default());
        assert!(!h.open());
    }

    #[test]
    fn open_it_follows_another_row_after_40_ms_and_closes_300_ms_after_leaving() {
        let c = Clock(Instant::now());
        let mut h = Hover::default();
        h.step(c.at(0), &on(Some("a.rs"), 1));
        h.step(c.at(700), &on(Some("a.rs"), 1));
        assert!(h.open());
        let s = h.step(c.at(800), &on(Some("b.rs"), 2));
        assert_eq!(s.next, Some(c.at(840)));
        let s = h.step(c.at(841), &on(Some("b.rs"), 2));
        assert!(s.changed);
        assert_eq!(s.wanted, ["b.rs"]);
        assert_eq!(h.target.as_ref().unwrap().path, "b.rs");
        let s = h.step(c.at(900), &on(None, 2));
        assert_eq!(s.next, Some(c.at(1200)));
        assert!(h.open());
        let s = h.step(c.at(1200), &on(None, 2));
        assert!(s.changed && !h.open());
    }

    #[test]
    fn the_pointer_in_the_preview_keeps_it_and_leaving_it_closes_it() {
        let c = Clock(Instant::now());
        let mut h = Hover::default();
        h.step(c.at(0), &on(Some("a.rs"), 1));
        h.step(c.at(700), &on(Some("a.rs"), 1));
        // Into the preview: the list is no longer under the pointer.
        let inside = Pointed { over: true, ..on(None, 1) };
        h.step(c.at(750), &inside);
        assert!(h.step(c.at(5_000), &inside).next.is_none());
        assert!(h.open());
        let s = h.step(c.at(5_010), &on(None, 1));
        assert_eq!(s.next, Some(c.at(5_310)));
        assert!(!h.step(c.at(5_310), &on(None, 1)).wanted.iter().any(|_| true));
        assert!(!h.open());
    }

    #[test]
    fn escape_dismisses_the_row_and_a_closing_by_the_list_waits_for_a_real_move() {
        let c = Clock(Instant::now());
        let mut h = Hover::default();
        h.step(c.at(0), &on(Some("a.rs"), 1));
        h.step(c.at(700), &on(Some("a.rs"), 1));
        let esc = Pointed { escape: 1, ..on(Some("a.rs"), 1) };
        assert!(h.step(c.at(710), &esc).changed);
        assert!(!h.open());
        assert_eq!(h.step(c.at(2_000), &esc).next, None);
        // A move the list counts after the closing (`armed`), on the same row: Escape kept it
        // as dismissed, as Radix does.
        let again = Pointed { escape: 1, ..on(Some("a.rs"), 2) };
        assert_eq!(h.step(c.at(2_100), &again).next, None);
        assert!(!h.step(c.at(2_900), &again).changed);
        // Another row opens it.
        let other = Pointed { escape: 1, ..on(Some("b.rs"), 3) };
        h.step(c.at(3_000), &other);
        assert!(h.step(c.at(3_700), &other).changed);
        assert_eq!(h.target.as_ref().unwrap().path, "b.rs");
        // A scroll that moved the card (`dismiss`): closed, and the row under the still pointer
        // is not heard again without a real move.
        let gone = Pointed { escape: 1, dismiss: 1, ..on(Some("b.rs"), 3) };
        assert!(h.step(c.at(3_800), &gone).changed);
        assert_eq!(h.step(c.at(5_000), &gone).next, None);
        assert!(!h.open());
        // The next real move on it does open it again.
        let moved = Pointed { escape: 1, dismiss: 1, ..on(Some("b.rs"), 4) };
        assert_eq!(h.step(c.at(5_100), &moved).next, Some(c.at(5_220)));
        assert!(h.step(c.at(5_800), &moved).changed);
        assert!(h.open());
    }

    #[test]
    fn another_chat_forgets_everything() {
        let c = Clock(Instant::now());
        let mut h = Hover::default();
        h.step(c.at(0), &on(Some("a.rs"), 1));
        h.step(c.at(700), &on(Some("a.rs"), 1));
        assert!(h.open());
        let other = Pointed { chat: "d", ..on(None, 1) };
        assert!(h.step(c.at(710), &other).changed);
        assert!(!h.open());
    }
}
