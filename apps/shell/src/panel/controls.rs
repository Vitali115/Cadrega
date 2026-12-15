//! The panel's controls, one list for every owner of a panel: a chat of this Mac's, a paired
//! Computer's chat, this Mac's chat whose panel holds Job tabs. Which controls are drawn and
//! where (`Spot`), what each says (its glyph, its words, its keys) and what it does (`Change`,
//! applied through `Shell::panel_press` and `Shell::apply_panel_op`, the one door) follow the
//! panel and what its owner can do (`Caps`), never which Computer owns it: equal capabilities
//! draw equal controls. Only the names the scenes and VoiceOver find each control by follow the
//! owner (`Names`), as they always have (scripts/connect, scripts/collaudo).
use crate::model::{CHAT_TAB, Panel};
use crate::remote_tab::{Change, Kind, parse};

/// Where a control is drawn, as a local chat's are: the chat's header while the panel is folded
/// or beside it (header.rs), the strip's tabs and its right end while it is open (panel/strip.rs).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Spot {
    /// The chat's header, at its right: the summary's pin; folded, the full view and the tabs' box.
    Header,
    /// The full view's fixed left zone, never scrolled: the chat's own tab and, beside it, the
    /// way back beside the chat (panel/strip.rs `lead`).
    Lead,
    /// Among the strip's scrolling tabs: the "×" of the tab in front, "+" after the last.
    Tabs,
    /// The strip's right end: the summary's switch at full window (the chat in front or a tab),
    /// the full view or the way out of it, the tabs hidden.
    End,
}

/// What a control is, whoever owns the panel.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum Act {
    /// The header's summary pin.
    Pin,
    /// The header's full view (folded, with tabs).
    Full,
    /// The header's tabs' box: their count (beside the chat) or "+" (a new one).
    Tabs,
    /// The chat's own tab, fixed at the full view's left.
    Chat,
    /// The "×" of the tab in front.
    Close,
    /// The strip's "+".
    Add,
    /// The summary's switch at the strip's end.
    Summary,
    /// The full view at the strip's end beside the chat; at full view, the way back beside the
    /// chat, the arrow after the chat's tab.
    View,
    /// «Nascondi schede» at the strip's end beside the chat; at full view, the way out of it
    /// («Esci dalla visualizzazione completa»), which hides the tabs.
    Fold,
}

/// The names the scenes and VoiceOver find the controls by: this Mac's workspace's
/// (`hd-tabs`, `tools-view`, `tools-split`, `tab-add`) or a Computer panel's (`panel-open`,
/// `media-view`, `media-fold`, `panel-add`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Names {
    Local,
    Native,
}

/// What an owner's panel can do beyond the panel itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Caps {
    /// The chat has a summary (not a Bot's, not the new chat's page).
    pub summary: bool,
    /// The tab in front only stands beside the chat (a paired chat's child chat): no full view.
    pub beside: bool,
    pub names: Names,
}

impl Caps {
    /// A Computer panel's (remote_tab/): a paired chat's, or this Mac's chat with Job tabs.
    pub(crate) fn native(panel: &Panel) -> Caps {
        let beside = panel.active.as_deref().and_then(parse).is_some_and(|(tab, _)| tab.kind.beside());
        Caps { summary: true, beside, names: Names::Native }
    }
    /// This Mac's workspace's: `summary`, a chat's that is not a Bot's.
    pub(crate) fn local(summary: bool) -> Caps {
        Caps { summary, beside: false, names: Names::Local }
    }
}

/// One control: what it is, the name it is found by, its glyph, words and keys, what it does.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Control {
    pub act: Act,
    pub id: &'static str,
    pub glyph: &'static str,
    pub label: &'static str,
    pub keys: Option<&'static str>,
    pub change: Change,
    pub spot: Spot,
}

#[cfg(test)]
pub(crate) const PIN_LABEL: &str = "Attiva/disattiva il riepilogo fissato";
pub(crate) fn pin_tab_label() -> &'static str { cadrega_i18n::t("shell.panel.togglePinnedSummary") }
pub(crate) fn full_tab_label() -> &'static str { cadrega_i18n::t("shell.panel.switchToFullView") }
pub(crate) fn side_tab_label() -> &'static str { cadrega_i18n::t("shell.panel.switchToSideBySide") }
/// The arrow after the chat's tab at full view: back beside the chat.
#[cfg(test)]
pub(crate) const RESTORE_LABEL: &str = "Ripristina la visualizzazione affiancata";
pub(crate) fn restore_tab_label() -> &'static str { cadrega_i18n::t("shell.panel.restoreSideBySideView") }
/// The chat's own tab at full view.
pub(crate) fn chat_tab_label() -> &'static str { cadrega_i18n::t("shell.panel.showChat") }
pub(crate) fn new_tab_label() -> &'static str { cadrega_i18n::t("shell.panel.newTab") }
#[cfg(test)]
pub(crate) const HIDE_LABEL: &str = "Nascondi schede";
pub(crate) fn hide_tab_label() -> &'static str { cadrega_i18n::t("shell.panel.hideTabs") }
#[cfg(test)]
pub(crate) const SUMMARY_LABEL: &str = "Attiva/disattiva il riepilogo";
pub(crate) fn summary_tab_label() -> &'static str { cadrega_i18n::t("shell.panel.toggleSummary") }
pub(crate) fn close_tab_label() -> &'static str { cadrega_i18n::t("shell.panel.closeThisTab") }
/// A Computer's browser page closes there, not only here.
pub(crate) fn close_there_tab_label() -> &'static str { cadrega_i18n::t("shell.panel.closeTabOnMini") }

impl Act {
    /// The name the control is found by.
    pub(crate) fn id(self, names: Names) -> &'static str {
        use Names::*;
        match (self, names) {
            (Act::Pin, _) => "hd-activity",
            (Act::Full, Local) => "hd-full",
            (Act::Full, Native) => "media-view",
            (Act::Tabs, Local) => "hd-tabs",
            (Act::Tabs, Native) => "panel-open",
            (Act::Chat, Local) => "strip-tab:chat",
            (Act::Chat, Native) => "media-chat",
            (Act::Close, _) => "tab-close",
            (Act::Add, Local) => "tab-add",
            (Act::Add, Native) => "panel-add",
            (Act::Summary, _) => "tools-env",
            (Act::View, Local) => "tools-view",
            (Act::View, Native) => "media-view",
            (Act::Fold, Local) => "tools-split",
            (Act::Fold, Native) => "media-fold",
        }
    }
}

/// The words of the "×" on a tab: a Computer's browser page closes there.
pub(crate) fn close_label(tab: &str) -> &'static str {
    if parse(tab).is_some_and(|(t, _)| matches!(t.kind, Kind::Browser(_))) { close_there_tab_label() } else { close_tab_label() }
}

/// The controls of `panel`, as its owner (`caps`) has them.
pub(crate) fn controls(panel: &Panel, caps: Caps) -> Vec<Control> {
    let mut out = Vec::new();
    let names = caps.names;
    let mut push = |act: Act, glyph: &'static str, label: &'static str, keys: Option<&'static str>, change: Change, spot: Spot| {
        // With no tab the tabs' box is "+": a Computer panel's has the strip's "+" name for it.
        let id = if act == Act::Tabs && change == Change::Choose && names == Names::Native { "panel-add" } else { act.id(names) };
        out.push(Control { act, id, glyph, label, keys, change, spot });
    };
    let selected = panel.active.as_deref().filter(|id| *id != CHAT_TAB);
    let count = crate::header::tab_count(panel);
    if caps.summary && (!panel.open || !panel.full) {
        push(Act::Pin, "environmentList", pin_tab_label(), None, Change::PinSummary, Spot::Header);
    }
    if !panel.open {
        // The full view while there are tabs worth counting, then the tabs' box, which shows them
        // beside the chat; with none, its "+" opens one (what may be opened, on a Computer).
        if count.is_some() && !caps.beside {
            push(Act::Full, "expandCorners", full_tab_label(), Some("⇧⌘F"), Change::Full, Spot::Header);
        }
        let (glyph, label, change) = match (count, panel.tabs.is_empty()) {
            (_, true) => ("tabsBox", new_tab_label(), Change::Choose),
            (None, false) => ("tabsBox", new_tab_label(), Change::Open),
            (Some(_), false) => ("tabsBoxEmpty", side_tab_label(), Change::Open),
        };
        push(Act::Tabs, glyph, label, Some("⇧⌘B"), change, Spot::Header);
        return out;
    }
    // The full view's fixed left zone: the chat's own tab, then the arrow back beside the chat
    // (none over a tab that only stands beside it).
    if panel.full {
        push(Act::Chat, "chatBubble", chat_tab_label(), None, Change::Chat, Spot::Lead);
        if !caps.beside {
            push(Act::View, "chevronRight", restore_tab_label(), Some("⇧⌘F"), Change::Side, Spot::Lead);
        }
    }
    // Every tab closes, the only one too: the panel then closes and its header is back to "+".
    if let Some(tab) = selected {
        push(Act::Close, "close", close_label(tab), None, Change::CloseId(tab.to_string()), Spot::Tabs);
    }
    push(Act::Add, "plus", new_tab_label(), None, Change::Choose, Spot::Tabs);
    if panel.full {
        // Where the strip covers the chat's header, its Riepilogo is the strip's, just left of the
        // way out: the chat's pin with the chat in front, the switch for that chat with a tab.
        if caps.summary {
            match selected {
                None => push(Act::Summary, "environmentList", pin_tab_label(), None, Change::PinSummary, Spot::End),
                Some(_) => push(Act::Summary, "environmentList", summary_tab_label(), None, Change::Summary, Spot::End),
            }
        }
        // One way out, its whole label: the tabs hidden (tab_engine.rs `hide`), the chat alone.
        push(Act::Fold, "collapseCorners", crate::panel::strip::exit_label(), None, Change::Fold, Spot::End);
        return out;
    }
    if !caps.beside {
        push(Act::View, "expandCorners", full_tab_label(), Some("⇧⌘F"), Change::Full, Spot::End);
    }
    // «Nascondi schede»: the panel goes, beside the chat for when it comes back (tab_engine.rs).
    push(Act::Fold, "panelSplit", hide_tab_label(), Some("⇧⌘B"), Change::Fold, Spot::End);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote_tab::RemotePanel;
    use cadrega_core_client::{TabKind, WorkspaceTab};

    fn owner() -> crate::front::ChatKey {
        crate::front::ChatKey::new(crate::front::Computer::Paired(crate::front::Pin::new(&"K".repeat(43)).unwrap()), "same").unwrap()
    }
    fn local_tab(id: &str, kind: TabKind) -> WorkspaceTab {
        serde_json::from_value(serde_json::json!({ "id": id, "title": id, "type": kind, "owner": "c" })).unwrap()
    }
    /// A local panel of the same shape as a paired one: as many tabs, the same one in front.
    fn local_like(remote: &Panel) -> Panel {
        let tabs = remote.tabs.iter().enumerate().map(|(i, _)| local_tab(&format!("t{i}"), TabKind::Media)).collect::<Vec<_>>();
        let active = remote.active.as_deref().map(|a| if a == CHAT_TAB { CHAT_TAB.to_string() } else { format!("t{}", remote.tabs.iter().position(|t| t.id == a).unwrap()) });
        let mut panel = Panel::default();
        (panel.open, panel.full, panel.width, panel.active, panel.tabs) = (remote.open, remote.full, remote.width, active, tabs);
        panel
    }
    /// What a control is and does, its names aside.
    fn semantic(controls: &[Control], close: &str) -> Vec<(Act, &'static str, &'static str, Option<&'static str>, Change, Spot)> {
        controls
            .iter()
            .map(|c| {
                let change = match &c.change { Change::CloseId(_) => Change::CloseId(close.into()), other => other.clone() };
                (c.act, c.glyph, c.label, c.keys, change, c.spot)
            })
            .collect()
    }

    /// The same panel, owned here or by a paired Computer, has the same controls: the same
    /// glyphs, words, keys, places and changes, in the same order. Only their names differ.
    #[test]
    fn a_local_and_a_paired_panel_of_one_shape_have_the_same_controls() {
        let key = owner();
        let layouts = [
            RemotePanel::default(),
            RemotePanel { tabs: vec![Kind::Media], active: Some(Kind::Media), ..Default::default() },
            RemotePanel { open: true, tabs: vec![Kind::Media, Kind::Agents(None)], active: Some(Kind::Agents(None)), ..Default::default() },
            RemotePanel { open: true, full: true, tabs: vec![Kind::Media, Kind::Agents(None)], active: Some(Kind::Media), ..Default::default() },
            RemotePanel { open: true, full: true, tabs: vec![Kind::Media], active: None, ..Default::default() },
        ];
        for layout in layouts {
            let remote = Panel::remote_view(&key, &layout);
            let local = local_like(&remote);
            let (paired, here) = (controls(&remote, Caps::native(&remote)), controls(&local, Caps::local(true)));
            assert_eq!(semantic(&paired, "x"), semantic(&here, "x"), "{layout:?}");
            // Each closes its own tab in front.
            let closes = |c: &[Control]| c.iter().find_map(|c| match &c.change { Change::CloseId(id) => Some(id.clone()), _ => None });
            assert_eq!(closes(&paired), remote.active.clone().filter(|a| a != CHAT_TAB && remote.open));
            assert_eq!(closes(&here), local.active.clone().filter(|a| a != CHAT_TAB && local.open));
        }
    }

    /// The scenes find each control by the name it always had.
    #[test]
    fn each_owner_keeps_the_names_its_scenes_press() {
        let key = owner();
        let ids = |p: &Panel, caps: Caps| controls(p, caps).into_iter().map(|c| c.id).collect::<Vec<_>>();
        let folded = Panel::remote_view(&key, &RemotePanel::default());
        assert_eq!(ids(&folded, Caps::native(&folded)), ["hd-activity", "panel-add"]);
        assert_eq!(ids(&local_like(&folded), Caps::local(true)), ["hd-activity", "hd-tabs"]);
        let with = Panel::remote_view(&key, &RemotePanel { tabs: vec![Kind::Media], active: Some(Kind::Media), ..Default::default() });
        assert_eq!(ids(&with, Caps::native(&with)), ["hd-activity", "media-view", "panel-open"]);
        assert_eq!(ids(&local_like(&with), Caps::local(true)), ["hd-activity", "hd-full", "hd-tabs"]);
        let side = Panel::remote_view(&key, &RemotePanel { open: true, tabs: vec![Kind::Media], active: Some(Kind::Media), ..Default::default() });
        assert_eq!(ids(&side, Caps::native(&side)), ["hd-activity", "tab-close", "panel-add", "media-view", "media-fold"]);
        assert_eq!(ids(&local_like(&side), Caps::local(true)), ["hd-activity", "tab-close", "tab-add", "tools-view", "tools-split"]);
        let full = Panel::remote_view(&key, &RemotePanel { open: true, full: true, tabs: vec![Kind::Media], active: Some(Kind::Media), ..Default::default() });
        assert_eq!(ids(&full, Caps::native(&full)), ["media-chat", "media-view", "tab-close", "panel-add", "tools-env", "media-fold"]);
        assert_eq!(ids(&local_like(&full), Caps::local(true)), ["strip-tab:chat", "tools-view", "tab-close", "tab-add", "tools-env", "tools-split"]);
        // The chat in front of the full view: the same fixed zone, the same end.
        let chat = Panel::remote_view(&key, &RemotePanel { open: true, full: true, tabs: vec![Kind::Media], active: None, ..Default::default() });
        assert_eq!(ids(&chat, Caps::native(&chat)), ["media-chat", "media-view", "panel-add", "tools-env", "media-fold"]);
        assert_eq!(ids(&local_like(&chat), Caps::local(true)), ["strip-tab:chat", "tools-view", "tab-add", "tools-env", "tools-split"]);
    }

    /// «Nascondi schede» beside the chat and «Esci dalla visualizzazione completa» over it both
    /// hide the tabs, for every owner, under the names the scenes press.
    #[test]
    fn hiding_the_tabs_folds_the_panel_in_every_view() {
        let key = owner();
        for full in [false, true] {
            let remote = Panel::remote_view(&key, &RemotePanel { open: true, full, tabs: vec![Kind::Media], active: Some(Kind::Media), ..Default::default() });
            for (panel, caps) in [(remote.clone(), Caps::native(&remote)), (local_like(&remote), Caps::local(true))] {
                let folds: Vec<Control> = controls(&panel, caps).into_iter().filter(|c| c.act == Act::Fold).collect();
                assert_eq!(folds.len(), 1, "one way to hide the tabs");
                let fold = &folds[0];
                assert_eq!(fold.change, Change::Fold);
                assert_eq!(fold.id, Act::Fold.id(caps.names));
                if full {
                    assert_eq!((fold.label, fold.glyph, fold.keys, fold.spot), (crate::panel::strip::EXIT_LABEL, "collapseCorners", None, Spot::End));
                } else {
                    assert_eq!((fold.label, fold.glyph, fold.keys, fold.spot), (HIDE_LABEL, "panelSplit", Some("⇧⌘B"), Spot::End));
                }
            }
        }
    }

    /// The full view, a tab or the chat in front, for every owner: at the left, fixed, the chat's
    /// tab and the arrow back beside the chat; at the right the Riepilogo, then the way out and
    /// nothing after it (no split button), no capsule anywhere.
    #[test]
    fn the_full_view_has_the_chat_and_its_arrow_at_the_left_and_riepilogo_then_esci_at_the_right() {
        let key = owner();
        for active in [Some(Kind::Media), None] {
            let remote = Panel::remote_view(&key, &RemotePanel { open: true, full: true, tabs: vec![Kind::Media, Kind::Agents(None)], active: active.clone(), ..Default::default() });
            for (panel, caps) in [(remote.clone(), Caps::native(&remote)), (local_like(&remote), Caps::local(true))] {
                let all = controls(&panel, caps);
                let lead: Vec<&Control> = all.iter().filter(|c| c.spot == Spot::Lead).collect();
                assert_eq!(lead.iter().map(|c| (c.act, c.glyph)).collect::<Vec<_>>(), [(Act::Chat, "chatBubble"), (Act::View, "chevronRight")]);
                assert_eq!((lead[1].label, lead[1].change.clone(), lead[1].id), (RESTORE_LABEL, Change::Side, Act::View.id(caps.names)));
                assert_eq!(lead[1].keys, Some("⇧⌘F"));
                assert_eq!(lead[0].change, Change::Chat);
                let end: Vec<&Control> = all.iter().filter(|c| c.spot == Spot::End).collect();
                assert_eq!(end.iter().map(|c| c.act).collect::<Vec<_>>(), [Act::Summary, Act::Fold], "Riepilogo just left of «Esci», nothing after");
                let summary = if active.is_some() { (Change::Summary, SUMMARY_LABEL) } else { (Change::PinSummary, PIN_LABEL) };
                assert_eq!((end[0].change.clone(), end[0].label, end[0].id), (summary.0, summary.1, "tools-env"));
                assert_eq!((end[1].change.clone(), end[1].label), (Change::Fold, crate::panel::strip::EXIT_LABEL));
                assert!(all.iter().all(|c| c.glyph != "panelSplit" && c.glyph != "expandCorners"), "no split button nor full view at full view");
                assert!(all.iter().all(|c| c.act != Act::Pin), "no pin in a capsule or header");
                // Only the tabs' "×" and "+" scroll.
                assert!(all.iter().filter(|c| c.spot == Spot::Tabs).all(|c| matches!(c.act, Act::Close | Act::Add)));
            }
        }
        // A tab that only stands beside the chat: no arrow back, the way out stays.
        let child = Kind::Child("kid".into());
        let remote = Panel::remote_view(&key, &RemotePanel { open: true, full: true, tabs: vec![child.clone()], active: Some(child), ..Default::default() });
        let all = controls(&remote, Caps::native(&remote));
        assert!(all.iter().all(|c| c.act != Act::View));
        assert!(all.iter().any(|c| c.act == Act::Fold && c.label == crate::panel::strip::EXIT_LABEL));
    }

    /// A child chat's tab stands beside the chat: no full view is offered over it; a chat with no
    /// summary (a Bot's, the new chat's page) has no pin and no switch.
    #[test]
    fn what_an_owner_cannot_do_is_not_drawn() {
        let key = owner();
        let child = Kind::Child("kid".into());
        let remote = Panel::remote_view(&key, &RemotePanel { open: true, tabs: vec![child.clone()], active: Some(child), ..Default::default() });
        assert!(Caps::native(&remote).beside);
        assert!(controls(&remote, Caps::native(&remote)).iter().all(|c| c.act != Act::View && c.act != Act::Full));
        let full = local_like(&Panel::remote_view(&key, &RemotePanel { open: true, full: true, tabs: vec![Kind::Media], active: Some(Kind::Media), ..Default::default() }));
        assert!(controls(&full, Caps::local(false)).iter().all(|c| c.act != Act::Summary && c.act != Act::Pin));
    }
}
