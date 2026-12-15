// The model as the main line has it: copied from c809cb2b by baseline.rs (`write_the_copy`).
// Not to be edited: `the_copy_is_the_main_line_s` compares it with that commit.
#![allow(dead_code, unused_imports)]
use super::{CHAT_TAB, Panel};
use crate::baseline::{Context, MainBrowser, MainWindow};
use crate::protocol::{SurfaceQuery, ToHelper};
use crate::shell::{Draft, tab_surface};
use crate::workspace::WorkspaceOp;
use cadrega_core_client::replica::Reducer;
use cadrega_core_client::{Floating, FloatingAnchor, PanelView, WorkspaceState, WorkspaceTab};

// ---- model.rs
pub fn panel(doc: &WorkspaceState, owner: &str) -> Panel {
    let pinned = |t: &&WorkspaceTab| t.pinned.unwrap_or(false);
    let mut tabs: Vec<WorkspaceTab> = doc.tabs.iter().filter(pinned).cloned().collect();
    tabs.extend(doc.tabs.iter().filter(|t| !pinned(t) && t.owner.as_deref() == Some(owner)).cloned());
    let layout = doc.layouts.as_ref().and_then(|l| l.get(owner));
    let open = !tabs.is_empty() && layout.is_some_and(|l| l.open);
    let full = !tabs.is_empty() && layout.is_some_and(|l| l.view == PanelView::Full);
    let last = tabs.last().map(|t| t.id.clone());
    let wanted = layout.and_then(|l| l.active.clone());
    let active = match wanted.as_deref() {
        Some(CHAT_TAB) => if open && full { Some(CHAT_TAB.to_string()) } else { last },
        Some(id) if tabs.iter().any(|t| t.id == id) => wanted,
        _ => last,
    };
    let side_chat = tabs.iter().find(|tab| Some(&tab.id) == active.as_ref() && tab.kind == cadrega_core_client::TabKind::Chat)
        .and_then(|tab| tab.chat.as_ref()).map(|chat| chat.conversation_id.clone());
    Panel { open, full, swapped: doc.swapped, width: doc.width as f32, active, tabs, side_chat }
}

// ---- workspace.rs
pub struct WorkspaceReducer;

impl Reducer for WorkspaceReducer {
    /// None until the core's first read.
    type Doc = Option<WorkspaceState>;
    type Op = WorkspaceOp;

    fn apply(doc: &mut Option<WorkspaceState>, op: &WorkspaceOp) -> bool {
        // Another operation always leaves: what it does is the core's to say.
        let Some(doc) = doc.as_mut() else { return matches!(op, WorkspaceOp::Other(_)) };
        match op {
            WorkspaceOp::Focus { owner, at, pinned } => {
                let layout = doc.layouts.get_or_insert_with(Default::default).entry(owner.clone()).or_default();
                layout.used = Some(*at);
                if let Some((tab, full)) = pinned {
                    layout.open = true;
                    layout.view = if *full { PanelView::Full } else { PanelView::Side };
                    layout.active = Some(tab.clone());
                }
                true
            }
            WorkspaceOp::TabSelect { owner, tab } => {
                let Some(layout) = doc.layouts.as_mut().and_then(|l| l.get_mut(owner)) else { return true };
                if layout.active.as_deref() == Some(tab.as_str()) {
                    return false;
                }
                layout.active = Some(tab.clone());
                true
            }
            WorkspaceOp::TabMove { owner, from, to } => move_tab(doc, owner, from, to),
            WorkspaceOp::TabClose { owner, tab } => close_tab(doc, owner, tab),
            WorkspaceOp::BrowserOwn { tab, home } => {
                doc.browser_home.get_or_insert_with(|| home.clone());
                if let Some(t) = doc.tabs.iter_mut().find(|t| t.id == *tab) {
                    t.browser = Some(cadrega_core_client::BrowserTab { tab_id: None, conversation_id: home.clone(), url: None });
                }
                true
            }
            WorkspaceOp::ActivitySet { owner, open } => {
                let layouts = doc.layouts.get_or_insert_with(Default::default);
                if layouts.get(owner).and_then(|l| l.activity).unwrap_or(false) == *open {
                    return false;
                }
                layouts.entry(owner.clone()).or_default().activity = open.then_some(true);
                true
            }
            WorkspaceOp::WidthSet { width } => {
                let width = width.round() as f64;
                if doc.width == width {
                    return false;
                }
                doc.width = width;
                true
            }
            WorkspaceOp::SwappedSet { swapped } => {
                if doc.swapped == *swapped {
                    return false;
                }
                doc.swapped = *swapped;
                true
            }
            WorkspaceOp::FloatingSet { floating } => {
                if doc.floating.as_ref() == Some(floating) {
                    return false;
                }
                doc.floating = Some(floating.clone());
                true
            }
            WorkspaceOp::Other(_) => true,
        }
    }

    /// A value set twice keeps the last (`mergeWorkspaceOps`).
    fn merge(earlier: &WorkspaceOp, later: &WorkspaceOp) -> Option<WorkspaceOp> {
        use WorkspaceOp::*;
        matches!((earlier, later), (WidthSet { .. }, WidthSet { .. }) | (SwappedSet { .. }, SwappedSet { .. }) | (FloatingSet { .. }, FloatingSet { .. })).then(|| later.clone())
    }
}

fn move_tab(doc: &mut WorkspaceState, owner: &str, from: &str, to: &str) -> bool {
    let shown: Vec<usize> = (0..doc.tabs.len())
        .filter(|&i| {
            let t = &doc.tabs[i];
            t.pinned.unwrap_or(false) || t.owner.as_deref() == Some(owner)
        })
        .collect();
    // Pinned ones first, as the panel shows them.
    let mut order: Vec<usize> = shown.iter().copied().filter(|&i| doc.tabs[i].pinned.unwrap_or(false)).collect();
    order.extend(shown.iter().copied().filter(|&i| !doc.tabs[i].pinned.unwrap_or(false)));
    let (Some(a), Some(b)) = (order.iter().position(|&i| doc.tabs[i].id == from), order.iter().position(|&i| doc.tabs[i].id == to)) else { return false };
    if a == b || doc.tabs[order[a]].pinned.unwrap_or(false) != doc.tabs[order[b]].pinned.unwrap_or(false) {
        return false;
    }
    let moved = order.remove(a);
    order.insert(b, moved);
    let tabs: Vec<_> = order.iter().map(|&i| doc.tabs[i].clone()).collect();
    let mut places = shown.clone();
    places.sort_unstable();
    for (place, tab) in places.into_iter().zip(tabs) {
        doc.tabs[place] = tab;
    }
    true
}

fn close_tab(doc: &mut WorkspaceState, owner: &str, tab: &str) -> bool {
    let order: Vec<String> = panel(doc, owner).tabs.iter().map(|t| t.id.clone()).collect();
    let Some(at) = order.iter().position(|t| t == tab) else { return false };
    doc.tabs.retain(|t| t.id != tab);
    let rest: Vec<&String> = order.iter().filter(|t| *t != tab).collect();
    if let Some(layout) = doc.layouts.as_mut().and_then(|l| l.get_mut(owner)) {
        if rest.is_empty() {
            layout.open = false;
            layout.active = None;
        } else if layout.active.as_deref() == Some(tab) {
            layout.active = Some(rest[at.saturating_sub(1).min(rest.len() - 1)].clone());
        }
    }
    true
}

// ---- shell.rs
pub(crate) fn browser_page(tab: &cadrega_core_client::WorkspaceTab) -> Option<String> {
    if !matches!(tab.kind, cadrega_core_client::TabKind::Browser) {
        return None;
    }
    let browser = tab.browser.as_ref()?;
    browser.tab_id.clone().or_else(|| browser.url.as_ref().map(|_| tab.id.clone()))
}

pub(crate) fn tab_page(tab: &cadrega_core_client::WorkspaceTab, opening: Option<&str>) -> Option<(String, Option<String>)> {
    if let Some(page) = browser_page(tab) {
        return Some((page, tab.browser.as_ref().and_then(|b| b.url.clone())));
    }
    opening.map(|url| (tab.id.clone(), Some(url.to_string())))
}

pub(crate) fn lost_spaces(doc: &WorkspaceState, drafts: &[Draft]) -> std::collections::BTreeSet<String> {
    let owners = doc.tabs.iter().filter_map(|t| t.owner.as_deref()).chain(doc.layouts.iter().flat_map(|l| l.keys().map(String::as_str)));
    let lost: std::collections::BTreeSet<String> = owners.filter(|o| o.starts_with("new:") && !drafts.iter().any(|d| d.id == *o)).map(String::from).collect();
    lost
}

// ---- side.rs, shell.rs, panel/strip.rs: what the window does with a tab
impl MainWindow {
    pub(crate) fn side_chat_of(&self, tab: &cadrega_core_client::WorkspaceTab) -> Option<String> {
        if !self.column.on || tab.kind != cadrega_core_client::TabKind::Chat {
            return None;
        }
        tab.chat.as_ref().map(|c| c.conversation_id.clone())
    }

    fn open_tab(&mut self, tab: &cadrega_core_client::WorkspaceTab, conversation: &str, size: (f32, f32)) {
        let id = tab_surface(&tab.id);
        if crate::switches::shell_debug().is_some() {
            eprintln!("open tab {id}: {:?} {:?}", tab.kind, tab.browser);
        }
        match (&tab.kind, self.tab_page(tab)) {
            // Its page is closing: the tab goes with it (`close_tabs`), it is not opened again.
            (cadrega_core_client::TabKind::Browser, Some((browser, _))) if self.panel.browser.closing(&browser) => {}
            (cadrega_core_client::TabKind::Browser, Some((browser, url))) => {
                let owner = tab.browser.as_ref().map_or(conversation.to_string(), |b| b.conversation_id.clone());
                self.surfaces.open_browser(&self.helper, &id, &browser, &owner, url, size);
            }
            _ => {
                let owner = tab.owner.clone().unwrap_or_else(|| conversation.to_string());
                self.surfaces.open(&self.helper, &id, SurfaceQuery::Tab { tab: tab.id.clone(), conversation: owner }, size);
            }
        }
    }

    pub(crate) fn tab_page(&self, tab: &cadrega_core_client::WorkspaceTab) -> Option<(String, Option<String>)> {
        if let Some(page) = browser_page(tab) {
            return Some((page, tab.browser.as_ref().and_then(|b| b.url.clone())));
        }
        self.panel.browser.opening(&tab.id).map(|url| (tab.id.clone(), Some(url.to_string())))
    }

    pub(crate) fn ensure_tab(&mut self, tab: &cadrega_core_client::WorkspaceTab, conversation: &str, size: (f32, f32)) {
        let id = tab_surface(&tab.id);
        // A side chat drawn natively has no page (side.rs); one opened before goes.
        if self.side_chat_of(tab).is_some() {
            if self.surfaces.has(&id) {
                self.surfaces.close(&self.helper, &id);
            }
            return;
        }
        if browser_page(tab).is_some() {
            self.panel.browser.opened(&tab.id);
        }
        let want = self.tab_page(tab).map(|(page, _)| page);
        if let Some(was) = self.surfaces.browser_of(&id)
            && was != want.as_deref()
        {
            if crate::switches::shell_debug().is_some() {
                eprintln!("tab {id}: from {was:?} to {want:?}");
            }
            self.surfaces.close(&self.helper, &id);
        }
        if !self.surfaces.has(&id) {
            self.open_tab(tab, conversation, size);
        }
    }

    pub(crate) fn close_tabs_of(&mut self, owner: &str, ids: Vec<String>, cx: &mut Context<Self>) {
        let owner = owner.to_string();
        let panel = self.panel_of(&owner);
        for id in &ids {
            // Its page, or the one its row is opening under its id (no sync has named it yet).
            if let Some((page, _)) = panel.tabs.iter().find(|t| &t.id == id).and_then(|t| self.tab_page(t)) {
                self.helper.send(&ToHelper::BrowserAction { tab_id: page.clone(), action: serde_json::json!({ "action": "close" }) });
                self.panel.browser.close(page);
            }
            self.panel.browser.opened(id);
            self.surfaces.close(&self.helper, &tab_surface(id));
        }
        // Each as the core's reducer closes it (workspace.rs `close_tab`): the tab before comes
        // in front; with none left the panel closes and the chat has the window again.
        for id in ids {
            self.workspace_op(crate::workspace::WorkspaceOp::TabClose { owner: owner.clone(), tab: id }, cx);
        }
        cx.notify();
    }
}

// ---- panel/browser.rs: what the browser's row remembers of its tabs
impl MainBrowser {
    pub(crate) fn opening(&self, tab: &str) -> Option<&str> {
        self.opening.get(tab).map(String::as_str)
    }

    pub(crate) fn opened(&mut self, tab: &str) {
        self.opening.remove(tab);
    }

    pub(crate) fn close(&mut self, page: String) {
        self.closing.insert(page);
    }

    pub(crate) fn closing(&self, page: &str) -> bool {
        self.closing.contains(page)
    }

    pub(crate) fn closed(&mut self, named: &std::collections::HashSet<String>) {
        self.closing.retain(|page| named.contains(page));
    }
}
