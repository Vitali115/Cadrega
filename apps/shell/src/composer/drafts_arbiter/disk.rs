use super::*;
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{self, ErrorKind, Read, Write},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
};

#[derive(Default, Serialize, Deserialize, PartialEq)]
pub(super) struct Records {
    pub drafts: BTreeMap<String, Value>,
    pub attempts: BTreeMap<String, Value>,
    pub clears: BTreeMap<String, u64>,
    pub saved: BTreeMap<String, u64>,
    pub aside: Vec<Value>,
}

pub(crate) struct Location {
    pub folder: PathBuf,
    pub window: Option<std::sync::Arc<crate::computer_hold::Window>>,
    pub mirror: bool,
    pub road: Road,
}

pub(super) struct Disk {
    pub location: Location,
    file: PathBuf,
    legacy: PathBuf,
    scope: Vec<u8>,
    key: Option<Key>,
    lock: Option<File>,
    /// The sealed file written so far (shared with `Arbiter::writes`).
    pub writes: Arc<AtomicU64>,
}

impl Disk {
    pub fn new(location: Location, pin: &str) -> Self {
        let prefix = if location.mirror { "finestra-" } else { "" };
        let name = format!("{prefix}bozze-native-v1.enc");
        Self {
            file: location.folder.join(&name),
            legacy: location.folder.join(format!("{prefix}bozze.json")),
            scope: format!("{name}/{pin}").into_bytes(),
            location,
            key: None,
            lock: None,
            writes: Default::default(),
        }
    }

    fn check(&self) -> Result<(), &'static str> {
        if self
            .location
            .window
            .as_ref()
            .is_some_and(|w| !w.folder_unchanged() || !w.pairing_unchanged())
        {
            return Err("changed");
        }
        Ok(())
    }

    pub fn load(
        &mut self,
        migrate: &dyn Fn() -> Result<Value, String>,
    ) -> Result<Records, &'static str> {
        self.check()?;
        self.key = Some(self.location.road.key().map_err(|_| "noSecureStore")?);
        if self.location.window.is_none() {
            fs::create_dir_all(&self.location.folder).map_err(|_| "writeFailed")?;
        }
        // Hold one writer per file even while two shell processes overlap.
        let lock = File::options()
            .read(true)
            .write(true)
            .create(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(self.file.with_extension("lock"))
            .map_err(|_| "writeFailed")?;
        // A retired paired helper may be completing its final atomic write.
        // Its mailbox releases this lock even when a view still has its old document.
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            match lock.try_lock() {
                Ok(()) => break,
                Err(fs::TryLockError::WouldBlock) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(25));
                }
                Err(fs::TryLockError::WouldBlock) => return Err("busy"),
                Err(fs::TryLockError::Error(_)) => return Err("writeFailed"),
            }
        }
        self.lock = Some(lock);
        // This archive owns all future writes, including when a later launch selects
        // a web composer. Legacy bytes remain available to read for migration.
        match read_file(&self.file) {
            Ok(bytes) => return self.decode(bytes),
            Err(e) if e.kind() == ErrorKind::NotFound => (),
            Err(_) => return Err("unreadable"),
        }
        let bytes = match read_file(&self.legacy) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Records::default()),
            Err(_) => return Err("migrationFailed"),
        };
        if bytes.is_empty() {
            return Err("migrationFailed");
        }
        let envelope: Value = serde_json::from_slice(&bytes).map_err(|_| "migrationFailed")?;
        let v1 = envelope["version"] == 1
            || (envelope.get("version").is_none() && envelope.get("drafts").is_some());
        if (!v1 && !matches!(envelope["version"].as_u64(), Some(2 | 3)))
            || envelope.get(if v1 { "keys" } else { "drafts" }).is_some()
        {
            return Err("migrationFailed");
        }
        let entries = envelope[if v1 { "drafts" } else { "keys" }]
            .as_object()
            .ok_or("migrationFailed")?;
        if entries.is_empty() {
            return Ok(Records::default());
        }
        let loaded = migrate().map_err(|_| "migrationFailed")?;
        if loaded["state"] != "open" {
            return Err("migrationFailed");
        }
        let mut records = Records {
            drafts: serde_json::from_value(loaded["drafts"].clone())
                .map_err(|_| "migrationFailed")?,
            clears: serde_json::from_value(loaded["clears"].clone())
                .map_err(|_| "migrationFailed")?,
            ..Default::default()
        };
        for (chat, held) in loaded["attempts"].as_object().ok_or("migrationFailed")? {
            if held["sending"] != false {
                return Err("migrationFailed");
            }
            records
                .attempts
                .insert(chat.clone(), held["attempt"].clone());
        }
        for (chat, entry) in entries {
            if !entry.is_object()
                || (v1 || entry.get("draft").is_some()) != records.drafts.contains_key(chat)
                || (!v1 && entry.get("attempt").is_some()) != records.attempts.contains_key(chat)
            {
                return Err("migrationFailed");
            }
            if records.drafts.contains_key(chat) {
                records.saved.insert(
                    chat.clone(),
                    (if v1 { entry } else { &entry["draft"] })["at"]
                        .as_u64()
                        .unwrap_or(0),
                );
            }
        }
        if !records
            .drafts
            .keys()
            .chain(records.attempts.keys())
            .all(|k| entries.contains_key(k))
            || read_file(&self.legacy).ok().as_ref() != Some(&bytes)
        {
            return Err("migrationFailed");
        }
        self.persist(&records, true)?;
        Ok(records)
    }

    fn decode(&self, mut bytes: Vec<u8>) -> Result<Records, &'static str> {
        let data = self
            .key
            .as_ref()
            .ok_or("noSecureStore")?
            .open(&self.scope, &mut bytes)
            .map_err(|_| "unopenable")?;
        let records: Records = serde_json::from_slice(data).map_err(|_| "unopenable")?;
        if records
            .drafts
            .iter()
            .any(|(k, v)| !valid_key(k) || !v.is_object())
            || records.attempts.iter().any(|(k, v)| {
                !valid_key(k)
                    || !v["attemptId"].is_string()
                    || !v["ids"]["queueId"].is_string()
                    || !v["at"].is_number()
                    || !v["content"].is_object()
            })
        {
            return Err("unopenable");
        }
        Ok(records)
    }

    pub fn persist(&self, records: &Records, initial: bool) -> Result<(), &'static str> {
        self.check()?;
        let encoded = serde_json::to_vec(records).map_err(|_| "writeFailed")?;
        let bytes = self
            .key
            .as_ref()
            .ok_or("noSecureStore")?
            .seal(&self.scope, encoded)
            .map_err(|_| "writeFailed")?;
        let mut temp =
            tempfile::NamedTempFile::new_in(&self.location.folder).map_err(|_| "writeFailed")?;
        temp.write_all(&bytes)
            .and_then(|_| temp.as_file().sync_all())
            .map_err(|_| "writeFailed")?;
        if initial
            && self
                .decode(fs::read(temp.path()).map_err(|_| "writeFailed")?)
                .map_err(|_| "migrationFailed")?
                != *records
        {
            return Err("writeFailed");
        }
        self.check()?;
        if initial {
            temp.persist_noclobber(&self.file)
        } else {
            temp.persist(&self.file)
        }
        .map_err(|_| "writeFailed")?;
        self.writes.fetch_add(1, Ordering::AcqRel);
        File::open(&self.location.folder)
            .and_then(|f| f.sync_all())
            .map_err(|_| "writeFailed")
    }

    pub fn reset(&self) -> Result<(), &'static str> {
        self.check()?;
        // Preserve the damaged inode even if installing the new store fails.
        fs::hard_link(
            &self.file,
            self.file
                .with_extension(format!("{}.bak", uuid::Uuid::new_v4())),
        )
        .map_err(|_| "writeFailed")?;
        self.persist(&Records::default(), false)
    }
}

fn read_file(path: &Path) -> io::Result<Vec<u8>> {
    let mut file = File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::other("expected a regular file"));
    }
    let mut data = Vec::new();
    file.read_to_end(&mut data)?;
    Ok(data)
}
