//! Cadrega as a Mac app (docs/shell.md, "The app"): the menu bar and the keys the window
//! binds, what the Dock and a second launch ask of it, and the window's life.
//!
//! Every shortcut of the window is a binding here, and every binding an item of the menu
//! bar, so the menus show the keys and the keys do what the menus say. The keys are the
//! web build's (App.tsx's global handler, Electron's default menu). They are the window's
//! wherever the keyboard is, as App.tsx's handler was: a page that has the keyboard does
//! not see them. What a page leaves of the rest (its own ⌘ and ⌃ keys) comes back as a
//! `shortcut` request and goes through the same bindings (`forwarded`). The edit commands
//! act on what has the keyboard: the native field (its own actions, textfield.rs, are the
//! menu's), else the page, as `surface.edit`.
//!
//! Closing the window quits, as the Electron app did (`window-all-closed`). The Dock's
//! reopen and a second launch (instance.rs) bring the window back, out of the Dock if it
//! was minimized, and to the front.
use crate::protocol::{FromHelper, ToHelper};
use crate::shell::Shell;
use crate::sidebar::Event;
use crate::textfield;
use cadrega_core_client::Conversation;
use cadrega_sidebar::SidebarOp;
use cocoa::base::{BOOL, YES, id, nil};
use gpui::prelude::FluentBuilder;
use gpui::{
    Action, App, Context, Div, Global, InteractiveElement, KeyBinding, Keystroke, Menu, MenuItem, OsAction, SystemMenuType, Window, WindowHandle, actions,
};
use objc::{class, msg_send, sel, sel_impl};
use serde_json::json;

actions!(
    app,
    [
        About,
        CheckForUpdates,
        Settings,
        Hide,
        HideOthers,
        ShowAll,
        NewChat,
        NewProjectlessChat,
        NewSideChat,
        GoToFile,
        CloseTab,
        CloseWindow,
        Undo,
        Redo,
        FindInChat,
        FindNext,
        FindPrev,
        ToggleSidebar,
        ToggleTabs,
        ToggleFullView,
        Search,
        Usage,
        Imagine,
        Artifacts,
        Terminal,
        Device,
        Review,
        ZoomIn,
        ZoomOut,
        ActualSize,
        ToggleFullScreen,
        Minimize,
        ZoomWindow,
        BringAllToFront,
        RenameChat,
        PinChat,
        ArchiveChat,
        MoveTabLeft,
        MoveTabRight,
    ]
);

/// The keys the window binds, all of them: the menus show them from here.
pub fn bindings() -> Vec<KeyBinding> {
    vec![
        KeyBinding::new("cmd-,", Settings, None),
        KeyBinding::new("cmd-h", Hide, None),
        KeyBinding::new("alt-cmd-h", HideOthers, None),
        KeyBinding::new("cmd-q", crate::Quit, None),
        KeyBinding::new("cmd-n", NewChat, None),
        KeyBinding::new("alt-cmd-n", NewProjectlessChat, None),
        KeyBinding::new("alt-cmd-s", NewSideChat, None),
        KeyBinding::new("cmd-p", GoToFile, None),
        KeyBinding::new("cmd-w", CloseTab, None),
        KeyBinding::new("shift-cmd-w", CloseWindow, None),
        KeyBinding::new("cmd-z", Undo, None),
        KeyBinding::new("shift-cmd-z", Redo, None),
        KeyBinding::new("cmd-x", textfield::Cut, None),
        KeyBinding::new("cmd-c", textfield::Copy, None),
        KeyBinding::new("cmd-v", textfield::Paste, None),
        KeyBinding::new("cmd-a", textfield::SelectAll, None),
        // The search in the chat the person is in (find.rs): its pill, the next hit, the one
        // before. ⇧Return is the one before only in the pill's own field (Return, the field's
        // `Submit`, is the next). ⇧⌘F and ⌃⌘F stay the view's and the window's.
        KeyBinding::new("cmd-f", FindInChat, None),
        KeyBinding::new("cmd-g", FindNext, None),
        KeyBinding::new("shift-cmd-g", FindPrev, None),
        KeyBinding::new("shift-enter", FindPrev, Some("FindPill")),
        KeyBinding::new("alt-cmd-r", RenameChat, None),
        KeyBinding::new("alt-cmd-p", PinChat, None),
        KeyBinding::new("shift-cmd-a", ArchiveChat, None),
        KeyBinding::new("cmd-b", ToggleSidebar, None),
        KeyBinding::new("shift-cmd-b", ToggleTabs, None),
        KeyBinding::new("shift-cmd-f", ToggleFullView, None),
        KeyBinding::new("cmd-k", Search, None),
        KeyBinding::new("shift-cmd-u", Usage, None),
        KeyBinding::new("cmd-i", Imagine, None),
        // Artefatti (Artefatti v3): ⇧⌘A stays «Archivia la chat».
        KeyBinding::new("alt-cmd-a", Artifacts, None),
        KeyBinding::new("ctrl-`", Terminal, None),
        KeyBinding::new("ctrl-shift-g", Review, None),
        KeyBinding::new("ctrl-cmd-up", crate::Open, None),
        KeyBinding::new("ctrl-cmd-down", crate::Close, None),
        KeyBinding::new("escape", crate::Close, Some("Pano")),
        KeyBinding::new("ctrl-cmd-right", crate::Next, None),
        KeyBinding::new("ctrl-cmd-left", crate::Prev, None),
        // The tab in front one place over (WorkspacePanel's ⌃⌥⌘← and →).
        KeyBinding::new("ctrl-alt-cmd-left", MoveTabLeft, None),
        KeyBinding::new("ctrl-alt-cmd-right", MoveTabRight, None),
        // The first binding of an action is the one its menu item shows.
        KeyBinding::new("cmd-+", ZoomIn, None),
        KeyBinding::new("cmd-=", ZoomIn, None),
        KeyBinding::new("shift-cmd-=", ZoomIn, None),
        KeyBinding::new("cmd--", ZoomOut, None),
        KeyBinding::new("cmd-0", ActualSize, None),
        KeyBinding::new("ctrl-cmd-f", ToggleFullScreen, None),
        KeyBinding::new("cmd-m", Minimize, None),
    ]
}

/// What the menus' titles say, from the window's state: an item says what it will do.
#[derive(Clone, Debug, Default, PartialEq)]
struct Titles {
    sidebar_hidden: bool,
    /// The panel of the chat in front: open, and over the whole workspace.
    tabs: (bool, bool),
    /// The chat in front, pinned and archived.
    chat: (bool, bool),
    full_screen: bool,
}

impl Titles {
    fn sidebar(&self) -> &'static str {
        if self.sidebar_hidden { cadrega_i18n::t("shell.menu.showSidebar") } else { cadrega_i18n::t("shell.menu.hideSidebar") }
    }
    /// ⇧⌘B as workspaceStore.toggle: a full view goes beside the chat, an open panel hides.
    fn tabs(&self) -> &'static str {
        match self.tabs {
            (true, true) => cadrega_i18n::t("shell.menu.switchToSideBySide"),
            (true, false) => cadrega_i18n::t("shell.menu.hideTabs"),
            _ => cadrega_i18n::t("shell.menu.showTabs"),
        }
    }
    fn full_view(&self) -> &'static str {
        if self.tabs == (true, true) { cadrega_i18n::t("shell.menu.switchToSideBySide") } else { cadrega_i18n::t("shell.menu.switchToFullView") }
    }
    fn pin(&self) -> &'static str {
        if self.chat.0 { cadrega_i18n::t("shell.menu.unpinChat") } else { cadrega_i18n::t("shell.menu.pinChat") }
    }
    fn archive(&self) -> &'static str {
        if self.chat.1 { cadrega_i18n::t("shell.menu.unarchiveChat") } else { cadrega_i18n::t("shell.menu.archiveChat") }
    }
    fn full_screen(&self) -> &'static str {
        if self.full_screen { cadrega_i18n::t("shell.menu.exitFullScreen") } else { cadrega_i18n::t("shell.menu.enterFullScreen") }
    }

    /// The items these titles belong to, by their keys as AppKit holds them: the key, and
    /// ⇧ ⌃ ⌥ ⌘ as its modifier mask.
    fn by_key(&self) -> [(&'static str, usize, &'static str); 6] {
        const SHIFT: usize = 1 << 17;
        const CONTROL: usize = 1 << 18;
        const OPTION: usize = 1 << 19;
        const COMMAND: usize = 1 << 20;
        [
            ("b", COMMAND, self.sidebar()),
            ("b", SHIFT | COMMAND, self.tabs()),
            ("f", SHIFT | COMMAND, self.full_view()),
            ("p", OPTION | COMMAND, self.pin()),
            ("a", SHIFT | COMMAND, self.archive()),
            ("f", CONTROL | COMMAND, self.full_screen()),
        ]
    }
}

/// The app's name where it says it (its menu, About, the window's title): the bundle's
/// (CFBundleName, as scripts/shell/bundle.mjs names it), else Cadrega.
pub fn name() -> &'static str {
    static NAME: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    NAME.get_or_init(|| {
        let bundled = unsafe {
            let bundle: id = msg_send![class!(NSBundle), mainBundle];
            let value: id = msg_send![bundle, objectForInfoDictionaryKey: string("CFBundleName")];
            if value == nil {
                None
            } else {
                let text: *const std::os::raw::c_char = msg_send![value, UTF8String];
                (!text.is_null()).then(|| std::ffi::CStr::from_ptr(text).to_string_lossy().into_owned())
            }
        };
        bundled.filter(|n| !n.is_empty()).unwrap_or_else(|| "Cadrega".into())
    })
}

fn menus(t: &Titles) -> Vec<Menu> {
    use cadrega_i18n::tf;
    let item = |name: &str, action: &dyn Action| MenuItem::Action { name: name.to_string().into(), action: action.boxed_clone(), os_action: None };
    vec![
        // The application's menu: macOS titles it with the app's name.
        Menu {
            name: name().into(),
            items: vec![
                item(&tf("shell.menu.about", &[("app", name())]), &About),
                item(cadrega_i18n::t("shell.menu.checkForUpdates"), &CheckForUpdates),
                MenuItem::separator(),
                item(cadrega_i18n::t("shell.menu.settings"), &Settings),
                MenuItem::separator(),
                MenuItem::os_submenu(cadrega_i18n::t("shell.menu.services"), SystemMenuType::Services),
                MenuItem::separator(),
                item(&cadrega_i18n::tf("shell.menu.hide", &[("app", &(name()).to_string())]), &Hide),
                item(cadrega_i18n::t("shell.menu.hideOthers"), &HideOthers),
                item(cadrega_i18n::t("shell.menu.showAll"), &ShowAll),
                MenuItem::separator(),
                item(&tf("shell.menu.quit", &[("app", name())]), &crate::Quit),
            ],
        },
        Menu {
            name: cadrega_i18n::t("shell.menu.file").into(),
            items: vec![
                item(cadrega_i18n::t("shell.menu.newChat"), &NewChat),
                item(cadrega_i18n::t("shell.menu.newChatWithoutAProject"), &NewProjectlessChat),
                item(cadrega_i18n::t("shell.menu.newSideChat"), &NewSideChat),
                MenuItem::separator(),
                item(cadrega_i18n::t("shell.menu.goToFile"), &GoToFile),
                MenuItem::separator(),
                item(cadrega_i18n::t("shell.menu.closeTab"), &CloseTab),
                item(cadrega_i18n::t("shell.menu.closeWindow"), &CloseWindow),
            ],
        },
        // Named Edit and holding cut:, copy: and paste:, it gets macOS's own items too
        // (AutoFill, Dictation, Emoji & Symbols).
        Menu {
            name: cadrega_i18n::t("shell.menu.edit").into(),
            items: vec![
                MenuItem::os_action(cadrega_i18n::t("shell.menu.undo"), Undo, OsAction::Undo),
                MenuItem::os_action(cadrega_i18n::t("shell.menu.redo"), Redo, OsAction::Redo),
                MenuItem::separator(),
                MenuItem::os_action(cadrega_i18n::t("shell.menu.cut"), textfield::Cut, OsAction::Cut),
                MenuItem::os_action(cadrega_i18n::t("shell.menu.copy"), textfield::Copy, OsAction::Copy),
                MenuItem::os_action(cadrega_i18n::t("shell.menu.paste"), textfield::Paste, OsAction::Paste),
                MenuItem::os_action(cadrega_i18n::t("shell.menu.selectAll"), textfield::SelectAll, OsAction::SelectAll),
                MenuItem::separator(),
                item(cadrega_i18n::t("shell.menu.findInChat"), &FindInChat),
                item(cadrega_i18n::t("shell.menu.findNext"), &FindNext),
                item(cadrega_i18n::t("shell.menu.findPrevious"), &FindPrev),
            ],
        },
        Menu {
            name: cadrega_i18n::t("shell.menu.view").into(),
            items: vec![
                item(t.sidebar(), &ToggleSidebar),
                item(t.tabs(), &ToggleTabs),
                item(t.full_view(), &ToggleFullView),
                MenuItem::separator(),
                item(cadrega_i18n::t("shell.menu.search"), &Search),
                item(cadrega_i18n::t("shell.menu.usage"), &Usage),
                item(cadrega_i18n::t("shell.menu.images"), &Imagine),
                item(cadrega_i18n::t("shell.menu.artifacts"), &Artifacts),
                item(cadrega_i18n::t("shell.menu.terminal"), &Terminal),
                item(cadrega_i18n::t("shell.menu.device"), &Device),
                item(cadrega_i18n::t("shell.menu.review"), &Review),
                MenuItem::separator(),
                item(cadrega_i18n::t("shell.menu.overview"), &crate::Open),
                item(cadrega_i18n::t("shell.menu.nextChat"), &crate::Next),
                item(cadrega_i18n::t("shell.menu.previousChat"), &crate::Prev),
                MenuItem::separator(),
                item(cadrega_i18n::t("shell.menu.actualSize"), &ActualSize),
                item(cadrega_i18n::t("shell.menu.zoomIn"), &ZoomIn),
                item(cadrega_i18n::t("shell.menu.zoomOut"), &ZoomOut),
                MenuItem::separator(),
                item(t.full_screen(), &ToggleFullScreen),
            ],
        },
        Menu {
            name: cadrega_i18n::t("shell.menu.chat").into(),
            items: vec![
                item(cadrega_i18n::t("shell.menu.renameChat"), &RenameChat),
                item(t.pin(), &PinChat),
                item(t.archive(), &ArchiveChat),
            ],
        },
        // Named Window, it is the app's windows menu: macOS adds the window's own items.
        Menu {
            name: cadrega_i18n::t("shell.menu.window").into(),
            items: vec![item(cadrega_i18n::t("shell.menu.minimize"), &Minimize), item(cadrega_i18n::t("shell.menu.zoom"), &ZoomWindow), MenuItem::separator(), item(cadrega_i18n::t("shell.menu.bringAllToFront"), &BringAllToFront)],
        },
        // Made the help menu below: macOS gives it its search field, which finds menu items.
        Menu { name: cadrega_i18n::t("shell.menu.help").into(), items: vec![] },
    ]
}

/// What the app keeps beyond the window.
#[derive(Default)]
struct State {
    window: Option<WindowHandle<Shell>>,
    helper: Option<std::sync::Arc<crate::helper::Helper>>,
    /// The helper has been told the zoom: a new helper starts at 1.
    zoom_told: bool,
    titles: Option<Titles>,
    menu_locale: u64,
    quitting: bool,
    quit_queued: bool,
    core_exit: Option<(Option<i32>, bool)>,
    pending_update: Option<crate::update::VerifiedUpdate>,
    force: Option<ForceConsent>,
    sheet: Option<u64>,
    attempt: Option<(u64, crate::quit::Mode)>,
    flush_only: bool,
    installed_shell: Option<(std::path::PathBuf, u64, u64)>,
    /// The quit under way was asked by a Collaudo's scripts (`unattended_quit`): it asks nothing.
    unattended: bool,
    /// The person took the Collaudo over while its scripts' quit was asked and not yet before AppKit
    /// (`person_took_over`): when that request arrives, it is refused.
    called_off: bool,
}
impl Global for State {}

#[cfg(test)]
pub(crate) fn init_test(cx: &mut App) {
    cx.set_global(State { flush_only: true, titles: Some(Titles::default()), ..State::default() });
}

impl State {
    fn take_core_exit(&mut self, signal: bool) -> Option<(Option<i32>, bool)> {
        if signal || self.quitting {
            self.core_exit = None;
            return None;
        }
        if self.quit_queued || self.attempt.is_some() || self.sheet.is_some() {
            return None;
        }
        self.core_exit.take()
    }

    fn started_helper(&self) -> Option<std::sync::Arc<crate::helper::Helper>> {
        self.helper.as_ref().filter(|helper| helper.was_started()).cloned()
    }
}

/// The bindings, the menus and the app's own commands; the window's come with it (`on`).
pub fn init(cx: &mut App) {
    // The zoom read where Chromium keeps it is told to the first page up.
    use std::os::unix::fs::MetadataExt;
    let installed_shell = std::env::current_exe().ok().and_then(|path| {
        let file = std::fs::metadata(&path).ok()?;
        Some((path, file.dev(), file.ino()))
    });
    cx.set_global(State {
        flush_only: crate::installation::layout().check || std::env::var("CADREGA_SHELL_CHECK").as_deref() == Ok("1"),
        installed_shell,
        menu_locale: cadrega_i18n::locale_gen(),
        ..State::default()
    });
    cx.on_quit_requested(preflight);
    cx.bind_keys(bindings());
    cx.on_action(|_: &crate::Quit, cx| person_quit(cx));
    cx.on_action(|_: &About, _| about());
    cx.on_action(|_: &CheckForUpdates, cx| {
        if crate::shield::enabled() || crate::collaudo::background() { return; }
        if let Some(window) = shell_window(cx) {
            show(cx);
            let _ = window.update(cx, |shell, _, cx| shell.check_for_updates(cx));
        }
    });
    cx.on_action(|_: &Hide, cx| cx.hide());
    cx.on_action(|_: &HideOthers, cx| cx.hide_other_apps());
    cx.on_action(|_: &ShowAll, cx| cx.unhide_other_apps());
    cx.on_action(|_: &BringAllToFront, _| unsafe {
        let _: () = msg_send![ns_app(), arrangeInFront: nil];
    });
    set_menus(&Titles::default(), cx);
    cx.on_app_quit(|cx| {
        let state = cx.global_mut::<State>();
        state.quitting = true;
        state.core_exit = None;
        state.helper.take();
        if let Some(update) = state.pending_update.take()
            && let Err(error) = crate::update::launch_armed_applier(update) {
            eprintln!("update: {error}");
        }
        async {}
    })
    .detach();
    // The window gone, the app goes: as the Electron app did. The chrome's popovers are
    // windows too, and do not count.
    cx.on_window_closed(|cx| {
        let state = cx.global::<State>();
        let Some(main) = state.window else { return };
        if !state.quitting && !cx.windows().iter().any(|w| w.window_id() == main.window_id()) {
            request_quit(cx);
        }
    })
    .detach();
}

/// The shell's window, once it is open: what a task without a window of its own acts through
/// (another Computer's helper's events, computer_helpers.rs).
pub fn shell_window(cx: &App) -> Option<WindowHandle<Shell>> {
    cx.try_global::<State>().and_then(|state| state.window)
}

pub fn request_quit(cx: &mut App) {
    cx.global_mut::<State>().quit_queued = true;
    cx.quit();
}

/// Arm one ordinary quit only. The window retains its verified copy on cancellation.
pub fn request_update_restart(update: crate::update::VerifiedUpdate, cx: &mut App) {
    let state = cx.global_mut::<State>();
    if state.quitting || state.quit_queued || state.attempt.is_some() || state.sheet.is_some() || state.flush_only { return; }
    state.pending_update = Some(update);
    person_quit(cx);
}

/// A quit the person asked for (⌘Q, the menu, the window's close): theirs to answer, whatever
/// a Collaudo's scripts asked before.
fn person_quit(cx: &mut App) {
    let state = cx.global_mut::<State>();
    state.unattended = false;
    state.called_off = false;
    request_quit(cx);
}

/// The person took the Collaudo over (collaudo.rs `take_over`: a second launch, macOS's reopen, its
/// window made active). A quit its scripts asked is called off: its attempt let go, so that an
/// «allow» for it no longer counts (the helper's reports released: quit.rs `can_reply`; its outcome
/// no longer the current attempt), and AppKit told no; one still on its way to AppKit is refused when
/// it arrives (`called_off`). A Collaudo that was in the background becomes an app: in the Dock, its
/// window shown (by the caller, `show`), its helper out of its background mode.
pub fn person_took_over(cx: &mut App) {
    // Quitting, it is no one's to take: a reopen that LaunchServices sends to a Collaudo still on its
    // way out (its lock already let go) is not the person's (review A6).
    if cx.global::<State>().quitting {
        return eprintln!("collaudo: a reopen while it quits is not a take-over");
    }
    let was_background = crate::collaudo::take_over();
    let state = cx.global_mut::<State>();
    match call_off(state.unattended, state.attempt, state.quit_queued) {
        CallOff::Nothing => {}
        CallOff::Release(id) => {
            state.unattended = false;
            state.attempt = None;
            if let Some(helper) = state.helper.clone() {
                helper.keep_open(id);
            }
            cx.finish_quit_request(false);
            crate::collaudo::quit_refused("the person took it over");
        }
        CallOff::Refuse => {
            state.unattended = false;
            state.called_off = true;
            crate::collaudo::quit_refused("the person took it over");
        }
        CallOff::Forget => {
            state.unattended = false;
        }
    }
    if was_background {
        // SAFETY: on the main thread; NSApplicationActivationPolicyRegular is 0.
        unsafe {
            let _: BOOL = msg_send![ns_app(), setActivationPolicy: 0isize];
        }
        if let Some(helper) = cx.global::<State>().helper.clone() {
            helper.send(&crate::protocol::ToHelper::Foreground);
        }
    }
}

/// What a take-over does to a quit its scripts asked (`person_took_over`).
#[derive(Debug, PartialEq)]
enum CallOff {
    /// No quit of the scripts' under way.
    Nothing,
    /// An attempt deciding: let it go (an «allow» for it no longer counts), and tell AppKit no.
    Release(u64),
    /// Asked, not yet before AppKit: refused when it arrives (`called_off`).
    Refuse,
    /// Marked, but neither deciding nor queued: nothing left to call off.
    Forget,
}

fn call_off(unattended: bool, attempt: Option<(u64, crate::quit::Mode)>, queued: bool) -> CallOff {
    match (unattended, attempt, queued) {
        (false, _, _) => CallOff::Nothing,
        (true, Some((id, _)), _) => CallOff::Release(id),
        (true, None, true) => CallOff::Refuse,
        (true, None, false) => CallOff::Forget,
    }
}

#[test]
fn a_take_over_calls_off_the_scripts_quit_wherever_it_is() {
    use crate::quit::Mode;
    // Deciding: its attempt let go; asked and on its way to AppKit: refused there; nothing of the
    // scripts': nothing touched (a quit the person asked keeps its course).
    assert_eq!(call_off(true, Some((7, Mode::Ordinary)), false), CallOff::Release(7));
    assert_eq!(call_off(true, Some((7, Mode::Ordinary)), true), CallOff::Release(7));
    assert_eq!(call_off(true, None, true), CallOff::Refuse);
    assert_eq!(call_off(true, None, false), CallOff::Forget);
    assert_eq!(call_off(false, Some((7, Mode::Ordinary)), true), CallOff::Nothing);
    // The request refused where it arrives, before any decision; the scripts' word comes to nothing
    // once the person has it; and a person's own quit clears the refusal.
    let source = include_str!("app.rs");
    let preflight = &source[source.find("fn preflight(cx: &mut App) -> bool {").unwrap()..];
    let first = preflight.find("if cx.global::<State>().called_off {").unwrap();
    assert!(first < preflight.find("let state = cx.global::<State>();").unwrap(), "called_off is the first thing preflight reads");
    let scripts = &source[source.find("pub fn unattended_quit(cx: &mut App) {").unwrap()..];
    assert!(scripts[..300].contains("if !crate::collaudo::managed() {"));
    let person = &source[source.find("fn person_quit(cx: &mut App) {").unwrap()..];
    assert!(person[..200].contains("state.called_off = false;"));
}

/// A Collaudo's scripts ask the app to quit (collaudo.rs): as ⌘Q, but never a question. It quits
/// only on the ordinary decision's yes, every editor having confirmed its content is saved; any
/// other answer (a file not saved or in conflict, a page that did not confirm, no window to decide
/// in, a quit or a question already open) leaves the app open as it was, and its state says `busy`.
/// Never the flush that a signal asks for (`flush_quit`), which goes on without the editors' word.
pub fn unattended_quit(cx: &mut App) {
    if !crate::collaudo::managed() {
        return crate::collaudo::quit_refused("the person has it");
    }
    let state = cx.global::<State>();
    if state.quitting || state.quit_queued || state.attempt.is_some() || state.sheet.is_some() {
        return crate::collaudo::quit_refused("a quit or a question is already open");
    }
    if state.window.is_none_or(|window| window.update(cx, |_, _, _| ()).is_err()) {
        return crate::collaudo::quit_refused("there is no window to decide in");
    }
    cx.global_mut::<State>().unattended = true;
    request_quit(cx);
}

/// A Collaudo in the background that cannot go on (its pages cannot open, its core gone): it quits
/// as its scripts' quit does, never with a question (`unattended`).
pub fn quit_unasked(cx: &mut App) {
    cx.global_mut::<State>().unattended = true;
    request_quit(cx);
}

/// The scripts' quit ends here, and the app stays open as it is.
fn unattended_refused(why: &str, cx: &mut App) {
    cx.global_mut::<State>().unattended = false;
    crate::collaudo::quit_refused(why);
}

pub fn core_stopped(code: Option<i32>, check: bool, cx: &mut App) {
    eprintln!("core: stopped ({code:?})");
    cx.global_mut::<State>().core_exit = Some((code, check));
    report_core_exit_after_quit_turn(cx);
}

fn report_core_exit_after_quit_turn(cx: &mut App) {
    if cx.global::<State>().core_exit.is_none() { return; }
    cx.spawn(async |cx| {
        // Give an already queued quit or AppKit's queued reply its turn first.
        cx.background_executor().timer(std::time::Duration::from_millis(1)).await;
        let _ = cx.update(|cx| {
            let state = cx.global_mut::<State>();
            let Some((code, check)) = state.take_core_exit(crate::signals::stop_requested()) else { return; };
            let Some(window) = state.window else { return; };
            eprintln!("core: the window has nothing to show without it");
            if check { return request_quit(cx); }
            // A Collaudo in the background shows no question (collaudo.rs): it quits as its scripts' quit does.
            if crate::collaudo::background() {
                return quit_unasked(cx);
            }
            let how = code.map_or(cadrega_i18n::t("shell.quit.itCouldNotStartOr").to_string(), |code| cadrega_i18n::tf("shell.quit.itEndedWithExitCode", &[("code", &(code).to_string())]));
            let detail = cadrega_i18n::tf("shell.quit.theProcessThatRunsThe", &[("how", &(how).to_string())]);
            let _ = window.update(cx, |_, window, cx| {
                let read = window.prompt(gpui::PromptLevel::Critical, cadrega_i18n::t("shell.quit.cadregaHasToQuit"), Some(&detail), &[cadrega_i18n::t("shell.quit.quit")], cx);
                cx.spawn(async move |_, cx| {
                    let _ = read.await;
                    let _ = cx.update(request_quit);
                }).detach();
            });
        });
    }).detach();
}

/// Signals also settle the pages, including when a personal quit is already waiting.
pub fn flush_quit(cx: &mut App) {
    cx.global_mut::<State>().pending_update = None;
    // A signal is no Collaudo script's quit: it decides as a signal does, whatever was asked before.
    cx.global_mut::<State>().unattended = false;
    let pending = cx.global::<State>().attempt.is_some();
    cx.global_mut::<State>().flush_only = true;
    if pending { preflight(cx); } else { request_quit(cx); }
}

/// Every typed draft still in its pause (composer/host/deferred.rs) written now rather than at its
/// end: the receipts `flush_edits` then waits for come back at once, not up to 300 ms later (two
/// seconds while an input method composes). Its write runs off this thread, so it lands while
/// `flush_edits` holds it.
fn flush_typed_drafts(cx: &App) {
    if let Some(window) = cx.global::<State>().window
        && let Ok(shell) = window.read(cx)
    {
        shell.flush_all_deferred();
    }
}

#[test]
fn a_quit_writes_the_typed_drafts_before_it_waits_for_their_receipts() {
    // In the preflight (the function itself: the last of its name in this file, never a test's
    // words for it): after a called-off request is refused, before `flush_edits` waits.
    let source = include_str!("app.rs");
    let preflight = &source[source.rfind(concat!("fn pre", "flight(cx: &mut App) -> bool {")).unwrap()..];
    let preflight = &preflight[..preflight.find("\n}\n").unwrap()];
    let flushed = preflight.find(concat!("flush_typed", "_drafts(cx);")).unwrap();
    assert!(preflight.find("if cx.global::<State>().called_off {").unwrap() < flushed);
    assert!(flushed < preflight.find("helper.flush_edits()").unwrap());
    // With no window, or a window with nothing waiting, it does nothing and never fails.
    let mut cx = gpui::TestAppContext::single();
    cx.update(init_test);
    cx.update(|cx| flush_typed_drafts(cx));
    let window = cx.add_window(|_, cx| Shell::new(crate::helper::Helper::none().0, cx));
    cx.update(|cx| {
        cx.global_mut::<State>().window = Some(window);
        flush_typed_drafts(cx);
    });
    cx.run_until_parked();
    cx.quit();
}

fn preflight(cx: &mut App) -> bool {
    use crate::quit::{Mode, Outcome};
    use std::os::unix::fs::MetadataExt;
    // A Collaudo's scripts' quit the person called off before it reached AppKit: refused.
    if cx.global::<State>().called_off {
        let state = cx.global_mut::<State>();
        state.called_off = false;
        state.quit_queued = false;
        cx.spawn(async |cx| { let _ = cx.update(|cx| cx.finish_quit_request(false)); }).detach();
        return false;
    }
    // Asked again while a Collaudo script's attempt runs (the Dock's Quit, a logout): someone else's
    // quit, which gets its answers and its questions as any quit does.
    if cx.global::<State>().attempt.is_some() {
        cx.global_mut::<State>().unattended = false;
    }
    cx.global_mut::<State>().quit_queued = false;
    flush_typed_drafts(cx);
    let state = cx.global::<State>();
    let saved = state.helper.as_ref().is_none_or(|helper| helper.flush_edits());
    if !saved { eprintln!("quit: native draft save not confirmed"); }
    if !saved && !state.flush_only {
        if state.unattended { unattended_refused("native draft save not confirmed", cx); }
        else if let Some(window) = state.window && state.sheet.is_none() {
            let shown = state.helper.as_ref().unwrap().edit_revisions();
            let consent = ForceConsent {shown: Vec::new(), seal_id: None, deadline: None};
            cx.global_mut::<State>().sheet = Some(0);
            stalled(window, consent, Some(shown), cx);
        }
        cx.global_mut::<State>().pending_update = None;
        cx.spawn(async |cx| { let _ = cx.update(|cx| cx.finish_quit_request(false)); }).detach();
        return false;
    }
    let Some(helper) = state.started_helper() else {
        eprintln!("quit: no helper has started; no editor inventory");
        cx.global_mut::<State>().core_exit = None;
        return true;
    };
    let requested = cx.global_mut::<State>().force.take();
    if let Some(consent) = &requested {
        helper.force_deadline(consent.deadline);
    }
    let final_consent = requested.as_ref().and_then(|consent| consent.seal_id.map(|id| (id, consent.shown.as_slice())));
    let window = match helper.quit_reports().window_for_preflight(final_consent, || {
        cx.global::<State>().window.filter(|w| w.update(cx, |_, _, _| ()).is_ok())
    }) {
        Ok(window) => window,
        Err(committed) => {
            if committed {
                helper.quit_reports().log_current();
                if let Some((id, _)) = final_consent && helper.quit_reports().slept_since(id) {
                    // The person already authorized exit, including edits after
                    // expiry. A fresh flush uses the remaining budget and log.
                    helper.release_seals(id);
                    cx.global_mut::<State>().flush_only = true;
                    return preflight(cx);
                }
            }
            if committed {
                cx.global_mut::<State>().core_exit = None;
            } else {
                cx.global_mut::<State>().pending_update = None;
                report_core_exit_after_quit_turn(cx);
            }
            return committed;
        }
    };
    let state = cx.global::<State>();
    let replaced = state.installed_shell.as_ref().is_some_and(|(path, dev, ino)|
        std::fs::metadata(path).map_or(true, |file| (file.dev(), file.ino()) != (*dev, *ino)));
    let mut mode = decision_mode(window.is_some(), state.flush_only || replaced);
    if state.unattended && mode != Mode::Ordinary {
        unattended_refused("only the ordinary decision may close it", cx);
        cx.global_mut::<State>().core_exit = None;
        cx.spawn(async |cx| { let _ = cx.update(|cx| cx.finish_quit_request(false)); }).detach();
        return false;
    }
    if replaced { cx.global_mut::<State>().pending_update = None; }
    if mode == Mode::FlushOnly && helper.quit_deadline().is_some_and(|d| std::time::Instant::now() >= d.end) {
        // No time remains to wait for a receipt. Request the flush and exit on
        // the timeout policy using the latest known inventory.
        let _ = helper.preflight(mode);
        helper.quit_reports().log_current();
        cx.global_mut::<State>().core_exit = None;
        return true;
    }
    let consent = requested.filter(|_| mode == Mode::Ordinary);
    if consent.is_none() && mode == Mode::Ordinary && cx.global::<State>().sheet.is_some() {
        cx.spawn(async |cx| { let _ = cx.update(|cx| cx.finish_quit_request(false)); }).detach();
        return false;
    }
    cx.global_mut::<State>().sheet = None;
    if consent.is_some() { mode = Mode::ForceSeal; }
    if cx.global::<State>().attempt.is_some_and(|(_, current)| current == mode) { return false; }
    let (id, done) = helper.preflight(mode);
    let helper = std::sync::Arc::downgrade(&helper);
    cx.global_mut::<State>().attempt = Some((id, mode));
    cx.spawn(async move |cx| {
        let outcome = done.await.unwrap_or_else(|_| Outcome::Stalled(Vec::new()));
        let _ = cx.update(|cx| {
            if cx.global::<State>().attempt != Some((id, mode)) { return; }
            let Some(helper) = helper.upgrade() else { return };
            cx.global_mut::<State>().attempt = None;
            if matches!(outcome, Outcome::Recollect) || !helper.quit_reports().is_awake(id) {
                helper.restart_quit(id, mode);
                cx.global_mut::<State>().force = consent;
                if preflight(cx) { cx.finish_quit_request(true); }
                return;
            }
            let window = window.filter(|w| w.update(cx, |_, _, _| ()).is_ok());
            if window.is_none() && cx.global::<State>().unattended {
                helper.keep_open(id);
                cx.finish_quit_request(false);
                return unattended_refused("the window went while it decided", cx);
            }
            if window.is_none() && mode != Mode::FlushOnly {
                cx.global_mut::<State>().flush_only = true;
                if preflight(cx) { cx.finish_quit_request(true); }
                return;
            }
            if mode == Mode::FlushOnly {
                helper.quit_reports().log_current();
                finish_checked(id, mode, None, cx);
                return;
            }
            let window = window.unwrap();
            if let Some(consent) = consent {
                match helper.quit_reports().finish_collection(id, &consent.shown) {
                    Ok(()) => {
                        helper.quit_reports().log_current();
                        finish_checked(id, mode, Some(consent), cx);
                    }
                    Err(sealed) => {
                        cx.finish_quit_request(false);
                        cx.global_mut::<State>().sheet = Some(id);
                        stalled(window, ForceConsent {shown:sealed, seal_id:Some(id), ..consent}, None, cx);
                    }
                }
                return;
            }
            let mut result = outcome;
            if matches!(result, Outcome::Allow) && !helper.quit_reports().may_allow() {
                if helper.quit_reports().displaced(id) && helper.quit_deadline().is_some_and(|d| std::time::Instant::now() < d.decision()) {
                    helper.release_seals(id);
                    if preflight(cx) { cx.finish_quit_request(true); }
                    return;
                }
                result = Outcome::Stalled(Vec::new());
            }
            let consent = ForceConsent {shown:helper.quit_reports().decision_snapshot(), deadline:helper.quit_deadline(), seal_id:None};
            if !matches!(result, Outcome::Allow) && cx.global::<State>().unattended {
                helper.keep_open(id);
                cx.finish_quit_request(false);
                unattended_refused("an editor's content is not confirmed saved", cx);
                return report_core_exit_after_quit_turn(cx);
            }
            if matches!(result, Outcome::Allow) {
                helper.log_late_quit();
                finish_checked(id, mode, None, cx);
            } else {
                if result.offers_force() { helper.await_question(id); } else { helper.keep_open(id); }
                cx.finish_quit_request(false);
            }
            if result.offers_force() {
                cx.global_mut::<State>().sheet = Some(id);
                stalled(window, consent, None, cx);
            } else if !matches!(result, Outcome::Allow) {
                cx.global_mut::<State>().pending_update = None;
                report_core_exit_after_quit_turn(cx);
            }
        });
    }).detach();
    false
}

/// AppKit queues its reply to avoid reentrancy. Keep the ticket current until
/// that callback, including when a signal supersedes an ordinary decision.
fn finish_checked(id: u64, mode: crate::quit::Mode, consent: Option<ForceConsent>, cx: &mut App) {
    use crate::quit::Mode;
    cx.global_mut::<State>().attempt = Some((id, mode));
    let app = cx.to_async();
    let Some(helper) = cx.global::<State>().helper.clone() else { return; };
    let Some(deadline) = helper.quit_deadline() else { return; };
    let helper = std::sync::Arc::downgrade(&helper);
    cx.finish_quit_request_when(move || {
        let helper = helper.upgrade()?;
        // The success path must not reenter GPUI: processing its pending
        // effects after a check could delay the actual affirmative reply.
        let saved = helper.flush_edits();
        if !saved { eprintln!("quit: native draft save not confirmed at final reply"); }
        if (saved || mode == Mode::FlushOnly) && helper.quit_reports().can_reply(id, mode, deadline) { return Some(true); }
        app.update(|cx| {
            if cx.global::<State>().attempt != Some((id, mode)) { return None; }
            cx.global_mut::<State>().attempt = None;
            if !saved && mode != Mode::FlushOnly {
                helper.keep_open(id);
                cx.spawn(async |cx| { let _ = cx.update(request_quit); }).detach();
                return Some(false);
            }
            let woke = !helper.quit_reports().is_awake(id);
            let shown = helper.quit_reports().decision_snapshot();
            let window = cx.global::<State>().window.filter(|w| w.update(cx, |_,_,_| ()).is_ok());
            if mode == Mode::ForceSeal && !woke && let Some(window) = window {
                // The receipt expired or its helper was displaced before AppKit
                // could use it. Keep any live replacement seals for the final
                // sheet. Cancelling releases them, and every lease expires.
                cx.global_mut::<State>().sheet = Some(id);
                stalled(window, ForceConsent {shown:helper.quit_reports().sealed_snapshot(),
                    seal_id:Some(id), deadline:Some(deadline)}, None, cx);
            } else {
                let next_mode = if window.is_none() { Mode::FlushOnly } else { mode };
                let retry_replacement = !woke && helper.quit_reports().displaced(id) && std::time::Instant::now() < deadline.decision();
                // A Collaudo's scripts: a confirmation lost before AppKit's yes is no yes. Nothing is
                // asked, nothing is flushed: the app stays open.
                if cx.global::<State>().unattended && !retry_replacement {
                    helper.keep_open(id);
                    unattended_refused("the editors' confirmation did not hold until the quit", cx);
                    return Some(false);
                }
                if retry_replacement { helper.release_seals(id); }
                else if !woke && mode == Mode::Ordinary && window.is_some() { helper.await_question(id); }
                else { helper.restart_quit(id, next_mode); }
                if !retry_replacement && !woke && mode == Mode::Ordinary && let Some(window) = window {
                    cx.global_mut::<State>().sheet = Some(id);
                    stalled(window, ForceConsent {shown, seal_id:None, deadline:Some(deadline)}, None, cx);
                } else {
                    cx.global_mut::<State>().force = consent;
                    if window.is_none() { cx.global_mut::<State>().flush_only = true; }
                    cx.global_mut::<State>().quit_queued = true;
                    cx.spawn(async |cx| { let _ = cx.update(request_quit); }).detach();
                }
            }
            Some(false)
        }).unwrap_or(Some(false))
    });
}

struct ForceConsent {
    shown: Vec<crate::quit::Entry>,
    seal_id: Option<u64>,
    deadline: Option<crate::quit::Deadline>,
}

fn quit_actions() -> [gpui::PromptButton; 4] {
    use gpui::PromptButton;
    [
        PromptButton::Default(cadrega_i18n::t("shell.quit.openTheFileTab").into()),
        PromptButton::Focused(cadrega_i18n::t("common.retry").into()),
        PromptButton::new(crate::quit::force_action()),
        PromptButton::cancel(cadrega_i18n::t("common.cancel")),
    ]
}

fn stalled_actions(unconfirmed: bool) -> [gpui::PromptButton; 4] {
    let mut actions = quit_actions();
    if unconfirmed {
        actions[0] = gpui::PromptButton::new(cadrega_i18n::t("shell.quit.openTheFileTab"));
        actions[3] = gpui::PromptButton::DefaultCancel(cadrega_i18n::t("common.cancel").into());
    }
    actions
}

#[test]
fn cancelling_the_unsaved_file_sheet_disarms_only_the_pending_install() {
    let dir = tempfile::tempdir().unwrap();
    let verified = crate::update::tests::verified_fixture(dir.path());
    let mut app = gpui::TestAppContext::single();
    app.update(init_test);
    let window = app.add_window(|_, cx| Shell::new(crate::helper::Helper::none().0, cx));
    app.update(|cx| {
        window.update(cx, |shell, _, _| {
            let mut banner = crate::sidebar::AppUpdateBanner::read(&json!({
                "available":true, "latestVersion":"3.5.2", "releaseUrl":"https://github.com/Vitali115/Cadrega/releases/tag/v3.5.2"
            })).unwrap();
            banner.can_self_update = true;
            banner.verified = Some(verified.clone());
            banner.phase = crate::sidebar::UpdatePhase::ReadyToRestart;
            shell.sidebar.app_update = Some(banner);
        }).unwrap();
        let state = cx.global_mut::<State>();
        state.flush_only = false;
        state.sheet = Some(1);
        state.pending_update = Some(verified);
        stalled(window, ForceConsent { shown: vec![], seal_id: None, deadline: None }, None, cx);
        assert!(cx.global::<State>().pending_update.is_none());
    });
    app.simulate_prompt_answer(cadrega_i18n::t("common.cancel"));
    app.run_until_parked();
    app.update(|cx| {
        let state = cx.global::<State>();
        assert!(state.sheet.is_none() && state.pending_update.is_none() && !state.quit_queued);
        window.update(cx, |shell, _, _| {
            let update = shell.sidebar.app_update.as_ref().unwrap();
            assert!(update.verified.is_some() && update.phase == crate::sidebar::UpdatePhase::ReadyToRestart);
        }).unwrap();
    });
    app.quit();
}

#[test]
fn an_unconfirmed_tab_uses_cancel_for_return_and_escape() {
    use gpui::PromptButton;
    let actions = stalled_actions(true);
    assert!(matches!(&actions[3], PromptButton::DefaultCancel(label) if label.as_ref() == "Annulla"));
    assert_eq!(PromptButton::space_focus(&actions).unwrap().0, 1);
    assert!(matches!(&actions[2], PromptButton::Other(label) if label.as_ref() == crate::quit::FORCE_ACTION));
}

#[test]
fn forced_exit_has_no_keyboard_role() {
    use gpui::PromptButton;
    let answers = quit_actions();
    let (_, focused) = PromptButton::space_focus(&answers).unwrap();
    assert_ne!(focused.label().as_ref(), crate::quit::FORCE_ACTION);
    let [enter, space, discard, escape] = answers;
    assert!(matches!(enter, PromptButton::Default(_)));
    assert!(matches!(space, PromptButton::Focused(_)));
    assert!(matches!(escape, PromptButton::Cancel(_)));
    assert!(matches!(discard, PromptButton::Other(_)));
    assert_eq!(discard.label().as_ref(), crate::quit::FORCE_ACTION);
}

fn final_force_report(entries: &[crate::quit::Entry]) -> String {
    let (unknown, known): (Vec<_>, Vec<_>) = entries.iter().partition(|e|
        e.status == crate::quit::Status::Unconfirmed && e.generation != "chooser");
    let mut detail = String::from(cadrega_i18n::t("shell.quit.thisIsTheFinalReport"));
    if !known.is_empty() {
        detail.push_str(cadrega_i18n::t("shell.quit.changesAndSavesYoullLose"));
        for entry in known {
            detail.push_str(&format!("\n{}", entry.label()));
            if entry.status == crate::quit::Status::Dirty && let Some(page) = &entry.page_label {
                detail.push_str(&cadrega_i18n::tf("shell.quit.revision", &[("page", &(page).to_string()), ("revision", &(entry.revision).to_string())]));
            }
        }
    }
    detail.push_str(cadrega_i18n::t("shell.quit.editingCanResumeWhenThe"));
    if !unknown.is_empty() {
        detail.push_str(cadrega_i18n::t("shell.quit.tabsWhoseContentsCouldntBe"));
        for entry in unknown { detail.push_str(&format!("\n{}", entry.label())); }
        detail.push_str(cadrega_i18n::t("shell.quit.quittingAlsoDiscardsAnyChanges"));
    }
    detail
}

fn stalled(window: WindowHandle<Shell>, consent: ForceConsent,
    edits: Option<Vec<(crate::composer::ComposerTarget, u64)>>, cx: &mut App) {
    let sheet = cx.global::<State>().sheet;
    // A Collaudo in the background shows no sheet (collaudo.rs): it stays open as it is.
    if crate::collaudo::background() {
        cx.global_mut::<State>().sheet = None;
        if let Some(id) = sheet && let Some(helper) = cx.global::<State>().helper.clone() {
            helper.keep_open(id);
        }
        return eprintln!("quit: in the background no question is shown; the app stays open");
    }
    // AppKit has refused this attempt. Only Retry or Quit Anyway can re-arm
    // the update. Cancel, Open File, a dropped sheet or a signal leave it disarmed.
    let pending = cx.global_mut::<State>().pending_update.take();
    let files = crate::quit::descriptions(&consent.shown);
    let detail = if edits.is_some() {
        cadrega_i18n::t("shell.quit.theDraftSaveWasntConfirmed").to_owned()
    } else if consent.seal_id.is_some() {
        final_force_report(&consent.shown)
    } else if files == crate::quit::no_file_reply() { files.clone() }
        else if files.is_empty() { cadrega_i18n::t("shell.quit.theFileTabDidntConfirm").to_owned() }
        else { cadrega_i18n::tf("shell.quit.unsavedOrUnconfirmedChanges", &[("files", &(files).to_string())]) };
    eprintln!("quit: {detail}");
    let presented = window.update(cx, |_, w, cx| {
        let actions = if edits.is_some() {
            vec![gpui::PromptButton::DefaultCancel(cadrega_i18n::t("common.cancel").into()), gpui::PromptButton::new(cadrega_i18n::t("common.retry")),
                gpui::PromptButton::new(crate::quit::force_action())]
        } else { stalled_actions(files.is_empty() || consent.shown.iter().any(|e| e.status == crate::quit::Status::Unconfirmed)).to_vec() };
        let answer = w.prompt(gpui::PromptLevel::Warning, cadrega_i18n::t("shell.quit.cadregaDidntQuit"), Some(&detail), &actions, cx);
        cx.spawn(async move |_, cx| {
            let answer = answer.await;
            let _ = cx.update(|cx| {
                if cx.global::<State>().sheet != sheet { return; }
                let state = cx.global_mut::<State>();
                state.sheet = None;
                if !state.flush_only && matches!(answer, Ok(1 | 2)) { state.pending_update = pending; }
                if let Some(edits) = &edits {
                    if matches!(answer, Ok(2)) && let Some(helper) = &cx.global::<State>().helper {
                        helper.discard_revisions(edits);
                    }
                    if matches!(answer, Ok(1 | 2)) { request_quit(cx); }
                    return;
                }
                if !matches!(answer, Ok(2)) && let Some(id) = sheet &&
                    let Some(helper) = &cx.global::<State>().helper { helper.keep_open(id); }
                match answer {
                    Ok(2) => {
                        cx.global_mut::<State>().force = Some(consent);
                        request_quit(cx);
                    }
                    Ok(1) => request_quit(cx),
                    Ok(0) => {
                        let _ = window.update(cx, |shell, _, cx| reveal_quit_file(shell, &consent.shown, cx));
                        report_core_exit_after_quit_turn(cx);
                    }
                    _ => report_core_exit_after_quit_turn(cx),
                }
            });
        }).detach();
    });
    if presented.is_err() {
        cx.global_mut::<State>().flush_only = true;
        request_quit(cx);
    }
}

fn decision_mode(has_window: bool, flush: bool) -> crate::quit::Mode {
    if flush || !has_window { crate::quit::Mode::FlushOnly } else { crate::quit::Mode::Ordinary }
}

pub fn retain_helper(helper: std::sync::Arc<crate::helper::Helper>, cx: &mut App) {
    cx.global_mut::<State>().helper = Some(helper);
}

/// The window the app is about, once it is open.
pub fn adopt(window: WindowHandle<Shell>, cx: &mut App) {
    cx.global_mut::<State>().window = Some(window);
    let _ = window.update(cx, |shell, _, cx| retain_helper(shell.helper.clone(),cx));
    let _ = window.update(cx, |_, window, cx| window.on_window_should_close(cx, |_, cx| {
        if cx.global::<State>().quitting { return true; }
        person_quit(cx);
        false
    }));
}

fn set_menus(titles: &Titles, cx: &mut App) {
    cx.set_menus(menus(titles));
    // AppKit still needs the window list when the title is translated.
    // GPUI only registers the literal English title. Help is the final menu.
    unsafe {
        let app = ns_app();
        let bar: id = msg_send![app, mainMenu];
        let count: isize = msg_send![bar, numberOfItems];
        if count >= 2 {
            let item: id = msg_send![bar, itemAtIndex: count - 2];
            let windows: id = msg_send![item, submenu];
            let _: () = msg_send![app, setWindowsMenu: windows];
        }
        if count > 0 {
            let help: id = msg_send![bar, itemAtIndex: count - 1];
            let submenu: id = msg_send![help, submenu];
            let _: () = msg_send![app, setHelpMenu: submenu];
        }
    }
}

/// The menus' items, each with its menu, as AppKit holds them now.
fn each_item(mut f: impl FnMut(id, id)) {
    unsafe {
        let bar: id = msg_send![ns_app(), mainMenu];
        let menus: isize = msg_send![bar, numberOfItems];
        for m in 0..menus {
            let menu: id = msg_send![bar, itemAtIndex: m];
            let submenu: id = msg_send![menu, submenu];
            let count: isize = msg_send![submenu, numberOfItems];
            for i in 0..count {
                f(submenu, msg_send![submenu, itemAtIndex: i]);
            }
        }
    }
}

/// A menu item's key and its ⇧ ⌃ ⌥ ⌘ mask.
fn key_of(item: id) -> (String, usize) {
    unsafe {
        let mask: usize = msg_send![item, keyEquivalentModifierMask];
        (text(msg_send![item, keyEquivalent]), mask & (0xF << 17))
    }
}

/// The titles that follow the window's state, changed in place: GPUI's set_menus builds the
/// whole bar again, and keeps every action of every bar it built.
fn retitle(titles: &Titles) {
    let wanted = titles.by_key();
    each_item(|_, item| {
        let keys = key_of(item);
        if let Some((_, _, title)) = wanted.iter().find(|(key, mask, _)| keys.0 == *key && keys.1 == *mask) {
            if text(unsafe { msg_send![item, title] }) != *title {
                let title = string(title);
                let _: () = unsafe { msg_send![item, setTitle: title] };
            }
        }
    });
}

/// The window back, and in front: from the Dock (with no window shown, as when it is
/// minimized), from a second launch, from a hidden app.
pub fn show(cx: &mut App) {
    // Never while it quits: nothing comes forward on its way out (review A6).
    if cx.global::<State>().quitting {
        return;
    }
    // A Collaudo the person brings forward is theirs from now, and shows as an app (collaudo.rs).
    person_took_over(cx);
    let Some(window) = cx.global::<State>().window else { return };
    unsafe {
        let _: () = msg_send![ns_app(), unhide: nil];
    }
    let _ = window.update(cx, |_, window, _| {
        crate::platform::restore_window(window);
        window.activate_window();
        // A Collaudo whose window was left full screen opened windowed in the background (main.rs).
        if crate::collaudo::take_full_screen_later() {
            window.toggle_fullscreen();
        }
    });
    cx.activate(true);
}

/// The window's commands, on its root: there they are found from wherever the keyboard is
/// in the window, and the menus enable only those the window can do now. Each frame also
/// brings the menus' titles up to date.
pub fn on(shell: &Shell, root: Div, window: &Window, cx: &mut Context<Shell>) -> Div {
    let front = front_chat(shell);
    let tab = shell.front_tab();
    let panel = shell.panel_of(&shell.current);
    let arrangement = shell.model.as_ref().and_then(|m| m.sidebar.as_ref());
    let titles = Titles {
        sidebar_hidden: !shell.frame.sidebar_open,
        tabs: (panel.open, panel.full),
        chat: front.as_ref().map_or((false, false), |c| {
            arrangement.map_or((false, false), |a| (a.pinned.contains(&c.id), a.archived.contains(&c.id)))
        }),
        full_screen: window.is_fullscreen(),
    };
    let generation = cadrega_i18n::locale_gen();
    if cx.global::<State>().menu_locale != generation {
        set_menus(&titles, cx);
        let state = cx.global_mut::<State>();
        state.menu_locale = generation;
        state.titles = Some(titles);
    } else if cx.global::<State>().titles.as_ref() != Some(&titles) {
        retitle(&titles);
        cx.global_mut::<State>().titles = Some(titles);
    }
    let has_core = shell.model.is_some();
    // ⌘F and ⌘G are the window's only where there is a chat to search and the person is not in a
    // browser tab (find.rs `route`): else the key goes on to the page with the keyboard, and the
    // menu's items are dim.
    let (find, find_step) = shell.find_routes(window, cx);
    root.on_action(cx.listener(|shell, _: &Settings, _, cx| shell.open_settings(None, cx)))
        .when(find.is_some(), |root| root.on_action(cx.listener(|shell, _: &FindInChat, window, cx| shell.find_open(window, cx))))
        .when(find_step.is_some(), |root| {
            root.on_action(cx.listener(|shell, _: &FindNext, window, cx| shell.find_step(true, window, cx)))
                .on_action(cx.listener(|shell, _: &FindPrev, window, cx| shell.find_step(false, window, cx)))
        })
        .on_action(cx.listener(|shell, _: &NewChat, _, cx| {
            // As in Codex, a new chat from a chat without a project has none either.
            let projectless = front_chat(shell).is_some_and(|c| c.projectless);
            shell.sidebar_event(if projectless { Event::NewRecent } else { Event::NewChat(None) }, cx);
        }))
        .on_action(cx.listener(|shell, _: &NewProjectlessChat, _, cx| shell.sidebar_event(Event::NewRecent, cx)))
        .when_some(front.clone().filter(|c| c.bot.is_none()), |root, chat| root.on_action(cx.listener(move |shell, _: &NewSideChat, _, cx| side_chat(shell, &chat, cx))))
        .when(has_core, |root| root.on_action(cx.listener(|shell, _: &GoToFile, _, cx| go_to_file(shell, cx))))
        .when(shell.settings.is_some() || tab.is_some(), |root| {
            root.on_action(cx.listener(|shell, _: &CloseTab, _, cx| {
                // What is in front goes: Settings over the window, else the panel's tab.
                if !shell.dismiss_settings(cx) && let Some(tab) = shell.front_tab() {
                    shell.close_tabs(vec![tab], cx);
                }
            }))
        })
        .on_action(cx.listener(|_, _: &CloseWindow, _, cx| request_quit(cx)))
        .on_action(cx.listener(|shell, _: &MoveTabLeft, _, cx| shell.move_front_tab(-1, cx)))
        .on_action(cx.listener(|shell, _: &MoveTabRight, _, cx| shell.move_front_tab(1, cx)))
        .on_action(cx.listener(|shell, _: &Undo, window, _| edit(shell, window, "undo")))
        .on_action(cx.listener(|shell, _: &Redo, window, _| edit(shell, window, "redo")))
        // The native field takes these itself when it has the keyboard; here they are the page's.
        .on_action(cx.listener(|shell, _: &textfield::Cut, window, _| edit(shell, window, "cut")))
        .on_action(cx.listener(|shell, _: &textfield::Copy, window, _| edit(shell, window, "copy")))
        .on_action(cx.listener(|shell, _: &textfield::Paste, window, _| edit(shell, window, "paste")))
        .on_action(cx.listener(|shell, _: &textfield::SelectAll, window, _| edit(shell, window, "selectAll")))
        .when_some(front.filter(|c| c.bot.is_none()), |root, chat| {
            let (rename, pin, archive) = (chat.id.clone(), chat.id.clone(), chat.id);
            // In the chat's title, in its header, where that is drawn; else the dialog (header.rs).
            root.on_action(cx.listener(move |shell, _: &RenameChat, window, cx| shell.rename_chat(&rename, window, cx)))
            .on_action(cx.listener(move |shell, _: &PinChat, _, cx| {
                let pinned = shell.model.as_ref().and_then(|m| m.sidebar.as_ref()).is_some_and(|s| s.pinned.contains(&pin));
                shell.sidebar_event(Event::Arrange(SidebarOp::PinChat { id: pin.clone(), pinned: !pinned }), cx);
            }))
            .on_action(cx.listener(move |shell, _: &ArchiveChat, _, cx| {
                let archived = shell.model.as_ref().and_then(|m| m.sidebar.as_ref()).is_some_and(|s| s.archived.contains(&archive));
                shell.sidebar_event(Event::Arrange(SidebarOp::ArchiveChat { id: archive.clone(), archived: !archived }), cx);
                // Codex leaves an archived chat for a new one.
                if !archived {
                    shell.sidebar_event(Event::NewChat(None), cx);
                }
            }))
        })
        .on_action(cx.listener(|shell, _: &ToggleSidebar, _, cx| {
            let hidden = shell.frame.sidebar_open;
            crate::sidebar::arrange(shell, SidebarOp::SetHidden { hidden }, cx);
        }))
        .when(has_core, |root| {
            root.on_action(cx.listener(|shell, _: &ToggleTabs, window, cx| {
                // workspaceStore.toggle: a full view goes beside the chat, an open panel hides,
                // a hidden one shows (a new tab if it has none).
                // This Mac's workspace: a chat of this Mac's or a draft only (front.rs).
                use crate::remote_tab::Change;
                let front = shell.current.clone();
                // A paired chat's panel with no tab: its new tab is chosen, as its "+" offers.
                if shell.remote_offer_tab(&front, window, cx) { return; }
                let panel = shell.panel_of(&front);
                let change = if !panel.open { Change::Open } else if panel.full { Change::Side } else { Change::Fold };
                shell.apply_panel_op(&front,change,cx);
            }))
            .on_action(cx.listener(|shell, _: &ToggleFullView, window, cx| {
                let front = shell.current.clone();
                if shell.remote_offer_tab(&front, window, cx) { return; }
                let panel = shell.panel_of(&front);
                if let Some(owner) = front.local().filter(|_| panel.open && panel.full && shell.native_panel_owner(&front).is_none()) {
                    shell.apply(vec![json!({"type":"view.set","owner":owner,"view":"side","id":crate::header::new_id()})],cx);
                } else {
                    use crate::remote_tab::Change;
                    shell.apply_panel_op(&front,if panel.open && panel.full {Change::Side} else {Change::Full},cx);
                }
            }))
            .on_action(cx.listener(|shell, _: &Terminal, _, cx| show_tool(shell, "terminal", cx)))
            .on_action(cx.listener(|shell, _: &Device, _, cx| show_tool(shell, "device", cx)))
            .on_action(cx.listener(|shell, _: &Review, _, cx| show_tool(shell, "review", cx)))
        })
        .on_action(cx.listener(|shell, _: &Usage, _, cx| shell.toggle_usage(cx)))
        .on_action(cx.listener(|shell, _: &Search, _, cx| {
            if shell.overlay.as_ref().is_some_and(|o| o["kind"] == "search") {
                shell.overlay = None;
                cx.notify();
            } else {
                shell.sidebar_event(Event::Overlay(json!({ "kind": "search" })), cx);
            }
        }))
        .on_action(cx.listener(|shell, _: &Imagine, _, cx| shell.sidebar_event(Event::Imagine, cx)))
        // ⌥⌘A: Artefatti, or from it back to the new chat (App.tsx `toggleArtifacts`).
        .on_action(cx.listener(|shell, _: &Artifacts, _, cx| {
            let back = shell.sidebar.artifacts && shell.current == crate::front::Front::new_chat() && shell.settings.is_none();
            shell.sidebar_event(if back { Event::NewChat(None) } else { Event::Artifacts }, cx)
        }))
        .on_action(cx.listener(|shell, _: &ZoomIn, _, cx| zoom(shell, Some(crate::zoom::STEP), cx)))
        .on_action(cx.listener(|shell, _: &ZoomOut, _, cx| zoom(shell, Some(-crate::zoom::STEP), cx)))
        .on_action(cx.listener(|shell, _: &ActualSize, _, cx| zoom(shell, None, cx)))
        .on_action(cx.listener(|_, _: &ToggleFullScreen, window, _| window.toggle_fullscreen()))
        .on_action(cx.listener(|_, _: &Minimize, window, _| window.minimize_window()))
        .on_action(cx.listener(|_, _: &ZoomWindow, window, _| window.zoom_window()))
}

/// A key a page did not take (`shortcut`), as the window's bindings have it: true if one
/// is bound to it, which then runs as if pressed in the window.
pub fn forwarded(key: &str, meta: bool, shift: bool, alt: bool, ctrl: bool, cx: &mut App) -> bool {
    keystroke(key, meta, shift, alt, ctrl).is_some_and(|keystroke| run(keystroke, cx))
}

/// A keystroke as GPUI writes it (`cmd-shift-b`), run by the window's bindings (`--open`).
pub fn press(keys: &str, cx: &mut App) -> bool {
    Keystroke::parse(keys).is_ok_and(|keystroke| run(keystroke, cx))
}

fn run(keystroke: Keystroke, cx: &mut App) -> bool {
    let action = cx.key_bindings().borrow().bindings_for_input(&[keystroke], &[]).0.first().map(|b| b.action().boxed_clone());
    let Some(action) = action else { return false };
    // To the window, active or not (the key came from it), once the page's request is done
    // with: the window is not in use then.
    cx.defer(move |cx| match cx.global::<State>().window {
        Some(window) => _ = window.update(cx, |_, window, cx| window.dispatch_action(action, cx)),
        None => cx.dispatch_action(action.as_ref()),
    });
    true
}

/// A key as the page names it (protocol.ts, `shortcutKey`), as a keystroke GPUI binds.
fn keystroke(key: &str, meta: bool, shift: bool, alt: bool, ctrl: bool) -> Option<Keystroke> {
    let named = match key {
        "ArrowLeft" => "left",
        "ArrowRight" => "right",
        "ArrowUp" => "up",
        "ArrowDown" => "down",
        "Enter" => "enter",
        "Escape" => "escape",
        "Backspace" => "backspace",
        "Delete" => "delete",
        "Tab" => "tab",
        " " => "space",
        "Home" => "home",
        "End" => "end",
        "PageUp" => "pageup",
        "PageDown" => "pagedown",
        _ => "",
    };
    let key = if !named.is_empty() { named.to_string() } else { key.to_lowercase() };
    if key.is_empty() {
        return None;
    }
    let mut text = String::new();
    for (held, name) in [(ctrl, "ctrl-"), (alt, "alt-"), (shift, "shift-"), (meta, "cmd-")] {
        if held {
            text.push_str(name);
        }
    }
    text.push_str(&key);
    Keystroke::parse(&text).ok()
}

/// What a helper said, before the window hears it: a new helper starts at zoom 1, and is
/// told the app's once its first page is up.
pub fn heard(shell: &mut Shell, event: &crate::helper::Event, cx: &mut Context<Shell>) {
    match event {
        crate::helper::Event::Lost | crate::helper::Event::Message(FromHelper::Ready { .. }, _) => cx.global_mut::<State>().zoom_told = false,
        crate::helper::Event::Message(FromHelper::SurfaceReady { id }, _) if !cx.global::<State>().zoom_told && shell.surfaces.is_page(id) => {
            cx.global_mut::<State>().zoom_told = true;
            shell.helper.send(&ToHelper::Zoom { id: id.clone(), factor: crate::zoom::factor(shell.zoom) });
        }
        _ => {}
    }
}

/// View › Zoom In, Zoom Out (`by` a level), Actual Size (none): the whole window, its chrome
/// at its next frame (`Shell::render`, GPUI's zoom) and every page of the app, as Chromium
/// zooms the app's one page; Chromium keeps the level for the next launch (zoom.rs).
fn zoom(shell: &mut Shell, by: Option<f32>, cx: &mut Context<Shell>) {
    shell.zoom = crate::zoom::clamp(by.map_or(0., |by| shell.zoom + by));
    let factor = crate::zoom::factor(shell.zoom);
    let page = [format!("chat:{}", shell.current.text()), "overlay".into(), "settings".into()].into_iter().find(|id| shell.surfaces.is_page(id));
    match page {
        Some(id) => shell.helper.send(&ToHelper::Zoom { id, factor }),
        None => cx.global_mut::<State>().zoom_told = false,
    }
    // Its readout: the percentage, «Ripristina» away from 100 %, gone a moment later (find.rs).
    shell.zoom_bumped(cx);
    cx.notify();
}

/// The zoom's readout's «Ripristina»: View › Actual Size.
pub(crate) fn actual_size(shell: &mut Shell, cx: &mut Context<Shell>) {
    zoom(shell, None, cx);
}

/// An edit command for the page that has the keyboard; with the native field or nothing
/// having it, none.
pub(crate) fn edit(shell: &mut Shell, window: &Window, action: &'static str) {
    if !shell.surface_focus.is_focused(window) {
        return;
    }
    // Asked now, for this command (keyboard.rs).
    shell.settle_keyboard();
    if let Some(id) = shell.surfaces.focused.clone() {
        shell.helper.send(&ToHelper::Edit { id, action });
    }
}

/// The conversation in front, if a conversation is (not the new chat's page).
fn front_chat(shell: &Shell) -> Option<Conversation> {
    // A chat of this Mac's: the menus' commands are its core's.
    shell.model.as_ref().and_then(|m| m.state.conversation(shell.current.here_chat()?)).cloned()
}

/// ⌃` and ⌃⇧G: the chat's latest tab of a tool in front, a new one if it has none
/// (workspaceStore.showTool).
fn show_tool(shell: &mut Shell, tool: &str, cx: &mut Context<Shell>) {
    let Some(owner) = shell.current.local() else { return };
    let op = json!({ "type": "tool.show", "owner": owner, "tool": tool, "id": crate::header::new_id() });
    shell.apply(vec![op], cx);
}

/// The quit sheet's File button follows the document to its workspace tab. Its page
/// generation identifies a buffer for consent; the tab id is only a navigation hint.
/// Only from a paired Computer's chat, which has no File tool here: with a chat or a draft of
/// this Mac in front it is None, and the button does what it does on the main line
/// (`go_to_file`), the single-window switch on or off.
fn quit_file_destination(
    current: &crate::front::Front, order: &[crate::front::ChatKey],
    workspace: Option<&cadrega_core_client::WorkspaceState>, shown: &[crate::quit::Entry],
) -> Option<(crate::front::Front, Option<serde_json::Value>)> {
    use crate::front::Front;
    current.paired()?;
    let recent = || order.iter().find_map(|key| key.here_id());
    let fallback = || recent().and_then(Front::here).unwrap_or_else(Front::new_chat);
    let Some(doc) = workspace else { return Some((fallback(), None)) };
    let files = || doc.tabs.iter().filter(|t| t.kind == cadrega_core_client::TabKind::Files);
    let locate = |entry: &crate::quit::Entry| {
        if let Some(tab) = &entry.tab_id {
            return files().find(|t| &t.id == tab);
        }
        // A page outside a native tab can only identify its file. A duplicate
        // path does not identify which of the two editors made the report.
        let mut matches = files().filter(|t| t.file.as_ref().is_some_and(|f|
            f.cwd.as_ref().is_some_and(|cwd| std::path::Path::new(cwd).join(&f.path) == std::path::Path::new(&entry.path))));
        let tab = matches.next()?;
        matches.next().is_none().then_some(tab)
    };
    let tab = shown.iter().filter(|e| !e.closed && e.status != crate::quit::Status::Closed).find_map(locate)
        .or_else(|| shown.iter().find_map(locate));
    let Some(tab) = tab else { return Some((fallback(), None)) };
    // Legacy File tabs without an owner are restored into "new". A new-chat
    // panel is local, but has no conversation until its first message.
    let tab_owner = tab.owner.as_deref().and_then(Front::here);
    let owner = tab_owner.as_ref().and_then(Front::here_chat).or_else(recent)
        .or_else(|| tab_owner.as_ref().and_then(Front::local)).unwrap_or(cadrega_core_client::NEW_CHAT);
    let view = doc.layouts.as_ref().and_then(|layouts| layouts.get(owner)).map_or(cadrega_core_client::PanelView::Side, |l| l.view);
    let mut op = json!({"type":"tab.show", "owner":owner, "tabId":tab.id, "view":view});
    if tab.owner.as_deref() != Some(owner) && !tab.pinned.unwrap_or(false) {
        op["takeDraftFile"] = true.into();
    }
    Some((Front::here(owner).expect("local File tab destination"), Some(op)))
}

fn reveal_quit_file(shell: &mut Shell, shown: &[crate::quit::Entry], cx: &mut Context<Shell>) {
    let Some((front, op)) = quit_file_destination(&shell.current, &shell.order,
        shell.model.as_ref().and_then(|m| m.workspace.as_ref()), shown) else { return go_to_file(shell, cx) };
    // Finish the selection before sending tab.show: a delayed focus of a
    // pinned tab from the previous chat must not override this explicit choice.
    shell.pending = None;
    shell.switch = None;
    shell.dismiss_settings(cx);
    shell.overlay = None;
    shell.pano_dismiss(cx);
    if shell.current != front { shell.set_current(front, cx); }
    if let Some(op) = op { shell.apply(vec![op], cx); }
    else { go_to_file(shell, cx); }
    cx.notify();
}

#[cfg(test)]
mod quit_file_tests {
    use super::*;
    use crate::front::{ChatKey, Front};

    fn decide_from(front: &Front, owner: Option<&str>, pinned: bool) -> Option<(Front, Option<serde_json::Value>)> {
        let paired = Front::parse("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ/chat/owner").unwrap();
        let order = [paired.chat().unwrap().clone(), ChatKey::here("recent").unwrap(), ChatKey::here("owner").unwrap()];
        let doc = serde_json::from_value(json!({"tabs":[
            {"id":"other","owner":"recent","type":"files","file":{"cwd":"/work","path":"draft"}},
            {"id":"reported","owner":owner,"type":"files","pinned":pinned,"file":{"cwd":"/work","path":"draft"}}
        ],"layouts":{"owner":{"view":"full"}}})).unwrap();
        let entry = serde_json::from_value(json!({"owner":"session","generation":"page","revision":4,
            "path":"/work/draft","status":"dirty","tabId":"reported"})).unwrap();
        quit_file_destination(front, &order, Some(&doc), &[entry])
    }

    fn decide(owner: Option<&str>, pinned: bool) -> (Front, serde_json::Value) {
        let front = Front::parse("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ/chat/owner").unwrap();
        let (front, op) = decide_from(&front, owner, pinned).unwrap();
        (front, op.unwrap())
    }

    #[test]
    fn with_a_chat_of_this_mac_in_front_the_button_is_the_main_lines() {
        // The report's tab is followed only from a paired Computer's chat, which has no File
        // tool here; in front of this Mac's own chats and drafts the button does what it did
        // before the paired Computers came (go_to_file): no switch, no tab moved.
        for current in ["owner", "recent", "new", "new:2"] {
            for owner in [Some("owner"), Some("new"), None] {
                assert_eq!(decide_from(&Front::here(current).unwrap(), owner, false), None, "{current} in front, tab of {owner:?}");
            }
        }
    }

    #[test]
    fn the_quit_button_leaves_a_paired_front_for_the_exact_local_file_tab() {
        assert_eq!(decide(Some("owner"), false), (Front::here("owner").unwrap(),
            json!({"type":"tab.show","owner":"owner","tabId":"reported","view":"full"})));
    }

    #[test]
    fn a_file_without_a_conversation_owner_opens_in_the_first_local_chat_in_the_order() {
        for owner in [None, Some("new"), Some("new:2")] {
            let (front, op) = decide(owner, false);
            assert_eq!(front, Front::here("recent").unwrap());
            assert_eq!(op, json!({"type":"tab.show","owner":"recent","view":"side","tabId":"reported","takeDraftFile":true}));
        }
        assert_eq!(decide(None, true).1["takeDraftFile"], serde_json::Value::Null);
    }
}

/// ⌘P: the new tab in front becomes «Apri file», as in Codex; else the latest File tab
/// comes forward (App.tsx).
fn go_to_file(shell: &mut Shell, cx: &mut Context<Shell>) {
    let panel = shell.panel_of(&shell.current);
    let front = panel.active.as_ref().filter(|_| panel.open).and_then(|a| panel.tabs.iter().find(|t| &t.id == a));
    let new_tab = front.filter(|t| matches!(t.kind, cadrega_core_client::TabKind::Browser) && t.browser.as_ref().is_none_or(|b| b.tab_id.is_none()));
    let Some(owner) = shell.current.local() else { return };
    let mut op = json!({ "type": "tool.show", "owner": owner, "tool": "files", "id": crate::header::new_id() });
    if let Some(tab) = new_tab {
        op["type"] = "tool.open".into();
        op["tabId"] = tab.id.clone().into();
    }
    shell.apply(vec![op], cx);
}

/// ⌥⌘S, «Nuova chat laterale»: a new chat in the same folder with the same model, in a tab
/// beside this one (createSideChat in WorkspaceTools.tsx).
fn side_chat(shell: &mut Shell, chat: &Conversation, cx: &mut Context<Shell>) {
    let Some(client) = shell.model.as_ref().map(|m| m.client.clone()) else { return };
    let Some(owner) = shell.current.local().map(str::to_string) else { return };
    let chat = chat.clone();
    cx.spawn(async move |this, cx| {
        let created = client
            .call("conversation.create", json!({ "cwd": chat.cwd, "provider": chat.provider, "providerInstanceId": chat.provider_instance_id }))
            .await;
        let Some(id) = created.as_ref().ok().and_then(|c| c["id"].as_str()).map(str::to_string) else {
            return eprintln!("side chat: {:?}", created.err());
        };
        if !chat.model.is_empty() {
            let configured = client
                .call(
                    "conversation.configure",
                    json!({
                        "conversationId": id,
                        "provider": chat.provider,
                        "providerInstanceId": chat.provider_instance_id,
                        "model": chat.model,
                        "effort": chat.effort.clone().unwrap_or_default(),
                        "fast": chat.fast.unwrap_or(false),
                    }),
                )
                .await;
            if let Err(error) = configured {
                eprintln!("side chat: conversation.configure: {error}");
            }
        }
        let op = json!({ "type": "chat.open", "owner": owner, "conversationId": id, "title": cadrega_i18n::t("shell.header.sideChat"), "id": crate::header::new_id() });
        let _ = this.update(cx, |shell, cx| shell.apply(vec![op], cx));
    })
    .detach();
}

/// macOS's About panel: the name, the version and the icon from the bundle's Info.plist,
/// and outside a bundle the name and the crate's version.
fn about() {
    if crate::shield::enabled() {
        crate::shield::fail("refused system handoff (open the About panel)");
    }
    unsafe {
        let bundle: id = msg_send![class!(NSBundle), mainBundle];
        let version: id = msg_send![bundle, objectForInfoDictionaryKey: string("CFBundleShortVersionString")];
        let options: id = msg_send![class!(NSMutableDictionary), dictionary];
        let _: () = msg_send![options, setObject: string(name()) forKey: string("ApplicationName")];
        if version == nil {
            let _: () = msg_send![options, setObject: string(env!("CARGO_PKG_VERSION")) forKey: string("ApplicationVersion")];
        }
        // A log that could not be kept is said here, where the person looks (installation.rs).
        if let Some(problem) = crate::installation::log::problem() {
            let text: id = msg_send![class!(NSAttributedString), alloc];
            let text: id = msg_send![text, initWithString: string(&cadrega_i18n::tf("shell.header.logUnavailable", &[("problem", &(problem).to_string())]))];
            let text: id = msg_send![text, autorelease];
            let _: () = msg_send![options, setObject: text forKey: string("Credits")];
        }
        let app = ns_app();
        let _: () = msg_send![app, orderFrontStandardAboutPanelWithOptions: options];
        let _: () = msg_send![app, activateIgnoringOtherApps: YES];
    }
}

/// Has AppKit validate every menu as opening it would: from its run loop, outside GPUI's
/// tasks (`--menus`, for the checks).
pub fn validate_menus() {
    unsafe {
        let bar: id = msg_send![ns_app(), mainMenu];
        let menus: isize = msg_send![bar, numberOfItems];
        for m in 0..menus {
            let menu: id = msg_send![bar, itemAtIndex: m];
            let submenu: id = msg_send![menu, submenu];
            let _: () = msg_send![submenu, performSelector: sel!(update) withObject: nil afterDelay: 0.0f64];
        }
    }
}

/// The menu bar as AppKit has it, the items macOS adds included: each menu, then its items
/// with their keys, dimmed ones in brackets (`--menus`, for the checks). An app that is not
/// active has every item of its window dimmed: then the window says which it can do, as it
/// will to AppKit once the app is active.
pub fn describe_menus(window: &Window, cx: &mut App) -> String {
    let active: BOOL = unsafe { msg_send![ns_app(), isActive] };
    let mut out = format!("(enabled as {})\n", if active == YES { "AppKit validated them" } else { "the window has them: the app is not active" });
    let mut theirs = std::collections::HashMap::new();
    if active != YES {
        let titles = cx.global::<State>().titles.clone().unwrap_or_default();
        for menu in menus(&titles) {
            for item in menu.items {
                if let MenuItem::Action { name, action, .. } = item {
                    // The app's own commands are no window's: GPUI finds them among its global handlers.
                    let enabled = window.is_action_available(action.as_ref(), cx) || cx.is_action_available(action.as_ref());
                    theirs.insert(name.to_string(), enabled);
                }
            }
        }
    }
    let mut last = nil;
    each_item(|menu, item| unsafe {
        if menu != last {
            last = menu;
            out += &format!("{}\n", text(msg_send![menu, title]));
        }
        let separator: BOOL = msg_send![item, isSeparatorItem];
        if separator == YES {
            out += "  ---\n";
            return;
        }
        let (key, mask) = key_of(item);
        let mut keys = String::new();
        for (bit, glyph) in [(1 << 18, "⌃"), (1 << 19, "⌥"), (1 << 17, "⇧"), (1 << 20, "⌘")] {
            if !key.is_empty() && mask & bit != 0 {
                keys += glyph;
            }
        }
        // AppKit's function keys are private-use characters.
        keys += &match key.chars().next().map(u32::from) {
            Some(0xF700) => "↑".into(),
            Some(0xF701) => "↓".into(),
            Some(0xF702) => "←".into(),
            Some(0xF703) => "→".into(),
            _ => key.to_uppercase(),
        };
        let title = text(msg_send![item, title]);
        let enabled: BOOL = msg_send![item, isEnabled];
        let enabled = theirs.get(&title).copied().unwrap_or(enabled == YES);
        let title = if enabled { title } else { format!("[{title}]") };
        out += &format!("  {title}{}{keys}\n", if keys.is_empty() { "" } else { "  " });
    });
    out
}

fn string(s: &str) -> id {
    let s = std::ffi::CString::new(s).unwrap_or_default();
    unsafe { msg_send![class!(NSString), stringWithUTF8String: s.as_ptr()] }
}

fn text(string: id) -> String {
    if string == nil {
        return String::new();
    }
    let utf8: *const std::os::raw::c_char = unsafe { msg_send![string, UTF8String] };
    if utf8.is_null() { String::new() } else { unsafe { std::ffi::CStr::from_ptr(utf8) }.to_string_lossy().into_owned() }
}

fn ns_app() -> id {
    unsafe { msg_send![class!(NSApplication), sharedApplication] }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::Keymap;

    /// Locale is process-global. Keep GPUI's other tests in their default locale.
    #[test]
    fn native_language_switch() {
        use cadrega_i18n::{Locale, locale_gen, set_locale};
        use cadrega_sidebar::SidebarStatus;
        use crate::composer::layout::TraySpec;

        const CHILD: &str = "CADREGA_TEST_NATIVE_LANGUAGE";
        if std::env::var_os(CHILD).is_none() {
            let child = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "app::tests::native_language_switch"])
                .env(CHILD, "1")
                .output()
                .unwrap();
            let stdout = String::from_utf8_lossy(&child.stdout);
            assert!(child.status.success() && stdout.contains("1 passed"), "{stdout}{}", String::from_utf8_lossy(&child.stderr));
            return;
        }

        let titles = Titles::default();
        let tray = TraySpec::default();
        let generation = locale_gen();
        assert_eq!(titles.sidebar(), "Nascondi barra laterale");
        assert!(set_locale(Locale::En));
        assert_eq!(locale_gen(), generation + 1);
        assert_eq!(titles.sidebar(), "Hide Sidebar");
        assert_eq!(titles.pin(), "Pin Chat");
        assert_eq!(menus(&titles)[2].name.as_ref(), "Edit");
        assert_eq!(SidebarStatus::Attention.label(), "Needs input");
        assert_eq!(tray.project_label(), "Choose project");
        assert_eq!(cadrega_sidebar::weekday_short(1), "Mon");
        assert_eq!(cadrega_i18n::t("shell.composer.local"), "Local");
        assert_eq!(cadrega_i18n::t_plural("shell.sidebar.chats", 1, &[]), "1 chat");
        assert_eq!(cadrega_i18n::t_plural("shell.sidebar.chats", 3, &[]), "3 chats");
        assert_eq!(crate::composer::labels::effort_text("medium"), "Medium");
        assert!(set_locale(Locale::It));
        assert_eq!(menus(&titles)[2].name.as_ref(), "Modifica");
        assert_eq!(SidebarStatus::Attention.label(), "Richiede input");
        assert_eq!(tray.project_label(), "Scegli progetto");
        assert_eq!(cadrega_sidebar::weekday_short(1), "lun");
        assert_eq!(cadrega_i18n::t("shell.composer.local"), "Locale");
        assert_eq!(cadrega_i18n::t_plural("shell.sidebar.chats", 3, &[]), "3 chat");
        assert_eq!(titles.pin(), "Fissa chat");
    }

    /// What a page's `shortcut` request runs: the bound action's name.
    fn runs(keymap: &Keymap, key: &str, meta: bool, shift: bool, alt: bool, ctrl: bool) -> Option<&'static str> {
        let keystroke = keystroke(key, meta, shift, alt, ctrl)?;
        keymap.bindings_for_input(&[keystroke], &[]).0.first().map(|b| b.action().name())
    }

    #[test]
    fn a_pages_keys_reach_the_windows_bindings() {
        let keymap = Keymap::new(bindings());
        // App.tsx's global keys, as protocol.ts's shortcutKey names them.
        assert_eq!(runs(&keymap, "n", true, false, false, false), Some("app::NewChat"));
        assert_eq!(runs(&keymap, "n", true, false, true, false), Some("app::NewProjectlessChat"));
        assert_eq!(runs(&keymap, "b", true, false, false, false), Some("app::ToggleSidebar"));
        assert_eq!(runs(&keymap, "b", true, true, false, false), Some("app::ToggleTabs"));
        assert_eq!(runs(&keymap, "f", true, true, false, false), Some("app::ToggleFullView"));
        assert_eq!(runs(&keymap, "k", true, false, false, false), Some("app::Search"));
        assert_eq!(runs(&keymap, "i", true, false, false, false), Some("app::Imagine"));
        assert_eq!(runs(&keymap, "a", true, false, true, false), Some("app::Artifacts"));
        assert_eq!(runs(&keymap, "p", true, false, false, false), Some("app::GoToFile"));
        assert_eq!(runs(&keymap, ",", true, false, false, false), Some("app::Settings"));
        assert_eq!(runs(&keymap, "s", true, false, true, false), Some("app::NewSideChat"));
        assert_eq!(runs(&keymap, "`", false, false, false, true), Some("app::Terminal"));
        assert_eq!(runs(&keymap, "g", false, true, false, true), Some("app::Review"));
        assert_eq!(runs(&keymap, "r", true, false, true, false), Some("app::RenameChat"));
        assert_eq!(runs(&keymap, "a", true, true, false, false), Some("app::ArchiveChat"));
        assert_eq!(runs(&keymap, "ArrowRight", true, false, false, true), Some("cadrega::Next"));
        assert_eq!(runs(&keymap, "-", true, false, false, false), Some("app::ZoomOut"));
        assert_eq!(runs(&keymap, "=", true, true, false, false), Some("app::ZoomIn"));
        // The search in the chat, from the composer's page as from anywhere (find.rs): ⌘F, ⌘G and
        // ⇧⌘G come back from a page that left them and run the same actions; ⇧⌘F and ⌃⌘F are
        // still the view's and the window's.
        assert_eq!(runs(&keymap, "f", true, false, false, false), Some("app::FindInChat"));
        assert_eq!(runs(&keymap, "g", true, false, false, false), Some("app::FindNext"));
        assert_eq!(runs(&keymap, "g", true, true, false, false), Some("app::FindPrev"));
        assert_eq!(runs(&keymap, "f", true, true, false, false), Some("app::ToggleFullView"));
        assert_eq!(runs(&keymap, "f", true, false, false, true), Some("app::ToggleFullScreen"));
        assert_eq!(runs(&keymap, "g", false, true, false, true), Some("app::Review"));
        // ⇧Return is the one before only inside the pill: from a page it is the page's own.
        assert_eq!(runs(&keymap, "Enter", false, true, false, false), None);
        // ⌃O is the chat page's own, and Escape alone the Panoramica's.
        assert_eq!(runs(&keymap, "o", false, false, false, true), None);
        assert_eq!(runs(&keymap, "Escape", false, false, false, false), None);
    }

    #[test]
    fn every_key_is_bound_once() {
        let bindings = bindings();
        for (i, a) in bindings.iter().enumerate() {
            for b in &bindings[i + 1..] {
                assert!(
                    a.keystrokes() != b.keystrokes() || a.predicate() != b.predicate(),
                    "{:?} bound twice: {} and {}",
                    a.keystrokes(),
                    a.action().name(),
                    b.action().name()
                );
            }
        }
    }

    #[test]
    fn every_menu_item_has_a_binding_or_needs_none() {
        // Menu actions intentionally available without a keyboard shortcut.
        let keyless = ["app::About", "app::CheckForUpdates", "app::ShowAll", "app::CloseWindow", "app::ZoomWindow", "app::BringAllToFront", "app::Device"];
        let keymap = Keymap::new(bindings());
        fn actions(items: &[MenuItem], out: &mut Vec<Box<dyn Action>>) {
            for item in items {
                match item {
                    MenuItem::Action { action, .. } => out.push(action.boxed_clone()),
                    MenuItem::Submenu(menu) => actions(&menu.items, out),
                    _ => {}
                }
            }
        }
        let mut all = Vec::new();
        for menu in menus(&Titles::default()) {
            actions(&menu.items, &mut all);
        }
        for action in all {
            let bound = keymap.bindings_for_action(action.as_ref()).next().is_some();
            assert!(bound || keyless.contains(&action.name()), "{} has no key", action.name());
        }
    }
}


#[test]
fn core_exit_waits_until_the_quit_is_resolved() {
    let exit = Some((Some(1), false));
    let mut open = State { core_exit: exit, ..State::default() };
    assert_eq!(open.take_core_exit(false), exit);
    assert_eq!(open.take_core_exit(false), None, "report only once");

    let mut cancelled = State { core_exit: exit, quit_queued: true, ..State::default() };
    assert_eq!(cancelled.take_core_exit(false), None);
    cancelled.quit_queued = false;
    cancelled.attempt = Some((1, crate::quit::Mode::Ordinary));
    assert_eq!(cancelled.take_core_exit(false), None);
    cancelled.attempt = None;
    cancelled.sheet = Some(1);
    assert_eq!(cancelled.take_core_exit(false), None);
    cancelled.sheet = None;
    assert_eq!(cancelled.take_core_exit(false), exit, "Annulla restores the original diagnosis");

    let mut refused = State { core_exit: Some((None, false)), attempt: Some((2, crate::quit::Mode::Ordinary)), ..State::default() };
    assert_eq!(refused.take_core_exit(false), None);
    refused.attempt = None;
    assert_eq!(refused.take_core_exit(false), Some((None, false)));

    let mut closing = State { core_exit: exit, attempt: Some((3, crate::quit::Mode::Ordinary)), ..State::default() };
    assert_eq!(closing.take_core_exit(false), None);
    closing.quitting = true;
    assert_eq!(closing.take_core_exit(false), None);
    assert_eq!(closing.core_exit, None);

    let mut signaled = State { core_exit: exit, ..State::default() };
    assert_eq!(signaled.take_core_exit(true), None, "signal delivered before the UI handles it");
    assert_eq!(signaled.core_exit, None);
}

#[test]
fn quitting_the_startup_window_with_only_its_inert_helper_is_immediate() {
    use crate::helper::Helper;
    use std::sync::Arc;
    let mut state = State::default();
    assert!(state.started_helper().is_none());
    // adopt retains the window's placeholder while the environment is loading.
    let (placeholder, _) = Helper::none();
    state.helper = Some(Arc::new(placeholder));
    assert!(state.started_helper().is_none());

    // Once started, a helper remains subject to preflight even after EOF.
    let (helper, peer) = Helper::piped();
    let started = Arc::new(helper);
    state.helper = Some(started.clone());
    drop(peer);
    started.quit_reports().disconnect(0);
    let active = state.started_helper().expect("a disconnected helper must still be asked");
    assert!(Arc::ptr_eq(&active, &started));
    let deadline = crate::quit::Deadline { end:std::time::Instant::now() + std::time::Duration::from_millis(4_550) };
    active.force_deadline(Some(deadline));
    let (id, waiter) = active.preflight(crate::quit::Mode::Ordinary);
    let outcome = futures::executor::block_on(waiter).unwrap();
    assert_eq!(outcome, crate::quit::Outcome::Stalled(vec![crate::quit::NO_FILE_REPLY.into()]));
    assert!(!active.quit_reports().can_reply(id,crate::quit::Mode::Ordinary,deadline));
}

#[test]
fn no_prompt_window_flushes_and_names_an_unresponsive_page_inside_the_deadline() {
    use crate::quit::{begin, Deadline, Mode, Outcome, Reports, State as Receipt};
    use std::time::{Duration, Instant};
    const MARK: &str = "CADREGA_TEST_NO_PROMPT_WINDOW";
    const NAME: &str = "/fixture/no-window.txt";
    if std::env::var_os(MARK).is_none() {
        let run = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "app::no_prompt_window_flushes_and_names_an_unresponsive_page_inside_the_deadline", "--nocapture"])
            .env(MARK, "1").output().unwrap();
        assert!(run.status.success());
        assert!(String::from_utf8_lossy(&run.stderr).contains(NAME));
        return;
    }
    let mode = decision_mode(false, false);
    assert_eq!(mode, Mode::FlushOnly);
    let start = Instant::now();
    let deadline = Deadline {end:start + Duration::from_millis(4650)};
    let (_, done) = begin(mode, deadline, &Reports::default(), |_, _, reply| {
        reply.send((Receipt::Pending, vec![NAME.into()]), false);
    });
    assert_eq!(futures::executor::block_on(done).unwrap(), Outcome::Allow);
    assert!(start.elapsed() < Duration::from_secs(1));
}
