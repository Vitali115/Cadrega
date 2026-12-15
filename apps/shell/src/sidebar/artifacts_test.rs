//! Artefatti in the new chat's place (Artefatti v3): never together with Immagini, let go by the
//! ways back to the new chat. (No row of its own in the sidebar nor a square in the rail: checked
//! as laid out, bot_frames_test.rs.)
use super::*;
use crate::front::Front;

#[test]
fn artefatti_and_immagini_take_the_new_chats_place_by_turns() {
    let mut cx = gpui::TestAppContext::single();
    cx.update(crate::app::init_test);
    let handle = cx.add_window(|_, cx| Shell::new(crate::helper::Helper::none().0, cx));
    handle
        .update(&mut cx, |shell, _, cx| {
            assert!(!shell.sidebar.elsewhere(), "the new chat's own page first");
            shell.sidebar_event(Event::Artifacts, cx);
            assert!(shell.sidebar.artifacts && !shell.sidebar.imagine && shell.sidebar.elsewhere());
            assert_eq!(shell.current, Front::new_chat());
            shell.sidebar_event(Event::Imagine, cx);
            assert!(!shell.sidebar.artifacts && shell.sidebar.imagine, "Immagini takes the place");
            shell.sidebar_event(Event::Artifacts, cx);
            assert!(shell.sidebar.artifacts && !shell.sidebar.imagine, "and Artefatti takes it back");
            shell.sidebar_event(Event::NewChat(None), cx);
            assert!(!shell.sidebar.artifacts && !shell.sidebar.imagine, "New Chat is the new chat's page");
        })
        .unwrap();
    cx.quit();
}
