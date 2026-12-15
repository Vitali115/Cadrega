//! What this window shows for one (Computer, chat).
use super::Kind;
use serde::{Deserialize, Serialize};

/// A paired chat's panel in this window. It starts as a local chat's does: no tab, closed, its
/// header showing only "+" («Nuova scheda»). Every tab is one the person (or the chat's agent,
/// for its first browser page) opened, and every tab can be closed, the last one too: the panel
/// then closes and is as it started.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all="camelCase")]
pub struct RemotePanel {
    pub open: bool,
    pub full: bool,
    #[serde(default = "default_width", skip_serializing_if = "default_size")]
    pub width: f32,
    pub tabs: Vec<Kind>,
    #[serde(with="selection")]
    pub active: Option<Kind>,
    pub summary_pinned: bool,
    // Existing saved layouts were chosen by the person. An untouched panel may follow the first browser.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub follow_browser: bool,
    /// The last real tab in front, kept only while the chat is in front of the full view
    /// (`lastReal`, as a local chat's panel keeps it): going side by side or opening the panel
    /// again brings it back (tab_engine.rs). Absent from files written before it.
    #[serde(default, with = "maybe_kind", skip_serializing_if = "Option::is_none")]
    pub last_real: Option<Kind>,
}

mod maybe_kind {
    use super::Kind;
    use serde::{Deserialize, Deserializer, Serializer};
    pub fn serialize<S: Serializer>(value: &Option<Kind>, s: S) -> Result<S::Ok, S::Error> {
        match value {
            Some(kind) => s.serialize_str(&kind.key()),
            None => s.serialize_none(),
        }
    }
    /// A tab this build does not know is no tab to come back to: read as none, never a refusal.
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Kind>, D::Error> {
        Ok(Option::<String>::deserialize(d)?.and_then(|name| Kind::parse(&name)))
    }
}

mod selection {
    use super::Kind;
    use serde::{Deserialize, Deserializer, Serializer};
    pub fn serialize<S: Serializer>(value: &Option<Kind>, s: S) -> Result<S::Ok,S::Error> {
        s.serialize_str(&value.as_ref().map(Kind::key).unwrap_or("chat".into()))
    }
    pub fn deserialize<'de,D: Deserializer<'de>>(d: D) -> Result<Option<Kind>,D::Error> {
        let name = String::deserialize(d)?;
        if name == "chat" { return Ok(None); }
        Kind::parse(&name).map(Some).ok_or_else(|| serde::de::Error::custom("scheda sconosciuta"))
    }
}

fn default_width() -> f32 { cadrega_core_client::WorkspaceState::default().width as f32 }
fn default_size(w: &f32) -> bool { *w == default_width() }

impl Default for RemotePanel {
    fn default() -> Self {
        Self {open:false,full:false,width:default_width(),tabs:Vec::new(),active:None,summary_pinned:false,follow_browser:true,last_real:None}
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Change { Open, Fold, Side, Full, Chat, Select(Kind), Close(Kind), PinSummary, Summary, SelectId(String), CloseId(String), Choose }

impl RemotePanel {
    /// A local workspace owns its ordinary tabs. Only its window's Job tabs belong in this file.
    pub(crate) fn repair_for(&mut self, owner: &crate::front::ChatKey) -> bool {
        if owner.computer().is_here() {
            let job = |tab: &Kind| matches!(tab, Kind::Job(_));
            if !self.tabs.iter().all(job) || self.active.as_ref().is_some_and(|tab| !job(tab)) { return false; }
            self.summary_pinned = false;
            self.follow_browser = false;
            self.full = false;
        }
        self.repair();
        true
    }

    /// The layout as it is KEPT (the file, `ComputersView`): its own tabs, never its Computer's
    /// browser pages, which join it when it is shown (`with_browsers`). Whether the panel has
    /// anything to show is not decided here: a full panel of browser pages alone, the chat in
    /// front, is kept as no tab and none in front, and is still open on those pages. That is
    /// decided where the pages are known (`with_browsers`, `reconcile`, a change's reduction).
    pub fn repair(&mut self) {
        if !self.width.is_finite() || self.width <= 0. { self.width = default_width(); }
        // A panel was once born with a Media tab nobody had opened. Where the person never
        // touched the panel (`follow_browser`), that tab is not theirs: the panel is as it
        // starts now. One they did touch keeps its Media, which "×" closes.
        if self.follow_browser && self.tabs == [Kind::Media] {
            self.tabs.clear();
            if self.active == Some(Kind::Media) { self.active = None; }
        }
        let mut seen = std::collections::HashSet::new();
        self.tabs.retain(|tab| !tab.bot_page() && !matches!(tab, Kind::Browser(_)) && seen.insert(tab.key()));
        if self.active.as_ref().is_some_and(|tab| !matches!(tab, Kind::Browser(_)) && !self.tabs.contains(tab)) {
            self.active = self.tabs.first().cloned();
        }
        if self.active.as_ref().is_some_and(Kind::beside) { self.full = false; }
    }

    /// A subagent's tab on a chat this chat started (`<child>@<execution>`) is this chat's only
    /// while the child still descends from it in its Computer's catalog NOW (`descends`). Asked
    /// when it was opened, but a tab is kept and read back from a file, and a child can be let
    /// go («Scollega») with its tab open: one whose child no longer descends is no tab of the
    /// panel as shown, so its lane is never told to the page and nothing follows that chat here.
    /// The tab before it comes in front, as when one closes.
    pub fn without_orphans(self, descends: impl Fn(&str) -> bool) -> Self {
        self.without(|tab| tab.lane().and_then(|lane| lane.split_once('@')).is_some_and(|(child, _)| !descends(child)))
    }

    pub(crate) fn without(mut self, orphan: impl Fn(&Kind) -> bool) -> Self {
        let front_gone = self.active.as_ref().is_some_and(&orphan);
        if !front_gone && !self.tabs.iter().any(&orphan) { return self; }
        if front_gone {
            let at = self.active.as_ref().and_then(|active| self.tabs.iter().position(|tab| tab == active)).unwrap_or(0);
            let (before, after) = self.tabs.split_at(at.min(self.tabs.len()));
            self.active = before.iter().rev().chain(after.iter()).find(|tab| !orphan(tab)).cloned();
        }
        self.tabs.retain(|tab| !orphan(tab));
        self.settle_empty();
        self
    }

    /// With no tab and none in front, nothing is shown: the panel is closed, beside the chat when
    /// one opens, as it started. Only for a panel whose tabs are ALL here, its Computer's browser
    /// pages too (the panel as shown, or a kept one against an authoritative list of them).
    pub(super) fn settle_empty(&mut self) {
        if self.tabs.is_empty() && self.active.is_none() {
            self.open = false;
            self.full = false;
        }
    }

    pub fn selected(&self) -> Option<&Kind> {
        if self.open && self.full { self.active.as_ref() } else { self.active.as_ref().or(self.tabs.first()) }
    }
    pub fn shown(&self) -> bool { self.open && self.selected().is_some() }

    /// Whether a tab of this panel is drawn by `page` (the Subagenti tabs of a chat share one).
    pub fn draws(&self, owner: &crate::front::ChatKey, page: &str) -> bool {
        self.tabs.iter().any(|tab| tab.surface_name(owner).as_deref() == Some(page))
    }

    /// The tab that comes in front when the panel opens: the one in front, else the last real one
    /// (the chat was in front of the full view), else the first; none while it has no tab.
    fn front(&self) -> Option<Kind> {
        crate::tab_engine::front_on_show(self.active.as_ref(), self.last_real.as_ref(), &self.tabs, |_| true, self.tabs.first().cloned())
    }

    fn select(&mut self, tab: Kind) {
        self.open = true;
        if tab.beside() { self.full = false; }
        if !self.tabs.contains(&tab) { self.tabs.push(tab.clone()); }
        // A real tab in front is the one to come back to: nothing more to keep.
        self.last_real = None;
        self.active = Some(tab);
    }

    pub(crate) fn change(&mut self, change: Change) {
        // With no tab there is nothing to open, beside the chat or over it: a tab is chosen first
        // ("+", `Change::Choose`), as a local chat's panel opens on a new tab. No Media is made up.
        if matches!(&change, Change::Select(kind) if kind.bot_page()) { return; }
        if matches!(change, Change::Open | Change::Side | Change::Full) && self.front().is_none() { return; }
        if change != Change::PinSummary { self.follow_browser = false; }
        match change {
            Change::Open => if let Some(tab) = self.front() { self.select(tab) },
            // As a local chat's hide (tab_engine.rs `hide`): the panel goes, beside the chat for
            // when it comes back, the last real tab in front. A paired chat has no virgin tab: "+"
            // offers what may be opened, so nothing is discarded.
            Change::Fold => {
                let (_, front) = crate::tab_engine::hide(&self.tabs, self.active.as_ref(), self.last_real.as_ref(), |_| true, |_| false);
                self.open = false;
                self.full = false;
                if front.is_some() {
                    self.active = front;
                    self.last_real = None;
                }
            }
            Change::Side | Change::Full => {
                let Some(tab) = self.front() else { return };
                self.select(tab);
                self.full = matches!(change, Change::Full) && !self.active.as_ref().is_some_and(Kind::beside);
            }
            Change::Chat => {
                if self.open && self.full {
                    self.last_real = crate::tab_engine::last_real_after(self.active.as_ref(), self.last_real.as_ref(), None, &self.tabs, |_| true);
                    self.active = None;
                }
            }
            Change::Select(tab) => self.select(tab),
            Change::Close(tab) => {
                let Some(i) = self.tabs.iter().position(|t| *t == tab) else { return };
                if self.active.as_ref() == Some(&tab) { self.active = crate::tab_engine::after_close(&self.tabs, i); }
                if self.last_real.as_ref() == Some(&tab) { self.last_real = None; }
                self.tabs.remove(i);
                // The last tab closed: no tab in front, and the panel closed as it started.
                if self.tabs.is_empty() { self.active = None; }
                self.settle_empty();
            }
            Change::PinSummary => self.summary_pinned = !self.summary_pinned,
            Change::Summary | Change::SelectId(_) | Change::CloseId(_) | Change::Choose => unreachable!("resolved before reducing the layout"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::panel::controls::{Caps, Spot, controls};
    use crate::model::{CHAT_TAB, Panel};

    fn key(id: &str) -> crate::front::ChatKey {
        crate::front::ChatKey::new(crate::front::Computer::Paired(crate::front::Pin::new(&"K".repeat(43)).unwrap()), id).unwrap()
    }
    #[test]
    fn bot_pages_have_queries_and_wire_lifetimes_but_no_place_in_a_saved_panel() {
        let owner = crate::front::ChatKey::new(crate::front::Computer::Paired(crate::front::Pin::new(&"K".repeat(43)).unwrap()), "same").unwrap();
        for kind in [Kind::Bot, Kind::BotChat] {
            let page = kind.name(&owner).unwrap();
            let (tab, life) = crate::remote_tab::parse(&format!("{page}#17")).unwrap();
            assert_eq!((&tab.kind, life), (&kind, Some(17)));
            assert_eq!(crate::remote_tab::page_query(&page).unwrap().1, crate::protocol::SurfaceQuery::Tab {conversation:"same".into(),tab:kind.key().into_owned()});
            let mut layout = RemotePanel {tabs:vec![kind.clone(),Kind::Media],active:Some(kind.clone()),..Default::default()};
            layout.repair();
            assert_eq!(layout.tabs, [Kind::Media]);
            assert_eq!(layout.active, Some(Kind::Media));
            layout.change(Change::Select(kind));
            assert_eq!(layout.tabs, [Kind::Media]);
            assert!(!layout.draws(&owner,&page));
        }
    }

    fn lane(id: &str) -> Kind { Kind::agent(id).unwrap() }
    fn said(owner: &crate::front::ChatKey, layout: &RemotePanel) -> Vec<(&'static str, &'static str, &'static str, Change, Spot)> {
        let panel = Panel::remote_view(owner, layout);
        controls(&panel, Caps::native(&panel)).into_iter().map(|c| (c.id, c.glyph, c.label, c.change, c.spot)).collect()
    }
    fn ids(owner: &crate::front::ChatKey, layout: &RemotePanel) -> Vec<&'static str> {
        said(owner, layout).into_iter().map(|(id, ..)| id).collect()
    }

    /// A paired chat's panel starts as a local chat's: no tab, closed, and in its header the
    /// summary's pin and "+" alone. No Media nobody opened, so no full-view button and no count.
    #[test]
    fn a_panel_starts_with_no_tab_and_its_header_offers_a_new_one() {
        let owner = key("same");
        let layout = RemotePanel::default();
        assert_eq!((layout.open, layout.full, layout.tabs.clone(), layout.active.clone()), (false, false, Vec::new(), None));
        assert!(layout.follow_browser && !layout.summary_pinned && layout.width == 474.);
        assert_eq!(layout.selected(), None);
        assert!(!layout.shown());
        let drawn = Panel::remote_view(&owner, &layout);
        assert!(!drawn.open && !drawn.full && drawn.tabs.is_empty() && drawn.active.is_none());
        assert_eq!(said(&owner, &layout).into_iter().map(|(id, glyph, label, change, spot)| (id, glyph, label, change, spot)).collect::<Vec<_>>(), [
            ("hd-activity", "environmentList", "Attiva/disattiva il riepilogo fissato", Change::PinSummary, Spot::Header),
            ("panel-add", "tabsBox", "Nuova scheda", Change::Choose, Spot::Header),
        ]);
        assert!(said(&owner, &layout).iter().all(|(id, glyph, ..)| *glyph != "expandCorners" && *id != "media-view" && *id != "panel-open"));
        // Its saved form says no tab, and reads back as it is.
        let saved = serde_json::to_value(&layout).unwrap();
        assert_eq!(saved, serde_json::json!({"open":false,"full":false,"tabs":[],"active":"chat","summaryPinned":false,"followBrowser":true}));
        let mut restored: RemotePanel = serde_json::from_value(saved).unwrap();
        restored.repair();
        assert_eq!(restored, layout);
    }

    /// With no tab there is nothing to show beside the chat or over it: the shortcuts' changes
    /// open nothing and make up no Media, and they are not the person's choice of a layout.
    #[test]
    fn with_no_tab_opening_the_panel_opens_nothing_and_makes_up_no_media() {
        for change in [Change::Open, Change::Side, Change::Full] {
            let mut layout = RemotePanel::default();
            layout.change(change.clone());
            assert_eq!(layout, RemotePanel::default(), "{change:?}");
        }
        // The summary's pin is no tab either.
        let mut pinned = RemotePanel::default();
        pinned.change(Change::PinSummary);
        assert!(pinned.summary_pinned && pinned.tabs.is_empty() && !pinned.open && pinned.follow_browser);
        // Folding and the chat tab on a panel that shows nothing leave it closed and empty.
        for change in [Change::Fold, Change::Chat, Change::Close(Kind::Media)] {
            let mut layout = RemotePanel::default();
            layout.change(change);
            assert!(!layout.open && !layout.full && layout.tabs.is_empty() && layout.active.is_none());
        }
        // With a tab, they open on it as before.
        let mut layout = RemotePanel::default();
        layout.change(Change::Select(Kind::Media));
        layout.change(Change::Fold);
        layout.change(Change::Full);
        assert!(layout.open && layout.full);
        assert_eq!(layout.selected(), Some(&Kind::Media));
    }

    /// Every tab closes, the only one too, whatever its kind. The last one closed, the panel is
    /// closed, beside the chat, with no tab in front: its header is back to "+".
    #[test]
    fn the_only_tab_closes_and_the_panel_is_as_it_started() {
        let owner = key("same");
        for (kind, label) in [
            (Kind::Media, "Chiudi questa scheda"), (Kind::Agents(None), "Chiudi questa scheda"), (lane("e1"), "Chiudi questa scheda"),
            (Kind::Child("child".into()), "Chiudi questa scheda"), (Kind::Browser("a".repeat(36)), "Chiudi scheda sul mini"),
        ] {
            for full in [false, true] {
                let mut layout = RemotePanel::default();
                layout.change(Change::Select(kind.clone()));
                if full { layout.change(Change::Full); }
                assert_eq!(layout.tabs, [kind.clone()]);
                let close = said(&owner, &layout).into_iter().find(|(id, ..)| *id == "tab-close").unwrap_or_else(|| panic!("{kind:?} full {full}"));
                assert_eq!((close.1, close.2, close.3.clone(), close.4), ("close", label, Change::CloseId(kind.name(&owner).unwrap()), Spot::Tabs));
                // Pressed, the one door resolves the tab's name to the tab it closes (`apply_panel_op`).
                layout.change(Change::Close(kind.clone()));
                assert_eq!((layout.open, layout.full, layout.tabs.clone(), layout.active.clone()), (false, false, Vec::new(), None), "{kind:?} full {full}");
                assert_eq!(said(&owner, &layout).into_iter().map(|(id, glyph, _, change, spot)| (id, glyph, change, spot)).collect::<Vec<_>>(),
                    [("hd-activity", "environmentList", Change::PinSummary, Spot::Header), ("panel-add", "tabsBox", Change::Choose, Spot::Header)]);
            }
        }
        // The last tab closed from the Panoramica while the chat is over the full panel.
        let mut layout = RemotePanel::default();
        layout.change(Change::Select(Kind::Media));
        layout.change(Change::Full);
        layout.change(Change::Chat);
        assert_eq!(layout.active, None);
        layout.change(Change::Close(Kind::Media));
        assert_eq!((layout.open, layout.full, layout.tabs.is_empty(), layout.active.clone()), (false, false, true, None));
        // One of two closed: the other comes in front and the panel stays as it is.
        let mut layout = RemotePanel::default();
        layout.change(Change::Select(Kind::Media));
        layout.change(Change::Select(Kind::Agents(None)));
        layout.change(Change::Full);
        layout.change(Change::Close(Kind::Agents(None)));
        assert!(layout.open && layout.full);
        assert_eq!((layout.tabs.clone(), layout.active.clone()), (vec![Kind::Media], Some(Kind::Media)));
    }

    /// Three subagents are three tabs beside the list's, each its own (named, in the strip,
    /// closed alone), opened once however often asked, and saved and read back by its lane.
    #[test]
    fn each_subagent_has_a_tab_of_its_own_beside_the_list() {
        let owner = key("parent");
        let (list, one, two, nested) = (Kind::Agents(None), lane("e1"), lane("e2"), lane("child-b@e9"));
        let mut layout = RemotePanel::default();
        for tab in [&list, &one, &two, &one, &nested, &list, &two] {
            layout.change(Change::Select(tab.clone()));
            assert_eq!(layout.selected(), Some(tab));
            assert!(layout.open);
        }
        assert_eq!(layout.tabs, [list.clone(), one.clone(), two.clone(), nested.clone()]);
        assert_eq!(layout.active, Some(two.clone()));
        let drawn = Panel::remote_view(&owner, &layout);
        let pin = "K".repeat(43);
        assert_eq!(drawn.tabs.iter().map(|t| t.id.clone()).collect::<Vec<_>>(), [
            format!("tab@{pin}/parent/agents"), format!("tab@{pin}/parent/agents/e1"),
            format!("tab@{pin}/parent/agents/e2"), format!("tab@{pin}/parent/agents/child-b@e9"),
        ]);
        assert!(drawn.tabs.iter().all(|t| t.kind == cadrega_core_client::TabKind::Agents && t.title == "Subagenti"));
        assert_eq!(drawn.tabs.iter().map(|t| t.agents.as_ref().map(|a| a.execution_id.clone())).collect::<Vec<_>>(),
            [None, Some("e1".into()), Some("e2".into()), Some("child-b@e9".into())]);
        assert_eq!(drawn.active, two.name(&owner));
        // One page draws them all, the list's: its name is the helper's registry's.
        for tab in [&list, &one, &two, &nested] {
            assert_eq!(tab.surface_name(&owner), Some(format!("tab@{pin}/parent/agents")));
            assert_eq!(serde_json::to_value(tab.query(&owner)).unwrap(), serde_json::json!({"surface":"tab","tab":"agents","conversation":"parent"}));
            assert!(layout.draws(&owner, &format!("tab@{pin}/parent/agents")));
        }
        assert!(!layout.draws(&owner, &format!("tab@{pin}/parent/media")));
        assert!(!layout.draws(&owner, &format!("tab@{pin}/parent/agents/e1")));
        // The tab in front closes; "×" is its own, and the one before it comes in front.
        assert_eq!(said(&owner, &layout).into_iter().find(|(id, ..)| *id == "tab-close").map(|c| c.3), Some(Change::CloseId(two.name(&owner).unwrap())));
        layout.change(Change::Close(two.clone()));
        assert_eq!((layout.tabs.clone(), layout.active.clone()), (vec![list.clone(), one.clone(), nested.clone()], Some(one.clone())));
        // One not in front closes and the one in front stays.
        layout.change(Change::Close(nested.clone()));
        assert_eq!((layout.tabs.clone(), layout.active.clone()), (vec![list.clone(), one.clone()], Some(one.clone())));
        // Saved by their lanes, read back the same, and the page is still drawn while one is left.
        let saved = serde_json::to_value(&layout).unwrap();
        assert_eq!(saved, serde_json::json!({"open":true,"full":false,"tabs":["agents","agents/e1"],"active":"agents/e1","summaryPinned":false}));
        let mut restored: RemotePanel = serde_json::from_value(saved).unwrap();
        restored.repair();
        assert_eq!(restored, layout);
        layout.change(Change::Close(list.clone()));
        assert!(layout.draws(&owner, &format!("tab@{pin}/parent/agents")));
        layout.change(Change::Close(one.clone()));
        assert!(!layout.draws(&owner, &format!("tab@{pin}/parent/agents")));
        assert_eq!((layout.open, layout.full, layout.tabs.is_empty(), layout.active.clone()), (false, false, true, None));
    }

    /// What older builds saved still reads: the one Subagenti tab as the list's, a panel born
    /// with a Media nobody opened as an empty one, a Media the person kept as theirs.
    #[test]
    fn layouts_saved_before_read_and_repair_without_a_made_up_media() {
        let read = |value: serde_json::Value| { let mut layout: RemotePanel = serde_json::from_value(value).unwrap(); layout.repair(); layout };
        // "agents" was the only Subagenti tab: it is the list's now. A lane was never saved.
        let agents = read(serde_json::json!({"open":true,"full":false,"tabs":["media","agents"],"active":"agents","summaryPinned":true}));
        assert_eq!((agents.tabs.clone(), agents.active.clone(), agents.open, agents.summary_pinned), (vec![Kind::Media, Kind::Agents(None)], Some(Kind::Agents(None)), true, true));
        let only = read(serde_json::json!({"open":false,"full":false,"tabs":["agents"],"active":"agents","summaryPinned":false}));
        assert_eq!((only.tabs.clone(), only.active.clone()), (vec![Kind::Agents(None)], Some(Kind::Agents(None))));
        // The person folded, opened or chose it (no `followBrowser`): their Media stays, and closes with "×".
        let kept = read(serde_json::json!({"open":false,"full":true,"tabs":["media"],"active":"media","summaryPinned":false}));
        assert_eq!((kept.tabs.clone(), kept.active.clone(), kept.open, kept.full), (vec![Kind::Media], Some(Kind::Media), false, true));
        assert_eq!(ids(&key("same"), &kept), ["hd-activity", "media-view", "panel-open"]);
        // Never touched (only its summary pinned, or its agent's first page come forward): the
        // Media it was born with was nobody's, and the panel is as it starts now.
        let untouched = read(serde_json::json!({"open":false,"full":false,"tabs":["media"],"active":"media","summaryPinned":true,"followBrowser":true}));
        assert_eq!(untouched, RemotePanel { summary_pinned: true, ..RemotePanel::default() });
        assert_eq!(ids(&key("same"), &untouched), ["hd-activity", "panel-add"]);
        let page = Kind::Browser("a".repeat(36));
        let followed = read(serde_json::json!({"open":true,"full":false,"tabs":["media"],"active":format!("browser/{}", "a".repeat(36)),"summaryPinned":false,"followBrowser":true}));
        assert_eq!((followed.tabs.is_empty(), followed.active.clone(), followed.open), (true, Some(page), true));
        // No tab of its own, the chat in front, open at full window: kept as it is, because the
        // file never holds its Computer's browser pages and the panel may be open on those.
        // Shown with no page (`with_browsers`), nothing is left and it is closed, beside the chat.
        let nothing = read(serde_json::json!({"open":true,"full":true,"tabs":[],"active":"chat","summaryPinned":false}));
        assert!(nothing.open && nothing.full && nothing.tabs.is_empty() && nothing.active.is_none());
        let shown = nothing.with_browsers(&[]);
        assert!(!shown.open && !shown.full && shown.tabs.is_empty() && shown.active.is_none());
        // A key no tab can have refuses the layout whole, as before (computers_view.rs skips it).
        for tabs in [serde_json::json!(["agents/"]), serde_json::json!(["agents/a/b"]), serde_json::json!(["agents/a#1"]), serde_json::json!(["unknown"])] {
            assert!(serde_json::from_value::<RemotePanel>(serde_json::json!({"tabs":tabs})).is_err());
        }
    }

    /// A subagent's tab of a chat the mother started is hers while that chat still descends from
    /// her: one let go is no tab of the panel as shown, whichever tab it was and however it got
    /// there (opened, or read back from a file), and the panel settles as if it had been closed.
    #[test]
    fn a_tab_on_a_lane_of_a_chat_no_longer_started_by_this_one_is_not_shown() {
        let (list, own, of_child, of_other) = (Kind::Agents(None), lane("e1"), lane("child@e9"), lane("other@e2"));
        let panel = |tabs: &[&Kind], active: Option<&Kind>, full: bool| RemotePanel { open: true, full, tabs: tabs.iter().map(|t| (*t).clone()).collect(), active: active.cloned(), follow_browser: false, ..RemotePanel::default() };
        let hers = |child: &str| child == "child";
        // While they descend, nothing changes; the question is asked of nested lanes only.
        let all = panel(&[&list, &own, &of_child, &Kind::Media, &Kind::Child("gone".into())], Some(&of_child), false);
        assert_eq!(all.clone().without_orphans(hers), all);
        let asked = std::cell::RefCell::new(Vec::new());
        let _ = all.clone().without_orphans(|child| { asked.borrow_mut().push(child.to_string()); true });
        assert!(!asked.borrow().is_empty() && asked.borrow().iter().all(|child| child == "child"), "{:?}", asked.borrow());
        // Let go while in front: the tab before it comes in front; the others stay where they were.
        let front = panel(&[&list, &own, &of_other, &Kind::Media], Some(&of_other), true).without_orphans(hers);
        assert_eq!((front.tabs.clone(), front.active.clone(), front.open, front.full), (vec![list.clone(), own.clone(), Kind::Media], Some(own.clone()), true, true));
        // The first tab: the next one. Not in front: the one in front stays.
        let first = panel(&[&of_other, &own], Some(&of_other), false).without_orphans(hers);
        assert_eq!((first.tabs.clone(), first.active.clone()), (vec![own.clone()], Some(own.clone())));
        let behind = panel(&[&of_other, &own, &of_child], Some(&of_child), false).without_orphans(hers);
        assert_eq!((behind.tabs.clone(), behind.active.clone()), (vec![own.clone(), of_child.clone()], Some(of_child.clone())));
        // With the chat in front over the full panel, the chat stays in front.
        let chat = panel(&[&of_other, &own], None, true).without_orphans(hers);
        assert_eq!((chat.tabs.clone(), chat.active.clone(), chat.open, chat.full), (vec![own.clone()], None, true, true));
        // The only tab: nothing is left to show, and the panel is closed beside the chat.
        for full in [false, true] {
            let only = panel(&[&of_other], Some(&of_other), full).without_orphans(hers);
            assert_eq!((only.tabs.is_empty(), only.active.clone(), only.open, only.full), (true, None, false, false));
        }
        // No catalog at all (its Computer not listed): no nested lane is anyone's.
        let none = panel(&[&list, &of_child, &of_other], Some(&of_child), false).without_orphans(|_| false);
        assert_eq!((none.tabs.clone(), none.active.clone()), (vec![list.clone()], Some(list.clone())));
        // As read back from a file after the child was let go.
        let mut saved: RemotePanel = serde_json::from_value(serde_json::json!({"open":true,"full":true,"tabs":["agents","agents/other@e2"],"active":"agents/other@e2","summaryPinned":false})).unwrap();
        saved.repair();
        assert_eq!(saved.active, Some(of_other.clone()), "the file keeps what was written");
        let shown = saved.with_browsers(&[]).without_orphans(hers);
        assert_eq!((shown.tabs.clone(), shown.active.clone()), (vec![list.clone()], Some(list)));
    }

    #[test]
    fn tabs_share_their_owner_and_keep_only_local_window_facts() {
        let mut panel = RemotePanel::default();
        panel.change(Change::Select(Kind::Media));
        panel.change(Change::Select(lane("run-one")));
        panel.change(Change::PinSummary);
        let child = Kind::Child("child-b".into());
        panel.change(Change::Select(child.clone()));
        panel.change(Change::Select(child.clone()));
        assert_eq!(panel.tabs, [Kind::Media, lane("run-one"), child.clone()]);
        let owner = key("parent");
        let drawn = Panel::remote_view(&owner, &panel);
        let child_tab = child.name(&owner).unwrap();
        assert_eq!(drawn.full_chat(owner.id()), crate::model::ChatPlace::Side { conversation: "child-b", tab: &child_tab });
        let saved = serde_json::to_value(&panel).unwrap();
        assert_eq!(saved, serde_json::json!({"open":true,"full":false,"active":"chat/child-b",
            "tabs":["media","agents/run-one","chat/child-b"],"summaryPinned":true}));
        let mut restored: RemotePanel = serde_json::from_value(saved).unwrap();
        restored.change(Change::Fold);
        assert!(!restored.shown());
        restored.change(Change::Open);
        assert_eq!(restored.selected(),Some(&child));
        restored.change(Change::Close(child));
        assert_eq!(restored.selected(),Some(&lane("run-one")));
        assert!(restored.summary_pinned);
    }

    #[test]
    fn one_width_for_all_kinds_is_private_to_this_chat_on_this_computer() {
        use crate::computers_view::{ComputersView, Present};
        use crate::front::{ChatKey, Computer, Pin};
        let key = |s: &str| ChatKey::new(Computer::Paired(Pin::new(&s.repeat(43)).unwrap()), "same").unwrap();
        let (studio, other) = (key("A"), key("B"));
        let mut view = ComputersView::default();
        let mut layout = RemotePanel { width: 657.5, ..Default::default() };
        for kind in [Kind::Media, Kind::Agents(None), lane("e1"), Kind::Child("child".into()), Kind::Browser("a".repeat(36))] {
            layout.change(Change::Select(kind));
            assert_eq!(Panel::remote_view(&studio, &layout).width, 657.5);
        }
        layout.change(Change::Full);
        layout.change(Change::Fold);
        view.apply(&Present::Panel(studio.clone(),layout));
        let pins = [studio.computer().pin().unwrap().clone(), other.computer().pin().unwrap().clone()];
        let restored = ComputersView::read(&view.written(&pins));
        let studio = restored.panel(&studio).unwrap();
        assert_eq!(studio.width, 657.5);
        // Folded as a local chat's hide leaves it: beside the chat for when it shows again.
        assert!(!studio.open && !studio.full);
        assert!(studio.tabs.iter().all(|t| !matches!(t, Kind::Browser(_))));
        assert_eq!(studio.tabs, [Kind::Media, Kind::Agents(None), lane("e1"), Kind::Child("child".into())]);
        assert_eq!(restored.panel(&other).unwrap_or_default().width, 474.);
    }

    /// The controls a local chat has, in the places it has them: no Media or Subagenti button
    /// beside the strip (they are "+"'s), the close in the tab in front, the summary's switch only
    /// at full window.
    #[test]
    fn a_remote_panel_has_the_local_panels_controls_in_their_places() {
        let key = key("same");
        let spots = |layout: &RemotePanel| said(&key, layout).into_iter().map(|(id, _, _, _, spot)| (id, spot)).collect::<Vec<_>>();
        let mut layout = RemotePanel::default();
        assert_eq!(spots(&layout), [("hd-activity", Spot::Header), ("panel-add", Spot::Header)]);
        layout.change(Change::Select(Kind::Media));
        // Beside the chat, its one tab closes like any other.
        assert_eq!(ids(&key, &layout), ["hd-activity", "tab-close", "panel-add", "media-view", "media-fold"]);
        layout.change(Change::Fold);
        assert_eq!(spots(&layout), [("hd-activity", Spot::Header), ("media-view", Spot::Header), ("panel-open", Spot::Header)]);
        assert_eq!(said(&key, &layout)[2].3, Change::Open);
        layout.change(Change::Open);
        let page = Kind::Browser("a".repeat(36));
        layout.change(Change::Select(page.clone()));
        let side = said(&key, &layout);
        assert_eq!(side.iter().map(|(id, ..)| *id).collect::<Vec<_>>(), ["hd-activity", "tab-close", "panel-add", "media-view", "media-fold"]);
        assert_eq!((side[1].2, &side[1].3, side[1].4), ("Chiudi scheda sul mini", &Change::CloseId(page.name(&key).unwrap()), Spot::Tabs));
        layout.change(Change::Full);
        // The full view: the chat's tab and the arrow back fixed at the left, the Riepilogo then
        // «Esci» at the right, nothing after it.
        assert_eq!(spots(&layout), [("media-chat", Spot::Lead), ("media-view", Spot::Lead), ("tab-close", Spot::Tabs), ("panel-add", Spot::Tabs), ("tools-env", Spot::End), ("media-fold", Spot::End)]);
        assert_eq!((said(&key, &layout)[1].1, said(&key, &layout)[1].3.clone()), ("chevronRight", Change::Side));
        assert_eq!(said(&key, &layout)[4].3, Change::Summary);
        assert_eq!((said(&key, &layout)[5].1, said(&key, &layout)[5].3.clone()), ("collapseCorners", Change::Fold));
        layout.change(Change::Chat);
        // The chat in front of the full view: its Riepilogo is the strip's pin, as a local chat's.
        assert_eq!(ids(&key, &layout), ["media-chat", "media-view", "panel-add", "tools-env", "media-fold"]);
        assert_eq!((said(&key, &layout)[3].3.clone(), said(&key, &layout)[3].4), (Change::PinSummary, Spot::End));
        layout.change(Change::Select(Kind::Child("child".into())));
        assert_eq!(ids(&key, &layout), ["hd-activity", "tab-close", "panel-add", "media-fold"]);
        layout.change(Change::Fold);
        assert_eq!(ids(&key, &layout), ["hd-activity", "panel-open"]);
    }

    #[test]
    fn one_view_uses_the_default_local_width_in_every_layout() {
        let key = key("same");
        let page = Kind::Media.name(&key).unwrap();
        let first = Panel::remote_view(&key, &RemotePanel::default());
        assert!(!first.open);
        assert!(first.tabs.is_empty());
        let mut layout = RemotePanel::default();
        layout.change(Change::Select(Kind::Media));
        layout.change(Change::Fold);
        for (change, open, full, chat) in [
            (Change::Open,true,false,false),
            (Change::Full,true,true,false), (Change::Chat,true,true,true),
            (Change::Open,true,true,false), (Change::Fold,false,false,false),
            (Change::Open,true,false,false), (Change::Side,true,false,false),
        ] {
            layout.change(change);
            let panel = Panel::remote_view(&key, &layout);
            assert_eq!(panel.width, 474.);
            assert_eq!((panel.open,panel.full),(open,full));
            assert_eq!(panel.active.as_deref(),Some(if chat { CHAT_TAB } else { &page }));
            assert_eq!(panel.tabs.len(),1);
        }
    }

    /// The same rules as a local chat's panel (workspace-state.ts, held in
    /// packages/contracts/src/workspace-virgin.test.ts, scenario for scenario): split from the
    /// full view keeps the last real tab with the chat in front; a fold brings it back for when
    /// the panel opens again; the tab in front closed gives its place to the one before; the
    /// last one closed gives the chat back. A paired chat has no virgin tab ("+" offers what may
    /// be opened), so a fold discards nothing.
    #[test]
    fn a_paired_panel_follows_the_local_tab_rules() {
        let child = Kind::Child("child".into());
        let tabs = |layout: &RemotePanel| layout.tabs.clone();
        let base = || {
            let mut layout = RemotePanel::default();
            for kind in [Kind::Media, Kind::Agents(None), lane("e1")] { layout.change(Change::Select(kind)); }
            layout.change(Change::Select(Kind::Media));
            layout
        };
        // Split from the full view with the chat in front: the last real tab, not the first.
        let mut layout = base();
        layout.change(Change::Select(Kind::Agents(None)));
        layout.change(Change::Full);
        layout.change(Change::Chat);
        assert_eq!((layout.active.clone(), layout.last_real.clone()), (None, Some(Kind::Agents(None))));
        let mut side = layout.clone();
        side.change(Change::Side);
        assert_eq!((side.open, side.full, side.active.clone(), side.last_real.clone()), (true, false, Some(Kind::Agents(None)), None));
        // A fold, then the panel opened again: the same, beside the chat, every tab kept.
        let mut folded = layout.clone();
        folded.change(Change::Fold);
        assert_eq!((folded.open, folded.full, folded.active.clone()), (false, false, Some(Kind::Agents(None))));
        assert_eq!(tabs(&folded), tabs(&layout));
        folded.change(Change::Open);
        assert_eq!((folded.open, folded.full, folded.active.clone()), (true, false, Some(Kind::Agents(None))));
        // The last real tab closed while the chat is in front: it is not brought back.
        let mut closed = layout.clone();
        closed.change(Change::Close(Kind::Agents(None)));
        assert_eq!(closed.last_real, None);
        closed.change(Change::Side);
        assert_eq!(closed.active, Some(Kind::Media));
        // The tab in front closed: the one before it; the last one closed: the chat, panel closed.
        let mut layout = base();
        layout.change(Change::Select(lane("e1")));
        layout.change(Change::Close(lane("e1")));
        assert_eq!(layout.active, Some(Kind::Agents(None)));
        for kind in [Kind::Agents(None), Kind::Media] { layout.change(Change::Close(kind)); }
        assert_eq!((layout.open, layout.active.clone(), layout.tabs.len()), (false, None, 0));
        // A side chat beside: still a real tab to come back to.
        let mut layout = base();
        layout.change(Change::Select(child.clone()));
        layout.change(Change::Fold);
        layout.change(Change::Open);
        assert_eq!(layout.active, Some(child));
    }

    /// `lastReal` in `computers-view.json`: written only while the chat is in front, read back as
    /// it was; absent from files written before it, and a tab this build does not know is none.
    #[test]
    fn the_last_real_tab_is_kept_in_the_file_only_while_it_means_something() {
        let mut layout = RemotePanel::default();
        layout.change(Change::Select(Kind::Media));
        assert!(serde_json::to_value(&layout).unwrap().get("lastReal").is_none());
        layout.change(Change::Full);
        layout.change(Change::Chat);
        let saved = serde_json::to_value(&layout).unwrap();
        assert_eq!(saved["lastReal"], serde_json::json!("media"));
        let back: RemotePanel = serde_json::from_value(saved.clone()).unwrap();
        assert_eq!(back.last_real, Some(Kind::Media));
        let mut unknown = saved;
        unknown["lastReal"] = serde_json::json!("a-tab-of-a-newer-build");
        assert_eq!(serde_json::from_value::<RemotePanel>(unknown).unwrap().last_real, None);
    }

    /// Over the whole window its way out is Cadrega's words, as a local chat's: «Esci» hides the
    /// tabs (under the name the scenes fold by), the arrow after the chat's tab goes back beside it.
    #[test]
    fn the_full_view_s_way_out_is_said_as_a_local_chat_s() {
        let key = key("same");
        let mut layout = RemotePanel::default();
        layout.change(Change::Select(Kind::Media));
        layout.change(Change::Full);
        let out = said(&key, &layout).into_iter().find(|(id, ..)| *id == "media-fold").unwrap();
        assert_eq!((out.1, out.2, out.3.clone(), out.4), ("collapseCorners", "Esci dalla visualizzazione completa", Change::Fold, Spot::End));
        let back = said(&key, &layout).into_iter().find(|(id, ..)| *id == "media-view").unwrap();
        assert_eq!((back.1, back.2, back.3.clone(), back.4), ("chevronRight", "Ripristina la visualizzazione affiancata", Change::Side, Spot::Lead));
        // Pressed, each does what it says.
        let mut side = layout.clone();
        side.change(back.3);
        assert!(side.open && !side.full);
        let mut folded = layout.clone();
        folded.change(out.3);
        assert!(!folded.open && !folded.full && folded.tabs == [Kind::Media]);
    }
}
