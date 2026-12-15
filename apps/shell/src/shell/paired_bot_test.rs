use super::*;
use crate::broker::{Broker, Said, protocol::FromBroker, supervisor::fake};
use crate::computers_view::Present;
use crate::front::{Computer, Pin, Reading};
use crate::remote_tab::{Kind, RemotePanel};
use gpui::AppContext;

fn broker_with_display(display: Option<&str>) -> (Broker, Pin) {
    let pin = Pin::new(&"K".repeat(43)).unwrap();
    let (launch, _transport) = fake::launch(&std::env::temp_dir(), String::new(), None);
    let (mut broker, _mail) = Broker::new(launch);
    broker.hear(Said::Attached { attachment: 1 });
    let mut parent = json!({"id":"parent","title":"Bot","updatedAt":10,"provider":"codex","model":"", "cwd":"/", "state":"idle",
        "waiting":false,"outcome":9,"seen":5});
    if let Some(display) = display {
        parent["bot"] = json!({"name":"Bot","label":"","display":display});
    }
    for frame in [
        json!({"type":"computers","list":[{"computer":pin.as_str(),"name":"Mini","incarnation":"1:2:3",
            "status":{"reach":{"state":"reachable"},"access":{"state":"ok"},"version":{"state":"same","here":"1"}}}]}),
        json!({"type":"catalog","computer":pin.as_str(),"incarnation":"1:2:3",
            "generation":{"start":"00112233aabbccdd","n":1},"live":true,"total":2,"bots":{"total":usize::from(display.is_some())},"rows":[parent,
            {"id":"child","title":"Child","updatedAt":11,"provider":"codex","model":"","cwd":"/","state":"idle",
                "waiting":false,"orchestra":{"parent":"parent","root":"parent","depth":1}}
        ]}),
    ] {
        broker.hear(Said::Frame { attachment: 1, frame: FromBroker::parse(&frame.to_string()).unwrap() });
    }
    (broker, pin)
}

#[test]
fn a_paired_bot_placeholder_cannot_mark_an_unread_outcome_as_seen() {
    let mut app = gpui::TestAppContext::single();
    let shell = app.new(|cx| Shell::new(Helper::none().0, cx));
    app.update(|cx| shell.update(cx, |s, cx| {
        let (broker, pin) = broker_with_display(Some("messages"));
        let owner = ChatKey::new(Computer::Paired(pin), "parent").unwrap();
        s.broker = Some(broker);
        s.column.on = true;
        s.current = Front::Chat(owner.clone());
        s.core = Some(("http://127.0.0.1:9".into(), "fixture".into()));
        s.frame.width = 800.;
        s.frame.height = 600.;
        assert!(s.paired_bot_transcript(&s.current));
        let page = crate::bot::chat_page(&s.current);
        assert!(!s.surfaces.has(&page));
        let read = |s: &Shell| s.presented_read(ChatPlace::Column, true, cx);
        assert_eq!(read(s), Reading::Nothing);
        let (remote, _socket) = Helper::piped();
        s.helper.hold_page(&page, std::sync::Arc::new(remote));
        s.surfaces.test_open(&s.helper, &page, crate::remote_tab::page_query(&page).unwrap().1);
        s.surfaces.test_ready(&page, false);
        assert_eq!(read(s), Reading::Nothing);
        s.surfaces.test_ready(&page, true);
        s.surfaces.test_place(&page, false);
        assert_eq!(read(s), Reading::Nothing);
        let _layers = s.surfaces.test_layer_tree();
        let home = Place::at_home(0., 0., 100., 100.);
        s.surfaces.place(std::ptr::null_mut(), &s.helper, &page, Place { opacity:0., ..home });
        assert_eq!(read(s), Reading::Nothing);
        s.surfaces.place(std::ptr::null_mut(), &s.helper, &page, home);
        assert_eq!(read(s), Reading::Nothing, "the first surface frame can still say Caricamento");
        for (drawn, expected) in [(5, Reading::Nothing), (7, Reading::Read(owner.clone(), 7)), (11, Reading::Read(owner.clone(), 9))] {
            s.surfaces.say(&page, |word| word.presented_outcome = Some(drawn));
            assert_eq!(read(s), expected);
        }
        assert_eq!(s.presented_read(ChatPlace::Column, false, cx), Reading::Nothing);
        s.settings = Some("appearance".into());
        assert_eq!(read(s), Reading::Nothing);
        s.settings = None;
        s.surfaces.place(std::ptr::null_mut(), &s.helper, &page, Place {at:(900., 0.), ..home});
        assert_eq!(read(s), Reading::Nothing);
        s.surfaces.gone(&page);
        s.surfaces.test_open(&s.helper, &page, crate::remote_tab::page_query(&page).unwrap().1);
        assert_eq!(read(s), Reading::Nothing, "a replacement document needs its own paint report");
    }));
    app.quit();
}

#[test]
fn a_cold_paired_bot_pill_keeps_the_persons_choice_and_restores_the_saved_width() {
    let mut app = gpui::TestAppContext::single();
    for clicks in [0, 1, 2] {
        let shell = app.new(|cx| Shell::new(Helper::none().0, cx));
        app.update(|cx| shell.update(cx, |s, cx| {
            let (broker, pin) = broker_with_display(Some("messages"));
            let owner = ChatKey::new(Computer::Paired(pin), "parent").unwrap();
            s.current = Front::Chat(owner.clone());
            s.broker = Some(broker);
            let page = crate::bot::panel_page(&s.current);
            assert!(s.needs_paired_bot_panel(&owner));
            for _ in 0..clicks { s.toggle_bot_panel(cx); }
            assert!(s.bot_context(&page, false).get("botPanel").is_none(), "no default width to overwrite storage");
            let expected = clicks == 1;
            s.bot_request(clicks == 2, 470., true, cx);
            assert_eq!(s.bot_context(&page, true)["botPanel"], json!({"open":expected,"width":470.}));
            s.bot_request(!expected, 360., true, cx);
            assert_eq!(s.bot_context(&page, true)["botPanel"], json!({"open":expected,"width":470.}));
            if clicks == 0 { assert!(!s.needs_paired_bot_panel(&owner)); }
        }));
    }
    app.quit();
}

#[test]
fn bot_panel_follows_its_column_and_reverses_from_the_frame_on_screen() {
    let mut app = gpui::TestAppContext::single();
    let shell = app.new(|cx| Shell::new(Helper::none().0, cx));
    app.update(|cx| shell.update(cx, |s, cx| {
        let (broker, pin) = broker_with_display(Some("messages"));
        let front = Front::Chat(ChatKey::new(Computer::Paired(pin), "parent").unwrap());
        s.broker = Some(broker);
        s.current = front.clone();
        s.frame.width = 1440.;
        s.frame.height = 900.;
        s.bot_request(false, 410., true, cx);
        let full = s.frame_for(&front).0.regions().chat.unwrap().w;
        s.toggle_bot_panel(cx);
        let t = Instant::now();
        s.step_bot(t + Duration::from_millis(100));
        assert_eq!(s.bot_aside(&front), 0., "no empty gutter before a cold panel arrives");
        s.toggle_bot_panel(cx);
        assert!(!s.bot_moving(t), "closing before first paint cancels the queued open");

        let panel = crate::bot::panel_page(&front);
        s.toggle_bot_panel(cx);
        let (remote, _socket) = Helper::piped();
        s.helper.hold_page(&panel, std::sync::Arc::new(remote));
        s.surfaces.test_open(&s.helper, &panel, crate::remote_tab::page_query(&panel).unwrap().1);
        let start = Instant::now();
        s.step_bot(start);
        assert_eq!(s.bot_aside(&front), 0.);
        s.step_bot(start + Duration::from_millis(60));
        let part = s.bot_aside(&front);
        assert!(part > 0. && part < 410.);
        let chat = s.frame_for(&front).0.regions().chat.unwrap();
        assert!((chat.w + part - full).abs() < 0.01);
        assert!((s.bot_landing(&front, chat.w).unwrap() - (full - 410.)).abs() < 0.01);
        s.toggle_bot_panel(cx);
        assert_eq!(s.bot_aside(&front), part);
        assert!((s.bot_landing(&front, chat.w).unwrap() - full).abs() < 0.01);
        s.step_bot(Instant::now() + Duration::from_millis(35));
        assert!(s.bot_aside(&front) > 0. && s.bot_aside(&front) < part);
        s.step_bot(Instant::now() + Duration::from_secs(1));
        assert_eq!(s.bot_aside(&front), 0.);
        assert!(s.bot_landing(&front, full).is_none());
    }));
    app.quit();
}

#[test]
fn a_cold_bot_waits_for_content_and_a_later_choice_wins() {
    let mut app = gpui::TestAppContext::single();
    let shell = app.new(|cx| Shell::new(Helper::none().0, cx));
    app.update(|cx| shell.update(cx, |s, cx| {
        let (broker, pin) = broker_with_display(Some("messages"));
        let bot = Front::Chat(ChatKey::new(Computer::Paired(pin), "parent").unwrap());
        s.broker = Some(broker);
        s.column.on = true;
        s.core = Some(("http://127.0.0.1:9".into(), "fixture".into()));
        s.current = Front::new_chat();
        let page = crate::bot::chat_page(&bot);
        let (remote, _socket) = Helper::piped();
        s.helper.hold_page(&page, std::sync::Arc::new(remote));
        s.surfaces.test_open(&s.helper, &page, crate::remote_tab::page_query(&page).unwrap().1);
        s.surfaces.test_ready(&page, false);
        s.go_to(bot.clone(), 1., 0., cx);
        s.start_pending(Instant::now() + HOLD, cx);
        assert_eq!(s.current, Front::new_chat());
        assert_eq!(s.pending_chat(), Some(bot.clone()));
        s.held = 87.;
        s.go_to(Front::new_chat(), -1., 0., cx);
        s.start_pending(Instant::now(), cx);
        assert_eq!(s.held, 0., "reversing a swipe must not strand the chat off-centre");
        s.surfaces.test_ready(&page, true);
        s.start_pending(Instant::now() + crate::bot::COLD_HOLD, cx);
        assert_eq!(s.current, Front::new_chat());
        assert!(s.pending_chat().is_none());
        s.go_to(bot.clone(), 1., 0., cx);
        s.start_pending(Instant::now(), cx);
        assert_eq!(s.current, bot);
    }));
    app.quit();
}

#[test]
fn a_paired_bot_ignores_a_saved_child_when_reconciling_the_side_reader() {
    let mut app = gpui::TestAppContext::single();
    let shell = app.new(|cx| Shell::new(Helper::none().0, cx));
    app.update(|cx| shell.update(cx, |s, _| {
        let (broker, pin) = broker_with_display(None);
        let owner = ChatKey::new(Computer::Paired(pin), "parent").unwrap();
        s.broker = Some(broker);
        s.column.on = true;
        s.current = Front::Chat(owner.clone());
        let tab = Kind::Child("child".into());
        s.sidebar.computers.apply(&Present::Panel(owner.clone(), RemotePanel {
            open: true, tabs: vec![tab.clone()], active: Some(tab), follow_browser: false, ..Default::default()
        }));
        assert!(s.panel_of(&s.current).open);
        s.reconcile_side_reader();
        assert_eq!(s.paired.side.as_ref().unwrap().child.id(), "child");

        s.broker = Some(broker_with_display(Some("messages")).0);
        assert!(s.paired_bot_transcript(&s.current));
        assert!(s.sidebar.computers.panel(&owner).unwrap().shown());
        assert!(s.panel_of(&s.current).tabs.is_empty());
        assert!(s.side_binding(&s.current).is_none());
        s.reconcile_side_reader();
        assert!(s.paired.side.is_none());
        s.reconcile_side_reader();
        assert!(s.paired.side.is_none());
    }));
    app.quit();
}

#[test]
fn a_compact_paired_bot_releases_the_reader_only_after_a_native_crossing() {
    let mut app = gpui::TestAppContext::single();
    let shell = app.new(|cx| Shell::new(Helper::none().0, cx));
    app.update(|cx| shell.update(cx, |s, _| {
        let (broker, pin) = broker_with_display(Some("messages"));
        let identity = broker.computers().get(&pin).unwrap().identity().unwrap();
        let regular = Front::Chat(ChatKey::new(Computer::Paired(pin.clone()), "child").unwrap());
        s.broker = Some(broker);
        s.column.on = true;
        s.current = Front::Chat(ChatKey::new(Computer::Paired(pin.clone()), "parent").unwrap());
        s.paired.readers.insert(pin.clone(), crate::paired::Reader {
            identity, lease: crate::paired::ReaderLease::Suspended, entity: None,
        });
        s.switch = Some(crate::switch::Switch::new(regular, 1., 0., 0., Instant::now()));
        s.release_page_drawn_reader();
        assert!(s.paired.readers.contains_key(&pin));
        s.switch = None;
        s.release_page_drawn_reader();
        assert!(!s.paired.readers.contains_key(&pin));
    }));
    app.quit();
}

#[test]
fn a_full_paired_bot_on_the_same_computer_can_warm_during_pending_switch() {
    let mut app = gpui::TestAppContext::single();
    let shell = app.new(|cx| Shell::new(Helper::none().0, cx));
    app.update(|cx| shell.update(cx, |s, cx| {
        let (broker, pin) = broker_with_display(Some("full"));
        let target = ChatKey::new(Computer::Paired(pin.clone()), "parent").unwrap();
        s.broker = Some(broker);
        s.column.on = true;
        s.current = Front::Chat(ChatKey::new(Computer::Paired(pin), "child").unwrap());
        let to = Front::Chat(target.clone());
        assert!(s.native_transcript(&s.current) && s.native_transcript(&to));
        s.go_to(to.clone(), 1., 0., cx);
        assert_eq!(s.pending_chat(), Some(to));
        assert_eq!(s.walk_ahead(4, 2).first(), Some(&target));
        s.broker = Some(broker_with_display(Some("messages")).0);
        assert!(!s.walk_ahead(4, 2).contains(&target));
    }));
    app.quit();
}

/// Bots stay on their own path (bot.rs, `Request::BotPanel`): a paired Bot's chat has no panel of
/// a chat's here, so no strip and no header controls are drawn for it, and no panel command, from
/// the header, the strip or a key, opens one. The door refuses it before any projection
/// (`remote_listed`), and the window's panel of a Bot is always the empty one (`window_panel`).
#[test]
fn a_paired_bot_has_no_panel_chrome_and_no_panel_command_opens_one() {
    use crate::remote_tab::Change;
    let mut app = gpui::TestAppContext::single();
    let shell = app.new(|cx| Shell::new(Helper::none().0, cx));
    app.update(|cx| shell.update(cx, |s, cx| {
        let (broker, pin) = broker_with_display(Some("messages"));
        let owner = ChatKey::new(Computer::Paired(pin), "parent").unwrap();
        s.broker = Some(broker);
        let front = Front::Chat(owner.clone());
        s.current = front.clone();
        assert!(s.is_bot(&front) && !s.remote_listed(&owner));
        for change in [Change::Open, Change::Full, Change::Side, Change::Select(Kind::Media), Change::Select(Kind::Agents(None)), Change::Chat, Change::PinSummary, Change::Fold] {
            s.apply_panel_op(&front, change.clone(), cx);
            let panel = s.panel_of(&front);
            assert!(!panel.open && !panel.full && panel.tabs.is_empty() && panel.active.is_none(), "{change:?}");
            assert_eq!(s.window_panel(&owner), RemotePanel::default(), "{change:?}");
            assert_eq!(s.sidebar.computers.panel(&owner), None, "{change:?}");
            // No header of a chat's, so none of its controls; nothing for a strip to lay out.
            assert!(s.paired_header(&front, Default::default(), [0., 0.], 1., false, None).is_none());
            assert!(crate::panel::strip::plan(&panel, s.panel_caps(&front, &panel)).ids.is_empty());
        }
    }));
}

/// A window of paired Computers' chats only (no core, no chat of this Mac's): a paired chat's
/// panel shows the controls a local chat's does, each pressed through the one door
/// (`apply_panel_op`), and its strip lays out from the same plan: at full window the chat's tab and
/// the arrow back fixed at the left, the way out at its end, the tabs hidden from there as from
/// beside the chat.
#[test]
fn an_all_remote_window_drives_a_paired_panel_through_the_shared_controls() {
    use crate::panel::controls::{Act, controls};
    use crate::remote_tab::Change;
    let mut app = gpui::TestAppContext::single();
    let shell = app.new(|cx| Shell::new(Helper::none().0, cx));
    app.update(|cx| shell.update(cx, |s, cx| {
        let (broker, pin) = broker_with_display(None);
        let owner = ChatKey::new(Computer::Paired(pin), "parent").unwrap();
        s.broker = Some(broker);
        let front = Front::Chat(owner.clone());
        s.current = front.clone();
        assert!(s.model.is_none() && s.remote_listed(&owner) && s.remote_target(&front).is_some());
        let ids = |s: &Shell| { let panel = s.panel_of(&front); controls(&panel, s.panel_caps(&front, &panel)).into_iter().map(|c| c.id).collect::<Vec<_>>() };
        let press = |s: &mut Shell, act: Act, cx: &mut gpui::Context<Shell>| {
            let panel = s.panel_of(&front);
            let control = controls(&panel, s.panel_caps(&front, &panel)).into_iter().find(|c| c.act == act).unwrap_or_else(|| panic!("{act:?}"));
            s.apply_panel_op(&front, control.change, cx);
        };
        assert_eq!(ids(s), ["hd-activity", "panel-add"]);
        // What "+" offers (its chooser) is chosen: Media, then Subagenti.
        s.apply_panel_op(&front, Change::Select(Kind::Media), cx);
        assert_eq!(ids(s), ["hd-activity", "tab-close", "panel-add", "media-view", "media-fold"]);
        // The "×" of the tab in front closes its tab: the panel is as it started.
        press(s, Act::Close, cx);
        assert_eq!(ids(s), ["hd-activity", "panel-add"]);
        s.apply_panel_op(&front, Change::Select(Kind::Media), cx);
        s.apply_panel_op(&front, Change::Select(Kind::Agents(None)), cx);
        press(s, Act::View, cx);
        let panel = s.panel_of(&front);
        assert!(panel.open && panel.full);
        let plan = crate::panel::strip::plan(&panel, s.panel_caps(&front, &panel));
        // The chat's tab is the fixed zone's, never one of the tabs that scroll.
        assert_eq!((plan.ids.len(), plan.front, plan.chat_front, plan.exit), (2, Some(1), false, true));
        assert!(plan.ids.iter().all(|id| id != crate::model::CHAT_TAB));
        assert_eq!(plan.lead.iter().map(|c| c.id).collect::<Vec<_>>(), ["media-chat", "media-view"]);
        assert_eq!(ids(s), ["media-chat", "media-view", "tab-close", "panel-add", "tools-env", "media-fold"]);
        // The arrow after the chat's tab: back beside the chat, the same tab in front.
        press(s, Act::View, cx);
        let panel = s.panel_of(&front);
        assert!(panel.open && !panel.full && panel.tabs.len() == 2);
        press(s, Act::View, cx);
        assert!(s.panel_of(&front).full);
        // Hidden from the full view by «Esci dalla visualizzazione completa»: folded, the last
        // tab in front for when it opens again.
        press(s, Act::Fold, cx);
        let panel = s.panel_of(&front);
        assert!(!panel.open && !panel.full && panel.tabs.len() == 2);
        assert_eq!(ids(s), ["hd-activity", "media-view", "panel-open"]);
        press(s, Act::Tabs, cx);
        assert!(s.panel_of(&front).open && !s.panel_of(&front).full);
    }));
}

/// The same, drawn: in a window of paired chats only, the paired chat's chrome (its strip, its
/// header) is drawn by the shared strip and header: its springs under its key, the local strip's
/// "+" and end controls, and folded, the local header's controls, where the scenes find them.
/// (The chrome alone: the window's root also titles AppKit's menus, which a test has none of.)
#[test]
fn an_all_remote_window_draws_the_shared_strip_and_header() {
    use crate::remote_tab::Change;
    struct Chrome(gpui::Entity<Shell>, Front);
    impl Render for Chrome {
        fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            let front = self.1.clone();
            let out = self.0.update(cx, |s, cx| {
                let (frame, panel) = s.frame_for(&front);
                let regions = frame.regions();
                let column = if panel.open && panel.full { regions.workspace } else { regions.chat.unwrap_or(regions.workspace) };
                let mut out = s.panel_chrome(&front, &regions, &panel, 0., 1., window, cx);
                if !(panel.open && panel.full) {
                    out.extend(s.paired_header(&front, column, [0., 0.], 1., false, Some(cx)));
                }
                out
            });
            gpui::div().size_full().children(out)
        }
    }
    let mut cx = gpui::TestAppContext::single();
    cx.update(crate::app::init_test);
    let (broker, pin) = broker_with_display(None);
    let owner = ChatKey::new(Computer::Paired(pin), "parent").unwrap();
    let front = Front::Chat(owner.clone());
    let mut broker = Some(broker);
    let shell = std::rc::Rc::new(std::cell::RefCell::new(None));
    let handle = cx.add_window(|_, cx| {
        let entity = cx.new(|cx| {
            let mut s = Shell::new(Helper::none().0, cx);
            s.broker = broker.take();
            s.current = front.clone();
            (s.frame.width, s.frame.height, s.frame.sidebar_open) = (1280., 800., true);
            s
        });
        *shell.borrow_mut() = Some(entity.clone());
        Chrome(entity, front.clone())
    });
    let shell = shell.borrow().clone().unwrap();
    let step = |cx: &mut gpui::TestAppContext| {
        cx.executor().advance_clock(Duration::from_millis(16));
        cx.simulate_display_frame(handle.into());
        cx.run_until_parked();
    };
    let placed = |cx: &mut gpui::TestAppContext, name: &str| shell.update(cx, |s, _| s.sidebar.placed.borrow().contains_key(name));
    shell.update(&mut cx, |s, cx| {
        s.apply_panel_op(&front, Change::Select(Kind::Media), cx);
        s.apply_panel_op(&front, Change::Select(Kind::Agents(None)), cx);
        s.apply_panel_op(&front, Change::Full, cx);
    });
    handle.update(&mut cx, |_, window, _| window.refresh()).unwrap();
    for _ in 0..6 { step(&mut cx); }
    shell.update(&mut cx, |s, _| {
        let panel = s.panel_of(&front);
        assert!(panel.open && panel.full, "{panel:?}");
        assert!(s.panel.strip.motion.contains_key(&front.text()), "the shared strip laid the paired chat's tabs out");
    });
    handle.update(&mut cx, |_, window, cx| shell.update(cx, |s, cx| {
        // A right click on the chat's tab opens the paired chat's own menu.
        assert!(matches!(s.chat_tab_menu(&front), Some(crate::header::ChatTabMenu::Paired(_))));
        let homes = s.pano_layout(&front);
        let hits: Vec<_> = homes.into_iter().map(|(id, home, grid, grid_row)| crate::pano::Laid {
            header: (id == crate::model::CHAT_TAB).then(|| front.clone()),
            id, home, grid, grid_row, rect: home.lerp(grid, 0.35), radius: 0., opacity: 1., scale: 1.,
            row: None, closing: false, closable: false, travels: true,
        }).collect();
        let _ = s.pano_morph(0.35, 1., &hits, &[], window, cx);
        assert!(s.morph_carries_header(&front), "the paired chat's tab is its window's header on the way");
        for hit in hits {
            assert!(s.panel.morph.tab(&hit.id).is_some(), "missing paired tab {}", hit.id);
        }
    })).unwrap();
    for name in ["panel-add", "tip:panel-add", "tools-env", "tip:tools-env", "tip:media-view", "tip:media-fold", "tip:media-chat", "chat-menu"] {
        assert!(placed(&mut cx, name), "{name} drawn in the strip");
    }
    // The chat in front of the full view: the same fixed zone and the same end, the Riepilogo's
    // switch among them; no capsule floats over the chat.
    shell.update(&mut cx, |s, cx| s.apply_panel_op(&front, Change::Chat, cx));
    handle.update(&mut cx, |_, window, _| window.refresh()).unwrap();
    for _ in 0..6 { step(&mut cx); }
    for name in ["tools-env", "tip:tools-env", "tip:media-view", "tip:media-fold", "tip:media-chat"] {
        assert!(placed(&mut cx, name), "{name} drawn in the strip with the chat in front");
    }
    shell.update(&mut cx, |s, _| {
        let panel = s.panel_of(&front);
        let all = crate::panel::controls::controls(&panel, s.panel_caps(&front, &panel));
        assert!(all.iter().all(|c| c.act != crate::panel::controls::Act::Pin), "no pin of a capsule");
    });
    shell.update(&mut cx, |s, cx| s.apply_panel_op(&front, Change::Fold, cx));
    handle.update(&mut cx, |_, window, _| window.refresh()).unwrap();
    for _ in 0..6 { step(&mut cx); }
    for name in ["tip:hd-activity", "tip:media-view", "tip:panel-open"] {
        assert!(placed(&mut cx, name), "{name} drawn in the header");
    }
    cx.quit();
}
