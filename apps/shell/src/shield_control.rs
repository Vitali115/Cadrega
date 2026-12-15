// The shell can signal its own children while the wait lock pins their PIDs.
use std::fs::OpenOptions;
use std::io::{self, BufRead, BufReader, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::process::Child;
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub type ChildHandle = Arc<Mutex<Option<Child>>>;

pub fn listen(helper: ChildHandle, core: Option<ChildHandle>) {
    if !crate::shield::enabled() {
        return;
    }
    let Some(receipt) = std::env::var_os("CADREGA_SHELL_SHIELD_CONTROL") else { return };
    if let Err(error) = publish(receipt, helper, core) {
        crate::shield::fail(&format!("could not publish the check control socket: {error}"));
    }
}

fn publish(receipt: std::ffi::OsString, helper: ChildHandle, core: Option<ChildHandle>) -> io::Result<()> {
    let socket = crate::installation::own_socket("control")?;
    let listener = UnixListener::bind(&socket)?;
    let mut file = OpenOptions::new().create_new(true).write(true).mode(0o600).open(receipt)?;
    writeln!(file, "{}", socket.display())?;
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            serve(stream, &helper, core.as_ref());
        }
    });
    Ok(())
}

fn serve(mut stream: UnixStream, helper: &ChildHandle, core: Option<&ChildHandle>) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
    let mut line = String::new();
    if !matches!(BufReader::new(&stream).read_line(&mut line), Ok(n) if n > 0 && n <= 64) {
        return;
    }
    let words: Vec<&str> = line.split_whitespace().collect();
    let child = match words.first().copied() {
        Some("helper") => Some(helper),
        Some("core") => core,
        _ => None,
    };
    let Some(child) = child else { return };
    let mut held = child.lock().unwrap();
    let Some(child) = held.as_mut() else { return };
    if !matches!(child.try_wait(), Ok(None)) {
        return;
    }
    let pid = child.id() as libc::pid_t;
    let group = unsafe { libc::getpgrp() };
    if unsafe { libc::getpgid(pid) } != group {
        return;
    }
    // Only this Child's owner reaps it, under this same lock. Both signals below name this
    // child even if it exits between the check and the syscall.
    match words.as_slice() {
        [_, "stall", ms] => {
            let Ok(ms) = ms.parse::<u64>() else { return };
            if !(1..=3000).contains(&ms) || unsafe { libc::kill(pid, libc::SIGSTOP) } != 0 {
                return;
            }
            let _ = writeln!(stream, "held {pid}");
            std::thread::sleep(Duration::from_millis(ms));
            let _ = unsafe { libc::kill(pid, libc::SIGCONT) };
        }
        [_, "end", expected] if expected.parse::<libc::pid_t>() == Ok(pid) => {
            if child.kill().is_ok() {
                let _ = writeln!(stream, "ended {pid}");
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::os::unix::process::CommandExt;
    use std::process::Command;

    fn request(child: &ChildHandle, message: &str) -> String {
        let (mut request, response) = UnixStream::pair().unwrap();
        request.write_all(message.as_bytes()).unwrap();
        serve(response, child, None);
        let mut text = String::new();
        request.read_to_string(&mut text).unwrap();
        text
    }

    #[test]
    fn signals_only_the_shells_unreaped_child_in_its_group() {
        let sibling = Command::new("/bin/sleep").arg("30").process_group(0).spawn().unwrap();
        let wrong_group = sibling.id();
        let sibling = Arc::new(Mutex::new(Some(sibling)));
        assert!(request(&sibling, &format!("helper end {wrong_group}\n")).is_empty());
        let mut sibling = sibling.lock().unwrap().take().unwrap();
        assert!(sibling.try_wait().unwrap().is_none());
        sibling.kill().unwrap();
        sibling.wait().unwrap();

        let owned = Command::new("/bin/sleep").arg("30").spawn().unwrap();
        let pid = owned.id();
        let owned = Arc::new(Mutex::new(Some(owned)));
        assert!(request(&owned, &format!("helper end {}\n", pid + 1)).is_empty());
        assert_eq!(request(&owned, "helper stall 1\n"), format!("held {pid}\n"));
        assert_eq!(request(&owned, &format!("helper end {pid}\n")), format!("ended {pid}\n"));
        let mut owned = owned.lock().unwrap().take().unwrap();
        owned.wait().unwrap();
    }
}
