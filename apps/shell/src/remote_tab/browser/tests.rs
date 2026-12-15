use super::*;
use super::control::HostTarget;

fn envelope() -> Envelope {
    Envelope {exposure: 3, host: HostTarget {
        picture: Picture {page_id:row(1).page_id.unwrap(),page_life:7,document:12,geometry:5},
        control_generation:9,
    }}
}

fn echo(input:&mut Input,mut value:serde_json::Value) -> Option<serde_json::Value> {
    input.stamp(&mut value).ok().map(|()| value["browserTarget"].clone())
}

#[test]
fn every_kind_of_input_needs_the_frame_that_was_presented() {
    use serde_json::json;
    let target = envelope();
    let mut input = Input::default();
    let messages = [
        json!({"type":"surface.input","event":{"type":"mouseDown"}}),
        json!({"type":"surface.input","event":{"type":"mouseMove"}}),
        json!({"type":"surface.input","event":{"type":"mouseUp"}}),
        json!({"type":"surface.input","event":{"type":"mouseWheel"}}),
        json!({"type":"surface.scroll","phase":1,"momentum":0}),
        json!({"type":"surface.scroll","phase":2,"momentum":0}),
        json!({"type":"surface.key"}),json!({"type":"surface.input","event":{"type":"rawKeyDown"}}),
        json!({"type":"surface.compose"}), json!({"type":"surface.commit"}), json!({"type":"surface.edit"}),
    ];
    for message in &messages {assert_eq!(echo(&mut input,message.clone()),None);}
    input.bind(Some(target.clone()));
    for message in &messages {assert_eq!(echo(&mut input,message.clone()),Some(json!(target)));}
}

#[test]
fn page_replacement_navigation_resize_takeover_and_image_reconnect_expire_the_gesture() {
    use serde_json::json;
    let original=envelope();
    for change in 0..7 {
        let mut next=original.clone();
        match change {
            0=>next.exposure+=1, 1=>next.host.picture.page_id="other".into(),
            2=>next.host.picture.page_life+=1, 3=>next.host.picture.document+=1,
            4=>next.host.picture.geometry+=1, 5=>next.host.control_generation+=1, _=>{}
        }
        let mut input=Input::default();
        input.bind(Some(original.clone()));
        assert!(echo(&mut input,json!({"type":"surface.input","event":{"type":"mouseDown"}})).is_some());
        assert!(echo(&mut input,json!({"type":"surface.scroll","phase":1})).is_some());
        assert!(echo(&mut input,json!({"type":"surface.compose"})).is_some());
        assert!(input.bind((change!=6).then_some(next)));
        // The same geometry can come back after only the picture connection was lost.
        if change==6 {input.bind(Some(original.clone()));}
        assert_eq!(echo(&mut input,json!({"type":"surface.input","event":{"type":"mouseMove"}})),None);
        assert_eq!(echo(&mut input,json!({"type":"surface.input","event":{"type":"mouseUp"}})),None);
        assert_eq!(echo(&mut input,json!({"type":"surface.scroll","phase":0,"momentum":2})),None);
        assert_eq!(echo(&mut input,json!({"type":"surface.commit"})),None);
        assert!(echo(&mut input,json!({"type":"surface.commit"})).is_some());
    }
}

#[test]
fn changing_focus_commits_once_to_the_original_picture_but_revocation_discards_the_mark() {
    use crate::helper::Helper;
    use crate::protocol::SurfaceQuery;
    use crate::surfaces::{Surfaces, send_edit};
    use serde_json::Value;
    use std::io::{BufRead, BufReader};
    use std::sync::Arc;

    for original in [false, true] {
        let (hub, _) = Helper::none();
        let (remote, socket) = Helper::piped();
        let remote = Arc::new(remote);
        let kind = format!("browser/{}", row(1).id);
        let page = format!("tab@{}/owner/{kind}", "K".repeat(43));
        assert!(crate::remote_tab::is_browser(&page));
        hub.hold_page(&page, remote.clone());
        let mut surfaces = Surfaces::new();
        surfaces.test_open(&hub, &page, SurfaceQuery::Tab { tab: kind, conversation: "owner".into() });
        remote.bind_browser(&page, Some(envelope()));
        surfaces.focus(&hub, Some(&page));
        send_edit(&hub, &page, surfaces.text.compose(None, "かな", None));
        surfaces.finish_bound_field(&hub, &page, original);
        remote.bind_browser(&page, None);
        surfaces.focus(&hub, None);
        assert!(surfaces.discard && !surfaces.text.composing());
        drop(hub);
        drop(remote);

        let messages: Vec<Value> = BufReader::new(socket).lines()
            .map(|line| serde_json::from_str(&line.unwrap()).unwrap())
            .filter(|v: &Value| matches!(v["type"].as_str(), Some("surface.compose" | "surface.commit")))
            .collect();
        assert_eq!(messages.len(), if original { 2 } else { 1 });
        assert_eq!(messages[0]["type"], "surface.compose");
        if original { assert_eq!(messages[1]["type"], "surface.commit"); }
        for message in messages {
            assert_eq!(message["browserTarget"], serde_json::json!(envelope()));
            assert_eq!(message["text"], "かな");
        }
    }
}

#[test]
fn field_and_caret_reports_belong_to_the_held_picture_at_delivery() {
    use crate::protocol::FromHelper;
    use serde_json::json;

    let page = format!("tab@{}/owner/browser/{}", "K".repeat(43), row(1).id);
    let current = envelope();
    for kind in ["surface.field", "surface.caret"] {
        let report = |id: &str, reported: Option<&Envelope>| {
            let mut wire = json!({"type": kind, "id": id, "seq": 3, "field": null, "rect": null});
            if let Some(reported) = reported { wire["browserTarget"] = json!(reported); }
            serde_json::from_value::<FromHelper>(wire).unwrap()
        };
        let held = |id: &str| { assert_eq!(id, page); Some(current.clone()) };
        assert!(accepts_field_report(&report("composer", None), |_| panic!("ordinary page")));
        assert!(!accepts_field_report(&report(&page, None), held));
        assert!(!accepts_field_report(&report(&page, Some(&current)), |_| None)); // Watching.
        assert!(accepts_field_report(&report(&page, Some(&current)), held));

        for (field, value) in [("pageId", json!("another-page")), ("pageLife", json!(8)),
            ("document", json!(13)), ("geometry", json!(6)), ("controlGeneration", json!(10)),
            ("exposure", json!(4))] {
            let mut old = json!(current);
            old[field] = value;
            let stale: Envelope = serde_json::from_value(old.clone()).unwrap();
            assert!(!accepts_field_report(&report(&page, Some(&stale)), held), "{kind} {field}");
        }
    }
}

#[test]
fn the_spectator_sends_clipboard_edits_to_its_own_window() {
    use crate::helper::Helper;
    use crate::keys::{Chord, chord};
    use crate::protocol::{SurfaceQuery, ToHelper};
    use crate::surfaces::Surfaces;
    use serde_json::{Value, json};
    use std::io::{BufRead, BufReader};
    use std::sync::Arc;

    let (hub, local_socket) = Helper::piped();
    let (peer, peer_socket) = Helper::piped();
    let peer = Arc::new(peer);
    let tab = format!("browser/{}", row(1).id);
    let page = format!("tab@{}/owner/{tab}", "K".repeat(43));
    hub.hold_page(&page, peer.clone());
    let mut surfaces = Surfaces::new();
    surfaces.test_open(&hub, &page, SurfaceQuery::Tab { tab, conversation: "owner".into() });
    surfaces.test_open(&hub, "composer", SurfaceQuery::Composer);

    let send = |id: &str, chord: Chord| {
        let Chord { key, code, key_code, modifiers, commands } = chord;
        hub.send(&ToHelper::Key { id: id.into(), key, code, key_code, modifiers, commands });
    };
    let meta = |key, shift, alt| chord(key, shift, alt, false, true).unwrap();
    send(&page, meta("v", false, false)); // Watching, before the window has control.
    peer.bind_browser(&page, Some(envelope()));
    for (key, shift, alt) in [("c", false, false), ("x", false, false), ("v", false, false),
                             ("v", true, false), ("v", true, true)] {
        send(&page, meta(key, shift, alt));
    }
    send(&page, chord("y", false, false, true, false).unwrap()); // The mini's kill ring stays there.
    send(&page, chord("v", false, false, true, false).unwrap()); // ⌃V moves down a page.
    peer.bind_browser(&page, None);
    send(&page, meta("c", false, false));
    send("composer", meta("v", false, false));
    send("composer", chord("y", false, false, true, false).unwrap());
    drop(hub);
    drop(peer);

    let read = |socket| BufReader::new(socket).lines()
        .map(|line| serde_json::from_str::<Value>(&line.unwrap()).unwrap())
        .filter(|v| matches!(v["type"].as_str(), Some("surface.key" | "surface.edit")))
        .collect::<Vec<_>>();
    let remote = read(peer_socket);
    assert_eq!(remote.len(), 6);
    for (message, action) in remote.iter().zip(["copy", "cut", "paste", "paste", "paste"]) {
        assert_eq!(message["type"], "surface.edit");
        assert_eq!(message["action"], action);
        assert!(message.get("commands").is_none());
        assert_eq!(message["id"], format!("{page}#1"));
        assert_eq!(message["browserTarget"], json!(envelope()));
    }
    assert_eq!(remote[5]["type"], "surface.key");
    assert_eq!(remote[5]["commands"], json!(["pageDown"]));
    let local = read(local_socket);
    assert_eq!(local.len(), 2);
    assert_eq!(local[0]["type"], "surface.key");
    assert_eq!(local[0]["commands"], json!(["paste"]));
    assert_eq!(local[1]["commands"], json!(["yank"]));
    assert!(local[0].get("browserTarget").is_none());
}

#[test]
fn a_mark_can_be_edited_but_an_unknown_range_on_the_mini_cannot_be_replaced() {
    let mut text = crate::ime::Text::default();
    assert_eq!(text.browser_replacement(None, false), Ok(None));
    assert!(text.browser_replacement(Some(&(1..4)), false).is_err());
    text.compose(None, "かな", None);
    assert_eq!(text.browser_replacement(Some(&(0..2)), true), Ok(None));
    assert!(text.browser_replacement(Some(&(0..1)), true).is_err());
    assert!(text.browser_replacement(None, false).is_err());
    text.unmark();
    assert!(text.browser_replacement(Some(&(0..2)), false).is_err());
}

#[test]
fn a_drag_keeps_its_button_and_keyboard_modifiers_together() {
    use gpui::{Modifiers, MouseButton};
    let modifiers = Modifiers { shift: true, ..Default::default() };
    for (button, flag) in [(MouseButton::Left, "leftButtonDown"), (MouseButton::Middle, "middleButtonDown"), (MouseButton::Right, "rightButtonDown")] {
        assert_eq!(mouse_modifiers(&modifiers, Some(button)), ["shift", flag]);
    }
    assert_eq!(mouse_modifiers(&modifiers, None), ["shift"]);
}

#[test]
fn opening_a_server_selects_its_live_page_even_when_another_row_has_that_id() {
    let mut watch = Watch::default();
    watch.change(Some("owner"));
    let page = row(1).id;
    let actual = Row { page_id: Some(page.clone()), ..row(2) };
    let other = Row { page_id: row(3).page_id, ..row(1) };
    let state = |id: String| {
        let mut target = envelope().host;
        target.picture.page_id = id;
        PageState { target, holder: Holder::Remote { computer:"ours".into(), window:"window".into() },
            controlling:true, agent_waiting:false, back:false, forward:false, _loading:false, closed:false }
    };
    assert!(watch.replace("owner", 1, 1, Access::On, vec![other.clone(), actual.clone()]));
    assert!(watch.update("owner", 1, 2, other.id, state(other.page_id.unwrap())));
    assert_eq!(watch.held_row_for_page("child", &page), None);
    assert!(watch.update("owner", 1, 3, actual.id.clone(), state(page.clone())));
    assert_eq!(watch.held_row_for_page("child", &page), Some(actual.id.as_str()));
    assert_eq!(watch.held_row_for_page("different", &page), None);
    assert!(watch.replace("owner", 1, 4, Access::Off, vec![actual]));
    assert_eq!(watch.held_row_for_page("child", &page), None);
    let opaque = Row { page_id: Some("page-nine".into()), ..row(4) };
    assert!(watch.replace("owner", 1, 5, Access::On, vec![opaque.clone()]));
    assert!(watch.update("owner", 1, 6, opaque.id.clone(), state("page-nine".into())));
    assert_eq!(watch.held_row_for_page("child", "page-nine"), Some(opaque.id.as_str()));
}

#[test]
fn another_windows_hold_is_visible_without_its_identity() {
    use crate::protocol::FromHelper;
    use serde_json::json;

    let mut wire = json!(envelope().host);
    wire.as_object_mut().unwrap().extend(json!({
        "type":"browser.state", "owner":"owner", "watch":1, "id":row(1).id, "revision":2,
        "holder":{"kind":"remote"}, "controlling":false, "agentWaiting":true,
        "back":false, "forward":false, "loading":false
    }).as_object().unwrap().clone());
    for controlling in [false, true] {
        wire["controlling"] = json!(controlling);
        let FromHelper::BrowserState { state, .. } = serde_json::from_value(wire.clone()).unwrap()
            else { panic!("expected a page state") };
        assert_eq!(json!(state.holder), json!({"kind":"remote"}));
        assert!(state.agent_waiting);
        assert!(!state.ours());
    }
}

#[test]
fn a_state_belongs_to_the_list_and_only_the_window_named_by_the_mini_controls() {
    let mut w=Watch::default();
    w.change(Some("owner"));
    let r = row(1);
    let agent=PageState {target:envelope().host,holder:Holder::Agent,controlling:false,
        agent_waiting:false,back:false,forward:false,_loading:false,closed:false};
    assert!(!w.update("owner",1,1,r.id.clone(),agent.clone()));
    assert!(w.replace("owner",1,2,Access::On,vec![r.clone()]));
    assert!(!w.update("owner",1,1,r.id.clone(),agent.clone()));
    for (n, holder, controlling, ours) in [
        (3,Holder::Local,true,false),(4,Holder::Agent,true,false),
        (5,Holder::Remote{computer:"K".into(),window:"another".into()},false,false),
        (6,Holder::Remote{computer:"K".into(),window:"ours".into()},true,true)
    ] {
        let mut state=agent.clone(); state.holder=holder;state.controlling=controlling;
        assert!(w.update("owner",1,n,r.id.clone(),state)); assert_eq!(w.state(&r.id).unwrap().ours(),ours);
    }
    assert!(!w.replace("owner",1,5,Access::Off,vec![]));
    assert!(w.replace("owner",1,7,Access::Off,vec![r.clone()]));
    assert!(w.state(&r.id).is_none());
    assert!(!w.update("owner",1,8,r.id.clone(),agent.clone()));
    assert!(w.replace("owner",1,9,Access::On,vec![r.clone()]));
    assert!(w.state(&r.id).is_none());
    assert!(w.update("owner",1,10,r.id.clone(),agent.clone()));
    let other=Row {page_id:Some("new".into()),..r.clone()};
    assert!(w.replace("owner",1,11,Access::On,vec![other]));
    assert!(w.state(&r.id).is_none());
    assert!(!w.update("owner",1,12,r.id,agent));
}

fn row(n: u8) -> Row {
    let id = format!("04000000-0000-4000-8000-{n:012x}");
    Row { id: id.clone(), tab_owner: Some("owner".into()), page_chat: Some("child".into()),
        page_id: Some(id), pinned: false, title: format!("Pagina {n}"), url: None }
}

#[test]
fn only_this_subscription_can_replace_the_roster_even_on_a_return() {
    let mut watch = Watch::default();
    assert!(watch.change(Some("owner")));
    assert!(watch.replace("owner", 1, 5, Access::On, vec![row(2),row(1)]));
    assert!(!watch.replace("owner", 1, 4, Access::Off, vec![]));
    assert!(!watch.replace("owner", 1, 5, Access::On, vec![]));
    assert_eq!(watch.rows("owner"), &[row(2), row(1)]);
    watch.change(Some("other"));
    watch.change(Some("owner"));
    assert!(!watch.replace("owner", 1, 6, Access::On, vec![row(3)]));
    assert!(watch.replace("owner", 3, 1, Access::On, vec![]));
}

#[test]
fn the_roster_never_turns_an_ambiguous_or_foreign_row_into_a_live_target() {
    let mut watch = Watch::default();
    watch.change(Some("owner"));
    let mut foreign = row(3);
    foreign.tab_owner = Some("other".into());
    let mut pinned = row(4);
    pinned.tab_owner = foreign.tab_owner.clone();
    pinned.pinned = true;
    let mut same_page = row(2);
    same_page.page_id = row(1).page_id;
    assert!(watch.replace("owner",1,1,Access::On,vec![row(1),same_page,row(1),foreign,pinned.clone()]));
    let rows = watch.rows("owner");
    assert_eq!(rows.len(),3);
    assert!(rows[0].page_id.is_none() && rows[1].page_id.is_none());
    assert_eq!(rows[2], pinned);
}

#[test]
fn first_agent_page_opens_once_and_only_the_selection_survives_a_restart() {
    let rows = vec![row(2),row(1)];
    let first = Kind::Browser(rows[0].id.clone());
    let mut layout = RemotePanel::default();
    assert!(!layout.reconcile(&[], &rows));
    assert!(!layout.first_browser_state(&rows[0].id, &Holder::Local));
    assert!(!layout.first_browser_state(&rows[0].id, &Holder::Remote { computer: "other".into(), window: "other".into() }));
    assert!(layout.first_browser_state(&rows[0].id, &Holder::Agent));
    assert!(layout.open && !layout.full);
    assert_eq!(layout.active,Some(first.clone()));
    // The page that came forward is the panel's only tab: no Media was there before it.
    assert!(layout.tabs.is_empty());
    let wire = serde_json::to_string(&layout).unwrap();
    let mut saved: RemotePanel = serde_json::from_str(&wire).unwrap();
    saved.repair();
    assert_eq!(saved,layout);
    assert!(!saved.clone().with_browsers(&[]).open);
    assert_eq!(saved.clone().with_browsers(&rows).tabs, [first, Kind::Browser(rows[1].id.clone())]);
    assert!(!saved.reconcile(&[],&rows));
    assert!(saved.reconcile(&rows, &rows[1..]));
    assert_eq!(saved.active,Some(Kind::Browser(rows[1].id.clone())));
    saved.change(super::super::Change::Fold);
    saved.reconcile(&rows[1..], &[]);
    // Its last page gone and no other tab: nothing in front, closed, beside the chat.
    assert_eq!((saved.active.clone(), saved.open, saved.full, saved.tabs.is_empty()), (None, false, false, true));
    assert!(!saved.reconcile(&[], &rows));
    assert!(!saved.first_browser_state(&rows[0].id, &Holder::Agent));
    assert!(!saved.open);
}

#[test]
fn the_last_browser_page_gone_from_a_full_panel_leaves_it_closed_beside_the_chat() {
    let rows = vec![row(1)];
    let page = Kind::Browser(rows[0].id.clone());
    let mut layout = RemotePanel { open: true, full: true, active: Some(page), follow_browser: false, ..RemotePanel::default() };
    assert!(layout.reconcile(&rows, &[]));
    assert_eq!((layout.active.clone(), layout.open, layout.full), (None, false, false));
    // With another tab of its own left, that one comes in front and the panel stays as it is.
    let mut kept = RemotePanel { open: true, full: true, tabs: vec![Kind::Agents(None)], active: Some(Kind::Browser(rows[0].id.clone())), follow_browser: false, ..RemotePanel::default() };
    assert!(kept.reconcile(&rows, &[]));
    assert_eq!((kept.active.clone(), kept.open, kept.full), (Some(Kind::Agents(None)), true, true));
}

/// The window's own road for a change of a paired chat's panel (panel.rs `apply_panel_op`): the
/// panel AS SHOWN (what is kept, with the pages its Computer lists) is changed and kept again
/// (`Present::Panel`, which leaves the pages out: `repair`), and drawn from what is kept and the
/// pages (`Panel::remote_view`).
mod kept_and_shown {
    use super::*;
    use crate::computers_view::{ComputersView, Present};
    use crate::model::{CHAT_TAB, Panel};
    use crate::remote_tab::Change;

    fn key() -> ChatKey {
        ChatKey::new(crate::front::Computer::Paired(crate::front::Pin::new(&"K".repeat(43)).unwrap()), "owner").unwrap()
    }
    fn shown(view: &ComputersView, rows: &[Row]) -> RemotePanel { view.panel(&key()).unwrap_or_default().with_browsers(rows) }
    fn act(view: &mut ComputersView, rows: &[Row], change: Change) {
        let mut layout = shown(view, rows);
        layout.change(change);
        view.apply(&Present::Panel(key(), layout));
    }
    fn drawn(view: &ComputersView, rows: &[Row]) -> Panel { Panel::remote_view(&key(), &shown(view, rows)) }
    fn ids(panel: &Panel) -> Vec<&'static str> { crate::panel::controls::controls(panel, crate::panel::controls::Caps::native(panel)).into_iter().map(|c| c.id).collect() }
    /// The file and back: what a restart reads.
    fn restarted(view: &ComputersView) -> ComputersView {
        ComputersView::read(&view.written(&[key().computer().pin().unwrap().clone()]))
    }

    #[test]
    fn the_chat_in_front_over_a_full_panel_of_browser_pages_alone_keeps_the_panel_open() {
        let rows = vec![row(1)];
        let page = Kind::Browser(rows[0].id.clone());
        let name = page.name(&key()).unwrap();
        let mut view = ComputersView::default();
        act(&mut view, &rows, Change::Select(page.clone()));
        act(&mut view, &rows, Change::Full);
        assert_eq!(drawn(&view, &rows).active.as_deref(), Some(name.as_str()));
        // «Chat»: the chat comes in front of the full panel. The page is still its tab.
        act(&mut view, &rows, Change::Chat);
        for view in [view.clone(), restarted(&view)] {
            // Kept: no tab of its own (the page is its Computer's), none in front, open and full.
            let kept = view.panel(&key()).unwrap();
            assert_eq!((kept.tabs.is_empty(), kept.active.clone(), kept.open, kept.full), (true, None, true, true));
            let panel = drawn(&view, &rows);
            assert!(panel.open && panel.full);
            assert_eq!(panel.active.as_deref(), Some(CHAT_TAB));
            assert_eq!(panel.tabs.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), [name.as_str()]);
            // The chat's tab and the arrow back fixed at the left; its Riepilogo at the strip's
            // end, left of «Esci» (no capsule over the chat).
            assert_eq!(ids(&panel), ["media-chat", "media-view", "panel-add", "tools-env", "media-fold"]);
        }
        // From the chat back to the page, to the chat again, beside the chat and folded: as the person leaves it.
        act(&mut view, &rows, Change::Select(page.clone()));
        assert_eq!(drawn(&view, &rows).active.as_deref(), Some(name.as_str()));
        act(&mut view, &rows, Change::Chat);
        assert_eq!(drawn(&view, &rows).active.as_deref(), Some(CHAT_TAB));
        act(&mut view, &rows, Change::Fold);
        let folded = drawn(&view, &rows);
        // Folded as a local chat's hide leaves it (tab_engine.rs): beside the chat, the page, its
        // last real tab, in front for when it opens again.
        assert!(!folded.open && !folded.full && folded.tabs.len() == 1);
        assert_eq!(folded.active.as_deref(), Some(name.as_str()));
        assert_eq!(ids(&folded), ["hd-activity", "media-view", "panel-open"]);
        act(&mut view, &rows, Change::Open);
        assert!(drawn(&view, &rows).open);
    }

    #[test]
    fn closing_the_last_tab_of_its_own_under_the_chat_leaves_the_panel_open_on_its_browser_page() {
        let rows = vec![row(1)];
        let page = Kind::Browser(rows[0].id.clone());
        let name = page.name(&key()).unwrap();
        let mut view = ComputersView::default();
        act(&mut view, &rows, Change::Select(Kind::Media));
        act(&mut view, &rows, Change::Select(Kind::Agents(None)));
        act(&mut view, &rows, Change::Full);
        act(&mut view, &rows, Change::Chat);
        // From the Panoramica, the chat still in front: one tab of its own, then the last.
        act(&mut view, &rows, Change::Close(Kind::Agents(None)));
        act(&mut view, &rows, Change::Close(Kind::Media));
        for view in [view.clone(), restarted(&view)] {
            let panel = drawn(&view, &rows);
            assert!(panel.open && panel.full, "the page is still there");
            assert_eq!(panel.active.as_deref(), Some(CHAT_TAB));
            assert_eq!(panel.tabs.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), [name.as_str()]);
        }
        // Beside the chat too: the tab in front closed, the page comes in front.
        let mut side = ComputersView::default();
        act(&mut side, &rows, Change::Select(Kind::Media));
        act(&mut side, &rows, Change::Close(Kind::Media));
        let panel = drawn(&side, &rows);
        assert!(panel.open && !panel.full);
        assert_eq!(panel.active.as_deref(), Some(name.as_str()));
    }

    #[test]
    fn the_last_browser_page_really_gone_closes_the_panel_shown_and_kept() {
        let rows = vec![row(1), row(2)];
        let mut view = ComputersView::default();
        act(&mut view, &rows, Change::Select(Kind::Browser(rows[0].id.clone())));
        act(&mut view, &rows, Change::Full);
        act(&mut view, &rows, Change::Chat);
        // One page gone, one left: open on it, the chat in front. Its Computer's list says so
        // (`reconcile`, as `browser_tabs` applies it to what is kept).
        let mut kept = view.panel(&key()).unwrap();
        assert!(!kept.reconcile(&rows, &rows[1..]), "nothing kept changes while a page is left");
        let one = drawn(&view, &rows[1..]);
        assert!(one.open && one.full && one.tabs.len() == 1);
        assert_eq!(one.active.as_deref(), Some(CHAT_TAB));
        // The last one gone. Shown: nothing left, closed, beside the chat, the header back to "+",
        // already before what is kept is told.
        let none = drawn(&view, &[]);
        assert!(!none.open && !none.full && none.tabs.is_empty() && none.active.is_none());
        assert_eq!(ids(&none), ["hd-activity", "panel-add"]);
        // Kept: its Computer's list, now empty, closes it there too, once.
        assert!(kept.reconcile(&rows[1..], &[]));
        assert_eq!((kept.open, kept.full, kept.tabs.is_empty(), kept.active.clone()), (false, false, true, None));
        assert!(view.apply(&Present::Panel(key(), kept.clone())));
        assert!(!kept.reconcile(&[], &[]));
        // A page that comes later does not find a full panel waiting for it.
        let later = drawn(&restarted(&view), &rows);
        assert!(!later.open && !later.full && later.tabs.len() == 2);
        // A panel never opened is not «closed» by an empty list: nothing changes.
        assert!(!RemotePanel::default().reconcile(&[], &[]));
        // With a tab of its own left, an empty list closes nothing.
        let mut media = ComputersView::default();
        act(&mut media, &rows, Change::Select(Kind::Media));
        act(&mut media, &rows, Change::Full);
        act(&mut media, &rows, Change::Chat);
        let mut kept = media.panel(&key()).unwrap();
        assert!(!kept.reconcile(&rows, &[]));
        let panel = drawn(&media, &[]);
        assert!(panel.open && panel.full && panel.tabs.len() == 1);
    }
}
