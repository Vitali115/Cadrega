//! A loaded journal through the real native reader. GPUI supplies a test window and shaper.
use super::*;
use cadrega_transcript::timeline::Command;
use gpui::{IntoElement, Render, TestAppContext};

const CHAT: &str = "chat-under-test";
const RUN: &str = "run-under-test";
const START: f64 = 20_125.;

struct Root(Entity<NativeTimeline>);
impl Render for Root {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement { gpui::div() }
}

fn with_reader(item: Value, running: bool, check: impl FnOnce(&mut NativeTimeline, &mut Window, &mut Context<NativeTimeline>)) {
    with_records(vec![item], running, check);
}

fn with_records(items: Vec<Value>, running: bool, check: impl FnOnce(&mut NativeTimeline, &mut Window, &mut Context<NativeTimeline>)) {
    let count = items.len();
    let mut app = TestAppContext::single();
    app.update(crate::app::init_test);
    let root = app.add_window(|_, cx| Root(cx.new(NativeTimeline::new)));
    root.update(&mut app, |root, window, cx| root.0.update(cx, |reader, cx| {
        let mut feed = Feed::new(CHAT, "idle-reader-test");
        feed.select();
        let watch = feed.take_requests().into_iter().find(|r| matches!(r.command, Command::Watch { .. })).unwrap();
        feed.timeline.answer(watch.id, Ok(Value::Null), START);
        let request = feed.take_requests().into_iter().find(|r| matches!(r.command, Command::Page { .. })).unwrap();
        let turn = json!({"id":RUN,"runId":RUN,"conversationId":CHAT,"startedAt":START,
            "status":if running { "running" } else { "completed" },"endedAt":(!running).then_some(START+2_000.)});
        feed.timeline.answer(request.id, Ok(json!({"items":items,"turns":[turn],"state":{"outcome":0,"seen":0}})), START);
        assert_eq!(feed.timeline.items.len(), count);
        assert!(feed.timeline.turns.contains_key(RUN));
        assert!(!feed.timeline.loading());
        reader.front = CHAT.into();
        reader.chats.insert(CHAT.into(), ChatView::new(CHAT));
        reader.feed = Some(feed);
        check(reader, window, cx);
    })).unwrap();
    app.quit();
}

fn frame(t: &mut NativeTimeline, window: &mut Window, cx: &mut Context<NativeTimeline>, now: f64, view: TranscriptView, waiting: bool, clip: Option<Rect>) -> bool {
    let activity = if waiting { cadrega_core_client::RunActivity::WaitingForInput } else { cadrega_core_client::RunActivity::Active };
    frame_activity(t, window, cx, now, view, activity, clip)
}

fn frame_activity(t: &mut NativeTimeline, window: &mut Window, cx: &mut Context<NativeTimeline>, now: f64, view: TranscriptView, activity: cadrega_core_client::RunActivity, clip: Option<Rect>) -> bool {
    frame_docked(t, window, cx, now, view, activity, clip, &[])
}

/// A frame whose chat's rows go on `under` points above its rectangle (poses.rs underlap).
fn frame_under(t: &mut NativeTimeline, window: &mut Window, cx: &mut Context<NativeTimeline>, now: f64, under: f32) -> bool {
    let rect = Rect { x: 0., y: 50., w: 760., h: 680. };
    let places = [(CHAT.to_owned(), rect, (0., rect.w, 0.))];
    let appearance = cadrega_core_client::Appearance { transcript_view: TranscriptView::Detailed, ..Default::default() };
    let make = || WorkLook::new(crate::kit::Mode::Light, crate::kit::style::StyleDoc::flat(), None, false);
    let underlaps = [(CHAT.to_owned(), under)];
    t.prepare(Frame {
        front: CHAT, run: None, activity: Default::default(), approvals: &[], labels_on_screen: true, appearance: Some(&appearance),
        look_key: "test", make_look: &make, neighbours: &[], places: &places, clips: &[], unders: &[],
        window: (760., 730.), now, moving: false, ahead: &[], chats_rev: (0,0), accounts_rev: 0, accounts: &Default::default, docked: &[], underlaps: &underlaps, footers: &[],
    }, window, cx)
}

/// Normal-Full and Split: a chat's rows go on being drawn under the header, through its fade,
/// and nothing else of the list changes: the same rectangle, viewport and scroll (no scroll
/// offset is told to anyone for it). Another pose gives none, and none is kept.
#[test]
fn the_rows_go_on_under_the_header_without_moving_the_list() {
    with_reader(tool(), false, |t, w, cx| {
        frame_under(t, w, cx, START + 10., 0.);
        let (rect, left) = t.drawn_at[CHAT];
        let (viewport, content) = (t.chats[CHAT].list.viewport, t.chats[CHAT].list.content);
        frame_under(t, w, cx, START + 20., 50.);
        assert_eq!(t.underlaps.get(CHAT), Some(&50.));
        assert_eq!(t.drawn_at[CHAT], (rect, left), "the same rectangle and rows' left");
        assert_eq!((t.chats[CHAT].list.viewport, t.chats[CHAT].list.content), (viewport, content), "the same list");
        frame_under(t, w, cx, START + 30., 0.);
        assert!(t.underlaps.is_empty(), "none given, none kept");
    });
}

/// A frame whose chat's rows go on `below` points under its rectangle, under its composer
/// (poses.rs `FootFade`), and `clip` where it shows only in part.
fn frame_footer(t: &mut NativeTimeline, window: &mut Window, cx: &mut Context<NativeTimeline>, now: f64, below: f32, clip: Option<Rect>) -> bool {
    let rect = Rect { x: 0., y: 50., w: 760., h: 600. };
    let places = [(CHAT.to_owned(), rect, (0., rect.w, 0.))];
    let clips = clip.map(|c| (CHAT.to_owned(), c));
    let appearance = cadrega_core_client::Appearance { transcript_view: TranscriptView::Detailed, ..Default::default() };
    let make = || WorkLook::new(crate::kit::Mode::Light, crate::kit::style::StyleDoc::flat(), None, false);
    let footers = [(CHAT.to_owned(), below)];
    t.prepare(Frame {
        front: CHAT, run: None, activity: Default::default(), approvals: &[], labels_on_screen: true, appearance: Some(&appearance),
        look_key: "test", make_look: &make, neighbours: &[], places: &places, clips: clips.as_slice(), unders: &[],
        window: (760., 730.), now, moving: false, ahead: &[], chats_rev: (0,0), accounts_rev: 0, accounts: &Default::default, docked: &[], underlaps: &[], footers: &footers,
    }, window, cx)
}

/// Under the composer: a chat's rows go on being drawn below its rectangle, through the fade
/// into it, and nothing else of the list changes (the same rectangle, viewport, content and
/// end: the last row at the end is whole above the composer). Its pages go under it with the
/// fade's foot (`foot_fade`); shown only in part (the floating card opening) they are cut at
/// the rectangle, with the fade only away from the end; none given, none kept.
#[test]
fn the_rows_go_on_under_the_composer_without_moving_the_list() {
    with_reader(tool(), false, |t, w, cx| {
        frame_footer(t, w, cx, START + 10., 0., None);
        let (rect, left) = t.drawn_at[CHAT];
        let (viewport, content) = (t.chats[CHAT].list.viewport, t.chats[CHAT].list.content);
        assert!(t.footers.is_empty(), "none given, none kept");
        assert_eq!(t.foot_fade(CHAT).is_some(), t.chats[CHAT].foot >= 0.5, "cut at the footer: the fade only away from the end");
        frame_footer(t, w, cx, START + 20., 90., None);
        assert_eq!(t.footers.get(CHAT), Some(&90.));
        assert_eq!(t.drawn_at[CHAT], (rect, left), "the same rectangle and rows' left");
        assert_eq!((t.chats[CHAT].list.viewport, t.chats[CHAT].list.content), (viewport, content), "the same list");
        let fade = t.foot_fade(CHAT).expect("the pages go under the composer with the fade's foot");
        assert_eq!((fade.edge, fade.foot, fade.bottom), (650., 650. + crate::poses::FOOT_UNDER, 740.));
        assert!(fade.clear_at_rest());
        // Shown in part: the clip's, never under the composer.
        frame_footer(t, w, cx, START + 30., 90., Some(Rect { x: 0., y: 300., w: 760., h: 350. }));
        assert_eq!(t.foot_fade(CHAT).map(|f| f.bottom), t.foot_fade(CHAT).map(|f| f.edge));
        frame_footer(t, w, cx, START + 40., 0., None);
        assert!(t.footers.is_empty(), "none given, none kept");
    });
}

#[allow(clippy::too_many_arguments)]
fn frame_docked(t: &mut NativeTimeline, window: &mut Window, cx: &mut Context<NativeTimeline>, now: f64, view: TranscriptView, activity: cadrega_core_client::RunActivity, clip: Option<Rect>, docked: &[String]) -> bool {
    let rect = Rect { x: 0., y: 0., w: 760., h: 680. };
    let places = [(CHAT.to_owned(), rect, (0., rect.w, 0.))];
    let clips = clip.map(|c| (CHAT.to_owned(), c));
    let appearance = cadrega_core_client::Appearance { transcript_view: view, ..Default::default() };
    let make = || WorkLook::new(crate::kit::Mode::Light, crate::kit::style::StyleDoc::flat(), None, false);
    let run = t.feed.as_ref().unwrap().streaming().then_some(RUN);
    t.prepare(Frame {
        front: CHAT, run, activity, approvals: &[], labels_on_screen: true, appearance: Some(&appearance),
        look_key: "test", make_look: &make, neighbours: &[], places: &places, clips: clips.as_slice(), unders: &[],
        window: (rect.w, rect.h), now, moving: false, ahead: &[], chats_rev: (0,0), accounts_rev: 0, accounts: &Default::default, docked, underlaps: &[], footers: &[],
    }, window, cx)
}

fn layouts(t: &NativeTimeline) -> impl Iterator<Item = &worklog::Out> {
    t.chats[CHAT].list.items.iter().filter_map(|item| item.data.drawn.as_ref()?.out.as_deref())
}

#[test]
fn a_loaded_permission_wait_only_wakes_for_visible_elapsed_text() {
    for view in [TranscriptView::Compact, TranscriptView::Detailed] {
        with_reader(tool(), true, |t, w, cx| {
            for elapsed in [17_300., 17_999., 18_000., 24_250., 190_000.] {
                let now = START + elapsed;
                frame(t, w, cx, now, view, true, None);
                let want = cadrega_transcript::work_log::format_duration(elapsed);
                if view == TranscriptView::Compact {
                    assert!(layouts(t).any(|o| o.texts.iter().any(|s| s.para.text.contains(&format!("Working for {want}")))), "missing live header at {now}");
                } else {
                    let footer = layouts(t).find(|o| o.blocks.iter().any(|b| b.role == "cadrega-run-progress-glyph__layer")).unwrap();
                    let mark = footer.blocks.iter().find(|b| b.role == "cadrega-run-progress-glyph__layer").unwrap();

                    let digits: String = footer.texts.iter().skip(mark.text.unwrap()+1)
                        .take_while(|s| s.para.text != "·").map(|s| s.para.text.as_str()).collect();
                    assert_eq!(digits.replace('\u{a0}', " "), want, "footer text is current on the first draw after a tick");
                }
                assert_eq!(t.ambient_at, Some(START + (elapsed / 1000.).floor() * 1000. + 1000.), "only the next visible second may wake the reader");
            }
            frame(t, w, cx, START + 191_000., view, true, Some(Rect { x:0., y:0., w:760., h:1. }));
            assert_eq!(t.ambient_at, None, "the work row exists but its label is outside the clip");
            if view == TranscriptView::Detailed {
                frame(t, w, cx, START + 191_300., view, false, None);
                assert!(t.ambient_at.is_some_and(|at| at < START + 191_400.), "resuming still wakes the animated footer");
            }
        });
    }
}

#[test]
fn a_loaded_approval_holds_the_painted_glyph_across_elapsed_ticks() {
    with_reader(tool(), true, |t, w, cx| {
        let mut first = None;
        for elapsed in [17_300., 18_300., 21_800., 37_100.] {
            frame(t, w, cx, START + elapsed, TranscriptView::Detailed, true, None);
            let (out, mark) = layouts(t).find_map(|out|
                Some((out, out.blocks.iter().find(|b| b.role == "cadrega-run-progress-glyph__layer")?))
            ).unwrap();
            let art = (out.texts[mark.text.unwrap()].para.text.to_string(), mark.shown.unwrap());
            assert_eq!(first.get_or_insert(art.clone()), &art, "the glyph and its ink geometry stay still between two real layouts");
        }
    });
}

fn listed(silent: bool) -> cadrega_core_client::Conversation {
    let mut row = json!({"id":CHAT, "title":"At work", "provider":"demo", "cwd":"/test",
                         "state":"running", "updatedAt":START, "runId":RUN});
    if silent { row["silent"] = json!(true); }
    serde_json::from_value(row).unwrap()
}

fn published(silent: bool) -> Value {
    let mut c = json!({"id": CHAT, "title": "Test", "provider": "demo", "cwd": "/test",
                       "state": "running", "updatedAt": START, "runId": RUN});
    if silent { c["silent"] = json!(true); }
    json!({"type": "conversation", "conversation": c, "seq": 17})
}

fn packet(events: Vec<Value>) -> StreamEvent {
    StreamEvent::Push(cadrega_core_client::Push::from_value(json!({"type":"events", "events":events})))
}

#[test]
fn a_silent_loaded_run_draws_its_packets_and_resumes_decoration_on_the_preceding_record() {
    let mut model = crate::model::Model::new("http://127.0.0.1:1", "test").unwrap();
    model.state.conversations.push(listed(true));
    let silent = model.run_activity(CHAT, RUN);
    let update = |seq, text| json!({"type":"item.update", "seq":seq, "conversationId":CHAT,
        "itemId":"tool", "patch":{"text":text}, "context":{"runId":RUN,"turnId":RUN}});
    with_reader(tool(), true, |t,w,cx| {
        let now = START + 41_250.;
        let view = TranscriptView::Detailed;
        for dt in [0., 1000., 2000.] {
            frame_activity(t,w,cx,now+dt,view,silent,None);
            assert_eq!(t.ambient_at, Some(now+dt+750.), "only the visible elapsed label ticks");
        }
        let clip = Some(Rect {x:0., y:0., w:700., h:1.});
        frame_activity(t,w,cx,now+3000.,view,silent,clip);
        assert_eq!(t.ambient_at, None);
        let held = t.chats[CHAT].activity.0.unwrap();
        for (seq, text) in [(18, "Running · 45s"), (19, "Running · 75s")] {
            assert!(t.heard(packet(vec![update(seq, text)])), "a packet requests its frame");
            assert!(!frame_activity(t,w,cx,now+4000.,view,silent,clip), "the packet has no follow-up animation");
            assert_eq!(t.feed.as_ref().unwrap().item("tool").unwrap().text, text);
            assert_eq!(t.chats[CHAT].activity.0, Some(held));
        }
        assert_eq!(t.ambient_at, None, "no label in the clip and no other wake");
        assert!(t.heard(packet(vec![published(false), update(20,"new output")])));
        // The same poll delivered the authoritative local record before the work.
        // Even with the global model one frame behind, this layout is already active.
        frame_activity(t,w,cx,now+5000.,view,silent,None);
        assert!(t.chats[CHAT].activity.0.is_none());
        assert!(t.ambient_at.is_some_and(|at| at < now+5100.));
        assert_eq!(t.feed.as_ref().unwrap().item("tool").unwrap().text, "new output");
        t.heard(packet(vec![published(true)]));
        frame_activity(t,w,cx,now+36_000.,view,silent,clip);
        assert_eq!(t.ambient_at,None, "a later silent publication rests this same run again");
    });
}

#[test]
fn a_paired_reader_uses_the_catalogue_until_its_own_stream_publishes_a_record() {
    with_reader(tool(), true, |t,w,cx| {
        t.serves = crate::timeline::reader::Serves::Reading;
        let now = START + 41_250.;
        let view = TranscriptView::Detailed;
        let quiet = listed(true).run_activity();
        frame_activity(t,w,cx,now,view,quiet,None);
        assert_eq!(t.ambient_at, Some(now+750.));
        frame_activity(t,w,cx,now+1000.,view,listed(false).run_activity(),None);
        assert!(t.ambient_at.is_some_and(|at| at < now+1100.));
        t.heard(packet(vec![published(true)]));
        frame_activity(t,w,cx,now+2000.,view,listed(false).run_activity(),None);
        assert_eq!(t.ambient_at,Some(now+2750.));
        t.heard(packet(vec![published(false)]));
        frame_activity(t,w,cx,now+3000.,view,quiet,None);
        assert!(t.ambient_at.is_some_and(|at| at < now+3100.));
    });
}

#[test]
fn checking_a_silent_miniature_on_another_chats_frames_keeps_its_elapsed_layout() {
    with_reader(tool(), true, |t,w,cx| {
        let quiet = listed(true).run_activity();
        let now = START + 31_250.;
        // Let the loaded page publish its chapters and finish its initial layouts.
        for _ in 0..3 { frame_activity(t,w,cx,now,TranscriptView::Detailed,quiet,None); }
        let footer = |t: &NativeTimeline| t.chats[CHAT].list.items.iter()
            .find(|item| matches!(item.data.spec.kind, Kind::Log { piece: Some(worklog::Piece::Footer), .. }))
            .unwrap().data.drawn.as_ref().unwrap().clone();
        let picture = footer(t);
        // No visible label viewport, as when this reader is stepped for its picture alone.
        let hidden = Some(Rect {x:0., y:0., w:760., h:0.});
        for dt in [2_000., 4_000., 51_000.] {
            frame_activity(t,w,cx,now+dt,TranscriptView::Detailed,quiet,hidden);
            assert!(Arc::ptr_eq(&footer(t), &picture));
            assert_eq!(t.ambient_at, None);
        }
        frame_activity(t,w,cx,now+60_000.,TranscriptView::Detailed,quiet,None);
        assert_eq!(footer(t).laid_at, now+60_000., "the live reader catches up on its landing frame");
        assert_eq!(t.ambient_at, Some(now+60_750.));
    });
}

#[test]
fn a_silent_conductors_footer_and_job_rest_while_its_childs_job_still_moves() {
    with_reader(tool(), true, |t,w,cx| {
        let tl = &mut t.feed.as_mut().unwrap().timeline;
        tl.turns.get_mut(RUN).unwrap().phase = Some(cadrega_core_client::TurnPhase::WaitingForAgents);
        tl.executions = vec![
            json!({"id":"own-job","kind":"background-command","status":"running"}),
            json!({"id":"child-exec","kind":"agent","status":"running","chat":{"id":"child","state":"running",
                  "running":[{"kind":"agent","id":"child-agent"}],"agents":1}}),
        ];
        let now = START + 40_250.;
        let read = |t: &NativeTimeline| {
            let mut own = Vec::new();
            let mut child = Vec::new();
            for op in layouts(t).flat_map(|o| &o.ops) {
                match &op.paint {
                    worklog::out::Paint::Mark { id, live, .. } if id == "child-agent" => child.push(*live),
                    worklog::out::Paint::Process { live, .. } => own.push(*live),
                    _ => {}
                }
            }
            (own, child)
        };
        let silent = listed(true).run_activity();
        frame_activity(t,w,cx,now,TranscriptView::Detailed,silent,None);
        assert_eq!(t.chats[CHAT].activity.at(now + 500.), now);
        assert_eq!(read(t), (vec![false],vec![true]));
        let chip = layouts(t).flat_map(|out| &out.ops).find(|op| matches!(op.paint, worklog::out::Paint::Process { .. })).unwrap();
        assert_eq!((chip.alpha, chip.dy), (1., 0.), "the new wait chip is fully visible on the first resting frame");
        assert_eq!(t.ambient_at, Some(now + worklog::out::MARK_MS));
        let mut child = listed(true);
        child.id = "child".into();
        child.orchestra = Some(serde_json::from_value(json!({"parent":CHAT})).unwrap());
        t.heard(StreamEvent::Push(cadrega_core_client::Push::Events(vec![cadrega_core_client::SavedEvent {
            seq:0, context:None, json_len:0, event:cadrega_core_client::Event::Conversation(Box::new(child)),
        }])));
        frame_activity(t,w,cx,now+2000.,TranscriptView::Detailed,silent,None);
        assert_eq!(read(t), (vec![false],vec![false]));
        assert_eq!(t.ambient_at, Some(now+2750.), "all the jobs now rest, only the parent's time moves");
        assert!(t.chats[CHAT].activity.0.is_some());
    });
}

#[test]
fn only_an_orchestra_childs_silence_invalidates_work_log_blocks() {
    let record = |child: bool, silent| {
        let mut event = published(silent);
        let row = &mut event["conversation"];
        row["id"] = json!(if child { "child" } else { "neighbour" });
        if child { row["orchestra"] = json!({"parent":CHAT}); }
        event
    };
    with_reader(tool(), true, |t,w,cx| {
        t.chats_from(&json!({"conversations":[record(false,false)["conversation"],record(true,false)["conversation"]]}));
        frame(t,w,cx,START+40_000.,TranscriptView::Detailed,false,None);
        for child in [false, true] {
            for silent in [true, false] {
                t.chats.get_mut(CHAT).unwrap().dirty.clear();
                t.heard(packet(vec![record(child,silent)]));
                assert_eq!(!t.chats[CHAT].dirty.is_empty(), child, "child={child}, silent={silent}");
            }
        }
    });
}

#[test]
fn a_chat_laid_out_for_its_picture_and_ahead_of_a_switch_keeps_its_held_glyph() {
    const SIDE: &str = "side-chat";
    const SIDE_RUN: &str = "side-run";
    let view = TranscriptView::Detailed;
    let column = (760., 0., 600.);
    let held = START + 41_250.;
    let glyph = |at| worklog::glyph::frame(SIDE_RUN, at - START, false).glyph;
    let later = (1..100).map(|i| held + f64::from(i) * 100.).find(|&at| glyph(at) != glyph(held)).unwrap();
    let shown = |t: &NativeTimeline| {
        t.chats[SIDE].list.items.iter().filter_map(|i| i.data.drawn.as_ref()?.out.as_ref()).find_map(|out| {
            let layer = out.blocks.iter().find(|b| b.role == "cadrega-run-progress-glyph__layer")?;
            Some(out.texts[layer.text?].para.text.to_string())
        }).expect("the warm running footer was drawn")
    };
    with_reader(tool(), true, |t,w,cx| {
        frame(t,w,cx,held,view,false,None);
        let timeline = &mut t.feed.as_mut().unwrap().timeline;
        timeline.warm_now(SIDE);
        let page = timeline.take_requests().into_iter().find(|r| matches!(&r.command, Command::Page { conversation, .. } if conversation == SIDE)).unwrap();
        let mut item = tool();
        item["conversationId"] = json!(SIDE);
        item["runId"] = json!(SIDE_RUN);
        let turn = json!({"id":SIDE_RUN, "runId":SIDE_RUN, "conversationId":SIDE, "status":"running", "startedAt":START});
        timeline.answer(page.id, Ok(json!({"items":[item],"turns":[turn],"state":{"outcome":0,"seen":0}})), held);

        assert!(!t.camera_lay_out(SIDE,column,view,held,1000.,true));
        assert!(t.camera_lay_out(SIDE,column,view,later,1000.,true));
        assert_eq!(shown(t), glyph(held));

        for row in &mut t.chats.get_mut(SIDE).unwrap().list.items { row.data.drawn = None; }
        let neighbours = [(SIDE.to_owned(), column)];
        for _ in 0..10 {
            if !t.lay_out_ahead(&neighbours, &|_| view, later) { break; }
        }
        assert!(t.ahead.contains_key(SIDE));
        assert_eq!(shown(t), glyph(held));
    });
}

#[test]
fn a_loaded_ended_plan_keeps_its_running_step_visible_without_a_beat() {
    let mut plan = tool();
    plan["activity"] = json!({"kind":"plan","planActionable":true});
    plan["parts"] = json!([{"id":"plan-part","kind":"plan","format":"json","text":r#"[{"step":"Ship","status":"in_progress"}]"#}]);
    with_reader(plan, false, |t, w, cx| {
        frame(t, w, cx, START + 20_000., TranscriptView::Detailed, false, None);
        frame(t, w, cx, START + 21_000., TranscriptView::Detailed, false, None);
        // The step at work is the ring with three dots (PlanMark), still: no spinner, no beat.
        let marks: Vec<String> = layouts(t).flat_map(|out| &out.ops).filter_map(|op| match &op.paint {
            worklog::out::Paint::Icon { path, .. } if path.contains("/plan") => Some(path.to_string()), _ => None,
        }).collect();
        assert_eq!(marks, ["icons/planRunning.svg"], "the unfinished step is still drawn in its ended plan");
        assert!(!layouts(t).flat_map(|out| &out.ops).any(|op| matches!(op.paint, worklog::out::Paint::Spinner { .. })));
        assert_eq!(t.ambient_at, None);
    });
}

/// The plan above the live row (planPlacement.ts): drawn in the chat in the open views (Compatta
/// keeps it in its fold, and has no live row while at work), in its veiled card with its marks and the arrow to the Riepilogo; not drawn while it is docked in
/// the chat's open Riepilogo (`Frame::docked`), and back as soon as it is not.
#[test]
fn the_live_plan_is_in_the_chat_unless_docked_in_the_open_riepilogo() {
    let mut list = tool();
    list["activity"] = json!({"kind":"plan"});
    list["parts"] = json!([{"id":"plan-part","kind":"plan","format":"json","text":r#"[{"step":"Look","status":"completed"},{"step":"Build","status":"in_progress"},{"step":"Ship","status":"pending"}]"#}]);
    for view in [TranscriptView::Reasoning, TranscriptView::Detailed] {
        with_reader(list.clone(), true, |t, w, cx| {
            let active = cadrega_core_client::RunActivity::Active;
            let card = |t: &NativeTimeline| layouts(t).any(|o| o.blocks.iter().any(|b| b.role == "flow-checklist"));
            let dock = |t: &NativeTimeline| layouts(t).any(|o| o.hits.iter().any(|h| matches!(h.kind, worklog::HitKind::PlanDock)));
            frame_docked(t, w, cx, START + 1_000., view, active, None, &[]);
            assert!(card(t) && dock(t), "{view:?}: the plan is in the chat, with its arrow");
            let marks: Vec<String> = layouts(t).flat_map(|out| &out.ops).filter_map(|op| match &op.paint {
                worklog::out::Paint::Icon { path, .. } if path.contains("/plan") => Some(path.to_string()), _ => None,
            }).collect();
            assert!(["icons/planDone.svg", "icons/planRunning.svg", "icons/planPending.svg"].iter().all(|m| marks.iter().any(|x| x == m)), "{view:?}: {marks:?}");
            assert!(layouts(t).flat_map(|out| &out.ops).any(|op| matches!(&op.paint, worklog::out::Paint::Icon { path, .. } if path.as_ref() == "icons/inline/cc/right.svg")), "the sidebar's arrow");
            frame_docked(t, w, cx, START + 1_100., view, active, None, &[CHAT.to_owned()]);
            assert!(!card(t) && !dock(t), "{view:?}: docked in the open Riepilogo, never in both");
            frame_docked(t, w, cx, START + 1_200., view, active, None, &[]);
            assert!(card(t), "{view:?}: the Riepilogo closed (or the plan brought back), in the chat again");
        });
    }
}

fn tool() -> Value {
    json!({"id":"tool","kind":"tool","title":"Tool call","text":"Output","status":"completed",
        "conversationId":CHAT,"runId":RUN,"seq":2,"order":2,"createdAt":START})
}

#[test]
fn opening_a_waiting_compact_chat_shows_the_whole_rule_on_its_first_frame() {
    with_reader(tool(), true, |t, w, cx| {
        frame(t, w, cx, START + 17_300., TranscriptView::Compact, true, None);
        let section = t.chats[CHAT].list.items.iter().find(|item| matches!(item.data.spec.kind,
            Kind::Log { piece: Some(worklog::Piece::Section), .. })).unwrap().data.drawn.as_ref().unwrap();
        let out = section.out.as_ref().unwrap();
        let intro = out.ops.iter().find_map(|op| match op.paint { worklog::out::Paint::Rule { intro, .. } => Some(intro), _ => None });
        assert_eq!(intro, Some(false), "draw the whole compaction rule even on first opening");
        assert!(!section.animating, "a static rule must not request a display-rate transition");
    });
}

fn lettura_beat(seq: u64, text: &str) -> Value {
    json!({"type":"item.update", "seq":seq, "conversationId":CHAT, "itemId":"tool",
           "patch":{"text":text}, "context":{"runId":RUN,"turnId":RUN}})
}

fn lettura_drawn_texts(t: &NativeTimeline) -> Vec<String> {
    t.chats[CHAT].list.items.iter().filter_map(|i| i.data.drawn.as_ref())
        .flat_map(|d| d.laid.texts.iter().map(|s| s.para.text.to_string())).collect()
}

/// A. The tool's row is in sight (y 26–139), the footer's elapsed label below the fold: the person
/// scrolled up to read the running tool. The provider re-times its visible text during silence.
#[test]
fn lettura_a_beat_on_a_row_in_sight_is_drawn_while_the_run_is_silent() {
    with_reader(tool(), true, |t,w,cx| {
        let now = START + 41_250.;
        let quiet = listed(true).run_activity();
        let row_only = Some(Rect {x:0., y:0., w:760., h:130.});
        for dt in [0., 16., 32.] { frame_activity(t,w,cx,now+dt,TranscriptView::Detailed,quiet,row_only); }
        assert!(lettura_drawn_texts(t).iter().any(|s| s == "Output"), "the row is drawn in sight");
        assert_eq!(t.ambient_at, None, "no elapsed label in sight to schedule another draw");
        let woke = t.heard(packet(vec![lettura_beat(18, "Running · 60s")]));
        let next = if woke { Some(now + 48.) } else { t.ambient_at };
        let at = next.expect("the row in sight now says something else and no frame will draw it");
        frame_activity(t,w,cx,at,TranscriptView::Detailed,quiet,row_only);
        assert!(lettura_drawn_texts(t).iter().any(|s| s.contains("60s")), "{:?}", lettura_drawn_texts(t));
    });
}

/// An incoming beat is also visible when the footer has its own elapsed deadline.
#[test]
fn lettura_a_beat_is_drawn_by_the_next_label_tick_when_a_label_is_in_sight() {
    with_reader(tool(), true, |t,w,cx| {
        let now = START + 41_250.;
        let quiet = listed(true).run_activity();
        for dt in [0., 16., 32.] { frame_activity(t,w,cx,now+dt,TranscriptView::Detailed,quiet,None); }
        let tick = t.ambient_at.expect("the label wakes");
        assert!(tick <= now + 1_032., "within the label's second");
        let woke = t.heard(packet(vec![lettura_beat(18, "Running · 60s")]));
        frame_activity(t,w,cx,if woke { now + 48. } else { tick },TranscriptView::Detailed,quiet,None);
        assert!(lettura_drawn_texts(t).iter().any(|s| s.contains("60s")), "{:?}", lettura_drawn_texts(t));
    });
}

/// B. Another Computer's chat in front, silent. Its silence ends: the door passes the chat's own
/// record (packages/connect/src/read-lease.ts `projectPush`), then the work, on the reader's own
/// stream. The paired catalogue row comes on another connection, through the broker, and has not
/// arrived yet.
#[test]
fn lettura_b_a_paired_reader_draws_the_work_that_follows_the_record_before_its_catalogue_row() {
    with_reader(tool(), true, |t,w,cx| {
        t.serves = crate::timeline::reader::Serves::Reading;
        let now = START + 41_250.;
        let quiet = listed(true).run_activity();
        frame_activity(t,w,cx,now,TranscriptView::Detailed,quiet,None);
        assert!(t.heard(packet(vec![published(false)])), "the record asks for a frame");
        // That frame: the catalogue row still says silent.
        frame_activity(t,w,cx,now+16.,TranscriptView::Detailed,quiet,None);
        let work = json!({"type":"item.update", "seq":20, "conversationId":CHAT, "itemId":"tool",
                          "patch":{"text":"new output"}, "context":{"runId":RUN,"turnId":RUN}});
        assert!(t.heard(packet(vec![work])), "real work after the record that ended the silence must ask for a frame");
    });
}

/// B, local, smaller window. This Mac's reader has the record of a NEW run on its own stream; the
/// window's model (another connection) still names the old run, silent.
#[test]
fn lettura_b_local_new_run_draws_while_the_model_still_names_the_old_silent_run() {
    with_reader(tool(), true, |t,w,cx| {
        let now = START + 41_250.;
        let quiet = listed(true).run_activity();
        t.heard(packet(vec![published(true)]));
        frame_activity(t,w,cx,now,TranscriptView::Detailed,quiet,None);
        let next = json!({"type":"conversation", "seq":30, "conversation":{"id":CHAT, "title":"Test",
            "provider":"demo", "cwd":"/test", "state":"running", "updatedAt":START, "runId":"run-2"}});
        assert!(t.heard(packet(vec![next])));
        frame_activity(t,w,cx,now+16.,TranscriptView::Detailed,quiet,None);
        assert!(t.chats[CHAT].activity.0.is_none(), "the new run's own record already released its decoration");
        let work = json!({"type":"item.update", "seq":31, "conversationId":CHAT, "itemId":"tool",
                          "patch":{"text":"new run output"}, "context":{"runId":"run-2","turnId":"run-2"}});
        assert!(t.heard(packet(vec![work])), "the new run's work must ask for a frame");
    });
}

#[test]
fn only_a_pending_request_for_the_published_run_can_hold_its_decoration() {
    use cadrega_core_client::{Approval, RunActivity};
    let mut feed = Feed::new(CHAT, "test");
    feed.select();
    let publish = |row| match packet(vec![row]) { StreamEvent::Push(p) => p, _ => unreachable!() };
    feed.push(publish(published(false)));
    let mut request: Approval = serde_json::from_value(json!({"id":"request", "conversationId":CHAT, "runId":RUN, "title":"Allow?"})).unwrap();
    assert!(feed.decoration_rests(RunActivity::Active, std::slice::from_ref(&request)));
    request.conversation_id = "another-chat".into();
    assert!(!feed.decoration_rests(RunActivity::WaitingForInput, std::slice::from_ref(&request)));
    request.conversation_id = CHAT.into();
    request.run_id = "earlier".into();
    assert!(!feed.decoration_rests(RunActivity::WaitingForInput, std::slice::from_ref(&request)));
    let mut ended = published(true);
    ended["conversation"]["state"] = json!("idle");
    ended["conversation"]["runId"] = Value::Null;
    feed.push(publish(ended));
    assert!(!feed.decoration_rests(RunActivity::Silent, &[]));
}

/// The local stream can deliver the record and the work in separate packets.
#[test]
fn lettura_b_local_reader_draws_the_work_after_the_record_in_a_later_packet() {
    with_reader(tool(), true, |t,w,cx| {
        let now = START + 41_250.;
        let quiet = listed(true).run_activity();
        t.heard(packet(vec![published(true)]));
        frame_activity(t,w,cx,now,TranscriptView::Detailed,quiet,None);
        assert!(t.heard(packet(vec![published(false)])));
        frame_activity(t,w,cx,now+16.,TranscriptView::Detailed,quiet,None);
        let work = json!({"type":"item.update", "seq":20, "conversationId":CHAT, "itemId":"tool",
                          "patch":{"text":"new output"}, "context":{"runId":RUN,"turnId":RUN}});
        assert!(t.heard(packet(vec![work])));
    });
}

/// A transition missed while the reader was disconnected or watching another chat
/// must not hold the decoration after it returns.
#[test]
fn lettura_g_a_cut_a_reset_or_a_return_forget_the_silent_record() {
    use cadrega_core_client::{Push, RunActivity};
    for way in ["lost", "reset", "select", "lease", "sleep"] {
        with_reader(tool(), true, |t,w,cx| {
            let now = START + 41_250.;
            t.heard(packet(vec![published(true)]));
            frame_activity(t,w,cx,now,TranscriptView::Detailed,RunActivity::Silent,None);
            assert!(t.chats[CHAT].activity.0.is_some(), "rests on its record");
            match way {
                "lost" => { t.heard(StreamEvent::Lost(cadrega_core_client::Error::Connection("cut".into()))); }
                "reset" => { t.heard(StreamEvent::Push(Push::Reset)); }
                "select" => t.feed.as_mut().unwrap().select(),
                "lease" => t.spend(),
                "sleep" => { t.sleep(); t.wake(); }
                _ => unreachable!(),
            }
            // The window's model (its own connection) has the record that ended the silence.
            assert!(!t.feed.as_ref().unwrap().decoration_rests(RunActivity::Active, &[]), "{way}: the model's word is taken again");
            let work = json!({"type":"item.update", "seq":40, "conversationId":CHAT, "itemId":"tool",
                              "patch":{"text":"at work"}, "context":{"runId":RUN,"turnId":RUN}});
            assert!(t.heard(packet(vec![work])), "{way}: its work asks for a frame");
        });
    }
}

/// Artefatti v3: a person's message draws its artifacts as tiles beside its pictures where this
/// Mac's core is there to ask (each in the shape the core said, at the pictures' height, a
/// sketch with its title while it has no picture, its glyph's button opening it), and as labels
/// in its text where there is none (another Computer's reader has none either: `serves`).
#[test]
fn a_persons_artifacts_are_tiles_where_this_macs_core_is_asked_and_labels_elsewhere() {
    const CANVAS: &str = "00000000-0000-4000-8000-000000000006";
    let board = json!({"kind":"canvas","id":CANVAS,"title":"Tavole","pageId":"p","boardId":"b","boardTitle":"Hero"});
    let page = json!({"kind":"page","id":"p1","title":"Note"});
    let user = json!({"id":"u1","kind":"user","title":"You","text":"guarda","status":"completed",
        "conversationId":CHAT,"runId":RUN,"seq":1,"order":1,"createdAt":START,"artifacts":[board, page]});
    let drawn_user = |t: &NativeTimeline| t.chats[CHAT].list.items.iter().find(|i| matches!(i.data.spec.kind, Kind::User { .. })).and_then(|i| i.data.drawn.clone()).expect("the message is laid out");
    with_reader(user, false, |t, w, cx| {
        frame(t, w, cx, START + 5_000., TranscriptView::Detailed, false, None);
        let labels = drawn_user(t);
        assert!(labels.attachments.iter().all(|a| a.artifact.is_none()));
        assert_eq!(labels.mentions.iter().filter(|m| m.artifact).count(), 2, "no core to ask: their labels");

        let board_ref = cadrega_core_client::ArtifactRef::read(&board).unwrap();
        let endpoint = cadrega_core_client::Endpoint::new("http://127.0.0.1:9", "test").unwrap();
        crate::artifact_thumbs::set_client(cx, Some(cadrega_core_client::Client::new(endpoint)));
        crate::artifact_thumbs::remember(cx, &board_ref, serde_json::from_value(json!({"kind":"canvas","w":1600,"h":900,"path":"/no/such/board.png"})).unwrap());
        frame(t, w, cx, START + 6_000., TranscriptView::Detailed, false, None);
        let tiles = drawn_user(t);
        assert_eq!(tiles.mentions.iter().filter(|m| m.artifact).count(), 0, "tiles, not labels");
        let laid: Vec<&blocks::Attachment> = tiles.attachments.iter().filter(|a| a.artifact.is_some()).collect();
        assert_eq!(laid.len(), 2);
        let h = laid[0].rect.h;
        assert!((116. ..=168.).contains(&h) && laid[1].rect.h == h, "the pictures' height");
        assert_eq!(laid[0].rect.w, (h * 16. / 9.).round(), "the board's own shape, as its core said");
        assert_eq!(laid[1].rect.w, (h * 0.75).round(), "a page's sheet before its core has said");
        // Its glyph's button is the whole tile, and opens what it points to.
        for a in &laid {
            let icon = &tiles.icons[a.icon.unwrap()];
            let tile = a.artifact.as_ref().unwrap();
            assert_eq!(icon.name, tile.reference.glyph());
            assert!(matches!(&icon.button, Some((rect, blocks::Action::OpenArtifact(r))) if *rect == a.rect && *r == tile.reference));
        }
        // No picture yet: the page's sketch says its title; so does the board's, whose file the
        // core named but whose picture is not read (or would not read): never a blank card.
        let page_tile = laid[1].artifact.as_ref().unwrap();
        assert!(page_tile.sketch && laid[1].texts.iter().any(|&k| tiles.laid.texts[k].para.text.contains("Note")));
        let board_tile = laid[0].artifact.as_ref().unwrap();
        assert!(board_tile.sketch && laid[0].texts.iter().any(|&k| tiles.laid.texts[k].para.text.contains("Hero")), "a file named, its picture not read: the sketch");
        // Its picture read: that message alone is laid out again, the board's title gone.
        let image = std::sync::Arc::new(gpui::RenderImage::new(smallvec::smallvec![image::Frame::new(image::RgbaImage::new(2, 1))]));
        crate::artifact_thumbs::picture_read(cx, "/no/such/board.png", image);
        frame(t, w, cx, START + 7_000., TranscriptView::Detailed, false, None);
        let read = drawn_user(t);
        let board = read.attachments.iter().find(|a| a.artifact.as_ref().is_some_and(|t| t.reference == board_ref)).unwrap();
        assert!(!board.artifact.as_ref().unwrap().sketch && board.texts.is_empty(), "its picture, no sketch");
        crate::artifact_thumbs::set_client(cx, None);
    });
}

/// A copy lays out the copied record's block alone, when its check shows and when it goes (it
/// laid the whole chat out twice); and a frame whose window, rows, blocks and copies are where
/// they were reads no block's signature again.
#[test]
fn a_copy_lays_out_its_own_block_alone_and_a_still_frame_reads_no_signature() {
    let record = |id: &str, run: &str, kind: &str, text: &str, seq: u64| json!({"id":id,"kind":kind,"title":"","text":text,"status":"completed",
        "conversationId":CHAT,"runId":run,"seq":seq,"order":seq,"createdAt":START + seq as f64});
    let records = vec![record("u0", "run-before", "user", "prima", 1), record("u1", RUN, "user", "ciao", 2), record("a1", RUN, "assistant", "Una risposta.", 3)];
    with_records(records, false, |t, w, cx| {
        let view = TranscriptView::Reasoning;
        for now in [5_000., 5_400., 5_800.] {
            frame(t, w, cx, START + now, view, false, None);
        }
        let drawn = |t: &NativeTimeline| t.chats[CHAT].list.items.iter().map(|i| (i.key.clone(), i.data.drawn.clone().expect("laid out"))).collect::<Vec<_>>();
        let relaid = |before: &[(String, Arc<Drawn>)], after: &[(String, Arc<Drawn>)]| -> Vec<String> {
            assert_eq!(before.len(), after.len());
            before.iter().zip(after).filter(|((_, a), (_, b))| !Arc::ptr_eq(a, b)).map(|((k, _), _)| k.clone()).collect()
        };
        let icon = |t: &NativeTimeline, key: &str| drawn(t).into_iter().find(|(k, _)| k == key).unwrap().1.icons.iter().any(|i| i.name == "check");
        let still = drawn(t);
        assert!(still.iter().any(|(k, _)| k == &format!("actions:{RUN}")), "{:?}", still.iter().map(|(k, _)| k).collect::<Vec<_>>());
        // Nothing moved: no block laid out, no signature read again.
        let reads = t.chats[CHAT].signed.read_again;
        assert!(reads > 0, "the frames before read them");
        frame(t, w, cx, START + 6_000., view, false, None);
        assert!(relaid(&still, &drawn(t)).is_empty());
        assert_eq!(t.chats[CHAT].signed.read_again, reads, "the key held: no signature read");
        // A person's message copied: its block alone, with its check.
        t.chats.get_mut(CHAT).unwrap().copied.insert("u1".into(), START + 7_400.);
        frame(t, w, cx, START + 6_100., view, false, None);
        assert!(t.chats[CHAT].signed.read_again > reads, "the copies moved: read again");
        let copied = drawn(t);
        assert_eq!(relaid(&still, &copied), ["user:u1"]);
        assert!(icon(t, "user:u1") && !icon(t, "user:u0"));
        // Its check gone: that block alone again, and the copy let go of.
        frame(t, w, cx, START + 7_500., view, false, None);
        assert_eq!(relaid(&copied, &drawn(t)), ["user:u1"]);
        assert!(!icon(t, "user:u1") && t.chats[CHAT].copied.is_empty());
        // An answer copied: its turn's actions alone (their «Copiato»).
        let before = drawn(t);
        t.chats.get_mut(CHAT).unwrap().copied.insert("a1".into(), START + 9_000.);
        frame(t, w, cx, START + 7_600., view, false, None);
        assert_eq!(relaid(&before, &drawn(t)), [format!("actions:{RUN}")]);
    });
}
