//! Find in a chat (⌘F): what is searched and what is found, apart from how it is drawn.
//!
//! A chat's timeline is searched in its text as it is laid out (`Laid::texts`, the very bytes
//! its glyphs are painted from), so a hit is a range of bytes of one text box and is marked
//! where those glyphs are (view.rs `paint_marks`). The search ignores case and nothing else:
//! «PERCHÉ» finds «perché», «e» does not find «è».
//!
//! Each timeline has its own `Find` for each of its chats (native.rs `ChatView::find`): the chat
//! in front and a side chat beside it are searched apart, each with its query, its hits and the
//! one it stands on.
use std::collections::HashMap;
use std::ops::Range;

/// A query as it is compared: in lower case. An empty one finds nothing.
pub fn fold(query: &str) -> String {
    query.chars().flat_map(char::to_lowercase).collect()
}

/// Where `needle` (folded: `fold`) is in `text`, whatever the case: ranges of `text`'s bytes, each
/// on its characters' boundaries, in order, none over another.
pub fn ranges(text: &str, needle: &str) -> Vec<Range<usize>> {
    let mut out = Vec::new();
    if needle.is_empty() || text.len() < needle.len() / 3 {
        return out;
    }
    // Plain ASCII keeps its length in lower case: the folded text's bytes are the text's.
    if text.is_ascii() {
        if !needle.is_ascii() {
            return out;
        }
        let folded = text.to_ascii_lowercase();
        let mut from = 0;
        while let Some(at) = folded[from..].find(needle) {
            let start = from + at;
            out.push(start..start + needle.len());
            from = start + needle.len();
        }
        return out;
    }
    // Else a character's lower case may be longer or shorter than it is («İ» is two characters
    // in lower case, three bytes for two): each byte of the folded text remembers the character
    // of `text` it came from, and a hit is given back in `text`'s own bytes.
    let mut folded = String::with_capacity(text.len());
    let mut origin: Vec<u32> = Vec::with_capacity(text.len());
    for (at, c) in text.char_indices() {
        for lower in c.to_lowercase() {
            folded.push(lower);
            origin.resize(folded.len(), at as u32);
        }
    }
    let char_end = |start: usize| start + text[start..].chars().next().map_or(0, char::len_utf8);
    let mut from = 0;
    while let Some(at) = folded[from..].find(needle) {
        let (a, b) = (from + at, from + at + needle.len());
        // Whole characters of `text` only: never from the middle of one's lower case, nor to it.
        let whole = (a == 0 || origin[a - 1] != origin[a]) && (b == folded.len() || origin[b] != origin[b - 1]);
        if whole {
            out.push(origin[a] as usize..char_end(origin[b - 1] as usize));
            from = b;
        } else {
            from = a + folded[a..].chars().next().map_or(1, char::len_utf8);
        }
    }
    out
}

/// A hit: bytes `range` of the text box `text` of the block at `row` of its chat's list.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Hit {
    pub row: usize,
    pub text: usize,
    pub range: Range<usize>,
}

/// A block as the search reads it: its key in the list, a number that changes whenever its
/// text may have (its layout made again), and its text boxes in order, those shown only.
pub struct BlockText<'a> {
    pub key: &'a str,
    pub stamp: u64,
    pub texts: Vec<&'a str>,
}

/// Whether the hit the search stands on is still to be brought in view.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reveal {
    No,
    /// Asked (the query changed, a step): scrolled to once the hit is there.
    Wanted,
    /// Scrolled to; checked for so many frames more, while the blocks round it are laid out.
    Settling(u8),
}

/// One chat's search in one timeline.
#[derive(Debug)]
pub struct Find {
    query: String,
    needle: String,
    hits: Vec<Hit>,
    active: Option<usize>,
    /// The hit it stands on, by its block's key, text box and first byte: found again when the
    /// blocks are made again or new text arrives.
    held: Option<(String, usize, usize)>,
    /// The blocks' keys as last read, by row.
    keys: Vec<String>,
    /// Each block's hits as last read, with the stamp they were read at: a block whose layout
    /// has not changed is not read again.
    cache: HashMap<String, (u64, Vec<(usize, Range<usize>)>)>,
    /// What the whole list was when last read (`scan`'s `stamp`).
    stamp: Option<u64>,
    pub reveal: Reveal,
}

impl Default for Find {
    fn default() -> Self {
        Find { query: String::new(), needle: String::new(), hits: Vec::new(), active: None, held: None, keys: Vec::new(), cache: HashMap::new(), stamp: None, reveal: Reveal::No }
    }
}

impl Find {
    pub fn query(&self) -> &str {
        &self.query
    }

    /// Nothing typed: nothing is searched and nothing marked.
    pub fn is_empty(&self) -> bool {
        self.needle.is_empty()
    }

    /// Another query: its hits are read at the next `scan`, the one nearest the view's top is
    /// stood on and brought in view. The same query again changes nothing.
    pub fn set_query(&mut self, query: &str) {
        if query == self.query {
            return;
        }
        self.query = query.to_owned();
        let needle = fold(query);
        if needle == self.needle {
            return;
        }
        self.needle = needle;
        self.hits.clear();
        self.active = None;
        self.held = None;
        self.cache.clear();
        self.stamp = None;
        self.reveal = if self.needle.is_empty() { Reveal::No } else { Reveal::Wanted };
    }

    /// Whether the list must be read again: it is not what it was when last read.
    pub fn stale(&self, stamp: u64) -> bool {
        !self.needle.is_empty() && self.stamp != Some(stamp)
    }

    /// Reads the blocks again (`stamp`: what the list is now, for `stale`). The hit stood on
    /// stays the same one where it still is; where it is gone, the next after its place; with
    /// none yet (a new query), the first at or after `view_row`, the first row in view, and
    /// with none there the last before it: the nearest to what the reader is looking at (a chat
    /// is read at its end, and what was said last is the likeliest meant).
    pub fn scan<'a>(&mut self, stamp: u64, view_row: usize, blocks: impl Iterator<Item = BlockText<'a>>) {
        self.stamp = Some(stamp);
        let was = self.active.and_then(|i| self.hits.get(i)).map(|h| (h.row, h.text, h.range.start));
        let mut cache = HashMap::new();
        self.hits.clear();
        self.keys.clear();
        if self.needle.is_empty() {
            self.cache.clear();
            self.active = None;
            return;
        }
        let mut held_row = None;
        for (row, block) in blocks.enumerate() {
            if self.held.as_ref().is_some_and(|(key, ..)| key == block.key) {
                held_row = Some(row);
            }
            let found = match self.cache.remove(block.key) {
                Some((at, found)) if at == block.stamp => found,
                _ => block.texts.iter().enumerate().flat_map(|(t, text)| ranges(text, &self.needle).into_iter().map(move |r| (t, r))).collect(),
            };
            self.hits.extend(found.iter().map(|(t, r)| Hit { row, text: *t, range: r.clone() }));
            self.keys.push(block.key.to_owned());
            if !found.is_empty() {
                cache.insert(block.key.to_owned(), (block.stamp, found));
            }
        }
        self.cache = cache;
        if self.hits.is_empty() {
            // Nothing now: what it stood on is remembered, should it come back (a block laid out
            // again a frame later).
            self.active = None;
            return;
        }
        let at_or_after = |place: (usize, usize, usize)| self.hits.iter().position(|h| (h.row, h.text, h.range.start) >= place);
        let last = self.hits.len() - 1;
        self.active = Some(match (&self.held, held_row) {
            // Its block is there: the same hit, else the next after where it was in it.
            (Some((_, text, start)), Some(row)) => at_or_after((row, *text, *start)).unwrap_or(last),
            // Its block is gone (its key changed under it): where it was in the list.
            (Some(_), None) => was.and_then(at_or_after).unwrap_or(last),
            (None, _) => at_or_after((view_row, 0, 0)).unwrap_or(last),
        });
        self.hold();
    }

    fn hold(&mut self) {
        self.held = self.active.and_then(|i| self.hits.get(i)).and_then(|h| Some((self.keys.get(h.row)?.clone(), h.text, h.range.start)));
    }

    /// The next hit, or the one before: past the last the first, before the first the last.
    /// Brought in view. False with no hit to stand on.
    pub fn step(&mut self, forward: bool) -> bool {
        let n = self.hits.len();
        if n == 0 {
            return false;
        }
        self.active = Some(match (self.active, forward) {
            (Some(i), true) => (i + 1) % n,
            (Some(i), false) => (i + n - 1) % n,
            (None, true) => 0,
            (None, false) => n - 1,
        });
        self.hold();
        self.reveal = Reveal::Wanted;
        true
    }

    /// The hit stood on, counted from one, and how many there are: (0, 0) with none.
    pub fn count(&self) -> (usize, usize) {
        (self.active.map_or(0, |i| i + 1), self.hits.len())
    }

    pub fn hits(&self) -> &[Hit] {
        &self.hits
    }

    pub fn active(&self) -> Option<&Hit> {
        self.active.and_then(|i| self.hits.get(i))
    }

    /// The hits of the block at `row`, in order.
    pub fn in_row(&self, row: usize) -> &[Hit] {
        let from = self.hits.partition_point(|h| h.row < row);
        let to = self.hits.partition_point(|h| h.row <= row);
        &self.hits[from..to]
    }
}

/// What a block's marks are painted from (view.rs `paint_marks`): its hits, the one stood on
/// if it is among them, and the two colours.
#[derive(Clone, Copy)]
pub struct Marks<'a> {
    pub hits: &'a [Hit],
    pub active: Option<&'a Hit>,
    pub fill: gpui::Hsla,
    pub lit: gpui::Hsla,
}

/// The marks' colours: every hit in a translucent amber, the one stood on in a brighter
/// orange, each chosen for the theme's own text over it (light text on the dark theme's, dark
/// on the light one's).
pub fn colors(dark: bool) -> (gpui::Hsla, gpui::Hsla) {
    let rgba = |r: u8, g: u8, b: u8, a: f32| gpui::Hsla::from(gpui::Rgba { r: r as f32 / 255., g: g as f32 / 255., b: b as f32 / 255., a });
    if dark { (rgba(255, 196, 0, 0.24), rgba(255, 140, 0, 0.62)) } else { (rgba(255, 204, 0, 0.40), rgba(255, 149, 0, 0.74)) }
}

/// Where the view's top goes so that a hit at `y` of the content (its line `line` high) shows
/// comfortably: about a third of the way down the view, never under what lies over the view's
/// top (`over_top`: the header's fade, the search's own pill). None where it already does.
pub fn reveal_to(y: f32, line: f32, scroll: f32, viewport: f32, over_top: f32) -> Option<f32> {
    if viewport <= 0. {
        return None;
    }
    let top = over_top.min(viewport / 2.);
    let seen = y - scroll;
    if seen >= top && seen + line <= viewport * 0.8 {
        return None;
    }
    Some((y - (viewport * 0.32).max(top)).max(0.))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cut<'a>(text: &'a str, found: &[Range<usize>]) -> Vec<&'a str> {
        found.iter().map(|r| &text[r.clone()]).collect()
    }

    #[test]
    fn the_search_ignores_case_and_gives_the_texts_own_bytes() {
        let text = "Ciao mondo. CIAO Mondo, ciao.";
        let found = ranges(text, &fold("ciao"));
        assert_eq!(found, [0..4, 12..16, 24..28]);
        assert_eq!(cut(text, &found), ["Ciao", "CIAO", "ciao"]);
        assert_eq!(ranges(text, &fold("MONDO")).len(), 2);
        // Nothing typed, nothing there, a needle longer than the text: none, and no panic.
        assert!(ranges(text, "").is_empty());
        assert!(ranges("", &fold("ciao")).is_empty());
        assert!(ranges("ci", &fold("ciao")).is_empty());
        assert!(ranges(text, &fold("zebra")).is_empty());
        // Hits do not lie over one another.
        assert_eq!(ranges("aaaa", "aa"), [0..2, 2..4]);
        assert_eq!(ranges("aaa", "aa"), [0..2]);
    }

    #[test]
    fn accented_italian_is_found_whatever_its_case_on_its_characters_boundaries() {
        let text = "Perché è così? PERCHÉ È COSÌ. Più città, più virtù: caffè.";
        for (query, want) in [("perché", vec!["Perché", "PERCHÉ"]), ("PERCHÉ", vec!["Perché", "PERCHÉ"]), ("è", vec!["è", "È", "è"]), ("così", vec!["così", "COSÌ"]), ("più", vec!["Più", "più"]), ("Ù", vec!["ù", "ù", "ù"])] {
            let found = ranges(text, &fold(query));
            assert_eq!(cut(text, &found), want, "{query}");
            for r in &found {
                assert!(text.is_char_boundary(r.start) && text.is_char_boundary(r.end), "{query}: {r:?}");
            }
        }
        // «é» is not «e», «è» is not «é»: case alone is ignored.
        assert_eq!(cut(text, &ranges(text, &fold("perche"))), Vec::<&str>::new());
        assert_eq!(cut("è é È É", &ranges("è é È É", &fold("É"))), ["é", "É"]);
        // The bytes after an accent are the text's: «è» is two bytes, the hit after it starts there.
        let text = "èèè ok";
        assert_eq!(ranges(text, &fold("OK")), [7..9]);
        assert_eq!(ranges(text, &fold("è")), [0..2, 2..4, 4..6]);
    }

    #[test]
    fn longer_characters_and_lower_cases_of_another_length_keep_the_ranges_whole() {
        // An emoji is four bytes, «日本» three each.
        let text = "ok 😀 Ok 日本語 OK";
        let found = ranges(text, &fold("ok"));
        assert_eq!(cut(text, &found), ["ok", "Ok", "OK"]);
        assert_eq!(cut(text, &ranges(text, &fold("😀 o"))), ["😀 O"]);
        assert_eq!(cut(text, &ranges(text, &fold("本語"))), ["本語"]);
        // «İ» (two bytes) is «i̇» in lower case (three bytes, two characters): the hit is the whole
        // «İ», never half of it, and what follows it is found at its own bytes.
        let text = "\u{130}stanbul è qui";
        assert_eq!(cut(text, &ranges(text, &fold("\u{130}"))), ["\u{130}"]);
        assert_eq!(cut(text, &ranges(text, &fold("stanbul"))), ["stanbul"]);
        assert_eq!(cut(text, &ranges(text, &fold("QUI"))), ["qui"]);
        // An «i» alone is not the first half of «İ».
        assert_eq!(cut(text, &ranges(text, "i")), ["i"]);
        // «ẞ» (three bytes) is «ß» (two) in lower case: shorter.
        let text = "STRA\u{1E9E}E und Straße";
        assert_eq!(cut(text, &ranges(text, &fold("straße"))), ["STRA\u{1E9E}E", "Straße"]);
        // The Kelvin sign's lower case is a plain «k»: found in a text that is not ASCII.
        let kelvin = "300 \u{212A} caldo";
        assert!(!kelvin.is_ascii());
        assert_eq!(cut(kelvin, &ranges(kelvin, &fold("k"))), ["\u{212A}"]);
        // An ASCII text and a needle that is not: nothing, at once.
        assert!(ranges("plain", &fold("è")).is_empty());
    }

    fn blocks<'a>(list: &'a [(&'a str, u64, Vec<&'a str>)]) -> impl Iterator<Item = BlockText<'a>> {
        list.iter().map(|(key, stamp, texts)| BlockText { key, stamp: *stamp, texts: texts.clone() })
    }

    #[test]
    fn next_and_previous_go_round_and_nothing_found_is_nothing_to_stand_on() {
        let list = [("user:1", 1, vec!["Uno due"]), ("prose:2:0", 1, vec!["due", "tre DUE"]), ("log:3", 1, vec!["quattro"]), ("prose:4:0", 1, vec!["Due."])];
        let mut find = Find::default();
        assert_eq!(find.count(), (0, 0));
        assert!(!find.step(true), "no query: nowhere to go");
        find.set_query("due");
        assert!(find.stale(7));
        find.scan(7, 0, blocks(&list));
        assert!(!find.stale(7) && find.stale(8));
        assert_eq!(find.count(), (1, 4));
        assert_eq!(find.hits(), [Hit { row: 0, text: 0, range: 4..7 }, Hit { row: 1, text: 0, range: 0..3 }, Hit { row: 1, text: 1, range: 4..7 }, Hit { row: 3, text: 0, range: 0..3 }]);
        assert_eq!(find.reveal, Reveal::Wanted);
        // Forward to the last, then round to the first.
        for want in [2, 3, 4, 1, 2] {
            assert!(find.step(true));
            assert_eq!(find.count(), (want, 4));
        }
        // Back past the first: the last.
        for want in [1, 4, 3] {
            assert!(find.step(false));
            assert_eq!(find.count(), (want, 4));
        }
        assert_eq!(find.active(), Some(&Hit { row: 1, text: 1, range: 4..7 }));
        assert_eq!(find.in_row(1).len(), 2);
        assert_eq!(find.in_row(2).len(), 0);
        assert_eq!(find.in_row(3), [Hit { row: 3, text: 0, range: 0..3 }]);
        // Nothing found: no hit, no step, no mark; the query is kept as typed.
        find.set_query("zebra");
        find.scan(7, 0, blocks(&list));
        assert_eq!((find.count(), find.active()), ((0, 0), None));
        assert!(!find.step(true) && !find.step(false));
        assert_eq!(find.query(), "zebra");
        // Emptied: nothing is searched, nothing marked, nothing asked of the list.
        find.set_query("");
        assert!(find.is_empty() && !find.stale(99) && find.hits().is_empty());
        assert_eq!(find.reveal, Reveal::No);
    }

    #[test]
    fn a_new_query_stands_on_the_first_hit_at_or_after_the_views_top() {
        let list = [("a", 1, vec!["eco"]), ("b", 1, vec!["eco eco"]), ("c", 1, vec!["niente"]), ("d", 1, vec!["eco"])];
        let mut find = Find::default();
        find.set_query("ECO");
        find.scan(1, 2, blocks(&list));
        assert_eq!(find.count(), (4, 4), "the view's top is at row 2: the hit in row 3");
        let mut find = Find::default();
        find.set_query("eco");
        find.scan(1, 9, blocks(&list));
        assert_eq!(find.count(), (4, 4), "none at or after the view's top (a chat read at its end): the last before it");
        // From the last, the next is the first: round.
        find.step(true);
        assert_eq!(find.count(), (1, 4));
        // The same letters in another case are the same search: where it stands is kept.
        find.step(true);
        find.reveal = Reveal::No;
        find.set_query("Eco");
        assert_eq!((find.count(), find.reveal, find.query()), ((2, 4), Reveal::No, "Eco"));
    }

    #[test]
    fn new_text_and_blocks_made_again_keep_the_hit_stood_on() {
        let mut find = Find::default();
        find.set_query("token");
        let before = [("user:1", 1, vec!["un token"]), ("prose:2:0", 1, vec!["token e token"])];
        find.scan(1, 0, blocks(&before));
        find.step(true);
        find.step(true);
        assert_eq!(find.count(), (3, 3));
        find.reveal = Reveal::No;
        // An answer streams under it: more hits, the same one stood on, and no scroll asked.
        let streamed = [("user:1", 1, vec!["un token"]), ("prose:2:0", 1, vec!["token e token"]), ("prose:3:0", 2, vec!["altro token in arrivo"])];
        find.scan(2, 0, blocks(&streamed));
        assert_eq!((find.count(), find.reveal), ((3, 4), Reveal::No));
        // A page of earlier records comes above: its rows move down, it is still the same hit.
        let paged = [("user:0", 1, vec!["token token"]), ("user:1", 1, vec!["un token"]), ("prose:2:0", 1, vec!["token e token"]), ("prose:3:0", 3, vec!["altro token in arrivo, e un token ancora"])];
        find.scan(3, 0, blocks(&paged));
        assert_eq!(find.count(), (5, 7));
        assert_eq!(find.active(), Some(&Hit { row: 2, text: 0, range: 8..13 }));
        // Its own block's text changes and the hit is gone from there: the next after its place.
        let edited = [("user:0", 1, vec!["token token"]), ("user:1", 1, vec!["un token"]), ("prose:2:0", 4, vec!["token e"]), ("prose:3:0", 3, vec!["altro token in arrivo, e un token ancora"])];
        find.scan(4, 0, blocks(&edited));
        assert_eq!(find.active(), Some(&Hit { row: 3, text: 0, range: 6..11 }));
        // Its block gone altogether: the hit where it was in the list, else the last.
        let cut_down = [("user:0", 1, vec!["token token"]), ("user:1", 1, vec!["un token"])];
        find.scan(5, 0, blocks(&cut_down));
        assert_eq!(find.count(), (3, 3));
        // Everything gone, then back: no hit meanwhile, and no panic.
        find.scan(6, 0, blocks(&[]));
        assert_eq!((find.count(), find.active()), ((0, 0), None));
        find.scan(7, 0, blocks(&cut_down));
        assert_eq!(find.count().1, 3);
        assert!(find.active().is_some());
    }

    #[test]
    fn a_block_whose_layout_has_not_changed_is_not_read_again() {
        let mut find = Find::default();
        find.set_query("a");
        find.scan(1, 0, blocks(&[("k", 5, vec!["a a"])]));
        assert_eq!(find.count().1, 2);
        // The same stamp: its hits are those read before, whatever text is given (none read).
        find.scan(2, 0, blocks(&[("k", 5, vec!["nothing here"])]));
        assert_eq!(find.count().1, 2);
        // Another stamp: read again.
        find.scan(3, 0, blocks(&[("k", 6, vec!["a a a"])]));
        assert_eq!(find.count().1, 3);
        // Another query: nothing kept from the one before.
        find.set_query("b");
        find.scan(3, 0, blocks(&[("k", 6, vec!["a a a"])]));
        assert_eq!(find.count().1, 0);
    }

    #[test]
    fn two_chats_are_searched_apart() {
        // The chat in front and a side chat beside it: each timeline's own `Find`.
        let main_list = [("user:1", 1, vec!["Rilascio 3.5: note di rilascio"]), ("prose:2:0", 1, vec!["Il rilascio è pronto."])];
        let side_list = [("user:9", 1, vec!["Controlla i test"]), ("prose:9:0", 1, vec!["I test passano, test per test."])];
        let (mut main, mut side) = (Find::default(), Find::default());
        main.set_query("rilascio");
        main.scan(1, 0, blocks(&main_list));
        side.set_query("test");
        side.scan(1, 0, blocks(&side_list));
        assert_eq!((main.count(), side.count()), ((1, 3), (1, 4)));
        // A step in one moves nothing in the other.
        side.step(true);
        side.step(true);
        assert_eq!((main.count(), side.count()), ((1, 3), (3, 4)));
        main.step(false);
        assert_eq!((main.count(), side.count()), ((3, 3), (3, 4)));
        // One closed (emptied): the other keeps its query, its hits and its place.
        main.set_query("");
        assert_eq!((main.count(), main.hits().len()), ((0, 0), 0));
        assert_eq!((side.query(), side.count()), ("test", (3, 4)));
        // And the same words in both find each its own text.
        main.set_query("test");
        main.scan(2, 0, blocks(&main_list));
        assert_eq!((main.count(), side.count()), ((0, 0), (3, 4)));
    }

    #[test]
    fn a_hit_is_brought_a_third_of_the_way_down_and_left_alone_where_it_shows() {
        // In view, clear of the pill: nothing moves.
        assert_eq!(reveal_to(1300., 24., 1000., 600., 56.), None);
        // Below the view: its line 32 % of the way down.
        assert_eq!(reveal_to(2000., 24., 1000., 600., 56.), Some(2000. - 192.));
        // Above it, and under the pill at the view's top: brought down too.
        assert_eq!(reveal_to(900., 24., 1000., 600., 56.), Some(900. - 192.));
        assert_eq!(reveal_to(1020., 24., 1000., 600., 56.), Some(1020. - 192.));
        // Too near the view's bottom (the composer's fade): brought up.
        assert!(reveal_to(1590., 24., 1000., 600., 56.).is_some());
        // Near the content's top: never before it.
        assert_eq!(reveal_to(40., 24., 500., 600., 56.), Some(0.));
        // A low view: clear of what lies over its top all the same.
        assert_eq!(reveal_to(500., 20., 0., 120., 56.), Some(500. - 56.));
        assert_eq!(reveal_to(500., 20., 0., 0., 56.), None);
    }

    #[test]
    fn the_marks_read_under_the_text_in_both_themes() {
        let (dark, dark_lit) = colors(true);
        let (light, light_lit) = colors(false);
        for (fill, lit) in [(dark, dark_lit), (light, light_lit)] {
            assert!(fill.a > 0.15 && fill.a < 0.5, "translucent: {fill:?}");
            assert!(lit.a > fill.a + 0.2 && lit.a < 1., "the one stood on is the more vivid: {lit:?}");
            // Amber, and a warmer orange.
            assert!(fill.h > 0.11 && fill.h < 0.15 && lit.h > 0.07 && lit.h < fill.h, "{fill:?} {lit:?}");
        }
        assert_ne!(dark, light);
    }
}
