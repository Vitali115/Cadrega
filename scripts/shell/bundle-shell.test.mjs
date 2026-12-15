// Where a packaged shell takes its pieces, folders and log from (apps/shell/src/installation.rs),
// proved on the real module: it is built alone with rustc into a program that stands where the
// shell stands, in a bundle laid out as bundle.mjs lays it, and run with the environments a
// shell meets (none, a developer layout's, a check's, someone's NODE_OPTIONS).
//
//   node --test scripts/shell/bundle-shell.test.mjs
//
// From GPT-6.2 Sol's reviews of 65309a0d, 797c9ece and 86034318 (its shell-paths, shell-second
// and shell-third proofs). Adapted: the module is built whole (`#[path]`) rather than cut out of
// helper.rs, core.rs and main.rs, which no longer hold it; the fixture bundle has the structure
// the shell verifies (the bundle's Info.plist and the helper's executable); the log's program
// says `own()` as the shell does once it has passed the instance check. A check is asked for by
// the argument --bundle-check (the program's first other argument says what it does), not by a
// variable. These tests verify the fixed paths for the shell and its core log.
import { bundleEnvironment, copyBundleNotices, uncommitted } from "./bundle-lib.mjs";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";

const REPOSITORY = resolve(new URL("../..", import.meta.url).pathname);
const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "cadrega-installation-")));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const app = join(dir, "Cadrega 3.app");
const exe = join(app, "Contents/MacOS/Cadrega 3");
const helper = join(app, "Contents/Helpers/Cadrega 3 Helper.app/Contents");
const home = join(dir, "home");
const legacy = join(home, "Library/Application Support/Cadrega 3");
const packaged = join(home, "Library/Application Support/app.cadrega.desktop");
const developer = join(dir, "developer build");

before(() => {
  fs.mkdirSync(developer);
  fs.mkdirSync(join(exe, ".."), { recursive: true });
  fs.mkdirSync(join(helper, "MacOS"), { recursive: true });
  fs.writeFileSync(join(app, "Contents/Info.plist"), "fixture");
  fs.writeFileSync(join(helper, "Info.plist"), "fixture");
  fs.writeFileSync(join(helper, "MacOS/Cadrega 3 Helper"), "fixture");
  const source = `
#[path = ${JSON.stringify(join(REPOSITORY, "apps/shell/src/installation.rs"))}]
mod installation;
fn main() {
    let what = std::env::args().skip(1).find(|a| a != installation::CHECK_ARGUMENT).unwrap_or_default();
    // The channel's child: the core's part, reading its descriptor (not a shell: before any init).
    if what == "channel-child" {
            use std::io::Read;
            use std::os::fd::FromRawFd;
            let fd: i32 = std::env::var("CADREGA_PERSON_ENVIRONMENT_FD").unwrap().parse().unwrap();
            let mut said = String::new();
            // SAFETY: the descriptor the parent handed this child; read to its end, once.
            unsafe { std::fs::File::from_raw_fd(fd) }.read_to_string(&mut said).unwrap();
            println!("{said}");
            let ps = std::process::Command::new("/bin/ps").args(["eww", "-p", &std::process::id().to_string(), "-o", "command="]).output().unwrap();
            print!("{}", String::from_utf8_lossy(&ps.stdout));
                return;
    }
    let layout = installation::init();
    // As main does once the line is accepted: a check begins in its own folder.
    let layout = if layout.check && what != "arguments" { installation::begin_check() } else { layout };
    match what.as_str() {
        "picked" => {
            let name = std::env::var_os("FIXTURE_NAME").unwrap();
            let out = std::process::Command::new("/usr/bin/printenv").arg(name).output().unwrap();
            print!("{}", String::from_utf8_lossy(&out.stdout));
        }
        "swap-log" => {
            let path = installation::log::file_in(&layout.home);
            let outside = std::env::var_os("FIXTURE_OUTSIDE").unwrap();
            std::fs::remove_file(&path).unwrap();
            std::os::unix::fs::symlink(outside, &path).unwrap();
            installation::log::start(layout);
            eprintln!("fixture output");
        }
        "core-file" => {
            // As the shell writes it once the core is up: from a repository only.
            installation::repository_core_file("http://127.0.0.1:1", "fixture-token");
            println!("done");
        }
        "own-child" => {
            // One of Cadrega's own children, as the shell builds it: what it set stays, bootstrap goes.
            let mut command = std::process::Command::new("/usr/bin/env");
            command.env("NODE_OPTIONS", "--require /login/mark.cjs").env("NODE_PATH", "/login/modules").env("CADREGA_COMPUTER", "/x/pairing.json").env("CADREGA_DATA_DIR", "/x/window");
            installation::own_child(&mut command);
            let out = command.output().unwrap();
            let mut seen: Vec<String> = String::from_utf8_lossy(&out.stdout).lines().filter(|l| l.starts_with("NODE_") || l.starts_with("CADREGA_") || l.starts_with("ELECTRON_") || l.starts_with("DYLD_")).map(String::from).collect();
            seen.sort();
            println!("{}", seen.join(" "));
        }
        "channel" => {
            // The person's environment on a private descriptor: read there, never in the child's environment.
            // The child is this program (ps shows a platform binary's command, not its environment).
            let mut command = std::process::Command::new(std::env::current_exe().unwrap());
            command.arg("channel-child");
            let (reader, mut writer) = installation::private_channel(&mut command).unwrap();
            command.stdout(std::process::Stdio::piped());
            let child = command.spawn().unwrap();
            drop(reader);
            std::io::Write::write_all(&mut writer, b"MARK=synthetic-carrier-marker").unwrap();
            drop(writer);
            // Another child started meanwhile has no such descriptor.
            let fd = command.get_envs().find(|(k, _)| *k == "CADREGA_PERSON_ENVIRONMENT_FD").and_then(|(_, v)| v).unwrap().to_string_lossy().into_owned();
            let other = std::process::Command::new("/bin/sh").arg("-c").arg("if [ -e /dev/fd/$1 ]; then echo open; else echo closed; fi").arg("sh").arg(&fd).output().unwrap();
            let out = child.wait_with_output().unwrap();
            print!("{}", String::from_utf8_lossy(&out.stdout));
            println!("others: {}", String::from_utf8_lossy(&other.stdout).trim());
        }
        "begin-check" => {
            let checked = installation::begin_check();
            println!("home={}", checked.home.display());
            for name in ["CODEX_HOME", "CLAUDE_CONFIG_DIR", "GROK_HOME", "HTTPS_PROXY", "PATH", "HOME", "TMPDIR", "LANG", "CADREGA_DEMO"] {
                println!("{name}={}", std::env::var(name).unwrap_or_default());
            }
        }
        "own-child-ca" => {
            let mut child = std::process::Command::new("/usr/bin/printenv");
            child.arg("NODE_EXTRA_CA_CERTS");
            installation::own_child(&mut child);
            let result = child.output().unwrap();
            print!("{}", String::from_utf8_lossy(&result.stdout));
        }
        "arguments" => {
            let raw: Vec<String> = std::env::args().skip(1).filter(|a| a != "arguments").collect();
            let taken = layout.arguments(raw);
            println!("{}", taken.shell.join(" "));
            println!("{}", taken.helper.join(" "));
            println!("{}", taken.refused.join(" "));
        }
        "log" | "guest" => {
            use std::io::Write;
            installation::log::start(layout);
            if what == "log" { installation::log::own(); }
            for _ in 0..21 { std::io::stdout().write_all(&vec![b'a'; 1 << 20]).unwrap(); }
        }
        "login-downloads" => {
            // As env.rs filters the login shell's variables (by name, through passes()).
            let name = "CADREGA_DOWNLOADS_DIR";
            let proposed = std::env::var_os("FAKE_LOGIN_VALUE").unwrap();
            let mut command = std::process::Command::new("/usr/bin/printenv");
            command.arg(name);
            if layout.passes(name) { command.env(name, proposed); }
            print!("{}", String::from_utf8_lossy(&command.output().unwrap().stdout));
        }
        "child" => {
            // What a child of the shell inherits.
            let out = std::process::Command::new("/usr/bin/env").output().unwrap();
            for line in String::from_utf8_lossy(&out.stdout).lines().filter(|l| l.starts_with("CADREGA_")) { println!("{line}"); }
        }
        _ => {
            println!("{}", layout.packaged());
            println!("{}", layout.app.display());
            println!("{}", layout.data.display());
            println!("{:?}", layout.folders);
            println!("{}", layout.describe());
        }
    }
}`;
  const rs = join(dir, "installation-probe.rs");
  fs.writeFileSync(rs, source);
  // Link the same locked libc as the shell so the probe uses the platform's passwd layout.
  const artifacts = execFileSync("cargo", ["build", "--locked", "-p", "libc", "--message-format=json"], { cwd: REPOSITORY, encoding: "utf8" });
  const libc = artifacts.trim().split("\n").map((line) => JSON.parse(line))
    .find((message) => message.target?.name === "libc").filenames.find((name) => name.endsWith(".rlib"));
  execFileSync("rustc", ["--edition=2024", "-Awarnings", "--extern", `libc=${libc}`, rs, "-o", exe], { stdio: "inherit" });
});

function run(at = exe, vars = {}, args = [], actualHome = home) {
  return spawnSync(at, args, { cwd: dir, env: { HOME: actualHome, PATH: "/usr/bin:/bin", ...vars }, encoding: "utf8", maxBuffer: 24 * 1024 * 1024 });
}
// A check's shell says its folder first: the layout's lines follow.
const lines = (r) => r.stdout.split("\n").filter((l) => !l.startsWith("bundle-check: folder "));
const folderOf = (r) => r.stdout.match(/^bundle-check: folder (.+)$/m)?.[1];

test("the outer app carries the three repository notices byte for byte", () => {
  const resources = join(app, "Contents/Resources");
  fs.mkdirSync(resources, { recursive: true });
  copyBundleNotices(REPOSITORY, app);
  for (const file of ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"]) {
    const copy = join(resources, file);
    assert.ok(fs.lstatSync(copy).isFile());
    assert.deepEqual(fs.readFileSync(copy), fs.readFileSync(join(REPOSITORY, file)));
    assert.deepEqual(uncommitted(" M " + file, false), [file]);
  }
  const script = fs.readFileSync(join(REPOSITORY, "scripts/shell/bundle.mjs"), "utf8");
  const start = script.indexOf("function assembleShell(");
  assert.match(script.slice(start, script.indexOf("\n}\n", start)), /copyBundleNotices\(process\.cwd\(\), APP\);/);
});

test("a renamed bundled helper and a symlinked shell resolve inside the bundle", () => {
  const alias = join(dir, "shell-alias");
  fs.symlinkSync(exe, alias);
  const r = run(alias);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lines(r).slice(0, 3), ["true", join(helper, "Resources/app"), packaged]);
  assert.match(r.stdout, /Cadrega Chat/);
});

test("a developer binary still honours its explicit root and data", () => {
  const cli = join(developer, "developer-shell");
  fs.copyFileSync(exe, cli);
  const r = run(cli, { CADREGA_ROOT: developer, CADREGA_DATA_DIR: legacy });
  assert.deepEqual(lines(r).slice(0, 3), ["false", developer, legacy]);
});

test("a packaged executable does not select an inherited developer installation", () => {
  const r = run(exe, { CADREGA_ROOT: developer, CADREGA_DATA_DIR: legacy });
  assert.deepEqual(lines(r).slice(0, 3), ["true", join(helper, "Resources/app"), packaged]);
  assert.match(lines(r)[4], /not counted: CADREGA_DATA_DIR CADREGA_ROOT/);
});

test("an empty inherited root does not turn a package into repository mode", () => {
  const r = run(exe, { CADREGA_ROOT: "" });
  assert.deepEqual(lines(r).slice(0, 3), ["true", join(helper, "Resources/app"), packaged]);
});

test("nothing of a running Cadrega reaches the packaged shell's children", () => {
  const inherited = {
    CADREGA_ROOT: developer,
    CADREGA_DATA_DIR: legacy,
    CADREGA_BOTS_DIR: join(legacy, "bots"),
    CADREGA_WORKSPACE: developer,
    CADREGA_DESKTOP_LINK: "/tmp/cadrega-core-1.sock",
    CADREGA_PROCESS_OWNER: "0123:4567",
    CADREGA_HISTORY_URL: "http://127.0.0.1:1/history",
    CADREGA_HISTORY_TOKEN: "t",
    CADREGA_ORCHESTRA_TOKEN: "t",
    CADREGA_NATIVE_TIMELINE: "1",
  };
  const r = run(exe, inherited, ["child"]);
  assert.equal(r.stdout.trim(), "CADREGA_NATIVE_TIMELINE=1");
});

test("a check is one argument, in a folder of its own, and no path comes from the environment", () => {
  const vars = { CADREGA_DATA_DIR: join(developer, "data"), CADREGA_CHATS_DIR: legacy, CADREGA_ROOT: developer, CADREGA_SHELL_CORE_FILE: join(developer, "core") };
  const checked = run(exe, vars, ["--bundle-check"]);
  const folder = folderOf(checked);
  assert.ok(folder && /\/cadrega-bundle-check-\d+-[0-9a-f]{16}$/.test(folder), checked.stdout);
  assert.deepEqual(lines(checked).slice(0, 3), ["true", join(helper, "Resources/app"), join(folder, "home/Library/Application Support/app.cadrega.desktop")]);
  assert.match(lines(checked)[3], new RegExp(join(folder, "home/Documents/Cadrega Chat").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  // Under a check nothing of the environment counts (HOME and PATH are the check's own).
  assert.ok(lines(checked)[4].includes(`; check (--bundle-check) in ${folder}; not counted: CADREGA_CHATS_DIR CADREGA_DATA_DIR CADREGA_ROOT CADREGA_SHELL_CORE_FILE HOME PATH`), lines(checked)[4]);
  assert.ok(!fs.existsSync(folder), "its folder goes at exit");
  // The variable of the earlier rounds asks for nothing: it is one more that does not count.
  const named = run(exe, { CADREGA_BUNDLE_CHECK: join(dir, "missing") });
  assert.equal(named.status, 0, named.stderr);
  assert.doesNotMatch(lines(named)[4], /check/);
  assert.match(lines(named)[4], /not counted: CADREGA_BUNDLE_CHECK$/);
});

test("under a check no variable counts but the bundle's two marks, and the children's home is the check's", () => {
  const vars = { CADREGA_SHELL_SHIELD: "1", CADREGA_SHELL_QUIET: "0.02", CADREGA_SHELL_SIZE: "1200x800", CADREGA_USAGE: "0", CADREGA_PULL_REQUESTS: "0", CADREGA_LOGIN_SHELL: "0", CADREGA_DEMO: "1" };
  for (const args of [["--bundle-check"], []]) {
    const r = run(exe, vars, [...args, "child"]);
    assert.deepEqual(lines(r).filter(Boolean).sort(), ["CADREGA_DEMO=1"], args.join(" "));
  }
  const home = run(exe, {}, ["--bundle-check", "begin-check"]);
  assert.equal(lines(home).find((l) => l.startsWith("HOME=")), `HOME=${join(folderOf(home), "home")}`);
});

test("a bundle takes two doors and nothing else; the helper is given nothing from outside", () => {
  const plain = lines(run(exe, {}, ["arguments", "--input", "/tmp/steps", "--headless", "--", "--use-mock-keychain"]));
  assert.deepEqual(plain.slice(0, 3), ["", "", "--input /tmp/steps --headless -- --use-mock-keychain"]);
  const checked = lines(run(exe, {}, ["--bundle-check", "arguments", "--headless", "--input", "steps", "--", "--use-mock-keychain", "--remote-debugging-port=9333"]));
  assert.deepEqual(checked.slice(0, 3), ["--headless", "--use-mock-keychain", "--headless --input steps -- --use-mock-keychain --remote-debugging-port=9333"]);
  const door = lines(run(exe, {}, ["arguments", "--computer", "A".repeat(43), "--chat", "x"]));
  assert.deepEqual(door.slice(0, 3), [`--computer ${"A".repeat(43)}`, "", "--chat x"]);
  // The window's logger: its word and its key, first on the line (core.rs `connect_request` judges them).
  const logger = lines(run(exe, {}, ["arguments", "--window-log", "K".repeat(43)]));
  assert.deepEqual(logger.slice(0, 3), [`--window-log ${"K".repeat(43)}`, "", ""]);
  const checkedLogger = lines(run(exe, {}, ["--bundle-check", "arguments", "--window-log", "K"]));
  assert.deepEqual(checkedLogger.slice(0, 3), ["--headless", "--use-mock-keychain", "--window-log K"]);
});

test("the log's owner keeps every file within 20 MiB", () => {
  const logHome = join(dir, "log-home");
  const r = run(exe, {}, ["log"], logHome);
  assert.equal(r.status, 0, r.stderr);
  const log = join(logHome, "Library/Logs/app.cadrega.desktop/cadrega.log");
  for (const file of [log, log + ".1"]) assert.ok(fs.statSync(file).size <= 20 * 1024 * 1024, `${file}: ${fs.statSync(file).size} bytes`);
  assert.match(fs.readFileSync(log + ".1", "utf8").slice(0, 300), /^--- .* UTC avvio, pid \d+, bundle /);
});

test("a shell that does not own the log never rotates it", () => {
  const logHome = join(dir, "guest-home");
  const r = run(exe, {}, ["guest"], logHome);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(join(logHome, "Library/Logs/app.cadrega.desktop/cadrega.log.1")));
});

test("a log that cannot be kept is said once, and the program goes on", () => {
  const invalid = join(dir, "no-directory");
  fs.writeFileSync(invalid, "not a directory");
  const r = run(exe, {}, ["log"], invalid);
  assert.equal(r.status, 0);
  assert.equal(r.stderr.match(/the app goes on without its log/g)?.length, 1, r.stderr);
});

// Sol's second reading (797c9ece).

test("today's launcher starts the standalone shell in the versions folder and keeps its root and data", () => {
  const launcher = join(dir, "Applications/Cadrega Nativa (prova).app/Contents/MacOS/launch");
  fs.mkdirSync(join(launcher, ".."), { recursive: true });
  fs.writeFileSync(join(launcher, "../../Info.plist"), "fixture");
  const version = join(home, "Library/Application Support/Cadrega Nativa (prova)/versioni/20261118-fixture");
  fs.mkdirSync(version, { recursive: true });
  const shell = join(version, "cadrega-shell");
  fs.copyFileSync(exe, shell);
  fs.symlinkSync(shell, launcher); // invoked through an alias, it resolves to the version's shell
  const live = join(developer, ".cadrega");
  const r = run(launcher, { CADREGA_ROOT: version, CADREGA_DATA_DIR: live });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lines(r).slice(0, 3), ["false", version, live]);
});

test("a packaged shell does not inherit another installation's history command", () => {
  const r = run(exe, { CADREGA_HISTORY_BIN: join(developer, "history-fixture") }, ["child"]);
  assert.equal(r.stdout.trim(), "");
});

test("a packaged shell does not inherit a fixture's core discovery file", () => {
  const r = run(exe, { CADREGA_SHELL_CORE_FILE: join(developer, "old-core-file") }, ["child"]);
  assert.equal(r.stdout.trim(), "");
});

test("no CADREGA_ value of the login shell reaches a bundle's children, check or not", () => {
  for (const args of [["login-downloads"], ["--bundle-check", "login-downloads"]]) {
    const r = run(exe, { CADREGA_DOWNLOADS_DIR: join(dir, "downloads"), FAKE_LOGIN_VALUE: join(developer, "outside") }, args);
    assert.equal(lines(r).join("").trim(), "", args.join(" "));
  }
});

test("a rotation that fails is said, and the log does not pretend to be empty", () => {
  const logHome = join(dir, "log-failed-rename");
  const log = join(logHome, "Library/Logs/app.cadrega.desktop/cadrega.log");
  fs.mkdirSync(log + ".1", { recursive: true });
  fs.writeFileSync(join(log + ".1", "fixture"), "occupied");
  const r = run(exe, {}, ["log"], logHome);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.statSync(log).size <= 20 * 1024 * 1024 || r.stderr.includes("cannot"), "oversized log and no diagnostic");
  assert.match(r.stderr, /the log cannot be rotated/);
  assert.match(fs.readFileSync(log, "utf8").slice(-30 * 1024 * 1024).match(/cadrega: the log cannot be rotated[^\n]*/)?.[0] ?? "", /it goes on growing/);
});

// Every CADREGA_* name the shell, the helper and the core read is on one of installation.rs's
// lists: honoured by a bundle (PACKAGED, the switches its LSEnvironment declares), by a bundle under
// --bundle-check (CHECK_SWITCHES, none a path), never another's (INSTALLATION, SET_FOR_CHILDREN),
// or only in a repository's run (REPOSITORY_ONLY). A new one on none fails.
test("every CADREGA_ name read anywhere is on a list of installation.rs, and a bundle's allow-list matches its declared switches", () => {
  const module = fs.readFileSync(join(REPOSITORY, "apps/shell/src/installation.rs"), "utf8");
  const list = (name) => {
    const start = module.indexOf(`pub const ${name}:`);
    assert.ok(start >= 0, name);
    const body = module.slice(start, module.indexOf("];", start));
    // A list of pairs names each entry first, and its reason may mention others: only the first counts.
    const entry = body.includes('("') ? /\("(CADREGA_[A-Z0-9_]*)"/g : /"(CADREGA_[A-Z0-9_]*)"/g;
    return [...body.matchAll(entry)].map((m) => m[1]);
  };
  const lists = { PACKAGED: list("PACKAGED"), INSTALLATION: list("INSTALLATION"), SET_FOR_CHILDREN: list("SET_FOR_CHILDREN"), REPOSITORY_ONLY: list("REPOSITORY_ONLY") };
  assert.deepEqual(lists.PACKAGED, ["CADREGA_NATIVE_COMPOSER", "CADREGA_NATIVE_TIMELINE", "CADREGA_DEMO"]);
  // No check switch: a check is one argument.
  assert.ok(!module.includes("CHECK_SWITCHES"));
  assert.deepEqual(Object.keys(bundleEnvironment(["--demo"], {})).sort(), [...lists.PACKAGED].sort());
  assert.deepEqual(Object.keys(bundleEnvironment([], {})).sort(), lists.PACKAGED.filter((key) => key !== "CADREGA_DEMO").sort());
  const all = Object.values(lists).flat();
  const on = (name) => all.some((entry) => entry === name || (entry.endsWith("_") && name.startsWith(entry)));
  const files = [];
  const walk = (folder, keep) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path, keep);
      else if (keep(path)) files.push(path);
    }
  };
  walk(join(REPOSITORY, "apps/shell/src"), (p) => p.endsWith(".rs") && !p.endsWith("installation.rs"));
  walk(join(REPOSITORY, "apps/desktop"), (p) => /\.ts$/.test(p) && !/\.test\.ts$/.test(p) && !p.includes("/native/"));
  for (const pkg of fs.readdirSync(join(REPOSITORY, "packages"))) {
    const src = join(REPOSITORY, "packages", pkg, "src");
    if (fs.existsSync(src)) walk(src, (p) => /\.ts$/.test(p) && !/\.test\.ts$/.test(p) && !p.includes("/fixtures/"));
  }
  const unlisted = new Map();
  for (const file of files) {
    let text = fs.readFileSync(file, "utf8");
    if (file.endsWith(".rs") && text.includes("#[cfg(test)]")) text = text.slice(0, text.indexOf("#[cfg(test)]"));
    // The private-directory error code is part of the workspace protocol. Keep scanning if
    // the same string is used elsewhere, including in an environment lookup.
    text = text.replace(/(\bcode\s*(?:===|:)\s*)"CADREGA_PRIVATE_DIRECTORY"/g, '$1""');
    // A provider error code and a local array, only at their declarations and spread site.
    if (file.endsWith("/providers/src/windows-shim.ts")) {
      text = text.replace(/readonly code = "CADREGA_WINDOWS_SHIM";/, "");
    }
    if (file.endsWith("/providers/src/opencode-normalizer.ts")) {
      text = text.replace(/const CADREGA_SERVERS = \[/, "[").replace(/\.\.\.CADREGA_SERVERS\]/, "]");
    }
    for (const [name] of text.matchAll(/(?<![A-Za-z0-9_])CADREGA_[A-Z0-9_]+/g)) if (!on(name)) unlisted.set(name, file.slice(REPOSITORY.length + 1));
  }
  assert.ok(files.length > 100, `${files.length} files read`);
  assert.deepEqual([...unlisted.entries()], []);
});

// CADREGA_NODE names a repository run's runtime (INSTALLATION: never a bundle's, which runs its own
// Electron as Node) and CADREGA_HELPER_IDLE_MS is a repository run's opt-in (REPOSITORY_ONLY): neither
// reaches a bundle's LSEnvironment, both are documented. The shell's Node children take the runtime
// whole (ELECTRON_RUN_AS_NODE only for Electron), and so does the command the core gives its agents
// for the history and the managed terminal (server.ts `nodeCommand`).
test("the standalone Node runtime and the helper's idle grace stay off a bundle, are documented, and every Node command follows its runtime", () => {
  const module = fs.readFileSync(join(REPOSITORY, "apps/shell/src/installation.rs"), "utf8");
  const list = (name) => {
    const start = module.indexOf(`pub const ${name}:`);
    const body = module.slice(start, module.indexOf("];", start));
    return [...body.matchAll(body.includes('("') ? /\("(CADREGA_[A-Z0-9_]*)"/g : /"(CADREGA_[A-Z0-9_]*)"/g)].map((m) => m[1]);
  };
  assert.ok(list("INSTALLATION").includes("CADREGA_NODE"));
  assert.ok(list("REPOSITORY_ONLY").includes("CADREGA_HELPER_IDLE_MS"));
  for (const name of ["CADREGA_NODE", "CADREGA_HELPER_IDLE_MS"]) {
    assert.ok(!list("PACKAGED").includes(name), name);
    assert.ok(!(name in bundleEnvironment(["--demo"], { CADREGA_NODE: "/usr/local/bin/node", CADREGA_HELPER_IDLE_MS: "30000" })), name);
  }
  const runtime = module.slice(module.indexOf("impl NodeRuntime"), module.indexOf("\n}\n", module.indexOf("impl NodeRuntime")));
  assert.match(runtime, /Self::Electron\(_\) => command\.env\("ELECTRON_RUN_AS_NODE", "1"\)/);
  assert.match(runtime, /Self::Node\(_\) => command\.env_remove\("ELECTRON_RUN_AS_NODE"\)/);
  const server = fs.readFileSync(join(REPOSITORY, "packages/core/src/server.ts"), "utf8");
  const nodeCommand = server.match(/const nodeCommand = .*/)?.[0] ?? "";
  assert.match(nodeCommand, /\$\{nodeShellPrefix\(\)\}\$\{quote\(process\.execPath\)\}/);
  // …whose prefix is ELECTRON_RUN_AS_NODE under Electron only (packages/shared/src/processes.ts).
  const processes = fs.readFileSync(join(REPOSITORY, "packages/shared/src/processes.ts"), "utf8");
  assert.match(processes, /export function isElectronNode\([^)]*= process\.versions\)[^{]*\{\s*return typeof versions\.electron === "string" && versions\.electron !== "";/);
  assert.match(processes, /export function nodeRuntimeEnv\([^)]*\)[^{]*\{\s*return isElectron \? ELECTRON_AS_NODE : NOTHING;/);
  assert.match(processes, /const ELECTRON_AS_NODE[^=]*= Object\.freeze\(\{ ELECTRON_RUN_AS_NODE: "1" \}\);/);
  assert.ok(!nodeCommand.includes("headless"), "a standalone Node core is never told it is Electron");
  const docs = fs.readFileSync(join(REPOSITORY, "docs/configuration.md"), "utf8");
  for (const name of ["CADREGA_NODE", "CADREGA_HELPER_IDLE_MS", "helper.quiescence", "helper.retire"]) assert.ok(docs.includes(name), name);
});

test("the bootstrap options a bundle's own processes never inherit are one list, in the shell and in the core", () => {
  const rust = fs.readFileSync(join(REPOSITORY, "apps/shell/src/installation.rs"), "utf8");
  const ts = fs.readFileSync(join(REPOSITORY, "packages/shared/src/bootstrap-env.ts"), "utf8");
  const names = (text, start) => {
    const from = text.indexOf(start);
    return [...text.slice(from, text.indexOf("\n]", from)).matchAll(/"([A-Z0-9_]+)"/g)].map((m) => m[1]);
  };
  const shell = names(rust, "pub const BOOTSTRAP:");
  assert.deepEqual(names(ts, "export const BOOTSTRAP ="), shell);
  for (const name of ["NODE_", "ELECTRON_", "DYLD_", "SSL_CERT_FILE"]) assert.ok(shell.includes(name), name);
});

// Sol's third reading (86034318).

test("the real launcher layout preserves developer variables in its child", () => {
  // As written: from the developer's launcher everything is honoured as it always was.
  const launch = join(dir, "Applications/Cadrega Nativa (prova) third.app/Contents/MacOS/launch");
  fs.mkdirSync(join(launch, ".."), { recursive: true });
  fs.writeFileSync(join(launch, "../../Info.plist"), "fixture");
  const ver = join(home, "Library/Application Support/Cadrega Nativa (prova)/versioni/fixture-third");
  fs.mkdirSync(ver, { recursive: true });
  const shell = join(ver, "cadrega-shell");
  fs.copyFileSync(exe, shell);
  fs.symlinkSync(shell, launch);
  const vars = { CADREGA_ROOT: ver, CADREGA_DATA_DIR: legacy, CADREGA_BOTS_DIR: join(home, "bots"), CADREGA_CHATS_DIR: join(home, "chats"), CADREGA_ELECTRON: join(ver, "Electron") };
  assert.deepEqual(lines(run(launch, vars)).slice(0, 3), ["false", ver, legacy]);
  const child = run(launch, vars, ["child"]);
  assert.deepEqual(lines(child).filter(Boolean).sort(), Object.entries(vars).map(([k, v]) => k + "=" + v).sort());
});

test("a slashless discovery file may not leave the check folder", () => {
  // Adapted: a bundle writes no discovery file at all, under a check or not (a check prints its
  // core's address on its own output); the variable reaches no child.
  const checkHome = join(dir, "approved-home");
  fs.mkdirSync(checkHome, { recursive: true });
  const r = run(exe, { CADREGA_SHELL_CORE_FILE: "outside.txt", FIXTURE_NAME: "CADREGA_SHELL_CORE_FILE" }, ["--bundle-check", "picked"], checkHome);
  assert.ok(r.status === 78 || !lines(r).join("").trim(), JSON.stringify({ status: r.status, output: r.stdout }));
  for (const args of [["--bundle-check", "core-file"], ["core-file"]]) {
    run(exe, { CADREGA_SHELL_CORE_FILE: join(dir, "core-from-bundle") }, args, checkHome);
    run(exe, { CADREGA_SHELL_CORE_FILE: "outside.txt" }, args, checkHome);
  }
  assert.ok(!fs.existsSync(join(dir, "core-from-bundle")) && !fs.existsSync(join(dir, "outside.txt")) && !fs.existsSync(join(checkHome, "outside.txt")));
  // A repository's run writes it where it is named, 0600.
  const repository = join(developer, "core-file-shell");
  fs.copyFileSync(exe, repository);
  run(repository, { CADREGA_SHELL_CORE_FILE: join(dir, "core-from-repository") }, ["core-file"]);
  assert.equal(fs.readFileSync(join(dir, "core-from-repository"), "utf8"), "http://127.0.0.1:1\nfixture-token\n");
  assert.equal(fs.statSync(join(dir, "core-from-repository")).mode & 0o777, 0o600);
});

test("the packaged shell excludes inherited Node startup options for its app children", () => {
  // As written; what the shell sets for its own child stays, and a repository's run changes nothing.
  const r = run(exe, { NODE_OPTIONS: "--require ./fixture.cjs", FIXTURE_NAME: "NODE_OPTIONS" }, ["picked"]);
  assert.equal(r.stdout.trim(), "");
  assert.equal(lines(run(exe, { NODE_OPTIONS: "--require ./fixture.cjs" }, ["own-child"]))[0], "CADREGA_COMPUTER=/x/pairing.json CADREGA_DATA_DIR=/x/window");
  const repository = join(developer, "repository-shell");
  fs.copyFileSync(exe, repository);
  assert.equal(run(repository, { NODE_OPTIONS: "--require ./fixture.cjs", FIXTURE_NAME: "NODE_OPTIONS" }, ["picked"]).stdout.trim(), "--require ./fixture.cjs");
});

test("a verified check log cannot be redirected outside before the writer opens it", () => {
  const checkHome = join(dir, "approved-log-home");
  const log = join(checkHome, "Library/Logs/app.cadrega.desktop/cadrega.log");
  const target = join(developer, "outside-log");
  fs.mkdirSync(join(log, ".."), { recursive: true });
  fs.writeFileSync(log, "");
  fs.writeFileSync(target, "sentinel");
  // Adapted: a check keeps no log (its output is its starter's pipe): the person's start does.
  const r = run(exe, { FIXTURE_OUTSIDE: target }, ["swap-log"], checkHome);
  assert.ok(r.status === 0 || r.status === 78, r.stderr);
  assert.equal(fs.readFileSync(target, "utf8"), "sentinel");
  assert.match(r.stderr, /the app goes on without its log/);
});

// Sol's fourth reading (9a5cb92f).

test("the explicit check and its helper switches must not use the installation profile", () => {
  // Adapted: a check's data is in its own folder, whatever else is asked; no helper switch comes from outside.
  const normal = run();
  const checked = run(exe, {}, ["--bundle-check"]);
  assert.equal(normal.status, 0, normal.stderr);
  assert.equal(checked.status, 0, checked.stderr);
  assert.notEqual(lines(checked)[2], lines(normal)[2], "check inherited the normal profile under the same synthetic HOME");
  const switches = lines(run(exe, {}, ["arguments", "--bundle-check", "--", "--use-mock-keychain", "--remote-debugging-port=9333"]));
  assert.equal(switches[1], "--use-mock-keychain", "the check's own, never the port from outside");
});

test("a check must not replace an existing file through a symlinked check directory", () => {
  // As written: nothing is written in the person's data folder any more.
  const outside = join(dir, "unrelated");
  const leaf = join(outside, "core");
  fs.mkdirSync(outside);
  fs.writeFileSync(leaf, "unrelated file");
  fs.mkdirSync(packaged, { recursive: true });
  fs.symlinkSync(outside, join(packaged, "bundle-check"));
  const checked = run(exe, {}, ["--bundle-check", "core-file"]);
  assert.ifError(checked.error);
  assert.equal(fs.existsSync(leaf) ? fs.readFileSync(leaf, "utf8") : "(removed)", "unrelated file");
});

test("an option value cannot change which tokens are forwarded to the helper", () => {
  const r = run(exe, {}, ["arguments", "--bundle-check", "--input", "--", "--input", "--review-marker"]);
  assert.equal(r.status, 0, r.stderr);
  // Adapted: the arguments are read once, and the helper's are a line of their own.
  const forwarded = lines(r)[1].split(" ").filter(Boolean);
  assert.ok(!forwarded.includes("--review-marker"), "a harmless, non-allow-listed marker reached the helper");
  assert.deepEqual(forwarded, ["--use-mock-keychain"]);
});

test("an inherited CA file is not passed to Cadrega's bundled Node process", () => {
  // As written.
  const r = run(exe, { NODE_EXTRA_CA_CERTS: join(dir, "fixture.pem") }, ["own-child-ca"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "", "Node can load a path-controlled extra trust store at startup");
});

// Sol's fifth reading (c2d7acd1), as written where it holds; adapted where the design moved.

test("the check uses an internally created home and a fixed helper argument", () => {
  // Adapted: the check's folder is made by begin_check, once the line is accepted.
  const r = run(exe, {}, ["--bundle-check", "begin-check"]);
  const folder = folderOf(r);
  assert.ok(folder && lines(r).includes(`home=${join(folder, "home")}`), r.stdout);
  const switches = lines(run(exe, {}, ["arguments", "--bundle-check", "--", "--review-marker"]));
  assert.deepEqual(switches.slice(1, 3), ["--use-mock-keychain", "-- --review-marker"]);
});

test("sweep preserves unrelated lookalike folders, links and a live check", () => {
  // Adapted: there is no sweep. A check removes the folder it made, at its end, and nothing else.
  const temp = fs.realpathSync(execFileSync("getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).trim());
  const neverMadeByCheck = join(temp, "cadrega-bundle-check-2147483647-unrelated");
  const link = join(temp, "cadrega-bundle-check-2147483646-0123456789abcdef");
  const target = join(dir, "sweep-target");
  fs.mkdirSync(neverMadeByCheck, { recursive: true });
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(join(neverMadeByCheck, "unrelated-document"), "leave this alone");
  try { fs.unlinkSync(link); } catch (error) { if (error?.code !== "ENOENT") throw error; }
  fs.symlinkSync(target, link);
  try {
    const r = run(exe, {}, ["--bundle-check", "begin-check"]);
    const folder = folderOf(r);
    assert.ok(folder && !fs.existsSync(folder), "the check's own folder goes at its end");
    assert.ok(fs.lstatSync(link).isSymbolicLink());
    assert.equal(fs.readFileSync(join(neverMadeByCheck, "unrelated-document"), "utf8"), "leave this alone");
    // Asked with another word, a check makes nothing: main refuses the line before the check begins.
    const main = fs.readFileSync(join(REPOSITORY, "apps/shell/src/main.rs"), "utf8");
    const refusal = main.indexOf("if installation.check && !arguments.refused.is_empty()");
    assert.ok(refusal > 0 && refusal < main.indexOf("installation::begin_check()"), "the refusal comes before the check begins");
  } finally {
    fs.rmSync(neverMadeByCheck, { recursive: true, force: true });
    try { fs.unlinkSync(link); } catch (error) { if (error?.code !== "ENOENT") throw error; }
  }
});

test("a bundled check does not preserve external provider homes", () => {
  // Adapted: the check's own environment, set by it, every provider's default inside its folder.
  const r = run(exe, { CODEX_HOME: "/elsewhere/codex", CLAUDE_CONFIG_DIR: "/elsewhere/claude", GROK_HOME: "/elsewhere/grok", HTTPS_PROXY: "http://x:1", CADREGA_DEMO: "1" }, ["--bundle-check", "begin-check"]);
  const folder = folderOf(r);
  const said = Object.fromEntries(lines(r).filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  assert.deepEqual([said.CODEX_HOME, said.CLAUDE_CONFIG_DIR, said.GROK_HOME, said.HTTPS_PROXY], ["", "", "", ""]);
  assert.deepEqual([said.HOME, said.TMPDIR, said.PATH, said.LANG, said.CADREGA_DEMO], [join(folder, "home"), dirname(folder), "/usr/bin:/bin:/usr/sbin:/sbin", "en_US.UTF-8", "1"]);
});

test("removing the carrier at startup must also hide it from same-user process inspection", () => {
  // Adapted: the carrier is never in the environment; it travels on a private descriptor.
  const out = lines(run(exe, {}, ["channel"]));
  assert.equal(out[0], "MARK=synthetic-carrier-marker", "the child reads it from its descriptor");
  assert.ok(!out[1].includes("synthetic-carrier-marker"), "ps shows no value of it");
  assert.match(out[1], /CADREGA_PERSON_ENVIRONMENT_FD=\d+/);
  assert.equal(out[2], "others: closed", "another child has no such descriptor");
});
