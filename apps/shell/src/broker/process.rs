//! What the broker's process stands on: when it is wanted, and how often it may start
//! (`.test-data/connect/guscio-centrale.md`, §1).
//!
//! - **Demand, from the files, never remembered.** The broker runs while `<data>/connect/computers/`
//!   holds a pairing. Only the folder's entries are read: a pairing is a regular file named
//!   `<key>.json`, a Computer's key as the pairing files name it (`computer_hold::is_key`, the same
//!   names `pairedComputers` reads). Its content is never opened here: the broker reads and checks it
//!   (`O_NOFOLLOW`, owner, mode). A symbolic link, a folder or any other name is no pairing: the
//!   broker opens none of them as one, so it is never started for them.
//! - **At most three starts a minute** (`Limit`), the core's rule, whatever made them.
use std::collections::VecDeque;
use std::path::Path;
use std::time::{Duration, Instant};

/// The outcome of checking the names and kinds in the pairing directory.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Pairings { Present, Empty, Unreadable }

pub(super) fn pairings(data: &Path) -> Pairings {
    let entries = match std::fs::read_dir(data.join("connect").join("computers")) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Pairings::Empty,
        Err(_) => return Pairings::Unreadable,
    };
    let mut result = Pairings::Empty;
    for entry in entries {
        let Ok(entry) = entry else { result = Pairings::Unreadable; continue };
        let name = entry.file_name();
        let key = name.to_str().and_then(|name| name.strip_suffix(".json"));
        if !key.is_some_and(crate::computer_hold::is_key) { continue; }
        // file_type reads the directory entry itself, including when it is a symlink.
        match entry.file_type() {
            Ok(kind) if kind.is_file() => return Pairings::Present,
            Err(_) => result = Pairings::Unreadable,
            _ => {}
        }
    }
    result
}

/// Events in a rolling window: at most `most` within `within` of each other.
#[derive(Clone, Debug)]
pub(crate) struct Limit {
    most: usize,
    within: Duration,
    at: VecDeque<Instant>,
}

impl Limit {
    /// The core's rule for a process that keeps ending: three times a minute.
    pub fn starts() -> Limit {
        Limit::new(3, Duration::from_secs(60))
    }

    pub fn new(most: usize, within: Duration) -> Limit {
        Limit { most, within, at: VecDeque::new() }
    }

    /// Whether one more may happen `now`; if so, it is counted.
    pub fn allow(&mut self, now: Instant) -> bool {
        while self.at.front().is_some_and(|&then| now.saturating_duration_since(then) >= self.within) {
            self.at.pop_front();
        }
        if self.at.len() >= self.most {
            return false;
        }
        self.at.push_back(now);
        true
    }
}

/// A temporary folder of a test's own, in TMPDIR, removed at its end.
#[cfg(test)]
pub(crate) struct Scratch(pub std::path::PathBuf);

#[cfg(test)]
impl Scratch {
    pub fn new(what: &str) -> Scratch {
        let path = std::env::temp_dir().join(format!("cb-{what}-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]));
        std::fs::create_dir_all(&path).unwrap();
        Scratch(path)
    }
}

#[cfg(test)]
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ";

    #[test]
    fn demand_is_a_pairing_files_name_and_nothing_else() {
        let data = Scratch::new("demand");
        assert_eq!(pairings(&data.0), Pairings::Empty, "no folder");
        let computers = data.0.join("connect/computers");
        std::fs::create_dir_all(&computers).unwrap();
        assert_eq!(pairings(&data.0), Pairings::Empty, "an empty folder");
        std::fs::write(computers.join("notes.txt"), "").unwrap();
        std::fs::write(computers.join("x.json"), "").unwrap();
        std::fs::write(computers.join(format!("{KEY}.json.tmp")), "").unwrap();
        std::fs::create_dir_all(computers.join(".staging")).unwrap();
        std::fs::write(computers.join(".staging/0123.json"), "").unwrap();
        assert_eq!(pairings(&data.0), Pairings::Empty, "no name is a pairing's");
        // A link named as a pairing, to a file that is there: no pairing (the broker never opens it as one).
        std::fs::write(data.0.join("elsewhere.json"), "{}").unwrap();
        std::os::unix::fs::symlink(data.0.join("elsewhere.json"), computers.join(format!("{KEY}.json"))).unwrap();
        assert_eq!(pairings(&data.0), Pairings::Empty, "a symbolic link");
        std::fs::remove_file(computers.join(format!("{KEY}.json"))).unwrap();
        std::fs::create_dir(computers.join(format!("{KEY}.json"))).unwrap();
        assert_eq!(pairings(&data.0), Pairings::Empty, "a folder");
        std::fs::remove_dir(computers.join(format!("{KEY}.json"))).unwrap();
        // Its content is not read: an empty file named as a pairing is one.
        std::fs::write(computers.join(format!("{KEY}.json")), "").unwrap();
        assert_eq!(pairings(&data.0), Pairings::Present, "one pairing");
    }

    #[test]
    fn at_most_three_starts_a_minute() {
        let mut limit = Limit::starts();
        let t0 = Instant::now();
        let at = |seconds: u64| t0 + Duration::from_secs(seconds);
        assert!(limit.allow(at(0)) && limit.allow(at(1)) && limit.allow(at(2)));
        assert!(!limit.allow(at(3)));
        assert!(!limit.allow(at(59)), "the first is still within the minute");
        assert!(limit.allow(at(60)), "a minute after the first");
        assert!(!limit.allow(at(60)));
        assert!(limit.allow(at(61)) && limit.allow(at(62)));
        assert!(!limit.allow(at(119)));
        assert!(limit.allow(at(200)));
    }
}
