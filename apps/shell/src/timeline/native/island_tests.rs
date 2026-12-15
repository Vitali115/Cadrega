//! The pages an agent showed as the reader's own frame names them (`step_front`): a loaded
//! journal with one such page through the real reader, as idle_tests.rs runs it.
use super::*;
use cadrega_transcript::timeline::Command;
use gpui::{IntoElement, Render, TestAppContext};

const CHAT: &str = "chat-with-a-page";
const RUN: &str = "run-with-a-page";
const PAGE: &str = "page";
const START: f64 = 20_125.;

struct Root(Entity<NativeTimeline>);
impl Render for Root {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement { gpui::div() }
}

/// A page an agent showed, measured and with a still of either theme.
fn page() -> Value {
    json!({"id":PAGE,"kind":"tool","title":"Widget","text":"","status":"completed",
        "conversationId":CHAT,"runId":RUN,"seq":2,"order":2,"createdAt":START,
        "activity":{"kind":"mcp","server":"cadrega_canvas","tool":"show_widget"},
        "visual":{"kind":"widget","sha256":"ab".repeat(32),"width":600,"height":300,"posters":{"dark":"p.dark.jpg","light":"p.light.jpg"}}})
}

fn with_reader(check: impl FnOnce(&mut NativeTimeline, &mut Window, &mut Context<NativeTimeline>)) {
    let mut app = TestAppContext::single();
    app.update(crate::app::init_test);
    let root = app.add_window(|_, cx| Root(cx.new(NativeTimeline::new)));
    root.update(&mut app, |root, window, cx| root.0.update(cx, |reader, cx| {
        let mut feed = Feed::new(CHAT, "island-reader-test");
        feed.select();
        let watch = feed.take_requests().into_iter().find(|r| matches!(r.command, Command::Watch { .. })).unwrap();
        feed.timeline.answer(watch.id, Ok(Value::Null), START);
        let request = feed.take_requests().into_iter().find(|r| matches!(r.command, Command::Page { .. })).unwrap();
        let turn = json!({"id":RUN,"runId":RUN,"conversationId":CHAT,"startedAt":START,"status":"completed","endedAt":START+2_000.});
        feed.timeline.answer(request.id, Ok(json!({"items":[page()],"turns":[turn],"state":{"outcome":0,"seen":0}})), START);
        assert!(!feed.timeline.loading());
        reader.front = CHAT.into();
        reader.chats.insert(CHAT.into(), ChatView::new(CHAT));
        reader.feed = Some(feed);
        check(reader, window, cx);
    })).unwrap();
    app.quit();
}

const HOME: Rect = Rect { x: 0., y: 0., w: 760., h: 680. };

/// A frame with `front` in front: its list at `place` (none: its column shows no timeline),
/// showing only `clip` of it.
fn frame(t: &mut NativeTimeline, window: &mut Window, cx: &mut Context<NativeTimeline>, now: f64, front: &str, place: Option<Rect>, clip: Option<Rect>) -> bool {
    let places: Vec<(String, Rect, (f32, f32, f32))> = place.map(|rect| (front.to_owned(), rect, (rect.x, rect.w, 0.))).into_iter().collect();
    let clips: Vec<(String, Rect)> = clip.map(|c| (front.to_owned(), c)).into_iter().collect();
    let appearance = cadrega_core_client::Appearance { transcript_view: TranscriptView::Detailed, ..Default::default() };
    let make = || WorkLook::new(crate::kit::Mode::Light, crate::kit::style::StyleDoc::flat(), None, false);
    t.prepare(Frame {
        front, run: None, activity: Default::default(), approvals: &[], labels_on_screen: true, appearance: Some(&appearance),
        look_key: "test", make_look: &make, neighbours: &[], places: &places, clips: &clips, unders: &[],
        window: (HOME.w, HOME.h), now, moving: false, ahead: &[], chats_rev: (0,0), accounts_rev: 0, accounts: &Default::default, docked: &[], underlaps: &[], footers: &[],
    }, window, cx)
}

/// The page's block in view as the islands' frame has it.
fn seen(t: &NativeTimeline) -> &super::super::islands::Candidate {
    assert_eq!(t.islands.seen.len(), 1, "the page is a block in view: {:?}", t.islands.seen);
    &t.islands.seen[0]
}

#[test]
fn the_page_in_view_is_its_chat_s_with_its_still_and_whole_in_its_column() {
    with_reader(|t, w, cx| {
        frame(t, w, cx, START + 10., CHAT, Some(HOME), None);
        let c = seen(t);
        assert_eq!((c.item.as_str(), c.conversation.as_str(), c.still), (PAGE, CHAT, true));
        assert_eq!(c.clip, c.frame, "all of it shows");
        assert!(c.frame.x >= HOME.x && c.frame.x + c.frame.w <= HOME.x + HOME.w, "inside its column: {:?}", c.frame);
    });
}

/// A column that shows less than its width (the floating card shrinking, a column the full view
/// leaves a part of): its page is cut there sideways too, and one wholly out of it is no block
/// in view. Cut only above and below, it lay over what is beside the column.
#[test]
fn a_page_is_cut_sideways_to_what_its_column_shows() {
    with_reader(|t, w, cx| {
        frame(t, w, cx, START + 10., CHAT, Some(HOME), None);
        let whole = seen(t).frame;
        // What shows begins inside the page, and ends inside it.
        let (from, to) = (whole.x + 100., whole.x + whole.w - 60.);
        frame(t, w, cx, START + 20., CHAT, Some(HOME), Some(Rect { x: from, y: 0., w: to - from, h: HOME.h }));
        let c = seen(t).clone();
        assert_eq!(c.frame, whole, "laid out where it was");
        assert_eq!((c.clip.x, c.clip.w), (from, to - from), "cut left and right");
        assert_eq!((c.clip.y, c.clip.h), (whole.y, whole.h));
        // Nothing of the column's width shows where the page is: no block in view.
        frame(t, w, cx, START + 30., CHAT, Some(HOME), Some(Rect { x: whole.x + whole.w + 5., y: 0., w: 40., h: HOME.h }));
        assert!(t.islands.seen.is_empty(), "wholly aside: {:?}", t.islands.seen);
        // And back.
        frame(t, w, cx, START + 40., CHAT, Some(HOME), None);
        assert_eq!(seen(t).clip, whole);
    });
}

/// The window read is another chat's (the chat before's, or none yet while this one's page is
/// read) and the list is laid out from its kept blocks: its pages are still this chat's, and a
/// record that cannot be read is not taken for a page with no still.
#[test]
fn a_page_laid_out_before_its_window_is_read_is_its_own_chat_s_and_not_forced_live() {
    with_reader(|t, w, cx| {
        frame(t, w, cx, START + 10., CHAT, Some(HOME), None);
        let whole = seen(t).frame;
        // The window now reads another chat: this chat's blocks stay as laid out.
        t.feed.as_mut().unwrap().timeline.select("the-chat-before");
        assert_ne!(t.feed.as_ref().unwrap().timeline.selected(), CHAT);
        frame(t, w, cx, START + 20., CHAT, Some(HOME), None);
        let c = seen(t);
        assert_eq!(c.conversation, CHAT, "named by its list's chat, not by the window's");
        assert!(c.still, "an unread record is not a page with nothing but itself to show");
        assert_eq!(c.frame, whole);
    });
}

/// In front with no place for its list: what the islands last saw of the chat before goes
/// (step_front's else), and what they saw of the same chat stays without being placed.
#[test]
fn a_front_with_no_place_lets_go_of_the_chat_before_s_pages_and_keeps_its_own_unplaced() {
    use super::super::islands::{Ledger, Pages, Slot};
    #[derive(Default)]
    struct Open(std::collections::HashSet<String>);
    impl Ledger for Open {
        fn has(&self, id: &str) -> bool { self.0.contains(id) }
        fn open(&mut self, slot: &Slot) -> bool { self.0.insert(slot.id.clone()) }
        fn close(&mut self, id: &str) { self.0.remove(id); }
    }
    with_reader(|t, w, cx| {
        let (mut pages, mut open) = (Pages::default(), Open::default());
        frame(t, w, cx, START + 10., CHAT, Some(HOME), None);
        pages.test_frame(&mut [&mut t.islands], 10., &mut open);
        assert_eq!(t.islands.slots.len(), 1, "live at home");
        // The same chat, its column showing no timeline: kept, not placed.
        frame(t, w, cx, START + 20., CHAT, None, None);
        assert!(t.islands.slots.is_empty(), "no island with no place");
        assert_eq!(seen(t).conversation, CHAT);
        pages.test_frame(&mut [&mut t.islands], 20., &mut open);
        assert!(t.islands.slots.is_empty() && open.0.contains("island:page"), "its page open, placed nowhere");
        // Back at home: placed again, the same page.
        frame(t, w, cx, START + 30., CHAT, Some(HOME), None);
        pages.test_frame(&mut [&mut t.islands], 30., &mut open);
        assert_eq!(t.islands.slots.len(), 1);
        // Another chat in front with no place for its list: nothing of this one's stays.
        t.chats.insert("next".into(), ChatView::new("next"));
        frame(t, w, cx, START + 40., "next", None, None);
        assert!(t.islands.seen.is_empty() && t.islands.slots.is_empty(), "the chat before's pages are not this frame's: {:?}", t.islands.seen);
        pages.test_frame(&mut [&mut t.islands], 40., &mut open);
        assert!(t.islands.slots.is_empty());
    });
}

/// A new chat's page in front (no timeline): the islands' frame is empty.
#[test]
fn a_new_chat_in_front_has_none_of_the_chat_before_s_pages() {
    with_reader(|t, w, cx| {
        frame(t, w, cx, START + 10., CHAT, Some(HOME), None);
        assert_eq!(t.islands.seen.len(), 1);
        frame(t, w, cx, START + 20., "new", None, None);
        assert!(t.islands.seen.is_empty() && t.islands.slots.is_empty());
    });
}

#[test]
fn a_candidate_is_named_by_its_list_s_chat_and_cut_to_what_shows() {
    let seen = Rect { x: 100., y: 0., w: 300., h: 500. };
    let c = island_candidate("mine", "item", Rect { x: 50., y: 20., w: 200., h: 100. }, seen, Some(false));
    assert_eq!((c.conversation.as_str(), c.item.as_str(), c.still), ("mine", "item", false));
    assert_eq!(c.clip, Rect { x: 100., y: 20., w: 150., h: 100. });
    assert!(island_candidate("mine", "item", c.frame, seen, None).still, "unread: not a page with no still");
    assert!(island_candidate("mine", "item", c.frame, seen, Some(true)).still);
}
