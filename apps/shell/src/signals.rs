//! A polite stop ends the shell as ⌘Q does (Sol's final confirmation of the eleventh reading).
//! SIGTERM (what `kill`, the checks closing a window and launchd send), SIGINT (Ctrl-C in a
//! terminal) and SIGHUP (the terminal gone) ask for the app's own quit: the window's `cx.quit()`,
//! or the headless loop's end. The helper and the core then end as on a normal quit (their drops
//! tell them and wait for them), and at exit the run folder and the content folder go by what the
//! shell holds (installation.rs `remove_at_exit`). A second signal while the quit is under way ends
//! the shell at once, with the signal's default action; so does the first one where nothing listens
//! for it (a mode that installed no ending): a stop is never swallowed.
//!
//! The handler does only what a signal handler may: it writes one byte to a pipe made at install
//! (both ends closing on exec, so no child inherits them). A thread of its own reads the pipe and
//! hands the request to whoever listens, on the app's own thread.

use futures::channel::mpsc::{UnboundedReceiver, unbounded};
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};

/// The signals that ask for the app's own quit.
pub const POLITE: [libc::c_int; 3] = [libc::SIGTERM, libc::SIGINT, libc::SIGHUP];

/// A quit is under way: the next signal ends at once.
static QUITTING: AtomicBool = AtomicBool::new(false);
/// The pipe's write end, -1 until it is made.
static WRITE: AtomicI32 = AtomicI32::new(-1);

extern "C" fn asked(signal: libc::c_int) {
    let write = WRITE.load(Ordering::SeqCst);
    if QUITTING.swap(true, Ordering::SeqCst) || write < 0 {
        // SAFETY: signal(2) and raise(2) are async-signal-safe; the default action ends the process.
        unsafe {
            libc::signal(signal, libc::SIG_DFL);
            libc::raise(signal);
        }
        return;
    }
    let byte = signal as u8;
    // SAFETY: write(2) is async-signal-safe; one byte to a pipe this module made.
    unsafe { libc::write(write, (&byte as *const u8).cast(), 1) };
}

/// Read the stop at delivery, even before the UI consumes the signal channel.
pub fn stop_requested() -> bool {
    QUITTING.load(Ordering::SeqCst)
}

/// The polite stops, heard from now on: what is returned yields each signal's number once a stop
/// is asked for. Its receiver must be listened to (the window's quit, the headless loop's end);
/// dropping it leaves a stop to end the process at once, as before.
pub fn install() -> std::io::Result<UnboundedReceiver<libc::c_int>> {
    let mut ends = [0 as libc::c_int; 2];
    // SAFETY: pipe(2) fills the two descriptors given.
    if unsafe { libc::pipe(ends.as_mut_ptr()) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    for end in ends {
        // SAFETY: fcntl(2) on a descriptor this function just made.
        unsafe { libc::fcntl(end, libc::F_SETFD, libc::FD_CLOEXEC) };
    }
    let (send, receive) = unbounded();
    let read = ends[0];
    std::thread::Builder::new().name("cadrega-signals".into()).spawn(move || {
        let mut byte = 0u8;
        loop {
            // SAFETY: read(2) of one byte into a local, from the pipe's read end, held by this thread.
            let got = unsafe { libc::read(read, (&mut byte as *mut u8).cast(), 1) };
            if got == 1 {
                if send.unbounded_send(libc::c_int::from(byte)).is_err() {
                    // Nobody listens any more: the stop ends the process at once.
                    // SAFETY: as in the handler, the default action of the signal asked for.
                    unsafe {
                        libc::signal(libc::c_int::from(byte), libc::SIG_DFL);
                        libc::raise(libc::c_int::from(byte));
                    }
                }
            } else if got < 0 && std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted {
                continue;
            } else {
                return;
            }
        }
    })?;
    WRITE.store(ends[1], Ordering::SeqCst);
    for signal in POLITE {
        // SAFETY: a sigaction with a plain handler that only does async-signal-safe things; SA_RESTART
        // so that a system call it interrupts is restarted.
        unsafe {
            let mut action: libc::sigaction = std::mem::zeroed();
            action.sa_sigaction = asked as extern "C" fn(libc::c_int) as libc::sighandler_t;
            action.sa_flags = libc::SA_RESTART;
            libc::sigemptyset(&mut action.sa_mask);
            libc::sigaction(signal, &action, std::ptr::null_mut());
        }
    }
    Ok(receive)
}

/// The name a signal is said by.
pub fn name(signal: libc::c_int) -> &'static str {
    match signal {
        libc::SIGTERM => "SIGTERM",
        libc::SIGINT => "SIGINT",
        libc::SIGHUP => "SIGHUP",
        _ => "a signal",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures::StreamExt;

    /// The handler's byte reaches the listener as the signal's number; nothing ends meanwhile. Run in
    /// a child of the test (the test binary's own process keeps its default actions).
    #[test]
    fn a_polite_stop_reaches_the_listener_instead_of_ending_the_process() {
        if std::env::var_os("CADREGA_SIGNALS_CHILD").is_some() {
            let mut stops = install().unwrap();
            // SAFETY: raise(2) to this process itself.
            unsafe { libc::raise(libc::SIGTERM) };
            let heard = futures::executor::block_on(stops.next());
            assert_eq!(heard, Some(libc::SIGTERM));
            println!("heard {}", name(heard.unwrap()));
            return;
        }
        let me = std::env::current_exe().unwrap();
        let out = std::process::Command::new(me)
            .args(["--exact", "signals::tests::a_polite_stop_reaches_the_listener_instead_of_ending_the_process", "--nocapture"])
            .env("CADREGA_SIGNALS_CHILD", "1")
            .output()
            .unwrap();
        let said = String::from_utf8_lossy(&out.stdout);
        assert!(out.status.success() && said.contains("heard SIGTERM"), "{said}\n{}", String::from_utf8_lossy(&out.stderr));
    }

    /// A second stop while the first is being answered ends the process at once, by the signal.
    #[test]
    fn a_second_stop_ends_at_once() {
        if std::env::var_os("CADREGA_SIGNALS_CHILD").is_some() {
            let _stops = install().unwrap();
            // SAFETY: raise(2) to this process itself, twice: the second ends it.
            unsafe {
                libc::raise(libc::SIGTERM);
                libc::raise(libc::SIGTERM);
            }
            std::thread::sleep(std::time::Duration::from_secs(5));
            println!("still here");
            return;
        }
        use std::os::unix::process::ExitStatusExt;
        let me = std::env::current_exe().unwrap();
        let out = std::process::Command::new(me)
            .args(["--exact", "signals::tests::a_second_stop_ends_at_once", "--nocapture"])
            .env("CADREGA_SIGNALS_CHILD", "1")
            .output()
            .unwrap();
        assert_eq!(out.status.signal(), Some(libc::SIGTERM), "{}", String::from_utf8_lossy(&out.stdout));
        assert!(!String::from_utf8_lossy(&out.stdout).contains("still here"));
    }
}
