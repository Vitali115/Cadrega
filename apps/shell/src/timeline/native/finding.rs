//! The search open on a chat (⌘F), in its timeline: what find.rs finds, read from the chat's
//! blocks as they are laid out, and its hit brought in view.
//!
//! The window's pill (crate::find) says what is looked for and steps through it; the timeline
//! reads its own blocks. Each timeline keeps the search of each of its chats (`ChatView::find`):
//! the chat in front's is this Mac's timeline's, a side chat's its own timeline's (side.rs), so
//! the two are searched apart, each with its query, its hits and its place.
//!
//! Read once a frame (`find_frame`, after `step_front`), and only when the list is not what it
//! was: a block is read again when its layout is another (new text streamed into it, its width,
//! its look), the others keep what was found in them. Blocks not laid out yet have no text to
//! mark; they are laid out a few each frame (`step_front`), and counted as they are.
use super::*;
use crate::timeline::find::{BlockText, Find, Reveal, reveal_to};
use std::hash::{Hash, Hasher};

/// What lies over the top of a timeline's view, where a hit is not left: the header's fade and
/// the search's own pill (10 + 36), with room under it.
const OVER_TOP: f32 = 60.;
/// The frames a hit brought in view is looked at again for: the blocks round it, laid out as
/// they come in view, may be another height than was reckoned.
const SETTLE_FRAMES: u8 = 8;

/// A block's layout, as a number that is another whenever it is laid out again.
fn layout_stamp(block: &Block) -> u64 {
    block.drawn.as_ref().map_or(0, |d| (Arc::as_ptr(d) as usize as u64).rotate_left(17) ^ d.laid_at.to_bits() ^ d.hover_from as u64)
}

/// What a chat's list is, for the search: its blocks (the list made again is another) and each
/// one's layout.
fn list_stamp(list: &List<Block>) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    (list.revision, list.items.len()).hash(&mut hasher);
    for item in &list.items {
        layout_stamp(&item.data).hash(&mut hasher);
    }
    hasher.finish()
}

/// A block as the search reads it: its texts as laid out, those that show only under the
/// pointer left out (they are not drawn).
fn block_text(item: &Item<Block>) -> BlockText<'_> {
    let texts = item.data.drawn.as_ref().map_or_else(Vec::new, |d| d.laid.texts.iter().take(d.hover_from).map(|t| t.para.text.as_str()).collect());
    BlockText { key: &item.key, stamp: layout_stamp(&item.data), texts }
}

/// Where a hit is in the chat's content: its line's top, and that line's height.
fn hit_place(list: &List<Block>, hit: &crate::timeline::find::Hit) -> Option<(f32, f32)> {
    let item = list.items.get(hit.row)?;
    let text = item.data.drawn.as_ref()?.laid.texts.get(hit.text)?;
    let line = text.para.lines.iter().find(|l| hit.range.start < l.range.end).or(text.para.lines.last())?;
    Some((item.y + text.y + line.top, line.height))
}

impl NativeTimeline {
    /// Opens the search on a chat of this timeline, or changes what it looks for (empty: the
    /// search stays open and nothing is marked). The same words again change nothing.
    pub fn find_set(&mut self, chat: &str, query: &str) {
        if let Some(view) = self.chats.get_mut(chat) {
            view.find.get_or_insert_with(Find::default).set_query(query);
        }
    }

    /// The next hit, or the one before, round the ends; brought in view. False with none.
    pub fn find_step(&mut self, chat: &str, forward: bool) -> bool {
        self.chats.get_mut(chat).and_then(|view| view.find.as_mut()).is_some_and(|find| find.step(forward))
    }

    /// The search closed: its marks go.
    pub fn find_close(&mut self, chat: &str) {
        if let Some(view) = self.chats.get_mut(chat) {
            view.find = None;
        }
    }

    /// The hit stood on, counted from one, and how many there are; None with no search open.
    pub fn find_count(&self, chat: &str) -> Option<(usize, usize)> {
        self.chats.get(chat)?.find.as_ref().map(Find::count)
    }

    /// One frame of the search open on `chat`: its hits read again where the list changed, and
    /// the hit stood on brought in view where that was asked. True while another frame is
    /// wanted for it.
    pub(super) fn find_frame(&mut self, chat: &str, now: f64) -> bool {
        let Some(view) = self.chats.get_mut(chat) else { return false };
        let Some(find) = view.find.as_mut() else { return false };
        if find.is_empty() {
            return false;
        }
        let stamp = list_stamp(&view.list);
        if find.stale(stamp) {
            let shown = view.list.shown();
            let view_row = view.list.visible(shown, shown + view.list.viewport.max(1.)).start;
            find.scan(stamp, view_row, view.list.items.iter().map(block_text));
        }
        let settling = match find.reveal {
            Reveal::No => return false,
            Reveal::Wanted => false,
            Reveal::Settling(_) => true,
        };
        // The reader's own hand on the list since: where it goes is theirs.
        if settling && view.list.scrolling(now) {
            find.reveal = Reveal::No;
            return false;
        }
        // Asked with nothing found yet: kept for the hit that a block laid out later brings.
        let Some(hit) = find.active().cloned() else { return false };
        let Some((y, line)) = hit_place(&view.list, &hit) else { return true };
        if let Some(to) = reveal_to(y, line, view.list.scroll, view.list.viewport, OVER_TOP)
            && (to.min(view.list.max()) - view.list.scroll).abs() > 0.5
        {
            view.list.reveal(to);
        }
        find.reveal = match find.reveal {
            Reveal::Settling(n) if n <= 1 => Reveal::No,
            Reveal::Settling(n) => Reveal::Settling(n - 1),
            _ => Reveal::Settling(SETTLE_FRAMES),
        };
        find.reveal != Reveal::No
    }
}

/// Chats laid out by hand, for the checks here and the window's (crate::find): a timeline with
/// a chat in front whose blocks are these texts, as if shaped.
#[cfg(test)]
pub(crate) mod fixture {
    use super::*;
    use crate::timeline::layout::TextBox;
    use crate::timeline::text::{Line, Paragraph};

    /// A text box of one line, 24 high, `y` down its block.
    fn text_box(text: &str, y: f32) -> TextBox<Glyphs> {
        let line = Line { range: 0..text.len(), top: 0., height: 24., baseline: 18., x: 0., width: 300., frags: Vec::new() };
        let para = Paragraph { text: text.to_owned(), styles: Vec::new(), items: Vec::new(), lines: vec![line], height: 24., max_width: 300., links: Vec::new(), reply_links: Vec::new(), base: None };
        TextBox { x: 0., y, width: 300., para, role: Role::Paragraph, tag: "p", path: String::new(), clip: None }
    }

    /// A block 400 high laid out with these texts, 40 apart from its top; `at`: when it was laid out.
    pub(super) fn block(key: &str, row: usize, texts: &[&str], at: f64) -> Item<Block> {
        let laid = Laid { width: 300., height: 400., texts: texts.iter().enumerate().map(|(n, t)| text_box(t, 40. * n as f32)).collect(), ..Default::default() };
        let drawn = Drawn { laid: Arc::new(laid), laid_at: at, ..Default::default() };
        let spec = Spec { key: key.to_owned(), row, row_id: key.to_owned(), kind: Kind::End, gap: 0., estimate: 400. };
        Item::new(key, 0., 400., Block { spec, drawn: Some(Arc::new(drawn)) })
    }

    /// A chat of these blocks in a view 600 high, read from its top.
    pub(super) fn chat(id: &str, blocks: Vec<Item<Block>>) -> ChatView {
        let mut view = ChatView::new(id);
        view.list.replace(blocks, 0.);
        view.list.set_viewport(600.);
        view.list.pinned = false;
        view.list.scroll_to(0.);
        view
    }

    impl NativeTimeline {
        /// `chat` in front of this timeline, its blocks one for each of these texts.
        pub(crate) fn test_chat(&mut self, id: &str, texts: &[&str]) {
            let blocks = texts.iter().enumerate().map(|(n, text)| block(&format!("prose:{n}:0"), n, &[text], 1.)).collect();
            self.chats.insert(id.to_owned(), chat(id, blocks));
            self.front = id.to_owned();
        }

        /// More text arrives in a block of `chat`, as an answer streams: it is laid out again.
        pub(crate) fn test_stream(&mut self, id: &str, row: usize, text: &str) {
            let view = self.chats.get_mut(id).expect("the chat");
            let key = view.list.items[row].key.clone();
            view.list.items[row] = block(&key, row, &[text], epoch_ms());
            view.list.place();
        }

        /// One frame of the search open on `chat`, as `prepare` gives it.
        pub(crate) fn test_find_frame(&mut self, id: &str) -> bool {
            self.find_frame(id, 0.)
        }

        /// Where `chat`'s view is scrolled.
        pub(crate) fn test_scroll(&self, id: &str) -> f32 {
            self.chats[id].list.scroll
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fixture::{block, chat};
    use super::*;
    use crate::timeline::find::Hit;

    /// A timeline with a chat of six blocks in front, «città» in three of them.
    fn timeline(cx: &mut gpui::TestAppContext) -> Entity<NativeTimeline> {
        let timeline = cx.new(NativeTimeline::new);
        timeline.update(cx, |t, _| {
            let blocks = vec![
                block("user:1", 0, &["Parlami della città"], 1.),
                block("prose:1:0", 1, &["Roma è una CITTÀ antica.", "Perché? Così."], 1.),
                block("log:1", 2, &["Lettura di 3 file"], 1.),
                block("user:2", 3, &["E Milano?"], 1.),
                block("prose:2:0", 4, &["Milano è una Città più giovane, però è grande."], 1.),
                block("end", 5, &[], 1.),
            ];
            t.chats.insert("c".into(), chat("c", blocks));
            t.front = "c".into();
        });
        timeline
    }

    #[test]
    fn a_chats_blocks_are_searched_as_laid_out_and_the_hit_is_brought_in_view() {
        let mut cx = gpui::TestAppContext::single();
        let timeline = timeline(&mut cx);
        timeline.update(&mut cx, |t, _| {
            // No search open: nothing to do, nothing counted.
            assert!(!t.find_frame("c", 0.));
            assert_eq!(t.find_count("c"), None);
            assert!(!t.find_step("c", true));
            // Opened with nothing typed: open, nothing found, nothing marked.
            t.find_set("c", "");
            assert!(!t.find_frame("c", 0.));
            assert_eq!(t.find_count("c"), Some((0, 0)));
            // «città», whatever its case, in a person's message and in two answers.
            t.find_set("c", "città");
            assert!(t.find_frame("c", 0.), "the first hit is brought in view over the next frames");
            assert_eq!(t.find_count("c"), Some((1, 3)));
            let view = t.chats.get("c").unwrap();
            let find = view.find.as_ref().unwrap();
            assert_eq!(find.hits(), [Hit { row: 0, text: 0, range: 14..20 }, Hit { row: 1, text: 0, range: 12..18 }, Hit { row: 4, text: 0, range: 14..20 }]);
            // The bytes are the laid out text's own, after its accents («è» is two bytes).
            assert_eq!(&view.list.items[1].data.drawn.as_ref().unwrap().laid.texts[0].para.text[12..18], "CITTÀ");
            assert_eq!(find.in_row(4).len(), 1);
            // The first is at the content's top: under the pill there, as far down as the top lets it.
            assert_eq!(view.list.scroll, 0.);
            // The next is in view and clear of the pill (block two starts at 400): nothing moves.
            assert!(t.find_step("c", true));
            t.find_frame("c", 0.);
            assert_eq!((t.find_count("c"), t.chats["c"].list.scroll), (Some((2, 3)), 0.));
            // The third is far below (1600): its line 32 % of the way down the view.
            assert!(t.find_step("c", true));
            t.find_frame("c", 0.);
            let list = &t.chats["c"].list;
            assert_eq!((t.find_count("c"), list.scroll), (Some((3, 3)), 1600. - 0.32 * 600.));
            assert!(!list.pinned, "away from the end: a stream does not pull the view back");
            // Round to the first: back up, and clear of what lies over the view's top.
            assert!(t.find_step("c", true));
            t.find_frame("c", 0.);
            assert_eq!((t.find_count("c"), t.chats["c"].list.scroll), (Some((1, 3)), 0.));
            // And back round to the last.
            assert!(t.find_step("c", false));
            t.find_frame("c", 0.);
            assert_eq!(t.find_count("c"), Some((3, 3)));
            // It settles, and then asks for no more frames.
            let mut frames = 0;
            while t.find_frame("c", 0.) {
                frames += 1;
                assert!(frames < 32, "it never settles");
            }
            assert_eq!(t.chats["c"].list.scroll, 1600. - 0.32 * 600.);
        });
        cx.quit();
    }

    #[test]
    fn new_text_is_found_as_it_comes_and_the_hit_stood_on_is_kept() {
        let mut cx = gpui::TestAppContext::single();
        let timeline = timeline(&mut cx);
        timeline.update(&mut cx, |t, _| {
            t.find_set("c", "milano");
            while t.find_frame("c", 0.) {}
            assert_eq!(t.find_count("c"), Some((1, 2)));
            assert!(t.find_step("c", true));
            while t.find_frame("c", 0.) {}
            let scroll = t.chats["c"].list.scroll;
            // The answer goes on under the reader: its block laid out again with more text.
            let view = t.chats.get_mut("c").unwrap();
            view.list.items[4] = block("prose:2:0", 4, &["Milano è una Città più giovane, però è grande. Milano, sì: MILANO."], 2.);
            view.list.place();
            assert!(!t.find_frame("c", 0.), "what is new is found, and the view stays where the reader has it");
            assert_eq!(t.find_count("c"), Some((2, 4)));
            assert_eq!(t.chats["c"].list.scroll, scroll);
            // A block not laid out (just made, its text not shaped yet) has nothing to find, and is no error.
            let view = t.chats.get_mut("c").unwrap();
            view.list.items[4].data.drawn = None;
            t.find_frame("c", 0.);
            assert_eq!(t.find_count("c"), Some((1, 1)));
            // Laid out again: found again, and the search stays on the hit it moved to.
            let view = t.chats.get_mut("c").unwrap();
            view.list.items[4] = block("prose:2:0", 4, &["Milano, di nuovo."], 3.);
            view.list.place();
            t.find_frame("c", 0.);
            assert_eq!(t.find_count("c"), Some((1, 2)));
            // The blocks made again from the rows (another list): no panic, the hits its own.
            let view = t.chats.get_mut("c").unwrap();
            view.list.replace(vec![block("user:9", 0, &["Solo Milano"], 4.)], 0.);
            t.find_frame("c", 0.);
            assert_eq!(t.find_count("c"), Some((1, 1)));
            // Text shown only under the pointer is not drawn, so not found.
            let view = t.chats.get_mut("c").unwrap();
            let mut item = block("user:9", 0, &["Solo Milano", "Copia Milano"], 5.);
            let mut drawn = (**item.data.drawn.as_ref().unwrap()).clone();
            drawn.hover_from = 1;
            item.data.drawn = Some(Arc::new(drawn));
            view.list.replace(vec![item], 0.);
            t.find_frame("c", 0.);
            assert_eq!(t.find_count("c"), Some((1, 1)));
            // A chat read at its end, as chats are: the hit nearest what shows, the last one.
            let view = t.chats.get_mut("c").unwrap();
            view.list.replace((0..6).map(|n| block(&format!("user:{n}"), n, &[if n < 2 { "Ancora Milano" } else { "Altro" }], 6.)).collect(), 0.);
            view.list.jump_to_end();
            t.find_set("c", "ancora");
            while t.find_frame("c", 0.) {}
            assert_eq!(t.find_count("c"), Some((2, 2)), "none in view or after: the last before it");
            assert!(t.find_step("c", true));
            assert_eq!(t.find_count("c"), Some((1, 2)), "and the next after the last is the first");
            // Back at the end, hits in view there: the first of those, not the chat's first.
            t.chats.get_mut("c").unwrap().list.jump_to_end();
            t.find_set("c", "altro");
            while t.find_frame("c", 0.) {}
            let (at, of) = t.find_count("c").unwrap();
            assert!(of == 4 && at >= 2, "{at}/{of}");
            // Closed: no marks, no count.
            t.find_close("c");
            assert_eq!(t.find_count("c"), None);
            assert!(t.chats["c"].find.is_none() && !t.find_frame("c", 0.));
        });
        cx.quit();
    }

    #[test]
    fn the_chat_in_front_and_a_side_chat_are_searched_apart() {
        // Two timelines, as the window has them: this Mac's for the chat in front, and a side
        // chat's own (side.rs). Even the same chat in both is searched apart.
        let mut cx = gpui::TestAppContext::single();
        let main = timeline(&mut cx);
        let side = timeline(&mut cx);
        side.update(&mut cx, |t, _| {
            let blocks = vec![block("user:7", 0, &["Controlla i test"], 1.), block("prose:7:0", 1, &["I test passano: test per test."], 1.)];
            t.chats.insert("child".into(), chat("child", blocks));
            t.front = "child".into();
        });
        main.update(&mut cx, |t, _| {
            t.find_set("c", "città");
            while t.find_frame("c", 0.) {}
            t.find_step("c", true);
        });
        side.update(&mut cx, |t, _| {
            t.find_set("child", "TEST");
            while t.find_frame("child", 0.) {}
            // The chat the main timeline searches is here too, and not searched here.
            assert_eq!((t.find_count("child"), t.find_count("c")), (Some((1, 4)), None));
            t.find_step("child", false);
            assert_eq!(t.find_count("child"), Some((4, 4)));
        });
        main.update(&mut cx, |t, _| {
            assert_eq!(t.find_count("c"), Some((2, 3)), "the side chat's steps moved nothing here");
            assert_eq!(t.chats["c"].find.as_ref().unwrap().query(), "città");
            t.find_close("c");
        });
        side.update(&mut cx, |t, _| {
            assert_eq!(t.find_count("child"), Some((4, 4)), "the other one closed: this one stays");
            assert_eq!(t.chats["child"].find.as_ref().unwrap().query(), "TEST");
        });
        cx.quit();
    }
}
