//! The person's environment, and the folder Cadrega's processes start in (docs/shell.md, "The
//! app").
//!
//! Opened from the Finder, the Dock, Spotlight or `open`, a Mac app is started by launchd: it
//! gets launchd's environment, whose PATH is /usr/bin:/bin:/usr/sbin:/sbin, and `/` as its
//! folder. The person's tools (Node, Git, the agents' command line tools, whatever their shell
//! puts on the PATH) are on the PATH their login shell makes. So the shell reads the person's
//! login shell once, as VS Code and Zed do: `<login shell> -l -i -c` prints its environment
//! between two marks, which leave out whatever the shell's startup files print around it.
//!
//! That environment is the PERSON's, and it is data: the core holds it and gives it only to the
//! processes that are the person's (a terminal, the agents' command line tools and what they
//! run, git in the person's projects: packages/shared/src/person-environment.ts). It is never
//! the environment of Cadrega's own processes (the core, the helper, their workers): they start
//! with the shell's own, in the home folder, so nothing the person's startup files export
//! (NODE_OPTIONS, NODE_EXTRA_CA_CERTS, NODE_TLS_REJECT_UNAUTHORIZED…) changes how Cadrega's own
//! Node runs or trusts. The core is given it on a private descriptor, its number in
//! `CADREGA_PERSON_ENVIRONMENT_FD` (installation.rs `private_channel`), never in its environment.
//!
//! Started from a terminal, the shell already has the environment the person chose there (a
//! virtual environment, a PATH changed for the session): that is the person's then, and the
//! shell's own too, as for any command line tool.
//!
//! Which login shell: the one the system's user record names (`getpwuid`), if `/etc/shells`
//! lists it, else /bin/zsh; never `$SHELL`, which the caller's environment could name (a program
//! of anyone's choice, run at every start).
//!
//! The read takes as long as the person's shell takes to start (from a few milliseconds to
//! seconds, with nvm or conda), so it runs beside the window: the window opens at once, and
//! the core and the helper start when it is done, or after `TIMEOUT` without it.
//! `CADREGA_LOGIN_SHELL=1` reads it wherever the shell was started from, `0` never (a
//! repository's run). A bundle's check reads none: its children's home is its own folder.
use futures::channel::oneshot;
use std::ffi::{OsStr, OsString};
use std::io::Read;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

/// How long the person's shell has to start: then the core starts without its environment.
const TIMEOUT: Duration = Duration::from_secs(10);

/// What the shell keeps of its own, rather than of the login shell: the folder it is in,
/// and the shells' own bookkeeping.
const SKIPPED: &[&str] = &["PWD", "OLDPWD", "SHLVL", "_"];

/// The person's environment, as data, and the folder Cadrega's processes start in.
#[derive(Clone, Debug, Default)]
pub struct Environment {
    /// The person's: what their login shell said (opened by macOS), or the shell's own as it
    /// was started (from a terminal). Handed to the core on a private descriptor (core.rs), never
    /// set on a process of Cadrega's own.
    person: Vec<(OsString, OsString)>,
    /// The folder to start in, when not the shell's own (the home folder, opened by macOS).
    folder: Option<PathBuf>,
}

impl Environment {
    /// The person's environment as the core takes it: a JSON object of names and values (a
    /// value that is not UTF-8 is read as the core would read it, with replacements).
    pub fn person_json(&self) -> String {
        let map: serde_json::Map<String, serde_json::Value> = self.person.iter().map(|(k, v)| (k.to_string_lossy().into_owned(), serde_json::Value::String(v.to_string_lossy().into_owned()))).collect();
        serde_json::Value::Object(map).to_string()
    }

    /// Gives one of Cadrega's own processes the folder to start in. Its environment is the
    /// shell's own: the person's is not set on it.
    pub fn apply<'a>(&self, command: &'a mut Command) -> &'a mut Command {
        if let Some(folder) = &self.folder {
            command.current_dir(folder);
        }
        command
    }
}

/// The shell's own environment as it was started, as the person's when no login shell is read:
/// from a bundle, with the bootstrap options installation.rs took out of the shell's (theirs,
/// for their processes) and without what did not count there.
fn own_as_person() -> Vec<(OsString, OsString)> {
    let installation = crate::installation::layout();
    let mut vars: Vec<(OsString, OsString)> = std::env::vars_os().collect();
    for (name, value) in &installation.person {
        if !vars.iter().any(|(n, _)| n == name.as_str()) {
            vars.push((name.into(), value.clone()));
        }
    }
    vars
}

/// What the login environment may set for the locale, a proxy or the certificates trusted, which
/// only the person's processes are given (Cadrega's own processes start with the shell's own
/// environment): their names, as found.
pub fn for_the_person_only(vars: &[(OsString, OsString)]) -> Vec<String> {
    const NAMED: &[&str] = &[
        "LANG", "LANGUAGE", "TZ", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy",
        "NODE_EXTRA_CA_CERTS", "NODE_USE_ENV_PROXY", "SSL_CERT_FILE", "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE",
    ];
    let mut found: Vec<String> = vars
        .iter()
        .filter_map(|(name, _)| name.to_str())
        .filter(|name| NAMED.contains(name) || name.starts_with("LC_"))
        .map(str::to_owned)
        .collect();
    found.sort();
    found.dedup();
    found
}

/// The person's login shell: the system's user record's, if `/etc/shells` lists it; else /bin/zsh.
pub fn login_shell_path() -> PathBuf {
    let listed = std::fs::read_to_string("/etc/shells").unwrap_or_default();
    // SAFETY: getpwuid returns the calling user's record, or null; its fields are read at once.
    let recorded = unsafe {
        let record = libc::getpwuid(libc::getuid());
        (!record.is_null() && !(*record).pw_shell.is_null()).then(|| PathBuf::from(std::ffi::OsStr::from_bytes(std::ffi::CStr::from_ptr((*record).pw_shell).to_bytes())))
    };
    recorded.filter(|shell| shell.is_absolute() && listed.lines().map(str::trim).any(|line| !line.starts_with('#') && Path::new(line) == shell.as_path())).unwrap_or_else(|| "/bin/zsh".into())
}

/// The environment being read: `wait` it before starting a process.
pub struct Reading(oneshot::Receiver<Environment>);

impl Reading {
    pub async fn wait(self) -> Environment {
        self.0.await.unwrap_or_default()
    }
}

/// Starts reading the login shell's environment when the shell was opened by macOS (or
/// `CADREGA_LOGIN_SHELL=1` says to), on a thread of its own; else the shell's own, at once.
pub fn read() -> Reading {
    let (tx, rx) = oneshot::channel();
    let installation = crate::installation::layout();
    // A Collaudo neither (installation.rs `collaudo`): its environment is its own, its home its
    // installation's; the person's startup files are never run for it.
    let wanted = !crate::shield::enabled() && !installation.check && installation.collaudo.is_none()
        && match std::env::var("CADREGA_LOGIN_SHELL").as_deref() {
            // A switch of a repository's run only (installation.rs): a bundle never has it.
            Ok("1") => true,
            Ok("0") => false,
            _ => crate::platform::desktop_launch(),
        };
    if !wanted {
        // A check has no person's environment at all; its children start in its own home.
        // From a terminal the shell's own environment is the person's, in the shell's folder.
        let environment = if installation.check { Environment { person: Vec::new(), folder: Some(installation.home.clone()) } } else { Environment { person: own_as_person(), folder: None } };
        let _ = tx.send(environment);
        return Reading(rx);
    }
    std::thread::spawn(move || {
        let home = std::env::var_os("HOME").map(PathBuf::from).filter(|h| h.is_dir());
        let shell = login_shell_path();
        let started = Instant::now();
        let person = match login_shell(&shell, home.as_deref()) {
            Ok(mut vars) => {
                // From a bundle, what names another installation, its folders or its identity
                // does not count even when the person's startup files export it (installation.rs).
                let installation = crate::installation::layout();
                vars.retain(|(name, _)| name.to_str().is_none_or(|name| installation.passes(name)));
                eprintln!("env: {} variables of the person's from {} in {} ms", vars.len(), shell.display(), started.elapsed().as_millis());
                // Said once, by name, never by value: what the login sets for locale, proxy and
                // trust reaches the person's processes, not Cadrega's own requests.
                let unused = for_the_person_only(&vars);
                if !unused.is_empty() {
                    eprintln!("env: the login shell sets {}; Cadrega's own requests (and its core's and helper's locale) do not use them: only the person's processes are given them", unused.join(" "));
                }
                vars
            }
            Err(error) => {
                eprintln!("env: {} gave no environment ({error}); the person's processes start with the shell's own", shell.display());
                own_as_person()
            }
        };
        let _ = tx.send(Environment { person, folder: home });
    });
    Reading(rx)
}

/// Runs the person's shell as a login and interactive one, which reads every startup file
/// a terminal's would (the PATH is often set only in .zshrc), and reads what it prints.
fn login_shell(shell: &Path, home: Option<&Path>) -> Result<Vec<(OsString, OsString)>, String> {
    let mark = format!("_CADREGA_ENV_{}_", uuid::Uuid::new_v4().simple());
    // One command any shell runs the same way (zsh, bash, fish, nu, tcsh…): sh prints the
    // environment it inherited, each variable ended by a NUL, so values may hold newlines.
    let script = format!("/bin/sh -c 'printf %s {mark}; /usr/bin/env -0; printf %s {mark}'");
    let name = shell.file_name().and_then(OsStr::to_str).unwrap_or_default();
    // csh and tcsh take -l only alone.
    let flags: &[&str] = if matches!(name, "csh" | "tcsh") { &["-i", "-c"] } else { &["-l", "-i", "-c"] };
    let mut command = Command::new(shell);
    command.args(flags).arg(&script).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    if let Some(home) = home {
        command.current_dir(home);
    }
    // The shield's launcher has already made a session without a terminal. Keep the login shell
    // there so the check supervisor owns anything its startup files leave behind.
    if !crate::shield::enabled() {
        // A person's login shell gets a session of its own for terminal job control.
        // SAFETY: setsid is async-signal-safe, and nothing else runs between fork and exec.
        unsafe {
            command.pre_exec(|| if libc::setsid() == -1 { Err(std::io::Error::last_os_error()) } else { Ok(()) });
        }
    }
    let mut child = command.spawn().map_err(|e| e.to_string())?;
    let mut stdout = child.stdout.take().ok_or("no output")?;
    let (tx, rx) = std::sync::mpsc::channel();
    let printed = mark.clone().into_bytes();
    std::thread::spawn(move || {
        // Read until both marks are there, not until the output ends: whatever a startup
        // file leaves running with the shell's output (a watcher started with `&`) keeps it
        // open for as long as it runs.
        let (mut out, mut chunk) = (Vec::new(), [0; 8192]);
        while !complete(&out, &printed) {
            match stdout.read(&mut chunk) {
                Ok(0) => break,
                Ok(read) => out.extend_from_slice(&chunk[..read]),
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
                Err(_) => break,
            }
        }
        let _ = tx.send(out);
        // What is printed after that is read and dropped: nothing the shell runs as it ends,
        // or left running, finds its output closed.
        let _ = std::io::copy(&mut stdout, &mut std::io::sink());
    });
    let out = match rx.recv_timeout(TIMEOUT) {
        Ok(out) => {
            // It has said all it had to. It ends by itself (its logout files run), beside
            // the core's start; one that does not goes with its group.
            std::thread::spawn(move || {
                if !ended(&mut child, Duration::from_secs(2)) {
                    kill(&mut child);
                }
            });
            out
        }
        Err(_) => {
            kill(&mut child);
            // What it had printed, if the second mark came as it was stopped.
            match rx.recv_timeout(Duration::from_millis(200)) {
                Ok(out) if complete(&out, mark.as_bytes()) => out,
                _ => return Err(format!("still starting after {} s", TIMEOUT.as_secs())),
            }
        }
    };
    parse(&out, mark.as_bytes()).ok_or_else(|| "nothing between the marks".into())
}

/// Whether the person's shell has ended, waited for `within` at most.
fn ended(child: &mut Child, within: Duration) -> bool {
    let until = Instant::now() + within;
    loop {
        if !matches!(child.try_wait(), Ok(None)) {
            return true;
        }
        if Instant::now() >= until {
            return false;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Stops the person's shell and what it started. Killed, it ends at once; it is waited for
/// a moment, never for good.
fn kill(child: &mut Child) {
    if crate::shield::enabled() {
        let _ = child.kill();
    } else {
        // SAFETY: the unreaped child leads the process group setsid made.
        unsafe { libc::kill(-(child.id() as i32), libc::SIGKILL) };
    }
    ended(child, Duration::from_secs(2));
}

/// Whether both marks are in what the shell printed: all of its environment is there.
fn complete(out: &[u8], mark: &[u8]) -> bool {
    find(out, mark).is_some_and(|start| find(&out[start + mark.len()..], mark).is_some())
}

/// The variables between the two marks of what the shell printed: `NAME=value` entries,
/// each ended by a NUL. What the startup files print before and after is left out, and so
/// are `SKIPPED`.
fn parse(out: &[u8], mark: &[u8]) -> Option<Vec<(OsString, OsString)>> {
    let start = find(out, mark)? + mark.len();
    let end = start + find(&out[start..], mark)?;
    let vars = out[start..end]
        .split(|b| *b == 0)
        .filter_map(|entry| {
            let at = entry.iter().position(|b| *b == b'=').filter(|at| *at > 0)?;
            let (name, value) = (&entry[..at], &entry[at + 1..]);
            let skipped = SKIPPED.iter().any(|s| s.as_bytes() == name);
            (!skipped).then(|| (OsStr::from_bytes(name).to_owned(), OsStr::from_bytes(value).to_owned()))
        })
        .collect::<Vec<_>>();
    (!vars.is_empty()).then_some(vars)
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn var(name: &str, value: &str) -> (OsString, OsString) {
        (name.into(), value.into())
    }

    #[test]
    fn reads_the_variables_between_the_marks() {
        let out = b"Last login: today\nwelcome!\n_M_PATH=/opt/homebrew/bin:/usr/bin\0HOME=/Users/a\0NOTE=two\nlines\0EMPTY=\0_M_bye\n";
        let vars = parse(out, b"_M_").unwrap();
        assert_eq!(vars, vec![var("PATH", "/opt/homebrew/bin:/usr/bin"), var("HOME", "/Users/a"), var("NOTE", "two\nlines"), var("EMPTY", "")]);
    }

    #[test]
    fn leaves_out_the_shells_bookkeeping_and_what_is_no_variable() {
        let out = b"_M_PWD=/\0OLDPWD=/tmp\0SHLVL=3\0_=/usr/bin/env\0=nameless\0garbage\0LANG=it_IT.UTF-8\0_M_";
        assert_eq!(parse(out, b"_M_").unwrap(), vec![var("LANG", "it_IT.UTF-8")]);
    }

    #[test]
    fn a_value_equal_signs_and_bytes_that_are_not_utf8_survive() {
        let out = b"_M_OPTS=a=b=c\0RAW=\xff\xfe\0_M_";
        let vars = parse(out, b"_M_").unwrap();
        assert_eq!(vars[0], var("OPTS", "a=b=c"));
        assert_eq!(vars[1].1.as_bytes(), b"\xff\xfe");
    }

    #[test]
    fn nothing_without_both_marks() {
        assert!(parse(b"zsh: command not found: nvm\n", b"_M_").is_none());
        assert!(parse(b"_M_PATH=/usr/bin\0", b"_M_").is_none());
        assert!(parse(b"_M__M_", b"_M_").is_none());
    }

    #[test]
    fn gives_cadregas_own_the_folder_and_never_the_persons_variables() {
        let environment = Environment { person: vec![var("CADREGA_ENV_TEST", "login"), var("NODE_OPTIONS", "--require /x.cjs")], folder: Some("/tmp".into()) };
        let mut command = Command::new("/bin/sh");
        command.env_remove("CADREGA_ENV_TEST").env_remove("NODE_OPTIONS");
        environment.apply(&mut command).env("CADREGA_ENV_OWN", "shell");
        let out = command.args(["-c", "printf '%s|%s|%s|%s' \"$CADREGA_ENV_TEST\" \"$NODE_OPTIONS\" \"$CADREGA_ENV_OWN\" \"$(pwd -P)\""]).output().unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout), "||shell|/private/tmp");
        // The core is given it as data, one value.
        let said: serde_json::Value = serde_json::from_str(&environment.person_json()).unwrap();
        assert_eq!(said, serde_json::json!({ "CADREGA_ENV_TEST": "login", "NODE_OPTIONS": "--require /x.cjs" }));
    }

    #[test]
    fn names_what_only_the_persons_processes_are_given() {
        let vars = vec![var("LANG", "it_IT.UTF-8"), var("LC_ALL", "it_IT"), var("HTTPS_PROXY", "http://proxy:1"), var("SSL_CERT_FILE", "/x.pem"), var("PATH", "/usr/bin"), var("SECRET_TOKEN", "x")];
        assert_eq!(for_the_person_only(&vars), vec!["HTTPS_PROXY", "LANG", "LC_ALL", "SSL_CERT_FILE"]);
        assert!(for_the_person_only(&[var("PATH", "/usr/bin")]).is_empty());
    }

    #[test]
    fn the_login_shell_is_the_users_record_and_listed() {
        let shell = login_shell_path();
        let listed = std::fs::read_to_string("/etc/shells").unwrap();
        assert!(listed.lines().any(|line| Path::new(line.trim()) == shell.as_path()) || shell == Path::new("/bin/zsh"), "{}", shell.display());
        // Whatever the environment says: SHELL is never read.
        let source = include_str!("env.rs");
        let code = &source[..source.find("#[cfg(test)]").unwrap()];
        assert!(!code.contains(&["var_os(\"", "SHELL\")"].concat()) && !code.contains(&["var(\"", "SHELL\")"].concat()));
    }

    #[test]
    fn reads_a_real_login_shell() {
        // /bin/sh as a login shell reads /etc/profile, which macOS ships: the PATH it sets
        // comes back, and the marks keep out what it prints.
        let vars = login_shell(Path::new("/bin/sh"), Some(Path::new("/tmp"))).unwrap();
        let path = vars.iter().find(|(k, _)| k == "PATH").map(|(_, v)| v.to_string_lossy().to_string()).unwrap();
        assert!(path.split(':').any(|p| p == "/usr/bin"), "{path}");
        assert!(!vars.iter().any(|(k, _)| k == "PWD"));
    }

    #[test]
    fn both_marks_are_all_of_it() {
        assert!(!complete(b"", b"_M_"));
        assert!(!complete(b"hello _M_PATH=/usr/bin\0", b"_M_"));
        assert!(!complete(b"_M_PATH=/usr/bin\0_M", b"_M_"));
        assert!(complete(b"hello _M_PATH=/usr/bin\0_M_", b"_M_"));
    }

    #[test]
    fn does_not_wait_for_what_a_startup_file_left_running() {
        use std::os::unix::fs::PermissionsExt;
        // A shell whose startup leaves something running with its output, as a `.zshrc` that
        // starts a watcher with `&` does: the output does not end while that runs.
        let shell = std::env::temp_dir().join(format!("cadrega-env-shell-{}", std::process::id()));
        std::fs::write(&shell, "#!/bin/sh\nsleep 15 &\nexec /bin/sh \"$@\"\n").unwrap();
        std::fs::set_permissions(&shell, std::fs::Permissions::from_mode(0o755)).unwrap();
        let started = Instant::now();
        let vars = login_shell(&shell, Some(Path::new("/tmp")));
        let _ = std::fs::remove_file(&shell);
        assert!(vars.unwrap().iter().any(|(k, _)| k == "PATH"));
        assert!(started.elapsed() < TIMEOUT, "read at the second mark, not when the output ends");
    }
}
