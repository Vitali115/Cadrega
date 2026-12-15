//! What the TypeScript gets from JavaScript itself, where Rust answers otherwise.
//!
//! - **Lengths.** `string.length` and `slice` count UTF-16 code units; `Array.from(text)`
//!   counts code points (Rust's `chars`). The timeline uses both, on purpose: a record's
//!   `length` is in code points, its visible text is cut in code units.
//! - **Whitespace.** `trim()` and a regular expression's `\s` take ECMAScript's WhiteSpace and
//!   LineTerminator: U+FEFF counts, U+0085 does not. Rust's `trim` is the other way round.
//! - **Numbers.** `toFixed` rounds the double's exact value half up; Rust's formatting rounds
//!   half to even.

/// ECMAScript's WhiteSpace and LineTerminator, what `trim()` and `\s` match.
pub fn is_space(c: char) -> bool {
    matches!(
        c,
        '\u{9}'..='\u{d}'
            | ' '
            | '\u{a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

/// `text.trim()`.
pub fn trim(text: &str) -> &str {
    text.trim_matches(is_space)
}

/// `!text.trim()`: nothing but whitespace.
pub fn blank(text: &str) -> bool {
    text.chars().all(is_space)
}

/// `text.length`.
pub fn utf16_len(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}

/// `Array.from(text).length`: code points.
pub fn code_points(text: &str) -> u64 {
    text.chars().count() as u64
}

/// `text.slice(-count)`: the last `count` UTF-16 code units. Where that cuts a pair, JavaScript
/// keeps the lone low surrogate, which is drawn as U+FFFD; so does this (`toWellFormed`).
pub fn tail_utf16(text: &str, count: usize) -> String {
    // A UTF-16 unit is at least one UTF-8 byte: a text this short in bytes is whole.
    if count == 0 {
        return String::new();
    }
    if text.len() <= count {
        return text.to_owned();
    }
    tail_utf16_cut(text, count).unwrap_or_else(|| text.to_owned())
}

/// `tail_utf16` of a text that is given: the text itself while it is whole, which a record's
/// text is at every word written to it until it passes its limit (no copy of it, and no count
/// of it while its bytes alone say it fits).
pub fn tail_utf16_of(text: String, count: usize) -> String {
    if count == 0 {
        return String::new();
    }
    if text.len() <= count {
        return text;
    }
    match tail_utf16_cut(&text, count) {
        Some(cut) => cut,
        None => text,
    }
}

/// The tail of a text longer than `count` bytes; None when it is whole all the same.
fn tail_utf16_cut(text: &str, count: usize) -> Option<String> {
    let total = utf16_len(text);
    if total <= count {
        return None;
    }
    let mut skip = total - count;
    for (at, c) in text.char_indices() {
        let units = c.len_utf16();
        if skip == 0 {
            return Some(text[at..].to_owned());
        }
        if units > skip {
            // The cut falls inside this pair: its low half stays, alone.
            return Some(format!("\u{fffd}{}", &text[at + c.len_utf8()..]));
        }
        skip -= units;
    }
    Some(String::new())
}

/// `textTail` (contracts/activity.ts): whole while its UTF-16 length fits, else its last
/// `count` code points. The test and the cut count differently, as in the TypeScript.
pub fn text_tail(text: &str, count: usize) -> String {
    text_tail_cut(text, count).unwrap_or_else(|| text.to_owned())
}

/// `text_tail` of a text that is given: the text itself while it is whole (`tail_utf16_of`).
pub fn text_tail_of(text: String, count: usize) -> String {
    match text_tail_cut(&text, count) {
        Some(cut) => cut,
        None => text,
    }
}

/// The last `count` code points of a text too long for it; None while it is whole.
fn text_tail_cut(text: &str, count: usize) -> Option<String> {
    // A UTF-16 unit is at least one UTF-8 byte: a text this short in bytes fits.
    if text.len() <= count || utf16_len(text) <= count {
        return None;
    }
    let points = text.chars().count();
    if count >= points {
        return None;
    }
    let start = text.char_indices().nth(points - count).map_or(text.len(), |(at, _)| at);
    Some(text[start..].to_owned())
}

/// `value.toFixed(digits)` for a finite value below 1e21.
pub fn to_fixed(value: f64, digits: usize) -> String {
    let negative = value < 0.0;
    // Rust writes a double's exact decimal value when asked for enough digits.
    let exact = format!("{:.*}", digits + 40, value.abs());
    let (whole, fraction) = exact.split_once('.').unwrap_or((&exact, ""));
    let mut digits_kept: Vec<u8> = whole.bytes().chain(fraction.bytes().take(digits)).map(|b| b - b'0').collect();
    let rest = &fraction[digits.min(fraction.len())..];
    // Half up on the exact value: the first dropped digit decides, ties included.
    if rest.as_bytes().first().is_some_and(|&d| d >= b'5') {
        let mut i = digits_kept.len();
        loop {
            if i == 0 {
                digits_kept.insert(0, 1);
                break;
            }
            i -= 1;
            if digits_kept[i] == 9 {
                digits_kept[i] = 0;
            } else {
                digits_kept[i] += 1;
                break;
            }
        }
    }
    let split = digits_kept.len() - digits;
    let text: String = digits_kept.iter().map(|d| char::from(b'0' + d)).collect();
    let (int, frac) = text.split_at(split);
    let int = if int.is_empty() { "0" } else { int };
    let body = if digits == 0 { int.to_owned() } else { format!("{int}.{frac}") };
    let zero = body.bytes().all(|b| b == b'0' || b == b'.');
    if negative && !zero { format!("-{body}") } else { body }
}

/// `String(value)` for the numbers the timeline writes: integers and short decimals.
pub fn number(value: f64) -> String {
    if value == value.trunc() && value.abs() < 1e21 { format!("{}", value as i64) } else { format!("{value}") }
}

/// `Math.round`: halves go up, towards +∞ (Rust's `round` takes them away from zero).
pub fn round(value: f64) -> f64 {
    let r = value.round();
    if r - value == -0.5 { r + 1.0 } else { r }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trim_is_ecmascripts() {
        assert_eq!(trim("\u{feff} a \u{3000}"), "a");
        assert_eq!(trim("\u{85}a"), "\u{85}a");
        assert!(blank("\u{2028}\t"));
        assert!(!blank("\u{85}"));
    }

    #[test]
    fn slices_count_utf16_units() {
        assert_eq!(tail_utf16("ab😀c", 3), "😀c");
        // The cut inside the pair keeps its low half, drawn as U+FFFD.
        assert_eq!(tail_utf16("ab😀c", 2), "\u{fffd}c");
        assert_eq!(tail_utf16("abc", 5), "abc");
        // Six units are past four: the last four code points, which is all three.
        assert_eq!(text_tail("😀😀😀", 4), "😀😀😀");
        assert_eq!(text_tail("😀😀😀", 2), "😀😀");
        // Given the text itself, the same tails: only the copy of a whole text is spared.
        for text in ["", "abc", "ab😀c", "😀😀😀", "èèèè", "a😀", "né più né meno"] {
            for count in 0..20 {
                assert_eq!(tail_utf16_of(text.to_owned(), count), tail_utf16(text, count), "{text:?} {count}");
                assert_eq!(text_tail_of(text.to_owned(), count), text_tail(text, count), "{text:?} {count}");
            }
        }
        // As before a text's bytes said it fits: whole while its UTF-16 length does.
        assert_eq!(text_tail("èèèè", 4), "èèèè");
        assert_eq!(text_tail("èèèè", 3), "èèè");
    }

    #[test]
    fn to_fixed_rounds_the_exact_value_half_up() {
        assert_eq!(to_fixed(1.25, 1), "1.3");
        assert_eq!(to_fixed(1.45, 1), "1.4");
        assert_eq!(to_fixed(1.35, 1), "1.4");
        assert_eq!(to_fixed(99.95, 1), "100.0");
        assert_eq!(to_fixed(0.0, 1), "0.0");
        assert_eq!(to_fixed(999.5, 0), "1000");
        assert_eq!((round(2.5), round(-2.5), round(0.49999999999999994)), (3.0, -2.0, 0.0));
    }
}
