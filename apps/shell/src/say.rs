//! The rule that nothing the shell's process says can end it (main.rs, at its top, says why):
//! std's print macros panic when their output cannot be written, and the window that ended on
//! 2026-11-21 ended so, in `Surfaces::watch`, on an `eprint!` nobody had shadowed.
//!
//! The rule, read from the sources, here and in every crate of this repository the shell links
//! (its `path` dependencies, and theirs; the vendored GPUI):
//! - a crate that uses a print macro (`eprintln!`, `eprint!`, `println!`, `print!`) shadows the
//!   four at its root, before its modules, with ones that drop what cannot be written;
//! - nobody reaches std's own by their path (`std::eprintln!`), which a shadow does not cover;
//! - nobody uses `dbg!`, which has no shadow.
//!
//! What it cannot see, reading names in sources as it does: a print macro reached under another
//! name (`use std::eprintln as say`), or through a macro of another crate that expands to one; a
//! `dbg!` renamed so; and what is written without the macros (a panic's own message, written by
//! std, which ignores its failure; `std::io::stderr()` by hand, whose error the caller holds).
//! Nor the crates of the registry (they are not in this repository). One case is
//! known and closed (`gpui_util::measure`, which GPUI calls at every frame and which prints when
//! ZED_MEASUREMENTS is set: `main` takes the variable out first thing, checked below); any other
//! would have to be found the same way, or the shell's stderr given to a thread of its own that
//! forwards it and drops what cannot be written (not built).
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

const SHADOWED: [&str; 4] = ["eprintln", "println", "eprint", "print"];

pub(crate) fn sources(dir: &Path, out: &mut Vec<PathBuf>) {
    let mut entries: Vec<PathBuf> = std::fs::read_dir(dir).unwrap_or_else(|e| panic!("{}: {e}", dir.display())).flatten().map(|e| e.path()).collect();
    entries.sort();
    for path in entries {
        if path.is_dir() {
            sources(&path, out);
        } else if path.extension().is_some_and(|e| e == "rs") {
            out.push(path);
        }
    }
}

/// A source without its comments and its string and character literals' text: what is left is code.
/// (A raw string keeps its text: none in these crates names a print macro.)
fn code(source: &str) -> String {
    let bytes = source.as_bytes();
    let mut out = String::with_capacity(source.len());
    let mut i = 0;
    while i < bytes.len() {
        let (c, next) = (bytes[i], bytes.get(i + 1).copied());
        if c == b'/' && next == Some(b'/') {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
        } else if c == b'/' && next == Some(b'*') {
            let mut depth = 1;
            i += 2;
            while i < bytes.len() && depth > 0 {
                if bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'*') {
                    depth += 1;
                    i += 2;
                } else if bytes[i] == b'*' && bytes.get(i + 1) == Some(&b'/') {
                    depth -= 1;
                    i += 2;
                } else {
                    i += 1;
                }
            }
        } else if c == b'"' {
            out.push('"');
            i += 1;
            while i < bytes.len() && bytes[i] != b'"' {
                i += if bytes[i] == b'\\' { 2 } else { 1 };
            }
            out.push('"');
            i += 1;
        } else {
            out.push(c as char);
            i += 1;
        }
    }
    out
}

/// The uses of `name!` in code: not part of a longer name, and not its own definition.
fn uses(code: &str, name: &str) -> usize {
    let call = format!("{name}!");
    code.match_indices(&call)
        .filter(|(at, _)| {
            let before = &code[..*at];
            let longer = before.chars().next_back().is_some_and(|c| c.is_alphanumeric() || c == '_');
            !longer && !before.trim_end().ends_with("macro_rules!")
        })
        .count()
}

/// Whether the root shadows `name` before its first module, with a macro that drops the error.
fn shadows(root: &str, name: &str) -> bool {
    let first_mod = root.lines().scan(0, |at, line| {
        let start = *at;
        *at += line.len() + 1;
        Some((start, line))
    }).find(|(_, line)| {
        let line = line.trim_start();
        line.starts_with("mod ") || line.starts_with("pub mod ") || line.starts_with("pub(crate) mod ")
    }).map_or(root.len(), |(start, _)| start);
    let Some(at) = root.find(&format!("macro_rules! {name} {{")) else { return false };
    let body = &root[at..root[at..].find("\n}").map_or(root.len(), |end| at + end)];
    at < first_mod && body.contains("let _ = write") && !body.contains("unwrap") && !body.contains("expect")
}

/// What breaks the rule in one crate: its root file and the folder of its sources.
fn broken(name: &str, root: &Path, folder: &Path) -> Vec<String> {
    let mut files = Vec::new();
    sources(folder, &mut files);
    let root_code = code(&std::fs::read_to_string(root).unwrap_or_else(|e| panic!("{}: {e}", root.display())));
    let mut out = Vec::new();
    // By macro: the files that use it.
    let mut printing: [BTreeSet<String>; 4] = Default::default();
    for file in &files {
        let code = code(&std::fs::read_to_string(file).unwrap());
        let shown = file.strip_prefix(folder).unwrap_or(file).display().to_string();
        if uses(&code, "dbg") > 0 {
            out.push(format!("{name}: {shown} uses dbg!, which panics when stderr cannot be written"));
        }
        for path in ["std::eprintln!", "std::println!", "std::eprint!", "std::print!", "std::dbg!"] {
            if code.contains(path) {
                out.push(format!("{name}: {shown} calls {path} by its path, past the crate's shadow"));
            }
        }
        for (m, files) in SHADOWED.iter().zip(printing.iter_mut()) {
            if uses(&code, m) > 0 {
                files.insert(shown.clone());
            }
        }
    }
    // One that prints shadows all four: the next line written with another of them is safe too.
    if printing.iter().any(|files| !files.is_empty()) {
        for (m, files) in SHADOWED.iter().zip(&printing) {
            if !shadows(&root_code, m) {
                let who = if files.is_empty() { "the crate prints".to_string() } else { format!("{} use(s) it", files.iter().cloned().collect::<Vec<_>>().join(", ")) };
                out.push(format!("{name}: {} does not shadow `{m}!` before its modules with one that drops the error, as apps/shell/src/main.rs does ({who})", root.display()));
            }
        }
    }
    out
}

/// The crates of this repository a manifest depends on by path, and theirs.
fn linked(manifest: &Path, seen: &mut BTreeSet<PathBuf>) {
    let text = std::fs::read_to_string(manifest).unwrap_or_else(|e| panic!("{}: {e}", manifest.display()));
    let dir = manifest.parent().unwrap();
    for line in text.lines().filter(|l| !l.trim_start().starts_with('#')) {
        let Some(at) = line.find("path = \"") else { continue };
        let rest = &line[at + 8..];
        let Some(end) = rest.find('"') else { continue };
        let Ok(found) = dir.join(&rest[..end]).canonicalize() else { continue };
        if found.join("Cargo.toml").is_file() && seen.insert(found.clone()) {
            linked(&found.join("Cargo.toml"), seen);
        }
    }
}

#[test]
fn nothing_the_shell_s_process_says_can_end_it() {
    let shell = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut found = broken("cadrega-shell", &shell.join("src/main.rs"), &shell.join("src"));
    let mut crates = BTreeSet::new();
    linked(&shell.join("Cargo.toml"), &mut crates);
    // The crates the workspace patches in (vendor/CADREGA.md): GPUI prints (its shield's lines,
    // an unknown appearance), so it shadows; taffy prints only in what nothing here builds or
    // calls (below).
    crates.insert(shell.join("../../vendor/gpui").canonicalize().unwrap());
    assert!(crates.iter().any(|c| c.ends_with("crates/core-client")), "the shell's path dependencies were not read: {crates:?}");
    for dir in &crates {
        let name = dir.file_name().unwrap().to_string_lossy().to_string();
        let root = ["src/lib.rs", "src/gpui.rs", "src/main.rs"].iter().map(|r| dir.join(r)).find(|r| r.is_file()).unwrap_or_else(|| panic!("{name}: no root"));
        found.extend(broken(&name, &root, &dir.join("src")));
    }
    assert!(found.is_empty(), "a print that can end the window:\n{}", found.join("\n"));
}

#[test]
fn taffy_s_prints_are_in_what_the_shell_never_builds_or_calls() {
    // Its tree printer and its debug lines (`print_tree`, the `debug` feature) and lines under
    // `cfg(test)`: not shadowed (the crate also builds without std), so nothing may turn them on.
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    for manifest in ["Cargo.toml", "apps/shell/Cargo.toml", "vendor/gpui/Cargo.toml"] {
        let text = std::fs::read_to_string(root.join(manifest)).unwrap();
        let taffy: Vec<&str> = text.lines().skip_while(|l| !l.contains("taffy")).take(8).collect();
        assert!(!taffy.iter().any(|l| l.contains("\"debug\"")), "{manifest} turns on taffy's debug feature, whose lines can end the window");
    }
    let mut files = Vec::new();
    sources(&root.join("apps/shell/src"), &mut files);
    sources(&root.join("vendor/gpui/src"), &mut files);
    for file in files.iter().filter(|f| !f.ends_with("say.rs")) {
        assert!(!code(&std::fs::read_to_string(file).unwrap()).contains("print_tree"), "{} calls taffy's print_tree, which prints with std's println!", file.display());
    }
}

#[test]
fn the_registry_s_one_print_gpui_reaches_is_switched_off_at_the_start() {
    // `gpui_util` (a crate of the registry, 0.2.2) prints with std's macros in three functions:
    // `measure`, when ZED_MEASUREMENTS is "1" or "true" in the environment, and
    // `prevent_root_execution` and `print_env`, which are Zed's own program's. GPUI calls `measure`
    // around every frame; the shell takes the variable out of its environment first thing in
    // `main`, and nothing here calls the other two.
    let shell = Path::new(env!("CARGO_MANIFEST_DIR"));
    // The name is read from the source as written (`code` empties strings).
    let written = std::fs::read_to_string(shell.join("src/main.rs")).unwrap();
    let written = &written[written.find("fn main() {").expect("main")..];
    let named = written.find("std::env::remove_var(\"ZED_MEASUREMENTS\")").expect("main does not take ZED_MEASUREMENTS out of its environment");
    for later in ["std::env::args()", "installation::init()", "std::thread", "spawn("] {
        let at = written.find(later).unwrap_or(usize::MAX);
        assert!(named < at, "ZED_MEASUREMENTS is taken out after `{later}`: it goes first, before anything reads the environment or starts a thread");
    }
    let mut files = Vec::new();
    sources(&shell.join("src"), &mut files);
    sources(&shell.join("../../vendor/gpui/src"), &mut files);
    for file in files.iter().filter(|f| !f.ends_with("say.rs")) {
        let code = code(&std::fs::read_to_string(file).unwrap());
        for function in ["prevent_root_execution", "print_env"] {
            assert!(!code.contains(function), "{} names gpui_util's {function}, which prints with std's macros", file.display());
        }
    }
}

#[test]
fn the_rule_sees_what_it_must() {
    // Comments and strings are not code; a longer name is not the macro; a definition is not a use.
    let text = "// eprintln!(\"x\")\nlet s = \"dbg!(1)\"; /* print!(1) */ my_eprint!(2);\nmacro_rules! eprint { () => {} }\n";
    let read = code(text);
    assert_eq!((uses(&read, "eprintln"), uses(&read, "dbg"), uses(&read, "print"), uses(&read, "eprint")), (0, 0, 0, 0));
    let read = code("fn f() { eprint!(\"{}\", 1); dbg!(2); std::println!(); }");
    assert_eq!((uses(&read, "eprint"), uses(&read, "dbg"), uses(&read, "println"), uses(&read, "print")), (1, 1, 1, 0));
    // A shadow counts before the modules only, and only one that drops the error.
    let good = "macro_rules! eprint {\n    ($($arg:tt)*) => {{ let _ = write!(std::io::stderr(), $($arg)*); }};\n}\nmod a;\n";
    assert!(shadows(good, "eprint"));
    assert!(!shadows(good, "print"));
    assert!(!shadows("mod a;\nmacro_rules! eprint {\n    ($($arg:tt)*) => {{ let _ = write!(std::io::stderr(), $($arg)*); }};\n}\n", "eprint"));
    assert!(!shadows("macro_rules! eprint {\n    ($($arg:tt)*) => {{ write!(std::io::stderr(), $($arg)*).unwrap(); }};\n}\nmod a;\n", "eprint"));
}
