//! For repository checks only. Subscribe before running AppKit. The workspace notification
//! carries a pid; only inspect the one this process owns. The local center covers every window.
use cocoa::base::{BOOL, YES, id, nil};
use objc::{class, declare::ClassDecl, msg_send, runtime::{Object, Sel}, sel, sel_impl};

pub const VIOLATION: i32 = 79;
const CHECKOUT_TAG: &str = concat!("cadrega-shield-root=", env!("SHELL_BUILD_CHECKOUT_ID"), ";");
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Lane { Installed, Check }

static PROMPT_DATA: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();
static LANE: std::sync::OnceLock<Lane> = std::sync::OnceLock::new();

const IMAGE_MARKER: &str = "cadrega-shield-image-v3";

#[derive(serde::Deserialize)]
struct CheckImage {
    checkout: std::path::PathBuf,
    image: std::path::PathBuf,
    dev: String,
    ino: String,
    sha256: String,
}

pub fn init(layout: &crate::installation::Layout, args: &[String]) -> bool {
    let packaged = layout.packaged();
    !packaged && *LANE.get_or_init(|| {
        let Ok(exe) = std::env::current_exe().and_then(std::fs::canonicalize) else {
            fail("cannot identify the unbundled shell executable");
        };
        let versions = crate::installed::install_roots();
        let versions = versions.as_ref().and_then(|roots| roots.iter().find(|root|
            root.canonicalize().is_ok_and(|root| exe.starts_with(root))));
        let proof = std::env::var(crate::installed::LAUNCH_PROOF).ok();
        let logger = args.is_empty() && std::env::var_os("CADREGA_WINDOW_LOG_FD").is_some();
        let lane = unbundled_lane(&exe, versions.map(std::path::PathBuf::as_path), args,
            std::env::vars_os().filter_map(|(name, _)| name.into_string().ok()), &layout.data,
            proof.as_deref().map(|value| (value, logger)))
            .unwrap_or_else(|reason| fail(reason));
        if lane == Lane::Installed {
            crate::installation::use_verified_install(exe.parent().expect("a verified version has a folder"));
        } else {
            check_image();
        }
        lane
    }) == Lane::Check
}

fn unbundled_lane(exe: &std::path::Path, versions: Option<&std::path::Path>, args: &[String], names: impl Iterator<Item = String>, data: &std::path::Path, proof: Option<(&str, bool)>) -> Result<Lane, &'static str> {
    let installed = versions.and_then(|root| root.canonicalize().ok()).is_some_and(|root| exe.starts_with(root));
    if installed || crate::installed::receipt_in_ancestors(exe) {
        return if installed && crate::installed::ordinary_request(args, names, data) && !image_location(exe)
            && versions.is_some_and(|root| {
                if let Some((value, logger)) = proof {
                    // installed_key also authenticates the parent's inherited logger socket.
                    if logger && !crate::installed::same_image_parent(exe) {
                        return false;
                    }
                    crate::installed::accept_proof(exe, root, data, value, logger).is_ok()
                        || crate::installed::verify(exe, root)
                } else {
                    crate::installed::verify(exe, root)
                }
            })
        {
            Ok(Lane::Installed)
        } else {
            Err("installation receipt is invalid, misplaced or was asked to run a check")
        };
    }
    if image_location(exe) { return Ok(Lane::Check); }
    Err("unbundled shell requires a verified installation or checked image")
}

pub fn installed() -> bool {
    LANE.get().copied() == Some(Lane::Installed)
}

fn check_image() {
    let requested = std::env::var_os("CADREGA_SHELL_SHIELD").as_deref() == Some(std::ffi::OsStr::new("1"));
    let root = u64::from_str_radix(env!("SHELL_BUILD_CHECKOUT_ID"), 16).unwrap();
    let Ok(exe) = std::env::current_exe() else {
        fail("cannot identify the check executable");
    };
    if !image_location(&exe) {
        fail("unbundled shell requires an image from the checked launcher");
    }
    let receipt = std::env::var("CADREGA_CHECK_IMAGE").ok()
        .and_then(|value| serde_json::from_str::<CheckImage>(&value).ok());
    if !requested || !receipt.is_some_and(|receipt| receipt.verifies(&exe, root)) {
        fail("repository check image identity or digest did not match");
    }
    if std::env::var_os("CADREGA_LOGIN_SHELL").is_some_and(|value| value == "1") {
        fail("a shielded check cannot read a login shell");
    }
    let Some(data) = verified_data() else {
        fail("data folder was not created by the check launcher or changed");
    };
    if PROMPT_DATA.set(data).is_err() { fail("check prompt data was already set"); }
    unsafe { cadrega_install_shield_backstop() };
    log_verified_image();
}

pub fn log_verified_image() {
    eprintln!("shield pid {}: verified {IMAGE_MARKER} [{CHECKOUT_TAG}]", std::process::id());
}

#[derive(serde::Deserialize)]
struct CheckData {
    path: std::path::PathBuf,
    dev: String,
    ino: String,
}

fn verified_data() -> Option<std::path::PathBuf> {
    let data = std::env::var_os("CADREGA_DATA_DIR").map(std::path::PathBuf::from);
    let proof = std::env::var("CADREGA_CHECK_DATA").ok()
        .and_then(|value| serde_json::from_str::<CheckData>(&value).ok());
    data.filter(|data| proof.is_some_and(|proof| proof.valid(data)))
}

impl CheckData {
    fn valid(&self, data: &std::path::Path) -> bool {
        use std::os::unix::fs::MetadataExt;
        let name = data.file_name().and_then(|name| name.to_str()).unwrap_or_default();
        let check_name = name.strip_prefix("check-data-").is_some_and(random_suffix)
            || (name == "data" && data.parent().and_then(std::path::Path::file_name)
                .and_then(|name| name.to_str()).and_then(|name| name.strip_prefix("check-anchor-"))
                .is_some_and(random_suffix));
        check_name && data == self.path
            && std::fs::canonicalize(data).as_deref().ok() == Some(data)
            && std::fs::symlink_metadata(data).is_ok_and(|info| {
                info.is_dir() && info.uid() == unsafe { libc::geteuid() } && info.mode() & 0o777 == 0o700
                    && self.dev.parse::<u64>().ok() == Some(info.dev())
                    && self.ino.parse::<u64>().ok() == Some(info.ino())
            })
    }
}

fn random_suffix(suffix: &str) -> bool {
    suffix.len() == 6 && suffix.bytes().all(|b| b.is_ascii_alphanumeric())
}

fn image_location(path: &std::path::Path) -> bool {
    fn private_name(path: Option<&std::path::Path>, prefix: &str) -> bool {
        path.and_then(std::path::Path::file_name).and_then(|name| name.to_str())
            .and_then(|name| name.strip_prefix(prefix))
            .is_some_and(random_suffix)
    }
    let image = path.parent();
    path.file_name().is_some_and(|name| name == "cadrega-shell")
        && private_name(image, "shield-image-")
        && private_name(image.and_then(std::path::Path::parent), "check-anchor-")
}

#[cfg(test)]
fn own_build_output(path: &std::path::Path, root: u64) -> bool {
    let Some(checkout) = path.ancestors().nth(3) else { return false };
    (path == checkout.join("target/release/cadrega-shell") || path == checkout.join("target/debug/cadrega-shell"))
        && crate::shield_root::id(checkout) == root
}

impl CheckImage {
    fn verifies(&self, exe: &std::path::Path, root: u64) -> bool {
        use sha2::{Digest, Sha256};
        use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
        let uid = unsafe { libc::geteuid() };
        if self.image != exe
            || std::fs::canonicalize(exe).as_deref().ok() != Some(exe)
            || std::fs::canonicalize(&self.checkout).ok().as_ref() != Some(&self.checkout)
            || crate::shield_root::id(&self.checkout) != root
            || !exe.ancestors().skip(1).take(2).all(|parent| {
                std::fs::symlink_metadata(parent).is_ok_and(|meta| {
                    meta.is_dir() && meta.uid() == uid && meta.mode() & 0o777 == 0o700
                })
            })
        {
            return false;
        }
        let Ok(mut file) = std::fs::OpenOptions::new().read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(exe) else { return false };
        let Ok(meta) = file.metadata() else { return false };
        if !meta.is_file() || meta.nlink() != 1 || meta.uid() != uid || meta.mode() & 0o777 != 0o500
            || self.dev.parse::<u64>().ok() != Some(meta.dev()) || self.ino.parse::<u64>().ok() != Some(meta.ino())
        {
            return false;
        }
        let mut hasher = Sha256::new();
        std::io::copy(&mut file, &mut hasher).is_ok()
            && format!("{:x}", hasher.finalize()) == self.sha256
            && std::fs::symlink_metadata(exe).is_ok_and(|current| {
                current.dev() == meta.dev() && current.ino() == meta.ino() && current.nlink() == 1
                    && current.mtime() == meta.mtime() && current.mtime_nsec() == meta.mtime_nsec()
            })
    }
}

#[cfg(test)]
#[test]
fn an_installed_copy_is_outside_the_build_checkout_and_not_a_check_image() {
    use std::path::Path;
    let root = crate::shield_root::id(Path::new("/Developer/Cadrega"));
    assert!(own_build_output(Path::new("/Developer/Cadrega/target/release/cadrega-shell"), root));
    let installed = Path::new("/synthetic-install/versioni/v/cadrega-shell");
    assert!(!image_location(installed));
    assert!(!own_build_output(installed, root));
    assert!(!own_build_output(Path::new("/Developer/Cadrega-old/target/release/cadrega-shell"), root));
    assert!(image_location(Path::new("/private/tmp/check-anchor-QG6c4c/shield-image-SD3h5j/cadrega-shell")));
}

pub fn enabled() -> bool {
    LANE.get().copied() == Some(Lane::Check)
}

/// All shell entry points that create windows use this constructor, including the check tools.
pub fn application() -> gpui::Application {
    let application = if enabled() {
        observe();
        gpui::Application::without_activation_with_prompt_handler(present_prompt)
    } else {
        gpui::Application::new()
    };
    application.with_assets(crate::kit::Assets)
}

fn present_prompt(
    level: gpui::PromptLevel,
    title: &str,
    detail: Option<&str>,
    buttons: &[gpui::PromptButton],
) -> futures::channel::oneshot::Receiver<usize> {
    use gpui::{PromptButton as Button, PromptLevel as Level};
    let level = match level { Level::Info => "info", Level::Warning => "warning", Level::Critical => "critical" };
    let focus = Button::space_focus(buttons).map(|(index, _)| index);
    let default = buttons.iter().position(|button| matches!(button, Button::Default(_) | Button::DefaultCancel(_))).or_else(|| (!buttons.is_empty()).then_some(0));
    let request = serde_json::json!({
        "source": "shell", "level": level, "title": title, "detail": detail.unwrap_or_default(),
        "buttons": buttons.iter().enumerate().map(|(index, button)| serde_json::json!({
            "label": button.label().to_string(), "default": Some(index) == default,
            "focus": Some(index) == focus, "cancel": matches!(button, Button::Cancel(_) | Button::DefaultCancel(_)),
        })).collect::<Vec<_>>(),
    });
    let count = buttons.len();
    let (send, answer) = futures::channel::oneshot::channel();
    std::thread::spawn(move || {
        eprintln!("shield prompt: {request}");
        let result = PROMPT_DATA.get().and_then(|data| exchange_prompt(data, &request, count).ok())
            .unwrap_or_else(|| fail("no matching launcher answer for the modal prompt"));
        eprintln!("shield prompt answer: {result}");
        let _ = send.send(result);
    });
    answer
}

fn exchange_prompt(data: &std::path::Path, request: &serde_json::Value, count: usize) -> std::io::Result<usize> {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::os::unix::{fs::{FileTypeExt, MetadataExt}, net::UnixStream};
    let path = data.join(".prompt.sock");
    let meta = std::fs::symlink_metadata(&path)?;
    if !meta.file_type().is_socket() || meta.uid() != unsafe { libc::geteuid() } || meta.mode() & 0o777 != 0o600 {
        return Err(std::io::Error::other("prompt socket is not private"));
    }
    let mut socket = UnixStream::connect(path)?;
    socket.set_read_timeout(Some(std::time::Duration::from_secs(90)))?;
    socket.set_write_timeout(Some(std::time::Duration::from_secs(1)))?;
    writeln!(socket, "{request}")?;
    let mut line = String::new();
    BufReader::new(socket).take(256).read_line(&mut line)?;
    let answer: usize = serde_json::from_str(&line)?;
    if answer < count { Ok(answer) } else { Err(std::io::Error::other("invalid prompt answer")) }
}

#[cfg(test)]
#[test]
fn owner_prompt_never_invokes_the_check_presenter() {
    assert_eq!(gpui::offer_shield_prompt::<usize>(true, || panic!("owner used the check presenter")), None);
    assert_eq!(gpui::offer_shield_prompt(false, || Some(2)), Some(2));
}

#[cfg(test)]
#[test]
fn native_prompt_transport_uses_only_the_private_launcher_socket() {
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::{fs::PermissionsExt, net::UnixListener};

    let data = std::env::temp_dir().join(format!("check-prompt-rust-{}", std::process::id()));
    std::fs::create_dir(&data).unwrap();
    let path = data.join(".prompt.sock");
    let listener = UnixListener::bind(&path).unwrap();
    let request = serde_json::json!({ "source":"shell", "title":"Cadrega non si è chiusa" });
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o666)).unwrap();
    assert!(exchange_prompt(&data, &request, 4).is_err());
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();

    let answer = std::thread::scope(|scope| {
        let expected = &request;
        let peer = scope.spawn(move || {
            let (mut connected, _) = listener.accept().unwrap();
            let mut line = String::new();
            BufReader::new(&connected).read_line(&mut line).unwrap();
            assert_eq!(&serde_json::from_str::<serde_json::Value>(&line).unwrap(), expected);
            connected.write_all(b"3\n").unwrap();
        });
        let answer = exchange_prompt(&data, &request, 4);
        peer.join().unwrap();
        answer
    });
    std::fs::remove_dir_all(&data).unwrap();
    assert_eq!(answer.unwrap(), 3);
}

unsafe extern "C" {
    fn cadrega_install_shield_backstop();
    fn cadrega_shield_level() -> isize;
    #[cfg(test)]
    fn cadrega_shield_accepts_window(level: i64, ignores_mouse: i32, key: i32, main: i32) -> i32;
}

#[cfg(test)]
#[test]
fn native_backstop_rejects_an_order_at_the_wrong_level_or_a_key_window() {
    let level = unsafe { cadrega_shield_level() } as i64;
    unsafe {
        assert_eq!(cadrega_shield_accepts_window(level, 1, 0, 0), 1);
        assert_eq!(cadrega_shield_accepts_window(0, 1, 0, 0), 0);
        assert_eq!(cadrega_shield_accepts_window(level, 1, 1, 0), 0);
        assert_eq!(cadrega_shield_accepts_window(level, 1, 0, 1), 0);
        assert_eq!(cadrega_shield_accepts_window(level, 0, 0, 0), 0);
    }
}

#[link(name = "AppKit", kind = "framework")]
unsafe extern "C" {
    static NSModalPanelRunLoopMode: id;
    static NSWorkspaceApplicationKey: id;
    static NSWorkspaceDidActivateApplicationNotification: id;
    static NSApplicationDidBecomeActiveNotification: id;
    static NSApplicationWillTerminateNotification: id;
    static NSWindowDidBecomeKeyNotification: id;
    static NSWindowDidBecomeMainNotification: id;
}

#[link(name = "Foundation", kind = "framework")]
unsafe extern "C" { static NSRunLoopCommonModes: id; }

pub fn fail(reason: &str) -> ! {
    eprintln!("shield violation pid {}: {reason}", std::process::id());
    std::process::exit(VIOLATION);
}

fn observe() {
    unsafe {
        let Some(mut class) = ClassDecl::new("CadregaShieldObserver", class!(NSObject)) else {
            fail("could not declare the shield observer");
        };
        class.add_method(sel!(activated:), activated as extern "C" fn(&Object, Sel, id));
        class.add_method(sel!(windowState:), window_state as extern "C" fn(&Object, Sel, id));
        class.add_method(sel!(terminating:), terminating as extern "C" fn(&Object, Sel, id));
        class.add_method(sel!(checkPolicy:), check_policy as extern "C" fn(&Object, Sel, id));
        let observer: id = msg_send![class.register(), new];
        let workspace: id = msg_send![class!(NSWorkspace), sharedWorkspace];
        let workspace_center: id = msg_send![workspace, notificationCenter];
        let center: id = msg_send![class!(NSNotificationCenter), defaultCenter];
        let registrations = [
            (workspace_center, NSWorkspaceDidActivateApplicationNotification, sel!(activated:)),
            (center, NSApplicationDidBecomeActiveNotification, sel!(activated:)),
            (center, NSWindowDidBecomeKeyNotification, sel!(windowState:)),
            (center, NSWindowDidBecomeMainNotification, sel!(windowState:)),
            (center, NSApplicationWillTerminateNotification, sel!(terminating:)),
        ];
        if observer == nil || workspace_center == nil || center == nil || workspace == nil
            || !registration_ready(NSWorkspaceApplicationKey, &registrations)
        {
            fail("could not register the shield observer");
        }
        for (center, name, selector) in registrations {
            let _: () = msg_send![center, addObserver:observer selector:selector name:name object:nil];
        }
        let run_loop: id = msg_send![class!(NSRunLoop), mainRunLoop];
        let timer: id = msg_send![class!(NSTimer), timerWithTimeInterval:0.25_f64 target:observer selector:sel!(checkPolicy:) userInfo:nil repeats:YES];
        if timer == nil || run_loop == nil || NSRunLoopCommonModes == nil || NSModalPanelRunLoopMode == nil {
            fail("could not schedule shield policy monitoring");
        }
        let _: () = msg_send![run_loop, addTimer:timer forMode:NSRunLoopCommonModes];
        let _: () = msg_send![run_loop, addTimer:timer forMode:NSModalPanelRunLoopMode];
    }
    eprintln!("shield pid {}: observing workspace activation and local key/main before AppKit [cadrega-shield-policy-v2 {CHECKOUT_TAG}]", std::process::id());
}

fn registration_ready(key: id, registrations: &[(id, id, Sel)]) -> bool {
    key != nil && registrations.iter().all(|&(center, name, _)| center != nil && name != nil)
}

#[cfg(test)]
#[test]
fn shield_rejects_missing_workspace_key_center_or_notification_name() {
    let present = std::ptr::dangling_mut();
    let selector = sel!(activated:);
    assert!(registration_ready(present, &[(present, present, selector)]));
    assert!(!registration_ready(nil, &[(present, present, selector)]));
    assert!(!registration_ready(present, &[(nil, present, selector)]));
    assert!(!registration_ready(present, &[(present, nil, selector)]));
}

extern "C" fn activated(_: &Object, _: Sel, note: id) {
    unsafe {
        let notification_name: id = msg_send![note, name];
        let workspace: BOOL = msg_send![notification_name, isEqualToString:NSWorkspaceDidActivateApplicationNotification];
        if workspace == YES {
            let info: id = msg_send![note, userInfo];
            let app: id = msg_send![info, objectForKey:NSWorkspaceApplicationKey];
            let pid: i32 = msg_send![app, processIdentifier];
            if pid == std::process::id() as i32 {
                fail("NSWorkspace reported our pid as active");
            }
        } else {
            fail("AppKit reported this application became active");
        }
    }
}

extern "C" fn window_state(_: &Object, _: Sel, _: id) {
    fail("AppKit reported a window became key or main");
}

extern "C" fn terminating(_: &Object, _: Sel, _: id) {
    check("terminating");
}

unsafe fn window_flags(window: id) -> (bool, bool) {
    unsafe {
        let key: BOOL = msg_send![window, isKeyWindow];
        let main: BOOL = msg_send![window, isMainWindow];
        (key == YES, main == YES)
    }
}

/// The periodic look's stage, as the helper names its own (check-shield.ts).
const SAMPLE: &str = "activation policy sample";

extern "C" fn check_policy(_: &Object, _: Sel, _: id) {
    check_windows(SAMPLE);
}

/// LaunchServices asked again about this process, by its pid (diagnosis only): -1 without an answer.
fn fresh_process_policy() -> isize {
    unsafe {
        let fresh: id = msg_send![class!(NSRunningApplication), runningApplicationWithProcessIdentifier: std::process::id() as i32];
        if fresh == nil { -1 } else { msg_send![fresh, activationPolicy] }
    }
}

const PROHIBITED: isize = cocoa::appkit::NSApplicationActivationPolicy::NSApplicationActivationPolicyProhibited as isize;

/// The policy readings that differed at a check: NSApp's, the process's as LaunchServices has it (-1
/// without one), what LaunchServices said when asked again by pid (-1 without an answer), and at which
/// stage.
#[derive(Clone, Debug, Default, PartialEq)]
struct Doubt {
    policy: isize,
    process: isize,
    fresh: isize,
    stage: String,
}

/// The episodes of this process's life: whether a doubt waits for the next periodic sample, how many
/// were opened (never reset), and the last one's readings. An episode is a doubt opened: the checks
/// that differ while it is open are the same episode, until a sample decides.
#[derive(Debug, Default)]
struct Doubts {
    pending: bool,
    episodes: u32,
    last: Doubt,
}

/// The episode that is refused whatever comes between: at most two are said in a process's life.
const EPISODES_REFUSED: u32 = 3;

/// What one check's policy readings mean after the checks before it.
#[derive(Debug, PartialEq)]
enum PolicyReading {
    /// As the shield wants it, or a doubt the sample cleared.
    InOrder,
    /// LaunchServices asked again answers with another type than Prohibited: a real change of the
    /// process's type, refused at once with what it answered.
    Changed { fresh: isize },
    /// A doubt opened: said, not refused.
    DifferedOnce(Doubt),
    /// Differing again while a doubt is open, at a stage: the same episode, the sample decides.
    Waiting,
    /// Refused, with the episode before: differing again at the sample after it (`third` false), or
    /// the third episode of the process's life (`third` true).
    Refused { fresh: isize, before: Doubt, third: bool },
}

/// NSApp's policy and the process's as LaunchServices has it both follow the process's type. While
/// another app starts on the Mac both can read for an instant the type the bundle declares, and
/// LaunchServices asked again by pid (`fresh`) does not answer. So when either differs from
/// Prohibited, LaunchServices is asked again: answering with another type, a real change, refused at
/// once; not answering, or Prohibited, a doubt, said, and refused when the next periodic sample differs
/// too. A check at a stage never decides a doubt, whatever it reads: the sample after it does, and the
/// checks that differ while it is open are the same episode. The third episode in the process's life is
/// refused, so a reading that comes and goes, or that differs only while windows are made, is refused
/// too.
fn judge_policies(stage: &str, policy: isize, process: isize, fresh: impl FnOnce() -> isize, doubts: &mut Doubts) -> PolicyReading {
    let sample = stage == SAMPLE;
    if policy == PROHIBITED && process == PROHIBITED {
        if sample {
            doubts.pending = false;
        }
        return PolicyReading::InOrder;
    }
    let fresh = fresh();
    if fresh >= 0 && fresh != PROHIBITED {
        return PolicyReading::Changed { fresh };
    }
    let again = doubts.pending && sample;
    let third = !doubts.pending && doubts.episodes + 1 >= EPISODES_REFUSED;
    if again || third {
        return PolicyReading::Refused { fresh, before: doubts.last.clone(), third };
    }
    if doubts.pending {
        return PolicyReading::Waiting;
    }
    let said = Doubt { policy, process, fresh, stage: stage.to_string() };
    doubts.pending = true;
    doubts.episodes += 1;
    doubts.last = said.clone();
    PolicyReading::DifferedOnce(said)
}

static DOUBTS: std::sync::Mutex<Doubts> =
    std::sync::Mutex::new(Doubts { pending: false, episodes: 0, last: Doubt { policy: 0, process: 0, fresh: 0, stage: String::new() } });

fn require_prohibited(stage: &str) -> id {
    unsafe {
        let app: id = msg_send![class!(NSApplication), sharedApplication];
        if app == nil {
            fail("AppKit application unavailable");
        }
        // Read once: judged from these values, and a refusal says these.
        let process: id = msg_send![class!(NSRunningApplication), currentApplication];
        let process_policy: isize = if process == nil { -1 } else { msg_send![process, activationPolicy] };
        let active: BOOL = msg_send![app, isActive];
        let policy: isize = msg_send![app, activationPolicy];
        let said = |fresh: isize| format!("stage={stage} active={} policy={policy} process-policy={process_policy} fresh-policy={fresh}", (active == YES) as u8);
        // NSApp active does not come from LaunchServices: refused at once, whatever the policies say.
        if active == YES {
            fail(&format!("application active or its policy is not Prohibited [{}]", said(fresh_process_policy())));
        }
        let mut doubts = DOUBTS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        match judge_policies(stage, policy, process_policy, fresh_process_policy, &mut doubts) {
            PolicyReading::Changed { fresh } => fail(&format!("application active or its policy is not Prohibited [{}]", said(fresh))),
            PolicyReading::Refused { fresh, before, third } => fail(&format!(
                "application active or its policy is not Prohibited [{}; {}: stage={} policy={} process-policy={} fresh-policy={}]",
                said(fresh),
                if third { "episode 3 in this process, before" } else { "before" },
                before.stage,
                before.policy,
                before.process,
                before.fresh
            )),
            // Never a panic on a standard error that does not take it (a full non-blocking pipe):
            // the shell would end with another status than 79 just when LaunchServices wavers.
            PolicyReading::DifferedOnce(said) => {
                use std::io::Write as _;
                let _ = writeln!(
                    std::io::stderr(),
                    "shield pid {}: process reading differed once: policy={} process-policy={} fresh-policy={} stage={}",
                    std::process::id(),
                    said.policy,
                    said.process,
                    said.fresh,
                    said.stage
                );
            }
            PolicyReading::InOrder | PolicyReading::Waiting => {}
        }
        app
    }
}

#[cfg(test)]
mod policy_reading_tests {
    use super::*;

    const REGULAR: isize = 0;
    const ACCESSORY: isize = 1;

    fn read(stage: &str, policy: isize, process: isize, fresh: isize, doubts: &mut Doubts) -> PolicyReading {
        judge_policies(stage, policy, process, || fresh, doubts)
    }

    fn doubt(policy: isize, process: isize, fresh: isize, stage: &str) -> Doubt {
        Doubt { policy, process, fresh, stage: stage.into() }
    }

    #[test]
    fn the_declared_type_with_no_answer_once_is_said_and_not_refused() {
        // Both policies at the type the bundle declares (0), LaunchServices not answering by pid.
        let mut doubts = Doubts::default();
        assert_eq!(read(SAMPLE, REGULAR, REGULAR, -1, &mut doubts), PolicyReading::DifferedOnce(doubt(REGULAR, REGULAR, -1, SAMPLE)));
        assert_eq!(read(SAMPLE, PROHIBITED, PROHIBITED, PROHIBITED, &mut doubts), PolicyReading::InOrder);
        assert!(!doubts.pending, "the sample after it cleared it");
        // No process and no answer: a doubt too. Two episodes not in a row: both said, none refused.
        assert_eq!(read(SAMPLE, PROHIBITED, -1, -1, &mut doubts), PolicyReading::DifferedOnce(doubt(PROHIBITED, -1, -1, SAMPLE)));
        assert_eq!(read(SAMPLE, PROHIBITED, PROHIBITED, PROHIBITED, &mut doubts), PolicyReading::InOrder);
    }

    #[test]
    fn the_same_at_the_next_sample_is_refused_with_the_reading_before() {
        let mut doubts = Doubts::default();
        assert!(matches!(read(SAMPLE, REGULAR, REGULAR, -1, &mut doubts), PolicyReading::DifferedOnce(_)));
        assert_eq!(read(SAMPLE, REGULAR, REGULAR, -1, &mut doubts), PolicyReading::Refused { fresh: -1, before: doubt(REGULAR, REGULAR, -1, SAMPLE), third: false });
    }

    #[test]
    fn an_answer_with_another_type_is_a_real_change_refused_at_once() {
        let mut doubts = Doubts::default();
        assert_eq!(read(SAMPLE, REGULAR, REGULAR, REGULAR, &mut doubts), PolicyReading::Changed { fresh: REGULAR });
        assert_eq!(read("window opened", ACCESSORY, ACCESSORY, ACCESSORY, &mut doubts), PolicyReading::Changed { fresh: ACCESSORY });
        assert_eq!(read(SAMPLE, PROHIBITED, REGULAR, REGULAR, &mut doubts), PolicyReading::Changed { fresh: REGULAR });
        assert_eq!(doubts.episodes, 0, "nothing said: refused");
    }

    #[test]
    fn a_stage_never_decides_a_doubt_the_sample_after_it_does() {
        let mut doubts = Doubts::default();
        assert!(matches!(read("window opened", PROHIBITED, -1, PROHIBITED, &mut doubts), PolicyReading::DifferedOnce(_)));
        assert_eq!(read("launched", PROHIBITED, PROHIBITED, PROHIBITED, &mut doubts), PolicyReading::InOrder);
        assert!(doubts.pending, "a stage in order does not clear it");
        assert_eq!(
            read(SAMPLE, PROHIBITED, -1, PROHIBITED, &mut doubts),
            PolicyReading::Refused { fresh: PROHIBITED, before: doubt(PROHIBITED, -1, PROHIBITED, "window opened"), third: false }
        );
    }

    #[test]
    fn the_third_episode_in_a_process_is_refused_whatever_comes_between() {
        // Differing at every other sample (the reviewer's bench, turned around): episodes.
        let mut doubts = Doubts::default();
        let mut refused = None;
        for i in 0..1000 {
            let policy = if i % 2 == 0 { REGULAR } else { PROHIBITED };
            if let PolicyReading::Refused { before, third, .. } = read(SAMPLE, policy, policy, -1, &mut doubts) {
                refused = Some((i, before, third));
                break;
            }
        }
        assert_eq!(refused, Some((4, doubt(REGULAR, REGULAR, -1, SAMPLE), true)), "the fifth check, the third episode");
        // Differing only at stages, a sample in order between each: the third episode is refused.
        let mut doubts = Doubts::default();
        for _ in 0..2 {
            assert!(matches!(read("window opened", PROHIBITED, REGULAR, -1, &mut doubts), PolicyReading::DifferedOnce(_)));
            assert_eq!(read(SAMPLE, PROHIBITED, PROHIBITED, PROHIBITED, &mut doubts), PolicyReading::InOrder);
        }
        assert_eq!(
            read("window opened", PROHIBITED, REGULAR, -1, &mut doubts),
            PolicyReading::Refused { fresh: -1, before: doubt(PROHIBITED, REGULAR, -1, "window opened"), third: true }
        );
        assert_eq!(doubts.episodes, 2, "two said, the third refused");
    }

    #[test]
    fn checks_that_differ_while_a_doubt_is_open_are_one_episode() {
        // One wrong instant over a burst of stage checks, then a sample in order: one episode, no refusal.
        let mut doubts = Doubts::default();
        assert!(matches!(read("window opened", REGULAR, REGULAR, -1, &mut doubts), PolicyReading::DifferedOnce(_)));
        for _ in 0..100 {
            assert_eq!(read("window opened", REGULAR, REGULAR, -1, &mut doubts), PolicyReading::Waiting);
        }
        assert_eq!(read(SAMPLE, PROHIBITED, PROHIBITED, PROHIBITED, &mut doubts), PolicyReading::InOrder);
        assert_eq!(doubts.episodes, 1);
    }

    #[test]
    fn active_is_refused_at_once_before_any_policy_is_judged() {
        let source = include_str!("shield.rs");
        let body = &source[source.find("fn require_prohibited(").unwrap()..];
        let active = body.find("if active == YES {").unwrap();
        assert!(active < body.find("judge_policies(stage, policy, process_policy").unwrap());
        assert!(body[active..active + 200].contains("fail(&format!("));
        // The line of a difference never panics on a standard error that does not take it.
        let line = &body[body.find("PolicyReading::DifferedOnce(said) => {").unwrap()..];
        assert!(line[..400].contains("let _ = writeln!(") && !line[..400].contains("eprintln!"));
    }
}

fn check_windows(stage: &str) -> usize {
    unsafe {
        let app = require_prohibited(stage);
        let windows: id = msg_send![app, windows];
        if windows == nil {
            fail("AppKit window list unavailable");
        }
        let count: usize = msg_send![windows, count];
        for i in 0..count {
            let window: id = msg_send![windows, objectAtIndex:i];
            let can_key: BOOL = msg_send![window, canBecomeKeyWindow];
            let can_main: BOOL = msg_send![window, canBecomeMainWindow];
            if window_flags(window) != (false, false) || can_key == YES || can_main == YES {
                fail("window is, or can become, key or main");
            }
            let ignores_pointer: BOOL = msg_send![window, ignoresMouseEvents];
            let level: isize = msg_send![window, level];
            if ignores_pointer != YES || level != cadrega_shield_level() {
                fail("window can receive pointer input or rise above the desktop");
            }
        }
        count
    }
}

pub fn check(at: &str) {
    let count = check_windows(at);
    eprintln!("shield pid {}: {at}, Prohibited, active false, key-window false, main false ({count} windows, ignore pointer)", std::process::id());
}

#[cfg(test)]
mod installed_tests {
    use super::*;
    use crate::installed::RECEIPT;
    use sha2::{Digest, Sha256};
    use std::fs;
    use std::os::unix::fs::{PermissionsExt, symlink};
    use std::path::{Path, PathBuf};

    const COMMIT: &str = "0123456789abcdef0123456789abcdef01234567";

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().canonicalize().unwrap().join(format!("installed-lane-{}", uuid::Uuid::new_v4()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }

        fn version(&self, name: &str) -> PathBuf {
            let path = self.0.join("versioni").join(name).join("cadrega-shell");
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, b"synthetic shell").unwrap();
            path
        }

        fn receipt(&self, exe: &Path) {
            let folder = exe.parent().unwrap();
            let pieces: Vec<String> = serde_json::from_str(include_str!("../../../scripts/install-pieces.json")).unwrap();
            let mut hashes = std::collections::BTreeMap::new();
            for piece in pieces {
                let path = folder.join(&piece);
                if !path.exists() {
                    fs::create_dir_all(path.parent().unwrap()).unwrap();
                    fs::write(&path, &piece).unwrap();
                }
                if piece == "cadrega-shell" || piece.contains("/Contents/MacOS/") {
                    fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
                }
                hashes.insert(piece, format!("{:x}", Sha256::digest(fs::read(path).unwrap())));
            }
            let mut manifest = hashes.iter().filter_map(|(piece, digest)| piece.strip_prefix("dist/")
                    .filter(|path| *path != "build-manifest.json").map(|path| (path, digest.clone())))
                .collect::<std::collections::BTreeMap<_, _>>();
            let chunk = "renderer/assets/synthetic.js";
            fs::create_dir_all(folder.join("dist/renderer/assets")).unwrap();
            fs::write(folder.join("dist").join(chunk), b"synthetic chunk").unwrap();
            manifest.insert(chunk, format!("{:x}", Sha256::digest(b"synthetic chunk")));
            let bytes = serde_json::to_vec(&serde_json::json!({ "format": 1, "files": manifest })).unwrap();
            fs::write(folder.join("dist/build-manifest.json"), &bytes).unwrap();
            hashes.insert("dist/build-manifest.json".to_string(), format!("{:x}", Sha256::digest(&bytes)));
            fs::write(folder.join(RECEIPT), serde_json::to_vec(&serde_json::json!({
                "version": 2, "folder": folder.file_name().unwrap().to_str().unwrap(), "sha256": hashes, "commit": COMMIT,
                "installed_at_ms": 1, "signature": null
            })).unwrap()).unwrap();
        }

        fn lane(&self, exe: &Path, args: &[&str], env: &[&str], data: &Path) -> Result<Lane, &'static str> {
            let exe = exe.canonicalize().unwrap();
            unbundled_lane(&exe, Some(&self.0.join("versioni")), &args.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
                env.iter().map(|s| s.to_string()), data, None)
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) { fs::remove_dir_all(&self.0).unwrap(); }
    }

    #[test]
    fn the_current_symlink_opens_the_verified_installed_lane_without_a_shield() {
        let f = Fixture::new();
        let exe = f.version("20261119-204617-01234567");
        f.receipt(&exe);
        let current = f.0.join("versioni/corrente");
        symlink(exe.parent().unwrap(), &current).unwrap();
        let key = "x".repeat(43);
        assert_eq!(f.lane(&current.join("cadrega-shell"), &[], &["CADREGA_LOGIN_SHELL"], &f.0), Ok(Lane::Installed));
        assert_eq!(f.lane(&exe, &["--computer", &key], &[], &f.0), Ok(Lane::Installed));
    }


    #[test]
    fn an_invalid_launch_proof_requires_full_receipt_verification() {
        let f = Fixture::new();
        let exe = f.version("20261119-204617-01234567");
        f.receipt(&exe);
        let root = f.0.join("versioni");
        let lane = || unbundled_lane(&exe, Some(&root), &[], std::iter::empty(), &f.0, Some(("stale proof", false)));
        assert_eq!(lane(), Ok(Lane::Installed));
        fs::write(exe.parent().unwrap().join("dist/renderer/assets/synthetic.js"), b"changed chunk").unwrap();
        assert!(lane().is_err());
    }

    #[test]
    fn launch_proof_is_bound_to_the_process_role_data_and_unchanged_installation() {
        let f = Fixture::new();
        let exe = f.version("20261119-204617-01234567");
        f.receipt(&exe);
        let root = f.0.join("versioni");
        let proof = crate::installed::synthetic_launch_proof(&exe, &root, &f.0).unwrap();
        let accepts = |data: &Path, logger| crate::installed::accept_proof(&exe, &root, data, &proof, logger).is_ok();
        assert!(accepts(&f.0, false));
        assert!(!accepts(&f.0, true));
        assert!(!accepts(&f.0.join("different-data"), false));
        let other = f.version("20261120-204617-01234567");
        f.receipt(&other);
        assert!(crate::installed::accept_proof(&other, &root, &f.0, &proof, false).is_err());
        fs::write(exe.parent().unwrap().join("dist/renderer/assets/synthetic.js"), b"changed chunk").unwrap();
        assert!(!accepts(&f.0, false));
    }

    #[test]
    fn a_version_with_a_missing_renderer_chunk_is_refused() {
        let f = Fixture::new();
        let exe = f.version("20261119-204617-01234567");
        f.receipt(&exe);
        fs::remove_file(exe.parent().unwrap().join("dist/renderer/assets/synthetic.js")).unwrap();
        let refusal = crate::installed::verify_receipt(&exe, &f.0.join("versioni")).unwrap_err();
        assert!(refusal.to_string().contains("dist/renderer/assets/synthetic.js"));
    }

    #[test]
    fn a_changed_executable_or_moved_version_is_refused() {
        let f = Fixture::new();
        let exe = f.version("20261119-204617-01234567");
        f.receipt(&exe);
        let moved = f.0.join("versioni/20261120-204617-01234567");
        fs::rename(exe.parent().unwrap(), &moved).unwrap();
        assert!(f.lane(&moved.join("cadrega-shell"), &[], &[], &f.0).is_err());
        let exe = f.version("20261119-204617-01234567");
        f.receipt(&exe);
        fs::write(&exe, b"replacement").unwrap();
        assert!(f.lane(&exe, &[], &[], &f.0).is_err());
    }

    #[test]
    fn a_receipt_beside_a_checkout_copy_a_check_profile_or_an_image_is_refused() {
        let f = Fixture::new();
        let exe = f.version("20261119-204617-01234567");
        f.receipt(&exe);
        for path in ["checkout/target/release", "check-data-ABC123", "check-anchor-ABC123/shield-image-ABC123"] {
            let folder = f.0.join(path);
            fs::create_dir_all(&folder).unwrap();
            let file = folder.join("cadrega-shell");
            fs::copy(&exe, &file).unwrap();
            fs::copy(exe.parent().unwrap().join(RECEIPT), folder.join(RECEIPT)).unwrap();
            assert!(f.lane(&file, &[], &[], &f.0).is_err(), "{path}");
        }
    }

    #[test]
    fn the_installed_lane_refuses_every_check_door_and_check_environment() {
        let f = Fixture::new();
        let exe = f.version("20261119-204617-01234567");
        f.receipt(&exe);
        for option in ["--input", "--shot", "--window-log", "--fixture", "--kit", "--drop", "--headless", "--bundle-check", "--timeline-list"] {
            assert!(f.lane(&exe, &[option], &[], &f.0).is_err(), "{option}");
            assert!(f.lane(&exe, &[&format!("{option}=x")], &[], &f.0).is_err(), "{option}");
        }
        for env in ["CADREGA_SHELL_SHIELD", "CADREGA_CHECK_IMAGE", "CADREGA_CHECK_DATA"] {
            assert!(f.lane(&exe, &[], &[env], &f.0).is_err(), "{env}");
        }
        let check = f.0.join("check-data-ABC123");
        fs::create_dir(&check).unwrap();
        let alias = f.0.join("alias");
        symlink(&check, &alias).unwrap();
        for dir in [check, alias.join("future")] {
            assert!(f.lane(&exe, &[], &[], &dir).is_err(), "{dir:?}");
        }
    }
}
