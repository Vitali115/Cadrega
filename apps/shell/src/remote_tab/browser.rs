//! A browser tab exists on its Computer. Only a complete snapshot from the current
//! subscription can add or remove a row here, including across an A → B → A switch.
use super::{Kind, RemotePanel};
#[cfg(test)]
mod tests;
use crate::front::ChatKey;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
mod control;
mod input;
pub(crate) use input::{Input, accepts_field_report, modifier_names as modifiers, mouse_modifiers};
pub(crate) use control::{Access, Aim, Envelope, Holder, Op, Open, PageState, Picture, WindowState};
use control::Presented;

pub(super) fn valid_id(id: &str) -> bool {
    id.len() == 36 && id.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c) || c == b'-')
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Row {
    pub id: String,
    pub tab_owner: Option<String>,
    pub page_chat: Option<String>,
    pub page_id: Option<String>,
    pub pinned: bool,
    pub title: String,
    pub url: Option<String>,
}

impl Row {
    fn belongs(&self, owner: &str) -> bool {
        valid_id(&self.id) && (self.pinned || self.tab_owner.as_deref() == Some(owner))
    }

    pub fn label(&self) -> &str {
        if !self.title.is_empty() { &self.title } else { self.url.as_deref().unwrap_or("Browser") }
    }
}

#[derive(Default)]
pub(crate) struct Watch {
    pub owner: Option<String>,
    pub visit: u64,
    seq: Option<u64>,
    rows: Vec<Row>,
    access: Option<Access>,
    states: HashMap<String, PageState>,
    presented: Option<Presented>,
}

impl Watch {
    pub fn change(&mut self, owner: Option<&str>) -> bool {
        if self.owner.as_deref() == owner { return false; }
        self.owner = owner.map(str::to_owned);
        self.visit += 1;
        self.seq = None;
        self.rows.clear();
        self.access = None;
        self.states.clear();
        self.presented = None;
        true
    }

    pub fn accepts(&self, owner: &str, visit: u64) -> bool {
        self.owner.as_deref() == Some(owner) && self.visit == visit
    }

    pub fn observation(&self) -> (Option<Access>, Option<u64>) { (self.access, self.seq) }

    pub fn rows(&self, owner: &str) -> &[Row] {
        if self.owner.as_deref() == Some(owner) { &self.rows } else { &[] }
    }

    pub fn replace(&mut self, owner: &str, visit: u64, seq: u64, access: Access, rows: Vec<Row>) -> bool {
        if !self.accepts(owner, visit) || self.seq.is_some_and(|n| seq <= n) {
            return false;
        }
        let mut ids = HashSet::new();
        let mut pages = HashSet::new();
        let mut ambiguous_ids = HashSet::new();
        let mut ambiguous_pages = HashSet::new();
        for row in rows.iter().filter(|r| r.belongs(owner)) {
            if !ids.insert(row.id.clone()) { ambiguous_ids.insert(row.id.clone()); }
            if let Some(page) = &row.page_id && !pages.insert(page.clone()) { ambiguous_pages.insert(page.clone()); }
        }
        ids.clear();
        let rows: Vec<_> = rows.into_iter().filter(|r| r.belongs(owner) && ids.insert(r.id.clone())).map(|mut row| {
            if ambiguous_ids.contains(&row.id) || row.page_id.as_ref().is_some_and(|id| id.is_empty() || id.len() > 200 || ambiguous_pages.contains(id))
                || row.page_chat.as_deref().and_then(ChatKey::here).is_none() {
                row.page_id = None;
            }
            row
        }).collect();

        self.access = Some(access);
        // A revocation and the reuse of a workspace row for a new page both retire its authority.
        self.states.retain(|id, state| access == Access::On && rows.iter().any(|r| r.id == *id && r.page_id.as_ref() == Some(&state.target.picture.page_id)));
        if access != Access::On { self.presented = None; }
        self.seq = Some(seq);
        self.rows = rows;
        true
    }
}

impl RemotePanel {
    /// Construct the strip without ever putting the mini's roster in the window file.
    pub fn with_browsers(mut self, rows: &[Row]) -> Self {
        self.tabs.extend(rows.iter().map(|row| Kind::Browser(row.id.clone())));
        // Here every tab is known, the browser pages too: with none, and none in front or
        // awaited, the panel shows nothing and is closed. Not where it is kept (`repair`), which
        // leaves the pages out: the chat in front over a full panel of pages alone stays open.
        self.settle_empty();
        if matches!(&self.active, Some(Kind::Browser(_))) && !self.active.as_ref().is_some_and(|a| self.tabs.contains(a)) {
            // Awaiting the owner's first snapshot. Keep the saved selection for it.
            self.open = false;
            self.active = self.tabs.first().cloned();
        }
        self
    }

    /// Only an authoritative list may retire a saved selection.
    fn reconcile(&mut self, previous: &[Row], rows: &[Row]) -> bool {
        if let Some(Kind::Browser(id)) = &self.active {
            if rows.iter().any(|r| &r.id == id) { return false; }
            let i = previous.iter().position(|r| &r.id == id).unwrap_or(0);
            self.active = rows.get(i.saturating_sub(1).min(rows.len().saturating_sub(1)))
                .map(|r| Kind::Browser(r.id.clone())).or_else(|| self.tabs.last().cloned());
            self.open &= self.active.is_some();
            // No tab of its own and no page left to come in front.
            self.settle_empty();
            return true;
        }
        // The chat was in front over a panel of browser pages alone, and the last of them is
        // gone: nothing is left to show, and the kept layout says so too.
        if self.tabs.is_empty() && self.active.is_none() && rows.is_empty() && (self.open || self.full) {
            self.settle_empty();
            return true;
        }
        false
    }

    /// Only an agent's page can come forward on its first state. A tab another
    /// window opened under its own hold joins this strip and leaves our choice alone.
    fn first_browser_state(&mut self, id: &str, holder: &Holder) -> bool {
        if !matches!(holder, Holder::Agent) || !self.follow_browser || self.open { return false; }
        self.active = Some(Kind::Browser(id.into()));
        self.open = true;
        self.full = false;
        true
    }
}

impl crate::shell::Shell {
    pub(crate) fn browser_rows(&self, key: &ChatKey) -> &[Row] {
        if self.paired_row(key).is_some_and(|chat| chat.bot.is_some()) { return &[]; }
        key.computer().pin().and_then(|pin| self.computers.live.get(pin))
            .map_or(&[], |live| live.browsers.rows(key.id()))
    }

    /// A paired chat's panel AS SHOWN: what is kept of it, its Computer's browser pages, and no
    /// subagent's tab of a chat that is no longer one it started (`without_orphans`, against the
    /// catalog now). Everything that draws, routes or tells a page reads this, never the kept one.
    pub(crate) fn window_panel(&self, key: &ChatKey) -> RemotePanel {
        if self.paired_row(key).is_some_and(|row| row.bot.is_some()) { return RemotePanel::default(); }
        self.sidebar.computers.panel(key).unwrap_or_default().with_browsers(self.browser_rows(key))
            .without_orphans(|child| key.computer().pin().and_then(|pin| self.paired_entry(pin))
                .is_some_and(|entry| super::descendant(&entry.rows, key.id(), child)))
    }

    pub(crate) fn observe_browsers(&mut self) {
        let front = self.remote_owner(&self.current).filter(|k| self.paired_row(k).is_some_and(|c| c.bot.is_none())).cloned();
        let readable = self.current.paired().is_some_and(|p| self.computer_reachable_now(p));
        for (pin, live) in &mut self.computers.live {
            if !live.helper.is_up() { continue; }
            let owner = front.as_ref().filter(|k| readable && k.computer().pin() == Some(pin)).map(ChatKey::id);
            if live.browsers.change(owner) {
                live.helper.send(&crate::protocol::ToHelper::BrowserObserve { owner: owner.map(str::to_owned), watch: live.browsers.visit });
            }
        }
    }

    pub(crate) fn browser_tabs(&mut self, key: ChatKey, visit: u64, seq: u64, access: Access, rows: Vec<Row>, cx: &mut gpui::Context<Self>) {
        if !self.current.is(&key) || !self.paired_row(&key).is_some_and(|c| c.bot.is_none()) { return; }
        let Some(live) = key.computer().pin().and_then(|p| self.computers.live.get_mut(p)) else { return };
        let previous = live.browsers.rows(key.id()).to_vec();
        let permitted = live.browsers.access == Some(Access::On);
        if !live.browsers.replace(key.id(), visit, seq, access, rows) { return; }
        let rows = live.browsers.rows(key.id()).to_vec();
        // Chromium can keep the old painted canvas behind its next frame. Remove
        // the surface itself on revocation or loss of the host page.
        if permitted {
            for old in &previous {
                if old.page_id.is_some() && (access != Access::On || !rows.iter().any(|r| r.id == old.id && r.page_id == old.page_id))
                    && let Some(page) = Kind::Browser(old.id.clone()).name(&key) {
                    self.forget_browser_picture(&page);
                }
            }
        }
        let mut layout = self.sidebar.computers.panel(&key).unwrap_or_default();
        let previous_browser = matches!(layout.active, Some(Kind::Browser(_)));
        if layout.reconcile(&previous, &rows) {
            if previous_browser { self.leave_remote_target(); }
            self.present(crate::computers_view::Present::Panel(key, layout), cx);
        }
        self.finish_browser_open(cx);
        cx.notify();
    }
}
