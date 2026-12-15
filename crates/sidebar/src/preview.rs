//! A message as a Bot's second line shows it: its words without their Markdown
//! (`previewText` in bots/previewText.ts). The patterns are the TypeScript's, with
//! JavaScript's ASCII `\d` and `\w` spelled out, since Rust's are Unicode.
use fancy_regex::{Captures, Regex};
use std::sync::LazyLock;

fn re(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a valid pattern")
}

struct Patterns {
    fence: Regex,
    table_rule: Regex,
    thematic_break: Regex,
    quote: Regex,
    heading: Regex,
    bullet: Regex,
    task: Regex,
    table_row: Regex,
    cell: Regex,
    image: Regex,
    link: Regex,
    reference: Regex,
    autolink: Regex,
    code: Regex,
    strong: Regex,
    strike: Regex,
    star: Regex,
    underscore: Regex,
    br: Regex,
    tag: Regex,
    escape: Regex,
    space: Regex,
}

static P: LazyLock<Patterns> = LazyLock::new(|| Patterns {
    fence: re(r"^(```|~~~)"),
    table_rule: re(r"^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$"),
    thematic_break: re(r"^([-*_])(\s*\1){2,}$"),
    quote: re(r"^(>\s?)+"),
    heading: re(r"^#{1,6}\s+"),
    bullet: re(r"^([-*+]|[0-9]{1,9}[.)])\s+"),
    task: re(r"^\[[ xX]\]\s+"),
    table_row: re(r"^\|(.*)\|$"),
    cell: re(r"\s*\|\s*"),
    image: re(r"!\[([^\]]*)\]\([^)]*\)"),
    link: re(r"\[([^\]]+)\]\([^)]*\)"),
    reference: re(r"\[([^\]]+)\]\[[^\]]*\]"),
    autolink: re(r"<((?:https?|mailto):[^>\s]+)>"),
    code: re(r"`+([^`]+?)`+"),
    strong: re(r"(\*\*|__)(?=\S)([\s\S]*?\S)\1"),
    strike: re(r"~~(?=\S)([\s\S]*?\S)~~"),
    star: re(r"(^|[^A-Za-z0-9_*])\*(?=\S)([^*]*?\S)\*(?![A-Za-z0-9_])"),
    underscore: re(r"(^|[^A-Za-z0-9_])_(?=\S)([^_]*?\S)_(?![A-Za-z0-9_])"),
    br: re(r"(?i)<br\s*/?>"),
    tag: re(r"(?i)</?[a-z][^>]*>"),
    escape: re(r"\\([\\`*_{}\[\]()#+\-.!|~>])"),
    space: re(r"\s+"),
});

/// The first match replaced, as `String#replace` with a pattern that is not global.
fn once(re: &Regex, text: &str, with: &str) -> String {
    re.replacen(text, 1, with).into_owned()
}

fn all(re: &Regex, text: &str, with: &str) -> String {
    re.replace_all(text, with).into_owned()
}

/// How many previews are kept, the most recently asked: every Bot's line of every Computer the
/// window shows, many times over.
const KEPT: usize = 256;
/// Longer messages are read again each time: keeping them would hold their text twice.
const KEPT_LONGEST: usize = 64 * 1024;

/// The previews made lately, by their message's text: a Bot's line is asked at every frame the
/// sidebar, the rail or a card draws it, about twenty patterns a line, while the chats' list
/// moves at every word streamed anywhere. By the text, not by a revision of the list: the same
/// message says the same whatever else changed, on this Mac or a paired Computer.
#[derive(Default)]
struct Kept {
    by_hash: std::collections::HashMap<u64, KeptPreview>,
    clock: u64,
    /// How many previews were made, not found (for the tests).
    made: usize,
}

struct KeptPreview {
    markdown: Box<str>,
    text: String,
    used: u64,
}

thread_local! {
    static KEPT_PREVIEWS: std::cell::RefCell<Kept> = std::cell::RefCell::new(Kept::default());
}

fn hash(markdown: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    markdown.hash(&mut h);
    h.finish()
}

/// A message as a Bot's line shows it, kept by its text (`Kept`).
pub fn preview_text(markdown: &str) -> String {
    if markdown.len() > KEPT_LONGEST {
        return made(markdown);
    }
    let key = hash(markdown);
    let found = KEPT_PREVIEWS.with_borrow_mut(|kept| {
        kept.clock += 1;
        let clock = kept.clock;
        // The same hash for another text is another message: made again, and kept in its place.
        kept.by_hash.get_mut(&key).filter(|k| *k.markdown == *markdown).map(|k| {
            k.used = clock;
            k.text.clone()
        })
    });
    if let Some(text) = found {
        return text;
    }
    let text = made(markdown);
    KEPT_PREVIEWS.with_borrow_mut(|kept| {
        kept.made += 1;
        if kept.by_hash.len() >= KEPT && !kept.by_hash.contains_key(&key) {
            // The one asked longest ago goes.
            if let Some(oldest) = kept.by_hash.iter().min_by_key(|(_, k)| k.used).map(|(h, _)| *h) {
                kept.by_hash.remove(&oldest);
            }
        }
        let used = kept.clock;
        kept.by_hash.insert(key, KeptPreview { markdown: markdown.into(), text: text.clone(), used });
    });
    text
}

/// How many previews this thread made rather than found, and how many it keeps.
#[cfg(test)]
fn kept_counts() -> (usize, usize) {
    KEPT_PREVIEWS.with_borrow(|kept| (kept.made, kept.by_hash.len()))
}

fn made(markdown: &str) -> String {
    let p = &*P;
    let mut lines: Vec<String> = Vec::new();
    let mut fenced = false;
    for raw in markdown.split('\n') {
        let line = raw.strip_suffix('\r').unwrap_or(raw).trim();
        if p.fence.is_match(line).unwrap_or(false) {
            fenced = !fenced;
            continue;
        }
        if fenced {
            if !line.is_empty() {
                lines.push(line.to_string());
            }
            continue;
        }
        // A table's separator row and a thematic break say nothing.
        if p.table_rule.is_match(line).unwrap_or(false) || p.thematic_break.is_match(line).unwrap_or(false) {
            continue;
        }
        let text = once(&p.quote, line, "");
        let text = once(&p.heading, &text, "");
        let text = once(&p.bullet, &text, "");
        let text = once(&p.task, &text, "");
        let text = once(&p.table_row, &text, "$1");
        let text = all(&p.cell, &text, " · ");
        if !text.is_empty() {
            lines.push(text);
        }
    }
    let text = inline(&lines.join(" "));
    all(&p.space, &text, " ").trim().to_string()
}

fn inline(text: &str) -> String {
    let p = &*P;
    // Images and links keep what they say; reference links lose their label.
    let text = all(&p.image, text, "$1");
    let text = all(&p.link, &text, "$1");
    let text = all(&p.reference, &text, "$1");
    let text = all(&p.autolink, &text, "$1");
    // Code first, so the emphasis rules leave its stars alone.
    let text = all(&p.code, &text, "$1");
    let text = p.strong.replace_all(&text, |c: &Captures| c[2].to_string()).into_owned();
    let text = all(&p.strike, &text, "$1");
    let text = all(&p.star, &text, "$1$2");
    let text = all(&p.underscore, &text, "$1$2");
    let text = all(&p.br, &text, " ");
    let text = all(&p.tag, &text, "");
    all(&p.escape, &text, "$1")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_preview_is_made_once_for_its_text_whatever_else_moves() {
        let (made_before, _) = kept_counts();
        let a = "**Fatto**: vedi [la PR](https://x/1) e `cargo test`";
        let first = preview_text(a);
        assert_eq!(first, "Fatto: vedi la PR e cargo test");
        // Asked again (another frame, a revision of the list later, another Computer's row with
        // the same message): found, the same words.
        for _ in 0..10 {
            assert_eq!(preview_text(a), first);
        }
        assert_eq!(kept_counts().0, made_before + 1);
        // Another text is another preview; a message that grows while it streams is made anew.
        assert_eq!(preview_text("# Titolo\n- uno"), "Titolo uno");
        assert_eq!(preview_text("# Titolo\n- uno\n- due"), "Titolo uno due");
        assert_eq!(kept_counts().0, made_before + 3);
        assert_eq!(preview_text(a), first);
        assert_eq!(kept_counts().0, made_before + 3);
    }

    #[test]
    fn the_previews_kept_are_bounded_and_the_oldest_goes() {
        let texts: Vec<String> = (0..KEPT + 40).map(|i| format!("messaggio *{i}*")).collect();
        for t in &texts {
            preview_text(t);
        }
        assert_eq!(kept_counts().1, KEPT);
        let made = kept_counts().0;
        // The latest are still there; the first went.
        assert_eq!(preview_text(&texts[KEPT + 39]), format!("messaggio {}", KEPT + 39));
        assert_eq!(kept_counts().0, made);
        assert_eq!(preview_text(&texts[0]), "messaggio 0");
        assert_eq!(kept_counts().0, made + 1);
        assert_eq!(kept_counts().1, KEPT);
        // A very long message is made each time, never kept.
        let long = "x".repeat(KEPT_LONGEST + 1);
        assert_eq!(preview_text(&long), long);
        assert_eq!(kept_counts().1, KEPT);
    }
}
