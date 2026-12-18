//! Where the shell runs from, decided once (docs/shell.md, "The app bundle"), its command
//! line, and its log.
//!
//! From inside an app bundle (`X.app/Contents/MacOS/<exe>`, the bundle's `Info.plist`, one
//! helper app in `Contents/Helpers` with its executable), the shell takes that bundle's
//! helper, its core and its own folders, whatever the environment says. From anywhere else
//! (a repository, an installed version's folder) it takes what `CADREGA_ROOT`,
//! `CADREGA_ELECTRON` and the folders' variables name, as it always has.
//!
//! From a bundle no path ever comes from the environment, nor any other `CADREGA_*` variable
//! but those its own `LSEnvironment` declares (`PACKAGED`). An app opened by `open` gets the
//! caller's environment, and a shell inside a running Cadrega carries that Cadrega's: none of
//! it counts.
//!
//! The command line is read once (`Layout::arguments`): what the shell takes, what its helper
//! is given. From a bundle the helper is given nothing from outside, and the shell takes two
//! doors only. `--computer <key>`: a window on another Computer (core.rs `open_door` judges the
//! key). `--bundle-check`, alone: a check. It means headless, in a private folder the app makes
//! for itself (`private`: 0700, under the system's temporary folder of this user, never a path
//! from outside), whose `home` is its children's HOME and holds its data and its helper's
//! profile, named as any start names them; the mock Keychain; no provider asked anything; it
//! says `shell: ready` on its standard output and ends when its standard input ends; the folder
//! goes at exit, and one a crashed check left goes at the next check.
//!
//! Cadrega's own processes (the shell's helper and core) never start with someone else's
//! bootstrap options (`BOOTSTRAP`: every `NODE_*`, `ELECTRON_*`, `DYLD_*`, OpenSSL's
//! configuration and trust files): from a bundle they are taken out of the shell's environment
//! first, and `own_child` keeps them out of a child's. The person's environment is data the
//! core holds and applies only to the person's processes (env.rs).
//!
//! Every reader asks `layout()`. scripts/shell/bundle-shell.test.mjs checks that every
//! `CADREGA_*` name the shell, the helper and the core read is on one of the lists here, and
//! that the bootstrap list is the core's (packages/shared/src/bootstrap-env.ts).
//!
//! This file uses only std (and a few C calls), so a check can build it alone.
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;

/// The names the packaged app keeps its own under, each in this one place: changing one is
/// its line here (and `the_app_never_meets_other_folders` says whether the new one is safe).
/// Library folders go by the bundle's identifier: the plain names are taken by older
/// Cadregas (`Application Support/cadrega` and `cadrega-2`, compared without regard to case,
/// as macOS's disks compare them).
pub mod names {
    /// `~/Library/Application Support/<DATA>`: the app's data, its Bots' folders in `bots`.
    pub const DATA: &str = "app.cadrega.desktop";
    /// `~/Documents/<CHATS>`: the chats' folders (`~/Documents/Cadrega` is an older one's).
    pub const CHATS: &str = "Cadrega Chat";
    /// `~/Library/Logs/<LOGS>/cadrega.log`: what the app prints, opened by macOS.
    pub const LOGS: &str = "app.cadrega.desktop";
    /// A repository's run: `~/Library/Application Support/<DEVELOPER_DATA>`, as Electron had it.
    pub const DEVELOPER_DATA: &str = "Cadrega 3";
}

/// The argument that asks for a check: nothing inherits an argument by accident.
pub const CHECK_ARGUMENT: &str = "--bundle-check";

/// The door to a window on another Computer (core.rs `open_door`, docs/connect.md): one argument,
/// the same from a repository and from a bundle.
pub const COMPUTER_ARGUMENT: &str = "--computer";

/// The logger a window on another Computer starts (window_log.rs): its own executable with this word
/// and the window's key; it derives every path itself (computer_hold.rs `open_window`).
pub const WINDOW_LOG_ARGUMENT: &str = "--window-log";

/// What a check gives its helper: the mock Keychain, so no item of the person's is read or made.
pub const CHECK_HELPER: &[&str] = &["--use-mock-keychain"];

/// What a bundle takes from the environment, each for its reason. Nothing else named `CADREGA_*`.
pub const PACKAGED: &[(&str, &str)] = &[
    ("CADREGA_NATIVE_COMPOSER", "use the native composer when the bundle enables it"),
    ("CADREGA_NATIVE_TIMELINE", "the bundle's own LSEnvironment declares it: the native timeline, as the owner's launcher runs the app"),
    ("CADREGA_DEMO", "the bundle's own LSEnvironment declares it: the demo provider beside the real ones, as the owner's launcher (a public build drops it)"),
];

/// What names another installation: never a bundle's.
#[allow(dead_code)] // the lists' documentation: the tests read them (and scripts/shell/bundle-shell.test.mjs)
pub const INSTALLATION: &[&str] = &["CADREGA_ROOT", "CADREGA_ELECTRON", "CADREGA_NODE"];

/// What a Cadrega sets for the processes it starts (the shell for its core and helper, the
/// core for its agents' commands and servers): its links and sockets, its servers' addresses
/// and tokens, the marks by which it knows its processes, the person's startup options it
/// carries for them. A bundle sets its own; another's never counts. A name ending in `_` is a
/// prefix.
#[allow(dead_code)] // the lists' documentation: the tests read them (and scripts/shell/bundle-shell.test.mjs)
pub const SET_FOR_CHILDREN: &[&str] = &[
    "CADREGA_DESKTOP_LINK",
    "CADREGA_DESKTOP_LINK_WAIT_MS",
    "CADREGA_DESKTOP_BROWSER",
    "CADREGA_SHELL_SOCKET",
    "CADREGA_SHELL_HELPER_SHIELD",
    // The shell's own executable, for the helper's «Apri» (a window on another Computer).
    "CADREGA_SHELL_EXE",
    // A Collaudo's helper started in the background (collaudo.rs, apps/desktop/background.ts).
    "CADREGA_HELPER_BACKGROUND",
    "CADREGA_INSTALLED_PROOF",
    // A window's folder by its identity (<dev>:<ino>), which the shell tells its own helper; one
    // given from outside never counts (computer_hold.rs, apps/desktop/main.ts).
    "CADREGA_WINDOW_FOLDER_ID",
    // The helper of another Computer's pages inside this window (P1a, helper.rs `Watch`): no pill,
    // no deck, its pages' fields confirmed alone (apps/desktop/shell-host.ts `fieldOnly`, main.ts).
    "CADREGA_SECOND_HELPER",
    // The key that Computer's page keeps its drafts under, the same for the app's life while the
    // door's secret is new at each start (computer_helpers.rs `Kept::drafts`, main.ts).
    "CADREGA_DRAFTS_KEY",
    // That helper's own profile folder by its identity (<dev>:<ino>), apart from the «Apri»
    // window's (computer_hold.rs `in_window_profile`, main.ts `holdInWindowProfile`).
    "CADREGA_PROFILE_FOLDER_ID",
    "CADREGA_WINDOW_LOG_FD",
    "CADREGA_PROCESS_OWNER",
    "CADREGA_PROCESS_SOURCE",
    "CADREGA_TERMINAL_ID",
    "CADREGA_HISTORY_",
    "CADREGA_HISTORY_URL",
    "CADREGA_HISTORY_TOKEN",
    "CADREGA_SYSTEM_LOCALES",
    "CADREGA_TURN_TOKEN",
    "CADREGA_ORCHESTRA_TOKEN",
    "CADREGA_COMPUTERS_TOKEN",
    "CADREGA_DEVICES_TOKEN",
    "CADREGA_CANVAS_TOKEN",
    "CADREGA_BROWSER_TOKEN",
    "CADREGA_BOTS_TOKEN",
    "CADREGA_WALLET_TOKEN",
    "CADREGA_PULL_REQUESTS_TOKEN",
    "CADREGA_IMPORT_TOKEN",
    // The descriptor the person's environment comes to the core on (env.rs, `private_channel`).
    "CADREGA_PERSON_ENVIRONMENT_FD",
    // Off for a check's core, which asks no provider anything (core.rs); in a repository's run
    // the core reads them from its own environment, as before.
    "CADREGA_USAGE",
    "CADREGA_PULL_REQUESTS",
    "CADREGA_PROVIDER_VERSIONS",
];

/// Honoured in a repository's run only: the folders, tools' paths, and every diagnostic or test
/// override (the window's check switches among them). From a bundle none counts, under a check
/// or not. A name ending in `_` is a prefix.
#[allow(dead_code)] // the lists' documentation: the tests read them (and scripts/shell/bundle-shell.test.mjs)
pub const REPOSITORY_ONLY: &[&str] = &[
    // Override the release channel and the running version for local update checks.
    "CADREGA_APP_VERSION",
    "CADREGA_UPDATE_URL",
    "CADREGA_UPDATE_CHECK",
    "CADREGA_BRIDGE_TRACE",
    "CADREGA_ORCHESTRA_REMOTE",
    "CADREGA_WEB_OVERLAY",
    "CADREGA_WEB_NOTCH",
    "CADREGA_NATIVE_PIP",
    "CADREGA_PILL",
    "CADREGA_WINDOW_FRAME",
    // Connect (docs/connect.md): a window on another Computer, a core that outlives its window,
    // and a test's stand-in for a window logger that never answers.
    "CADREGA_COMPUTER",
    "CADREGA_CONNECT_EMBEDDED",
    "CADREGA_CORE_RESIDENT",
    "CADREGA_TEST_WINDOW_LOG",
    // A core that says another wire integer, for a paired Mac's «versione diversa»
    // (scripts/connect/guscio-check.mjs).
    "CADREGA_TEST_WIRE",
    "CADREGA_TEST_COMPOSER_MATRIX",
    "CADREGA_TEST_PANO_SIDE_COMPOSER",
    "CADREGA_TEST_PANO_STREAMS",
    "CADREGA_TEST_PANO_CROSS",
    // Relay override for the standalone Connect CLI.
    "CADREGA_RELAY_URL",
    // Folders.
    "CADREGA_DATA_DIR",
    "CADREGA_BOTS_DIR",
    "CADREGA_CHATS_DIR",
    "CADREGA_WORKSPACE",
    "CADREGA_ACCOUNTS_DIR",
    "CADREGA_CLAUDE_ACCOUNTS_DIR",
    "CADREGA_ANTIGRAVITY_DIR",
    "CADREGA_ANTIGRAVITY_PROFILE_DIR",
    "CADREGA_DOWNLOADS_DIR",
    // Tools the app would otherwise find on the PATH or carry itself.
    "CADREGA_CODEX_BINARY",
    "CADREGA_GROK_BINARY",
    "CADREGA_META_BINARY",
    "CADREGA_CLAUDE_BINARY",
    "CADREGA_GH_BINARY",
    "CADREGA_ANTIGRAVITY_BINARY",
    "CADREGA_OPENCODE_BINARY",
    // Mistral Vibe's `vibe-acp`, and whatever else its adapter reads under its prefix.
    "CADREGA_MISTRAL_BINARY",
    "CADREGA_MISTRAL_",
    "CADREGA_HISTORY_BIN",
    "CADREGA_ANTIGRAVITY_",
    "CADREGA_ANTIGRAVITY_AUTH_METHOD",
    "CADREGA_ANTIGRAVITY_AUTH_URL_FILE",
    "CADREGA_ANTIGRAVITY_BROWSER",
    "CADREGA_OPENCODE_DISABLE_MODELS_FETCH",
    "CADREGA_OPENCODE_PURE",
    "CADREGA_SEMANTIC_EP",
    // Features a check turns off or fakes.
    "CADREGA_USAGE_RATES",
    "CADREGA_PORT",
    "CADREGA_IMPORT",
    "CADREGA_IMPORT_STEP_BYTES",
    "CADREGA_IMAGINE_FAKE",
    "CADREGA_WALLET_NO_BROWSER",
    "CADREGA_WALLET_CLIENT_METADATA_URL",
    "CADREGA_WALLET_CALLBACK_PORT",
    "CADREGA_BROWSER_PROVIDER",
    "CADREGA_BROWSER_FIXTURE",
    "CADREGA_BROWSER_ERROR_WORDS",
    "CADREGA_BROWSER_SMOKE_DATA",
    "CADREGA_CANVAS_SMOKE_DATA",
    "CADREGA_NATIVE_SMOKE",
    "CADREGA_REPLAY",
    "CADREGA_WIDGET_REPLAY",
    "CADREGA_WIDGET_ENTER",
    "CADREGA_FROZEN_RUNS",
    "CADREGA_MAX_RUNS",
    "CADREGA_THEMES",
    "CADREGA_DARK_PRO",
    "CADREGA_ZOOM",
    "CADREGA_FONT_SMOOTHING",
    "CADREGA_TIMELINE_FONTS",
    "CADREGA_EAGER_HELPER",
    "CADREGA_HELPER_IDLE_MS",
    "CADREGA_NOTCH_SCENE",
    "CADREGA_PANO_AT",
    "CADREGA_FLOATING_AT",
    "CADREGA_EDGE_AT",
    // The automatic cursor after a choice (switches.rs `focus_after_choice`): `0` turns it off in
    // a repository's run. A Collaudo takes it from its own installation's preference, never from
    // the environment (collaudo.rs `focus_preference`, main.rs `start_collaudo_focus`).
    "CADREGA_FOCUS_AFTER_CHOICE",
    // The shell under a repository's checks.
    "CADREGA_SHELL_CORE_FILE",
    "CADREGA_SHELL_SHIELD",
    "CADREGA_CHECK_",
    "CADREGA_BENCH_",
    "CADREGA_CHECK_IMAGE",
    "CADREGA_CHECK_DATA",
    "CADREGA_CHECK_CORE",
    "CADREGA_SHELL_SHIELD_CONTROL",
    // The cold start's splash asked for by a check, a moment of it held, and the window filmed
    // from its first frame (splash.rs).
    "CADREGA_SHELL_SPLASH",
    "CADREGA_SHELL_SPLASH_AT",
    "CADREGA_SHELL_SPLASH_FILM",
    "CADREGA_SHELL_SPLASH_STILL",
    "CADREGA_SHELL_QUIET",
    "CADREGA_SHELL_SIZE",
    "CADREGA_LOGIN_SHELL",
    "CADREGA_SHELL_CHECK",
    "CADREGA_SHELL_EVAL",
    "CADREGA_SHELL_DEBUG",
    "CADREGA_SHELL_ACTIVATE",
    "CADREGA_SHELL_ACCESSIBILITY",
    "CADREGA_SHELL_PICTURE",
    "CADREGA_SHELL_REST_MS",
    "CADREGA_SHELL_SEEN",
    "CADREGA_SURFACE_NET",
    "CADREGA_SIDEBAR_ALL",
    "CADREGA_SIDEBAR_GEOMETRY",
    "CADREGA_REDUCE_MOTION",
    "CADREGA_ISLAND_LIMIT",
    "CADREGA_KEEP_TILES",
    "CADREGA_JOURNAL_FOLD",
    "CADREGA_VISUAL_STILLS",
    "CADREGA_MARK_STILL",
    "CADREGA_PROBE_FRAMES",
    "CADREGA_BENCH_ALPHA",
    "CADREGA_BENCH_UP",
    "CADREGA_BENCH_VISIBLE",
    "CADREGA_CHECK_TYPED",
    "CADREGA_CHECK_HANG",
    "CADREGA_CHECK_STUCK",
    "CADREGA_CHECK_UNTAKEN",
    "CADREGA_CHECK_FILES",
    // Logs and traces.
    "CADREGA_ISLAND_LOG",
    "CADREGA_DECK_LOG",
    "CADREGA_LIST_LOG",
    "CADREGA_WALK_LOG",
    "CADREGA_MARK_LOG",
    "CADREGA_FRAME_LOG",
    "CADREGA_PICTURE_LOG",
    "CADREGA_TIMELINE_DEBUG",
    "CADREGA_STREAM_DEBUG",
    "CADREGA_CANVAS_TRACE",
    "CADREGA_TIMELINE_COSTS",
    "CADREGA_SIDEBAR_TIMES",
    "CADREGA_MOTION_SLOW",
    "CADREGA_MOTION_DUMP",
    "CADREGA_FACES_DUMP",
];

/// What changes the code a Node or Electron process loads, or how it trusts, at its start
/// (a prefix ends in `_`): never inherited by Cadrega's own processes from a bundle. Every
/// `NODE_*` (NODE_OPTIONS, NODE_PATH, NODE_EXTRA_CA_CERTS, NODE_TLS_REJECT_UNAUTHORIZED,
/// NODE_REDIRECT_WARNINGS…: Node reads them at its start, and Cadrega needs none from outside),
/// every `ELECTRON_*` and `DYLD_*`, and OpenSSL's configuration and trust files. The same list
/// is packages/shared/src/bootstrap-env.ts's (a test compares them).
pub const BOOTSTRAP: &[&str] = &[
    "NODE_",
    "ELECTRON_",
    "DYLD_",
    "OPENSSL_CONF",
    "OPENSSL_MODULES",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
];

/// Whether a name is on a list (a list's entry ending in `_` is a prefix).
fn listed(list: &[&str], name: &str) -> bool {
    list.iter().any(|entry| *entry == name || (entry.ends_with('_') && name.starts_with(entry)))
}

/// Whether a variable changes what a Node or Electron process loads at its start.
pub fn bootstrap(name: &str) -> bool {
    listed(BOOTSTRAP, name)
}

#[derive(Clone, Debug, PartialEq)]
pub enum Kind {
    /// Run from inside this app bundle (`X.app`).
    Bundle { app: PathBuf },
    /// Run from a repository or a version's folder.
    Repository,
}

/// Runtime for the shell's JavaScript services. The GUI helper always uses Layout::electron.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NodeRuntime {
    Electron(PathBuf),
    Node(PathBuf),
}

impl NodeRuntime {
    /// Repository launches may name an absolute executable via CADREGA_NODE. An empty,
    /// relative, missing or non-executable path falls back to the installation's Electron.
    fn repository(node: Option<PathBuf>, electron: &Path) -> Self {
        if let Some(path) = node {
            if path.is_absolute() && executable_file(&path) {
                return Self::Node(path);
            }
            eprintln!("shell: CADREGA_NODE must name an absolute executable file, using Electron");
        }
        Self::Electron(electron.to_owned())
    }

    /// Apply the installation's bootstrap policy first, then set the mode for this child.
    pub fn command(&self) -> Command {
        let mut command = match self {
            Self::Node(path) | Self::Electron(path) => Command::new(path),
        };
        own_child(&mut command);
        // Keep Core and Connect's young generation small. Electron as Node can
        // ignore NODE_OPTIONS, and repository launches keep their own options.
        command.arg("--max-semi-space-size=8");
        match self {
            Self::Electron(_) => command.env("ELECTRON_RUN_AS_NODE", "1"),
            Self::Node(_) => command.env_remove("ELECTRON_RUN_AS_NODE"),
        };
        configure_compile_cache(&mut command, layout(), std::env::var_os("NODE_COMPILE_CACHE").as_deref());
        command
    }
}

/// Plain version tag from `<app>/versione.json` (`"versione": "..."`) without pulling in serde,
/// so installation.rs still builds alone with rustc.
fn app_version(app: &Path) -> Option<String> {
    let text = std::fs::read_to_string(app.join("versione.json")).ok()?;
    let after_key = text.split_once("\"versione\"")?.1;
    let after_colon = after_key.trim_start().strip_prefix(':')?.trim_start();
    let rest = after_colon.strip_prefix('"')?;
    let end = rest.find('"')?;
    let value = &rest[..end];
    let plain = !value.is_empty()
        && value.len() <= 96
        && !value.starts_with('.')
        && value.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-+".contains(&b));
    plain.then(|| value.to_owned())
}

/// Per-version V8 bytecode cache folder inside the shell's data folder
/// (`<data>/cache/node-compile/<version>`), so core.mjs and its workers reuse compiled bytecode
/// across launches without mixing caches across releases.
pub fn node_compile_cache_dir(layout: &Layout) -> PathBuf {
    let version = app_version(&layout.app)
        .or_else(|| option_env!("CARGO_PKG_VERSION").map(str::to_owned))
        .unwrap_or_else(|| "dev".to_owned());
    layout.data.join("cache").join("node-compile").join(version)
}

/// Enables Node/Electron's V8 bytecode cache for Cadrega's own Node services (`core.mjs`,
/// workers, Connect broker). Skipped under `--bundle-check` (ephemeral check folder, strict
/// child-env allow-list) and whenever a repository launch already sets `NODE_COMPILE_CACHE`.
fn configure_compile_cache(command: &mut Command, layout: &Layout, inherited: Option<&std::ffi::OsStr>) {
    if layout.check {
        return;
    }
    if !layout.packaged() && inherited.is_some() {
        return;
    }
    command.env("NODE_COMPILE_CACHE", node_compile_cache_dir(layout));
}

fn executable_file(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        // access follows symlinks, as process creation does.
        CString::new(path.as_os_str().as_bytes())
            .is_ok_and(|name| unsafe { libc::access(name.as_ptr(), libc::X_OK) == 0 })
    }
    #[cfg(not(unix))]
    {
        path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Layout {
    pub kind: Kind,
    /// Electron's executable: the bundle's helper, or the repository's Electron.
    pub electron: PathBuf,
    pub runtime: NodeRuntime,
    /// The app Electron runs: its `package.json`, `dist` and `node_modules`.
    pub app: PathBuf,
    /// The data folder.
    pub data: PathBuf,
    /// The folders the shell names for the core (a bundle's Bots' and chats'); a repository
    /// names none, and the core's defaults stand.
    pub folders: Vec<(&'static str, PathBuf)>,
    /// A bundle under `--bundle-check`.
    pub check: bool,
    /// A check's own folder (`private`): its data, its children's HOME, its chats' folder.
    pub private: Option<PathBuf>,
    /// A Cadrega Collaudo's installation (`collaudo`): its data and its home are inside it.
    pub collaudo: Option<PathBuf>,
    /// The `CADREGA_*` variables a bundle keeps.
    pub kept: Vec<(String, OsString)>,
    /// The variables found that did not count, and the arguments that were not taken.
    pub dropped: Vec<String>,
    /// From a bundle, the bootstrap variables found, kept for the person's processes (env.rs).
    pub person: Vec<(String, OsString)>,
    /// The home folder: the person's, or a check's own in its folder.
    pub home: PathBuf,
}

/// The command line, read once (main.rs): what the shell takes (its own options, as a
/// repository's run has them), what its helper is given on Electron's command line, and what
/// was refused.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Arguments {
    pub shell: Vec<String>,
    pub helper: Vec<String>,
    pub refused: Vec<String>,
}

impl Layout {
    pub fn packaged(&self) -> bool {
        matches!(self.kind, Kind::Bundle { .. })
    }

    /// Whether a variable of the login shell's may reach the shell's children: from a
    /// bundle, none named `CADREGA_*` (what counts was decided at start).
    pub fn passes(&self, name: &str) -> bool {
        !self.packaged() || !name.starts_with("CADREGA_")
    }

    /// The command line read once. From a repository, as always: the shell's own before the
    /// first `--`, the helper's after it. From a bundle, two doors and nothing else, from
    /// anywhere on the line; the helper is given nothing from outside:
    /// - `--bundle-check`, alone: the shell runs headless, its helper is given the mock Keychain.
    /// - `--computer <key>`: a window on another Computer. The word after it is taken whatever it
    ///   is, and judged by the door alone (core.rs `open_door`), which ends the process with its
    ///   reason when it is no key or no pairing: one rule, never a second copy here that could let
    ///   a refused key go on as this Mac's own app. Not under a check.
    /// - `--window-log <key>`, first on the line: the logger such a window starts (window_log.rs).
    ///
    /// Neither is judged here: Connect's gate (core.rs `connect_request`) decided the line before
    /// this reads it, and is the one judge of a key.
    ///
    /// A Cadrega Collaudo (`collaudo`) also takes `--collaudo-background` (the scripts' start: no
    /// focus taken), never a check, and its helper is always given the mock Keychain: nothing of
    /// it is kept in, or asked of, the person's Keychain.
    pub fn arguments(&self, raw: Vec<String>) -> Arguments {
        if !self.packaged() {
            let mut shell = raw;
            let helper = match shell.iter().position(|a| a == "--") {
                Some(at) => shell.split_off(at)[1..].to_vec(),
                None => Vec::new(),
            };
            return Arguments { shell, helper, refused: Vec::new() };
        }
        let mut taken = Arguments::default();
        if self.collaudo.is_some() {
            taken.helper.extend(CHECK_HELPER.iter().map(|s| s.to_string()));
        }
        // Read by main from the raw line (`collaudo::background`); taken here once, so it is not refused.
        let mut background = false;
        let mut words = raw.into_iter();
        while let Some(word) = words.next() {
            if word == collaudo::BACKGROUND && self.collaudo.is_some() && !background {
                background = true;
            } else if word == CHECK_ARGUMENT && self.check && !taken.shell.iter().any(|w| w == "--headless") {
                taken.shell.push("--headless".into());
                taken.helper.extend(CHECK_HELPER.iter().map(|s| s.to_string()));
            } else if word == COMPUTER_ARGUMENT && !self.check && !taken.shell.iter().any(|w| w == COMPUTER_ARGUMENT) {
                taken.shell.push(word);
                taken.shell.extend(words.next());
            } else if word == WINDOW_LOG_ARGUMENT && !self.check && taken.shell.is_empty() {
                // The logger's line is this word and its key (core.rs `connect_request` judges both).
                taken.shell.push(word);
                taken.shell.extend(words.next());
            } else {
                taken.refused.push(word);
            }
        }
        taken
    }

    /// A check's layout in its own folder: its home is the folder's `home`, and from it the data,
    /// the Bots' and chats' folders, as a bundle's start derives them from any home (so a check
    /// shows those very names, in a place of its own).
    pub fn with_private(mut self, folder: PathBuf) -> Layout {
        let home = folder.join("home");
        (self.data, self.folders) = bundle_folders(&home);
        self.home = home;
        self.private = Some(folder);
        self
    }

    /// The line the log starts with.
    pub fn describe(&self) -> String {
        let mut line = match &self.kind {
            Kind::Bundle { app } => format!("bundle {}", app.display()),
            Kind::Repository => format!("repository {}", self.app.display()),
        };
        line += &format!("; data {}", self.data.display());
        if let Some(folder) = &self.private {
            line += &format!("; check ({CHECK_ARGUMENT}) in {}", folder.display());
        }
        if let Some(root) = &self.collaudo {
            line += &format!("; Cadrega Collaudo in {}", root.display());
        }
        if !self.dropped.is_empty() {
            line += &format!("; not counted: {}", self.dropped.join(" "));
        }
        line
    }
}

/// The bundle an executable is in, its structure verified: `X.app/Contents/MacOS/<exe>`, the
/// bundle's `Contents/Info.plist`, and one app in `Contents/Helpers` with its `Info.plist` and
/// an executable named as it is. Returns the bundle and its helper app.
pub fn bundle_of(executable: &Path) -> Option<(PathBuf, PathBuf)> {
    let macos = executable.parent()?;
    let contents = macos.parent()?;
    let app = contents.parent()?;
    if macos.file_name()? != "MacOS" || contents.file_name()? != "Contents" || app.extension()? != "app" || !contents.join("Info.plist").is_file() {
        return None;
    }
    let helpers: Vec<PathBuf> = std::fs::read_dir(contents.join("Helpers"))
        .ok()?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|e| e == "app"))
        .collect();
    let [helper] = helpers.as_slice() else { return None };
    let executable = helper.join("Contents/MacOS").join(helper.file_stem()?);
    (helper.join("Contents/Info.plist").is_file() && executable.is_file()).then(|| (app.to_path_buf(), helper.clone()))
}

/// A bundle's data folder and the folders it names for the core, for a home folder.
fn bundle_folders(home: &Path) -> (PathBuf, Vec<(&'static str, PathBuf)>) {
    let data = home.join("Library/Application Support").join(names::DATA);
    let folders = vec![("CADREGA_BOTS_DIR", data.join("bots")), ("CADREGA_CHATS_DIR", home.join("Documents").join(names::CHATS))];
    (data, folders)
}

/// The layout for an executable, a home folder, an environment (`var` reads a variable, `names`
/// lists the environment's) and the command line's arguments, apart from the process's state.
pub fn decide(executable: &Path, home: &Path, var: &dyn Fn(&str) -> Option<OsString>, names: &[String], args: &[String]) -> Layout {
    let executable = std::fs::canonicalize(executable).unwrap_or_else(|_| executable.to_path_buf());
    let set = |name: &str| var(name).filter(|value| !value.is_empty()).map(PathBuf::from);
    if let Some((app, helper)) = bundle_of(&executable) {
        // A bundle's line has no `--`: the helper is given nothing from outside.
        let check = args.iter().any(|a| a == CHECK_ARGUMENT);
        let packaged: Vec<&str> = PACKAGED.iter().map(|(n, _)| *n).collect();
        let mut kept = Vec::new();
        let mut dropped = Vec::new();
        let mut person = Vec::new();
        let mut ours: Vec<&String> = names.iter().collect();
        ours.sort();
        ours.dedup();
        for name in ours {
            let Some(value) = var(name) else { continue };
            if bootstrap(name) {
                // Cadrega's own processes start without it; the person's get it back (not a
                // check's: it has no person's environment at all).
                if !check {
                    person.push((name.clone(), value));
                }
                dropped.push(name.clone());
            } else if packaged.contains(&name.as_str()) {
                kept.push((name.clone(), value));
            } else if check {
                // A check keeps nothing of what it was started with: its environment is its own
                // (`CHECK_ENVIRONMENT`), every provider's place inside its folder.
                dropped.push(name.clone());
            } else if name.starts_with("CADREGA_") {
                dropped.push(name.clone());
            }
        }
        let (data, folders) = bundle_folders(home);
        let electron = helper.join("Contents/MacOS").join(helper.file_stem().unwrap_or_default());
        return Layout {
            kind: Kind::Bundle { app },
            runtime: NodeRuntime::Electron(electron.clone()),
            electron,
            app: helper.join("Contents/Resources/app"),
            data,
            folders,
            check,
            private: None,
            collaudo: None,
            kept,
            dropped,
            person,
            home: home.to_path_buf(),
        };
    }
    // A repository (or a version's folder): what is named, as always; an empty name is none.
    let root = set("CADREGA_ROOT").unwrap_or_else(|| PathBuf::from("../.."));
    let root = std::fs::canonicalize(&root).unwrap_or(root);
    let electron = set("CADREGA_ELECTRON").unwrap_or_else(|| root.join("node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"));
    let data = match set("CADREGA_DATA_DIR") {
        Some(dir) => std::path::absolute(&dir).unwrap_or(dir),
        None => home.join("Library/Application Support").join(names::DEVELOPER_DATA),
    };
    Layout {
        kind: Kind::Repository,
        runtime: NodeRuntime::repository(set("CADREGA_NODE"), &electron),
        electron,
        app: root,
        data,
        folders: Vec::new(),
        check: false,
        private: None,
        collaudo: None,
        kept: Vec::new(),
        dropped: Vec::new(),
        person: Vec::new(),
        home: home.to_path_buf(),
    }
}

/// Cadrega Collaudo (docs/collaudo.md): a second installation of the same app on each Mac, which
/// the conductor installs, opens and closes by itself (scripts/collaudo), and which shares nothing
/// with the person's app but the code.
///
/// The bundle says it is one: the marker in its own `Contents/Resources` (sealed by its signature),
/// or its name. Then, and only then, it runs from its own installation, under the account's home as
/// the system's user record says it (never `$HOME`): `~/Library/Application Support/Cadrega
/// Collaudo`, the bundle at `versions/<version>/Cadrega Collaudo.app`. Its data is the installation's
/// `data` (its Bots' and chats' folders inside), its home the installation's `home`: every process it
/// starts is given that home (`COLLAUDO_ENVIRONMENT`), so the providers' homes, its log and its
/// Connect identity are all inside the installation.
///
/// A Collaudo bundle anywhere else, or an installation that is not as its installer makes it (a
/// folder missing, a link, someone else's, open to others, a marker gone), ends at once with the
/// reason (78): it never falls through to the folders a bundle derives from its home, which under
/// the person's home are the person's app's (`names::DATA`).
pub mod collaudo {
    use std::os::unix::fs::MetadataExt;
    use std::path::{Path, PathBuf};

    /// The bundle's name, as the installer lays it out.
    pub const APP: &str = "Cadrega Collaudo.app";
    /// A file in the bundle's `Contents/Resources` and at the installation's root, holding this line.
    pub const MARKER: &str = "cadrega-collaudo-v1";
    /// The installation, under the account's home.
    pub const ROOT: &str = "Library/Application Support/Cadrega Collaudo";
    /// Opened by the scripts (`open -g … --args --collaudo-background`): it takes no focus, never
    /// activates, and the scripts may ask it to quit.
    pub const BACKGROUND: &str = "--collaudo-background";
    /// `--collaudo-control status|quit`, first on the line: asks the running Collaudo, and ends.
    pub const CONTROL: &str = "--collaudo-control";
    /// Where its chats start (its core's default folder): beside `data`, never inside it. A window
    /// on another Mac never reaches the data folder (packages/core/src/server.ts `remoteReserved`,
    /// folder-rule.ts), so a default folder in it could not take a chat from another Mac's launcher;
    /// here it is a working folder as the app's own is. Installations made before keep their chats
    /// in `data/workspace` (`WORK`), where they stay.
    pub const WORKSPACE: &str = "workspace";
    /// What the installer makes (scripts/collaudo/machine.sh `init`), verified at every start: a real
    /// folder (never a link), this user's, closed to everyone else, at its own real path. The
    /// providers' homes are among them, so that none is a link to the person's.
    pub const FOLDERS: &[&str] = &[
        "",
        "versions",
        "data",
        WORKSPACE,
        "home",
        "home/Library",
        "home/Library/Logs",
        "home/.cadrega",
        "home/.claude",
        "home/.codex",
        "home/.grok",
        "home/.gemini",
        "home/.local",
        "home/.local/bin",
        "home/Downloads",
    ];
    /// Folders its core makes when first needed (the Bots', the chats'): absent, or a real folder of
    /// this user's at its own path, never a link (to the person's chats, say).
    pub const MADE_LATER: &[&str] = &["data/bots", "data/chats"];
    /// The bundle's identifier, as bundle.mjs --collaudo writes it in its Info.plist.
    pub const ID: &str = "app.cadrega.desktop.collaudo";
    /// The person's app's places, under the account's home: no folder of a Collaudo may be one,
    /// hold one or lie inside one (`apart`). With `/Applications/Cadrega 3.app`, the mini's app.
    pub const PERSON: &[&str] = &[
        "Library/Application Support/Cadrega Nativa (prova)",
        "Library/Application Support/Cadrega Nativa (sviluppo)",
        "Library/Application Support/app.cadrega.desktop",
        "Library/Application Support/Cadrega 3",
        "Library/Logs/app.cadrega.desktop",
        "Documents/Cadrega Chat",
        "Documents/Cadrega-3/.cadrega",
        ".cadrega",
        ".claude",
        ".claude.json",
        ".codex",
        ".grok",
        ".gemini",
        ".vibe",
    ];
    pub const PERSON_APP: &str = "/Applications/Cadrega 3.app";

    unsafe extern "C" {
        fn geteuid() -> u32;
    }

    /// Whether the bundle at `app` says it is a Collaudo: its name (in any case), its marker, or its
    /// identifier anywhere in its Info.plist.
    pub fn tagged(app: &Path) -> bool {
        app.file_name().is_some_and(|name| name.to_string_lossy().eq_ignore_ascii_case(APP))
            || std::fs::symlink_metadata(app.join("Contents/Resources").join(MARKER)).is_ok()
            || std::fs::read(app.join("Contents/Info.plist")).is_ok_and(|plist| plist.windows(ID.len()).any(|bytes| bytes == ID.as_bytes()))
    }

    /// The bundles an executable stands in by its shape alone (`X.app/Contents/MacOS/<exe>`), whole or
    /// not: by its real path, and by the path it was started from (a link, or a path that no longer
    /// resolves: a version moved away while it starts). A Collaudo is recognised by either.
    pub fn bundle_dirs(executable: &Path) -> Vec<PathBuf> {
        let shape = |executable: &Path| -> Option<PathBuf> {
            let macos = executable.parent()?;
            let contents = macos.parent()?;
            let app = contents.parent()?;
            (macos.file_name()? == "MacOS" && contents.file_name()? == "Contents").then(|| app.to_path_buf())
        };
        let mut found: Vec<PathBuf> = std::fs::canonicalize(executable).ok().as_deref().and_then(shape).into_iter().collect();
        found.extend(shape(executable).filter(|app| !found.contains(app)));
        found
    }

    /// The account's home as the system's user record says it: never `$HOME`, which whoever starts
    /// the app may set.
    pub fn account_home() -> Option<PathBuf> {
        #[cfg(target_os = "macos")]
        {
            use std::os::unix::ffi::OsStrExt;
            // SAFETY: getpwuid returns this user's record or null; its directory is read at once.
            let dir = unsafe {
                let record = libc::getpwuid(libc::geteuid());
                if record.is_null() || (*record).pw_dir.is_null() {
                    return None;
                }
                std::ffi::CStr::from_ptr((*record).pw_dir).to_bytes().to_vec()
            };
            let dir = PathBuf::from(std::ffi::OsStr::from_bytes(&dir));
            std::fs::canonicalize(&dir).ok().filter(|real| *real == dir && dir.is_absolute())
        }
        #[cfg(not(target_os = "macos"))]
        None
    }

    /// A folder as the installer makes it: a real folder at its own real path (no link on the way),
    /// this user's, with no permission for anyone else.
    fn private_folder(folder: &Path) -> Result<(), String> {
        let info = std::fs::symlink_metadata(folder).map_err(|error| format!("{}: {error}", folder.display()))?;
        // SAFETY: geteuid only reads.
        let ours = info.uid() == unsafe { geteuid() };
        if !info.is_dir() || !ours || info.mode() & 0o077 != 0 || std::fs::canonicalize(folder).ok().as_deref() != Some(folder) {
            return Err(format!("{} is not a private folder of this user at its own path", folder.display()));
        }
        Ok(())
    }

    /// A small regular file of this user's, never a link, holding exactly `MARKER`.
    fn marker_at(file: &Path) -> Result<(), String> {
        let info = std::fs::symlink_metadata(file).map_err(|error| format!("{}: {error}", file.display()))?;
        // SAFETY: geteuid only reads.
        if !info.is_file() || info.uid() != unsafe { geteuid() } || info.len() > 64 || std::fs::read_to_string(file).ok().as_deref() != Some(&format!("{MARKER}\n")) {
            return Err(format!("{} is not the Collaudo's marker", file.display()));
        }
        Ok(())
    }

    /// Whether `folder` is none of the person's app's places, holds none and lies in none (compared
    /// as macOS's disks compare names, without regard to case).
    pub fn apart(folder: &Path, account: &Path) -> bool {
        let lower = |path: &Path| path.to_string_lossy().to_lowercase();
        let folder = lower(folder);
        PERSON.iter().map(|place| lower(&account.join(place))).chain([PERSON_APP.to_lowercase()]).all(|place| {
            folder != place && !folder.starts_with(&format!("{place}/")) && !place.starts_with(&format!("{folder}/"))
        })
    }

    /// The installation a Collaudo bundle at `app` may run from, for the account's home `account`;
    /// or why it may not.
    pub fn admit(app: &Path, account: &Path) -> Result<PathBuf, String> {
        let root = account.join(ROOT);
        let real = std::fs::canonicalize(app).map_err(|error| format!("{}: {error}", app.display()))?;
        let version = real.parent().and_then(Path::file_name).and_then(|name| name.to_str()).unwrap_or_default();
        let plain = !version.is_empty() && version.len() <= 96 && !version.starts_with('.') && version.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b));
        if real.file_name().is_none_or(|name| name != APP) || !plain || real.parent().and_then(Path::parent) != Some(root.join("versions").as_path()) {
            return Err(format!("it runs only as {}/versions/<version>/{APP}, not from {}", root.display(), real.display()));
        }
        marker_at(&real.join("Contents/Resources").join(MARKER))?;
        for folder in FOLDERS {
            private_folder(&if folder.is_empty() { root.clone() } else { root.join(folder) })?;
        }
        marker_at(&root.join(MARKER))?;
        for folder in MADE_LATER {
            let folder = root.join(folder);
            if let Ok(info) = std::fs::symlink_metadata(&folder)
                // SAFETY: geteuid only reads.
                && (!info.is_dir() || info.uid() != unsafe { geteuid() } || std::fs::canonicalize(&folder).ok().as_deref() != Some(folder.as_path()))
            {
                return Err(format!("{} is not a folder of this user's at its own path", folder.display()));
            }
        }
        // Claude's file beside its folder, when it is there: never a link, hard or not, to the person's.
        let claude = root.join("home/.claude.json");
        if let Ok(info) = std::fs::symlink_metadata(&claude)
            // SAFETY: geteuid only reads.
            && (!info.is_file() || info.uid() != unsafe { geteuid() } || info.nlink() != 1)
        {
            return Err(format!("{} is not a file of this user's alone", claude.display()));
        }
        for folder in [root.clone(), root.join("data"), root.join("home")] {
            if !apart(&folder, account) {
                return Err(format!("{} touches a folder of the person's app", folder.display()));
            }
        }
        unlinked(&root)?;
        Ok(root)
    }

    /// How much of the Collaudo's state a start reads at most (`unlinked`): far more than it holds
    /// (a few hundred entries after a night of use, some thousands with a browser's caches). Past it,
    /// it does not start, and says so (`stato` shows the reason): never a verification cut short.
    const MOST: usize = 500_000;

    /// The agents' working folders in `data`: the chats' folders, the Bots', and the workspace of
    /// the installations made before `WORKSPACE` moved out of `data` (their chats stay there). Links
    /// and second names there are their work (a pnpm store's hard links, node_modules/.bin, a venv, a
    /// local clone): never read. Everything else of `data` is the Collaudo's own state, read whole,
    /// what exists now and whatever a later version adds (review B5, the conductor's decision).
    /// `WORKSPACE`, outside `data`, is never read either.
    ///
    /// `data/device-tools` (Dispositivo's toolchain) is NOT work: it also holds mutable state
    /// (`state`, `screenshots`, `agent-device/hosts/local.json` with its daemon token), so it is
    /// read whole like the rest of `data`, but for one kind of link: `DEVICE_TOOLS`, `device_tool_bin`.
    pub const WORK: &[&str] = &["data/chats", "data/workspace", "data/bots"];

    /// Dispositivo's on-demand toolchain (packages/core/src/device/DeviceToolchain.ts): npm packages
    /// unpacked under `<data>/device-tools/<package>/<version>/node_modules/`, beside its state.
    pub const DEVICE_TOOLS: &str = "data/device-tools";

    /// Folders of `DEVICE_TOOLS` that are state, never a package's: no link in them is ever excused.
    const DEVICE_TOOLS_STATE: &[&str] = &["state", "screenshots"];

    /// An npm package name's part (`ws`, `expo-device-hub`, or a scope's `@fastify`).
    fn npm_name_part(part: &str, scope: bool) -> bool {
        let body = if scope { match part.strip_prefix('@') { Some(body) => body, None => return false } } else { part };
        !body.is_empty()
            && body.len() <= 214
            && body.bytes().next().is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
            && body.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'~' | b'-'))
    }

    /// An exact semver version (`0.22.1`, `1.0.0-rc.1`), the only shape of a tool's version folder:
    /// never `hosts` or any other folder of agent-device's own state beside its versions.
    fn exact_version(text: &str) -> bool {
        let (core, rest) = match text.find(['-', '+']) {
            Some(at) => (&text[..at], &text[at + 1..]),
            None => (text, ""),
        };
        let numbers: Vec<&str> = core.split('.').collect();
        numbers.len() == 3
            && numbers.iter().all(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
            && (core.len() == text.len() || (!rest.is_empty() && rest.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'+'))))
    }

    /// Whether the link at `path` is a `.bin` entry an older version's `npm install` left in a tool's
    /// tree, and nothing more: exactly `data/device-tools/<package>/<version>/node_modules/.bin/<entry>`
    /// (`<package>` possibly `@scope/<name>`; never under `DEVICE_TOOLS_STATE`), whose target, read
    /// as written and then resolved, is a regular file strictly inside that same
    /// `<package>/<version>/node_modules/` (never in `.bin` itself). Any other link stays refused.
    pub(crate) fn device_tool_bin(root: &Path, path: &Path) -> bool {
        use std::path::Component;
        let Ok(relative) = path.strip_prefix(root.join(DEVICE_TOOLS)) else { return false };
        let Some(parts) = relative.components().map(|part| match part { Component::Normal(name) => name.to_str(), _ => None }).collect::<Option<Vec<&str>>>() else {
            return false;
        };
        let package = match parts.as_slice() {
            [scope, name, version, "node_modules", ".bin", entry] if npm_name_part(scope, true) && npm_name_part(name, false) && exact_version(version) && !entry.is_empty() => 3,
            [name, version, "node_modules", ".bin", entry] if npm_name_part(name, false) && exact_version(version) && !entry.is_empty() && !DEVICE_TOOLS_STATE.contains(name) => 2,
            _ => return false,
        };
        let Ok(info) = std::fs::symlink_metadata(path) else { return false };
        if !info.file_type().is_symlink() {
            return false;
        }
        let modules = root.join(DEVICE_TOOLS).join(parts[..package].iter().collect::<PathBuf>()).join("node_modules");
        let bin = modules.join(".bin");
        let Ok(target) = std::fs::read_link(path) else { return false };
        // As written: resolved by its words alone, below `node_modules`, outside `.bin`.
        let mut written = if target.is_absolute() { PathBuf::new() } else { bin.clone() };
        for part in target.components() {
            match part {
                Component::RootDir => written.push("/"),
                Component::Normal(name) => written.push(name),
                Component::CurDir => {}
                Component::ParentDir => {
                    if !written.pop() {
                        return false;
                    }
                }
                Component::Prefix(_) => return false,
            }
        }
        if !written.starts_with(&modules) || written == modules || written.starts_with(&bin) {
            return false;
        }
        // As the system resolves it (every link on the way followed): still there, a regular file.
        let (Ok(real), Ok(real_modules)) = (std::fs::canonicalize(path), std::fs::canonicalize(&modules)) else { return false };
        let real_bin = real_modules.join(".bin");
        real.starts_with(&real_modules) && real != real_modules && !real.starts_with(&real_bin) && std::fs::metadata(&real).is_ok_and(|meta| meta.is_file())
    }

    /// Read one level deep (the entries directly inside, never further): the providers' default homes
    /// (their sign-in and settings files, never their caches or projects) and the log's folder.
    pub const STATE_TOPS: &[&str] = &["home/.claude", "home/.codex", "home/.gemini", "home/.grok", "home/Library/Logs/app.cadrega.desktop"];

    /// Cadrega's own accounts (`home/.cadrega/<provider>/<data's hash>/<account>`): each level down to
    /// an account's home, and that home one level deep, as a default home is; for Gemini one level
    /// more, where its sign-in is (`profile/antigravity-acp/acp_token.json`,
    /// `accounts/<id>/antigravity-acp/acp_token.json`, packages/providers/src/antigravity-accounts.ts).
    pub const ACCOUNTS: &str = "home/.cadrega";

    /// Whether a link at `path` is one Chromium keeps at the top of a profile, of the form it makes:
    /// `SingletonLock` → `<host>-<pid>`, `SingletonCookie` → digits, `SingletonSocket` → a socket's
    /// path in this user's temporary folder.
    fn kept_link(path: &Path) -> bool {
        let name = path.file_name().and_then(|name| name.to_str()).unwrap_or_default();
        let Ok(target) = std::fs::read_link(path) else { return false };
        let target = target.to_string_lossy();
        match name {
            "SingletonLock" => target.rsplit_once('-').is_some_and(|(host, pid)| !host.is_empty() && !host.contains('/') && !pid.is_empty() && pid.bytes().all(|b| b.is_ascii_digit())),
            "SingletonCookie" => !target.is_empty() && target.bytes().all(|b| b.is_ascii_digit()),
            "SingletonSocket" => (target.starts_with("/var/folders/") || target.starts_with("/private/var/folders/"))
                && target.ends_with("/SingletonSocket")
                && !target.contains("/../"),
            _ => false,
        }
    }

    /// One entry of the Collaudo's state: a link only if Chromium's own (`kept_link`, at a profile's
    /// top), a file only with one name. True for a folder (to read further when its tree is read).
    /// One gone since its folder was read has nothing left to judge: a window on another Computer
    /// («Apri») starts while this Mac's own processes write (a page's journal, Connect's staged files
    /// and its roads' state, renamed or removed in an instant), and must not fail on that.
    pub(crate) fn state_entry(path: &Path, profile_top: bool) -> Result<bool, String> {
        let info = match std::fs::symlink_metadata(path) {
            Ok(info) => info,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(error) => return Err(format!("{}: {error}", path.display())),
        };
        if info.file_type().is_symlink() {
            if profile_top && kept_link(path) {
                return Ok(false);
            }
            return Err(format!("{} is a link: nothing of the Collaudo's own state may lead elsewhere", path.display()));
        }
        if info.is_dir() {
            return Ok(true);
        }
        if info.nlink() != 1 {
            return Err(format!("{} has another name elsewhere ({} links): it is not the Collaudo's own", path.display(), info.nlink()));
        }
        Ok(false)
    }

    /// The Collaudo's own state, at every start: all of `data` but the agents' working folders
    /// (`WORK`), the default homes' and the log's tops (`STATE_TOPS`), Cadrega's accounts down to each
    /// account's top (`ACCOUNTS`), and `home/.claude.json`. No link to elsewhere (but Chromium's own at
    /// a profile's top: `kept_link`) and no second name of a file: what the Collaudo, its core or its
    /// helper writes there, or reads a secret from, is a file of its own, and a hard link from elsewhere
    /// would let a truncation or a write reach that other file. Read by its entries, never by following one.
    pub fn unlinked(root: &Path) -> Result<(), String> {
        let mut seen = 0usize;
        let entries = |folder: &Path| -> Result<Vec<PathBuf>, String> {
            match std::fs::read_dir(folder) {
                Ok(entries) => entries.map(|entry| entry.map(|e| e.path()).map_err(|error| format!("{}: {error}", folder.display()))).collect(),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
                Err(error) => Err(format!("{}: {error}", folder.display())),
            }
        };
        // Every entry of `folder`, judged; its folders returned (to read further, or not).
        let mut level = |folder: &Path, profile_top: bool| -> Result<Vec<PathBuf>, String> {
            let mut folders = Vec::new();
            for path in entries(folder)? {
                seen += 1;
                if seen > MOST {
                    return Err(format!("more than {MOST} entries in the state of {}: too many to verify, so it does not start", root.display()));
                }
                if device_tool_bin(root, &path) {
                    continue;
                }
                if state_entry(&path, profile_top)? {
                    folders.push(path);
                }
            }
            Ok(folders)
        };
        // `data`, whole, but the agents' working folders.
        let data = root.join("data");
        let work: Vec<PathBuf> = WORK.iter().map(|folder| root.join(folder)).collect();
        let mut pending = vec![data.clone()];
        while let Some(folder) = pending.pop() {
            // A profile's top: the helper's (data), a mirror window's («Apri», computers/<K>) and the
            // single window's helper of that Computer (computers/<K>/in-window, computer_hold.rs
            // `IN_WINDOW_PROFILE`): only there Chromium's own links are its.
            let computers = data.join("computers");
            let profile_top = folder == data
                || folder.parent() == Some(computers.as_path())
                || (folder.file_name().is_some_and(|name| name == "in-window") && folder.parent().and_then(Path::parent) == Some(computers.as_path()));
            pending.extend(level(&folder, profile_top)?.into_iter().filter(|path| !work.contains(path)));
        }
        for top in STATE_TOPS {
            level(&root.join(top), false)?;
        }
        // Cadrega's accounts: `.cadrega`, each provider, each data's hash, each account's top.
        let mut folders = vec![root.join(ACCOUNTS)];
        for _ in 0..4 {
            let mut next = Vec::new();
            for folder in &folders {
                next.extend(level(folder, false)?);
            }
            folders = next;
        }
        // Gemini's sign-ins, one level more: the first account's and each other account's.
        for hash in entries(&root.join(ACCOUNTS).join("antigravity"))? {
            level(&hash.join("profile/antigravity-acp"), false)?;
            for account in entries(&hash.join("accounts"))? {
                if std::fs::symlink_metadata(&account).is_ok_and(|info| info.is_dir()) {
                    level(&account, false)?;
                    level(&account.join("antigravity-acp"), false)?;
                }
            }
        }
        let claude = root.join("home/.claude.json");
        if std::fs::symlink_metadata(&claude).is_ok() {
            state_entry(&claude, false)?;
        }
        Ok(())
    }

    /// Whether the line asks for the background start.
    pub fn background(raw: &[String]) -> bool {
        raw.iter().any(|word| word == BACKGROUND)
    }
}

/// A Collaudo's layout: the bundle's pieces as `decide` found them, its folders in its installation.
fn collaudo_layout(mut layout: Layout, root: PathBuf) -> Layout {
    layout.data = root.join("data");
    layout.home = root.join("home");
    layout.folders = vec![("CADREGA_BOTS_DIR", layout.data.join("bots")), ("CADREGA_CHATS_DIR", layout.data.join("chats"))];
    // Never a check (`--bundle-check` is refused), and nothing of the starter's environment counts.
    layout.check = false;
    layout.kept.clear();
    layout.person.clear();
    layout.collaudo = Some(root);
    layout
}

/// The layout of a Collaudo bundle, or the reason it does not start (`collaudo::admit`); None for
/// any other executable.
fn collaudo_decision(executable: &Path, decided: &Layout, account: Option<&Path>) -> Option<Result<Layout, String>> {
    let mut candidates = collaudo::bundle_dirs(executable);
    if let Kind::Bundle { app } = &decided.kind
        && !candidates.contains(app)
    {
        candidates.insert(0, app.clone());
    }
    let tagged = candidates.into_iter().find(|app| collaudo::tagged(app))?;
    Some(match (&decided.kind, account) {
        // Admitted as the bundle `decide` took its pieces from, and only that one.
        (Kind::Bundle { app }, Some(account)) => collaudo::admit(app, account).map(|root| collaudo_layout(decided.clone(), root)),
        (Kind::Bundle { .. }, None) => Err("the account's home is unknown".into()),
        (Kind::Repository, _) => Err(format!("{} is not a whole bundle", tagged.display())),
    })
}

#[allow(dead_code)] // the list's documentation: the tests read it
/// What a Collaudo's own environment is (`init`), every variable set by it: nothing else of the
/// environment it was started with is kept but the system's own marks (`COLLAUDO_SYSTEM`). Its
/// children inherit exactly this, and what the shell sets on each.
pub const COLLAUDO_ENVIRONMENT: &[(&str, &str)] = &[
    ("HOME", "the installation's `home`: every provider's default place, the log, the CLIs' configuration fall inside it"),
    ("PATH", "the installation's `home/.local/bin` (where the person may link a provider's command), then the system's"),
    ("TMPDIR", "the system's temporary folder of this user (confstr): the sockets need a short path"),
    ("USER", "the user's name, from the system's user record"),
    ("LOGNAME", "the same"),
    ("LANG", "kept when the start had one, else en_US.UTF-8"),
    ("CLAUDE_CONFIG_DIR", "the installation's `home/.claude`: Claude's default account in a folder of the Collaudo's, so a sign-in there is a Keychain item of its own, never the person's «Claude Code-credentials»"),
    ("CADREGA_DOWNLOADS_DIR", "the installation's `home/Downloads`: the helper's browser saves there, never in the person's Downloads (Electron finds that one from the user record, not from HOME)"),
    ("CADREGA_NATIVE_COMPOSER", "1, as the bundle's LSEnvironment"),
    ("CADREGA_NATIVE_TIMELINE", "1, as the bundle's LSEnvironment"),
    ("CADREGA_DEMO", "1, as the bundle's LSEnvironment: the diagnostic provider, the Collaudo's agents without any account"),
    ("CADREGA_PULL_REQUESTS", "0: no GitHub command to follow pull requests with"),
];

/// The system's marks a Collaudo keeps from its start: none names a path or a program.
const COLLAUDO_SYSTEM: &[&str] = &["__CF_USER_TEXT_ENCODING", "XPC_FLAGS", "XPC_SERVICE_NAME", "__CFBundleIdentifier", "COMMAND_MODE"];

/// The variables of the process's environment by name.
fn environment_names() -> Vec<String> {
    std::env::vars_os().filter_map(|(name, _)| name.into_string().ok()).collect()
}

fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default()
}

static VERIFIED_INSTALL: OnceLock<Layout> = OnceLock::new();

/// The unbundled shell calls this after verifying the receipt. Its desktop and
/// Electron come from that same version even if the caller named other paths.
pub fn use_verified_install(folder: &Path) {
    assert!(VERIFIED_INSTALL.set(verified_install_layout(layout().clone(), folder)).is_ok(), "install layout set twice");
}

fn verified_install_layout(mut verified: Layout, folder: &Path) -> Layout {
    verified.app = folder.to_path_buf();
    verified.electron = folder.join("node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");
    verified.runtime = NodeRuntime::Electron(verified.electron.clone());
    verified
}

static LAYOUT: OnceLock<Layout> = OnceLock::new();

/// The shell's layout, decided at the first ask (main.rs asks first, through `init`). A check
/// gets its own folder here, before anything else is done; one that cannot have it ends.
pub fn layout() -> &'static Layout {
    if let Some(owned) = CHECKED.get().or_else(|| VERIFIED_INSTALL.get()) {
        return owned;
    }
    LAYOUT.get_or_init(|| {
        let executable = std::env::current_exe().unwrap_or_default();
        let args: Vec<String> = std::env::args().skip(1).collect();
        let decided = decide(&executable, &home(), &|name| std::env::var_os(name), &environment_names(), &args);
        // A Collaudo runs from its own installation, or not at all (`collaudo`): it never goes on
        // with the folders the bundle would derive from the home it was given.
        match collaudo_decision(&executable, &decided, collaudo::account_home().as_deref()) {
            None => decided,
            Some(Ok(layout)) => layout,
            Some(Err(why)) => {
                eprintln!("Cadrega Collaudo: {why}; it does not start");
                std::process::exit(78)
            }
        }
    })
}

/// A check's layout, in its own folder, once `begin_check` has made it.
static CHECKED: OnceLock<Layout> = OnceLock::new();

/// Decides the layout and, from a bundle, makes the environment what was decided: every
/// variable that does not count goes (the bootstrap ones found are kept in the layout, for the
/// person's processes: env.rs). Called first in `main`, before any thread starts: the environment
/// is changed only here and in `begin_check`. Nothing is made on disk here.
pub fn init() -> &'static Layout {
    let layout = layout();
    if let Some(root) = &layout.collaudo {
        collaudo_environment(layout, root);
        return layout;
    }
    // SAFETY: the first thing main does, on the main thread, before the log's thread, GPUI or
    // any other thread exists; nothing else reads or writes the environment now.
    unsafe {
        for name in &layout.dropped {
            std::env::remove_var(name);
        }
    }
    layout
}

/// A Collaudo's own environment (`COLLAUDO_ENVIRONMENT`), and its folder: the installation's
/// `workspace` (`collaudo::WORKSPACE`, beside `data`), where its chats start: its core's default
/// folder. Called by `init`, first in main, before any thread.
fn collaudo_environment(layout: &Layout, root: &Path) {
    let user = private::user_name();
    let temporary = private::temporary();
    let lang = std::env::var_os("LANG").filter(|value| !value.is_empty()).unwrap_or_else(|| "en_US.UTF-8".into());
    let system: Vec<(&str, OsString)> = COLLAUDO_SYSTEM.iter().filter_map(|name| std::env::var_os(name).map(|value| (*name, value))).collect();
    let path = format!("{}:/usr/bin:/bin:/usr/sbin:/sbin", layout.home.join(".local/bin").display());
    // SAFETY: on the main thread, before any other thread exists (`init`, first in main); nothing
    // else reads or writes the environment now.
    unsafe {
        for (name, _) in std::env::vars_os() {
            std::env::remove_var(&name);
        }
        for (name, value) in system {
            std::env::set_var(name, value);
        }
        std::env::set_var("HOME", &layout.home);
        std::env::set_var("PATH", path);
        if let Some(temporary) = temporary {
            std::env::set_var("TMPDIR", temporary);
        }
        std::env::set_var("USER", &user);
        std::env::set_var("LOGNAME", &user);
        std::env::set_var("LANG", lang);
        std::env::set_var("CLAUDE_CONFIG_DIR", layout.home.join(".claude"));
        std::env::set_var("CADREGA_DOWNLOADS_DIR", layout.home.join("Downloads"));
        std::env::set_var("CADREGA_NATIVE_COMPOSER", "1");
        std::env::set_var("CADREGA_NATIVE_TIMELINE", "1");
        std::env::set_var("CADREGA_DEMO", "1");
        std::env::set_var("CADREGA_PULL_REQUESTS", "0");
    }
    if let Err(error) = std::env::set_current_dir(root.join(collaudo::WORKSPACE)) {
        eprintln!("Cadrega Collaudo: its workspace cannot be entered ({error}); it does not start");
        std::process::exit(78);
    }
}

/// What a check's own environment is, every variable of it set by the check (`begin_check`):
/// nothing else of the environment it was started with is kept but the bundle's two marks
/// (`PACKAGED`). Its children inherit exactly this, and what the shell sets on each.
#[cfg(test)]
pub const CHECK_ENVIRONMENT: &[(&str, &str)] = &[
    ("HOME", "the check's own folder's `home`: every provider's default place falls inside it"),
    ("TMPDIR", "the system's temporary folder of this user (confstr), where the check's folder is: the shell's and the core's sockets need a path shorter than a socket's limit"),
    ("PATH", "/usr/bin:/bin:/usr/sbin:/sbin, the system's"),
    ("USER", "the user's name, from the system's user record"),
    ("LOGNAME", "the same"),
    ("LANG", "en_US.UTF-8"),
];

/// A check begins, once main has accepted its line (nothing else on it): its folder made
/// (`private`), its own environment set (`CHECK_ENVIRONMENT`, every other variable gone), its
/// folder said on its output. Nothing is ever removed but this folder, at the check's end. A
/// check that cannot have its folder ends. Called on the main thread before any other starts.
pub fn begin_check() -> &'static Layout {
    let base = layout();
    if !base.check || CHECKED.get().is_some() {
        return base;
    }
    let temp = private::temporary();
    let made = temp
        .clone()
        .ok_or_else(|| "this user has no temporary folder of the system's".to_string())
        .and_then(|temp| private::make(&temp).map_err(|error| format!("its folder cannot be made in {} ({error})", temp.display())));
    let made = match made {
        Ok(made) => made,
        Err(why) => {
            eprintln!("bundle-check: {why}; the check does not start");
            std::process::exit(1)
        }
    };
    let folder = made.path.clone();
    private::remove_at_exit(made);
    let checked = base.clone().with_private(folder.clone());
    let user = private::user_name();
    // SAFETY: on the main thread, before any other thread exists (main calls it right after it
    // has read the command line); nothing else reads or writes the environment now.
    unsafe {
        let kept: Vec<&str> = PACKAGED.iter().map(|(name, _)| *name).collect();
        for (name, _) in std::env::vars_os() {
            if name.to_str().is_none_or(|name| !kept.contains(&name)) {
                std::env::remove_var(&name);
            }
        }
        std::env::set_var("HOME", &checked.home);
        std::env::set_var("TMPDIR", temp.unwrap_or_default());
        std::env::set_var("PATH", "/usr/bin:/bin:/usr/sbin:/sbin");
        std::env::set_var("USER", &user);
        std::env::set_var("LOGNAME", &user);
        std::env::set_var("LANG", "en_US.UTF-8");
    }
    let _ = CHECKED.set(checked);
    println!("bundle-check: folder {}", folder.display());
    layout()
}

/// The person's environment handed to the core on a private descriptor, never in its initial
/// environment (which `ps eww` shows to the same user for the process's whole life): a pipe whose
/// read end only that child keeps across its exec, its number in `CADREGA_PERSON_ENVIRONMENT_FD`.
/// Returns the read end (to drop once the child is spawned) and the write end (to write the
/// payload to, then close).
pub fn private_channel(command: &mut Command) -> std::io::Result<(std::io::PipeReader, std::io::PipeWriter)> {
    use std::os::fd::AsRawFd;
    use std::os::unix::process::CommandExt;
    unsafe extern "C" {
        fn fcntl(fd: i32, cmd: i32, ...) -> i32;
    }
    // Both ends close on exec: no other child of the shell ever inherits either.
    let (reader, writer) = std::io::pipe()?;
    let fd = reader.as_raw_fd();
    command.env("CADREGA_PERSON_ENVIRONMENT_FD", fd.to_string());
    // SAFETY: fcntl is async-signal-safe; between fork and exec, in that child only, the read end
    // stops closing on exec (F_SETFD 2, no flags).
    unsafe {
        command.pre_exec(move || if fcntl(fd, 2, 0) == -1 { Err(std::io::Error::last_os_error()) } else { Ok(()) });
    }
    Ok((reader, writer))
}

/// The environment of one of Cadrega's own processes the shell starts (the helper, the core):
/// from a bundle, no bootstrap variable (init took them out of the shell's own; this keeps
/// them out whatever a caller set on the command). The command sets its own afterwards (the
/// core's ELECTRON_RUN_AS_NODE). From a repository nothing changes: what a developer started
/// the shell with is theirs to give.
pub fn own_child(command: &mut Command) -> &mut Command {
    if layout().packaged() {
        strip_bootstrap(command, std::env::vars_os().map(|(name, _)| name));
    }
    command
}

/// Every bootstrap variable taken off a command: those set on it and those it would inherit
/// (`inherited`). What else the shell set on it stays (its helper's `CADREGA_COMPUTER`,
/// `CADREGA_DATA_DIR`…: the shell's own, for its own child, never the outside's).
fn strip_bootstrap(command: &mut Command, inherited: impl Iterator<Item = OsString>) {
    let names: Vec<OsString> = command.get_envs().map(|(name, _)| name.to_os_string()).chain(inherited).collect();
    for name in names {
        if name.to_str().is_some_and(bootstrap) {
            command.env_remove(name);
        }
    }
}

/// This process's own temporary folder (docs/shell.md, "The app"): `cadrega-run-<random>`, 0700, made
/// new directly inside the per-user temporary folder (the system's, read with confstr: never a path
/// from the environment), never one that was there, held open from the moment it is made and
/// removed at exit by what it holds (`private::remove`). Everything the shell keeps in the temporary
/// folder lives in it: its sockets (`own_socket`: the instance's, the helper's, the core's link), the
/// pages' stills, a check's pictures. No other process wrote a name in it, so a
/// bind there never removes anything first. A shell that was killed leaves its folder, with dead
/// socket names and no content, until the system empties its temporary folder: nothing removes one
/// by its look or by what a record names.
pub fn run_folder() -> std::io::Result<&'static Path> {
    run().map(|(path, _)| path.as_path())
}

static RUN: OnceLock<Result<(PathBuf, std::fs::File), String>> = OnceLock::new();

/// The run's folder, and its descriptor held from when it was made.
fn run() -> std::io::Result<&'static (PathBuf, std::fs::File)> {
    let made = RUN.get_or_init(|| {
        // The system's per-user temporary folder, or none: never where the environment points.
        let temp = private::temporary().ok_or_else(|| "the system names no per-user temporary folder of this user's".to_string())?;
        let made = private::random().and_then(|random| private::make_folder(&temp, &format!("{RUN_PREFIX}{random}"))).map_err(|error| format!("this process's own folder cannot be made in {} ({error})", temp.display()))?;
        let held = (made.path.clone(), made.held().map_err(|error| error.to_string())?);
        hold_folder(&made);
        private::remove_at_exit(made);
        Ok(held)
    });
    made.as_ref().map_err(|why| std::io::Error::other(why.clone()))
}

/// The shape of a run's folder's name: this prefix and sixteen hexadecimal digits.
pub const RUN_PREFIX: &str = "cadrega-run-";

/// Where this instance keeps what has content of the person (docs/shell.md, "What Cadrega removes"):
/// the pages' stills, the tabs' previews, a check's pictures. `<folder>/run/shell/<random>/`, in the
/// folder whose lock this instance holds (this Mac's data folder, a window's own folder, a check's
/// data inside the check's folder): set by `take_content`, once the lock is held. None before, or
/// for a run that holds no lock: then none of it is kept.
pub fn content_folder() -> Option<&'static Path> {
    CONTENT.get().map(PathBuf::as_path)
}

static CONTENT: OnceLock<PathBuf> = OnceLock::new();

/// Called by the instance that has just taken the lock of `folder` (held open; `shown` its path,
/// instance.rs): in `<folder>/run/shell/` (made if absent; opened as folders of this user's without
/// following a link) this instance's own `<random>/` is made exclusively, refused unless it is the
/// empty folder of this user's just made, held, and removed at exit by what it holds. Nothing else
/// there is touched: what a killed instance left stays, inside the data folder, as private as the
/// chats beside it (a place is no proof of who made what is in it; Sol's eighth reading).
pub fn take_content(folder: &std::fs::File, shown: &Path) -> std::io::Result<&'static Path> {
    let made = private::take_content(folder, shown)?;
    let path = made.path.clone();
    hold_folder(&made);
    private::remove_at_exit(made);
    let _ = CONTENT.set(path);
    content_folder().ok_or_else(|| std::io::Error::other("this instance's content folder"))
}

/// The folders this process made and holds, where a picture may be written: its run folder, its
/// content folder, the content folder's `stills` and `previews`, each check's scratch. Each by its
/// path, a descriptor held open and its identity when it was made («still what I hold»).
struct HeldFolder {
    path: PathBuf,
    file: std::fs::File,
    identity: (u64, u64),
}

static HELD: std::sync::Mutex<Vec<HeldFolder>> = std::sync::Mutex::new(Vec::new());

fn hold_folder(made: &private::Made) {
    if let (Ok(file), Ok(mut held)) = (made.held(), HELD.lock()) {
        held.push(HeldFolder { path: made.path.clone(), file, identity: made.identity() });
    }
}

/// The folder at `path`, if this process holds it and the path still leads to it: its descriptor.
fn held_at(path: &Path) -> Option<std::fs::File> {
    use std::os::unix::fs::MetadataExt;
    let held = HELD.lock().ok()?;
    let folder = held.iter().find(|folder| folder.path == path)?;
    let now = std::fs::metadata(path).ok()?;
    ((now.dev(), now.ino()) == folder.identity).then(|| folder.file.try_clone().ok()).flatten()
}

/// Where a picture this shell asks for may be written: its path, and the identity (`<device>:<inode>`)
/// of the held folder it is in, which the helper checks again at the moment it publishes it
/// (apps/desktop/powers.ts `windowPicture`).
#[derive(Debug, Clone, PartialEq)]
pub struct Destination {
    pub path: String,
    pub folder: String,
}

/// THE rule for where the helper may write a picture this shell asks for (docs/shell.md, "What
/// Cadrega removes"): an absolute path, with no `.` or `..` in it, directly in a folder this process
/// made and holds (`HELD`), whose path still leads to that very folder now («still what I hold»: a
/// data folder moved aside and a copy restored at its path gets no picture). Anything else is never
/// sent (helper.rs `Helper::send` asks this too); no folder of its own means no picture, said once.
pub fn destination(path: &Path) -> Option<Destination> {
    use std::os::unix::fs::MetadataExt;
    use std::path::Component;
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::CurDir | Component::ParentDir)) {
        return None;
    }
    let parent = path.parent()?;
    let held = HELD.lock().ok()?;
    let folder = held.iter().find(|folder| folder.path == parent)?;
    let now = std::fs::metadata(parent).ok();
    if now.as_ref().map(|now| (now.dev(), now.ino())) != Some(folder.identity) {
        static SAID: std::sync::Once = std::sync::Once::new();
        SAID.call_once(|| eprintln!("installation: {} is no longer the folder this app made: no picture is written there", parent.display()));
        return None;
    }
    Some(Destination { path: path.to_string_lossy().into_owned(), folder: format!("{}:{}", folder.identity.0, folder.identity.1) })
}

/// A folder of the content folder's own (`stills`, `previews`), made exclusively and held, once; none
/// without a content folder. Its path.
pub fn content_subfolder(name: &str) -> Option<PathBuf> {
    static MADE: std::sync::Mutex<Vec<(String, PathBuf)>> = std::sync::Mutex::new(Vec::new());
    let content = content_folder()?;
    let mut made = MADE.lock().ok()?;
    if let Some((_, path)) = made.iter().find(|(kind, _)| kind == name) {
        return Some(path.clone());
    }
    // Made through the content folder's own held descriptor (mkdirat), never by reopening its path,
    // and only while its path still leads to it (Sol's tenth reading).
    let Some(parent) = held_at(content) else {
        eprintln!("installation: {} is no longer the folder this app made: no {name} folder is made", content.display());
        return None;
    };
    let folder = private::make_folder_in(&parent, content, name).map_err(|error| eprintln!("installation: no {name} folder in {} ({error}): none is kept", content.display())).ok()?;
    hold_folder(&folder);
    made.push((name.to_owned(), folder.path.clone()));
    Some(folder.path.clone())
}

/// A file the helper published in a held folder (a tab's preview once read), removed through the
/// folder's descriptor, only if the folder's path still leads to it and the name is still that very
/// file (`identity`, `<device>:<inode>`, as the helper published it). Anything else: left.
pub fn remove_held_file(path: &Path, identity: &str) {
    if let (Some(parent), Some(name)) = (path.parent(), path.file_name())
        && let Some(folder) = held_at(parent)
    {
        private::remove_file_in(&folder, name, identity);
    }
}

/// A new private folder for a check's intermediate pictures (`--shot`, a script's `picture`):
/// `<run folder>/<kind>-<n>`, made exclusively in this process's own run folder and held, which goes
/// at exit with everything in it. The path the person named is written once, at the end, from it.
pub fn scratch(kind: &str) -> std::io::Result<PathBuf> {
    static COUNT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let n = COUNT.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    let made = private::make_folder(run_folder()?, &format!("{kind}-{n}"))?;
    hold_folder(&made);
    Ok(made.path.clone())
}

/// A new socket's path in this process's own folder (`run_folder`): `<kind>-<n>.sock`, `n` counted in
/// this process, so no two of its sockets share a name and none was ever bound there before. The
/// folder's name is the random part; the whole stays well below a socket path's 104 bytes.
pub fn own_socket(kind: &str) -> std::io::Result<PathBuf> {
    static COUNT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let n = COUNT.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    Ok(run_folder()?.join(format!("{kind}-{n}.sock")))
}

/// A socket this process made in its own folder (`run_folder`), removed through the folder it
/// holds, never by walking a path, and only if it is still a socket. Any other path: nothing.
pub fn remove_own_socket(socket: &Path) {
    let Ok((folder, held)) = run() else { return };
    if socket.parent() == Some(folder.as_path())
        && let Some(name) = socket.file_name()
    {
        private::remove_socket_in(held, name);
    }
}

/// A check's own place (docs/shell.md, "The app bundle"): a folder the app makes for itself,
/// `cadrega-bundle-check-<pid>-<random>`, 0700, under the system's temporary folder of this
/// user (confstr, not TMPDIR: nothing from the environment names it), with its children's home
/// (and from it the data and chats' folders) inside; removed at the check's end. Nothing else is ever removed: a folder a crashed check left stays in that
/// temporary folder, which the system empties.
pub mod private {
    use std::io::Read;
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    use std::path::{Path, PathBuf};
    use std::sync::OnceLock;

    pub const PREFIX: &str = "cadrega-bundle-check-";

    unsafe extern "C" {
        fn getuid() -> u32;
        fn atexit(callback: extern "C" fn()) -> i32;
        #[cfg(target_os = "macos")]
        fn confstr(name: i32, buffer: *mut u8, length: usize) -> usize;
    }

    /// The system's temporary folder of this user, made canonical: the user's own, written by
    /// nobody else.
    pub fn temporary() -> Option<PathBuf> {
        #[cfg(target_os = "macos")]
        let folder = {
            use std::os::unix::ffi::OsStringExt;
            // _CS_DARWIN_USER_TEMP_DIR
            let mut buffer = vec![0u8; 1024];
            // SAFETY: confstr writes at most `length` bytes, ended by a NUL, into the buffer.
            let length = unsafe { confstr(65537, buffer.as_mut_ptr(), buffer.len()) };
            if length == 0 || length > buffer.len() {
                return None;
            }
            buffer.truncate(length - 1);
            PathBuf::from(std::ffi::OsString::from_vec(buffer))
        };
        #[cfg(not(target_os = "macos"))]
        let folder = PathBuf::from("/tmp");
        let folder = std::fs::canonicalize(folder).ok()?;
        let meta = std::fs::symlink_metadata(&folder).ok()?;
        // SAFETY: getuid only reads.
        let ours = meta.uid() == unsafe { getuid() } && meta.mode() & 0o022 == 0;
        (meta.is_dir() && (ours || cfg!(not(target_os = "macos")))).then_some(folder)
    }

    /// The user's name, from the system's user record.
    pub fn user_name() -> String {
        // SAFETY: getpwuid returns this user's record or null; its first field is the name.
        unsafe {
            let record = libc::getpwuid(libc::getuid());
            if record.is_null() || (*record).pw_name.is_null() {
                return String::new();
            }
            std::ffi::CStr::from_ptr((*record).pw_name).to_string_lossy().into_owned()
        }
    }

    /// A folder as it was made (a check's, a run's): the folder and its parent held open
    /// (descriptors), its identity (device and inode) and its name in the parent. What removes it
    /// knows it by these, never by walking its path again.
    pub struct Made {
        pub path: PathBuf,
        parent: std::fs::File,
        folder: std::fs::File,
        name: std::ffi::OsString,
        identity: (u64, u64),
    }

    unsafe extern "C" {
        fn openat(dirfd: i32, path: *const std::ffi::c_char, flags: i32, ...) -> i32;
        fn unlinkat(dirfd: i32, path: *const std::ffi::c_char, flags: i32) -> i32;
        fn mkdirat(dirfd: i32, path: *const std::ffi::c_char, mode: u16) -> i32;
    }
    // macOS: O_DIRECTORY, O_NOFOLLOW, O_CLOEXEC; unlinkat's AT_REMOVEDIR.
    const DIRECTORY: i32 = 0x0010_0000 | 0x0100 | 0x0100_0000;
    const AT_REMOVEDIR: i32 = 0x0080;

    /// A folder (never through a link) opened in a folder held open.
    fn open_in(dir: &std::fs::File, name: &std::ffi::OsStr) -> std::io::Result<std::fs::File> {
        use std::os::fd::{AsRawFd, FromRawFd};
        use std::os::unix::ffi::OsStrExt;
        let name = std::ffi::CString::new(name.as_bytes()).map_err(std::io::Error::other)?;
        // SAFETY: a NUL-ended name, a descriptor held open; the result is owned by the File.
        let fd = unsafe { openat(dir.as_raw_fd(), name.as_ptr(), DIRECTORY) };
        if fd < 0 { Err(std::io::Error::last_os_error()) } else { Ok(unsafe { std::fs::File::from_raw_fd(fd) }) }
    }

    /// A new folder, 0700, made in a folder held open (never one that was there).
    fn make_in(dir: &std::fs::File, name: &std::ffi::OsStr) -> std::io::Result<()> {
        use std::os::fd::AsRawFd;
        use std::os::unix::ffi::OsStrExt;
        let name = std::ffi::CString::new(name.as_bytes()).map_err(std::io::Error::other)?;
        // SAFETY: a NUL-ended name, a descriptor held open.
        if unsafe { mkdirat(dir.as_raw_fd(), name.as_ptr(), 0o700) } < 0 { Err(std::io::Error::last_os_error()) } else { Ok(()) }
    }

    fn unlink_in(dir: &std::fs::File, name: &std::ffi::OsStr, folder: bool) -> std::io::Result<()> {
        use std::os::fd::AsRawFd;
        use std::os::unix::ffi::OsStrExt;
        let name = std::ffi::CString::new(name.as_bytes()).map_err(std::io::Error::other)?;
        // SAFETY: a NUL-ended name, a descriptor held open.
        if unsafe { unlinkat(dir.as_raw_fd(), name.as_ptr(), if folder { AT_REMOVEDIR } else { 0 }) } < 0 { Err(std::io::Error::last_os_error()) } else { Ok(()) }
    }

    /// `struct dirent` with 64-bit inodes, as macOS has it.
    #[repr(C)]
    struct Dirent {
        ino: u64,
        seekoff: u64,
        reclen: u16,
        namlen: u16,
        kind: u8,
        name: [u8; 1024],
    }
    unsafe extern "C" {
        fn dup(fd: i32) -> i32;
        #[cfg_attr(all(target_os = "macos", target_arch = "x86_64"), link_name = "fdopendir$INODE64")]
        fn fdopendir(fd: i32) -> *mut std::ffi::c_void;
        #[cfg_attr(all(target_os = "macos", target_arch = "x86_64"), link_name = "readdir$INODE64")]
        fn readdir(dir: *mut std::ffi::c_void) -> *const Dirent;
        fn closedir(dir: *mut std::ffi::c_void) -> i32;
        #[cfg_attr(all(target_os = "macos", target_arch = "x86_64"), link_name = "rewinddir$INODE64")]
        fn rewinddir(dir: *mut std::ffi::c_void);
    }

    /// The entries of a folder held open, read through (a copy of) its descriptor: name, and whether
    /// it is a folder (never a link to one).
    fn entries(dir: &std::fs::File) -> Vec<(std::ffi::OsString, bool)> {
        use std::os::fd::AsRawFd;
        use std::os::unix::ffi::OsStrExt;
        let mut out = Vec::new();
        // SAFETY: the stream owns the duplicate it is given and closes it; each entry is read before
        // the next call.
        unsafe {
            let copy = dup(dir.as_raw_fd());
            if copy < 0 {
                return out;
            }
            let stream = fdopendir(copy);
            if stream.is_null() {
                return out;
            }
            // A duplicate shares the folder's read position with every other: from its start.
            rewinddir(stream);
            loop {
                let entry = readdir(stream);
                if entry.is_null() {
                    break;
                }
                let entry: &Dirent = &*entry;
                let name = &entry.name[..usize::from(entry.namlen).min(1024)];
                if name != b"." && name != b".." {
                    out.push((std::ffi::OsStr::from_bytes(name).to_os_string(), entry.kind == 4));
                }
            }
            closedir(stream);
        }
        out
    }

    /// Everything in a folder held open, removed through descriptors (a link removed, never followed).
    fn empty(dir: &std::fs::File) {
        for (name, folder) in entries(dir) {
            if folder && let Ok(inside) = open_in(dir, &name) {
                empty(&inside);
                drop(inside);
                let _ = unlink_in(dir, &name, true);
            } else {
                let _ = unlink_in(dir, &name, false);
            }
        }
    }

    /// Sixteen random hexadecimal digits, from the system's random source.
    pub fn random() -> std::io::Result<String> {
        let mut random = [0u8; 8];
        std::fs::File::open("/dev/urandom")?.read_exact(&mut random)?;
        Ok(random.iter().map(|b| format!("{b:02x}")).collect())
    }

    /// A new folder named `name` in `temp`, made now (never one that was there: mkdirat fails on any
    /// name already there), 0700, this user's, through the parent held open first, and held open
    /// from the moment it is made.
    pub fn make_folder(temp: &Path, name: &str) -> std::io::Result<Made> {
        let name = std::ffi::OsString::from(name);
        let parent = std::fs::OpenOptions::new().read(true).custom_flags(DIRECTORY).open(temp)?;
        let path = temp.join(&name);
        make_in(&parent, &name)?;
        let folder = open_in(&parent, &name)?;
        let identity = just_made(&folder)?;
        Ok(Made { path, parent, folder, name, identity })
    }

    /// What was opened after an exclusive mkdirat, taken as this process's own only if it is what
    /// was made: a folder (opened without following a link), this user's, 0700, empty. Anything
    /// else is refused and nothing in it is ever removed. Its identity, if it is.
    fn just_made(folder: &std::fs::File) -> std::io::Result<(u64, u64)> {
        let meta = folder.metadata()?;
        if !meta.is_dir() || meta.mode() & 0o777 != 0o700 || meta.uid() != unsafe { getuid() } || !entries(folder).is_empty() {
            return Err(std::io::Error::other("what is at the name just made is not the empty folder of this user's it made: it is not taken"));
        }
        Ok((meta.dev(), meta.ino()))
    }

    /// `<folder>/run/shell/`, emptied, and a new folder of this instance's in it (`take_content`).
    pub fn take_content(folder: &std::fs::File, shown: &Path) -> std::io::Result<Made> {
        let mut dir = folder.try_clone()?;
        for step in ["run", "shell"] {
            let step = std::ffi::OsStr::new(step);
            match make_in(&dir, step) {
                Err(error) if error.kind() != std::io::ErrorKind::AlreadyExists => return Err(error),
                _ => {}
            }
            let next = open_in(&dir, step)?;
            let meta = next.metadata()?;
            if !meta.is_dir() || meta.uid() != unsafe { getuid() } {
                return Err(std::io::Error::other("not a folder of this user's"));
            }
            dir = next;
        }
        let name = std::ffi::OsString::from(random()?);
        make_in(&dir, &name)?;
        let own = open_in(&dir, &name)?;
        let identity = just_made(&own)?;
        Ok(Made { path: shown.join("run").join("shell").join(&name), parent: dir, folder: own, name, identity })
    }

    /// A new folder for this check, `cadrega-bundle-check-<pid>-<random>`, with its `home` inside,
    /// both made through descriptors.
    pub fn make(temp: &Path) -> std::io::Result<Made> {
        let made = make_folder(temp, &format!("{PREFIX}{}-{}", std::process::id(), random()?))?;
        make_in(&made.folder, std::ffi::OsStr::new("home"))?;
        Ok(made)
    }

    impl Made {
        /// The folder it holds, held a second time (for what is removed in it before the end).
        pub fn held(&self) -> std::io::Result<std::fs::File> {
            self.folder.try_clone()
        }

        /// Its identity when it was made: device and inode.
        pub fn identity(&self) -> (u64, u64) {
            self.identity
        }
    }

    unsafe extern "C" {
        #[cfg_attr(all(target_os = "macos", target_arch = "x86_64"), link_name = "fstatat$INODE64")]
        fn fstatat(dirfd: i32, path: *const std::ffi::c_char, buf: *mut [u8; 144], flags: i32) -> i32;
    }

    /// `name` in the folder held open as `dir`, removed only if it is a regular file (never a link
    /// followed) that is still `identity` (`<device>:<inode>`): a picture the helper published there, once read.
    pub fn remove_file_in(dir: &std::fs::File, name: &std::ffi::OsStr, identity: &str) {
        remove_kind_in(dir, name, 0o100000, Some(identity));
    }

    /// A new folder `name` made in the folder held open as `parent` (mkdirat on its descriptor, never
    /// by its path), taken only if what is opened there is the empty folder of this user's it made.
    pub fn make_folder_in(parent: &std::fs::File, shown: &Path, name: &str) -> std::io::Result<Made> {
        let name = std::ffi::OsString::from(name);
        make_in(parent, &name)?;
        let folder = open_in(parent, &name)?;
        let identity = just_made(&folder)?;
        Ok(Made { path: shown.join(&name), parent: parent.try_clone()?, folder, name, identity })
    }

    /// `name` in the folder held open as `dir`, removed only if it is a socket (never a link
    /// followed). A run's own sockets go this way before its end.
    pub fn remove_socket_in(dir: &std::fs::File, name: &std::ffi::OsStr) {
        remove_kind_in(dir, name, 0o140000, None);
    }

    /// `name` in the folder held open as `dir`, removed only if it is of `kind` (S_IFSOCK, S_IFREG),
    /// never a link followed.
    fn remove_kind_in(dir: &std::fs::File, name: &std::ffi::OsStr, kind: u16, identity: Option<&str>) {
        use std::os::fd::AsRawFd;
        use std::os::unix::ffi::OsStrExt;
        let Ok(cname) = std::ffi::CString::new(name.as_bytes()) else { return };
        // struct stat on macOS: 144 bytes, st_mode a u16 at offset 4; AT_SYMLINK_NOFOLLOW 0x20.
        let mut stat = [0u8; 144];
        // SAFETY: a NUL-ended name, a descriptor held open, a buffer the size of struct stat.
        if unsafe { fstatat(dir.as_raw_fd(), cname.as_ptr(), &mut stat, 0x20) } != 0 {
            return;
        }
        let mode = u16::from_ne_bytes([stat[4], stat[5]]);
        // struct stat: st_dev an i32 at offset 0, st_ino a u64 at offset 8.
        let dev = i32::from_ne_bytes([stat[0], stat[1], stat[2], stat[3]]) as u32;
        let ino = u64::from_ne_bytes([stat[8], stat[9], stat[10], stat[11], stat[12], stat[13], stat[14], stat[15]]);
        if mode & 0o170000 == kind && identity.is_none_or(|identity| identity == format!("{dev}:{ino}")) {
            let _ = unlink_in(dir, name, false);
        }
    }

    static FOLDERS: std::sync::Mutex<Vec<Made>> = std::sync::Mutex::new(Vec::new());
    static AT_EXIT: OnceLock<()> = OnceLock::new();

    /// The folder this check made, removed by what it holds: its contents through its descriptor,
    /// then its name in the parent held open, only if that name is still this folder. If it is not,
    /// nothing more is removed, and that is said.
    pub fn remove(made: &Made) {
        empty(&made.folder);
        match open_in(&made.parent, &made.name).and_then(|named| named.metadata()) {
            Ok(meta) if (meta.dev(), meta.ino()) == made.identity => {
                let _ = unlink_in(&made.parent, &made.name, true);
            }
            _ => eprintln!("cadrega: {} is no longer the folder that was there: nothing there is removed", made.path.display()),
        }
    }

    extern "C" fn at_exit() {
        let made = FOLDERS.lock().map(|mut held| std::mem::take(&mut *held)).unwrap_or_default();
        for made in made.iter().rev() {
            remove(made);
        }
    }

    /// The folder goes when the shell does (its children have gone before: the helper's and the
    /// core's drops wait for them): a check's, a run's.
    pub fn remove_at_exit(made: Made) {
        if let Ok(mut held) = FOLDERS.lock() {
            held.push(made);
        }
        if AT_EXIT.set(()).is_ok() {
            // SAFETY: registers a plain function the C runtime calls at exit.
            unsafe { atexit(at_exit) };
        }
    }
}

/// Where the core is, for a repository's check that drives it (fidelity.mjs, the Connect
/// scenes): written at `CADREGA_SHELL_CORE_FILE`, 0600, never through a final link. From a bundle
/// nothing is written anywhere: a check learns the core's address from the line its shell prints
/// on its standard output, the pipe of whoever started it.
pub fn repository_core_file(url: &str, token: &str) {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    if layout().packaged() {
        return;
    }
    let Some(path) = std::env::var_os("CADREGA_SHELL_CORE_FILE").filter(|p| !p.is_empty()) else { return };
    let _ = std::fs::remove_file(&path);
    let _ = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).custom_flags(libc_nofollow()).open(&path).and_then(|mut file| file.write_all(format!("{url}\n{token}\n").as_bytes()));
}

/// O_NOFOLLOW on macOS: a final link is not followed (the open fails instead).
const fn libc_nofollow() -> i32 {
    0x0100
}

/// The app's log (docs/shell.md, "The app bundle"): opened by macOS, a bundle prints to
/// nowhere, so what the shell, its helper and its core say goes to
/// `~/Library/Logs/<names::LOGS>/cadrega.log`, as the developer's launcher keeps `avvio.log`.
///
/// One owner: the shell's output and its children's (inherited) is a pipe, and one thread of
/// the shell writes the file, never through a final link. It redacts every secret the shell has
/// told it of (the core's token and its link's: `secret`), wherever it comes from. The shell
/// that passed the instance check (`own`) rotates the file when a write would take it past
/// `LIMIT` (the last one kept as `cadrega.log.1`); a second launch only appends. A rotation that
/// fails is said (on the shell's own error output, in the log and in the About panel), and the
/// file still written keeps its size. A log that cannot be opened is said once and the app goes
/// on. From a terminal, or run from a repository, the output stays as it is.
pub mod log {
    use std::io::{Read, Write};
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::fs::OpenOptionsExt;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};

    unsafe extern "C" {
        fn isatty(fd: i32) -> i32;
        fn dup(fd: i32) -> i32;
        fn dup2(from: i32, to: i32) -> i32;
        fn atexit(callback: extern "C" fn()) -> i32;
    }

    /// The most a log file holds.
    pub const LIMIT: u64 = 20 << 20;

    static OWNER: AtomicBool = AtomicBool::new(false);
    static PROBLEM: OnceLock<String> = OnceLock::new();
    static DONE: AtomicBool = AtomicBool::new(false);
    /// The process's output is the log (the person's): what is secret stays out of it.
    static ACTIVE: AtomicBool = AtomicBool::new(false);
    /// The shell's own error output as it was before the log took it: where problems are said.
    static ORIGINAL: OnceLock<Mutex<std::fs::File>> = OnceLock::new();
    /// What the writer replaces wherever it passes.
    static SECRETS: Mutex<Vec<Vec<u8>>> = Mutex::new(Vec::new());

    /// Where the log is for a home folder.
    pub fn file_in(home: &Path) -> PathBuf {
        home.join("Library/Logs").join(super::names::LOGS).join("cadrega.log")
    }

    /// Whether the process's output is the person's log: then nothing secret may be printed.
    pub fn active() -> bool {
        ACTIVE.load(Ordering::SeqCst)
    }

    /// A secret the log must never hold (the core's token, its link's): replaced wherever it
    /// passes through the writer, whoever printed it.
    pub fn secret(text: &str) {
        if text.len() >= 8 {
            let mut secrets = SECRETS.lock().unwrap();
            if !secrets.iter().any(|s| s == text.as_bytes()) {
                secrets.push(text.as_bytes().to_vec());
            }
        }
    }

    /// Why the log could not be kept as it should, if it could not.
    pub fn problem() -> Option<&'static str> {
        PROBLEM.get().map(String::as_str)
    }

    /// The shell passed the instance check: it owns the log, and rotates it from now on.
    pub fn own() {
        OWNER.store(true, Ordering::SeqCst);
    }

    /// Says a problem once on the shell's own error output (as it was before the log took it).
    fn say(problem: &str) {
        match ORIGINAL.get() {
            Some(original) => {
                let _ = writeln!(original.lock().unwrap(), "cadrega: {problem}");
            }
            None => eprintln!("cadrega: {problem}"),
        }
    }

    fn said(problem: String) {
        say(&format!("{problem}; the app goes on without its log"));
        let _ = PROBLEM.set(problem);
    }

    /// Opened to append, never through a final link.
    fn opened(path: &Path) -> std::io::Result<std::fs::File> {
        std::fs::OpenOptions::new().create(true).append(true).custom_flags(super::libc_nofollow()).open(path)
    }

    /// Starts the log when the shell is a bundle's and its error output is no terminal.
    pub fn start(layout: &super::Layout) {
        // SAFETY: isatty only reads a descriptor's kind.
        // Not from a repository, nor a terminal, nor under a check: its output is the pipe of
        // whoever started it, where it says `shell: ready`.
        if !layout.packaged() || layout.check || unsafe { isatty(2) } == 1 {
            return;
        }
        start_at(&file_in(&layout.home), &layout.describe());
    }

    #[cfg(test)]
    pub fn tests_redact(pending: &mut Vec<u8>, last: bool) -> Vec<u8> {
        redact(pending, last)
    }

    /// Every secret in `pending` replaced; what may still be the start of one kept back.
    fn redact(pending: &mut Vec<u8>, last: bool) -> Vec<u8> {
        let secrets = SECRETS.lock().unwrap().clone();
        for secret in &secrets {
            let mut at = 0;
            while let Some(found) = pending[at..].windows(secret.len()).position(|w| w == secret.as_slice()) {
                let start = at + found;
                pending.splice(start..start + secret.len(), b"(secret)".iter().copied());
                at = start + 8;
            }
        }
        let keep = if last { 0 } else { secrets.iter().map(|s| s.len() - 1).max().unwrap_or(0).min(pending.len()) };
        pending.drain(..pending.len() - keep).collect()
    }

    /// The log at `path`: the process's output made a pipe that one thread writes there. The
    /// thread runs before the output is redirected: if it cannot start, nothing is.
    pub fn start_at(path: &Path, first: &str) {
        let Some(folder) = path.parent() else { return };
        if let Err(error) = std::fs::create_dir_all(folder) {
            return said(format!("the log's folder {} cannot be made ({error})", folder.display()));
        }
        let file = match opened(path) {
            Ok(file) => file,
            Err(error) => return said(format!("the log {} cannot be opened ({error}; a link is not followed)", path.display())),
        };
        let Ok((mut reader, writer)) = std::io::pipe() else {
            return said("the log's pipe cannot be made".into());
        };
        let mut size = file.metadata().map(|m| m.len()).unwrap_or(0);
        let path = path.to_path_buf();
        let thread = std::thread::Builder::new().name("log".into()).spawn(move || {
            let mut file = file;
            let mut chunk = vec![0u8; 64 << 10];
            let mut pending = Vec::new();
            // After a rotation that failed, the next try waits for another quarter of LIMIT.
            let mut next_try = LIMIT;
            loop {
                let read = reader.read(&mut chunk);
                let last = matches!(read, Ok(0) | Err(_));
                if let Ok(read) = read {
                    pending.extend_from_slice(&chunk[..read]);
                }
                let out = redact(&mut pending, last);
                if !out.is_empty() {
                    if OWNER.load(Ordering::SeqCst) && size + out.len() as u64 > next_try {
                        match rotate(&path) {
                            Ok(new) => {
                                file = new;
                                size = 0;
                                next_try = LIMIT;
                            }
                            // The file written stays the one it was, its size known.
                            Err(problem) => {
                                say(&problem);
                                let _ = PROBLEM.set(problem.clone());
                                let _ = writeln!(file, "cadrega: {problem}");
                                next_try = size + LIMIT / 4;
                            }
                        }
                    }
                    if file.write_all(&out).is_ok() {
                        size += out.len() as u64;
                    }
                }
                if last {
                    break;
                }
            }
            DONE.store(true, Ordering::SeqCst);
        });
        if thread.is_err() {
            return said("the log's writer cannot be started".into());
        }
        // SAFETY: dup keeps the shell's own error output for problems to be said on; dup2
        // points the process's output at the pipe, which every child started from now on
        // inherits. The pipe's own descriptors close on exec.
        unsafe {
            let original = dup(2);
            if original >= 0 {
                let _ = ORIGINAL.set(Mutex::new(std::fs::File::from_raw_fd(original)));
            }
            dup2(writer.as_raw_fd(), 1);
            dup2(writer.as_raw_fd(), 2);
        }
        drop(writer);
        ACTIVE.store(true, Ordering::SeqCst);
        // SAFETY: registers a plain function the C runtime calls at exit.
        unsafe { atexit(drain) };
        eprintln!("--- {} avvio, pid {}, {}", now(), std::process::id(), first);
    }

    /// The log renamed to `cadrega.log.1` and a new one opened: the new file, or why not (and
    /// then nothing changed: a failed rename leaves the log where it was).
    fn rotate(path: &Path) -> Result<std::fs::File, String> {
        let previous = path.with_file_name("cadrega.log.1");
        std::fs::rename(path, &previous).map_err(|error| format!("the log cannot be rotated to {} ({error}); it goes on growing", previous.display()))?;
        opened(path).map_err(|error| {
            // The renamed file is still the one open, and written: put it back.
            let _ = std::fs::rename(&previous, path);
            format!("a new log {} cannot be opened ({error}); it goes on growing", path.display())
        })
    }

    /// At exit: the process's own output let go of the pipe (to /dev/null), so the writer reads
    /// to its end and writes the rest, redacted; waited for a moment (children that outlive
    /// the shell keep the pipe open).
    extern "C" fn drain() {
        let _ = std::io::stdout().flush();
        if let Ok(null) = std::fs::OpenOptions::new().write(true).open("/dev/null") {
            // SAFETY: points the process's own output at /dev/null, closing its pipe's ends.
            unsafe {
                dup2(null.as_raw_fd(), 1);
                dup2(null.as_raw_fd(), 2);
            }
        }
        let until = Instant::now() + Duration::from_millis(500);
        while !DONE.load(Ordering::SeqCst) && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// The time now, in UTC: one reading wherever the log is read.
    fn now() -> String {
        let seconds = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
        let (days, rest) = (seconds.div_euclid(86_400), seconds.rem_euclid(86_400));
        // Days since 1970-01-01 to a civil date (Howard Hinnant's algorithm).
        let z = days + 719_468;
        let era = z.div_euclid(146_097);
        let doe = z - era * 146_097;
        let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let day = doy - (153 * mp + 2) / 5 + 1;
        let month = if mp < 10 { mp + 3 } else { mp - 9 };
        let year = yoe + era * 400 + i64::from(month <= 2);
        format!("{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02} UTC", rest / 3600, rest / 60 % 60, rest % 60)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A bundle on disk as bundle.mjs lays it out, its helper named as asked.
    fn bundle(root: &Path, name: &str) -> PathBuf {
        let contents = root.join(format!("{name}.app/Contents"));
        let helper = contents.join(format!("Helpers/{name} Helper.app/Contents"));
        std::fs::create_dir_all(contents.join("MacOS")).unwrap();
        std::fs::create_dir_all(helper.join("MacOS")).unwrap();
        std::fs::write(contents.join("Info.plist"), "").unwrap();
        std::fs::write(helper.join("Info.plist"), "").unwrap();
        std::fs::write(helper.join(format!("MacOS/{name} Helper")), "").unwrap();
        std::fs::write(contents.join(format!("MacOS/{name}")), "").unwrap();
        contents.join(format!("MacOS/{name}"))
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cadrega-layout-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::canonicalize(dir).unwrap()
    }

    fn env<'a>(pairs: &'a [(&'a str, &'a str)]) -> (impl Fn(&str) -> Option<OsString> + 'a, Vec<String>) {
        (move |name: &str| pairs.iter().find(|(n, _)| *n == name).map(|(_, v)| OsString::from(v)), pairs.iter().map(|(n, _)| n.to_string()).collect())
    }

    const DEVELOPER: [(&str, &str); 16] = [
        ("CADREGA_ROOT", "/Users/someone/Documents/Cadrega-3"),
        ("CADREGA_ELECTRON", "/elsewhere/Electron"),
        ("CADREGA_NODE", "/bin/sh"),
        ("CADREGA_DATA_DIR", "/Users/someone/Documents/Cadrega-3/.cadrega"),
        ("CADREGA_BOTS_DIR", "/Users/someone/bots"),
        ("CADREGA_DESKTOP_LINK", "/tmp/cadrega-core-1.sock"),
        ("CADREGA_PROCESS_OWNER", "abc:def"),
        ("CADREGA_SHELL_CORE_FILE", "outside.txt"),
        ("CADREGA_HISTORY_BIN", "/elsewhere/cadrega-history"),
        ("CADREGA_USAGE", "0"),
        ("CADREGA_SHELL_QUIET", "0.02"),
        ("NODE_OPTIONS", "--require ./fixture.cjs"),
        ("ELECTRON_RUN_AS_NODE", "1"),
        ("CADREGA_NATIVE_COMPOSER", "1"),
        ("CADREGA_NATIVE_TIMELINE", "1"),
        ("CADREGA_DEMO", "1"),
    ];

    #[test]
    fn a_bundle_takes_its_own_feature_switches_and_no_path_ever() {
        let root = scratch("bundle");
        let exe = bundle(&root, "Cadrega 3");
        let home = root.join("home");
        let (var, names) = env(&DEVELOPER);
        let args: Vec<String> = ["--input", "picture /tmp/x.png", "--", "--remote-debugging-port=9222"].map(String::from).to_vec();
        let layout = decide(&exe, &home, &var, &names, &args);
        let app = root.join("Cadrega 3.app");
        assert_eq!(layout.kind, Kind::Bundle { app: app.clone() });
        assert_eq!(layout.runtime, NodeRuntime::Electron(layout.electron.clone()));
        assert_eq!(layout.app, app.join("Contents/Helpers/Cadrega 3 Helper.app/Contents/Resources/app"));
        assert_eq!(layout.data, home.join("Library/Application Support/app.cadrega.desktop"));
        assert_eq!(layout.folders, vec![("CADREGA_BOTS_DIR", layout.data.join("bots")), ("CADREGA_CHATS_DIR", home.join("Documents/Cadrega Chat"))]);
        assert!(!layout.check && layout.private.is_none());
        let kept: Vec<&str> = layout.kept.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(kept, vec!["CADREGA_DEMO", "CADREGA_NATIVE_COMPOSER", "CADREGA_NATIVE_TIMELINE"]);
        assert_eq!(layout.dropped.len(), DEVELOPER.len() - 3);
        let person: Vec<&str> = layout.person.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(person, vec!["ELECTRON_RUN_AS_NODE", "NODE_OPTIONS"]);
        // No argument at all but the doors; the helper is given nothing from outside.
        let taken = layout.arguments(args.clone());
        assert!(taken.shell.is_empty() && taken.helper.is_empty() && taken.refused == args);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_check_is_one_argument_in_a_folder_of_its_own() {
        let root = scratch("check");
        let exe = bundle(&root, "Cadrega 3");
        let home = root.join("home");
        let pairs = [("CADREGA_SHELL_QUIET", "0.02"), ("CADREGA_SHELL_SHIELD", "1"), ("CADREGA_USAGE", "0"), ("CADREGA_SHELL_CORE_FILE", "outside.txt"), ("CADREGA_DATA_DIR", "/tmp/check/data")];
        let (var, names) = env(&pairs);
        // Anywhere on the line: a bundle's line has no `--`.
        let args: Vec<String> = ["--", "--bundle-check"].map(String::from).to_vec();
        let layout = decide(&exe, &home, &var, &names, &args);
        assert!(layout.check);
        // Its switches are no more: nothing of the environment counts, under a check or not.
        assert!(layout.kept.is_empty() && layout.dropped.len() == pairs.len());
        // What it takes: headless, and the mock Keychain for its helper; nothing else.
        let taken = layout.arguments(args);
        assert_eq!((taken.shell, taken.helper, taken.refused), (vec!["--headless".to_string()], vec!["--use-mock-keychain".to_string()], vec!["--".to_string()]));
        let taken = layout.arguments(["--bundle-check", "--input", "--", "--input", "--review-marker", "--computer", "x"].map(String::from).to_vec());
        assert_eq!(taken.helper, vec!["--use-mock-keychain".to_string()], "nothing reaches the helper from outside");
        assert_eq!(taken.refused.len(), 6);
        // Its own folder: the home its children are given, and from it the names any start takes.
        let folder = root.join("cadrega-bundle-check-1-0011223344556677");
        let private = layout.clone().with_private(folder.clone());
        assert_eq!(private.home, folder.join("home"));
        assert_eq!(private.data, folder.join("home/Library/Application Support/app.cadrega.desktop"));
        assert_eq!(private.folders[1], ("CADREGA_CHATS_DIR", folder.join("home/Documents/Cadrega Chat")));
        assert!(private.describe().contains(&format!("check (--bundle-check) in {}", folder.display())));
        assert_ne!(private.data, layout.data, "never the installation's profile");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_window_on_a_computer_is_the_doors_to_judge() {
        let root = scratch("door");
        let exe = bundle(&root, "Cadrega 3");
        let layout = decide(&exe, &root.join("home"), &|_| None, &[], &[]);
        // The word after it is taken whatever it is: the door alone says whether it is a key.
        for key in ["A".repeat(43), "../../etc".into(), "--bundle-check".into()] {
            let taken = layout.arguments(vec!["--computer".into(), key.clone()]);
            assert_eq!(taken.shell, vec!["--computer".to_string(), key]);
            assert!(taken.helper.is_empty() && taken.refused.is_empty());
        }
        assert_eq!(layout.arguments(vec!["--computer".into()]).shell, vec!["--computer".to_string()]);
        // Not under a check.
        let check = decide(&exe, &root.join("home"), &|_| None, &[], &["--bundle-check".into()]);
        assert_eq!(check.arguments(["--bundle-check", "--computer", "k"].map(String::from).to_vec()).refused, vec!["--computer".to_string(), "k".to_string()]);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// This process's own temporary folder (Sol's sixth reading, the starter's decision 1): new,
    /// 0700, random, this user's; its sockets named in it, each once; what removes one of them goes
    /// through the folder it holds, and only a socket; anything outside it, nothing.
    #[test]
    fn a_runs_folder_is_its_own_and_only_its_own_sockets_are_removed() {
        use std::os::unix::fs::MetadataExt;
        let folder = run_folder().unwrap();
        let name = folder.file_name().unwrap().to_str().unwrap();
        let random = name.strip_prefix("cadrega-run-").unwrap();
        assert!(random.len() == 16 && random.bytes().all(|b| b.is_ascii_hexdigit()), "{name}");
        let meta = std::fs::symlink_metadata(folder).unwrap();
        assert!(meta.is_dir() && meta.mode() & 0o777 == 0o700);
        assert_eq!(run_folder().unwrap(), folder, "one folder for the process");
        let (one, two) = (own_socket("test").unwrap(), own_socket("test").unwrap());
        assert!(one != two && one.parent() == Some(folder) && one.as_os_str().len() < 104);
        // A socket of its own goes; a file of the same folder under a socket's name does not.
        drop(std::os::unix::net::UnixListener::bind(&one).unwrap());
        std::fs::write(&two, "not a socket").unwrap();
        remove_own_socket(&one);
        remove_own_socket(&two);
        assert!(std::fs::symlink_metadata(&one).is_err());
        assert_eq!(std::fs::read(&two).unwrap(), b"not a socket");
        let _ = std::fs::remove_file(&two);
        // A socket outside its folder is never its own: left as it is.
        let outside = std::env::temp_dir().join(format!("cadrega-outside-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&outside);
        std::fs::create_dir_all(&outside).unwrap();
        let foreign = outside.join("x.sock");
        drop(std::os::unix::net::UnixListener::bind(&foreign).unwrap());
        remove_own_socket(&foreign);
        assert!(std::fs::symlink_metadata(&foreign).is_ok());
        let _ = std::fs::remove_dir_all(outside);
    }

    /// What has content of the person (Sol's seventh and eighth readings): in the data folder's
    /// `run/shell/`, a new, empty, 0700 folder of this instance's own; nothing else there is
    /// touched (a killed one's leftovers, a link, a file of an older version all stay); a `run` that
    /// is a link is refused and what it leads to untouched; a name already there is never taken.
    #[test]
    fn content_lives_in_the_data_folder_and_nothing_found_there_is_touched() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let root = std::env::temp_dir().join(format!("cadrega-content-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let data = root.join("data");
        std::fs::create_dir_all(data.join("run/shell/0123456789abcdef/stills")).unwrap();
        std::fs::write(data.join("run/shell/0123456789abcdef/stills/chat.png"), "a page").unwrap();
        std::fs::write(data.join("run/shell/build-report.txt"), "an older version's file").unwrap();
        let outside = root.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("keep"), "leave this alone").unwrap();
        std::os::unix::fs::symlink(&outside, data.join("run/shell/link")).unwrap();
        let made = private::take_content(&std::fs::File::open(&data).unwrap(), &data).unwrap();
        let mut left: Vec<String> = std::fs::read_dir(data.join("run/shell")).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        left.sort();
        let mut want = vec!["0123456789abcdef".to_string(), "build-report.txt".into(), "link".into(), made.path.file_name().unwrap().to_string_lossy().into_owned()];
        want.sort();
        assert_eq!(left, want, "everything found there stays, beside its own");
        assert_eq!(std::fs::read(data.join("run/shell/0123456789abcdef/stills/chat.png")).unwrap(), b"a page");
        assert_eq!(std::fs::read(outside.join("keep")).unwrap(), b"leave this alone");
        let meta = std::fs::symlink_metadata(&made.path).unwrap();
        assert!(meta.is_dir() && meta.mode() & 0o777 == 0o700 && made.path.parent() == Some(data.join("run/shell").as_path()));
        std::fs::write(made.path.join("still.png"), "its own").unwrap();
        private::remove(&made);
        assert!(std::fs::symlink_metadata(&made.path).is_err(), "its own goes, at its end");
        assert_eq!(std::fs::read(data.join("run/shell/build-report.txt")).unwrap(), b"an older version's file");
        // A `run` that is a link: refused, and nothing where it leads is touched.
        let other = root.join("other");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::create_dir_all(outside.join("shell")).unwrap();
        std::fs::write(outside.join("shell/someone's"), "leave this alone").unwrap();
        std::os::unix::fs::symlink(&outside, other.join("run")).unwrap();
        assert!(private::take_content(&std::fs::File::open(&other).unwrap(), &other).is_err());
        assert_eq!(std::fs::read(outside.join("shell/someone's")).unwrap(), b"leave this alone");
        // A name already there is never taken as one's own.
        std::fs::create_dir(root.join("there")).unwrap();
        std::fs::set_permissions(root.join("there"), std::fs::Permissions::from_mode(0o700)).unwrap();
        assert!(private::make_folder(&root, "there").is_err());
        let _ = std::fs::remove_dir_all(root);
    }

    /// THE rule for a picture's destination (Sol's eighth and ninth readings): an absolute path,
    /// directly in a folder this process made and holds (a check's scratch here), whose path still
    /// leads to that very folder; with it, the folder's identity the helper checks again. Nothing else:
    /// no relative path, no `..`, not the folder itself, not a folder inside it it did not make,
    /// nowhere outside; and a folder moved aside with another put at its path gets nothing.
    #[test]
    fn a_pictures_destination_is_absolute_and_in_a_folder_this_process_still_holds() {
        use std::os::unix::fs::MetadataExt;
        let shot = super::scratch("shot").unwrap();
        let run = run_folder().unwrap();
        assert!(shot.parent() == Some(run) && shot.is_dir());
        let inside = shot.join("tab_one.png");
        let meta = std::fs::metadata(&shot).unwrap();
        assert_eq!(destination(&inside), Some(Destination { path: inside.to_string_lossy().into_owned(), folder: format!("{}:{}", meta.dev(), meta.ino()) }));
        std::fs::create_dir(shot.join("inner")).unwrap();
        for refused in [
            std::path::PathBuf::from("tab_one.png"),
            std::path::PathBuf::from("./tab_one.png"),
            std::path::PathBuf::new(),
            shot.join("../../escaped.png"),
            run.to_path_buf(),
            shot.join("inner/tab_one.png"),
            std::env::temp_dir().join("tab_one.png"),
            std::path::PathBuf::from("/tmp/tab_one.png"),
        ] {
            assert_eq!(destination(&refused), None, "{}", refused.display());
        }
        assert_ne!(super::scratch("shot").unwrap(), shot, "a new folder each time");
        // Moved aside, another folder put at its path: no picture is written there any more, and a
        // file there is not removed through it.
        let moved = shot.with_extension("moved");
        std::fs::rename(&shot, &moved).unwrap();
        std::fs::create_dir(&shot).unwrap();
        std::fs::write(&inside, "a picture of the folder restored").unwrap();
        assert_eq!(destination(&inside), None);
        let identity = |path: &std::path::Path| std::fs::symlink_metadata(path).map(|m| format!("{}:{}", m.dev(), m.ino())).unwrap();
        remove_held_file(&inside, &identity(&inside));
        assert_eq!(std::fs::read(&inside).unwrap(), b"a picture of the folder restored");
        let _ = std::fs::remove_dir_all(&shot);
        let _ = std::fs::remove_dir_all(&moved);
        // A held folder's own picture, once read, goes through it, if it is still that very file; a
        // file restored at its name, a folder there, stay (Sol's tenth reading).
        let previews = super::scratch("previews").unwrap();
        std::fs::write(previews.join("a.png"), "read").unwrap();
        remove_held_file(&previews.join("a.png"), &identity(&previews.join("a.png")));
        assert!(!previews.join("a.png").exists());
        std::fs::write(previews.join("c.png"), "the helper's").unwrap();
        let published = identity(&previews.join("c.png"));
        std::fs::write(previews.join("restored"), "restored").unwrap();
        std::fs::rename(previews.join("restored"), previews.join("c.png")).unwrap();
        remove_held_file(&previews.join("c.png"), &published);
        assert_eq!(std::fs::read(previews.join("c.png")).unwrap(), b"restored");
        std::fs::create_dir(previews.join("b.png")).unwrap();
        remove_held_file(&previews.join("b.png"), &identity(&previews.join("b.png")));
        assert!(previews.join("b.png").is_dir());
    }

    #[test]
    fn a_checks_folder_is_its_own_and_nothing_else_is_ever_removed() {
        let temp = scratch("private");
        let made = private::make(&temp).unwrap();
        use std::os::unix::fs::PermissionsExt;
        for folder in [made.path.clone(), made.path.join("home")] {
            assert_eq!(std::fs::metadata(&folder).unwrap().permissions().mode() & 0o777, 0o700, "{}", folder.display());
        }
        assert!(made.path.file_name().unwrap().to_str().unwrap().starts_with(&format!("{}{}-", private::PREFIX, std::process::id())));
        // What the check made goes, contents and all (a link inside removed, never followed).
        let outside = temp.join("outside");
        std::fs::create_dir_all(outside.join("kept")).unwrap();
        std::fs::create_dir_all(made.path.join("home/Library/data")).unwrap();
        std::fs::write(made.path.join("home/Library/data/file"), "x").unwrap();
        std::os::unix::fs::symlink(&outside, made.path.join("home/link")).unwrap();
        // Another folder named as a check names one, of a process long gone: never touched.
        let other = temp.join(format!("{}999999-00", private::PREFIX));
        std::fs::create_dir_all(other.join("inside")).unwrap();
        let path = made.path.clone();
        private::remove(&made);
        assert!(!path.exists() && outside.join("kept").exists() && other.join("inside").exists());
        // Swapped before its end: the thing now at its path is left as it is.
        let made = private::make(&temp).unwrap();
        let path = made.path.clone();
        std::fs::rename(&path, temp.join("ours-renamed")).unwrap();
        std::fs::create_dir(&path).unwrap();
        std::fs::write(path.join("unrelated"), "leave this alone").unwrap();
        private::remove(&made);
        assert_eq!(std::fs::read_to_string(path.join("unrelated")).unwrap(), "leave this alone");
        // What it held was emptied through its descriptor (the renamed folder is the check's own).
        assert!(std::fs::read_dir(temp.join("ours-renamed")).unwrap().next().is_none());
        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn a_check_keeps_nothing_of_the_environment_but_the_two_marks() {
        let root = scratch("check-environment");
        let exe = bundle(&root, "Cadrega 3");
        let pairs = [("CODEX_HOME", "/elsewhere/codex"), ("CLAUDE_CONFIG_DIR", "/elsewhere/claude"), ("GROK_HOME", "/elsewhere/grok"), ("HTTPS_PROXY", "http://x:1"), ("CADREGA_DEMO", "1"), ("NODE_OPTIONS", "--require x"),
            ("CADREGA_COMPUTERS_TOKEN", "fixture"), ("CADREGA_IMPORT_TOKEN", "fixture")];
        let (var, names) = env(&pairs);
        let check = decide(&exe, &root.join("home"), &var, &names, &["--bundle-check".into()]);
        let kept: Vec<&str> = check.kept.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(kept, vec!["CADREGA_DEMO"]);
        let mut dropped = check.dropped.clone();
        dropped.sort();
        assert_eq!(dropped, vec!["CADREGA_COMPUTERS_TOKEN", "CADREGA_IMPORT_TOKEN", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "GROK_HOME", "HTTPS_PROXY", "NODE_OPTIONS"]);
        assert!(check.person.is_empty(), "a check carries no person's environment");
        // Without a check, the person's settings are left as they are (only CADREGA_* and bootstrap go).
        let plain = decide(&exe, &root.join("home"), &var, &names, &[]);
        assert_eq!(plain.dropped, vec!["CADREGA_COMPUTERS_TOKEN", "CADREGA_IMPORT_TOKEN", "NODE_OPTIONS"]);
        for name in ["CADREGA_COMPUTERS_TOKEN", "CADREGA_IMPORT_TOKEN"] {
            assert!(SET_FOR_CHILDREN.contains(&name));
            assert!(!plain.person.iter().any(|(key, _)| key == name));
        }
        let names: Vec<&str> = CHECK_ENVIRONMENT.iter().map(|(n, _)| *n).collect();
        assert_eq!(names, vec!["HOME", "TMPDIR", "PATH", "USER", "LOGNAME", "LANG"]);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn what_the_shell_sets_for_its_own_child_stays_and_bootstrap_goes() {
        let mut command = Command::new("/usr/bin/env");
        command.env("CADREGA_COMPUTER", "/x/pairing.json").env("CADREGA_DATA_DIR", "/x/window").env("NODE_EXTRA_CA_CERTS", "/x/ca.pem").env("SSL_CERT_FILE", "/x/ca.pem");
        strip_bootstrap(&mut command, std::iter::empty());
        let set: Vec<String> = command.get_envs().filter(|(_, v)| v.is_some()).map(|(k, _)| k.to_string_lossy().into_owned()).collect();
        assert_eq!(set, vec!["CADREGA_COMPUTER".to_string(), "CADREGA_DATA_DIR".to_string()]);
        for name in ["NODE_OPTIONS", "NODE_EXTRA_CA_CERTS", "NODE_TLS_REJECT_UNAUTHORIZED", "ELECTRON_RUN_AS_NODE", "DYLD_INSERT_LIBRARIES", "OPENSSL_CONF", "SSL_CERT_DIR"] {
            assert!(bootstrap(name), "{name}");
        }
        assert!(!bootstrap("PATH") && !bootstrap("CADREGA_COMPUTER") && !bootstrap("HOME"));
    }

    #[test]
    fn a_repository_honours_what_is_named_and_an_empty_name_is_none() {
        let root = scratch("repository");
        let exe = root.join("target/release/cadrega-shell");
        std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
        std::fs::write(&exe, "").unwrap();
        let pairs = [("CADREGA_ROOT", root.to_str().unwrap()), ("CADREGA_DATA_DIR", "/tmp/data"), ("NODE_OPTIONS", "--require x")];
        let (var, names) = env(&pairs);
        let layout = decide(&exe, Path::new("/Users/someone"), &var, &names, &["--shot".into(), "x.png".into()]);
        assert_eq!((layout.kind.clone(), layout.app.clone(), layout.data.clone()), (Kind::Repository, root.clone(), PathBuf::from("/tmp/data")));
        assert!(layout.folders.is_empty() && layout.dropped.is_empty() && layout.person.is_empty() && layout.passes("CADREGA_ROOT"));
        let taken = layout.arguments(["--shot", "x.png", "--", "--use-mock-keychain"].map(String::from).to_vec());
        assert_eq!((taken.shell.len(), taken.helper, taken.refused.len()), (2, vec!["--use-mock-keychain".to_string()], 0));
        let pairs = [("CADREGA_DATA_DIR", "")];
        let (var, names) = env(&pairs);
        assert_eq!(decide(&exe, Path::new("/Users/someone"), &var, &names, &[]).data, PathBuf::from("/Users/someone/Library/Application Support/Cadrega 3"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn repository_runtime_prefers_an_explicit_executable_and_falls_back_to_its_electron() {
        use std::os::unix::fs::PermissionsExt;
        let root = scratch("runtime");
        let node = root.join("custom node");
        let electron = root.join("custom electron");
        std::fs::write(&node, "").unwrap();
        let layout = |candidate: Option<&Path>, configured_electron: bool| {
            let var = |name: &str| match name {
                "CADREGA_ROOT" => Some(root.clone().into_os_string()),
                "CADREGA_NODE" => candidate.map(|p| p.as_os_str().to_owned()),
                "CADREGA_ELECTRON" if configured_electron => Some(electron.clone().into_os_string()),
                _ => None,
            };
            decide(&root.join("shell"), &root, &var, &[], &[])
        };
        std::fs::set_permissions(&node, std::fs::Permissions::from_mode(0o600)).unwrap();
        for candidate in [None, Some(Path::new("")), Some(Path::new("node")), Some(&root), Some(&node), Some(&root.join("missing"))] {
            assert_eq!(layout(candidate, true).runtime, NodeRuntime::Electron(electron.clone()));
        }
        let default = root.join("node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");
        assert_eq!(layout(None, false).runtime, NodeRuntime::Electron(default));
        std::fs::set_permissions(&node, std::fs::Permissions::from_mode(0o700)).unwrap();
        let selected = layout(Some(&node), true);
        assert_eq!(selected.runtime, NodeRuntime::Node(node));
        assert_eq!(selected.electron, electron);
        std::fs::remove_dir_all(root).unwrap();
    }

    /// The shell's Node children (the core, a Connect client, the broker) take the runtime whole:
    /// Electron as Node is told so, a standalone Node (CADREGA_NODE) never inherits the switch.
    #[test]
    fn a_runtime_command_sets_electron_as_node_only_for_electron() {
        let switch = |runtime: &NodeRuntime| runtime.command().get_envs()
            .find(|(name, _)| *name == "ELECTRON_RUN_AS_NODE").map(|(_, value)| value.map(OsString::from));
        let electron = NodeRuntime::Electron(PathBuf::from("/fixture/Electron"));
        let node = NodeRuntime::Node(PathBuf::from("/fixture/node"));
        assert_eq!(switch(&electron), Some(Some(OsString::from("1"))));
        assert_eq!(switch(&node), Some(None), "removed, never inherited from the shell");
        assert_eq!(node.command().get_program(), "/fixture/node");
        assert_eq!(electron.command().get_program(), "/fixture/Electron");
        for runtime in [node, electron] {
            let mut command = runtime.command();
            command.arg("service.mjs");
            assert!(command.get_args().eq(["--max-semi-space-size=8", "service.mjs"]));
            assert!(!command.get_envs().any(|(key, value)| key == "NODE_OPTIONS" && value.is_some()));
        }
    }

    #[test]
    fn node_compile_cache_uses_per_version_folder_and_respects_overrides() {
        let root = scratch("compile-cache");
        let exe = bundle(&root, "Cadrega 3");
        let home = root.join("home");
        let bundled = decide(&exe, &home, &|_| None, &[], &[]);
        let app_dir = &bundled.app;
        std::fs::create_dir_all(app_dir).unwrap();
        // Without versione.json, falls back to CARGO_PKG_VERSION.
        let fallback_version = option_env!("CARGO_PKG_VERSION").unwrap_or("dev");
        assert_eq!(node_compile_cache_dir(&bundled), bundled.data.join("cache/node-compile").join(fallback_version));
        // With versione.json, uses that release's exact version tag.
        std::fs::write(app_dir.join("versione.json"), "{\"versione\": \"20261212-083539-deadbeef\", \"dist\": {\"versione\": \"other\"}}\n").unwrap();
        assert_eq!(node_compile_cache_dir(&bundled), bundled.data.join("cache/node-compile/20261212-083539-deadbeef"));
        // Malformed or path-traversing versione.json is ignored and falls back safely.
        std::fs::write(app_dir.join("versione.json"), "{\"versione\": \"../escape\"}\n").unwrap();
        assert_eq!(node_compile_cache_dir(&bundled), bundled.data.join("cache/node-compile").join(fallback_version));

        let cache_env = |cmd: &Command| cmd.get_envs().find(|(k, _)| *k == "NODE_COMPILE_CACHE").and_then(|(_, v)| v.map(PathBuf::from));
        // Packaged bundle sets the per-version cache even if an external override was present.
        let mut cmd = Command::new("/fixture/Electron");
        configure_compile_cache(&mut cmd, &bundled, Some(std::ffi::OsStr::new("/external/cache")));
        assert_eq!(cache_env(&cmd), Some(node_compile_cache_dir(&bundled)));

        // Ephemeral --bundle-check skips NODE_COMPILE_CACHE.
        let checked = decide(&exe, &home, &|_| None, &[], &["--bundle-check".into()]);
        let mut cmd = Command::new("/fixture/Electron");
        configure_compile_cache(&mut cmd, &checked, None);
        assert_eq!(cache_env(&cmd), None);

        // Repository launch sets the cache by default and preserves explicit user overrides.
        let repo_exe = root.join("target/release/cadrega-shell");
        std::fs::create_dir_all(repo_exe.parent().unwrap()).unwrap();
        std::fs::write(&repo_exe, "").unwrap();
        let pairs = [("CADREGA_ROOT", root.to_str().unwrap()), ("CADREGA_DATA_DIR", "/tmp/cadrega-cache-data")];
        let (var, names) = env(&pairs);
        let repo = decide(&repo_exe, &home, &var, &names, &[]);
        let mut cmd = Command::new("/fixture/node");
        configure_compile_cache(&mut cmd, &repo, None);
        assert_eq!(cache_env(&cmd), Some(PathBuf::from("/tmp/cadrega-cache-data/cache/node-compile").join(fallback_version)));
        let mut overridden = Command::new("/fixture/node");
        configure_compile_cache(&mut overridden, &repo, Some(std::ffi::OsStr::new("/custom/v8-cache")));
        assert_eq!(cache_env(&overridden), None, "explicit user override stays untouched");
        let mut disabled = Command::new("/fixture/node");
        configure_compile_cache(&mut disabled, &repo, Some(std::ffi::OsStr::new("")));
        assert_eq!(cache_env(&disabled), None, "explicit empty override stays untouched");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_folder_that_only_looks_like_a_bundle_is_none() {
        let root = scratch("lookalike");
        let exe = bundle(&root, "Cadrega 3");
        // No helper's executable: not the structure bundle.mjs makes.
        std::fs::remove_file(root.join("Cadrega 3.app/Contents/Helpers/Cadrega 3 Helper.app/Contents/MacOS/Cadrega 3 Helper")).unwrap();
        assert!(bundle_of(&exe).is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_lists_do_not_overlap() {
        let packaged: Vec<&str> = PACKAGED.iter().map(|(n, _)| *n).collect();
        let lists: [&[&str]; 4] = [&packaged, INSTALLATION, SET_FOR_CHILDREN, REPOSITORY_ONLY];
        for (i, list) in lists.iter().enumerate() {
            for (j, other) in lists.iter().enumerate() {
                if i != j {
                    assert!(list.iter().all(|n| !other.contains(n)), "a name on two lists");
                }
            }
        }
    }

    #[test]
    fn the_writer_redacts_a_secret_split_across_reads() {
        log::secret("0123456789abcdef0123");
        let mut pending = b"shell: ready http://127.0.0.1:1 0123456789".to_vec();
        let first = log::tests_redact(&mut pending, false);
        pending.extend_from_slice(b"abcdef0123 pid 1\n");
        let rest = log::tests_redact(&mut pending, true);
        let all = String::from_utf8([first, rest].concat()).unwrap();
        assert_eq!(all, "shell: ready http://127.0.0.1:1 (secret) pid 1\n");
    }

    /// The developer's layout names its data folder and leaves the Bots' and chats' folders
    /// to the core's defaults (packages/core/src/bot-workspace.ts `defaultBotsRoot`,
    /// chat-workspace.ts `defaultChatsRoot`), and older Cadregas keep theirs on the same Macs:
    /// the app's folders must be none of those, nor inside them, nor hold them, compared
    /// without regard to case (macOS's disks do).
    #[test]
    fn the_app_never_meets_other_folders() {
        let root = scratch("names");
        let exe = bundle(&root, "Cadrega 3");
        let home = Path::new("/Users/someone");
        let layout = decide(&exe, home, &|_| None, &[], &[]);
        let lower = |path: &Path| PathBuf::from(path.to_string_lossy().to_lowercase());
        let theirs = [
            "Library/Application Support/Cadrega 3",
            "Library/Application Support/Cadrega 3/bots",
            "Documents/Cadrega 3",
            "Library/Application Support/cadrega",
            "Library/Application Support/cadrega-2",
            "Library/Application Support/cadrega-2-reset-backups",
            "Library/Logs/Cadrega",
            "Documents/Cadrega",
        ]
        .map(|folder| lower(&home.join(folder)));
        let log = log::file_in(home).parent().unwrap().to_path_buf();
        for ours in [layout.data.clone(), log].into_iter().chain(layout.folders.iter().map(|(_, path)| path.clone())).map(|path| lower(&path)) {
            for theirs in &theirs {
                assert!(ours != *theirs && !ours.starts_with(theirs) && !theirs.starts_with(&ours), "{} meets {}", ours.display(), theirs.display());
            }
        }
        let _ = std::fs::remove_dir_all(&root);
    }
}


#[cfg(test)]
#[test]
fn a_verified_version_supplies_its_own_desktop_and_electron_paths() {
    let folder = Path::new("/synthetic/versioni/20261119-204617-deadbeef");
    let data = "/synthetic/data";
    let supplied = |name: &str| match name {
        "CADREGA_ROOT" => Some("/synthetic/checkout".into()),
        "CADREGA_ELECTRON" => Some("/synthetic/other-electron".into()),
        "CADREGA_NODE" => Some("/bin/sh".into()),
        "CADREGA_DATA_DIR" => Some(data.into()),
        _ => None,
    };
    let layout = verified_install_layout(decide(&folder.join("cadrega-shell"), Path::new("/synthetic/home"), &supplied, &[], &[]), folder);
    assert_eq!(layout.app, folder);
    assert_eq!(layout.electron, folder.join("node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"));
    assert_eq!(layout.runtime, NodeRuntime::Electron(layout.electron.clone()));
    assert_eq!(layout.data, Path::new(data));
}

/// Cadrega Collaudo's admission (`collaudo`), on a fixture installation under a fixture account home.
#[cfg(test)]
mod collaudo_tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    struct Fixture {
        account: PathBuf,
        root: PathBuf,
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.account);
        }
    }

    fn private(folder: &Path) {
        std::fs::create_dir_all(folder).unwrap();
        std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700)).unwrap();
    }

    /// An installation as machine.sh makes it, under an account home of its own.
    fn installation(tag: &str) -> Fixture {
        let base = std::fs::canonicalize(std::env::temp_dir()).unwrap();
        let account = base.join(format!("collaudo-account-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&account);
        std::fs::create_dir_all(account.join("Library/Application Support")).unwrap();
        let root = account.join(collaudo::ROOT);
        for folder in collaudo::FOLDERS {
            private(&if folder.is_empty() { root.clone() } else { root.join(folder) });
        }
        std::fs::write(root.join(collaudo::MARKER), format!("{}\n", collaudo::MARKER)).unwrap();
        Fixture { account, root }
    }

    /// A bundle laid out as bundle.mjs lays it, with or without the Collaudo's marker.
    fn bundle(app: &Path, marked: bool) -> PathBuf {
        let name = app.file_stem().unwrap().to_str().unwrap().to_owned();
        let contents = app.join("Contents");
        std::fs::create_dir_all(contents.join("MacOS")).unwrap();
        std::fs::create_dir_all(contents.join("Resources")).unwrap();
        std::fs::write(contents.join("Info.plist"), "fixture").unwrap();
        let helper = contents.join(format!("Helpers/{name} Helper.app/Contents"));
        std::fs::create_dir_all(helper.join("MacOS")).unwrap();
        std::fs::write(helper.join("Info.plist"), "fixture").unwrap();
        std::fs::write(helper.join(format!("MacOS/{name} Helper")), "fixture").unwrap();
        if marked {
            std::fs::write(contents.join("Resources").join(collaudo::MARKER), format!("{}\n", collaudo::MARKER)).unwrap();
        }
        let executable = contents.join("MacOS").join(&name);
        std::fs::write(&executable, "fixture").unwrap();
        executable
    }

    fn decided(executable: &Path, account: &Path) -> Option<Result<Layout, String>> {
        let layout = decide(executable, account, &|_| None, &[], &[]);
        collaudo_decision(executable, &layout, Some(account))
    }

    #[test]
    fn a_collaudo_takes_its_folders_from_its_own_installation() {
        let fixture = installation("ok");
        let executable = bundle(&fixture.root.join("versions/20261121-050000-abcdef12/Cadrega Collaudo.app"), true);
        let layout = decided(&executable, &fixture.account).expect("recognised").expect("admitted");
        assert_eq!(layout.collaudo.as_deref(), Some(fixture.root.as_path()));
        assert_eq!(layout.data, fixture.root.join("data"));
        assert_eq!(layout.home, fixture.root.join("home"));
        assert_eq!(layout.folders, vec![("CADREGA_BOTS_DIR", fixture.root.join("data/bots")), ("CADREGA_CHATS_DIR", fixture.root.join("data/chats"))]);
        assert!(!layout.check && layout.person.is_empty());
        // Its folders made later by its core are fine once they are real folders of its own; and the
        // links it keeps by design: Chromium's own at the top of its profile, a command in .local/bin.
        std::fs::create_dir_all(fixture.root.join("data/chats")).unwrap();
        std::os::unix::fs::symlink("Mac-1", fixture.root.join("data/SingletonLock")).unwrap();
        std::os::unix::fs::symlink("4013078537433734661", fixture.root.join("data/SingletonCookie")).unwrap();
        std::os::unix::fs::symlink("/var/folders/23/x/T/scoped_dirQ/SingletonSocket", fixture.root.join("data/SingletonSocket")).unwrap();
        std::fs::create_dir_all(fixture.root.join("data/connect/identity")).unwrap();
        std::fs::write(fixture.root.join("data/connect/identity/connect-identity.json"), "{}").unwrap();
        // The agents' work, in the home and the working folders: links and second names are theirs
        // (a pnpm store's hard links, node_modules/.bin, a local clone), not read (review B5).
        std::os::unix::fs::symlink("/usr/bin/true", fixture.root.join("home/.local/bin/agent")).unwrap();
        std::fs::create_dir_all(fixture.root.join("home/.local/share/pnpm/store")).unwrap();
        std::fs::write(fixture.root.join("home/.local/share/pnpm/store/a"), "pkg").unwrap();
        std::fs::create_dir_all(fixture.root.join("data/workspace/app/node_modules/.bin")).unwrap();
        std::fs::hard_link(fixture.root.join("home/.local/share/pnpm/store/a"), fixture.root.join("data/workspace/app/node_modules/a")).unwrap();
        std::os::unix::fs::symlink("../a", fixture.root.join("data/workspace/app/node_modules/.bin/a")).unwrap();
        // The workspace beside `data`, where its chats start now: never read either.
        std::fs::create_dir_all(fixture.root.join("workspace/app/node_modules/.bin")).unwrap();
        std::fs::hard_link(fixture.root.join("home/.local/share/pnpm/store/a"), fixture.root.join("workspace/app/node_modules/b")).unwrap();
        std::os::unix::fs::symlink("../b", fixture.root.join("workspace/app/node_modules/.bin/b")).unwrap();
        std::os::unix::fs::symlink(&fixture.account, fixture.root.join("data/chats/elsewhere")).unwrap();
        std::fs::create_dir_all(fixture.root.join("home/.claude/projects")).unwrap();
        std::os::unix::fs::symlink(&fixture.account, fixture.root.join("home/.claude/projects/link")).unwrap();
        // An added account's home is read one level, as a default home: a plugin's clone inside it is its own.
        let account = fixture.root.join("home/.cadrega/claude-accounts/0123abcd/acct");
        std::fs::create_dir_all(account.join("plugins/clone")).unwrap();
        std::os::unix::fs::symlink(&fixture.account, account.join("plugins/clone/link")).unwrap();
        std::fs::write(account.join(".credentials.json"), "{}").unwrap();
        let gemini = fixture.root.join("home/.cadrega/antigravity/0123abcd/profile/antigravity-acp");
        std::fs::create_dir_all(&gemini).unwrap();
        std::fs::write(gemini.join("acp_token.json"), "{}").unwrap();
        std::fs::create_dir_all(fixture.root.join("home/.cadrega/antigravity/0123abcd/runtime/darwin-arm64/versions/1/node_modules/.bin")).unwrap();
        std::os::unix::fs::symlink("../x", fixture.root.join("home/.cadrega/antigravity/0123abcd/runtime/darwin-arm64/versions/1/node_modules/.bin/x")).unwrap();
        assert!(decided(&executable, &fixture.account).unwrap().is_ok());
        // All of data but the working folders is the Collaudo's state: the Wallet's sealed sign-ins,
        // usage, the pages' storage, whatever a later version adds (review B5, second reading).
        for (tag, place) in [("wallet", "data/wallet/sealed/token"), ("usage", "data/usage/ledger.sqlite"), ("pages", "data/Local Storage/leveldb/000003.log"), ("future", "data/something-new/deep/state.json")] {
            let path = fixture.root.join(place);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(fixture.account.join(tag), "external").unwrap();
            std::fs::hard_link(fixture.account.join(tag), &path).unwrap();
            assert!(decided(&executable, &fixture.account).unwrap().is_err(), "{place}: a second name refused");
            std::fs::remove_file(&path).unwrap();
        }
        // An account's own sign-in, and Gemini's one level further: never a link nor a second name.
        std::fs::remove_file(account.join(".credentials.json")).unwrap();
        std::os::unix::fs::symlink(fixture.account.join("wallet"), account.join(".credentials.json")).unwrap();
        assert!(decided(&executable, &fixture.account).unwrap().is_err(), "an account's sign-in as a link");
        std::fs::remove_file(account.join(".credentials.json")).unwrap();
        std::fs::remove_file(gemini.join("acp_token.json")).unwrap();
        std::fs::hard_link(fixture.account.join("wallet"), gemini.join("acp_token.json")).unwrap();
        assert!(decided(&executable, &fixture.account).unwrap().is_err(), "Gemini's sign-in with a second name");
        std::fs::remove_file(gemini.join("acp_token.json")).unwrap();
        assert!(decided(&executable, &fixture.account).unwrap().is_ok());
        // Chromium's names of another form, or anywhere but a profile's top, are links like any other.
        std::fs::remove_file(fixture.root.join("data/SingletonSocket")).unwrap();
        std::os::unix::fs::symlink(fixture.account.join("Library/Application Support"), fixture.root.join("data/SingletonSocket")).unwrap();
        assert!(decided(&executable, &fixture.account).unwrap().is_err());
        std::fs::remove_file(fixture.root.join("data/SingletonSocket")).unwrap();
        std::os::unix::fs::symlink("Mac-1", fixture.root.join("data/connect/SingletonLock")).unwrap();
        assert!(decided(&executable, &fixture.account).unwrap().is_err());
        std::fs::remove_file(fixture.root.join("data/connect/SingletonLock")).unwrap();
        // A Computer's mirror window («Apri») and its helper in this window (P1a, `in-window`) are
        // profiles: Chromium's own links at their tops, as it leaves them after a crash; nowhere deeper.
        let key = "A".repeat(43);
        let in_window = fixture.root.join(format!("data/computers/{key}/in-window"));
        std::fs::create_dir_all(in_window.join("Default")).unwrap();
        for at in [in_window.parent().unwrap().to_path_buf(), in_window.clone()] {
            std::os::unix::fs::symlink("Mac-2", at.join("SingletonLock")).unwrap();
            std::os::unix::fs::symlink("12", at.join("SingletonCookie")).unwrap();
        }
        assert!(decided(&executable, &fixture.account).unwrap().is_ok(), "Chromium's links at both profiles' tops");
        std::os::unix::fs::symlink(&fixture.account, in_window.join("Default/escape")).unwrap();
        assert!(decided(&executable, &fixture.account).unwrap().is_err(), "a link inside the in-window profile");
        std::fs::remove_file(in_window.join("Default/escape")).unwrap();
        std::fs::create_dir_all(in_window.join("Default/in-window")).unwrap();
        std::os::unix::fs::symlink("Mac-2", in_window.join("Default/in-window/SingletonLock")).unwrap();
        assert!(decided(&executable, &fixture.account).unwrap().is_err(), "an in-window folder elsewhere is no profile");
        std::fs::remove_file(in_window.join("Default/in-window/SingletonLock")).unwrap();
        std::fs::remove_file(in_window.join("SingletonCookie")).unwrap();
        std::fs::write(fixture.account.join("cookie"), "x").unwrap();
        std::fs::hard_link(fixture.account.join("cookie"), in_window.join("SingletonCookie")).unwrap();
        assert!(decided(&executable, &fixture.account).unwrap().is_err(), "a second name in the in-window profile");
        std::fs::remove_file(in_window.join("SingletonCookie")).unwrap();
        assert!(decided(&executable, &fixture.account).unwrap().is_ok());
        // An entry gone between its folder's reading and its own (another process of this Collaudo's
        // renamed or removed it) is nothing to refuse; one still there is judged as always.
        assert_eq!(collaudo::state_entry(&fixture.root.join("data/connect/roads/gone.json"), false), Ok(false));
        std::fs::create_dir_all(fixture.root.join("data/connect/roads")).unwrap();
        std::os::unix::fs::symlink(&fixture.account, fixture.root.join("data/connect/roads/link.json")).unwrap();
        assert!(collaudo::state_entry(&fixture.root.join("data/connect/roads/link.json"), false).is_err());
        std::fs::remove_file(fixture.root.join("data/connect/roads/link.json")).unwrap();
        // Its helper never meets the person's Keychain; the background start is taken, a check is not.
        let taken = layout.arguments(vec![collaudo::BACKGROUND.into(), CHECK_ARGUMENT.into()]);
        assert_eq!(taken.helper, CHECK_HELPER.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        assert_eq!(taken.refused, vec![CHECK_ARGUMENT.to_string()]);
        assert!(taken.shell.is_empty());
        // The log is in its home.
        assert!(log::file_in(&layout.home).starts_with(&fixture.root));
        // Every folder it names is apart from the person's app's places.
        for folder in [&layout.data, &layout.home, &fixture.root].into_iter().chain(layout.folders.iter().map(|(_, f)| f)) {
            assert!(collaudo::apart(folder, &fixture.account), "{}", folder.display());
        }
    }

    #[test]
    fn a_collaudo_anywhere_else_never_falls_through_to_a_bundles_folders() {
        let fixture = installation("where");
        // Its name alone, outside the installation (a copy in Applications).
        let copied = bundle(&fixture.account.join("Applications/Cadrega Collaudo.app"), false);
        assert!(decided(&copied, &fixture.account).expect("recognised by its name").is_err());
        // Its marker alone, renamed, in the installation's place.
        let renamed = bundle(&fixture.root.join("versions/v1/Cadrega 3.app"), true);
        assert!(decided(&renamed, &fixture.account).expect("recognised by its marker").is_err());
        // A version's name that is no plain name.
        let hidden = bundle(&fixture.root.join("versions/.v1/Cadrega Collaudo.app"), true);
        assert!(decided(&hidden, &fixture.account).unwrap().is_err());
        // In its place but not whole (no helper): never a repository's run on someone's folders.
        let app = fixture.root.join("versions/v2/Cadrega Collaudo.app");
        let half = bundle(&app, true);
        std::fs::remove_dir_all(app.join("Contents/Helpers")).unwrap();
        let refused = decided(&half, &fixture.account).expect("recognised").unwrap_err();
        assert!(refused.contains("not a whole bundle"), "{refused}");
        // Named in another case, or carrying only the identifier: recognised all the same, and refused there.
        let cased = bundle(&fixture.account.join("Applications/cadrega collaudo.app"), false);
        assert!(decided(&cased, &fixture.account).expect("recognised by its name in any case").is_err());
        let by_id = bundle(&fixture.account.join("Applications/Other.app"), false);
        std::fs::write(fixture.account.join("Applications/Other.app/Contents/Info.plist"), format!("<string>{}</string>", collaudo::ID)).unwrap();
        assert!(decided(&by_id, &fixture.account).expect("recognised by its identifier").is_err());
        // Started from a path that no longer resolves (moved away as it starts): never a bundle's folders.
        let gone = fixture.root.join("versions/v3/Cadrega Collaudo.app/Contents/MacOS/Cadrega Collaudo");
        let layout = decide(&gone, &fixture.account, &|_| None, &[], &[]);
        assert!(collaudo_decision(&gone, &layout, Some(&fixture.account)).expect("recognised by the path it was started from").is_err());
        // The person's app, unmarked and not so named: not a Collaudo, decided as before.
        let person = bundle(&fixture.account.join("Applications/Cadrega 3.app"), false);
        assert!(decided(&person, &fixture.account).is_none());
    }

    #[test]
    fn an_installation_not_as_its_installer_made_it_is_refused() {
        let cases: [(&str, fn(&Fixture)); 12] = [
            ("link", |f| {
                // A provider's home that leads to the person's.
                std::fs::create_dir_all(f.account.join(".claude")).unwrap();
                std::fs::remove_dir(f.root.join("home/.claude")).unwrap();
                std::os::unix::fs::symlink(f.account.join(".claude"), f.root.join("home/.claude")).unwrap();
            }),
            ("open", |f| std::fs::set_permissions(f.root.join("data"), std::fs::Permissions::from_mode(0o755)).unwrap()),
            ("missing", |f| std::fs::remove_dir(f.root.join("home/.gemini")).unwrap()),
            ("marker", |f| std::fs::remove_file(f.root.join(collaudo::MARKER)).unwrap()),
            ("wrong", |f| std::fs::write(f.root.join(collaudo::MARKER), "cadrega-collaudo-v0\n").unwrap()),
            ("claude", |f| std::os::unix::fs::symlink(f.account.join(".claude.json"), f.root.join("home/.claude.json")).unwrap()),
            ("chats", |f| {
                // The chats' folder, made later by the core, as a link to the person's.
                std::fs::create_dir_all(f.account.join("Documents/Cadrega Chat")).unwrap();
                std::os::unix::fs::symlink(f.account.join("Documents/Cadrega Chat"), f.root.join("data/chats")).unwrap();
            }),
            ("hardlink", |f| {
                std::fs::write(f.account.join(".claude.json"), "{}").unwrap();
                std::fs::hard_link(f.account.join(".claude.json"), f.root.join("home/.claude.json")).unwrap();
            }),
            // Sol's reading, points 1–3: the instance lock a second name of a file elsewhere (a
            // truncation would reach it), Connect's folder a link to someone's, a provider's sign-in
            // inside its home a link to the person's.
            ("lock", |f| {
                std::fs::create_dir_all(f.account.join("Documents/Cadrega-3/.cadrega")).unwrap();
                std::fs::write(f.account.join("Documents/Cadrega-3/.cadrega/shell.lock"), "external").unwrap();
                std::fs::hard_link(f.account.join("Documents/Cadrega-3/.cadrega/shell.lock"), f.root.join("data/shell.lock")).unwrap();
            }),
            ("connect", |f| {
                std::fs::create_dir_all(f.account.join("Documents/Cadrega-3/.cadrega/connect")).unwrap();
                std::os::unix::fs::symlink(f.account.join("Documents/Cadrega-3/.cadrega/connect"), f.root.join("data/connect")).unwrap();
            }),
            ("codex", |f| {
                std::fs::create_dir_all(f.account.join(".codex")).unwrap();
                std::fs::write(f.account.join(".codex/auth.json"), "{}").unwrap();
                std::os::unix::fs::symlink(f.account.join(".codex/auth.json"), f.root.join("home/.codex/auth.json")).unwrap();
            }),
            ("deep", |f| {
                // A second name deep in Connect's identity.
                std::fs::create_dir_all(f.root.join("data/connect/identity")).unwrap();
                std::fs::write(f.account.join("key"), "k").unwrap();
                std::fs::hard_link(f.account.join("key"), f.root.join("data/connect/identity/connect-identity.json")).unwrap();
            }),
        ];
        for (tag, spoil) in cases {
            let fixture = installation(tag);
            let executable = bundle(&fixture.root.join("versions/v1/Cadrega Collaudo.app"), true);
            assert!(decided(&executable, &fixture.account).unwrap().is_ok(), "{tag}: whole first");
            spoil(&fixture);
            assert!(decided(&executable, &fixture.account).unwrap().is_err(), "{tag}: refused");
        }
    }

    #[test]
    fn the_person_s_places_are_never_apart() {
        let account = Path::new("/Users/someone");
        for place in collaudo::PERSON {
            let folder = account.join(place);
            assert!(!collaudo::apart(&folder, account), "{place}");
            assert!(!collaudo::apart(&folder.join("inside"), account), "{place}/inside");
        }
        assert!(!collaudo::apart(Path::new("/Applications/Cadrega 3.app/Contents"), account));
        assert!(!collaudo::apart(&account.join("library/application support/APP.CADREGA.DESKTOP"), account), "case");
        assert!(!collaudo::apart(&account.join("Library"), account), "holds them");
        let root = account.join(collaudo::ROOT);
        for folder in collaudo::FOLDERS {
            assert!(collaudo::apart(&root.join(folder), account), "{folder}");
        }
    }

    /// Dispositivo's toolchain (`data/device-tools`, packages/core/src/device/DeviceToolchain.ts)
    /// holds state beside its packages (`state`, `screenshots`, `agent-device/hosts/local.json` with
    /// its daemon token): it is read whole, as the rest of `data`. The one link excused is a `.bin`
    /// entry an older version's `npm install` left in a tool's own tree, pointing at a regular file
    /// inside that same tree's `node_modules`; every other link there refuses the start.
    #[test]
    fn the_collaudo_reads_the_device_tools_but_their_own_bin_links() {
        assert!(!collaudo::WORK.contains(&"data/device-tools"), "Dispositivo's folder holds state: never unread work");
        let fixture = installation("device-tools");
        let executable = bundle(&fixture.root.join("versions/20261121-050000-abcdef12/Cadrega Collaudo.app"), true);
        let starts = || decided(&executable, &fixture.account).unwrap();
        assert!(starts().is_ok());
        let tools = fixture.root.join("data/device-tools");
        let refused = |link: &Path, target: &str, why: &str| {
            std::fs::create_dir_all(link.parent().unwrap()).unwrap();
            std::os::unix::fs::symlink(target, link).unwrap();
            assert!(decided(&executable, &fixture.account).unwrap().is_err(), "{why}: {}", link.display());
            std::fs::remove_file(link).unwrap();
            assert!(decided(&executable, &fixture.account).unwrap().is_ok(), "gone again: {}", link.display());
        };

        // A legacy npm tree: its .bin entry pointing inside its own node_modules is accepted.
        let modules = tools.join("expo-device-hub/0.22.1/node_modules");
        std::fs::create_dir_all(modules.join(".bin")).unwrap();
        std::fs::create_dir_all(modules.join("expo-device-hub/dist/server")).unwrap();
        std::fs::write(modules.join("expo-device-hub/dist/server/cli.mjs"), "export {};").unwrap();
        std::os::unix::fs::symlink("../expo-device-hub/dist/server/cli.mjs", modules.join(".bin/expo-device-hub")).unwrap();
        // agent-device's tree, beside agent-device's own state, and a scoped package's.
        let agent = tools.join("agent-device/0.21.36/node_modules");
        std::fs::create_dir_all(agent.join(".bin")).unwrap();
        std::fs::create_dir_all(agent.join("agent-device/bin")).unwrap();
        std::fs::write(agent.join("agent-device/bin/agent-device.mjs"), "export {};").unwrap();
        std::os::unix::fs::symlink("../agent-device/bin/agent-device.mjs", agent.join(".bin/agent-device")).unwrap();
        let scoped = tools.join("@scope/tool/1.0.0-rc.1/node_modules");
        std::fs::create_dir_all(scoped.join(".bin")).unwrap();
        std::fs::create_dir_all(scoped.join("@scope/tool")).unwrap();
        std::fs::write(scoped.join("@scope/tool/cli.js"), "x").unwrap();
        std::os::unix::fs::symlink("../@scope/tool/cli.js", scoped.join(".bin/tool")).unwrap();
        std::fs::create_dir_all(tools.join("agent-device/hosts")).unwrap();
        std::fs::write(tools.join("agent-device/hosts/local.json"), "{\"daemonAuthToken\":\"t\"}").unwrap();
        assert!(starts().is_ok(), "package-local .bin links inside node_modules are accepted");

        // A .bin link leading out of its node_modules: refused, however it is written.
        std::fs::write(tools.join("expo-device-hub/0.22.1/outside.mjs"), "x").unwrap();
        refused(&modules.join(".bin/out"), "../../outside.mjs", "a .bin link out of node_modules");
        refused(&modules.join(".bin/abs"), "/usr/bin/true", "an absolute .bin link elsewhere");
        refused(&modules.join(".bin/state"), "../../../../state/x", "a .bin link into the state");
        refused(&modules.join(".bin/self"), "./self", "a .bin link to itself");
        refused(&modules.join(".bin/dir"), "../expo-device-hub", "a .bin link to a folder");
        refused(&modules.join(".bin/dangling"), "../missing/cli.mjs", "a .bin link to nothing");
        refused(&modules.join(".bin/chain"), "expo-device-hub", "a .bin link to another .bin link");
        refused(&tools.join("expo-device-hub/0.22.1/node_modules/expo-device-hub/escape"), "/etc", "a link inside a package, not in .bin");
        refused(&tools.join("expo-device-hub/0.22.1/node_modules/x/node_modules/.bin/y"), "../../../expo-device-hub/dist/server/cli.mjs", "a nested .bin");
        // A .bin entry through a linked package folder resolves out of node_modules: refused.
        let outside = fixture.account.join("outside-tool");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("cli.js"), "x").unwrap();
        std::os::unix::fs::symlink(&outside, modules.join("linked")).unwrap();
        assert!(starts().is_err(), "a linked package folder is refused itself");
        std::fs::remove_file(modules.join("linked")).unwrap();

        // Any link in the state folders: refused, even one shaped as a .bin entry.
        refused(&tools.join("agent-device/hosts/local.json.link"), "local.json", "a link in agent-device/hosts");
        refused(&tools.join("agent-device/hosts/1.0.0/node_modules/.bin/x"), "../../x", "a link deep in agent-device/hosts");
        refused(&tools.join("state/link"), "/tmp", "a link in device-tools/state");
        refused(&tools.join("state/1.0.0/node_modules/.bin/x"), "../x", "a .bin-shaped link in device-tools/state");
        refused(&tools.join("screenshots/shot.png"), "/etc/passwd", "a link in device-tools/screenshots");
        refused(&tools.join("screenshots/1.0.0/node_modules/.bin/x"), "../x", "a .bin-shaped link in device-tools/screenshots");
        refused(&tools.join("agent-device/link"), "hosts", "a link at agent-device's top");
        // The daemon's token file with a second name: refused, the folder is read.
        std::fs::hard_link(tools.join("agent-device/hosts/local.json"), fixture.account.join("token-copy")).unwrap();
        assert!(starts().is_err(), "a second name of agent-device/hosts/local.json");
        std::fs::remove_file(fixture.account.join("token-copy")).unwrap();
        assert!(starts().is_ok());
    }

    /// Where its chats start is beside `data`, never in it: a window on another Mac never reaches the
    /// data folder (packages/core/src/server.ts `remoteReserved`), so another Mac's launcher could not
    /// make a chat there (seen on the mini, 22 November). Verified at every start, as every folder the
    /// installer makes; the workspace of installations made before stays, as unread work.
    #[test]
    fn the_collaudo_workspace_is_beside_its_data() {
        assert!(collaudo::FOLDERS.contains(&collaudo::WORKSPACE));
        let workspace = Path::new(collaudo::WORKSPACE);
        assert_eq!(workspace.components().count(), 1, "inside the installation, beside data");
        assert!(!workspace.starts_with("data") && !collaudo::FOLDERS.contains(&"data/workspace"));
        assert!(collaudo::WORK.contains(&"data/workspace"), "the chats of installations made before stay where they are");
        let source = include_str!("installation.rs");
        let body = &source[source.find("fn collaudo_environment(").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        assert!(body.contains("std::env::set_current_dir(root.join(collaudo::WORKSPACE))"), "its core starts there: its default folder");
    }

    #[test]
    fn the_collaudo_environment_is_its_list() {
        let names: Vec<&str> = COLLAUDO_ENVIRONMENT.iter().map(|(name, _)| *name).collect();
        for name in ["HOME", "PATH", "TMPDIR", "CLAUDE_CONFIG_DIR", "CADREGA_NATIVE_COMPOSER", "CADREGA_DEMO"] {
            assert!(names.contains(&name), "{name}");
        }
        let source = include_str!("installation.rs");
        let body = &source[source.find("fn collaudo_environment(").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        let set: Vec<&str> = body.match_indices("set_var(\"").map(|(at, _)| {
            let rest = &body[at + 9..];
            &rest[..rest.find('"').unwrap()]
        }).collect();
        let mut listed = names.clone();
        listed.sort();
        let mut set = set;
        set.sort();
        assert_eq!(set, listed, "every variable set is listed, and only those");
    }
}
