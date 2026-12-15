//! Messages between chats drawn as cards (contract «Carte dei messaggi tra chat», §2.3): the
//! pure shapes the pages and the native shell share, ported from
//! packages/client/src/work-log.ts (`messageEssence`, `bandLayout`, `openWidth`) and held to it
//! by the fixtures. Lengths are characters (code points), whitespace ECMAScript's.
use crate::js;
use serde::{Deserialize, Serialize};

/// A message's title and the rest of its text: what a card shows in bold, and its glimpse.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Essence {
    pub title: String,
    pub rest: String,
}

/// The cards of a band on its lines: how many on one line, each one's width, the gap.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BandLayout {
    pub per_line: usize,
    pub card: f64,
    pub gap: f64,
    /// Lines the band takes, all its cards closed.
    pub lines: usize,
}

/// A closed card's widest, and the room one asks of a line with its gap.
pub const CARD_WIDTH: f64 = 262.;
pub const CARD_GAP: f64 = 10.;
const CARD_ROOM: f64 = 220.;
/// An extended card: at least this wide, and this share of the band's width.
pub const OPEN_MIN: f64 = 560.;
pub const OPEN_SHARE: f64 = 0.86;
/// The first sentence ends from the 13th character, within the first 170; a first line with no
/// such end gives its first 150 characters to the title.
const SENTENCE_FROM: usize = 12;
const SENTENCE_WITHIN: usize = 170;
const LINE_CUT: usize = 150;

/// `/^Nota:\s*/`: a note's prefix, with every space after it (line breaks too).
fn strip_note(text: &str) -> &str {
    match text.strip_prefix("Nota:") {
        Some(rest) => rest.trim_start_matches(js::is_space),
        None => text,
    }
}

/// `/^#{1,6}\s+(.*)$/`: an ATX heading's text.
fn heading(line: &str) -> Option<&str> {
    let hashes = line.bytes().take_while(|b| *b == b'#').count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let after = &line[hashes..];
    let text = after.trim_start_matches(js::is_space);
    (text.len() < after.len()).then_some(text)
}

/// `/^\*\*(.+?)\*\*\s*(.*)$/`: a bold opening, and what follows it on the line.
fn bold(line: &str) -> Option<(&str, &str)> {
    let inner = line.strip_prefix("**")?;
    // `.+?`: at least one character before the closing pair.
    let first = inner.chars().next()?.len_utf8();
    let end = inner[first..].find("**")? + first;
    Some((&inner[..end], inner[end + 2..].trim_start_matches(js::is_space)))
}

/// The end of the first sentence (its last character), as the prototype's `essence` finds it.
fn sentence_end(points: &[char]) -> Option<usize> {
    let mut depth: u32 = 0;
    for k in 0..points.len().min(SENTENCE_WITHIN) {
        match points[k] {
            '(' | '[' => depth += 1,
            ')' | ']' => depth = depth.saturating_sub(1),
            // A backtick opens a span when none is open, and closes one when one is.
            '`' => depth = if depth > 0 { depth - 1 } else { depth + 1 },
            '.' | '!' | '?' | ':' if depth == 0 && k >= SENTENCE_FROM && (k + 1 == points.len() || points[k + 1] == ' ') => return Some(k),
            _ => {}
        }
    }
    None
}

/// `messageEssence(text)`: the part of a message worth a look (its heading, its bold opening,
/// or its first sentence) and the rest. A note's `Nota: ` is not part of it.
pub fn message_essence(text: &str) -> Essence {
    let t = text.replace('\r', "");
    let t = strip_note(&t);
    let lines: Vec<&str> = t.split('\n').collect();
    let i = lines.iter().position(|l| !js::blank(l)).unwrap_or(lines.len());
    let first = lines.get(i).copied().unwrap_or("");
    let after = lines.get(i + 1..).unwrap_or(&[]);
    let join = |head: Option<String>| head.into_iter().chain(after.iter().map(|s| s.to_string())).collect::<Vec<_>>().join("\n");
    // Counted in characters (code points), as the TypeScript counts them.
    let points: Vec<char> = first.chars().collect();
    let slice = |from: usize, to: usize| points[from.min(points.len())..to.min(points.len())].iter().collect::<String>();
    let (title, rest) = if let Some(h) = heading(first) {
        (h.to_string(), join(None))
    } else if let Some((b, more)) = bold(first) {
        (b.to_string(), join(Some(more.to_string())))
    } else if let Some(cut) = sentence_end(&points) {
        (slice(0, cut + 1), join(Some(js::trim(&slice(cut + 1, points.len())).to_string())))
    } else if points.len() > LINE_CUT {
        // Its first 150 characters, and the rest of the line at the head of the rest: extended,
        // nothing is lost (contract §6 i).
        (format!("{}…", slice(0, LINE_CUT)), join(Some(slice(LINE_CUT, points.len()))))
    } else {
        (first.to_string(), join(None))
    };
    Essence { title: clean_title(&title), rest: js::trim(&rest).to_string() }
}

/// `title.replace(/\*\*/g, "").replace(/[:.]\s*$/, "")`.
fn clean_title(title: &str) -> String {
    let t = title.replace("**", "");
    let body = t.trim_end_matches(js::is_space);
    match body.strip_suffix(':').or_else(|| body.strip_suffix('.')) {
        Some(cut) => cut.to_string(),
        None => t,
    }
}

/// `bandLayout(width, n)`: as many cards on a line as fit (one at least, the band's at most),
/// each at most 262 wide, 10 apart; the rest wrap to the next line. `width` is the timeline's
/// content less its 16 px on each side.
pub fn band_layout(width: f64, n: usize) -> BandLayout {
    let n = n.max(1);
    let fit = ((width + CARD_GAP) / CARD_ROOM).floor();
    let per_line = if fit.is_finite() && fit >= 1. { (fit as usize).min(n) } else { 1 };
    let card = CARD_WIDTH.min((width - CARD_GAP * (per_line as f64 - 1.)) / per_line as f64);
    BandLayout { per_line, card, gap: CARD_GAP, lines: n.div_ceil(per_line) }
}

/// `openWidth(width)`: an extended card's width.
pub fn open_width(width: f64) -> f64 {
    width.min(OPEN_MIN.max(OPEN_SHARE * width))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(text: &str) -> (String, String) {
        let e = message_essence(text);
        (e.title, e.rest)
    }

    #[test]
    fn a_message_s_essence_is_its_heading_its_bold_or_its_first_sentence() {
        assert_eq!(e("## Head for your rerun\n\nThe rest."), ("Head for your rerun".into(), "The rest.".into()));
        assert_eq!(e("**MERGE** per `x` a `y`.\nmore"), ("MERGE".into(), "per `x` a `y`.\nmore".into()));
        assert_eq!(e("**Head:** body"), ("Head".into(), "body".into()));
        assert_eq!(
            e("Nota: Reviewer, eighth reading (026e5e85..4f6a8511), first note: nothing so far."),
            ("Reviewer, eighth reading (026e5e85..4f6a8511), first note".into(), "nothing so far.".into())
        );
        // Not before the 13th character, not inside parentheses or a code span.
        assert_eq!(e("Ok. Then we go on. Fine"), ("Ok. Then we go on".into(), "Fine".into()));
        assert_eq!(e("A check (see a.b: c) of `x. y` ends here. Next"), ("A check (see a.b: c) of `x. y` ends here".into(), "Next".into()));
        // No end: the line, cut at 150.
        let long = format!("{}{}\nnext", "a".repeat(150), "b".repeat(50));
        assert_eq!(e(&long), (format!("{}…", "a".repeat(150)), format!("{}\nnext", "b".repeat(50))));
        assert_eq!(e("\n\n  \nshort line\nsecond"), ("short line".into(), "second".into()));
        assert_eq!(e(""), (String::new(), String::new()));
    }

    #[test]
    fn a_band_wraps_its_cards_and_an_open_card_takes_most_of_the_line() {
        assert_eq!(band_layout(728., 3), BandLayout { per_line: 3, card: 236., gap: 10., lines: 1 });
        assert_eq!(band_layout(1068., 3), BandLayout { per_line: 3, card: 262., gap: 10., lines: 1 });
        assert_eq!(band_layout(488., 3), BandLayout { per_line: 2, card: 239., gap: 10., lines: 2 });
        assert_eq!(band_layout(200., 3), BandLayout { per_line: 1, card: 200., gap: 10., lines: 3 });
        assert_eq!(band_layout(1068., 1).per_line, 1);
        assert!((open_width(728.) - 626.08).abs() < 0.01);
        assert_eq!(open_width(500.), 500.);
        assert_eq!(open_width(600.), 560.);
    }
}
