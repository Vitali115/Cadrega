//! Who has the keyboard (docs/shell.md, «Keys»). ONE function says it, from what shows now, in
//! this order:
//!
//! 1. a layer that shows: the overlay with a layer in it (over Settings), Settings, the
//!    Panoramica (its keys are the shell's own: no page has them). A layer present but whose page
//!    is not ready yet still owns the keys: they are dropped, never passed to what is under it;
//! 2. otherwise where the person last pressed, if it still holds: the page pressed still shows,
//!    is the same page (its generation: one made again is another) and was pressed with the chat
//!    now in front; a press on what the shell draws itself (the native timeline, the chrome)
//!    means no page, the window's own keys; so does a field the shell draws over the chat that
//!    took the keys (the search's, find.rs: `Pressed::Field`), which holds them as a press does
//!    until it lets go or the person presses elsewhere. A press inside a layer never counts here:
//!    it does not replace the last ordinary page pressed, and a layer is never the owner once it
//!    has closed;
//! 3. otherwise the composer of the chat in front, if it is ready and placed (or its Bot panel);
//!    and the composer's page of the native column whatever the shell thinks of it at that
//!    instant: it is one page for every chat, each key names its chat and the page is the judge
//!    (`field.insert`, the Return guard), so a passing state of the shell drops no key (a switch
//!    that crossed before the page had laid the chat out left the composer placed nowhere for a
//!    frame, and the «e» of «beta» was given to nobody: 2026-11-18, under load); never a
//!    composer the person put away (a card they minimised: `Scene::composer_meant`), which is no
//!    text target, placed or not;
//! 4. otherwise nobody.
//!
//! The last press is a fact checked each time, never a «give it back to X». It is asked every
//! frame and at every key and text edit (`Shell::settle_keyboard`), never from a cache. What is
//! remembered is the last focus message sent,
//! by page and generation (`Surfaces::focus`), and the window focus last set (`Follow`). Every
//! caller goes through `Keyboard`: no other code sends a focus message or picks a page for a key.
//! The window's own focus follows the owner too (`window_keys`): a page has it, the surfaces'
//! input has GPUI's focus. A key nobody may take is dropped, and the notice says so (tips.rs
//! `gesture_dropped`): none is kept for a later owner, none is lost in silence.

use crate::helper::Helper;
use crate::surfaces::Surfaces;

pub const OVERLAY: &str = "overlay";
pub const SETTINGS: &str = "settings";

/// What the window shows now, as far as the keyboard is concerned (borrowed: building it allocates
/// nothing).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Scene<'a> {
    /// The overlay shows a layer.
    pub layer: bool,
    pub settings: bool,
    pub pano: bool,
    /// A paired timeline has no editable surface on this Mac.
    pub read_only: bool,
    /// The scope of a press. A conversation shown in a side tab has its own timeline and
    /// composer, even if the same conversation was just shown in the main column.
    pub front: &'a str,
    /// The surface of its composer (column.rs `column_surface`).
    pub composer: &'a str,
    /// Its Bot panel's surface, where it is a Bot's.
    pub bot: Option<&'a str>,
    /// Whether its composer is meant to show, by what the person asked for (floating.rs
    /// `composer_meant`: not on a card they minimised), whatever is placed at this instant. Not
    /// meant: no text target, the keys are the shell's own.
    pub composer_meant: bool,
}

impl Scene<'_> {
    /// A window-wide layer is there (shown, ready or not): it owns the keys.
    pub fn layer_present(&self) -> bool {
        self.layer || self.settings
    }
}

/// Where the person last pressed, and with which chat in front.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Pressed {
    /// A page: its surface and the generation of its page when pressed.
    Page { id: String, generation: u64, chat: String },
    /// What the shell draws itself: the native timeline, the chrome. No page has the keys then.
    Native { chat: String },
    /// A native editor holds the keys even if a Bot panel is also ready.
    Composer { chat: String },
    /// A view was selected from the shell and has no field to focus.
    Root { chat: String },
    /// The chosen Job has no confirmed input band yet, or has lost it.
    JobRoot { chat: String },
    /// A field the shell draws itself over the chat has the keys (the search's: find.rs), until
    /// it lets go or the person presses elsewhere: no page has them meanwhile, no composer takes
    /// them back, and it is not a view chosen (`Root`): what forgets that leaves it.
    Field { chat: String },
}

/// A page as it is now: its generation, whether it is ready and placed in the last frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Page {
    pub generation: u64,
    pub ready: bool,
    pub placed: bool,
}

/// Whether a page is a window-wide layer's (which takes every key while it shows).
pub fn is_layer(id: Option<&str>) -> bool {
    matches!(id, Some(OVERLAY | SETTINGS)) || id.is_some_and(|p| p.starts_with("bot-create@"))
}

/// Whether a page never takes the keyboard: the notch (notch.rs), whose presses act and leave
/// typing where it was. A press on it is not a press for `owner`.
pub fn no_keys(id: Option<&str>) -> bool {
    matches!(id, Some(crate::notch::NOTCH)) || id.is_some_and(crate::remote_tab::is_bot_transcript)
}

/// THE function: who has the keyboard in this scene, given the last press and the pages as they
/// are now (`page`: None for a page that is not there). Allocates nothing.
pub fn owner<'a>(scene: &Scene<'a>, pressed: Option<&'a Pressed>, page: impl Fn(&str) -> Option<Page>) -> Option<&'a str> {
    let usable = |id: &str| page(id).is_some_and(|p| p.ready && p.placed);
    // 1. A layer that shows takes every key; its page not ready yet, nobody (never what is under it).
    if scene.layer {
        return usable(OVERLAY).then_some(OVERLAY);
    }
    if scene.settings {
        return usable(SETTINGS).then_some(SETTINGS);
    }
    if scene.pano || scene.read_only {
        return None;
    }
    // 2. Where the person last pressed, if it still holds (never a layer's page: closed, it is
    //    not an owner from that moment, whatever the last frame placed).
    match pressed {
        Some(Pressed::Page { id, generation, chat })
            if !is_layer(Some(id)) && chat == scene.front
                && !(scene.composer == crate::side::SIDE_COMPOSER && id == crate::column::COMPOSER)
                && (id != scene.composer || scene.composer_meant)
                && page(id).is_some_and(|p| p.ready && p.placed && p.generation == *generation) =>
        {
            return Some(id.as_str());
        }
        Some(Pressed::Native { chat } | Pressed::Composer { chat } | Pressed::Root { chat } | Pressed::JobRoot { chat } | Pressed::Field { chat }) if chat == scene.front => return None,
        _ => {}
    }
    // 3. The composer of the chat in front, or its Bot panel; the native column's composer page
    //    whenever it is there and meant to show, ready and placed or not (above); 4. nobody. A
    //    composer the person put away (a minimised card) is no target at all, placed or not.
    if scene.composer_meant && usable(scene.composer) {
        return Some(scene.composer);
    }
    if let Some(bot) = scene.bot.filter(|id| usable(id)) {
        return Some(bot);
    }
    // Full-view side input is already named for its child. Its first footer can still be
    // laying out: the helper waits for the field on that generation before giving it the keys.
    let native_input = scene.composer == crate::side::SIDE_COMPOSER
        || (scene.composer_meant && crate::column::is_composer_page(scene.composer));
    (native_input && page(scene.composer).is_some()).then_some(scene.composer)
}

/// The keyboard as the shell keeps it: only the last ordinary press. The caller of `owner` for
/// everything (frames, keys, text edits, presses, pages opened): it sends the focus messages.
#[derive(Debug, Default)]
pub struct Keyboard {
    pressed: Option<Pressed>,
}

impl Keyboard {
    /// The person pressed a page (`Some`), or what the shell draws itself (`None`), with `chat` in
    /// front. A page opened by the person's own action (a message's editor) counts as pressed. A
    /// press inside a layer (its Close, its arrows) is the layer's: it does not replace the last
    /// ordinary page pressed, where the keys go back when the layer closes.
    pub fn press(&mut self, id: Option<&str>, chat: &str, surfaces: &Surfaces) {
        if is_layer(id) || no_keys(id) {
            return;
        }
        self.pressed = Some(match id {
            Some(id) => Pressed::Page { id: id.into(), generation: surfaces.generation(id).unwrap_or(0), chat: chat.into() },
            None => Pressed::Native { chat: chat.into() },
        });
    }

    /// Whether the last press was on what the shell draws itself, with `front` in front (the
    /// window's focus goes back to the native timeline then: `window_keys`).
    pub fn native_pressed(&self, front: &str) -> bool {
        matches!(&self.pressed, Some(Pressed::Native { chat }) if chat == front)
    }

    pub fn composer_pressed(&mut self, front: &str) {
        self.pressed = Some(Pressed::Composer { chat: front.to_owned() });
    }

    pub fn choose_root(&mut self, chat: String) {
        self.pressed = Some(Pressed::Root { chat });
    }

    pub fn choose_job_root(&mut self, chat: String) {
        self.pressed = Some(Pressed::JobRoot { chat });
    }

    /// A field of the shell's own took the keys, with `chat` in front (find.rs): held as a press
    /// is, until another press or `forget_field`.
    pub fn field_pressed(&mut self, chat: String) {
        self.pressed = Some(Pressed::Field { chat });
    }

    /// Whether such a field holds the keys, with `front` in front: no page and no composer has
    /// them, and the window's focus is left where the field put it.
    pub fn at_field(&self, front: &str) -> bool {
        matches!(&self.pressed, Some(Pressed::Field { chat }) if chat == front)
    }

    /// The field lets go (closed, or its keys gone): they go back where they go without it,
    /// unless a press has taken them since.
    pub fn forget_field(&mut self) {
        if matches!(self.pressed, Some(Pressed::Field { .. })) {
            self.pressed = None;
        }
    }

    pub fn at_root(&self, front: &str) -> bool {
        matches!(&self.pressed, Some(Pressed::Root {chat} | Pressed::JobRoot {chat}) if chat == front)
    }

    pub fn chose_remote_tab(&self) -> bool {
        matches!(self.pressed, Some(Pressed::Root { .. }))
    }

    pub fn remote_pressed(&self) -> Option<(&str,u64)> {
        match &self.pressed {
            Some(Pressed::Page { id, generation, .. }) if id.starts_with(crate::remote_tab::PREFIX) && !crate::remote_tab::is_bot_page(id) => Some((id,*generation)),
            _ => None,
        }
    }

    /// A Media choice or press ends with that view. Ordinary presses still belong
    /// to their original chat and follow the usual owner rules.
    pub fn forget_remote_tab(&mut self) {
        if self.chose_remote_tab() || self.remote_pressed().is_some() {
            self.pressed = None;
        }
    }

    /// The keyboard to its owner now: the focus messages sent if it changed (page or
    /// generation), a composition under way committed in the page it was typed in first
    /// (`Surfaces::focus`). With nothing changed it allocates nothing.
    pub fn settle(&mut self, scene: &Scene<'_>, surfaces: &mut Surfaces, helper: &Helper) {
        let owner = owner(scene, self.pressed.as_ref(), |id| surfaces.page(id));
        surfaces.focus(helper, owner);
    }
}

/// Escape for the diff card's preview: never while a layer is there (ready or not: until it is,
/// its keys are dropped), nor while a composition is under way.
pub fn preview_takes_escape(layer_present: bool, composing: bool) -> bool {
    !composing && !layer_present
}

/// The surfaces' names of the chat in front (its composer, its Bot panel), made again only when
/// that chat or its column's kind changes: asking every frame allocates nothing.
#[derive(Debug, Default)]
pub struct Names {
    read_only: bool,
    front: Option<crate::front::Front>,
    text: String,
    native: Option<bool>,
    /// The composer page of a native column (column.rs `column_surface`): this Mac's, or a paired
    /// Computer's for its chats while it has one (P1).
    page: String,
    side_tab: Option<String>,
    press_scope: String,
    composer: String,
    bot: String,
}

impl Names {
    #[cfg(test)]
    pub fn of(&mut self, parent: &crate::front::Front, native: bool, place: crate::model::ChatPlace<'_>) -> (&str, &str, Option<&str>) {
        self.of_page(parent, native, place, crate::column::COMPOSER, parent.paired().is_some())
    }

    /// As `of`, with the composer page of a native column: `page` (P1: a paired Computer's chat has
    /// its Computer's while it has one, and the keyboard treats it as this Mac's composer page).
    pub fn of_page(&mut self, parent: &crate::front::Front, native: bool, place: crate::model::ChatPlace<'_>, page: &str, read_only: bool) -> (&str, &str, Option<&str>) {
        use crate::model::ChatPlace;

        self.read_only = native && read_only && !matches!(place, ChatPlace::Side { .. });
        let side_tab = match place { ChatPlace::Side { tab, .. } => Some(tab), _ => None };
        if self.native != Some(native) || self.front.as_ref() != Some(parent) || matches!(place, ChatPlace::Side { conversation, .. } if conversation != self.text) || self.side_tab.as_deref() != side_tab || self.page != page {
            self.page = page.to_owned();
            self.front = Some(parent.clone());
            self.text = match place { ChatPlace::Side { conversation, .. } => conversation.to_owned(), _ => parent.text() };
            let front = self.text.as_str();
            self.native = Some(native);
            self.side_tab = side_tab.map(str::to_owned);
            self.press_scope = if side_tab.is_some() { format!("side:{front}") } else { front.to_owned() };
            self.composer = match (native, side_tab) {
                (true, Some(_)) => crate::side::SIDE_COMPOSER.to_owned(),
                (false, Some(tab)) => crate::shell::tab_surface(tab),
                (true, None) => page.to_owned(),
                (false, None) => crate::shell::chat_surface(front),
            };
            self.bot = crate::bot::panel_page(parent);
        }
        (&self.press_scope, &self.composer, side_tab.is_none().then_some(&self.bot))
    }

    pub fn press_scope(&self) -> &str { &self.press_scope }
    /// A paired Computer's chat with no composer page of its own: its reader is all there is.
    pub fn read_only(&self) -> bool { self.read_only }
    pub fn composer(&self) -> &str { &self.composer }
    pub fn side(&self) -> bool { self.side_tab.is_some() }
}

/// Where the window's own focus should be for the keyboard's owner: the surfaces' input while a
/// page has the keys or a layer is there (so GPUI registers the page's text input and its keys
/// reach `surface_key`); the native timeline when no page has them after a press on it, or when a
/// paired Computer's chat is in front (its reader is all there is to type at); else left as it is
/// (a native field the person focused keeps it).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WindowKeys {
    NativeComposer(crate::composer::ComposerTarget),
    Surfaces,
    Timeline,
    Leave,
}

pub fn window_keys(scene: &Scene<'_>, owner_present: bool, native_pressed: bool, composer: Option<&crate::composer::ComposerTarget>) -> WindowKeys {
    if scene.layer_present() || owner_present {
        WindowKeys::Surfaces
    } else if let Some(target) = composer.filter(|_| !scene.pano) {
        WindowKeys::NativeComposer(target.clone())
    } else if (native_pressed || scene.read_only) && !scene.pano {
        WindowKeys::Timeline
    } else {
        WindowKeys::Leave
    }
}

/// The window's focus set only when the keyboard's owner changes (its page and generation, a
/// layer, a native press, a paired Computer's chat in front): between changes a native field the
/// person focused keeps it. Between this Mac's chats the chat in front is not part of it.
#[derive(Debug, Default)]
pub struct Follow {
    pub(crate) composer: Option<crate::composer::ComposerTarget>,
    last: Option<(u64, bool, bool, u64, bool, bool)>,
    root: bool,
}

/// A paired Computer's chat in front, as the key of `Follow` has it (0: this Mac's).
fn paired_front(scene: &Scene<'_>) -> u64 {
    if !scene.read_only {
        return 0;
    }
    // FNV-1a of its name: allocates nothing.
    scene.front.bytes().fold(0xcbf29ce484222325u64, |h, b| (h ^ b as u64).wrapping_mul(0x100000001b3)) | 1
}

impl Follow {
    pub fn root(&mut self) -> bool {
        self.last = None;
        !std::mem::replace(&mut self.root, true)
    }
    /// What to focus now, if anything: `owner` is the generation of the page that has the keys (0:
    /// none). Allocates nothing.
    #[cfg(test)]
    pub fn next(&mut self, scene: &Scene<'_>, owner: u64, native_pressed: bool) -> Option<WindowKeys> {
        self.next_seen(scene, owner, native_pressed, false)
    }

    /// As `next`, with `hidden`: the window's focus is on a native owner no longer in view (a
    /// paired Computer's reader whose chat left, this Mac's chat or another Computer's in front).
    /// Then, with no page, layer or press to take the keys, the timeline in front takes them, once
    /// the Panoramica is closed; a field the person made active is not hidden and keeps them.
    /// The Panoramica is part of the key only where a reader has the keys or is to have them, so
    /// its closing over a paired chat, or over this Mac's after one, gives them; between this
    /// Mac's chats it is no change, as before.
    pub fn next_seen(&mut self, scene: &Scene<'_>, owner: u64, native_pressed: bool, hidden: bool) -> Option<WindowKeys> {
        self.root = false;
        let pano = scene.pano && (scene.read_only || hidden);
        let key = (owner, scene.layer_present(), native_pressed, paired_front(scene), pano, hidden);
        if self.last == Some(key) {
            return None;
        }
        self.last = Some(key);
        match window_keys(scene, owner != 0, native_pressed, self.composer.as_ref()) {
            WindowKeys::Leave if hidden && !scene.pano => Some(WindowKeys::Timeline),
            WindowKeys::Leave => None,
            keys => Some(keys),
        }
    }

    /// What was asked could not be done yet (the timeline to focus is not there yet: a paired
    /// Computer's reader still coming): asked again at the next frame.
    pub fn again(&mut self) {
        self.last = None;
    }

    /// A field of the shell's own holds the keys (`Keyboard::at_field`): the window's focus is
    /// the field's and is left there, and once it lets go the owner is asked afresh.
    pub fn held(&mut self) {
        self.last = None;
        self.root = false;
    }
}

#[cfg(test)]
mod tests {
    //! Astra's three sets (review-tests/run-keys.py, run-keys-v2.py, keys-third-scenarios.rs,
    //! run-native-keys.py) on the REAL caller: `Keyboard` with the real `Surfaces` and a real helper
    //! on a socket pair, whose focus messages are read as the helper gets them. What stands in for
    //! the shell is only the scene (Shell's `settle_keyboard` builds it from its own state through
    //! `Names`) and the pages' state (`Surfaces` layers); the window's focus is `Follow`, which the
    //! shell's frame applies to GPUI.
    use super::*;
    use crate::protocol::{SurfaceQuery, ToHelper};
    use std::io::{BufRead, BufReader};
    use std::os::unix::net::UnixStream;

    struct World {
        layer: bool,
        settings: bool,
        pano: bool,
        front: String,
        composer: String,
        bot: Option<String>,
        meant: bool,
    }

    struct Window {
        keyboard: Keyboard,
        surfaces: Surfaces,
        helper: Option<Helper>,
        theirs: UnixStream,
        world: World,
        follow: Follow,
    }
    impl Window {
        /// Chat A in front, web columns (its page `chat:a` is its composer); chat B resident;
        /// two tab pages; the overlay and Settings kept open; all ready and placed.
        fn new() -> Self {
            let (helper, theirs) = Helper::piped();
            let mut surfaces = Surfaces::new();
            for id in ["chat:a", "chat:b", OVERLAY, SETTINGS, "tab:x", "tab:y", "composer"] {
                surfaces.test_open(&helper, id, SurfaceQuery::Overlay);
            }
            let world = World { layer: false, settings: false, pano: false, front: "a".into(), composer: "chat:a".into(), bot: None, meant: true };
            let mut w = Window { keyboard: Keyboard::default(), surfaces, helper: Some(helper), theirs, world, follow: Follow::default() };
            w.settle();
            w
        }
        fn scene(&self) -> Scene<'_> {
            Scene { read_only: false, layer: self.world.layer, settings: self.world.settings, pano: self.world.pano, front: &self.world.front, composer: &self.world.composer, bot: self.world.bot.as_deref(), composer_meant: self.world.meant }
        }
        fn helper(&self) -> &Helper {
            self.helper.as_ref().unwrap()
        }
        fn settle(&mut self) -> Option<String> {
            let helper = self.helper.take().unwrap();
            let scene = Scene { read_only: false, layer: self.world.layer, settings: self.world.settings, pano: self.world.pano, front: &self.world.front, composer: &self.world.composer, bot: self.world.bot.as_deref(), composer_meant: self.world.meant };
            self.keyboard.settle(&scene, &mut self.surfaces, &helper);
            self.helper = Some(helper);
            self.surfaces.focused.clone()
        }
        fn press(&mut self, id: Option<&str>) {
            let chat = self.world.front.clone();
            self.keyboard.press(id, &chat, &self.surfaces);
            self.settle();
        }
        fn open(&mut self) {
            self.world.layer = true;
            self.settle();
        }
        /// The layer closes: Shell's `OverlayClose` settles at once, before any frame.
        fn close(&mut self) {
            self.world.layer = false;
            self.settle();
        }
        fn switch(&mut self, to: &str, composer: &str) {
            self.world.front = to.into();
            self.world.composer = composer.into();
            self.settle();
        }
        fn focused(&self) -> Option<&str> {
            self.surfaces.focused.as_deref()
        }
        /// Text typed now: the shell's input handler asks the owner, then sends to it.
        fn typed(&mut self) -> Option<String> {
            self.settle()
        }
        /// What the frame does with the window's focus.
        fn frame_window(&mut self) -> Option<WindowKeys> {
            let owner = self.surfaces.focused.as_deref().and_then(|id| self.surfaces.generation(id)).unwrap_or(0);
            let native = self.keyboard.native_pressed(&self.world.front);
            let scene = Scene { read_only: false, layer: self.world.layer, settings: self.world.settings, pano: self.world.pano, front: &self.world.front, composer: &self.world.composer, bot: self.world.bot.as_deref(), composer_meant: self.world.meant };
            self.follow.next(&scene, owner, native)
        }
        fn said(mut self) -> Vec<(String, bool)> {
            drop(self.helper.take());
            BufReader::new(self.theirs.try_clone().unwrap())
                .lines()
                .map(|l| serde_json::from_str::<serde_json::Value>(&l.unwrap()).unwrap())
                .filter(|v| v["type"] == "surface.focus")
                .map(|v| (v["id"].as_str().unwrap().split('#').next().unwrap().to_string(), v["focused"].as_bool().unwrap()))
                .collect()
        }
    }

    #[test]
    fn a_paired_front_cannot_hand_a_key_to_a_resident_local_field_even_during_a_switch() {
        let local = crate::front::Front::here("child").unwrap();
        let remote = crate::front::Front::parse("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ/chat/child").unwrap();
        let mut names = Names::default();
        names.of(&local, true, crate::model::ChatPlace::Column);
        assert!(!names.read_only());
        names.of(&remote, true, crate::model::ChatPlace::Column);
        let scene = Scene { front: names.press_scope(), read_only: names.read_only(), ..sol_scene() };
        let placed = |_: &str| Some(Page { generation: 4, ready: true, placed: true });
        for id in [crate::side::SIDE_COMPOSER, crate::column::COMPOSER, "tab:child"] {
            let last = Pressed::Page { id: id.into(), chat: scene.front.to_owned(), generation: 4 };
            assert_eq!(owner(&scene, Some(&last), placed), None);
        }
        assert_eq!(owner(&Scene { settings: true, ..scene }, None, placed), Some(SETTINGS));
    }

    #[test]
    fn full_view_side_chat_owns_keys_even_if_the_parent_composer_is_resident() {
        let doc = serde_json::from_value(serde_json::json!({
            "layouts": { "parent": { "open": true, "view": "full", "active": "side" } },
            "tabs": [{ "id": "side", "type": "chat", "owner": "parent", "title": "", "chat": { "conversationId": "child" } }]
        })).unwrap();
        let panel = crate::model::panel(&doc, "parent");
        let mut names = Names::default();
        for (native, parent_page, side_page) in [(true, "composer", "composer:side"), (false, "chat:parent", "tab:side")] {
            let (front, composer, bot) = names.of(&crate::front::Front::here("parent").unwrap(), native, panel.chat_place("parent"));
            let scene = Scene { front, composer, bot, ..sol_scene() };
            let pressed = Pressed::Page { id: parent_page.into(), generation: 1, chat: "parent".into() };
            let pages = |id: &str| Some(Page { ready: true, placed: id == parent_page || id == side_page, generation: 1 });
            assert_eq!(owner(&scene, Some(&pressed), pages), Some(side_page));
            // A press on this child's previous main timeline or shared footer belongs to that view.
            let previous = Pressed::Page { id: parent_page.into(), generation: 1, chat: "child".into() };
            assert_eq!(owner(&scene, Some(&previous), pages), Some(side_page));
            assert_eq!(owner(&scene, Some(&Pressed::Native { chat: "child".into() }), pages), Some(side_page));
            assert_eq!(owner(&scene, None, |id| (id == parent_page).then_some(Page { ready: true, placed: false, generation: 1 })), None);
            assert_eq!(owner(&Scene { composer_meant: false, ..scene }, Some(&pressed), pages), native.then_some(side_page));
            let (front, composer, _) = names.of(&crate::front::Front::here("parent").unwrap(), native, crate::model::ChatPlace::Column);
            assert_eq!(owner(&Scene { front, composer, ..sol_scene() }, None, pages), Some(parent_page));
        }
    }

    #[test]
    fn a_cold_side_footer_owns_the_handoff_through_panorama_return_and_close() {
        let mut w = Window::new();
        let helper = w.helper.take().unwrap();
        let side = crate::side::SIDE_COMPOSER;
        w.surfaces.test_open(&helper, side, SurfaceQuery::Composer);
        w.helper = Some(helper);
        use crate::workspace::{WorkspaceOp, WorkspaceReducer};
        use cadrega_core_client::replica::Reducer;
        let select = |tab: &str| WorkspaceOp::TabSelect { owner: "parent".into(), tab: tab.into() };
        let switch = |window: &mut Window, doc: &Option<cadrega_core_client::WorkspaceState>| {
            let panel = crate::model::panel(doc.as_ref().unwrap(), "parent");
            let mut names = Names::default();
            let (scope, composer, _) = names.of(&crate::front::Front::here("parent").unwrap(), true, panel.chat_place("parent"));
            window.switch(scope, composer);
        };
        for return_by in [select(crate::model::CHAT_TAB), WorkspaceOp::TabClose { owner: "parent".into(), tab: "side".into() }] {
            let mut doc = Some(serde_json::from_value(serde_json::json!({
                "layouts": { "parent": { "open": true, "view": "full", "active": "chat" } },
                "tabs": [{ "id": "side", "owner": "parent", "type": "chat", "title": "", "chat": { "conversationId": "child" } }]
            })).unwrap());
            switch(&mut w, &doc);
            w.press(Some(crate::column::COMPOSER));
            w.surfaces.test_place(side, false);
            w.surfaces.test_ready(side, false);
            assert!(WorkspaceReducer::apply(&mut doc, &select("side")));
            switch(&mut w, &doc);
            assert_eq!(w.typed().as_deref(), Some(side), "{return_by:?}: before layout");
            w.surfaces.test_ready(side, true);
            assert_eq!(w.typed().as_deref(), Some(side), "before footer");
            w.surfaces.test_place(side, true);
            assert_eq!(w.typed().as_deref(), Some(side));
            w.world.pano = true;
            assert_eq!(w.typed(), None, "the Panoramica owns the keys");
            w.world.pano = false;
            assert_eq!(w.typed().as_deref(), Some(side));
            assert!(WorkspaceReducer::apply(&mut doc, &return_by));
            switch(&mut w, &doc);
            assert_eq!(w.typed().as_deref(), Some(crate::column::COMPOSER), "{return_by:?}");
        }
    }

    // The first set (run-keys.py).

    #[test]
    fn ordinary_close_returns_the_keyboard() {
        let mut w = Window::new();
        w.open();
        assert_eq!(w.focused(), Some(OVERLAY));
        w.close();
        assert_eq!(w.focused(), Some("chat:a"));
    }

    #[test]
    fn a_removed_origin_is_not_restored_and_the_empty_layer_keeps_nothing() {
        let mut w = Window::new();
        w.open();
        w.surfaces.gone("chat:a");
        w.close();
        assert_eq!(w.focused(), None);
    }

    #[test]
    fn a_page_given_the_keyboard_under_the_layer_does_not_get_it_and_the_layer_wins() {
        let mut w = Window::new();
        w.open();
        w.press(Some("tab:x"));
        assert_eq!(w.focused(), Some(OVERLAY));
        w.close();
        assert_eq!(w.focused(), Some("tab:x"));
    }

    #[test]
    fn closing_usage_after_the_widget_viewer_releases_the_overlay() {
        let mut w = Window::new();
        w.open();
        w.open();
        assert_eq!(w.focused(), Some(OVERLAY));
        w.close();
        assert_eq!(w.focused(), Some("chat:a"));
    }

    #[test]
    fn a_hidden_resident_chat_is_not_restored_after_a_switch() {
        let mut w = Window::new();
        w.open();
        w.switch("b", "chat:b");
        w.close();
        assert_eq!(w.focused(), Some("chat:b"));
    }

    #[test]
    fn a_page_made_again_gets_a_new_focus_message() {
        let mut w = Window::new();
        w.open();
        w.surfaces.gone(OVERLAY);
        assert_eq!(w.settle(), None);
        let helper = w.helper.take().unwrap();
        w.surfaces.test_open(&helper, OVERLAY, SurfaceQuery::Overlay);
        w.helper = Some(helper);
        w.settle();
        assert_eq!(w.said().iter().filter(|(id, on)| id == OVERLAY && *on).count(), 2);
    }

    // The notch (notch.rs): its presses never take the keyboard.

    #[test]
    fn a_press_on_the_notch_leaves_the_keyboard_with_the_composer() {
        let mut w = Window::new();
        assert_eq!(w.focused(), Some("chat:a"));
        // Pressed again and again (review harness, keyboard.review.rs): the composer keeps it.
        for _ in 0..3 {
            w.press(Some(crate::notch::NOTCH));
            assert_eq!(w.focused(), Some("chat:a"));
        }
        assert_eq!(w.typed().as_deref(), Some("chat:a"));
    }

    #[test]
    fn a_press_on_the_notch_leaves_a_layer_its_keys_and_its_escape() {
        // Ported from the review harness (keyboard.review.rs `notch_does_not_take_overlay_keys…`).
        let mut w = Window::new();
        w.open();
        w.press(Some(crate::notch::NOTCH));
        assert_eq!(w.focused(), Some(OVERLAY));
        assert!(!preview_takes_escape(w.world.layer, false));
        w.close();
        assert_eq!(w.focused(), Some("chat:a"));
    }

    #[test]
    fn a_press_on_the_notch_leaves_the_native_timeline_its_keyboard() {
        // Ported from the review harness (keyboard.review.rs `notch_preserves_native_keyboard`).
        let mut w = Window::new();
        w.press(None);
        w.press(Some(crate::notch::NOTCH));
        assert!(w.focused().is_none());
        assert!(w.keyboard.native_pressed(&w.world.front));
    }

    #[test]
    fn a_press_on_the_notch_does_not_replace_the_page_last_pressed() {
        let mut w = Window::new();
        w.press(Some("tab:x"));
        assert_eq!(w.focused(), Some("tab:x"));
        w.press(Some(crate::notch::NOTCH));
        assert_eq!(w.focused(), Some("tab:x"));
        assert!(!w.said().iter().any(|(id, on)| id == crate::notch::NOTCH && *on));
    }

    // The second set (run-keys-v2.py).

    #[test]
    fn a_hidden_tab_cannot_keep_the_keyboard() {
        let mut w = Window::new();
        w.press(Some("tab:x"));
        assert_eq!(w.focused(), Some("tab:x"));
        w.surfaces.test_place("tab:x", false);
        w.settle();
        assert_eq!(w.focused(), Some("chat:a"));
    }

    #[test]
    fn closing_a_focused_tab_returns_keys_to_the_ready_composer() {
        let mut w = Window::new();
        w.press(Some("tab:x"));
        w.surfaces.gone("tab:x");
        w.settle();
        assert_eq!(w.focused(), Some("chat:a"));
    }

    #[test]
    fn replacing_an_editor_under_a_modal_cannot_steal_its_keys() {
        let mut w = Window::new();
        w.open();
        let helper = w.helper.take().unwrap();
        w.surfaces.test_open(&helper, "island:edit:one", SurfaceQuery::Overlay);
        w.helper = Some(helper);
        w.press(Some("island:edit:one"));
        assert_eq!(w.focused(), Some(OVERLAY));
    }

    #[test]
    fn a_ready_previous_chat_cannot_keep_keys_while_the_front_chat_is_not_ready() {
        let mut w = Window::new();
        w.surfaces.test_ready("chat:b", false);
        w.switch("b", "chat:b");
        assert_eq!(w.focused(), None);
        w.surfaces.test_ready("chat:b", true);
        w.settle();
        assert_eq!(w.focused(), Some("chat:b"));
    }

    #[test]
    fn native_chat_switch_cannot_leave_keys_in_the_old_chats_tab() {
        let mut w = Window::new();
        w.switch("a", "composer");
        w.press(Some("tab:x"));
        assert_eq!(w.focused(), Some("tab:x"));
        w.surfaces.test_place("tab:x", false);
        w.switch("b", "composer");
        assert_eq!(w.focused(), Some("composer"));
        w.surfaces.test_place("tab:x", true);
        w.settle();
        assert_eq!(w.focused(), Some("composer"));
    }

    #[test]
    fn a_close_sent_by_the_old_native_layer_cannot_remove_its_replacement() {
        // Shell's `OverlayClose` handler asks `overlay_closes` with what shows now.
        let a = serde_json::json!({ "kind": "widget", "args": {}, "layer": 1 });
        let b = serde_json::json!({ "kind": "usage", "args": {}, "layer": 2 });
        assert!(crate::shell::overlay_closes(Some(&a), Some(1)));
        assert!(!crate::shell::overlay_closes(Some(&b), Some(1)), "A's close leaves B");
        assert!(crate::shell::overlay_closes(Some(&b), Some(2)));
        assert!(!crate::shell::overlay_closes(Some(&b), None), "a close naming no layer closes nothing");
        assert!(!crate::shell::overlay_closes(None, Some(2)));
    }

    #[test]
    fn after_a_layer_the_keys_go_back_where_the_person_was_typing() {
        let mut w = Window::new();
        w.press(Some("tab:x"));
        w.open();
        assert_eq!(w.focused(), Some(OVERLAY));
        w.close();
        assert_eq!(w.focused(), Some("tab:x"));
        w.press(None);
        assert_eq!(w.focused(), None);
        w.open();
        w.close();
        assert_eq!(w.focused(), None);
    }

    #[test]
    fn a_page_pressed_and_made_again_is_another_page() {
        let mut w = Window::new();
        w.press(Some("tab:x"));
        w.surfaces.gone("tab:x");
        let helper = w.helper.take().unwrap();
        w.surfaces.test_open(&helper, "tab:x", SurfaceQuery::Overlay);
        w.helper = Some(helper);
        w.settle();
        assert_eq!(w.focused(), Some("chat:a"), "the tab made again was not pressed");
    }

    #[test]
    fn two_layers_release_in_order_and_the_panoramica_takes_the_keys() {
        let mut w = Window::new();
        w.world.settings = true;
        w.settle();
        w.open();
        assert_eq!(w.focused(), Some(OVERLAY));
        w.close();
        assert_eq!(w.focused(), Some(SETTINGS));
        w.world.settings = false;
        w.world.pano = true;
        w.settle();
        assert_eq!(w.focused(), None);
        w.world.pano = false;
        w.settle();
        assert_eq!(w.focused(), Some("chat:a"));
    }

    #[test]
    fn a_focus_message_goes_once_per_page_and_generation() {
        let mut w = Window::new();
        for _ in 0..5 {
            w.settle();
        }
        w.open();
        w.open();
        w.settle();
        w.close();
        let said = w.said();
        assert_eq!(said, [("chat:a".into(), true), ("chat:a".into(), false), (OVERLAY.into(), true), (OVERLAY.into(), false), ("chat:a".into(), true)]);
    }

    #[test]
    fn escape_in_an_overlay_cannot_close_the_diff_behind_it() {
        let mut w = Window::new();
        w.open();
        assert!(!preview_takes_escape(w.scene().layer_present(), false));
        w.close();
        assert!(preview_takes_escape(w.scene().layer_present(), false));
        assert!(!preview_takes_escape(w.scene().layer_present(), true));
    }

    #[test]
    fn the_native_composer_keeps_the_keys_while_a_switch_leaves_it_placed_nowhere() {
        // The first switch to a chat its page has never laid out crossed before the page had
        // (switch.rs HOLD): for a frame the composer was placed nowhere, and the key typed then
        // went to nobody, in silence. It stays with the composer's page, which judges it.
        let mut w = Window::new();
        w.switch("a", crate::column::COMPOSER);
        assert_eq!(w.focused(), Some(crate::column::COMPOSER));
        w.surfaces.test_place(crate::column::COMPOSER, false);
        w.switch("b", crate::column::COMPOSER);
        assert_eq!(w.typed().as_deref(), Some(crate::column::COMPOSER));
        w.surfaces.test_ready(crate::column::COMPOSER, false);
        assert_eq!(w.typed().as_deref(), Some(crate::column::COMPOSER));
        w.surfaces.test_place(crate::column::COMPOSER, true);
        w.surfaces.test_ready(crate::column::COMPOSER, true);
        assert_eq!(w.typed().as_deref(), Some(crate::column::COMPOSER));
        // Never told to blur and focus again across it: one focus message, the first.
        let composer: Vec<_> = w.said().into_iter().filter(|(id, _)| id == crate::column::COMPOSER).collect();
        assert_eq!(composer, vec![(crate::column::COMPOSER.to_string(), true)]);
    }

    // Sol's review of e5544d2f (review-tests-sol/owner-extracted.rs), copied next to the code on the
    // real `owner`. ADAPTED: `Scene` carries `composer_meant` (true for a composer meant to show);
    // the minimised card is that state with `composer_meant: false`, which the shell takes from
    // what the person asked for (floating.rs `composer_meant`). Nothing else.
    fn sol_scene() -> Scene<'static> {
        Scene { read_only: false, layer: false, settings: false, pano: false, front: "A", composer: crate::column::COMPOSER, bot: None, composer_meant: true }
    }
    fn sol_unplaced(id: &str) -> Option<Page> {
        (id == crate::column::COMPOSER).then_some(Page { generation: 1, ready: true, placed: false })
    }
    #[test]
    fn a_transient_unplaced_composer_still_takes_input() {
        assert_eq!(owner(&sol_scene(), None, sol_unplaced), Some(crate::column::COMPOSER));
    }
    #[test]
    fn a_deliberately_minimized_card_must_not_send_from_its_unseen_composer() {
        assert_eq!(owner(&Scene { composer_meant: false, ..sol_scene() }, None, sol_unplaced), None);
    }
    #[test]
    fn panorama_has_priority() {
        assert_eq!(owner(&Scene { pano: true, ..sol_scene() }, None, sol_unplaced), None);
    }
    #[test]
    fn settings_has_priority_even_when_unready() {
        assert_eq!(owner(&Scene { settings: true, ..sol_scene() }, None, sol_unplaced), None);
    }
    #[test]
    fn overlay_has_priority_even_when_unready() {
        assert_eq!(owner(&Scene { layer: true, ..sol_scene() }, None, sol_unplaced), None);
    }

    #[test]
    fn a_composer_the_person_minimised_takes_no_keys_placed_or_not_pressed_or_not() {
        // Sol's review of e5544d2f: A floats with its card minimised; a press in B's field, then
        // back to A. The composer's page is there, laid out or not: no text target.
        let mut w = Window::new();
        w.switch("b", crate::column::COMPOSER);
        w.press(Some(crate::column::COMPOSER));
        assert_eq!(w.focused(), Some(crate::column::COMPOSER));
        w.world.meant = false;
        w.surfaces.test_place(crate::column::COMPOSER, false);
        w.switch("a", crate::column::COMPOSER);
        assert_eq!(w.typed(), None);
        // Placed (the card still fading as it shrinks), and even pressed with A in front: none.
        w.surfaces.test_place(crate::column::COMPOSER, true);
        w.press(Some(crate::column::COMPOSER));
        assert_eq!(w.typed(), None);
        // Opened again by the person: the keys come back to it.
        w.world.meant = true;
        assert_eq!(w.typed().as_deref(), Some(crate::column::COMPOSER));
    }

    #[test]
    fn a_layer_still_owns_the_keys_over_a_composer_placed_nowhere() {
        let mut w = Window::new();
        w.switch("a", crate::column::COMPOSER);
        w.surfaces.test_place(crate::column::COMPOSER, false);
        w.surfaces.test_ready(OVERLAY, false);
        w.open();
        assert_eq!(w.focused(), None);
        w.surfaces.test_ready(OVERLAY, true);
        assert_eq!(w.typed().as_deref(), Some(OVERLAY));
    }

    #[test]
    fn a_ready_bot_panel_goes_before_a_composer_placed_nowhere_and_no_page_means_nobody() {
        let scene = Scene { read_only: false, layer: false, settings: false, pano: false, front: "bot", composer: crate::column::COMPOSER, bot: Some("bot:bot"), composer_meant: true };
        let page = |placed: bool| move |id: &str| Some(Page { generation: 1, ready: true, placed: placed || id == "bot:bot" });
        assert_eq!(owner(&scene, None, page(false)), Some("bot:bot"));
        assert_eq!(owner(&scene, None, page(true)), Some(crate::column::COMPOSER));
        let none = |_: &str| None;
        assert_eq!(owner(&scene, None, none), None);
        // A chat's own web page (not the composer's page of every chat): only ready and placed.
        let web = Scene { composer: "chat:a", bot: None, ..scene };
        let unplaced = |_: &str| Some(Page { generation: 1, ready: true, placed: false });
        assert_eq!(owner(&web, None, unplaced), None);
    }

    #[test]
    fn a_bot_chat_without_a_composer_page_gets_its_panel() {
        let scene = Scene { read_only: false, layer: false, settings: false, pano: false, front: "bot", composer: "chat:bot", bot: Some("bot:bot"), composer_meant: true };
        let page = |id: &str| (id == "bot:bot").then_some(Page { generation: 1, ready: true, placed: true });
        assert_eq!(owner(&scene, None, page), Some("bot:bot"));
    }

    #[test]
    fn the_helper_hears_the_focus_messages_of_the_real_caller() {
        let w = Window::new();
        w.helper().send(&ToHelper::Focus { id: "tab:y".into(), focused: true });
        assert_eq!(w.said().last(), Some(&("tab:y".into(), true)));
    }

    // The third set (keys-third-scenarios.rs, run-native-keys.py).

    #[test]
    fn closing_with_a_click_keeps_the_persons_previous_non_layer_page() {
        let mut w = Window::new();
        w.press(Some("tab:x"));
        w.open();
        // The click on Close is a press inside the layer.
        w.press(Some(OVERLAY));
        w.close();
        w.surfaces.test_place(OVERLAY, false);
        w.settle();
        assert_eq!(w.focused(), Some("tab:x"));
    }

    #[test]
    fn a_closed_layer_cannot_receive_text_before_the_next_frame() {
        let mut w = Window::new();
        w.open();
        w.press(Some(OVERLAY));
        // Closed, and still placed until the next frame hides it: text typed now is not its.
        w.close();
        assert_ne!(w.typed().as_deref(), Some(OVERLAY));
        assert_eq!(w.focused(), Some("chat:a"));
    }

    #[test]
    fn a_press_is_observed_to_return_after_a_b_a() {
        let mut w = Window::new();
        w.press(Some("tab:x"));
        w.surfaces.test_place("tab:x", false);
        w.switch("b", "chat:b");
        assert_eq!(w.focused(), Some("chat:b"));
        w.surfaces.test_place("tab:x", true);
        w.switch("a", "chat:a");
        assert_eq!(w.focused(), Some("tab:x"));
    }

    #[test]
    fn a_native_press_suppresses_plain_typing_and_sends_no_warning() {
        let mut w = Window::new();
        w.press(None);
        assert_eq!(w.typed(), None);
        assert_eq!(w.focused(), None);
    }

    #[test]
    fn a_visible_layer_not_ready_must_still_shield_its_underlying_diff_from_escape() {
        let mut w = Window::new();
        w.surfaces.test_ready(OVERLAY, false);
        w.open();
        // Nobody may take the keys yet (the layer's page warms up): they are dropped,
        // and the diff under it does not get Escape.
        assert_eq!(w.focused(), None);
        assert!(!preview_takes_escape(w.scene().layer_present(), false));
    }

    #[test]
    fn opening_an_overlay_from_the_native_timeline_gives_the_window_focus_to_the_surfaces() {
        // run-native-keys.py: the person pressed the native timeline (it has GPUI's focus), then
        // opened an image there (the overlay's layer). The frame moves the window's focus to the
        // surfaces' input, so the layer's text input is registered and its keys reach surface_key;
        // closed, it goes back to the timeline.
        let mut w = Window::new();
        w.press(None);
        assert_eq!(w.frame_window(), Some(WindowKeys::Timeline));
        w.open();
        assert_eq!(w.focused(), Some(OVERLAY));
        assert_eq!(w.frame_window(), Some(WindowKeys::Surfaces));
        // Nothing changed: the window's focus is not set again (a native field keeps its own).
        assert_eq!(w.frame_window(), None);
        w.close();
        assert_eq!(w.frame_window(), Some(WindowKeys::Timeline));
        // A layer present but not ready yet already has the window's focus: its keys are dropped,
        // not given to the timeline under it.
        w.surfaces.test_ready(OVERLAY, false);
        w.open();
        assert_eq!(w.focused(), None);
        assert_eq!(w.frame_window(), Some(WindowKeys::Surfaces));
    }

    /// Astra's third reading (review-tests/guscio-third-native.py `focus`): this Mac's timeline
    /// had the window's focus by a press, then a paired Computer's chat came in front, with no
    /// field or panel to take the keys: its reader, the timeline that shows, takes them. Between
    /// this Mac's chats nothing changes from before.
    #[test]
    fn a_paired_chat_in_front_with_nothing_else_to_take_the_keys_gives_them_to_its_reader() {
        let here = Scene { front: "home", ..sol_scene() };
        let there = |chat: &'static str| Scene { front: chat, read_only: true, composer: "", ..sol_scene() };
        let pressed = Keyboard { pressed: Some(Pressed::Native { chat: "home".into() }) };
        let mut follow = Follow::default();
        assert_eq!(follow.next(&here, 0, pressed.native_pressed(here.front)), Some(WindowKeys::Timeline));
        let b = there("PIN/chat/b");
        assert_eq!(follow.next(&b, 0, pressed.native_pressed(b.front)), Some(WindowKeys::Timeline), "the reader in front got no focus");
        assert_eq!(follow.next(&b, 0, pressed.native_pressed(b.front)), None, "set once: a native field the person focuses keeps it");
        // Another paired chat: its reader, again; in the Panoramica or under a layer, not.
        let c = there("PIN/chat/c");
        assert_eq!(follow.next(&c, 0, false), Some(WindowKeys::Timeline));
        assert_eq!(follow.next(&Scene { pano: true, ..there("PIN/chat/d") }, 0, false), None);
        assert_eq!(follow.next(&Scene { layer: true, ..there("PIN/chat/e") }, 7, false), Some(WindowKeys::Surfaces));
        // Back on this Mac with its composer: the pages, as before.
        assert_eq!(follow.next(&here, 3, false), Some(WindowKeys::Surfaces));
        // Between this Mac's chats, nothing pressed and no page: left as it is, as before.
        let mut local = Follow::default();
        assert_eq!(local.next(&Scene { front: "a", ..sol_scene() }, 0, false), None);
        assert_eq!(local.next(&Scene { front: "b", ..sol_scene() }, 0, false), None);
    }

    /// Astra's fourth reading (review-tests/guscio-fourth-focus.py `remote-to-local-no-composer`,
    /// `resume-from-pano`): a paired chat's reader had the keys, then this Mac's chat came in
    /// front with its composer hidden and nothing pressed: the reader, no longer shown, kept
    /// them. And a paired chat brought in front under the Panoramica got no keys once it closed.
    #[test]
    fn leaving_a_paired_chat_or_the_panoramica_over_one_gives_the_keys_to_the_timeline_in_front() {
        let here = |chat: &'static str| Scene { front: chat, composer: "", ..sol_scene() };
        let there = |chat: &'static str| Scene { front: chat, read_only: true, composer: "", ..sol_scene() };
        // Remote, then this Mac's chat with no composer and nothing pressed: the reader that had
        // the window's focus is out of view, the timeline in front takes it.
        let mut follow = Follow::default();
        assert_eq!(follow.next_seen(&there("PIN/chat/b"), 0, false, false), Some(WindowKeys::Timeline));
        assert_eq!(follow.next_seen(&here("a"), 0, false, true), Some(WindowKeys::Timeline), "the hidden reader kept the keys");
        // Taken: nothing hidden any more, and between this Mac's chats left as it is again.
        assert_eq!(follow.next_seen(&here("a"), 0, false, false), None);
        assert_eq!(follow.next_seen(&here("a2"), 0, false, false), None);
        // A field the person made active after the reader had the keys: not hidden, it keeps them.
        let mut follow = Follow::default();
        follow.next_seen(&there("PIN/chat/b"), 0, false, false);
        assert_eq!(follow.next_seen(&here("a"), 0, false, false), None, "a local field active took the keys from the reader");
        // Its composer there: the pages, as before, whatever had the keys.
        let mut follow = Follow::default();
        follow.next_seen(&there("PIN/chat/b"), 0, false, false);
        assert_eq!(follow.next_seen(&here("a"), 1, false, true), Some(WindowKeys::Surfaces));
        // A paired chat in front under the Panoramica: nothing while it shows, its reader once closed.
        let mut follow = Follow::default();
        assert_eq!(follow.next_seen(&Scene { pano: true, ..there("PIN/chat/b") }, 0, false, false), None);
        assert_eq!(follow.next_seen(&there("PIN/chat/b"), 0, false, false), Some(WindowKeys::Timeline), "after the Panoramica");
        // The Panoramica opened over it, closed over this Mac's chat, the reader holding the keys
        // out of view: nothing while it shows, this Mac's timeline once closed.
        assert_eq!(follow.next_seen(&Scene { pano: true, ..there("PIN/chat/b") }, 0, false, false), None);
        assert_eq!(follow.next_seen(&Scene { pano: true, ..here("a") }, 0, false, true), None, "nothing while the Panoramica shows");
        assert_eq!(follow.next_seen(&here("a"), 0, false, true), Some(WindowKeys::Timeline));
        // This Mac's chats alone, through the Panoramica: as before, nothing new.
        let mut local = Follow::default();
        assert_eq!(local.next(&here("a"), 0, false), None);
        assert_eq!(local.next(&Scene { pano: true, ..here("a") }, 0, false), None);
        assert_eq!(local.next(&here("b"), 0, false), None);
        assert_eq!(local.next(&here("a"), 4, false), Some(WindowKeys::Surfaces));
        assert_eq!(local.next(&Scene { pano: true, ..here("a") }, 4, false), None, "the Panoramica is no change between this Mac's chats");
    }

    /// P1: a paired Computer's chat with its Computer's composer page types into that page, as
    /// this Mac's chats type into theirs: the keyboard treats `composer@<pin>` as it treats
    /// `composer` (the native column's exception of rule 3); with none, it is read only and nobody
    /// has the keys.
    #[test]
    fn a_paired_chat_with_its_computers_composer_page_types_into_it() {
        let mut w = Window::new();
        let page = "composer@KKKKKKKKKKKK";
        let helper = w.helper.take().unwrap();
        w.surfaces.test_open(&helper, page, SurfaceQuery::Composer);
        w.helper = Some(helper);
        let scene = |composer: &'static str, read_only: bool| Scene { front: "PIN/chat/c", read_only, composer, composer_meant: true, ..sol_scene() };
        assert_eq!(owner(&scene(page, false), None, |id| w.surfaces.page(id)), Some(page));
        // Not placed yet (its first footer still coming): the page has the keys all the same and
        // judges each one, as this Mac's composer page does.
        assert_eq!(owner(&scene(page, false), None, |id| (id == page).then_some(Page { generation: 1, ready: false, placed: false })), Some(page));
        // No page of its own: read only, nobody.
        assert_eq!(owner(&scene(crate::column::COMPOSER, true), None, |id| w.surfaces.page(id)), None);
        let mut names = Names::default();
        let remote = crate::front::Front::parse(&format!("{}/chat/c", "K".repeat(43))).unwrap();
        assert_eq!(names.of_page(&remote, true, crate::model::ChatPlace::Column, page, false).1, page);
        assert!(!names.read_only());
        assert_eq!(names.of_page(&remote, true, crate::model::ChatPlace::Column, crate::column::COMPOSER, true).1, crate::column::COMPOSER);
        assert!(names.read_only());
        assert!(crate::column::is_composer_page(page) && crate::column::is_composer_page(crate::column::COMPOSER) && !crate::column::is_composer_page(crate::side::SIDE_COMPOSER));
    }

    // The search's field (find.rs): a field the shell draws over the chat, with the keys.

    #[test]
    fn a_field_of_the_shells_own_keeps_the_keys_from_the_composer_frame_after_frame() {
        let mut w = Window::new();
        assert_eq!(w.focused(), Some("chat:a"));
        // ⌘F: the search's field takes the keys. The composer's page is told it lost them.
        w.keyboard.field_pressed("a".into());
        assert_eq!(w.settle(), None);
        assert!(w.keyboard.at_field("a") && !w.keyboard.at_root("a") && !w.keyboard.native_pressed("a"));
        // Settled every frame and at every key typed in the field: the composer never has them back.
        for _ in 0..5 {
            assert_eq!(w.typed(), None);
        }
        // What forgets a view chosen from the shell (every settle, for a chat with no such view:
        // remote_tab/panel.rs `settle_remote_keyboard`) leaves the field its keys.
        w.keyboard.forget_remote_tab();
        assert!(w.keyboard.at_field("a"));
        assert_eq!(w.typed(), None);
        // The composer ready or not, placed or not, the native column's page too: nobody.
        w.world.composer = crate::column::COMPOSER.into();
        assert_eq!(w.typed(), None);
        w.surfaces.test_place(crate::column::COMPOSER, false);
        assert_eq!(w.typed(), None);
        // A side chat over the whole view, its composer placed: the field's still, in its scope.
        let side = Scene { front: "side:child", composer: crate::side::SIDE_COMPOSER, ..sol_scene() };
        let field = Pressed::Field { chat: "side:child".into() };
        let placed = |_: &str| Some(Page { generation: 1, ready: true, placed: true });
        assert_eq!(owner(&side, Some(&field), placed), None);
        assert_eq!(owner(&side, None, placed), Some(crate::side::SIDE_COMPOSER));
        // One focus message to the composer when the field took the keys from it, none after.
        let said: Vec<_> = w.said().into_iter().filter(|(id, _)| id == "chat:a").collect();
        assert_eq!(said, vec![("chat:a".to_string(), true), ("chat:a".to_string(), false)]);
    }

    #[test]
    fn the_field_lets_go_to_a_press_a_layer_another_chat_or_its_own_closing() {
        // Escape (the pill closed): the keys back where they go without it, the composer.
        let mut w = Window::new();
        w.keyboard.field_pressed("a".into());
        assert_eq!(w.settle(), None);
        w.keyboard.forget_field();
        assert_eq!(w.settle().as_deref(), Some("chat:a"));
        // Let go twice, or with something else pressed since: nothing of it is undone.
        w.press(Some("tab:x"));
        w.keyboard.forget_field();
        assert_eq!(w.settle().as_deref(), Some("tab:x"));
        // A press in the chat with the pill left open: the press's (the pill stays, without keys).
        w.keyboard.field_pressed("a".into());
        w.settle();
        w.press(None);
        assert!(!w.keyboard.at_field("a") && w.keyboard.native_pressed("a"));
        assert_eq!(w.focused(), None);
        w.keyboard.field_pressed("a".into());
        w.settle();
        w.press(Some("chat:a"));
        assert_eq!(w.focused(), Some("chat:a"));
        // A layer over the window has every key while it shows; closed, the field's again.
        w.keyboard.field_pressed("a".into());
        w.settle();
        w.open();
        assert_eq!(w.focused(), Some(OVERLAY));
        w.close();
        assert_eq!(w.focused(), None);
        assert!(w.keyboard.at_field("a"));
        // The Panoramica: nobody, and no field of a chat's.
        w.world.pano = true;
        assert_eq!(w.typed(), None);
        w.world.pano = false;
        // Another chat in front: the field was the other chat's, this one's composer has the keys.
        w.switch("b", "chat:b");
        assert_eq!(w.focused(), Some("chat:b"));
        assert!(!w.keyboard.at_field("b"));
    }

    #[test]
    fn while_a_field_holds_the_keys_the_windows_focus_is_left_to_it_and_asked_afresh_after() {
        let mut w = Window::new();
        assert_eq!(w.frame_window(), Some(WindowKeys::Surfaces));
        // The field has them: the shell asks `Follow` nothing while it does (shell.rs
        // `follow_keyboard_under`), and says so.
        w.keyboard.field_pressed("a".into());
        w.settle();
        w.follow.held();
        // It lets go: the composer has the keys again, and the window's focus goes to the pages
        // even though the owner is the one it was before the field (never «nothing changed»).
        w.keyboard.forget_field();
        w.settle();
        assert_eq!(w.frame_window(), Some(WindowKeys::Surfaces));
        assert_eq!(w.frame_window(), None);
        // Held again and let go to a native press: the timeline.
        w.keyboard.field_pressed("a".into());
        w.settle();
        w.follow.held();
        w.press(None);
        assert_eq!(w.frame_window(), Some(WindowKeys::Timeline));
    }

    #[test]
    fn asking_with_nothing_changed_allocates_nothing() {
        let mut w = Window::new();
        w.press(Some("tab:x"));
        w.frame_window();
        let mut names = Names::default();
        let a = crate::front::Front::here("a").unwrap();
        names.of(&a, false, crate::model::ChatPlace::Column);
        let helper = w.helper.take().unwrap();
        // The test binary's counting allocator (one per binary: the tint's frame proof's).
        let n = crate::timeline::worklog::tint::tests::counting::allocations(|| {
            for _ in 0..1000 {
                let (front, composer, _bot) = names.of(&a, false, crate::model::ChatPlace::Column);
                let scene = Scene { read_only: false, layer: false, settings: false, pano: false, front, composer, bot: None, composer_meant: true };
                w.keyboard.settle(&scene, &mut w.surfaces, &helper);
                let owner = w.surfaces.focused.as_deref().and_then(|id| w.surfaces.generation(id)).unwrap_or(0);
                w.follow.next(&scene, owner, w.keyboard.native_pressed(front));
            }
        });
        w.helper = Some(helper);
        assert_eq!(w.focused(), Some("tab:x"));
        assert_eq!(n, 0, "1,000 unchanged asks allocated {n} times");
    }
}
