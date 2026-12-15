//! The `CADREGA_*` switches the checks and the logs turn on, read once. `std::env::var`
//! takes the process's environment lock and walks it: not something for every frame, and
//! the frame asked several of them each time. They are read at the first ask; a check that
//! sets one does so before the window opens (access/check.rs).
use std::sync::OnceLock;

fn read(cell: &'static OnceLock<Option<String>>, name: &str) -> Option<&'static str> {
    cell.get_or_init(|| std::env::var(name).ok()).as_deref()
}

macro_rules! switch {
    ($(#[$doc:meta])* $fn:ident, $name:literal) => {
        $(#[$doc])*
        pub fn $fn() -> Option<&'static str> {
            static CELL: OnceLock<Option<String>> = OnceLock::new();
            read(&CELL, $name)
        }
    };
}

switch!(
    /// The native timeline in place of the page's.
    native_timeline,
    "CADREGA_NATIVE_TIMELINE"
);
switch!(eager_helper, "CADREGA_EAGER_HELPER");
switch!(helper_idle_ms, "CADREGA_HELPER_IDLE_MS");
switch!(native_composer, "CADREGA_NATIVE_COMPOSER");
switch!(
    /// `1`: every window-wide layer is the overlay page's, ⌘K, the viewer and the dialogs
    /// too, as before the shell drew them (overlay/mod.rs `Shell::native_overlay`).
    web_overlay,
    "CADREGA_WEB_OVERLAY"
);
switch!(
    /// `1`: the window's island of notices is its page's (`/?surface=notch`), as before the shell
    /// drew it (notch/mod.rs `web`). Otherwise that page is opened only for a realtime voice.
    web_notch,
    "CADREGA_WEB_NOTCH"
);
switch!(
    /// The deck of the agents' pages is the shell's (pip/) unless this is `0`: it asks the helper
    /// for the cards, their pictures and the pointer on its socket (`pip.native`), and the helper
    /// makes no Electron window for the deck (the pill still draws its own). `0`: the fallback, the
    /// helper's Electron window draws the deck, as before (pip/mod.rs `enabled`).
    native_pip,
    "CADREGA_NATIVE_PIP"
);
static FOCUS_AFTER_CHOICE: OnceLock<Option<String>> = OnceLock::new();

/// A repository run can override this switch in its environment. A Collaudo sets the
/// same switch at launch from its own installation, including when opened in Finder.
pub fn focus_after_choice() -> Option<&'static str> {
    read(&FOCUS_AFTER_CHOICE, "CADREGA_FOCUS_AFTER_CHOICE")
}

pub fn start_collaudo_focus(root: &std::path::Path) {
    FOCUS_AFTER_CHOICE.get_or_init(|| crate::collaudo::focus_preference(root).map(str::to_owned));
}
switch!(
    /// The typing check's lines (scripts/shell/superfici-check.mjs `typing`): every letter the
    /// script types, and where the shell's text input sent it (`typed: …`), so a letter lost
    /// with no notice fails a check of its own.
    check_typed,
    "CADREGA_CHECK_TYPED"
);
switch!(
    /// The shell's own log (themes, surfaces, the helper).
    shell_debug,
    "CADREGA_SHELL_DEBUG"
);
switch!(
    /// `0`: the surfaces' net only watches and traces, and never acts (surface_watch.rs), for a
    /// check that sets the shell with it against the shell without it.
    surface_net,
    "CADREGA_SURFACE_NET"
);
switch!(
    /// The timeline's islands, as they are opened, placed and let go.
    island_log,
    "CADREGA_ISLAND_LOG"
);
switch!(
    /// How many islands stay live at most.
    island_limit,
    "CADREGA_ISLAND_LIMIT"
);
switch!(
    /// The timeline's frames, step by step.
    timeline_debug,
    "CADREGA_TIMELINE_DEBUG"
);
switch!(
    /// A check is running the shell (what it reads back).
    shell_check,
    "CADREGA_SHELL_CHECK"
);
switch!(
    /// The pages drawn as a picture, at this scale.
    shell_picture,
    "CADREGA_SHELL_PICTURE"
);
switch!(
    /// `1` the timeline's elements are made whatever the readers, `0` never.
    accessibility,
    "CADREGA_SHELL_ACCESSIBILITY"
);
switch!(
    /// How long before the window rests (ms; 0 never).
    rest_ms,
    "CADREGA_SHELL_REST_MS"
);
switch!(
    /// The sidebar lists every chat, however many.
    sidebar_all,
    "CADREGA_SIDEBAR_ALL"
);
switch!(
    /// The sidebar's rows record where each of their parts is drawn, beside the row itself
    /// (`chat:<id>#lead`, `#title`, `#pr`…, sidebar/mod.rs `probe`), for the sidebar scene's
    /// measures (scripts/shell/sidebar-scene.mjs, the input script's `geometry`). Off, a row
    /// builds nothing more than it draws.
    sidebar_geometry,
    "CADREGA_SIDEBAR_GEOMETRY"
);
switch!(
    /// `1`: the shell moves as macOS's Reduce Motion asks (motion.rs `reduced`), whatever the
    /// Mac's own setting, so a check sees that motion without touching the person's preferences.
    reduce_motion,
    "CADREGA_REDUCE_MOTION"
);
switch!(
    /// What a switch between chats costs the timeline: the chat in front, its pages read, its
    /// first rows, its layout (`walk …` lines, ms since start).
    walk_log,
    "CADREGA_WALK_LOG"
);

/// Milliseconds since the first ask, for the logs' lines.
pub fn since_start() -> f64 {
    static START: OnceLock<std::time::Instant> = OnceLock::new();
    START.get_or_init(std::time::Instant::now).elapsed().as_secs_f64() * 1000.
}
