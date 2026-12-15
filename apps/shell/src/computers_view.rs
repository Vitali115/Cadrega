//! This window's own presentation of the paired Computers (`.test-data/connect/guscio-centrale.md`,
//! §22, §23.3): their order and which are hidden, the filter by Computer, the folded groups of the
//! «Per computer» view, a paired Computer's project folders folded and placed by hand. This Mac's
//! own, never sent anywhere.
//!
//! It lives in `<data>/shell/computers-view.json`, a file only the shell writes, and only the shell
//! that holds the data folder's lock (instance.rs): `Keeper` is made from that hold (`Holder`) and
//! nothing else, so a check, a fixture or a window on another Computer keeps it in memory only.
//! Written whole beside and renamed, 0600, in a folder of this user's: the case «only a holder of
//! the folder's lock writes there» of docs/shell.md, «What Cadrega removes».
//!
//! NOTHING keyed by a pin goes into the local core's documents: they reach every client of this
//! Mac's core, paired Macs included (Astra F7). `view.byComputer` stays a boolean there.
//!
//! A pin no longer paired is ignored (the sidebar shows only the Computers the broker lists) and
//! dropped at the next write after the broker has listed the pairings.
use crate::broker::protocol::COMPUTERS_MAX;
use crate::front::{Computer, Pin};
use crate::instance::Holder;
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};

/// The file's name in `<data>/shell/`.
pub const FILE: &str = "computers-view.json";

const VIEW_BYTES: usize = 256 * 1024;
const LAUNCH_BYTES: usize = 2 * 1024 * 1024;
const FOLDER_SLOTS: usize = 4096;
const PANEL_SLOTS: usize = 256;

fn within_limits(value: &Value) -> bool {
    let list = |key: &str| value[key].as_array().map_or(&[][..], Vec::as_slice);
    let collapsed = value["collapsed"].as_object();
    let folded = list("folded");
    // The local group may have a slot in addition to the paired Computers.
    let folded_max = COMPUTERS_MAX + usize::from(folded.iter().any(|v| v.as_str() == Some("here")));
    if list("saved").len() > COMPUTERS_MAX || list("order").len() > COMPUTERS_MAX || list("hidden").len() > COMPUTERS_MAX
        || folded.len() > folded_max || list("positions").len() > FOLDER_SLOTS || list("panels").len() > PANEL_SLOTS
        || collapsed.is_some_and(|map| map.len() > COMPUTERS_MAX ||
            map.values().filter_map(Value::as_array).map(Vec::len).sum::<usize>() > FOLDER_SLOTS)
    {
        return false;
    }
    let pins = list("order").iter().chain(list("hidden")).chain(list("folded")).chain([&value["filter"]])
        .chain(list("positions").iter().map(|slot| &slot["computer"]))
        .filter_map(Value::as_str).chain(collapsed.into_iter().flat_map(|map| map.keys().map(String::as_str)));
    let media_pins = list("panels").iter().filter_map(|slot| {
        let key = crate::front::ChatKey::parse(slot[0].as_str()?)?;
        key.computer().pin().cloned()
    });
    pins.filter_map(Pin::new).chain(media_pins).collect::<HashSet<_>>().len() <= COMPUTERS_MAX
}

/// Keep ordinary preferences in full. If the complete document is too large, find
/// the longest suffix of Media layouts that fits beside them (oldest first on disk).
fn presentation_bytes(mut document: Value) -> std::io::Result<Vec<u8>> {
    let launch = document.as_object_mut().and_then(|d| d.remove("launch"));
    let mut bytes = view_bytes(document)?;
    if let Some(launch) = launch {
        let block = serde_json::to_vec(&launch)?;
        if block.len() <= LAUNCH_BYTES {
            bytes.pop(); // The final brace of the ordinary presentation.
            bytes.extend_from_slice(b",\"launch\":");
            bytes.extend(block);
            bytes.push(b'}');
        }
    }
    Ok(bytes)
}

fn view_bytes(mut document: Value) -> std::io::Result<Vec<u8>> {
    let encode = |doc: &Value| -> std::io::Result<Option<Vec<u8>>> {
        if !within_limits(doc) { return Ok(None); }
        let bytes = serde_json::to_vec_pretty(doc)?;
        Ok((bytes.len() <= VIEW_BYTES).then_some(bytes))
    };
    if let Some(bytes) = encode(&document)? { return Ok(bytes); }
    let over_limit = || std::io::Error::other("computer presentation exceeds limits");
    let Some(Value::Array(panels)) = document.as_object_mut().and_then(|d| d.remove("panels")) else {
        return Err(over_limit());
    };
    let mut best = encode(&document)?.ok_or_else(over_limit)?;
    let (mut fits, mut too_many) = (0, panels.len());
    while too_many - fits > 1 {
        let count = fits + (too_many - fits) / 2;
        document["panels"] = Value::Array(panels[panels.len() - count..].to_vec());
        if let Some(bytes) = encode(&document)? {
            best = bytes;
            fits = count;
        } else {
            too_many = count;
        }
    }
    Ok(best)
}

/// Which Computers the sidebar lists: all of them, this Mac only, or one paired Computer.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum Filter {
    #[default]
    All,
    Here,
    Only(Pin),
}

impl Filter {
    /// Whether the chats of `computer` are listed.
    pub fn shows(&self, computer: &Computer) -> bool {
        match self {
            Filter::All => true,
            Filter::Here => computer.is_here(),
            Filter::Only(pin) => computer.pin() == Some(pin),
        }
    }
}

/// A place among the project folders the person put in order by hand: one of this Mac's (which
/// one is the core's to say, by its own `projectOrder`: no path of this Mac is kept here), or a
/// paired Computer's folder.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Slot {
    Here,
    There(Pin, String),
}

/// The presentation as it is kept.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ComputersView {
    /// The paired Computers' order in the «Per computer» view, as dragged; those not in it follow
    /// in pairing order. This Mac is always first.
    pub order: Vec<Pin>,
    pub(crate) launch: crate::launcher::Record,
    /// The Computers hidden from the sidebar: neither listed nor walked, until shown again.
    pub hidden: Vec<Pin>,
    pub filter: Filter,
    /// The «Per computer» view's groups folded by the person.
    pub folded: Vec<Computer>,
    /// Sections opened explicitly while only the saved catalog is available.
    pub saved: Vec<Pin>,
    /// A paired Computer's project folders folded here, by their path there.
    pub collapsed: BTreeMap<Pin, Vec<String>>,
    /// The project folders put in order by hand, as they were last dropped.
    pub positions: Vec<Slot>,
    /// Most recently changed last. A first visit does not allocate a record.
    pub(crate) panels: Vec<(crate::front::ChatKey, crate::remote_tab::RemotePanel)>,
}

/// A change to the presentation, which only the shell carries out (`Shell::present`).
#[derive(Clone, Debug, PartialEq)]
pub enum Present {
    /// A paired Computer's project folder folded or opened.
    Folder { pin: Pin, cwd: String, collapsed: bool },
    /// Every paired Computer's folder folded (these) or opened (none).
    Folders { collapsed: Vec<(Pin, String)> },
    /// A group of the «Per computer» view folded or opened.
    Fold { computer: Computer, folded: bool },
    Saved(Pin, bool),
    Hide(Pin),
    Show(Pin),
    Filter(Filter),
    /// The paired Computers' order, as dragged.
    Order(Vec<Pin>),
    /// The folders' places, as a drag left them.
    Positions(Vec<Slot>),
    Panel(crate::front::ChatKey, crate::remote_tab::RemotePanel),
    /// «Visualizza tutto»: every folder and group open, every Computer listed that is not hidden.
    ShowAll,
}

impl ComputersView {
    pub fn panel(&self, key: &crate::front::ChatKey) -> Option<crate::remote_tab::RemotePanel> {
        self.panels.iter().find(|(chat, _)| chat == key).map(|(_, layout)| layout.clone())
    }

    pub fn is_hidden(&self, pin: &Pin) -> bool {
        self.hidden.contains(pin)
    }

    pub fn is_folded(&self, computer: &Computer) -> bool {
        self.folded.contains(computer)
    }

    /// The filter as it applies with these Computers paired: one naming a Computer no longer
    /// paired, or with nothing paired, lists every Computer.
    pub fn filter_with(&self, paired: &[Pin]) -> Filter {
        match &self.filter {
            _ if paired.is_empty() => Filter::All,
            Filter::Only(pin) if !paired.contains(pin) => Filter::All,
            filter => filter.clone(),
        }
    }

    /// The paired Computers in the order the «Per computer» view shows them: as dragged, then the
    /// others in `paired`'s (the pairing) order.
    pub fn ordered<'a>(&self, paired: &'a [Pin]) -> Vec<&'a Pin> {
        let mut out: Vec<&Pin> = self.order.iter().filter_map(|pin| paired.iter().find(|p| *p == pin)).collect();
        out.extend(paired.iter().filter(|pin| !self.order.contains(pin)));
        out
    }

    /// `change` applied; whether anything changed. Nothing hides by itself: only `Hide` hides.
    pub fn apply(&mut self, change: &Present) -> bool {
        let before = self.clone();
        match change {
            Present::Folder { pin, cwd, collapsed } => {
                let folders = self.collapsed.entry(pin.clone()).or_default();
                folders.retain(|c| c != cwd);
                if *collapsed {
                    folders.push(cwd.clone());
                }
                if folders.is_empty() {
                    self.collapsed.remove(pin);
                }
            }
            Present::Folders { collapsed } => {
                self.collapsed.clear();
                for (pin, cwd) in collapsed {
                    let folders = self.collapsed.entry(pin.clone()).or_default();
                    if !folders.contains(cwd) {
                        folders.push(cwd.clone());
                    }
                }
            }
            Present::Fold { computer, folded } => {
                self.folded.retain(|c| c != computer);
                if *folded {
                    self.folded.push(computer.clone());
                }
            }
            Present::Saved(pin, show) => {
                self.saved.retain(|p| p != pin);
                if *show {
                    self.saved.push(pin.clone());
                    self.folded.retain(|c| c.pin() != Some(pin));
                }
            }
            Present::Hide(pin) => {
                if !self.hidden.contains(pin) {
                    self.hidden.push(pin.clone());
                }
                // A filter on the Computer hidden would list nothing: it lists every Computer.
                if self.filter == Filter::Only(pin.clone()) {
                    self.filter = Filter::All;
                }
            }
            Present::Show(pin) => self.hidden.retain(|p| p != pin),
            Present::Filter(filter) => self.filter = filter.clone(),
            Present::Order(order) => self.order = order.clone(),
            Present::Positions(positions) => self.positions = positions.clone(),
            Present::Panel(key, layout) => {
                let mut layout = layout.clone();
                if !layout.repair_for(key) || self.panel(key).as_ref() == Some(&layout) { return false; }
                self.panels.retain(|(chat, _)| chat != key);
                if key.computer().is_here() && layout.tabs.is_empty() { return *self != before; }
                if self.panels.len() == PANEL_SLOTS { self.panels.remove(0); }
                self.panels.push((key.clone(), layout));
            }
            Present::ShowAll => {
                self.collapsed.clear();
                self.folded.clear();
                self.filter = Filter::All;
            }
        }
        *self != before
    }

    /// A Computer no longer paired (forgotten, or its pairing gone): every part of the
    /// presentation that names it goes now, not at the next write. True when something went.
    pub fn forget(&mut self, pin: &Pin) -> bool {
        let before = self.clone();
        self.order.retain(|p| p != pin);
        self.saved.retain(|p| p != pin);
        self.launch.forget(pin);
        self.hidden.retain(|p| p != pin);
        if self.filter == Filter::Only(pin.clone()) {
            self.filter = Filter::All;
        }
        self.folded.retain(|c| c.pin() != Some(pin));
        self.collapsed.remove(pin);
        self.panels.retain(|(key, _)| key.computer().pin() != Some(pin));
        self.positions.retain(|slot| !matches!(slot, Slot::There(p, _) if p == pin));
        *self != before
    }

    #[cfg(test)]
    pub(crate) fn written(&self, paired: &[Pin]) -> Value {
        self.document(Some(paired))
    }

    /// Before the broker's first list, the file is our only record of the paired Computers.
    fn document(&self, paired: Option<&[Pin]>) -> Value {
        let known = |pin: &Pin| paired.is_none_or(|pins| pins.contains(pin));
        let pins = |list: &[Pin]| list.iter().filter(|p| known(p)).map(|p| Value::from(p.as_str())).collect::<Vec<_>>();
        let who = |c: &Computer| match c {
            Computer::Here => Some(Value::from("here")),
            Computer::Paired(pin) => known(pin).then(|| Value::from(pin.as_str())),
        };
        let filter = match &self.filter {
            Filter::All => "all".to_string(),
            Filter::Here => "here".to_string(),
            Filter::Only(pin) if known(pin) => pin.as_str().to_string(),
            Filter::Only(_) => "all".to_string(),
        };
        let collapsed: Map<String, Value> = self.collapsed.iter().filter(|(pin, _)| known(pin)).map(|(pin, folders)| (pin.as_str().to_string(), json!(folders))).collect();
        let positions: Vec<Value> = self
            .positions
            .iter()
            .filter_map(|slot| match slot {
                Slot::Here => Some(Value::from("here")),
                Slot::There(pin, cwd) => known(pin).then(|| json!({ "computer": pin.as_str(), "cwd": cwd })),
            })
            .collect();
        let mut document = json!({
            "order": pins(&self.order),
            "hidden": pins(&self.hidden),
            "filter": filter,
            "saved": pins(&self.saved),
            "folded": self.folded.iter().filter_map(who).collect::<Vec<_>>(),
            "collapsed": collapsed,
            "positions": positions,
        });
        let panels: Vec<_> = self.panels.iter().filter(|(key,_)| key.computer().pin().is_none_or(known))
            .map(|(key,layout)| (key.text(), layout)).collect();
        if !panels.is_empty() { document["panels"] = json!(panels); }
        if !self.launch.entries.is_empty() {
            document["launch"] = json!(&self.launch);
        }
        document
    }

    /// The presentation a file says: each part that reads, the rest as if absent (never an error:
    /// a file that does not read is a presentation not made yet).
    pub fn read(value: &Value) -> ComputersView {
        if value.get("panels").is_none() && let Some(legacy) = value.get("media") {
            let mut migrated = value.clone();
            let panels: Vec<_> = legacy.as_array().into_iter().flatten().filter_map(|entry| {
                let old = entry.get(1)?.as_object()?;
                let open = old.get("open").and_then(Value::as_bool).unwrap_or(false);
                let full = old.get("full").and_then(Value::as_bool).unwrap_or(false);
                // Historical files saved visibility; a few builds also wrote chat_selected.
                let hidden = full && old.get("chat_selected").and_then(Value::as_bool) == Some(true);
                // Those files were of the Media view alone: it is the one tab they had.
                Some(json!([entry.get(0)?, {"open":open && !hidden, "full":full, "tabs":["media"], "active":"media"}]))
            }).collect();
            migrated.as_object_mut().unwrap().remove("media");
            migrated["panels"] = json!(panels);
            return Self::read(&migrated);
        }
        if !within_limits(value) {
            // A malformed Media section in an older file cannot invalidate a filter or folders.
            if value.get("panels").is_some() {
                let mut ordinary = value.clone();
                ordinary.as_object_mut().unwrap().remove("panels");
                return Self::read(&ordinary);
            }
            return Self::default();
        }
        let pin = |v: &Value| v.as_str().and_then(Pin::new);
        let pins = |key: &str| value[key].as_array().map(|list| list.iter().filter_map(pin).collect()).unwrap_or_default();
        let filter = match value["filter"].as_str() {
            Some("here") => Filter::Here,
            Some(text) => Pin::new(text).map_or(Filter::All, Filter::Only),
            None => Filter::All,
        };
        let folded = value["folded"]
            .as_array()
            .map(|list| list.iter().filter_map(|v| if v.as_str() == Some("here") { Some(Computer::Here) } else { pin(v).map(Computer::Paired) }).collect())
            .unwrap_or_default();
        let collapsed = value["collapsed"]
            .as_object()
            .map(|map| {
                map.iter()
                    .filter_map(|(key, folders)| Some((Pin::new(key)?, folders.as_array()?.iter().filter_map(|f| f.as_str().map(str::to_string)).collect())))
                    .collect()
            })
            .unwrap_or_default();
        let positions = value["positions"]
            .as_array()
            .map(|list| {
                list.iter()
                    .filter_map(|v| match v {
                        Value::String(here) if here == "here" => Some(Slot::Here),
                        Value::Object(o) => Some(Slot::There(pin(o.get("computer")?)?, o.get("cwd")?.as_str()?.to_string())),
                        _ => None,
                    })
                    .collect()
            })
            .unwrap_or_default();
        let mut result = ComputersView { launch: crate::launcher::Record::read(&value["launch"]), order: pins("order"), hidden: pins("hidden"), saved: pins("saved"), filter, folded, collapsed, positions, panels: Vec::new() };
        for slot in value["panels"].as_array().into_iter().flatten() {
            if let Some(key) = slot[0].as_str().and_then(crate::front::ChatKey::parse)
                && let Ok(mut layout) = serde_json::from_value::<crate::remote_tab::RemotePanel>(slot[1].clone())
                && layout.repair_for(&key) && (!key.computer().is_here() || !layout.tabs.is_empty()) {
                result.panels.retain(|(chat,_)| chat != &key);
                result.panels.push((key,layout));
            }
        }
        result
    }
}

/// The most pins said at once (the contract's `computers.hidden`): the broker serves at most 64
/// Computers, so a longer list could only name pins no longer paired.
pub const HIDDEN_SAID_MAX: usize = 256;

/// What this window last told its helper of the Computers hidden from the sidebar
/// (`computers.hidden`): a list is said when it changes, and again to a helper that says it is
/// ready or asks to show one (`forget`, then `tell`). Settings › Computer learns it there, and
/// only there: no file of this folder is the page's or the helper's to read.
#[derive(Debug, Default)]
pub struct HiddenTold(Option<Vec<Pin>>);

impl HiddenTold {
    /// The hidden list said to `helper`, unless it is the one said last.
    pub fn tell(&mut self, view: &ComputersView, helper: &crate::helper::Helper) {
        let hidden: Vec<Pin> = view.hidden.iter().take(HIDDEN_SAID_MAX).cloned().collect();
        if self.0.as_ref() == Some(&hidden) {
            return;
        }
        helper.send(&crate::protocol::ToHelper::ComputersHidden { hidden: hidden.iter().map(|p| p.as_str().to_string()).collect() });
        self.0 = Some(hidden);
    }

    /// Whatever was said before, the next `tell` says the list.
    pub fn forget(&mut self) {
        self.0 = None;
    }
}

/// What this window last told its helper of whether it lists paired Computers' chats
/// (`window.computers`): said when it changes, and again to a helper that says it is ready.
/// Never said with the switch off (no broker): the helper then holds false, as the main line,
/// and Settings › Moveset keeps the main line's words without asking anything else.
#[derive(Debug, Default)]
pub struct WindowComputersTold(Option<bool>);

impl WindowComputersTold {
    /// `paired` said to `helper`, unless it is what was said last.
    pub fn tell(&mut self, paired: bool, helper: &crate::helper::Helper) {
        if self.0 == Some(paired) {
            return;
        }
        helper.send(&crate::protocol::ToHelper::WindowComputers { paired });
        self.0 = Some(paired);
    }

    /// Whatever was said before, the next `tell` says it.
    pub fn forget(&mut self) {
        self.0 = None;
    }
}

impl crate::shell::Shell {
    pub(crate) fn save_computers_view(&self) {
        let Some(keeper) = &self.sidebar.keeper else { return };
        let directory = self.broker.as_ref().map(|broker| broker.computers()).filter(|computers| computers.listed);
        let pins = directory.map(|computers| computers.entries().iter().map(|entry| entry.pin.clone()).collect::<Vec<_>>());
        if let Err(error) = keeper.write(&self.sidebar.computers, pins.as_deref()) {
            eprintln!("sidebar: this window's presentation of the Computers is not kept ({error})");
        }
    }
}

/// Where this window's presentation is kept, for the shell that holds the data folder.
#[derive(Clone, Debug)]
pub struct Keeper {
    folder: PathBuf,
}

impl Keeper {
    /// The presentation of the data folder `data`, which this shell holds.
    pub fn new(data: &Path, _held: Holder) -> Keeper {
        Keeper { folder: data.join("shell") }
    }

    fn path(&self) -> PathBuf {
        self.folder.join(FILE)
    }

    /// What the file says; nothing kept yet (or a file that does not read) is the default.
    pub fn read(&self) -> ComputersView {
        let Ok(file) = std::fs::File::open(self.path()) else { return ComputersView::default() };
        let mut bytes = Vec::new();
        let limit = VIEW_BYTES + LAUNCH_BYTES + 12;
        if file.take(limit as u64 + 1).read_to_end(&mut bytes).is_err() || bytes.len() > limit { return ComputersView::default(); }
        let Ok(mut v) = serde_json::from_slice::<Value>(&bytes) else { return ComputersView::default() };
        if bytes.len() > VIEW_BYTES {
            let Some(block) = v.as_object_mut().and_then(|d| d.remove("launch")) else { return ComputersView::default() };
            if serde_json::to_vec_pretty(&v).map_or(true,|v|v.len() > VIEW_BYTES) { return ComputersView::default() }
            if serde_json::to_vec(&block).is_ok_and(|b|b.len() <= LAUNCH_BYTES) { v["launch"]=block; }
        }
        ComputersView::read(&v)
    }

    /// The presentation written whole beside its file and renamed over it, 0600, with these
    /// Computers paired once listed. The folder is made 0700 if it is not there;
    /// one that is no folder of this user's (a link, someone else's) is not written into.
    fn write(&self, view: &ComputersView, paired: Option<&[Pin]>) -> std::io::Result<()> {
        use std::io::Write;
        use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
        match std::fs::DirBuilder::new().mode(0o700).create(&self.folder) {
            Err(error) if error.kind() != std::io::ErrorKind::AlreadyExists => return Err(error),
            _ => {}
        }
        let meta = std::fs::symlink_metadata(&self.folder)?;
        if !meta.is_dir() || meta.uid() != unsafe { libc::getuid() } {
            return Err(std::io::Error::other("not a folder of this user's"));
        }
        let temporary = self.folder.join(format!("{FILE}.tmp"));
        let bytes = presentation_bytes(view.document(paired))?;
        // Only a holder of the lock writes in this folder: the name beside is this shell's.
        let mut file = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).custom_flags(libc::O_NOFOLLOW).open(&temporary)?;
        file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        std::fs::rename(&temporary, self.path())?;
        std::fs::File::open(&self.folder)?.sync_all()
    }
}

/// This Mac's name as Settings › Computer shows it (packages/connect/src/app-files.ts
/// `thisMacName`, read the same way): the one saved in `<data>/connect/settings.json`, else this
/// Mac's host name without «.local»; shown by the name rule (core.rs `shown_name`).
/// This Mac's name where a paired Computer's are shown beside it (the «Per computer» header, the
/// computer filter), read only when there is one (`paired`): with none, nothing of Connect is read,
/// as on a window whose switch is off.
pub fn this_mac_beside(paired: bool, data: Option<&Path>) -> String {
    if paired { this_mac_name(data) } else { String::new() }
}

pub fn this_mac_name(data: Option<&Path>) -> String {
    let saved = data
        .and_then(|data| std::fs::read(data.join("connect").join("settings.json")).ok())
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|settings| settings["name"].as_str().map(str::to_string));
    let name = saved.unwrap_or_else(|| host_name().trim_end_matches(".local").to_string());
    crate::core::shown_name(&name, crate::core::other_computer())
}

fn host_name() -> String {
    let mut buffer = [0u8; 256];
    let ok = unsafe { libc::gethostname(buffer.as_mut_ptr().cast(), buffer.len()) } == 0;
    let end = buffer.iter().position(|b| *b == 0).unwrap_or(buffer.len());
    if ok { String::from_utf8_lossy(&buffer[..end]).into_owned() } else { String::new() }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pin(c: char) -> Pin {
        Pin::new(&c.to_string().repeat(43)).unwrap()
    }

    fn folder(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("cadrega-computers-view-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    fn full() -> ComputersView {
        let mut view = ComputersView::default();
        for change in [
            Present::Order(vec![pin('B'), pin('A')]),
            Present::Hide(pin('B')),
            Present::Filter(Filter::Only(pin('A'))),
            Present::Fold { computer: Computer::Here, folded: true },
            Present::Fold { computer: Computer::Paired(pin('A')), folded: true },
            Present::Folder { pin: pin('A'), cwd: "/w/app".into(), collapsed: true },
            Present::Positions(vec![Slot::Here, Slot::There(pin('A'), "/w/app".into()), Slot::Here]),
        ] {
            assert!(view.apply(&change), "{change:?}");
        }
        view
    }

    /// With no paired Computer nothing of Connect is read for this Mac's name: a settings file that
    /// would never answer (a FIFO) holds nothing up.
    #[test]
    fn the_launch_record_has_its_own_budget_and_incarnation() {
        let mut view=full();
        let on=Computer::Paired(pin('A'));
        let long=format!("/{}", "🟢".repeat(2047));
        for i in 0..64 {
            let id=if i==0 { "here".into() } else {format!("{i:043}")};
            view.launch.entries.insert(id,crate::launcher::Entry {incarnation:(i!=0).then(||"1:2:3".into()),open:true,
                folder:Some(crate::launcher::Folder::Path {cwd:long.clone()}),matching:None});
        }
        view.launch.entries.insert(pin('A').to_string(),crate::launcher::Entry {incarnation:Some("1:2:3".into()),open:true,
            folder:Some(crate::launcher::Folder::Projectless {projectless:true}),matching:None});
        view.launch.last=Some(pin('A').to_string());
        view.launch.was_in_launcher=true;
        let written=presentation_bytes(view.written(&[pin('A'),pin('B')])).unwrap();
        assert!(written.len()>VIEW_BYTES);
        let mut val:Value=serde_json::from_slice(&written).unwrap();
        let read=ComputersView::read(&val);
        assert_eq!(read,view);
        assert!(read.launch.get(&on,Some("2:2:3")).is_none());
        val["launch"]=json!({"entries":"rotto"});
        assert_eq!(ComputersView::read(&val).filter,view.filter);
        view.forget(&pin('A'));
        assert!(!view.launch.was_in_launcher && view.launch.get(&on,Some("1:2:3")).is_none());
    }

    #[test]
    fn with_no_paired_computer_this_macs_name_reads_nothing() {
        let data = folder("this-mac-fifo");
        std::fs::create_dir_all(data.join("connect")).unwrap();
        let fifo = std::ffi::CString::new(data.join("connect/settings.json").as_os_str().as_encoded_bytes()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
        let (tx, rx) = std::sync::mpsc::channel();
        let given = data.clone();
        std::thread::spawn(move || tx.send(this_mac_beside(false, Some(&given))).unwrap());
        let said = rx.recv_timeout(std::time::Duration::from_secs(2));
        // Unblock a reader left waiting, if any: a writer opening the FIFO ends its read.
        if said.is_err() {
            let _ = std::fs::OpenOptions::new().write(true).open(data.join("connect/settings.json"));
        }
        assert_eq!(said.as_deref(), Ok(""), "read the settings with no Computer paired");
        let _ = std::fs::remove_dir_all(&data);
    }

    #[test]
    fn written_whole_0600_and_read_back_as_it_was() {
        use std::os::unix::fs::PermissionsExt;
        let data = folder("write");
        let keeper = Keeper::new(&data, Holder::for_tests());
        assert_eq!(keeper.read(), ComputersView::default(), "nothing kept yet");
        let view = full();
        keeper.write(&view, Some(&[pin('A'), pin('B')])).unwrap();
        let path = data.join("shell").join(FILE);
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(std::fs::metadata(data.join("shell")).unwrap().permissions().mode() & 0o777, 0o700);
        assert!(!data.join("shell").join(format!("{FILE}.tmp")).exists(), "renamed, nothing left beside");
        assert_eq!(keeper.read(), view);
        let _ = std::fs::remove_dir_all(data);
    }

    #[test]
    fn valid_json_beyond_the_byte_or_collection_budget_returns_the_default_view() {
        let data = folder("oversized");
        let keeper = Keeper::new(&data, Holder::for_tests());
        std::fs::create_dir(&keeper.folder).unwrap();
        let mut doc = br#"{"filter":"here"}"#.to_vec();
        for (size, expected) in [(VIEW_BYTES, Filter::Here), (VIEW_BYTES+1, Filter::All), (8<<20, Filter::All)] {
            doc.resize(size, b' ');
            std::fs::write(keeper.path(), &doc).unwrap();
            assert_eq!(keeper.read().filter, expected);
        }
        for (key, bound) in [("order", COMPUTERS_MAX), ("hidden", COMPUTERS_MAX), ("folded", COMPUTERS_MAX+1), ("positions", FOLDER_SLOTS)] {
            assert_eq!(ComputersView::read(&json!({"filter":"here",key:vec![""; bound + 1]})), ComputersView::default());
        }
        assert_eq!(ComputersView::read(&json!({"filter":"here","collapsed":{pin('A').as_str():vec![""; FOLDER_SLOTS+1]}})), ComputersView::default());
        let mut folded = vec!["A".repeat(43); COMPUTERS_MAX + 1];
        assert_eq!(ComputersView::read(&json!({"filter":"here","folded":folded})), ComputersView::default());
        folded[0] = "here".into();
        assert_eq!(ComputersView::read(&json!({"filter":"here","folded":folded})).filter, Filter::Here);
        let pins: Vec<_> = (0..COMPUTERS_MAX+1).map(|n| format!("{n:043}")).collect();
        assert_eq!(ComputersView::read(&json!({"filter":"here","order":pins[0..COMPUTERS_MAX],"hidden":pins[COMPUTERS_MAX..]})), ComputersView::default());
        std::fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn opening_a_local_draft_before_the_first_directory_keeps_the_saved_computers() {
        let data = folder("unlisted-directory");
        let keeper = Keeper::new(&data, Holder::for_tests());
        let mut view = full();
        keeper.write(&view, Some(&[pin('A'), pin('B')])).unwrap();
        view = keeper.read();
        view.launch.entries.insert("here".into(), crate::launcher::Entry {
            incarnation: None, open: true, folder: None, matching: None,
        });
        view.launch.last = Some("here".into());
        view.launch.was_in_launcher = true;

        keeper.write(&view, None).unwrap();
        assert_eq!(keeper.read(), view);
        keeper.write(&view, Some(&[])).unwrap();
        let listed = keeper.read();
        assert!(listed.order.is_empty() && listed.hidden.is_empty());
        assert_eq!(listed.launch, view.launch);
        std::fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn a_pin_no_longer_paired_is_dropped_at_the_next_write() {
        let data = folder("drop");
        let keeper = Keeper::new(&data, Holder::for_tests());
        let view = full();
        // B is no longer paired: everything naming it goes, A's stays.
        keeper.write(&view, Some(&[pin('A')])).unwrap();
        let read = keeper.read();
        assert_eq!(read.order, vec![pin('A')]);
        assert!(read.hidden.is_empty());
        assert_eq!(read.filter, Filter::Only(pin('A')));
        assert_eq!(read.positions, view.positions);
        // Nothing paired: only this Mac's places and folds are left.
        keeper.write(&view, Some(&[])).unwrap();
        let read = keeper.read();
        assert_eq!((read.filter.clone(), read.folded.clone()), (Filter::All, vec![Computer::Here]));
        assert!(read.collapsed.is_empty() && read.order.is_empty());
        assert_eq!(read.positions, vec![Slot::Here, Slot::Here]);
        // Read, a pin not paired is ignored where it applies.
        assert_eq!(view.filter_with(&[pin('B')]), Filter::All);
        assert_eq!(view.filter_with(&[]), Filter::All);
        assert_eq!(view.ordered(&[pin('C'), pin('A')]), vec![&pin('A'), &pin('C')]);
        let _ = std::fs::remove_dir_all(data);
    }

    #[test]
    fn a_folder_that_is_not_this_users_folder_is_not_written_into() {
        let data = folder("link");
        let elsewhere = folder("elsewhere");
        std::os::unix::fs::symlink(&elsewhere, data.join("shell")).unwrap();
        assert!(Keeper::new(&data, Holder::for_tests()).write(&full(), Some(&[pin('A')])).is_err());
        assert!(std::fs::read_dir(&elsewhere).unwrap().next().is_none(), "nothing written through the link");
        let _ = std::fs::remove_dir_all(data);
        let _ = std::fs::remove_dir_all(elsewhere);
    }

    #[test]
    fn a_file_that_does_not_read_is_a_presentation_not_made_yet() {
        assert_eq!(ComputersView::read(&json!("nonsense")), ComputersView::default());
        let partly = ComputersView::read(&json!({ "hidden": ["short", "A".repeat(43)], "filter": 7, "positions": ["here", { "computer": "x" }, 3] }));
        assert_eq!((partly.hidden, partly.filter, partly.positions), (vec![pin('A')], Filter::All, vec![Slot::Here]));
    }

    #[test]
    fn media_layout_is_private_to_each_pairing_and_chat_and_forgotten_with_its_pairing() {
        use crate::remote_tab::RemotePanel as Layout;
        let a = pin('A');
        let b = pin('B');
        let chat = |p: &Pin, id| crate::front::ChatKey::new(Computer::Paired(p.clone()), id).unwrap();
        let (first, second, other) = (chat(&a, "same"), chat(&a, "second"), chat(&b, "same"));
        let mut view = ComputersView::default();
        // A panel shows a tab the person opened: one with none is closed (remote_tab/layout.rs).
        let media = || Layout { tabs: vec![crate::remote_tab::Kind::Media], active: Some(crate::remote_tab::Kind::Media), follow_browser: false, ..Layout::default() };
        let first_layout = Layout { open: true, full: true, ..media() };
        let other_layout = Layout { open: true, ..media() };
        assert!(view.written(&[a.clone(),b.clone()]).get("panels").is_none());
        assert!(view.apply(&Present::Panel(first.clone(), first_layout.clone())));
        assert!(view.apply(&Present::Panel(other.clone(), other_layout.clone())));
        assert!(!view.apply(&Present::Panel(crate::front::ChatKey::here("same").unwrap(), first_layout.clone())));
        let mut restored = ComputersView::read(&view.written(&[a.clone(), b.clone()]));
        assert_eq!(restored.panel(&first), Some(first_layout.clone()));
        assert_eq!(restored.panel(&other), Some(other_layout.clone()));
        assert_eq!(restored.panel(&second), None);
        assert!(restored.forget(&a));
        assert_eq!(restored.panel(&first), None);
        assert_eq!(restored.panel(&other), Some(other_layout.clone()));
        assert_eq!(restored.written(&[a,b.clone()]), view.written(&[b]));
    }

    /// What the file held before a panel started with no tab, and before a subagent had a tab of
    /// its own: every layout still reads, a Media nobody opened is gone, and the new tabs are
    /// written by their lanes and read back.
    #[test]
    fn layouts_saved_by_older_builds_read_and_the_subagents_tabs_are_written_by_their_lanes() {
        use crate::remote_tab::{Kind, RemotePanel as Layout};
        let studio = pin('A');
        let paired = std::slice::from_ref(&studio);
        let chat = |id: &str| crate::front::ChatKey::new(Computer::Paired(studio.clone()), id).unwrap();
        let old = json!({"panels":[
            [chat("media").text(), {"open":true,"full":false,"tabs":["media"],"active":"media","summaryPinned":false}],
            [chat("agents").text(), {"open":true,"full":true,"tabs":["agents"],"active":"agents","summaryPinned":true}],
            [chat("both").text(), {"open":false,"full":false,"tabs":["media","agents","chat/child"],"active":"chat","summaryPinned":false,"width":612}],
            [chat("born").text(), {"open":false,"full":false,"tabs":["media"],"active":"media","summaryPinned":true,"followBrowser":true}],
            [chat("broken").text(), {"open":true,"tabs":["agents/a/b"],"active":"chat"}],
        ]});
        let view = ComputersView::read(&old);
        let media = view.panel(&chat("media")).unwrap();
        assert_eq!((media.open, media.tabs.clone(), media.active.clone()), (true, vec![Kind::Media], Some(Kind::Media)));
        let agents = view.panel(&chat("agents")).unwrap();
        assert_eq!((agents.open, agents.full, agents.tabs.clone(), agents.active.clone(), agents.summary_pinned), (true, true, vec![Kind::Agents(None)], Some(Kind::Agents(None)), true));
        let both = view.panel(&chat("both")).unwrap();
        assert_eq!((both.tabs.clone(), both.active.clone(), both.width), (vec![Kind::Media, Kind::Agents(None), Kind::Child("child".into())], None, 612.));
        // Born with a Media nobody opened and never touched since: as a panel starts now.
        assert_eq!(view.panel(&chat("born")), Some(Layout { summary_pinned: true, ..Layout::default() }));
        // One layout that does not read is one chat's panel not made yet; the others are kept.
        assert_eq!(view.panel(&chat("broken")), None);
        assert_eq!(view.panels.len(), 4);
        // Three subagents' tabs beside the list, written by their lanes and read back as they were.
        let mut view = view;
        let lanes = Layout { open: true, tabs: vec![Kind::Agents(None), Kind::agent("e1").unwrap(), Kind::agent("e2").unwrap(), Kind::agent("child@e9").unwrap()],
            active: Kind::agent("e2"), follow_browser: false, ..Layout::default() };
        assert!(view.apply(&Present::Panel(chat("lanes"), lanes.clone())));
        let written = view.written(paired);
        assert_eq!(written["panels"][4], json!([chat("lanes").text(), {"open":true,"full":false,"tabs":["agents","agents/e1","agents/e2","agents/child@e9"],"active":"agents/e2","summaryPinned":false}]));
        assert_eq!(ComputersView::read(&written).panel(&chat("lanes")), Some(lanes));
        assert_eq!(ComputersView::read(&written), view);
    }

    #[test]
    fn old_media_widths_are_ignored_and_only_visibility_and_mode_are_written() {
        let studio = pin('A');
        let key = crate::front::ChatKey::new(Computer::Paired(studio.clone()), "chat").unwrap();
        let paired = std::slice::from_ref(&studio);
        for (open, full, chat_selected, shown) in [
            (true, false, false, true), (true, true, false, true), (true, true, true, false), (false, true, false, false),
        ] {
            let old = json!({"media":[[key.text(), {"open":open, "full":full, "chat_selected":chat_selected, "width":837}]]});
            let view = ComputersView::read(&old);
            let layout = view.panel(&key).unwrap();
            assert_eq!((layout.shown(),layout.full),(shown,full));
            let written = view.written(paired);
            assert!(written.get("media").is_none());
            assert_eq!(written["panels"][0][1], json!({"open":shown,"full":full,"tabs":["media"],"active":"media","summaryPinned":false}));
            let reopened = ComputersView::read(&written).panel(&key).unwrap();
            assert_eq!(reopened,layout);
            assert_eq!(crate::model::Panel::remote_view(&key,&reopened).width,474.);
        }
    }

    #[test]
    fn ordinary_preferences_keep_their_space_and_the_newest_layouts_fill_the_rest() {
        let pin = pin('A');
        let paired = std::slice::from_ref(&pin);
        let chat = |i| crate::front::ChatKey::new(Computer::Paired(pin.clone()), &format!("chat-{i:03}")).unwrap();
        let mut view = ComputersView { filter: Filter::Here, ..Default::default() };
        for i in 0..=PANEL_SLOTS {
            view.apply(&Present::Panel(chat(i), crate::remote_tab::RemotePanel::default()));
        }
        assert!(view.panel(&chat(0)).is_none());
        let latest = crate::remote_tab::RemotePanel { summary_pinned: true, ..Default::default() };
        view.apply(&Present::Panel(chat(1), latest.clone()));
        // Leave exactly enough bytes for the last two entries, including JSON formatting.
        let mut two = view.clone();
        two.panels.drain(..PANEL_SLOTS - 2);
        two.positions.push(Slot::There(pin.clone(), String::new()));
        let padding = VIEW_BYTES - serde_json::to_vec_pretty(&two.written(paired)).unwrap().len();
        view.positions.push(Slot::There(pin.clone(), "x".repeat(padding)));
        let bytes = presentation_bytes(view.written(paired)).unwrap();
        assert_eq!(bytes.len(), VIEW_BYTES);
        let restored = ComputersView::read(&serde_json::from_slice(&bytes).unwrap());
        assert_eq!(restored.positions, view.positions);
        assert_eq!(restored.filter, Filter::Here);
        assert_eq!(restored.panels, [view.panels[PANEL_SLOTS - 2].clone(), (chat(1), latest)]);

        let mut malformed = two.written(paired);
        malformed["panels"] = json!(vec![Value::Null; PANEL_SLOTS + 1]);
        assert_eq!(ComputersView::read(&malformed).filter, Filter::Here);
    }

    #[test]
    fn hiding_is_the_persons_and_reversible_and_never_leaves_an_empty_filter() {
        let mut view = ComputersView { filter: Filter::Only(pin('A')), ..Default::default() };
        assert!(view.apply(&Present::Hide(pin('A'))));
        assert!(view.is_hidden(&pin('A')) && view.filter == Filter::All);
        assert!(!view.apply(&Present::Hide(pin('A'))), "hidden once");
        assert!(view.apply(&Present::Show(pin('A'))));
        assert!(!view.is_hidden(&pin('A')));
        // «Visualizza tutto» opens and lists, it shows no hidden Computer.
        view.apply(&Present::Hide(pin('B')));
        view.apply(&Present::Fold { computer: Computer::Paired(pin('A')), folded: true });
        assert!(view.apply(&Present::ShowAll));
        assert!(view.is_hidden(&pin('B')) && view.folded.is_empty());
    }

    /// Astra's fourth reading (review-tests/guscio-fourth.test.ts Moveset): one value the shell
    /// keeps current, whether the window lists paired Computers, said as `window.computers` when
    /// it changes (the last pairing forgotten with Settings open) and to a helper that is ready.
    #[test]
    fn whether_the_window_lists_paired_computers_is_said_when_it_changes_and_to_a_ready_helper() {
        use std::io::{BufRead, BufReader};
        let (helper, theirs) = crate::helper::Helper::piped();
        let mut told = WindowComputersTold::default();
        told.tell(true, &helper);
        told.tell(true, &helper);
        told.tell(false, &helper);
        told.tell(false, &helper);
        told.forget();
        told.tell(false, &helper);
        drop(helper);
        let said: Vec<serde_json::Value> = BufReader::new(theirs).lines().map(|l| serde_json::from_str(&l.unwrap()).unwrap()).filter(|v: &serde_json::Value| v["type"] != "quit").collect();
        assert_eq!(said, vec![json!({ "type": "window.computers", "paired": true }), json!({ "type": "window.computers", "paired": false }), json!({ "type": "window.computers", "paired": false })]);
    }

    #[test]
    fn the_hidden_list_is_said_when_it_changes_and_again_to_a_helper_that_is_ready() {
        use std::io::{BufRead, BufReader};
        let (helper, theirs) = crate::helper::Helper::piped();
        let mut told = HiddenTold::default();
        let mut view = ComputersView::default();
        // A helper ready: told, even that nothing is hidden.
        told.tell(&view, &helper);
        // Unchanged: not said again; a change that is not hiding (a fold) neither.
        told.tell(&view, &helper);
        view.apply(&Present::Fold { computer: Computer::Here, folded: true });
        told.tell(&view, &helper);
        // Hidden, then shown again: each said.
        view.apply(&Present::Hide(pin('A')));
        told.tell(&view, &helper);
        view.apply(&Present::Hide(pin('B')));
        told.tell(&view, &helper);
        view.apply(&Present::Show(pin('A')));
        told.tell(&view, &helper);
        // Another helper ready (or a «Mostra» heard): the same list, said again.
        told.forget();
        told.tell(&view, &helper);
        drop(helper);
        let said: Vec<serde_json::Value> = BufReader::new(theirs).lines().map(|l| serde_json::from_str(&l.unwrap()).unwrap()).filter(|v: &serde_json::Value| v["type"] != "quit").collect();
        let a = "A".repeat(43);
        let b = "B".repeat(43);
        assert_eq!(
            said,
            vec![
                json!({ "type": "computers.hidden", "hidden": [] }),
                json!({ "type": "computers.hidden", "hidden": [a] }),
                json!({ "type": "computers.hidden", "hidden": [a, b] }),
                json!({ "type": "computers.hidden", "hidden": [b] }),
                json!({ "type": "computers.hidden", "hidden": [b] }),
            ]
        );
    }

    /// Astra's review of S1, 6 (guscio-review.test.ts:40): a Computer forgotten leaves every part of
    /// the presentation at once, whatever else stays.
    #[test]
    fn a_computer_forgotten_leaves_the_presentation_at_once() {
        let (gone, kept) = (Pin::new(&"G".repeat(43)).unwrap(), Pin::new(&"K".repeat(43)).unwrap());
        let mut view = ComputersView {
            order: vec![gone.clone(), kept.clone()],
            hidden: vec![gone.clone()],
            filter: Filter::Only(gone.clone()),
            folded: vec![Computer::Paired(gone.clone()), Computer::Here, Computer::Paired(kept.clone())],
            collapsed: [(gone.clone(), vec!["/a".into()]), (kept.clone(), vec!["/b".into()])].into_iter().collect(),
            positions: vec![Slot::There(gone.clone(), "/a".into()), Slot::Here, Slot::There(kept.clone(), "/b".into())],
            ..Default::default()
        };
        assert!(view.forget(&gone));
        assert_eq!(view.order, vec![kept.clone()]);
        assert!(view.hidden.is_empty());
        assert_eq!(view.filter, Filter::All);
        assert_eq!(view.folded, vec![Computer::Here, Computer::Paired(kept.clone())]);
        assert_eq!(view.collapsed.keys().collect::<Vec<_>>(), vec![&kept]);
        assert_eq!(view.positions, vec![Slot::Here, Slot::There(kept.clone(), "/b".into())]);
        assert!(!view.written(&[kept.clone()]).to_string().contains(gone.as_str()));
        assert!(!view.forget(&gone), "nothing more to forget");
    }
}
