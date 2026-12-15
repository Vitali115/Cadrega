//! What the window has in front, and every chat it keeps something for, named with its Computer
//! (`.test-data/connect/guscio-centrale.md`, §6 and §19.9): one window shows the chats of this
//! Mac's core and of every paired Computer, so a chat is never a bare id in the shell.
//!
//! - `Front::Chat(ChatKey)`: a chat, of this Mac or of a paired Computer (`ChatKey`, shared with
//!   the contracts).
//! - `Front::Draft(computer, id)`: a new chat's page, "new" (New Chat, ⌘N, Immagini) or one the
//!   Panoramica's "+" made ("new:<n>"), on this Mac (`Computer::Here`) or, "new" alone, on a
//!   paired Computer (the launcher: that Computer's composer page in its new chat's mode, its
//!   projects and models that Computer's). A draft is no chat: its id is never a `ChatKey`.
//!
//! What talks to this Mac's core or its helper (the workspace, `conversation.read`, the sidebar's
//! arrangement, the appearance, the pages) takes the id `Front::local` gives: a draft's, or a chat
//! of this Mac's (`ChatKey::here_id`). A paired Computer's chat has none, so it cannot reach this
//! Mac's core or its pages by construction. What only names (a surface's id in the shell's own
//! maps, a log line) uses `Front::text`, the canonical text `ChatKey::text` gives.
pub use cadrega_core_client::{ChatKey, Computer, Pin};
use std::fmt;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Front {
    Chat(ChatKey),
    Draft(Computer, String),
}

impl Front {
    /// What an id of this Mac names: a draft's page, or a chat of this Mac's core. None for a
    /// text that is neither (a chat's id the contracts would refuse).
    pub fn here(id: &str) -> Option<Front> {
        if crate::model::is_draft(id) {
            return Some(Front::Draft(Computer::Here, id.to_string()));
        }
        ChatKey::here(id).map(Front::Chat)
    }

    /// What a text names, as the command line gives it (`--chat`): a draft, a chat of this Mac
    /// (its bare id) or a paired Computer's (`<pin>/chat/<id>`). None for any other text: a
    /// malformed qualified text is never read as this Mac's.
    pub fn parse(text: &str) -> Option<Front> {
        if crate::model::is_draft(text) {
            return Some(Front::Draft(Computer::Here, text.to_string()));
        }
        // A paired Computer's new chat: `<pin>/new`.
        if let Some(pin) = text.strip_suffix(&format!("/{}", cadrega_core_client::NEW_CHAT)).and_then(Pin::new) {
            return Some(Front::new_chat_on(pin));
        }
        ChatKey::parse(text).map(Front::Chat)
    }

    /// The new chat's page.
    pub fn new_chat() -> Front {
        Front::Draft(Computer::Here, cadrega_core_client::NEW_CHAT.to_string())
    }

    /// A paired Computer's new chat (the launcher): its composer page in its new chat's mode.
    pub fn new_chat_on(pin: Pin) -> Front {
        Front::Draft(Computer::Paired(pin), cadrega_core_client::NEW_CHAT.to_string())
    }

    pub fn chat(&self) -> Option<&ChatKey> {
        match self {
            Front::Chat(key) => Some(key),
            Front::Draft(..) => None,
        }
    }

    pub fn is_draft(&self) -> bool {
        matches!(self, Front::Draft(..))
    }

    /// The paired Computer the chat or the new chat is on, for one that is not this Mac's.
    pub fn paired(&self) -> Option<&Pin> {
        match self {
            Front::Chat(key) => key.computer().pin(),
            Front::Draft(computer, _) => computer.pin(),
        }
    }

    /// The id to give this Mac's core and its pages: a draft's of this Mac, or a chat of this
    /// Mac's. None for a paired Computer's chat or new chat.
    pub fn local(&self) -> Option<&str> {
        match self {
            Front::Chat(key) => key.here_id(),
            Front::Draft(Computer::Here, id) => Some(id),
            Front::Draft(Computer::Paired(_), _) => None,
        }
    }

    /// A paired Computer's new chat (the launcher), and that Computer.
    pub fn draft_on(&self) -> Option<&Pin> {
        match self {
            Front::Draft(Computer::Paired(pin), _) => Some(pin),
            _ => None,
        }
    }

    /// The id of a chat of this Mac's (not a draft, not a paired Computer's chat).
    pub fn here_chat(&self) -> Option<&str> {
        self.chat().and_then(ChatKey::here_id)
    }

    /// The canonical text: the bare id for this Mac's chats and drafts, `<pin>/chat/<id>` for a
    /// paired Computer's chat. For the shell's own names and logs only.
    pub fn text(&self) -> String {
        match self {
            Front::Chat(key) => key.text(),
            Front::Draft(Computer::Here, id) => id.clone(),
            Front::Draft(Computer::Paired(pin), id) => format!("{pin}/{id}"),
        }
    }

    /// Its id on `computer`, if it is a chat of that Computer: what a timeline reading
    /// `computer` is given (shell/timeline.rs splits every place, neighbour and read-ahead so,
    /// before any raw id reaches a timeline). None for a draft and another Computer's chat.
    pub fn id_on(&self, computer: &Computer) -> Option<&str> {
        self.chat().filter(|key| key.computer() == computer).map(ChatKey::id)
    }

    /// Whether this is the chat `key` names.
    pub fn is(&self, key: &ChatKey) -> bool {
        self.chat() == Some(key)
    }
}

impl From<ChatKey> for Front {
    fn from(key: ChatKey) -> Front {
        Front::Chat(key)
    }
}

impl fmt::Display for Front {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.text())
    }
}

/// What this Mac's core is asked when something comes in front (`Shell::set_current`) and once
/// it shows (`Shell::see_front`): the one place that says it, so every write a front causes is
/// counted here (§19.1). A paired Computer's chat causes none, by construction: what is written
/// names `Front::local`, which it does not have.
#[derive(Clone, Debug, PartialEq)]
pub enum LocalWrite {
    /// The workspace's `focus`: the chat in front used now, and the pinned tab in front of the
    /// chat left, which stays in front (its id, and whether its panel was the full view).
    Focus { owner: String, pinned: Option<(String, bool)> },
    /// A project the sidebar no longer showed, shown again by a chat of it coming in front.
    ShowProject { cwd: String },

}

/// What of this Mac a front coming in is judged by: the chat left's panel (`Shell::panel_of`,
/// none for a paired Computer's chat), whether the chat coming is a Bot's, the chat coming as
/// this Mac's core lists it (looked up by its local id only), and the projects hidden.
pub struct Here<'a> {
    pub left: &'a crate::model::Panel,
    pub bot: bool,
    pub chat: Option<&'a cadrega_core_client::Conversation>,
    pub hidden_projects: &'a [String],
}

/// The writes `to` coming in front asks of this Mac's core.
pub fn coming_in(to: &Front, here: &Here) -> Vec<LocalWrite> {
    let Some(owner) = to.local() else { return Vec::new() };
    let left = here.left;
    // A Bot's chat has no tabs (bot.rs): a pinned tab does not follow into it.
    let pinned = (left.open && !here.bot)
        .then(|| left.tabs.iter().find(|t| Some(&t.id) == left.active.as_ref() && t.pinned.unwrap_or(false)))
        .flatten()
        .map(|t| (t.id.clone(), left.full));
    let mut out = vec![LocalWrite::Focus { owner: owner.to_string(), pinned }];
    // A removed project comes back with a chat opened or started in it (App.tsx): the folder
    // of a chat that is neither a Bot's nor without a project is shown again.
    let chat = here.chat.filter(|c| Some(c.id.as_str()) == to.here_chat() && c.bot.is_none() && !c.projectless);
    if let Some(c) = chat.filter(|c| here.hidden_projects.contains(&c.cwd)) {
        out.push(LocalWrite::ShowProject { cwd: c.cwd.clone() });
    }
    out
}

/// What the chat in front's reading asks, each frame (`Shell::see_front`).
#[derive(Clone, Debug, PartialEq)]
pub enum Reading {
    /// Nothing to do.
    Nothing,
    /// Ask the owner to mark this observed outcome.
    Read(ChatKey, u64),
}

/// Usage and Downloads hang from the chrome while the chat stays visible.
/// History can show its Clear confirmation inside the page without telling the shell.
pub fn covers_transcript(settings: bool, overlay: Option<(&str, Option<&str>)>) -> bool {
    settings || overlay.is_some_and(|menu| !matches!(menu, ("usage", _) | ("browser", Some("downloads"))))
}

/// Whether this window gives the chat's content to the person this frame.
pub fn presented(active: bool, covered: bool, panorama: bool, covered_by_tool: bool, expanded: bool) -> bool {
    active && !covered && !panorama && !covered_by_tool && expanded
}

/// Each pin's entries belong to its current pairing incarnation. Retirement drops
/// them together; a catalog generation or transport loss cannot change this memory.
#[derive(Default)]
pub struct ReadHistory {
    dealt: std::collections::HashMap<ChatKey, u64>,
    pub(crate) landing: Option<ChatKey>,
}

impl ReadHistory {
    pub fn arrived(&mut self, front: &Front, walked: bool) {
        self.landing = front.chat().filter(|_| walked).cloned();
        if !walked { self.pressed(front); }
    }

    pub fn pressed(&mut self, front: &Front) {
        if let Some(key) = front.chat() {
            self.dealt.remove(key);
            if self.landing.as_ref() == Some(key) { self.landing = None; }
        }
    }

    pub fn retire(&mut self, pin: &Pin) {
        self.dealt.retain(|key, _| key.computer().pin() != Some(pin));
        if self.landing.as_ref().is_some_and(|k| k.computer().pin() == Some(pin)) { self.landing = None; }
    }

    pub fn remember(&mut self, key: ChatKey, n: u64) {
        if self.landing.as_ref() == Some(&key) { self.landing = None; }
        let prior = self.dealt.entry(key).or_default();
        *prior = (*prior).max(n);
    }

    pub fn reading(&self, front: &Front, chat: Option<&cadrega_core_client::Conversation>, presented: Option<u64>) -> Reading {
        let Some(key) = front.chat() else { return Reading::Nothing };
        let Some(c) = chat.filter(|c| c.id == key.id()) else { return Reading::Nothing };
        let Some(n) = presented else { return Reading::Nothing };
        if self.landing.as_ref() == Some(key) { return Reading::Nothing; }
        if n > c.seen && self.dealt.get(key).is_none_or(|prior| n > *prior) {
            Reading::Read(key.clone(), n)
        } else {
            Reading::Nothing
        }
    }
}

/// The chats of this Mac among `ids`, as keys: what the local core lists, for the shell's maps.
pub fn here_keys<'a>(ids: impl IntoIterator<Item = &'a String>) -> Vec<ChatKey> {
    ids.into_iter().filter_map(|id| ChatKey::here(id)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pin(c: char) -> Pin {
        Pin::new(&c.to_string().repeat(43)).unwrap()
    }

    #[test]
    fn a_draft_is_never_a_chat_and_a_paired_chat_has_no_local_id() {
        assert_eq!(Front::here("new"), Some(Front::new_chat()));
        assert!(Front::here("new:1763550000").is_some_and(|f| f.is_draft() && f.local() == Some("new:1763550000")));
        assert_eq!(Front::here("a/b"), None);
        let here = Front::here("x").unwrap();
        assert_eq!(here.local(), Some("x"));
        let there = Front::Chat(ChatKey::new(Computer::Paired(pin('A')), "x").unwrap());
        assert_eq!(there.local(), None);
        assert_eq!(there.paired(), Some(&pin('A')));
        assert_ne!(here, there);
        assert_eq!(there.text(), format!("{}/chat/x", "A".repeat(43)));
        assert_eq!(here.text(), "x");
    }

    /// A paired Computer's new chat (the launcher): a draft with no local id, its Computer's pin,
    /// never a chat, written and read back as `<pin>/new`.
    #[test]
    fn a_paired_computers_new_chat_is_a_draft_of_its_own_with_no_local_id() {
        let launcher = Front::new_chat_on(pin('A'));
        assert!(launcher.is_draft());
        assert_eq!(launcher.local(), None);
        assert_eq!(launcher.chat(), None);
        assert_eq!(launcher.here_chat(), None);
        assert_eq!(launcher.paired(), Some(&pin('A')));
        assert_eq!(launcher.draft_on(), Some(&pin('A')));
        assert_eq!(Front::new_chat().draft_on(), None);
        assert_ne!(launcher, Front::new_chat());
        assert_ne!(launcher, Front::new_chat_on(pin('B')));
        assert_eq!(launcher.text(), format!("{}/new", "A".repeat(43)));
        assert_eq!(Front::parse(&launcher.text()), Some(launcher.clone()));
        assert_eq!(Front::parse("new"), Some(Front::new_chat()));
    }

    /// Astra's second reading, 1: a chat of this Mac and a paired Computer's chat with the same
    /// raw id, the local one unread, its project hidden and a pinned tab in front of its panel.
    /// Every write a front change asks of this Mac's core is what `coming_in` and `reading` say
    /// (Shell::set_current and see_front apply exactly those): counted here as a fake core would
    /// receive them.
    #[test]
    fn a_paired_chat_with_a_local_chats_id_asks_nothing_of_this_mac() {
        let chats: Vec<cadrega_core_client::Conversation> = serde_json::from_value(serde_json::json!([
            { "id": "x", "title": "Qui", "cwd": "/p", "provider": "codex", "state": "idle", "updatedAt": 2, "turnEndedAt": 5, "readAt": 1, "outcome": 5, "seen": 1 },
            { "id": "z", "title": "Altra", "cwd": "/q", "provider": "codex", "state": "idle", "updatedAt": 1, "turnEndedAt": 1, "readAt": 3 },
        ]))
        .unwrap();
        let doc: cadrega_core_client::WorkspaceState = serde_json::from_value(serde_json::json!({
            "swapped": false, "width": 600,
            "layouts": { "x": { "open": true, "view": "side", "active": "t" } },
            "tabs": [{ "id": "t", "type": "files", "title": "", "owner": "x", "pinned": true }],
        }))
        .unwrap();
        let hidden = vec!["/p".to_string()];
        let find = |front: &Front| front.here_chat().and_then(|id| chats.iter().find(|c| c.id == id));
        let came = |to: &Front, from: &Front| {
            let left = crate::model::panel_for(Some(&doc), from, false);
            coming_in(to, &Here { left: &left, bot: false, chat: find(to), hidden_projects: &hidden })
        };
        let read = |front: &Front| ReadHistory::default().reading(front, find(front), Some(5));
        let pin = pin('A');
        let (here_x, here_z) = (Front::here("x").unwrap(), Front::here("z").unwrap());
        let there = |id: &str| Front::Chat(ChatKey::new(Computer::Paired(pin.clone()), id).unwrap());
        let (there_x, there_y) = (there("x"), there("y"));
        // The rule is live for this Mac's chats: x coming in shows its project and is read; the
        // pinned tab of x follows to z.
        assert!(came(&here_x, &here_z).contains(&LocalWrite::ShowProject { cwd: "/p".into() }));
        assert!(matches!(read(&here_x), Reading::Read(..)));
        assert_eq!(came(&here_z, &here_x), vec![LocalWrite::Focus { owner: "z".into(), pinned: Some(("t".into(), false)) }]);
        // The fake core: everything asked from here on.
        let mut core: Vec<LocalWrite> = Vec::new();
        // In: x of this Mac → x of the paired Computer. No focus, no project, no reading, and the
        // pinned tab does not travel.
        core.extend(came(&there_x, &here_x));
        assert_eq!(read(&there_x), Reading::Nothing);
        assert!(crate::model::panel_for(Some(&doc), &there_x, false).tabs.is_empty(), "the paired x has none of the local x's tabs");
        // Navigating on the paired Computer.
        core.extend(came(&there_y, &there_x));
        assert_eq!(read(&there_y), Reading::Nothing);
        assert_eq!(core, vec![], "a paired chat's entry and navigation write nothing here");
        // Out, to a chat of this Mac's: only that chat's own focus, nothing of the paired chat
        // (no pinned tab carried from it, no reading of the local x).
        assert_eq!(came(&here_z, &there_y), vec![LocalWrite::Focus { owner: "z".into(), pinned: None }]);
        // Out to the local x itself: x's own writes, as from any chat.
        assert_eq!(came(&here_x, &there_y), vec![LocalWrite::Focus { owner: "x".into(), pinned: None }, LocalWrite::ShowProject { cwd: "/p".into() }]);
    }

    #[test]
    fn walk_and_manual_unread_survive_new_catalogs_until_press_or_retirement() {
        let pin = pin('A');
        let key = ChatKey::new(Computer::Paired(pin.clone()), "x").unwrap();
        let front = Front::Chat(key.clone());
        let row = serde_json::from_value(serde_json::json!({"id":"x","title":"X","cwd":"/","provider":"demo",
            "state":"idle","updatedAt":1,"outcome":4,"seen":3})).unwrap();
        let mut h = ReadHistory::default();
        h.arrived(&front, true);
        assert_eq!(h.reading(&front, Some(&row), None), Reading::Nothing);
        assert_eq!(h.reading(&front, Some(&row), Some(5)), Reading::Nothing, "pending page marker");
        h.remember(key.clone(), 5);
        assert_eq!(h.reading(&front, Some(&row), Some(5)), Reading::Nothing);
        h.arrived(&Front::new_chat(), false);
        h.arrived(&front, false);
        assert_eq!(h.reading(&front, Some(&row), Some(5)), Reading::Read(key.clone(), 5));
        h.remember(key.clone(), 5); // accepted read; its answer is still in flight
        h.remember(key.clone(), 4); // explicit unread from a lagging row
        assert_eq!(h.reading(&front, Some(&row), Some(5)), Reading::Nothing);
        h.pressed(&front);
        assert_eq!(h.reading(&front, Some(&row), Some(5)), Reading::Read(key.clone(), 5));
        h.remember(key.clone(), 5);
        let identity = crate::broker::Identity { computer: pin.clone(), incarnation: "1:2:3".into(),
            generation: crate::broker::Generation::new("0000000000000001", 1).unwrap() };
        for event in [crate::broker::Event::Changed(crate::broker::Change { ended: vec![identity], ..Default::default() }),
            crate::broker::Event::Detached { attachment: 1 }, crate::broker::Event::Stopped] {
            h.broker_event(&event);
            assert_eq!(h.reading(&front, Some(&row), Some(5)), Reading::Nothing);
        }
        h.broker_event(&crate::broker::Event::Changed(crate::broker::Change {
            retired: vec![(pin, "1:2:3".into())], ..Default::default()
        }));
        assert_eq!(h.reading(&front, Some(&row), Some(4)), Reading::Read(key, 4));
    }

    #[test]
    fn reading_is_once_per_ending_and_only_seen() {
        let chat: cadrega_core_client::Conversation = serde_json::from_value(serde_json::json!({ "id": "x", "title": "", "cwd": "/p", "provider": "codex", "state": "idle", "updatedAt": 2, "turnEndedAt": 5, "readAt": 1, "outcome": 5, "seen": 1 })).unwrap();
        let x = Front::here("x").unwrap();
        let key = ChatKey::here("x").unwrap();
        assert_eq!(ReadHistory::default().reading(&x, Some(&chat), None), Reading::Nothing, "not while unseen");
        assert_eq!(ReadHistory::default().reading(&x, Some(&chat), Some(5)), Reading::Read(key.clone(), 5));
        let mut history = ReadHistory::default();
        history.remember(key.clone(), 5);
        assert_eq!(history.reading(&x, Some(&chat), Some(5)), Reading::Nothing, "once per ending");
        assert_eq!(ReadHistory::default().reading(&x, Some(&chat), Some(6)), Reading::Read(key.clone(), 6), "the displayed stream can lead the catalog");
        // Another chat's record is not this one's (a paired chat is never looked up locally).
        let y = Front::here("y").unwrap();
        assert_eq!(ReadHistory::default().reading(&y, Some(&chat), Some(5)), Reading::Nothing);
    }

    #[test]
    fn the_command_line_names_a_draft_a_chat_here_or_a_paired_chat() {
        assert_eq!(Front::parse("new"), Some(Front::new_chat()));
        assert_eq!(Front::parse("abc"), Front::here("abc"));
        let qualified = format!("{}/chat/abc", "A".repeat(43));
        assert_eq!(Front::parse(&qualified).and_then(|f| f.paired().cloned()), Some(pin('A')));
        // A malformed qualified text is no chat, never read as this Mac's.
        assert_eq!(Front::parse(&format!("{}/chat/a/b", "A".repeat(43))), None);
        assert_eq!(Front::parse("short/chat/abc"), None);
    }

    #[test]
    fn each_timeline_is_given_its_own_computers_chats_only() {
        let k = Computer::Paired(pin('A'));
        let here = Front::here("x").unwrap();
        let there = Front::Chat(ChatKey::new(k.clone(), "x").unwrap());
        assert_eq!(here.id_on(&Computer::Here), Some("x"));
        assert_eq!(here.id_on(&k), None);
        assert_eq!(there.id_on(&k), Some("x"));
        assert_eq!(there.id_on(&Computer::Here), None);
        assert_eq!(there.id_on(&Computer::Paired(pin('B'))), None);
        assert_eq!(Front::new_chat().id_on(&Computer::Here), None, "a draft has no timeline");
    }
}
