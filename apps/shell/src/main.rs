//! Cadrega's window, drawn natively (docs/shell.md). Electron runs beside it in helper mode,
//! with the core and the web content this window shows by its layers.
//!
//!   cargo run --release -p cadrega-shell
//!
//! The repository (its node_modules and dist) is found from `CADREGA_ROOT`, or two folders
//! up from where it runs; in the packaged app (scripts/shell/bundle.mjs, installation.rs), Electron and the app
//! are the bundle's. `CADREGA_DATA_DIR` chooses the data, as for the Electron app. What
//! follows `--` on the command line is given to the helper. `--headless` runs the core and
//! the helper, supervised as with the window, and no window
//! (scripts/shell/resilience-check.mjs).
//!
//!   cargo run --release -- --kit [text|primitives|theme|icons] [--shot out.png] [--measure]
//!
//! opens the kit's gallery instead (kit/gallery.rs).
//!
//!   cargo run --release -- --fixture scene.json [--shot out.png]
//!
//! draws the window from a file instead of a core and its helper (fixture.rs). For the checks:
//! `--chat <id>`, `--open …`, `--input "<steps>"` (script.rs), `--shot out.png [seconds]`,
//! `--menus` (app.rs); their window is 1450 × 950, or `CADREGA_SHELL_SIZE=<w>x<h>`.
//!
//!   cargo run --release -- --timeline-proto <transcript> [--width 760] [--theme dark|light] [--geometry out.json] [--shot out.png]
//!
//! lays a transcript's messages out natively and writes their geometry (timeline/check.rs).
//!
//!   cargo run --release -- --drop <file> [--shot out.png 12]
//!
//! drops the file on the chat in front as the Finder would, through the window's drag view
//! (dnd.rs), and says what the page answered.

// The objc macros test a `cargo-clippy` feature this crate does not have.
#![allow(unexpected_cfgs)]

// What the shell says never panics for an output that cannot be written: std's `eprintln!`, `eprint!`,
// `println!` and `print!` do. A window on a Computer gives its stderr to its log (window_log.rs), a
// pipe its helper shares: Node makes that pipe non-blocking for all who hold it, so a burst the
// logger has not read yet makes a write fail (EAGAIN), and std's macros panic on it. On the main
// thread, in a frame, that panic cannot unwind: the window ended so on 2026-11-21, on a trace of
// 1,024 lines written with `eprint!`. A line lost, never the window.
// These shadow std's four for the whole crate (defined before its modules); `dbg!` and the four
// called by their path (`std::eprintln!`) are not used: `say.rs` reads the sources and fails if
// they are, here and in the crates the shell links.
macro_rules! eprintln {
    ($($arg:tt)*) => {{
        use std::io::Write as _;
        let _ = writeln!(std::io::stderr(), $($arg)*);
    }};
}
macro_rules! println {
    ($($arg:tt)*) => {{
        use std::io::Write as _;
        let _ = writeln!(std::io::stdout(), $($arg)*);
    }};
}
macro_rules! eprint {
    ($($arg:tt)*) => {{
        use std::io::Write as _;
        let _ = write!(std::io::stderr(), $($arg)*);
    }};
}
macro_rules! print {
    ($($arg:tt)*) => {{
        use std::io::Write as _;
        let _ = write!(std::io::stdout(), $($arg)*);
    }};
}

mod composer;
mod goal;
mod accessibility;
mod app;
mod artifact_thumbs;
mod bot;
mod call;
mod references;
mod broker;
mod chrome;
mod chrome_motion;
mod column;
mod collaudo;
mod computer_hold;
#[allow(dead_code)] // P1a: read by the spawner and the composer per Computer, which wait for the form-«b» trial.
mod computer_helpers;
mod remote_tab;
mod computers_view;
mod core;
mod window_log;
mod deck;
/// The native deck of the agents' pages (on unless CADREGA_NATIVE_PIP=0): its state, rules, window and drawing.
#[allow(dead_code)]
mod pip;
mod dnd;
mod drag_freeze;
mod env;
mod faces;
mod find;
mod fixture;
mod floating;
mod front;
mod glass;
mod header;
mod helper;
mod ime;
mod installation;
mod installed;
mod instance;
mod keyboard;
mod keys;
mod kit;
mod launcher;
mod layout;
mod model;
mod notch;
mod paired;
mod pano;
mod pano_morph;
mod pinch;
mod poses;
mod veil;
mod motion;
mod orchestra_mark;
mod panel;
mod platform;
mod popover;
mod protocol;
mod rail;
mod refresh;
mod residency;
#[cfg(test)]
mod baseline;
#[cfg(test)]
mod say;
mod script;
mod seen;
mod shell;
mod wallet_bridge;
mod shield;
mod shield_control;
mod shield_root;
mod shot;
mod sight;
mod switches;
mod side;
mod side_pictures;
mod side_round;
mod sidebar;
mod signals;
mod splash;
mod quit;
mod surface_policy;
mod surface_watch;
mod surfaces;
mod switch;
mod textfield;
mod timeline;
mod tab_engine;
mod tips;
mod titlebar;
mod update;
mod window_state;
mod windows;
mod workspace;
mod zoom;

use core::ShellArg;
use futures::StreamExt;
use gpui::{App, Bounds, TitlebarOptions, Window, WindowBounds, WindowOptions, actions, point, prelude::*, px, size};
use helper::{Event, Helper, Pieces};
use shell::Shell;

actions!(cadrega, [Quit, Next, Prev, Open, Close]);

fn instance_folder() -> String {
    core::data_dir().map_or_else(|| "this window's folder".into(), |folder| folder.display().to_string())
}

fn installed_command(args: &[String]) -> std::io::Result<String> {
    let exe = std::env::current_exe()?.canonicalize()?;
    match args {
        [mode, root] if mode == "--development-build-id" =>
            installed::development_build_id(&exe, std::path::Path::new(root)),
        [mode] if mode == "--write-development-receipt" => installed::write_development_receipt(&exe),
        [mode, rest @ ..] if mode == "--verify-installed" => {
            let root = installed::installation_root(&exe)?;
            if let [pid] = rest {
                let pid: u32 = pid.parse().map_err(std::io::Error::other)?;
                if pid != std::os::unix::process::parent_id() {
                    return Err(std::io::Error::other("verification must be started by the launcher"));
                }
                let names = std::env::vars_os().filter_map(|(name, _)| name.into_string().ok());
                let layout = installation::init();
                if !installed::ordinary_request(&[], names, &layout.data) {
                    return Err(std::io::Error::other("an installed launch cannot use a check profile"));
                }
                if instance::show_if_running(&layout.data, || installed::check_installation_metadata(&exe, &root))? {
                    return Ok("installed-raised".into());
                }
                return Ok(format!("installed-ready {}", installed::launch_proof(&exe, &root, pid, &layout.data)?));
            }
            if rest.is_empty() {
                installed::verify_receipt(&exe, &root)?;
                return Ok("installed-ready".into());
            }
            Err(std::io::Error::other("expected at most one launcher PID"))
        }
        _ => Err(std::io::Error::other("invalid installation command")),
    }
}

fn main() {
    // GPUI times each frame through `gpui_util::measure` (vendor/gpui/src/window.rs), which, with
    // ZED_MEASUREMENTS set in the environment, writes a line a frame with std's own `eprintln!`: a
    // crate of the registry, past the shadows at the top of this file. Nothing of Cadrega's sets
    // it; taken out here, first thing, before anything reads it and before any thread exists, so
    // an environment that has it cannot end the window on a line (say.rs checks this is here).
    unsafe { std::env::remove_var("ZED_MEASUREMENTS"); }
    // The cold start's clock (splash.rs): what its log's times count from.
    splash::mark_start();
    // Where the shell runs from, decided first (installation.rs): from a bundle, what another
    // Cadrega left in the environment is taken out before anything reads it (nothing is read of the
    // line here but whether it asks for a check, and nothing is made).
    let raw: Vec<String> = std::env::args().skip(1).collect();
    if matches!(raw.first().map(String::as_str), Some("--verify-installed" | "--development-build-id" | "--write-development-receipt")) {
        let result = installed_command(&raw);
        match result {
            Ok(line) => { println!("{line}"); std::process::exit(0); }
            Err(error) => { println!("installed-refused: {error} [cadrega-installed-preflight-v3]"); std::process::exit(shield::VIOLATION); }
        }
    }
    let installation = installation::init();
    // A Collaudo's scripts asking its running shell (collaudo.rs): nothing of the app starts.
    if let Some(root) = &installation.collaudo
        && raw.first().is_some_and(|word| word == installation::collaudo::CONTROL)
    {
        match collaudo::control(&installation.data, root, &raw[1..]) {
            Ok(answer) => println!("{answer}"),
            Err(error) => {
                eprintln!("collaudo: {error}");
                std::process::exit(1);
            }
        }
        return;
    }
    if let Some(root) = &installation.collaudo { switches::start_collaudo_focus(root); }
    // Started by a Collaudo's scripts: in the background, nothing of it on any screen, theirs to
    // close (collaudo.rs), until the person takes it over.
    let background = installation.collaudo.is_some() && installation::collaudo::background(&raw);
    let shielded = shield::init(installation, &raw);
    // The proof is for this launcher's exec only, before threads or children exist.
    unsafe { std::env::remove_var(installed::LAUNCH_PROOF); }
    let installation = installation::layout();
    if let Some(key) = window_log::installed_key() {
        return window_log::serve(&key);
    }
    if !installation.packaged() && raw.first().is_some_and(|word| word == installation::CHECK_ARGUMENT) {
        eprintln!("bundle-check: the executable is outside a bundle");
        std::process::exit(2);
    }
    // What the command line asks of Connect, decided here, before anything else is read of it
    // (core.rs `connect_request`, with a bundle's exact shapes and a check's refusal:
    // `connect_request_from`): a line that names `--computer` or `--window-log` in any other shape
    // than the two accepted ends with status 2 and its reason, never as this Mac's own app. The one
    // judge of a key: the bundle's own list (installation.rs) routes the two words without judging them.
    match core::connect_request_from(&raw, installation.packaged()) {
        Err(why) => {
            eprintln!("computer: {why}; nothing opens");
            std::process::exit(2);
        }
        // `--window-log <key>`: the logger of a window on another Computer (window_log.rs), started
        // by that window's shell; nothing of the app starts.
        Ok(core::ConnectRequest::Logger(key)) => return window_log::serve(&key),
        // `--computer <key> …`: this process is a window on another Computer, opened and held by its
        // door (core.rs `open_door`, computer_hold.rs `open_window`); refused, it ends with the
        // refusal's status (2 at the door, 3 at the hold) and its one line, writing nothing in the
        // profile it does not hold.
        Ok(core::ConnectRequest::Window(key)) => {
            if let Err(refusal) = core::open_door(&key) {
                eprintln!("computer: {}; this window does not open", refusal.why);
                std::process::exit(refusal.code);
            }
        }
        Ok(core::ConnectRequest::None) => {}
    }
    // A Collaudo's own window says who it is for (collaudo.rs), never a window on another Computer:
    // one the person has claimed does not start in the background.
    if let Some(root) = &installation.collaudo
        && core::window().is_none()
        && let Err(why) = collaudo::started(root, background)
    {
        eprintln!("collaudo: {why}; it does not start");
        std::process::exit(3);
    }
    // Then the command line, read once: the shell's own words, its helper's.
    let arguments = installation.arguments(raw);
    // A check is the one word: asked for with anything else, it is no check that can be trusted,
    // and it ends before anything is made.
    if installation.check && !arguments.refused.is_empty() {
        eprintln!("installation: arguments a bundle does not take: {}", arguments.refused.join(" "));
        std::process::exit(2);
    }
    // The line accepted: a check begins in its own folder, with its own environment (installation.rs).
    let installation = installation::begin_check();
    // The log: this Mac's own app's from now. A window on another Computer has its own, in its
    // folder, once it is up (window_log.rs); until then what it says reaches whoever started it.
    if core::window().is_none() {
        installation::log::start(installation);
    }
    if !arguments.refused.is_empty() {
        eprintln!("installation: arguments a bundle does not take: {}", arguments.refused.join(" "));
    }
    let mut args = arguments.shell;
    // A window's own two words are its door's, taken: what follows is the shell's (Connect's
    // allow-list, `ShellArg::validate`).
    if core::window().is_some() {
        args.drain(..2);
    }
    let switches = arguments.helper;
    // `--timeline-proto <file>`: the native timeline's text prototype (timeline/check.rs),
    // alone in a window of its own; the shell's own start is not touched.
    if let Some(options) = timeline::check::Options::parse(&args) {
        return timeline::check::run(options);
    }
    // `--timeline-list`: the native list on the corpus, read from a core of its own
    // (timeline/listcheck.rs).
    if let Some(options) = timeline::listcheck::Options::parse(&args) {
        return timeline::listcheck::run(options);
    }
    // `--timeline-a11y`: the native list on the corpus as a screen reader reads it, through
    // the AX API (timeline/access/check.rs).
    if let Some(options) = timeline::access::check::Options::parse(&args) {
        return timeline::access::check::run(options);
    }
    // The pages' `-webkit-font-smoothing: antialiased` (design.css `body`), for the chrome too:
    // no stem darkening (vendor/CADREGA.md). `CADREGA_FONT_SMOOTHING=1` draws as GPUI does.
    gpui::FONT_SMOOTHING.store(std::env::var("CADREGA_FONT_SMOOTHING").as_deref() == Ok("1"), std::sync::atomic::Ordering::Relaxed);
    // `--shot out.png [seconds]`: the window's own picture after a while, then quit.
    let shot = ShellArg::SHOT.timed(&args, 6.);
    // `--chat <id>`: the chat in front at start.
    let chat = ShellArg::CHAT.value(&args).cloned();
    // `--input "wait 6000; move 1200 25; rdown 1200 25"`: input for the checks (script.rs).
    let input = ShellArg::INPUT.value(&args).map(|s| script::parse(s));
    // A picture starts with the pointer away from the window, wherever the person's is.
    let input = match (&shot, input) {
        (Some(_), steps) => Some([script::away()].into_iter().chain(steps.unwrap_or_default()).collect()),
        (None, steps) => steps,
    };
    // `--a11y out.txt [seconds]`: what a screen reader reads of the window after a while, through
    // the AX API on this process, and each page's tree as the helper reads it from the same
    // token (with CADREGA_SHELL_CHECK=1); then quit.
    let a11y = ShellArg::A11Y.timed(&args, 8.);
    if a11y.is_some() {
        accessibility::force();
    }
    // `--open settings|search|pano|"pano pano-new pano-close"|card|view-menu|project-menu|chat-menu|bot-panel|floating|floating-reduced|<keys>`:
    // something opened at start, or keys pressed (`cmd-= cmd-=`), for the checks.
    let open = ShellArg::OPEN.value(&args).cloned();
    // `--menus`: the menu bar as AppKit has it, printed once the window is up, then quit.
    let print_menus = ShellArg::MENUS.present(&args);
    // `--bench <scenario> [--bench-wait] [--bench-out path]`: the moves made and measured (bench.rs).
    let bench = ShellArg::BENCH.present(&args).then(|| ShellArg::BENCH.value(&args).cloned().unwrap_or_else(|| "all".into()));
    let bench_wait = ShellArg::BENCH_WAIT.present(&args);
    let bench_out = ShellArg::BENCH_OUT.value(&args).cloned().unwrap_or_else(|| "bench-shell.json".into());
    // `--drop <path>`: that file dropped on the chat in front, as the Finder would (dnd.rs).
    let drop = ShellArg::DROP.value(&args).cloned();
    let pieces = Pieces::find();
    let headless = ShellArg::HEADLESS.present(&args);
    let gallery = ShellArg::KIT.present(&args);
    // `--fixture scene.json`: no helper, no core; the window drawn from the file.
    let fixture = ShellArg::FIXTURE.value(&args).map(|path| match fixture::Scene::read(path) {
        Ok(scene) => scene,
        Err(error) => panic!("--fixture: {error}"),
    });
    if shielded && (headless || (!gallery && fixture.is_none())) {
        pieces.require_shield();
    }
    // A check rather than the person's window: it keeps no frame, and stops on data in use.
    let check = headless || shot.is_some() || bench.is_some() || a11y.is_some() || print_menus;
    // The cold start's splash (splash.rs): only this Mac's own window, opened by the person; a
    // check asks for it by name. Its picture starts compiling now, while the rest starts.
    let splash_launch = splash::Launch {
        check: check || installation.check,
        fixture: fixture.is_some(),
        gallery,
        shielded,
        background,
        remote: core::window().is_some(),
    };
    // Never a Collaudo in the background, not even asked for by name: its window is shown only
    // when the person takes it over (app.rs `show`), with no splash to start then.
    let splash_hides = !background && splash::wanted(splash_launch, std::env::var("CADREGA_SHELL_SPLASH").ok().as_deref());
    // This process's own temporary folder (its sockets) is in the system's per-user one, never where
    // the environment points: without it the app says so and does not start (installation.rs
    // `run_folder`).
    if let Err(error) = installation::run_folder() {
        eprintln!("cadrega: {error}; Cadrega does not start");
        std::process::exit(78);
    }
    // One shell per data folder (instance.rs): a second window brings the first to the
    // front and goes; a check started on a folder in use stops.
    let mut instance = None;
    if core::window().is_some() || (!gallery && fixture.is_none()) {
        // A window on another Computer claims its folder through the folder its door holds.
        let claimed = match core::window() {
            Some(window) => instance::claim_in(window.dir(), &window.folder),
            None if let Some(root) = &installation.collaudo => instance::claim_collaudo(root),
            None => instance::claim(&core::app_data_dir()),
        };
        match claimed {
            Ok(instance::Claim::First(held, asked)) => {
                // This Mac's app has the data folder: it owns the log too, and rotates it. A window
                // on another Computer has its own folder, and its own log there.
                if core::window().is_none() {
                    installation::log::own();
                    // The developer's launcher's log, when it is this shell's output (window_log.rs `avvio`).
                    window_log::avvio::rotate_at_start();
                }
                instance = Some((held, asked));
                // A window on another Computer, up: what it says (and what its helper and its client
                // say) goes to its own log from here (window_log.rs), no longer to the helper that
                // opened it, which reads it only until now to say why a window could not open.
                if let Some(key) = core::window_key() {
                    window_log::start(&key);
                    if shield::enabled() { shield::log_verified_image(); }
                }
            }
            // A second launch hands over to the shell that has this folder, or ends with an error:
            // never 0 for a window that was not brought forward (D3).
            // Started by a Collaudo's scripts, it never brings the one running forward: it goes.
            Ok(instance::Claim::Running(socket)) if !check && !shielded && !background => match instance::show(&socket) {
                Ok(()) => return,
                Err(error) => {
                    eprintln!("instance: Cadrega has {} but does not answer ({error}); nothing was brought forward", instance_folder());
                    std::process::exit(4);
                }
            },
            // A check on a folder in use stops, with 0: the shell that has it is there. For a
            // window on a Computer, a folder held by a shell that does not answer is the same
            // failure of its instance as for «Apri» (4), never 0 (GPT-6.2 Astra's tenth reading).
            Ok(instance::Claim::Running(socket)) => {
                if core::window().is_some() && !instance::answers(&socket) {
                    eprintln!("instance: Cadrega has {} but does not answer; this check does not run", instance_folder());
                    std::process::exit(4);
                }
                return eprintln!("instance: another Cadrega has {}", instance_folder());
            }
            Err(error) if core::window().is_some() || installation.collaudo.is_some() => {
                eprintln!("instance: {error}; this window does not open");
                std::process::exit(4);
            }
            Err(error) => eprintln!("instance: {error}; another Cadrega on this data would not be noticed"),
        }
    }
    // A polite stop (SIGTERM, SIGINT, SIGHUP) from here on ends the shell as ⌘Q does (signals.rs):
    // the window's own quit, or the headless loop's end; a second one ends it at once.
    let stops = match signals::install() {
        Ok(stops) => Some(stops),
        Err(error) => {
            eprintln!("cadrega: a stop asked by a signal cannot be heard ({error}): it ends the shell at once");
            None
        }
    };
    if installation.check {
        let Some((_held, asked)) = instance.as_mut() else {
            eprintln!("bundle-check: no instance lock");
            std::process::exit(1);
        };
        return bundle_headless_run(&pieces, installation, asked, stops);
    }
    if headless {
        let environment = futures::executor::block_on(env::read().wait());
        return headless_run(&pieces, &switches, &environment, stops);
    }
    // The splash's picture starts compiling now, while the rest of the app starts: past the
    // hand-over to a running instance and the headless runs, so only a window that opens pays it.
    if splash_hides {
        splash::prepare();
    }
    let mut stops = stops;
    let mut window_broker = broker::WindowBroker::for_window(
        core::app_data_dir(), instance.is_some() && core::window().is_none(), column::enabled(),
    );
    let mut keeper = window_broker.as_ref().zip(instance.as_ref())
        .map(|(broker, (held, _))| computers_view::Keeper::new(broker.data(), held.holder()));
    let mut fixture = fixture;
    // The login shell's environment, read while the window opens (env.rs).
    let mut prestarted = if shielded && !gallery && fixture.is_none() {
        let environment = futures::executor::block_on(env::read().wait());
        let (helper, messages) = Helper::start(&pieces, &switches, &environment);
        if !helper.wait_for_shield(|| stops.as_mut().is_some_and(|stops| stops.try_recv().is_ok())) {
            eprintln!("shield: stopped before the helper acknowledged");
            futures::executor::block_on(helper.flush_before_exit());
            return;
        }
        Some(((helper, messages), environment))
    } else {
        None
    };
    let mut environment = (!shielded && fixture.is_none()).then(env::read);
    // A Collaudo in the background launches out of the Dock and the app switcher (its bundle is an
    // LSUIElement app, bundle.mjs): GPUI does not make it Regular; app.rs does, when the person takes it over.
    let application = if background { shield::application().in_background() } else { shield::application() };
    // The Dock's icon clicked with no window shown: the window comes back.
    application.on_reopen(app::show);
    application.run(move |cx: &mut App| {
        if shielded {
            shield::check("launched");
        }
        // A polite stop quits as ⌘Q does: the same `cx.quit()`, so the helper and the core end as on
        // a normal quit and the run and content folders go at exit (signals.rs).
        if let Some(mut stops) = stops.take() {
            cx.spawn(async move |cx| {
                if let Some(signal) = stops.next().await {
                    eprintln!("cadrega: {} asked the app to quit: it quits as with ⌘Q", signals::name(signal));
                    let _ = cx.update(app::flush_quit);
                }
            })
            .detach();
        }
        // The person's own look as this Mac's core saved it (shell.rs `SavedLook`), read before the
        // window opens: its first frame, and the splash over it, stand on their ground (#050505 if
        // that is theirs) rather than on Cadrega's grey until the core is up. Not a fixture's window
        // (drawn from its file; or the kit gallery), nor a window on another Computer
        // (another core's folder).
        let mut saved_look = (!gallery && fixture.is_none() && core::window().is_none()).then(|| shell::SavedLook::read(&core::app_data_dir()));
        cadrega_i18n::init_runtime_locale();
        if let Some(saved) = &saved_look {
            cadrega_i18n::apply_language_preference(saved.appearance.as_ref().and_then(|a| a.language.as_deref()));
        }
        kit::init(cx);
        cx.bind_keys(textfield::bindings());
        if composer::host::enabled() { cx.bind_keys(composer::editor::bindings()); }
        app::init(cx);
        if let Some((held, mut asked)) = instance.take() {
            cx.spawn(async move |cx| {
                while let Some(request) = asked.next().await {
                    // A Collaudo's scripts: ⌘Q without a question (app.rs).
                    if request == instance::Request::Quit {
                        let _ = cx.update(app::unattended_quit);
                        continue;
                    }
                    // A shielded window (a check on someone's Mac) never takes the focus, not even
                    // for another launch: that it was asked is said instead.
                    if shielded {
                        eprintln!("instance: another launch asked this window to show");
                    } else {
                        let _ = cx.update(app::show);
                    }
                }
            })
            .detach();
            // Held for the app's life, let go at quit: its socket goes with it.
            let mut held = Some(held);
            cx.on_app_quit(move |_| {
                held.take();
                async {}
            })
            .detach();
        }
        if gallery {
            let page = ShellArg::KIT.value(&args);
            kit::gallery::open(cx, page.map(String::as_str), shot.clone().map(|(path, _)| path), ShellArg::MEASURE.present(&args));
            return;
        }
        accessibility::install();
        // Where the last launch left the window (window_state.rs); a check's picture at the
        // size it is compared at.
        let (mut default, min) = (size(px(1450.), px(950.)), size(px(800.), px(600.)));
        if shielded {
            eprintln!("shield pid {}: neutralized: restore and save ordinary window state", std::process::id());
        }
        let kept = !shielded && !check && fixture.is_none();
        // `CADREGA_SHELL_SIZE=<w>x<h>`: a check's window at another size than 1450 × 950.
        if !kept && let Some((w, h)) = std::env::var("CADREGA_SHELL_SIZE").ok().and_then(|v| v.split_once('x').and_then(|(w, h)| Some((w.parse::<f32>().ok()?, h.parse::<f32>().ok()?)))) {
            default = size(px(w.max(800.)), px(h.max(600.)));
        }
        let (display_id, bounds) = if kept { window_state::opening(default, min, cx) } else { (None, WindowBounds::Windowed(Bounds::centered(None, default, cx))) };
        // A Collaudo in the background never opens full screen (a Space of its own, which macOS
        // would show): windowed, and full screen once the person takes it over (app.rs `show`).
        let bounds = match bounds {
            WindowBounds::Fullscreen(frame) if background => {
                collaudo::full_screen_later();
                WindowBounds::Windowed(frame)
            }
            other => other,
        };
        let handle = cx.open_window(
            WindowOptions {
                window_bounds: Some(bounds),
                display_id,
                titlebar: Some(TitlebarOptions {
                    // The app's name (the bundle's), and a window on another Computer named by it in
                    // the Window menu and Mission Control.
                    title: Some(core::title(core::computer_name()).into()),
                    appears_transparent: true,
                    traffic_light_position: Some(point(px(18.), px(18.))),
                }),
                window_min_size: Some(min),
                // Measured, it takes nobody's focus; nor does a picture for the checks, which
                // leaves the person's keyboard in the app they are in; nor a shielded check.
                focus: !background && takes_focus(bench.is_some(), shot.is_some(), shielded, std::env::var_os("CADREGA_SHELL_ACTIVATE").is_some()),
                // A Collaudo in the background: its window is made but never shown, until the person
                // takes it over (app.rs `person_took_over`). With the splash, made hidden too, and
                // shown below once the splash's first frame is on it: never an empty frame.
                show: !background && !splash_hides,
                ..Default::default()
            },
            |window, cx| {
                // The app's zoom, read before the first frame so the chrome never jumps to it.
                let zoom_level = zoom::level(core::data_dir().as_deref());
                window.set_zoom(zoom::factor(zoom_level));
                // The core and the helper start once the environment they start in is read;
                // the window shows meanwhile.
                let (helper, _) = Helper::none();
                let fixture = fixture.take();
                let keeper = keeper.take();
                let window_broker = window_broker.take();
                let saved_look = saved_look.take();
                let system = window.appearance();
                let view = cx.new(|cx| {
                    let mut shell = Shell::new(helper, cx);
                    if let Some(saved) = saved_look {
                        shell.adopt_saved_look(saved, system);
                    }
                    shell.zoom = zoom_level;
                    if let Some(keeper) = keeper {
                        shell.sidebar.computers = keeper.read();
                        shell.launch.restore = chat.is_none() && shell.sidebar.computers.launch.was_in_launcher;
                        shell.sidebar.keeper = Some(keeper);
                    }
                    if let Some(scene) = fixture {
                        shell.load_fixture(scene);
                    }
                    // `--chat <id>`, or a paired Computer's `<pin>/chat/<id>`: that one comes in front
                    // once its Computer is live (paired.rs `wanted`). A Computer's new chat
                    // (`<pin>/new`) never comes in front from the command line, only by a gesture
                    // (its row in «Lavora in»): this Mac's new chat is in front instead.
                    match chat.as_deref().map(|text| (text, front::Front::parse(text))) {
                        Some((text, Some(front))) if front.draft_on().is_some() => {
                            eprintln!("--chat: {text:?} is a Computer's new chat, which only a gesture brings in front: this Mac's new chat instead");
                        }
                        Some((_, Some(front))) if front.paired().is_some() => {
                            if window_broker.is_some() { shell.paired.wanted = front.chat().cloned(); }
                        }
                        Some((_, Some(front))) => {
                            if front.chat().is_some() { shell.launch_arrival(&front); }
                            shell.current = front;
                        }
                        Some((text, None)) => eprintln!("--chat: {text:?} names no chat"),
                        None => {}
                    }
                    shell.bench = bench.as_ref().map(|_| shell::bench::Bench::new());
                    shell
                });
                #[cfg(feature = "frame-probe")]
                if shielded && std::env::var("CADREGA_CHECK_FRAME_COUNTS").as_deref() == Ok("1") {
                    gpui::frame_probe::start(window.window_handle().window_id(), view.entity_id());
                }
                window.focus(&view.read(cx).focus);
                if shot.is_some() {
                    popover::PICTURE.store(true, std::sync::atomic::Ordering::Relaxed);
                }
                // A shielded check, like a picture, takes only the script's input. The system
                // pointer passes through the window; the script sends its events directly.
                if shot.is_some() || shielded {
                    use objc::{msg_send, sel, sel_impl};
                    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
                    if let Ok(RawWindowHandle::AppKit(h)) = HasWindowHandle::window_handle(window).map(|h| h.as_raw()) {
                        unsafe {
                            let ns: cocoa::base::id = msg_send![h.ns_view.as_ptr() as cocoa::base::id, window];
                            let _: () = msg_send![ns, setIgnoresMouseEvents: cocoa::base::YES];
                        }
                    }
                }
                // `CADREGA_SHELL_QUIET=<alpha>` with a check: over the others, at that opacity,
                // never the focus or the pointer: in sight (its pages are not frozen) while the
                // person works in front of another app.
                // A shielded window (`CADREGA_SHELL_SHIELD`) with a script takes it too.
                if shielded && let Some(alpha) = std::env::var("CADREGA_SHELL_QUIET").ok().and_then(|a| a.parse::<f64>().ok()) {
                    timeline::listcheck::quiet(window, alpha);
                }
                view.update(cx, |shell, cx| {
                    shell.install_drags(window, cx);
                    shell.install_pinch(window, cx);
                    shell.install_popovers(window, cx);
                    if let Some(path) = drop.clone() {
                        shell.drop_check(path, window, cx);
                    }
                });
                let presses = view.read(cx).accessibility.presses();
                let environment = environment.take();
                let prestarted = prestarted.take();
                view.update(cx, |_, cx| {
                    if kept {
                        window_state::keep(window, cx);
                    }
                    cx.spawn_in(window, async move |this, cx| {
                        let ((helper, mut messages), environment) = if let Some(prestarted) = prestarted {
                            prestarted
                        } else {
                            let Some(environment) = environment else { return };
                            let environment = environment.wait().await;
                            (Helper::start(&pieces, &switches, &environment), environment)
                        };
                        if this.update(cx, |this, cx| {
                            this.helper = std::sync::Arc::new(helper);
                            app::retain_helper(this.helper.clone(), cx);
                        }).is_err() {
                            return;
                        }
                        // The Connect broker starts once this Mac's core is up, not beside it: at a
                        // cold start the two no longer contend for the CPU and the disk. A window
                        // that opens on a paired Computer has it at once; a slow core holds it back
                        // at most `BROKER_AT_THE_LATEST`, so the paired Computers stay reachable.
                        let mut broker_later = None;
                        if let Some(broker) = window_broker {
                            if this.update(cx, |this, _| broker_wanted_now(this)).unwrap_or(true) {
                                start_broker(&this, broker, &pieces, &switches, &environment, cx);
                            } else {
                                broker_later = Some(broker);
                            }
                        }
                        let mut broker_deadline = broker_later.is_some().then(|| cx.background_executor().timer(BROKER_AT_THE_LATEST));
                        loop {
                            let event = match (broker_later.take(), broker_deadline.as_mut()) {
                                (Some(broker), Some(deadline)) => match futures::future::select(messages.next(), deadline).await {
                                    futures::future::Either::Left((event, _)) => {
                                        broker_later = Some(broker);
                                        event
                                    }
                                    futures::future::Either::Right(_) => {
                                        start_broker(&this, broker, &pieces, &switches, &environment, cx);
                                        continue;
                                    }
                                },
                                (later, _) => {
                                    broker_later = later;
                                    messages.next().await
                                }
                            };
                            let Some(event) = event else { break };
                            if matches!(event, Event::Message(protocol::FromHelper::QuitRequest, _)) {
                                let _ = gpui::AsyncApp::update(cx, app::request_quit);
                                continue;
                            }
                            let core_ready = matches!(event, Event::CoreReady { .. });
                            let _ = this.update_in(cx, |this, window, cx| {
                                // Applied now, on this thread, only if each page it names is still
                                // the one that said it (helper.rs `Event::current`, review F1).
                                let Some(event) = event.current(&this.helper) else { return };
                                app::heard(this, &event, cx);
                                match event {
                                    Event::Message(message, _) => this.receive(message, window, cx),
                                    Event::CoreReady { url, token } => this.native_core_ready(url, token, window, cx),
                                    Event::Lost => this.helper_lost(cx),
                                    // A Collaudo in the background asks nothing (collaudo.rs): its log says
                                    // why, and it quits as its scripts' quit does.
                                    Event::AdmissionFailed if collaudo::background() => {
                                        eprintln!("collaudo: its pages cannot open (the helper's admission failed); it quits without a question");
                                        app::quit_unasked(cx);
                                    }
                                    Event::AdmissionFailed => {
                                        crate::splash::abort("the pages cannot open");
                                        let read = window.prompt(gpui::PromptLevel::Critical, cadrega_i18n::t("shell.launcher.cadregaCantOpenPages"),
                                            Some(cadrega_i18n::t("shell.launcher.runInstallaShToReinstall")), &[cadrega_i18n::t("shell.launcher.quit")], cx);
                                        cx.spawn(async move |_, cx| {
                                            let _ = read.await;
                                            let _ = cx.update(|cx| cx.quit());
                                        }).detach();
                                    }
                                    Event::CoreStopped(code) => {
                                        crate::splash::abort("the core stopped");
                                        app::core_stopped(code, check, cx);
                                    }
                                }
                            });
                            // The core up and its first answers on their way: the broker's turn.
                            if core_ready && let Some(broker) = broker_later.take() {
                                start_broker(&this, broker, &pieces, &switches, &environment, cx);
                            }
                        }
                        // The helper gone before its core said it was up: the broker all the same.
                        if let Some(broker) = broker_later.take() {
                            if let Some(deadline) = broker_deadline {
                                deadline.await;
                            }
                            start_broker(&this, broker, &pieces, &switches, &environment, cx);
                        }
                    })
                    .detach();
                    // A reader starting to ask the window: a frame, which builds the tree.
                    let mut wakes = accessibility::wakes();
                    cx.spawn_in(window, async move |this, cx| {
                        while wakes.next().await.is_some() {
                            let _ = this.update(cx, |_: &mut Shell, cx| cx.notify());
                        }
                    })
                    .detach();
                    // A control of the chrome pressed by a screen reader.
                    if let Some(mut presses) = presses {
                        cx.spawn_in(window, async move |this, cx| {
                            while let Some(key) = presses.next().await {
                                let _ = this.update_in(cx, |this: &mut Shell, window, cx| {
                                    if let Some(press) = this.accessibility.press(&key) {
                                        press(this, window, cx);
                                        cx.notify();
                                    }
                                });
                            }
                        })
                        .detach();
                    }
                    if let Some((path, after)) = a11y.clone() {
                        cx.spawn_in(window, async move |this, cx| {
                            cx.background_executor().timer(std::time::Duration::from_millis((after * 1000.) as u64)).await;
                            // The chat's page has the keyboard, as after a click in it: the focus is read there.
                            let _ = this.update(cx, |this: &mut Shell, cx| {
                                let chat = format!("chat:{}", this.current.text());
                                this.press_keyboard(Some(&chat));
                                cx.notify();
                            });
                            cx.background_executor().timer(std::time::Duration::from_millis(300)).await;
                            // From another thread, as an assistive technology reads it.
                            let pages = this.update(cx, |this: &mut Shell, _| this.accessibility.read_at()).unwrap_or_default();
                            let (sender, tree) = futures::channel::oneshot::channel();
                            std::thread::spawn(move || sender.send(accessibility::describe(&pages)));
                            let mut lines = tree.await.unwrap_or_default();
                            let asked: Vec<(u64, String)> = this
                                .update(cx, |this: &mut Shell, _| {
                                    let mut read = this.accessibility.read();
                                    // The native timeline's islands, grafted inside its root.
                                    let islands: Vec<String> = this.native_islands().into_iter().filter(|id| !read.contains(id)).collect();
                                    read.extend(islands);
                                    read.into_iter()
                                        .zip(1..)
                                        .map(|(id, reference)| {
                                            this.helper.send(&protocol::ToHelper::CheckDescribe { reference, id: id.clone(), depth: 14 });
                                            (reference, id)
                                        })
                                        .collect()
                                })
                                .unwrap_or_default();
                            for _ in 0..100 {
                                if this.update(cx, |this: &mut Shell, _| asked.iter().all(|(r, _)| this.checks.contains_key(r))).unwrap_or(true) {
                                    break;
                                }
                                cx.background_executor().timer(std::time::Duration::from_millis(50)).await;
                            }
                            for (reference, id) in asked {
                                lines.push(format!("--- {id}, as the helper reads it from its token:"));
                                let answer = this.update(cx, |this: &mut Shell, _| this.checks.remove(&reference)).ok().flatten();
                                match answer {
                                    Some(serde_json::Value::Array(list)) => lines.extend(list.iter().map(|l| l.as_str().unwrap_or_default().to_string())),
                                    other => lines.push(format!("{other:?} (is CADREGA_SHELL_CHECK=1 set?)")),
                                }
                            }
                            let _ = std::fs::write(&path, lines.join("\n") + "\n");
                            eprintln!("a11y {path}: {} lines", lines.len());
                            let _ = cx.update(|_, cx| cx.quit());
                        })
                        .detach();
                    }
                    if let Some(open) = open.clone() {
                        cx.spawn_in(window, async move |this, cx| {
                            cx.background_executor().timer(std::time::Duration::from_secs(3)).await;
                            let _ = this.update_in(cx, |this: &mut Shell, window, cx| match open.as_str() {
                                "settings" => this.open_settings(None, cx),
                                // `settings:moveset`: on that section.
                                section if section.starts_with("settings:") => this.open_settings(Some(section["settings:".len()..].to_string()), cx),
                                "pano" => this.pano_open(cx),
                                // The Panoramica's "+" and a new chat's ×, by word, in order (its bar is in the
                                // titlebar's band, where AppKit keeps a script's presses): `pano pano-new pano-new`.
                                words if words.split_whitespace().all(|w| matches!(w, "pano" | "pano-new" | "pano-close")) => {
                                    for word in words.split_whitespace() {
                                        match word {
                                            "pano" => this.pano_open(cx),
                                            "pano-new" => this.new_space(cx),
                                            _ => {
                                                if let Some(id) = this.current.local().map(str::to_string) {
                                                    this.close_space(&id, cx);
                                                }
                                            }
                                        }
                                    }
                                }
                                // The chrome's popovers, for the checks: a card, a menu.
                                "card" | "view-menu" | "project-menu" | "chat-menu" | "bot-menu" | "activity" => this.chrome_check(&open, window, cx),
                                // A Bot's panel opened, the floating chat open on its chat.
                                "bot-panel" | "floating" | "floating-reduced" => this.windows_check(&open, cx),
                                // Keys pressed in the window, as its bindings take them: `cmd-= cmd-=`.
                                keys if keys.contains('-') => keys.split_whitespace().for_each(|k| _ = app::press(k, cx)),
                                _ => this.shortcut("k", true, false, false, false, cx),
                            });
                        })
                        .detach();
                    }
                    if print_menus {
                        cx.spawn_in(window, async move |_, cx| {
                            cx.background_executor().timer(std::time::Duration::from_secs(4)).await;
                            // Validated as opening them would, then read.
                            app::validate_menus();
                            cx.background_executor().timer(std::time::Duration::from_millis(300)).await;
                            let _ = cx.update(|window, cx| print!("{}", app::describe_menus(window, cx)));
                            let _ = cx.update(|_, cx| cx.quit());
                        })
                        .detach();
                    }
                    if let Some(steps) = input.clone() {
                        // A check's script has the pointer: the person's crossing the window is not it.
                        // `CADREGA_SHELL_SHIELD=1`: so for a window that is measured, not pictured
                        // (a bench's: the person looking at it moved what it measured).
                        if check || shielded {
                            script::SHIELD.store(true, std::sync::atomic::Ordering::Relaxed);
                        }
                        cx.spawn_in(window, async move |this, cx| script::run(steps, this, cx).await).detach();
                    }
                    if shot.is_some() {
                        // GPUI draws on the display's beat only while the window is seen: a picture
                        // taken on a locked screen, another Space or behind other windows asks for
                        // its frames itself, as AppKit's own display would.
                        // Asked outside the window's update: AppKit draws it there and then, and a
                        // frame drawn while the window is in use finds it taken and loses what was
                        // asked of that frame (a title's marquee, a fold's motion, stopped on it).
                        cx.spawn_in(window, async move |_, cx| {
                            loop {
                                cx.background_executor().timer(std::time::Duration::from_millis(40)).await;
                                let view = cx.update(|window, _| {
                                    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
                                    match HasWindowHandle::window_handle(window).map(|h| h.as_raw()) {
                                        Ok(RawWindowHandle::AppKit(h)) => h.ns_view.as_ptr() as usize,
                                        _ => 0,
                                    }
                                });
                                let Ok(view) = view else { break };
                                if view != 0 {
                                    shot::draw_frame(view as cocoa::base::id);
                                }
                            }
                        })
                        .detach();
                    }
                    if let Some(scenario) = bench.clone() {
                        let out = bench_out.clone();
                        cx.spawn_in(window, async move |this, cx| shell::bench::run(this, cx, scenario, bench_wait, out).await).detach();
                    }
                    if let Some((path, after)) = shot.clone() {
                        cx.spawn_in(window, async move |this, cx| {
                            let wait = |cx: &mut gpui::AsyncWindowContext, ms: u64| cx.background_executor().timer(std::time::Duration::from_millis(ms));
                            wait(cx, (after * 1000.) as u64).await;
                            // The window's own picture, then each surface's, laid where it is.
                            // Its parts in a new private folder of this process's own (installation.rs
                            // `scratch`), never beside the picture the check named, which is written once,
                            // at the end; without one, no picture.
                            let Ok(dir) = crate::installation::scratch("shot") else {
                                eprintln!("shot: no folder of its own for the picture's parts: no picture");
                                let _ = cx.update(|_, cx| cx.quit());
                                return;
                            };
                            let base = dir.join("window.png").to_string_lossy().to_string();
                            let view = |window: &mut Window| {
                                use raw_window_handle::{HasWindowHandle, RawWindowHandle};
                                match HasWindowHandle::window_handle(window).map(|h| h.as_raw()) {
                                    Ok(RawWindowHandle::AppKit(h)) => h.ns_view.as_ptr() as cocoa::base::id,
                                    _ => std::ptr::null_mut(),
                                }
                            };
                            // What the window paints, over nothing where it is glass, as the web build's
                            // own picture has its page: the material out of sight for a few frames, so
                            // the window server composes the window without it.
                            let _ = cx.update(|window, _| glass::hide_material(view(window), true));
                            // A window covered by the person's own (a check runs beside their work)
                            // draws no frames (sight.rs): its picture would be of when it was last
                            // uncovered. One frame drawn now, asked of AppKit outside any update
                            // (GPUI's frame callback updates the window through the app), so the
                            // picture is of this moment, and nothing shows over the person's screen.
                            let windows: Vec<usize> = cx
                                .update(|_, cx| {
                                    cx.windows()
                                        .into_iter()
                                        .filter_map(|h| h.update(cx, |_, w, _| view(w) as usize).ok())
                                        .filter(|v| *v != 0)
                                        .collect()
                                })
                                .unwrap_or_default();
                            for v in windows {
                                shot::draw_frame(v as cocoa::base::id);
                            }
                            wait(cx, 200).await;
                            let width = cx
                                .update(|window, _| {
                                    let view = view(window);
                                    if !view.is_null() {
                                        shot::window(view, &base);
                                    }
                                    f32::from(window.viewport_size().width)
                                })
                                .unwrap_or(0.);
                            let _ = cx.update(|window, _| glass::hide_material(view(window), false));
                            // `CADREGA_SHELL_EVAL=<script>` (with CADREGA_SHELL_CHECK=1): what each page shown
                            // answers to it, printed before the pictures.
                            if let Ok(script) = std::env::var("CADREGA_SHELL_EVAL") {
                                let asked: Vec<(u64, String)> = this
                                    .update(cx, |this: &mut Shell, _| {
                                        let ids: Vec<String> = this.surfaces.ids().filter(|id| this.surfaces.placed(id).is_some()).cloned().collect();
                                        ids.into_iter()
                                            .zip(1000..)
                                            .map(|(id, reference)| {
                                                this.helper.send(&protocol::ToHelper::CheckEval { reference, id: id.clone(), script: script.clone() });
                                                (reference, id)
                                            })
                                            .collect()
                                    })
                                    .unwrap_or_default();
                                wait(cx, 1500).await;
                                for (reference, id) in asked {
                                    let answer = this.update(cx, |this: &mut Shell, _| this.checks.remove(&reference)).ok().flatten();
                                    eprintln!("eval {id}: {answer:?}");
                                }
                            }
                            let asked = this.update(cx, |this: &mut Shell, _| this.capture_surfaces(&dir)).unwrap_or_default();
                            for _ in 0..60 {
                                let done = this.update(cx, |this: &mut Shell, _| asked.iter().all(|(id, ..)| this.captured.contains_key(id))).unwrap_or(true);
                                if done {
                                    break;
                                }
                                wait(cx, 50).await;
                            }
                            let mut layers: Vec<shot::Layer> = asked.into_iter().map(|(_, path, rect, cut, hole, shown)| shot::Layer { path, rect, cut, hole, shown }).collect();
                            // The chrome's popovers over it: a card, a menu.
                            let popovers = cx.update(|window, cx| popover::pictures(&dir, window, cx)).unwrap_or_default();
                            layers.extend(popovers.into_iter().map(|(path, rect)| shot::Layer { path, rect, cut: 0., hole: None, shown: None }));
                            eprintln!("shot {path}: {} ({} surfaces)", shot::compose(&base, &layers, width, &path).is_some(), layers.len());
                            let _ = cx.update(|_, cx| cx.quit());
                        })
                        .detach();
                    }
                });
                // The splash over the window still hidden: its first frame presented with the
                // transaction that shows it (splash.rs), on the ground of the theme the window opens
                // with, the saved one: the same the app's first frame paints under it.
                if splash_hides {
                    splash::ground(view.read(cx).theme.main);
                    splash::attach(window);
                }
                view
            },
        )
        .unwrap();
        if shielded {
            shield::check("window opened");
        }
        app::adopt(handle, cx);
        // The window made hidden for its splash, shown now as GPUI would have shown it
        // (`MacWindow::open`): key and in front when it takes the focus, else only in front (a
        // shielded check's). Never a Collaudo in the background, never a window whose splash did
        // not attach but by the same two calls.
        if splash_hides && !background {
            let focus = takes_focus(bench.is_some(), shot.is_some(), shielded, std::env::var_os("CADREGA_SHELL_ACTIVATE").is_some());
            let _ = handle.update(cx, |_, window, _| {
                use objc::{msg_send, sel, sel_impl};
                use raw_window_handle::{HasWindowHandle, RawWindowHandle};
                if let Ok(RawWindowHandle::AppKit(h)) = HasWindowHandle::window_handle(window).map(|h| h.as_raw()) {
                    unsafe {
                        let ns: cocoa::base::id = msg_send![h.ns_view.as_ptr() as cocoa::base::id, window];
                        if focus {
                            let _: () = msg_send![ns, makeKeyAndOrderFront: cocoa::base::nil];
                        } else {
                            let _: () = msg_send![ns, orderFront: cocoa::base::nil];
                        }
                    }
                    splash::shown();
                    // `CADREGA_SHELL_SPLASH_FILM=<folder>`: the window filmed from its first frame
                    // (shot.rs `film`, three seconds at most), for a check that looks at the splash.
                    if let Ok(folder) = std::env::var("CADREGA_SHELL_SPLASH_FILM") {
                        shot::film(h.ns_view.as_ptr() as cocoa::base::id, folder, 3000);
                    }
                }
            });
        }
        // `CADREGA_SHELL_ACTIVATE=1` with `--shot`: in front and key all the same. A shielded
        // window (`CADREGA_SHELL_SHIELD`, a check running on someone's Mac) never: activated,
        // the app took the focus from whatever the person was doing.
        // Nor a Collaudo its scripts started: the person may be working in another app.
        if !background && takes_focus(bench.is_some(), shot.is_some(), shielded, std::env::var_os("CADREGA_SHELL_ACTIVATE").is_some()) {
            cx.activate(true);
        }
    });
}

/// The bundle's check runs its Electron executable only as Node, and exercises the
/// instance and Computer door against the check's private installation.
fn bundle_headless_run(
    pieces: &Pieces,
    installation: &installation::Layout,
    asked: &mut futures::channel::mpsc::UnboundedReceiver<instance::Request>,
    stops: Option<futures::channel::mpsc::UnboundedReceiver<libc::c_int>>,
) {
    let data = &installation.data;
    let runtime = installation::run_folder().expect("the bundle check's run folder");
    let stripped = ["CADREGA_SHELL_SHIELD", "CADREGA_SHELL_HELPER_SHIELD", "CADREGA_SHELL_QUIET", "CADREGA_DATA_DIR"]
        .iter().all(|key| std::env::var_os(key).is_none());
    println!("bundle-check: layout {}", serde_json::json!({ "stripped": stripped, "data": data, "run": runtime }));
    let key = "a".repeat(43);
    match core::window_for(&key) {
        Err(refusal) => println!("bundle-check: door {} {}", refusal.code, refusal.why),
        Ok(_) => {
            eprintln!("bundle-check: an unpaired window was admitted");
            std::process::exit(1);
        }
    }
    let before = std::fs::read(data.join("shell.lock")).expect("the held instance record");
    let duplicate = matches!(instance::claim(data), Ok(instance::Claim::Running(socket))
        if instance::show(&socket).is_ok() && std::fs::read(data.join("shell.lock")).is_ok_and(|after| after == before));
    if !duplicate || futures::executor::block_on(asked.next()).is_none() {
        eprintln!("bundle-check: duplicate did not reach the instance that owns the lock");
        std::process::exit(1);
    }
    println!("bundle-check: duplicate reaches the existing instance without changing its lock");

    let environment = futures::executor::block_on(env::read().wait());
    let (gone, mut events) = futures::channel::mpsc::unbounded::<()>();
    let Some(core) = core::Core::start(
        &pieces.app,
        &crate::installation::layout().runtime,
        &environment,
        |ready| println!("shell: ready {} {} pid {}", ready.url, ready.token, std::process::id()),
        move |_| { let _ = gone.unbounded_send(()); },
    ) else { std::process::exit(1) };
    let (quit, mut quitting) = futures::channel::oneshot::channel::<()>();
    std::thread::spawn(move || {
        let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
        let _ = quit.send(());
    });
    let mut stops = stops.map(|stops| stops.boxed()).unwrap_or_else(|| futures::stream::pending().boxed()).fuse();
    futures::executor::block_on(async {
        futures::select! {
            _ = events.next() => {},
            _ = quitting => {},
            _ = stops.next() => {},
        }
    });
    drop(core);
}

/// The core and the helper as the window has them, without the window: what they say, one
/// line each on stdout (the core's address and token with `ready`, for the check that reads
/// it), and the overlay surface opened on every helper that is ready, so a check sees
/// surfaces come back with fresh ids. It ends when stdin closes, or on a polite stop (signals.rs).
fn headless_run(pieces: &Pieces, switches: &[String], environment: &env::Environment, mut stops: Option<futures::channel::mpsc::UnboundedReceiver<libc::c_int>>) {
    use protocol::{FromHelper, SurfaceQuery, ToHelper};
    let (helper, mut events) = Helper::start(pieces, switches, environment);
    helper.demand(); // The headless check always exercises an actual overlay page.
    if shield::enabled() && !helper.wait_for_shield(|| stops.as_mut().is_some_and(|stops| stops.try_recv().is_ok())) {
        eprintln!("shield: stopped before the helper acknowledged");
        futures::executor::block_on(helper.flush_before_exit());
        return;
    }
    let helper = std::sync::Arc::new(helper);
    let (quit, mut quitting) = futures::channel::oneshot::channel::<()>();
    std::thread::spawn(move || {
        let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
        let _ = quit.send(());
    });
    // A polite stop ends it as the end of stdin does (signals.rs); without one, it is never heard.
    let mut stops = stops.map(|stops| stops.boxed()).unwrap_or_else(|| futures::stream::pending().boxed()).fuse();
    futures::executor::block_on(async {
        loop {
            let event = futures::select! {
                event = events.next() => event,
                _ = quitting => None,
                signal = stops.next() => {
                    if let Some(signal) = signal {
                        eprintln!("cadrega: {} asked the shell to end: it ends as when its input ends", signals::name(signal));
                    }
                    None
                }
            };
            let Some(event) = event else { break };
            match event {
                Event::Message(FromHelper::Ready { url, token }, _) => {
                    // Where the core is: for a repository's check, CADREGA_SHELL_CORE_FILE; for a
                    // bundle's check, this line on the pipe of whoever started it (installation.rs).
                    installation::repository_core_file(&url, &token);
                    // Output that is the person's log never holds the core's token.
                    if installation::log::active() {
                        let _ = token;
                        println!("shell: ready {url} pid {}", helper.pid().unwrap_or(0));
                    } else {
                        println!("shell: ready {url} {token} pid {}", helper.pid().unwrap_or(0));
                    }
                    helper.send(&ToHelper::Open { id: "overlay".into(), query: SurfaceQuery::Overlay, width: 800., height: 600. });
                    println!("shell: opened overlay#{}", helper.generation("overlay").unwrap_or(0));
                }
                Event::Message(FromHelper::QuitRequest, _) => break,
                Event::Message(FromHelper::SurfaceReady { id }, _) => println!("shell: surface {id}#{} ready", helper.generation(&id).unwrap_or(0)),
                Event::Message(..) | Event::CoreReady { .. } => {}
                Event::Lost => println!("shell: lost"),
                Event::AdmissionFailed => std::process::exit(shield::VIOLATION),
                Event::CoreStopped(code) => {
                    println!("shell: core stopped {code:?}");
                    break;
                }
            }
        }
    });
    // Stdin, signals and the bundle's headless checks always flush without a question.
    futures::executor::block_on(helper.flush_before_exit());
    drop(helper);
}

/// The longest a window holds its Connect broker back for its core (`CoreReady`): past it the
/// broker starts all the same, so a slow core never leaves the paired Computers unreachable.
const BROKER_AT_THE_LATEST: std::time::Duration = std::time::Duration::from_millis(1500);

/// Whether the window needs its broker before its core is up: it opens on a paired Computer's
/// chat (`--chat <pin>/chat/<id>`, paired.rs `wanted`), or goes back to the launcher it was left
/// in on one. A window on another Computer (`--computer`) has no broker of its own to wait for.
fn broker_wanted_now(shell: &Shell) -> bool {
    shell.paired.wanted.is_some() || launcher_left_on_paired(shell.launch.restore, shell.sidebar.computers.launch.last.as_deref())
}

fn launcher_left_on_paired(restore: bool, last: Option<&str>) -> bool {
    restore && last.is_some_and(|id| front::Pin::new(id).is_some())
}

fn start_broker(this: &gpui::WeakEntity<Shell>, broker: broker::WindowBroker, pieces: &Pieces, switches: &[String], environment: &env::Environment, cx: &mut gpui::AsyncWindowContext) {
    let _ = this.update_in(cx, |this, window, cx| this.broker_begin(broker, pieces, switches, environment, window, cx));
}

#[cfg(test)]
mod broker_start_tests {
    use super::{BROKER_AT_THE_LATEST, launcher_left_on_paired};

    #[test]
    fn the_broker_waits_for_the_core_unless_the_window_opens_on_a_paired_computer() {
        let pin = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ";
        assert!(launcher_left_on_paired(true, Some(pin)));
        assert!(!launcher_left_on_paired(false, Some(pin)), "not going back to the launcher");
        assert!(!launcher_left_on_paired(true, Some("here")), "this Mac's launcher needs no broker");
        assert!(!launcher_left_on_paired(true, None));
        assert!(!launcher_left_on_paired(true, Some("not a pin")));
        // Never longer than a cold core's usual start, never so short it starts beside it.
        assert!(BROKER_AT_THE_LATEST >= std::time::Duration::from_millis(500) && BROKER_AT_THE_LATEST <= std::time::Duration::from_secs(2));
    }
}

/// Whether the window opens key and the app activates: the person's own start does; a bench, a
/// picture for the checks (unless `CADREGA_SHELL_ACTIVATE`) and a shielded check never, whatever
/// else is asked: they run on someone's Mac while they work.
fn takes_focus(bench: bool, shot: bool, shielded: bool, activate: bool) -> bool {
    !bench && !shielded && (!shot || activate)
}

#[cfg(test)]
mod focus_tests {
    use super::takes_focus;

    #[test]
    fn a_shielded_window_never_takes_the_focus() {
        assert!(takes_focus(false, false, false, false));
        for (bench, shot, activate) in [(false, false, false), (false, true, true), (false, false, true), (true, false, false)] {
            assert!(!takes_focus(bench, shot, true, activate), "shielded, bench {bench}, shot {shot}, activate {activate}");
        }
        assert!(!takes_focus(false, true, false, false));
        assert!(takes_focus(false, true, false, true));
    }
}
