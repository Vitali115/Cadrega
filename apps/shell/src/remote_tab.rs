//! This window's tabs for a paired chat. Its name is qualified before an
//! open or an event can be routed. The helper adds the lifetime on its own wire.
use crate::front::{ChatKey, Computer, Pin};
use crate::protocol::SurfaceQuery;
pub(crate) mod browser;
pub(crate) mod jobs;
mod layout;
pub(crate) use layout::{Change, RemotePanel};
mod panel;
pub(crate) use panel::{Contact, Drawn, PanelVisibility, Target};

pub const PREFIX: &str = "tab@";
const MAX_GENERATION: u64 = (1 << 53) - 1;

/// A tab of a paired chat in this window. `Agents(None)` is the Subagenti list; `Agents(Some(lane))`
/// is a tab of its own for one subagent (`<execution>`, or `<child chat>@<execution>` for a
/// subagent of a chat the mother started), so three subagents are three tabs.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(try_from = "String", into = "String")]
pub enum Kind { Media, Agents(Option<String>), Child(String), Browser(String), Bot, BotChat, Job(cadrega_core_client::DelegationId) }

impl TryFrom<String> for Kind {
    type Error = &'static str;
    fn try_from(key: String) -> Result<Self, Self::Error> {
        Self::parse(&key).ok_or("scheda sconosciuta")
    }
}

impl From<Kind> for String {
    fn from(kind: Kind) -> String { kind.key().into_owned() }
}

/// The key of every Subagenti tab's page: the tabs differ by their lane, the page is one.
const AGENTS: &str = "agents";
const MAX_LANE: usize = 512;

/// A lane as a tab's key can carry it: it is part of a name cut at `/` (pin, chat, kind) and at
/// `#` (the wire's lifetime), so it holds neither, nor a space or a control; at most one `@`,
/// after a chat's id and before a non-empty execution.
pub fn valid_lane(lane: &str) -> bool {
    let plain = |s: &str| !s.is_empty() && !s.chars().any(|c| matches!(c, '/' | '#' | '@') || c.is_whitespace() || c.is_control());
    lane.len() <= MAX_LANE && match lane.split_once('@') {
        Some((child, execution)) => ChatKey::here(child).is_some() && plain(execution),
        None => plain(lane),
    }
}

impl Kind {
    /// A Subagenti tab on one lane; None for a lane no tab can be named by.
    pub fn agent(lane: &str) -> Option<Self> {
        valid_lane(lane).then(|| Self::Agents(Some(lane.into())))
    }
    /// The lane a Subagenti tab shows; None for the list and for every other kind.
    pub fn lane(&self) -> Option<&str> {
        match self { Self::Agents(lane) => lane.as_deref(), _ => None }
    }
    pub fn key(&self) -> std::borrow::Cow<'static,str> {
        match self {
            Self::Media => "media".into(), Self::Agents(None) => AGENTS.into(),
            Self::Bot => "bot".into(), Self::BotChat => "bot-chat".into(), Self::Job(id) => format!("job/{}", id.as_str()).into(),
            Self::Agents(Some(lane)) => format!("{AGENTS}/{lane}").into(),
            Self::Child(id) => format!("chat/{id}").into(), Self::Browser(id) => format!("browser/{id}").into(),
        }
    }
    pub fn parse(key: &str) -> Option<Self> {
        match key {
            "media" => Some(Self::Media),
            "bot" => Some(Self::Bot),
            "bot-chat" => Some(Self::BotChat),
            key if key.starts_with("job/") => cadrega_core_client::DelegationId::new(key.strip_prefix("job/")?).map(Self::Job),
            AGENTS => Some(Self::Agents(None)),
            key if key.starts_with("agents/") => Self::agent(key.strip_prefix("agents/")?),
            key if key.starts_with("browser/") => {
                let id = key.strip_prefix("browser/")?;
                browser::valid_id(id).then(|| Self::Browser(id.into()))
            }
            _ => {
                let child = key.strip_prefix("chat/")?;
                ChatKey::here(child)?;
                Some(Self::Child(child.into()))
            }
        }
    }
    pub fn title(&self) -> &'static str {
        match self { Self::Media => "Media", Self::Agents(_) => cadrega_i18n::t("shell.panel.subagents"), Self::Child(_) => cadrega_i18n::t("shell.remote.sideChat"), Self::Browser(_) => "Browser", Self::Bot => cadrega_i18n::t("shell.remote.botProfile"), Self::BotChat => cadrega_i18n::t("shell.remote.botChat"), Self::Job(_) => cadrega_i18n::t("shell.panel.delegatedJob") }
    }
    pub fn bot_page(&self) -> bool { matches!(self, Self::Bot | Self::BotChat) }
    pub fn beside(&self) -> bool {
        matches!(self, Self::Child(_) | Self::Job(_))
    }
    /// The TAB's own name: what the strip, the Panoramica and a close know it by. Unique per tab.
    pub fn name(&self, owner: &ChatKey) -> Option<String> {
        let home = match owner.computer() {
            Computer::Paired(pin) => pin.as_str(),
            Computer::Here if matches!(self, Self::Job(_)) => "here",
            Computer::Here => return None,
        };
        Some(format!("{PREFIX}{home}/{}/{}", owner.id(), self.key()))
    }
    /// The PAGE that draws the tab, as its helper's registry names it. Every Subagenti tab of a
    /// chat is drawn by the one page `tab@<pin>/<owner>/agents`, told which lane is in front
    /// (`remotePanel.executionId`): going from one to another opens no page and no connection.
    /// Any other kind's page has its tab's name (a child chat has no page: `query`).
    pub fn surface_name(&self, owner: &ChatKey) -> Option<String> {
        match self {
            Self::Agents(Some(_)) => Self::Agents(None).name(owner),
            _ => self.name(owner),
        }
    }
    pub fn query(&self, owner: &ChatKey) -> Option<SurfaceQuery> {
        owner.computer().pin()?;
        match self {
            Self::Agents(_) => Some(SurfaceQuery::Tab { tab: AGENTS.into(), conversation: owner.id().into() }),
            Self::Media | Self::Browser(_) | Self::Bot | Self::BotChat => Some(SurfaceQuery::Tab { tab: self.key().into_owned(), conversation: owner.id().into() }),
            Self::Child(_) | Self::Job(_) => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RemoteTab { pub owner: ChatKey, pub kind: Kind }

impl RemoteTab {
    pub fn for_owner(front: &crate::front::Front, name: &str) -> Option<RemoteTab> {
        let (tab, None) = parse(name)? else { return None };
        front.is(&tab.owner).then_some(tab)
    }
    /// The page that draws this tab (`Kind::surface_name`).
    pub fn surface_name(&self) -> Option<String> { self.kind.surface_name(&self.owner) }
}

/// The page that draws the tab `name`; None when `name` is no tab of a paired chat.
pub fn surface_of(name: &str) -> Option<String> {
    let (tab, None) = parse(name)? else { return None };
    tab.surface_name()
}

/// A paired chat's panel by itself, for what is drawn with no tab in front (its header's
/// controls): no tab and no page has this name.
pub fn panel_name(owner: &ChatKey) -> Option<String> {
    Some(format!("panel@{}/{}", owner.computer().pin()?, owner.id()))
}

fn wire_name(name: &str) -> Option<(&str, Option<u64>)> {
    Some(match name.split_once('#') {
        Some((page, number)) if !number.is_empty() && number.len() <= 16 && !number.starts_with('0')
            && number.bytes().all(|b| b.is_ascii_digit()) => (page, Some(number.parse().ok().filter(|n| *n <= MAX_GENERATION)?)),
        Some(_) => return None,
        None => (name, None),
    })
}

pub fn parse(name: &str) -> Option<(RemoteTab, Option<u64>)> {
    let (page, generation) = wire_name(name)?;
    let (pin, rest) = page.strip_prefix(PREFIX)?.split_once('/')?;
    let (chat, kind) = rest.split_once('/')?;
    let kind = Kind::parse(kind)?;
    let computer = if pin == "here" && matches!(kind, Kind::Job(_)) { Computer::Here } else { Computer::Paired(Pin::new(pin)?) };
    let owner = ChatKey::new(computer, chat)?;
    if matches!(kind, Kind::Job(_)) && generation.is_some() { return None; }
    Some((RemoteTab { owner, kind }, generation))
}

pub const ACTIVITY_PREFIX: &str = "activity@";

pub fn routed(name: &str) -> bool { name.starts_with(PREFIX) || name.starts_with(ACTIVITY_PREFIX) }

pub fn is_bot_transcript(name: &str) -> bool {
    name.ends_with("/bot-chat") && parse(name).is_some_and(|(t, _)| t.kind == Kind::BotChat)
}

pub fn is_bot_page(name: &str) -> bool {
    name.starts_with(PREFIX) && parse(name).is_some_and(|(t, _)| t.kind.bot_page())
}

pub fn is_browser(name: &str) -> bool {
    name.starts_with(PREFIX) && parse(name).is_some_and(|(t,_)| matches!(t.kind, Kind::Browser(_)))
}

/// Whether `name` is a PAGE's own name. A child chat has no page, and a subagent's tab is drawn
/// by the Subagenti page of its chat: its name is a tab's only, never opened, placed or routed.
pub fn is_page(name: &str) -> bool {
    parse(name).is_some_and(|(tab, _)| !tab.kind.beside() && !matches!(tab.kind, Kind::Agents(Some(_))))
}

pub fn activity_name(owner: &ChatKey) -> Option<String> {
    Some(format!("{ACTIVITY_PREFIX}{}/{}", owner.computer().pin()?, owner.id()))
}

pub fn activity_owner(page: &str) -> Option<ChatKey> {
    let (pin, chat) = page.strip_prefix(ACTIVITY_PREFIX)?.split_once('/')?;
    ChatKey::new(Computer::Paired(Pin::new(pin)?), chat)
}

/// The helper's query is derived from the page's logical name before its numbered opening.
pub fn page_query(page: &str) -> Option<(ChatKey, SurfaceQuery)> {
    if let Some((tab, None)) = parse(page) {
        // A tab's name that is not its page's opens nothing.
        if !is_page(page) { return None; }
        let query = tab.kind.query(&tab.owner)?;
        return Some((tab.owner, query));
    }
    let owner = activity_owner(page)?;
    let query = SurfaceQuery::Activity { conversation: Some(owner.id().into()) };
    Some((owner, query))
}

pub fn descendant(rows: &[cadrega_core_client::Conversation], owner: &str, child: &str) -> bool {
    if child == owner { return false; }
    let mut cursor = child;
    for _ in 0..rows.len() {
        let Some(parent) = rows.iter().find(|r| r.id == cursor && r.bot.is_none())
            .and_then(|row| row.orchestra.as_ref()).map(|link| link.parent.as_str()) else { return false };
        if parent == owner { return true; }
        cursor = parent;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::helper::Helper;
    use crate::protocol::ToHelper;
    use std::io::{BufRead, BufReader};
    use std::os::unix::net::UnixStream;
    use std::sync::Arc;

    #[test]
    fn catalog_ids_and_wire_lifetimes_round_trip_without_crossing_namespaces() {
        let pin = Pin::new(&"K".repeat(43)).unwrap();
        for length in 1..=128 {
            let key = ChatKey::new(Computer::Paired(pin.clone()), &"_".repeat(length)).unwrap();
            let page = Kind::Media.name(&key).unwrap();
            assert_eq!(parse(&page), Some((RemoteTab {owner:key.clone(),kind:Kind::Media}, None)));
            for generation in [1u64, 2, MAX_GENERATION] {
                assert_eq!(parse(&format!("{page}#{generation}")), Some((RemoteTab {owner:key.clone(),kind:Kind::Media}, Some(generation))));
            }
            for suffix in ["#0", "#", "#01", "#+1", "#1#1", "#9007199254740992", "#9999999999999999", "#10000000000000000", "/x"] {
                assert_eq!(parse(&(page.clone() + suffix)), None);
            }
        }
        assert!(Kind::Media.name(&ChatKey::here("same").unwrap()).is_none());
        for chat in ["", "a/a", "a b", "a#b", "x.y", &"x".repeat(129)] {
            assert!(parse(&format!("tab@{pin}/{chat}/media")).is_none());
        }
        assert!(parse(&format!("tab:{pin}/x/media")).is_none());
        assert!(parse(&format!("composer@{pin}")).is_none());
    }

    /// A subagent's tab has a name of its own and no page of its own: the chat's one Subagenti
    /// page draws it, under the name the helper's registry knows, so nothing changes on its wire.
    #[test]
    fn a_subagents_tab_is_named_by_its_lane_and_drawn_by_the_chats_one_page() {
        let pin = Pin::new(&"K".repeat(43)).unwrap();
        let owner = ChatKey::new(Computer::Paired(pin.clone()), "mother").unwrap();
        let page = format!("tab@{pin}/mother/agents");
        let list = Kind::Agents(None);
        assert_eq!((&*list.key(), list.title(), list.lane()), ("agents", "Subagenti", None));
        assert_eq!(list.name(&owner).as_deref(), Some(page.as_str()));
        assert_eq!(list.surface_name(&owner).as_deref(), Some(page.as_str()));
        assert_eq!(Kind::parse("agents"), Some(list.clone()), "the one Subagenti tab older builds saved is the list's");
        for lane in ["e1", "toolu_01AbC-9", "call:7.x", "child-b@e9", &"x".repeat(MAX_LANE)] {
            let tab = Kind::agent(lane).unwrap_or_else(|| panic!("{lane}"));
            assert_eq!(tab, Kind::Agents(Some(lane.to_string())));
            assert_eq!((&*tab.key(), tab.title(), tab.lane()), (format!("agents/{lane}").as_str(), "Subagenti", Some(lane)));
            // Its key and its name read back as the same tab, its life on the wire too.
            assert_eq!(Kind::parse(&tab.key()), Some(tab.clone()));
            let name = tab.name(&owner).unwrap();
            assert_eq!(name, format!("{page}/{lane}"));
            assert_eq!(parse(&name), Some((RemoteTab { owner: owner.clone(), kind: tab.clone() }, None)));
            assert_eq!(serde_json::from_value::<Kind>(serde_json::to_value(&tab).unwrap()).unwrap(), tab);
            // One page for all of them, the list's: what is opened, asked and routed.
            assert_eq!(tab.surface_name(&owner).as_deref(), Some(page.as_str()));
            assert_eq!(surface_of(&name).as_deref(), Some(page.as_str()));
            assert_eq!(tab.query(&owner), list.query(&owner));
            assert_eq!(serde_json::to_value(tab.query(&owner)).unwrap(), serde_json::json!({"surface":"tab","tab":"agents","conversation":"mother"}));
            // The tab's name is no page's: it is never opened, and nothing is routed by it.
            assert!(!is_page(&name) && is_page(&page));
            assert_eq!(page_query(&name), None);
            assert!(!is_browser(&name));
        }
        assert_eq!(page_query(&page), Some((owner.clone(), SurfaceQuery::Tab { tab: "agents".into(), conversation: "mother".into() })));
        // Every other kind is its own page (a child chat has none).
        for kind in [Kind::Media, Kind::Browser("a".repeat(36)), Kind::Child("child".into())] {
            assert_eq!(kind.surface_name(&owner), kind.name(&owner));
            assert_eq!(kind.lane(), None);
        }
        assert_eq!(surface_of("tab:local"), None);
        assert_eq!(panel_name(&owner).as_deref(), Some(format!("panel@{pin}/mother").as_str()));
        assert!(parse(&panel_name(&owner).unwrap()).is_none() && !routed(&panel_name(&owner).unwrap()));
        assert_eq!(panel_name(&ChatKey::here("mother").unwrap()), None);
    }

    /// A lane is part of a name cut at `/` and `#`: one that held either would be read as another
    /// chat, kind or lifetime. Refused where a tab is named, so none is saved, opened or routed.
    #[test]
    fn a_lane_that_a_name_cannot_carry_names_no_tab() {
        let pin = Pin::new(&"K".repeat(43)).unwrap();
        let too_long = "x".repeat(MAX_LANE + 1);
        for lane in ["", "a/b", "/", "a#1", "#", "a b", "a\tb", "a\nb", "a\u{0}b", "@", "@e", "c@", "c@e@f", "bad chat@e", "c/d@e", "c@e/f", "c@e#1", too_long.as_str()] {
            assert!(!valid_lane(lane), "{lane:?}");
            assert_eq!(Kind::agent(lane), None, "{lane:?}");
            assert_eq!(Kind::parse(&format!("agents/{lane}")), None, "{lane:?}");
            assert!(serde_json::from_value::<Kind>(serde_json::json!(format!("agents/{lane}"))).is_err(), "{lane:?}");
            // As part of a name it is never read back as that lane's tab.
            let named = parse(&format!("tab@{pin}/mother/agents/{lane}"));
            assert!(named.is_none_or(|(tab, _)| tab.kind.lane() != Some(lane)), "{lane:?}");
        }
        // A lifetime after a tab's name is read as one, and still names no document.
        let named = format!("tab@{pin}/mother/agents/e1#4");
        assert_eq!(parse(&named).map(|(tab, life)| (tab.kind, life)), Some((Kind::agent("e1").unwrap(), Some(4))));
        assert!(!is_page(&named));
        assert_eq!(page_query(&named), None);
        // Nothing else begins like a Subagenti key.
        for key in ["agents2", "agentsx/e1", "Agents", "agents//e1", "agent/e1"] {
            assert_eq!(Kind::parse(key), None, "{key}");
        }
    }

    // The page half and the shell can be built independently. The differential supplies
    // the page commit's actual JSON before integration; after integration the files live here.
    #[test]
    #[ignore = "run by p4-media-diff with the shared computer-media fixtures"]
    fn p3_diff_shared_media_contract() {
        let folder = std::env::var_os("P4_MEDIA_FIXTURES").map(std::path::PathBuf::from)
            .unwrap_or_else(|| std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../packages/contracts/src/fixtures/computer-media"));
        let read = |file| -> serde_json::Value { serde_json::from_slice(&std::fs::read(folder.join(file)).unwrap()).unwrap() };
        let names = read("names.json");
        for item in names["valid"].as_array().unwrap() {
            let (tab,life) = parse(item["name"].as_str().unwrap()).unwrap();
            let key = tab.owner.clone();
            assert_eq!(key.id(), item["chat"].as_str().unwrap());
            assert_eq!(key.computer().pin().unwrap().as_str(), item["pin"].as_str().unwrap());
            assert_eq!(life, item["generation"].as_u64());
            assert_eq!(Kind::Media.name(&key).unwrap(), item["name"].as_str().unwrap().split('#').next().unwrap());
        }
        for item in names["invalid"].as_array().unwrap() {
            assert!(!parse(item.as_str().unwrap()).is_some_and(|(tab, _)| tab.kind == Kind::Media), "{item}");
        }
        let openings = read("openings.json");
        for item in openings["cases"].as_array().unwrap() {
            let named = parse(item["id"].as_str().unwrap());
            let opens_here = named.is_some_and(|(tab,_)| {
                tab.kind == Kind::Media && tab.owner.computer().pin().unwrap().as_str() == openings["helper"].as_str().unwrap()
                    && serde_json::to_value(tab.kind.query(&tab.owner)).unwrap() == item["query"]
            });
            // Only a well-addressed request can arrive at this Computer's media.list check.
            assert_eq!(opens_here, !item["check"].is_null(), "{}",item["about"]);
        }
    }

    #[test]
    #[ignore = "run against the helper's remote-pages fixtures"]
    fn the_shell_opens_the_document_named_in_the_helpers_registry() {
        let folder = std::env::var_os("T1_REMOTE_PAGE_FIXTURES").map(std::path::PathBuf::from)
            .unwrap_or_else(|| std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../desktop/fixtures/remote-pages"));
        let read = |file| -> serde_json::Value { serde_json::from_slice(&std::fs::read(folder.join(file)).unwrap()).unwrap() };
        let address = |wire: &str| {
            let (name, generation) = wire_name(wire)?;
            let (owner, query) = page_query(name)?;
            Some((owner, serde_json::to_value(query).unwrap(), generation))
        };
        let names = read("names.json");
        for item in names["valid"].as_array().unwrap() {
            let (owner, query, generation) = address(item["name"].as_str().unwrap()).unwrap();
            assert_eq!(owner.computer().pin().unwrap().as_str(), item["pin"].as_str().unwrap());
            assert_eq!(owner.id(), item["owner"].as_str().unwrap());
            assert_eq!(query.get("tab").unwrap_or(&query["surface"]), &item["kind"]);
            assert_eq!(generation, item["generation"].as_u64());
        }
        for name in names["invalid"].as_array().unwrap() {
            assert!(address(name.as_str().unwrap()).is_none(), "{name}");
        }
        let openings = read("openings.json");
        for item in openings["cases"].as_array().unwrap() {
            let sent = address(item["id"].as_str().unwrap()).is_some_and(|(owner, query, _)| {
                owner.computer().pin().unwrap().as_str() == openings["helper"].as_str().unwrap() && query == item["query"]
            });
            assert_eq!(sent, !item["check"].is_null(), "{}", item["about"]);
        }
    }

    #[test]
    fn each_remote_view_has_one_socket_and_an_unregistered_view_has_none() {
        let (hub, local) = Helper::piped();
        let (k, studio) = Helper::piped();
        let (j, other) = Helper::piped();
        let (k, j) = (Arc::new(k), Arc::new(j));
        let chat = |letter: &str| ChatKey::new(Computer::Paired(Pin::new(&letter.repeat(43)).unwrap()), "same").unwrap();
        let (a,b) = (chat("K"), chat("J"));
        let (ka,jb) = (Kind::Media.name(&a).unwrap(), Kind::Media.name(&b).unwrap());
        let open = |page: &str, key: &ChatKey| ToHelper::Open { id: page.into(), query: Kind::Media.query(key).unwrap(), width: 512., height: 360. };
        hub.send(&open(&ka, &a));
        hub.hold_page(&crate::computer_helpers::page_of(a.computer().pin().unwrap()), k.clone());
        hub.hold_page(&ka, k.clone());
        hub.hold_page(&jb, j.clone());
        hub.send(&open(&ka, &a));
        hub.send(&open(&jb, &b));
        hub.send(&ToHelper::CheckP3 { id:ka.clone(), label:"composer-only".into() });
        hub.send(&ToHelper::Sight { shown: true });
        hub.release_page(&ka);
        hub.send(&open(&ka, &a));
        hub.send(&open("tab@broken", &a));
        drop(hub);
        drop(k);
        drop(j);
        fn lines(socket: UnixStream) -> Vec<serde_json::Value> {
            BufReader::new(socket).lines().map(|l| serde_json::from_str(&l.unwrap()).unwrap()).collect()
        }
        assert_eq!(lines(local), [serde_json::json!({"type":"shell.sight","shown":true})]);
        for (socket,id) in [(studio,ka),(other,jb)] {
            let data = lines(socket);
            assert_eq!(data.len(), 2, "one open and one window broadcast, no workspace traffic");
            assert_eq!(data[0]["type"], "surface.open");
            assert_eq!(data[0]["id"], format!("{id}#1"));
            assert_eq!(data[0]["query"], serde_json::json!({"surface":"tab","tab":"media","conversation":"same"}));
            assert_eq!(data[1]["type"], "shell.sight");
        }
    }
}
