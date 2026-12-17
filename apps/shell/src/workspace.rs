//! The window's copy of the workspace the core holds for every window: the tabs, each chat's
//! panel, the panel's width, the floating card (docs/shell.md, "State"). As the sidebar's
//! arrangement (sidebar/arrangement.rs), it is a `Replica` (crates/core-client): a change shows
//! at once and travels to the core as an operation, one batch at a time; what the core sends
//! back replaces the copy with this window's changes not yet in it applied again on top.
//!
//! Before, the shell wrote its changes into the core's document and each push replaced it
//! whole: two tabs chosen quickly, the first one's push put the first tab back in front for a
//! moment (the review of 2026-11-07). The operations the shell shows at once are the ones it
//! reduces here, as the core's reducer does (workspace-state.ts); any other leaves as it is
//! and shows when the core's document comes, as before, in the same queue and order.
use crate::shell::Shell;
use cadrega_core_client::replica::{Reducer, Replica};
use cadrega_core_client::{Error, Floating, FloatingAnchor, PanelView, TabKind, WorkspaceState, WorkspaceTab};
use gpui::Context;
use serde_json::{Value, json};
use std::time::Duration;

/// A batch the core cannot be reached for is sent again, for about half a minute: sent twice is
/// harmless, the core answers a batch it has seen with the revision it made.
const ATTEMPTS: u32 = 10;

/// An operation on the workspace: those the shell shows before the core says so, and the rest.
#[derive(Clone, Debug, PartialEq)]
pub enum WorkspaceOp {
    /// A chat came in front, at `at` (ms): it was used then; a pinned tab in front of the chat
    /// it left stays in front, in its view (`focus`).
    Focus { owner: String, at: u64, pinned: Option<(String, bool)> },
    TabSelect { owner: String, tab: String },
    TabMove { owner: String, from: String, to: String },
    /// A tab closed: the one before it comes in front; with none left the panel closes.
    TabClose { owner: String, tab: String },
    /// A new chat's browser tab browses under the browser's own home (`browser.own`).
    BrowserOwn { tab: String, home: String },
    /// A chat's activity summary pinned open, or not: each chat its own.
    ActivitySet { owner: String, open: bool },
    WidthSet { width: f32 },
    SwappedSet { swapped: bool },
    FloatingSet { floating: Floating },
    /// Wire operations, including the new tab the strip can already show.
    Other(Value),
}

impl WorkspaceOp {
    /// As the core takes it (`workspaceOpSchema`).
    pub fn to_json(&self) -> Value {
        match self {
            WorkspaceOp::Focus { owner, at, pinned } => {
                let mut op = json!({ "type": "focus", "owner": owner, "at": at });
                if let Some((tab, full)) = pinned {
                    op["pinned"] = json!({ "tabId": tab, "view": if *full { "full" } else { "side" } });
                }
                op
            }
            WorkspaceOp::TabSelect { owner, tab } => json!({ "type": "tab.select", "owner": owner, "tabId": tab }),
            WorkspaceOp::TabMove { owner, from, to } => json!({ "type": "tab.move", "owner": owner, "from": from, "to": to }),
            WorkspaceOp::TabClose { owner, tab } => json!({ "type": "tab.close", "owner": owner, "tabId": tab }),
            WorkspaceOp::BrowserOwn { tab, home } => json!({ "type": "browser.own", "tabId": tab, "conversationId": home, "home": true }),
            WorkspaceOp::ActivitySet { owner, open } => json!({ "type": "activity.set", "owner": owner, "open": open }),
            WorkspaceOp::WidthSet { width } => json!({ "type": "width.set", "width": width.round() }),
            WorkspaceOp::SwappedSet { swapped } => json!({ "type": "swapped.set", "swapped": swapped }),
            WorkspaceOp::FloatingSet { floating: f } => {
                let anchor = if f.anchor == FloatingAnchor::Center { "center" } else { "right" };
                json!({ "type": "floating.set", "floating": { "anchor": anchor, "width": f.width.round(), "height": f.height.round(), "minimized": f.minimized } })
            }
            WorkspaceOp::Other(op) => op.clone(),
        }
    }
}

/// The workspace's operations as the core reduces them, for those the shell shows at once.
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
            WorkspaceOp::Other(value) => {
                if let Some((owner, id)) = local_new_tab(value) {
                    insert_new_tab(doc, owner, id, value["view"].as_str());
                }
                true
            }
        }
    }

    /// A value set twice keeps the last (`mergeWorkspaceOps`).
    fn merge(earlier: &WorkspaceOp, later: &WorkspaceOp) -> Option<WorkspaceOp> {
        use WorkspaceOp::*;
        matches!((earlier, later), (WidthSet { .. }, WidthSet { .. }) | (SwappedSet { .. }, SwappedSet { .. }) | (FloatingSet { .. }, FloatingSet { .. })).then(|| later.clone())
    }
}

pub type WorkspaceReplica = Replica<WorkspaceReducer>;

/// A new tab's title (`NEW_TAB_TITLE`).
pub(crate) const NEW_TAB_TITLE: &str = "Nuova scheda";

/// What a virgin tab still is (`blankShape` in workspace-state.ts): a browser tab with nothing in
/// it, its owner's alone, named as «+» named it.
fn blank_shape(t: &WorkspaceTab) -> bool {
    t.kind == TabKind::Browser
        && !t.pinned.unwrap_or(false)
        && t.browser.is_none()
        && t.chat.is_none()
        && t.agents.is_none()
        && t.spazio.is_none()
        && t.app.is_none()
        && t.canvas.is_none()
        && t.file.is_none()
        && t.review.is_none()
        && t.tool.is_none()
        && t.device.is_none()
        && t.title == NEW_TAB_TITLE
}

/// A tab «+» made that has served nothing yet (`isVirginTab`): marked so by the core when it made
/// it, and still blank. A tab without the mark (a saved address to reopen, a legacy new tab) is
/// never one, whatever it looks like.
pub(crate) fn is_virgin(tab: &WorkspaceTab) -> bool {
    tab.virgin == Some(true) && blank_shape(tab)
}

/// Only project fresh ids of the form generated by this window (header::new_id).
/// Other wire ids, including reserved panel names, remain the core's to resolve.
fn local_new_tab(op: &Value) -> Option<(&str, &str)> {
    if op.get("type")?.as_str()? != "tab.new" { return None; }
    let id = op.get("id")?.as_str()?;
    let owner = op.get("owner")?.as_str()?;
    (uuid::Uuid::try_parse(id).ok()?.get_version_num() == 4).then_some((owner, id))
}

/// workspace-state.ts newTab/write. A replay over a snapshot which already contains the
/// tab must not select it again, or turn a tool opened inside it back into a home.
fn insert_new_tab(doc: &mut WorkspaceState, owner: &str, id: &str, view: Option<&str>) {
    if doc.tabs.iter().any(|t| t.id == id) { return; }
    let before = crate::model::panel(doc, owner);
    let real = |id: &String| id != crate::model::CHAT_TAB && doc.tabs.iter().any(|t| t.id == *id && !is_virgin(t));
    let layout = doc.layouts.get_or_insert_with(Default::default).entry(owner.into()).or_default();
    layout.last_real = before.active.filter(real).or_else(|| layout.last_real.take().filter(real));
    layout.open = true;
    layout.view = match view {
        Some("full") => PanelView::Full,
        None if before.full => PanelView::Full,
        _ => PanelView::Side,
    };
    layout.active = Some(id.into());
    // Pinned tabs lead in the slots the panel already occupied. Other chats stay put.
    let mut ordered = before.tabs.into_iter();
    for row in &mut doc.tabs {
        if row.pinned == Some(true) || row.owner.as_deref() == Some(owner) {
            *row = ordered.next().expect("panel contains each visible row");
        }
    }
    doc.tabs.push(serde_json::from_value(json!({
        "id": id, "owner": owner, "type": "browser", "title": NEW_TAB_TITLE, "virgin": true
    })).expect("the shell's new browser tab"));
}

/// The tabs a hide discards (`hideTabs`): the chat's own virgin tabs, never one of `keep`.
pub(crate) fn discarded_on_hide(doc: &WorkspaceState, owner: &str, keep: &[String]) -> Vec<String> {
    crate::model::panel(doc, owner).tabs.iter().filter(|t| t.owner.as_deref() == Some(owner) && is_virgin(t) && !keep.contains(&t.id)).map(|t| t.id.clone()).collect()
}

/// A hide as it leaves this window (`tabs.hide`): with the virgin tabs this window is still
/// opening something in (`in_use`: an address typed, its page not come yet; the core cannot know
/// it) kept, and the tabs the core will discard (`gone`). Any other operation leaves as it is.
pub(crate) fn hide_with_keep(op: Value, doc: Option<&WorkspaceState>, in_use: impl Fn(&str) -> bool) -> (Value, Vec<String>) {
    let (Some("tabs.hide"), Some(owner), Some(doc)) = (op.get("type").and_then(Value::as_str), op.get("owner").and_then(Value::as_str), doc) else { return (op, Vec::new()) };
    let mut keep: Vec<String> = op.get("keep").and_then(Value::as_array).map(|k| k.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default();
    keep.extend(discarded_on_hide(doc, owner, &keep).into_iter().filter(|id| in_use(id)));
    let gone = discarded_on_hide(doc, owner, &keep);
    let mut op = op.clone();
    if !keep.is_empty() {
        op["keep"] = json!(keep);
    }
    (op, gone)
}

/// Moves a tab to another's place in a chat's panel, as the core's reducer does (`tab.move`):
/// the panel's tabs take the new order in the places they had among all the tabs.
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

/// Closes a tab as the core's reducer does (`tab.close`): the tab before comes in front; with
/// none left the panel closes and the chat has the window again.
fn close_tab(doc: &mut WorkspaceState, owner: &str, tab: &str) -> bool {
    let order: Vec<String> = crate::model::panel(doc, owner).tabs.iter().map(|t| t.id.clone()).collect();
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

/// The strip hides requested closes in order so a second ⌘W targets the next tab. Keep
/// its actual row in the workspace until its document has finished settling. A refusal
/// simply lifts this projection, preserving the tab's id, position and complete tool state.
pub(crate) struct ClosingTab {
    owner: String,
    tab: String,
    waiting: Option<u64>,
}

impl Shell {
    /// A change of the workspace: shown at once, then sent (`workspace_flush`).
    pub(crate) fn workspace_op(&mut self, op: WorkspaceOp, cx: &mut Context<Self>) {
        if self.workspace.apply(op) {
            self.workspace_publish();
            self.workspace_flush(cx);
        }
    }

    /// Wire operations, including the tab the strip opens before the core replies. Every
    /// way to open, show, hide or widen a chat's tabs (the strip, the header, ⇧⌘B and ⇧⌘F, the
    /// menus, the Panoramica, the floating card, `apply_panel_op`) leaves through here to the
    /// core's reducer, the one authority for a chat of this Mac's (workspace-state.ts).
    ///
    /// A hide keeps the virgin tabs this window is still opening something in, and those it
    /// discards lose their surface here at once, as a closed tab's does (`close_tabs_here`).
    pub(crate) fn apply(&mut self, ops: Vec<Value>, cx: &mut Context<Self>) {
        let mut publish = false;
        for op in ops {
            if let Some((_, id)) = local_new_tab(&op) {
                crate::surface_watch::tab_time(id, "tab.new");
                publish = true;
            }
            if let Some(owner) = op["owner"].as_str()
                && matches!(op["type"].as_str(), Some("tab.new" | "tabs.show" | "view.set" | "tool.open" | "tool.show" | "chat.open" | "agents.show"))
            {
                self.park_local_job(owner, cx);
            }
            let (op, gone) = hide_with_keep(op, self.workspace.doc.as_ref(), |id| {
                self.panel.browser.opening(id).is_some() || self.pages.get(&crate::shell::tab_surface(id)).is_some_and(|p| !p.url.is_empty() && p.url != "about:blank")
            });
            if !gone.is_empty() && let Some(owner) = op.get("owner").and_then(Value::as_str) {
                let panel = self.workspace.doc.as_ref().map(|doc| crate::model::panel(doc, owner)).unwrap_or_default();
                crate::panel::strip::close_tabs_here(&mut self.surfaces, &self.helper, &mut self.panel.browser, &panel, &gone, crate::core::window().is_some());
            }
            self.workspace.apply(WorkspaceOp::Other(op));
        }
        if publish {
            self.workspace_publish();
            cx.notify();
        }
        self.workspace_flush(cx);
    }

    /// The document the core sent (a push, a read), with the window whose change made it.
    pub(crate) fn workspace_receive(&mut self, doc: WorkspaceState, revision: u64, client_id: Option<&str>) {
        let own = self.model.as_ref().map(|m| m.client.client_id().to_string()).unwrap_or_default();
        if self.workspace.receive(Some(doc), revision, client_id, &own) {
            self.workspace_publish();
        }
    }

    pub(crate) fn closing_tabs(&mut self, owner: String, ids: Vec<String>, cx: &mut Context<Self>) {
        for tab in ids {
            if self.closing_tabs.iter().any(|pending| pending.tab == tab) { continue; }
            let waiting = self.surfaces.pending_close(&crate::shell::tab_surface(&tab));
            self.closing_tabs.push(ClosingTab { owner: owner.clone(), tab, waiting });
        }
        self.rearm_close_guard(cx);
        self.publish_tab_closes(cx);
    }

    pub(crate) fn tab_close_answer(&mut self, id: &str, generation: u64, closed: bool, cx: &mut Context<Self>) {
        let Some(tab) = id.strip_prefix("tab:") else { return };
        let Some(index) = self.closing_tabs.iter().position(|p| p.tab == tab && p.waiting == Some(generation)) else { return };
        if closed { self.closing_tabs[index].waiting = None; }
        else { self.closing_tabs.remove(index); }
        self.publish_tab_closes(cx);
    }

    pub(crate) fn lost_tab_closes(&mut self, cx: &mut Context<Self>) {
        if self.closing_tabs.is_empty() { return; }
        self.closing_tabs.retain(|p| p.waiting.is_none());
        self.publish_tab_closes(cx);
    }

    fn publish_tab_closes(&mut self, cx: &mut Context<Self>) {
        let before = self.closing_tabs.len();
        self.closing_tabs.retain(|p| {
            if p.waiting.is_some() { return true; }
            self.workspace.apply(WorkspaceOp::TabClose { owner: p.owner.clone(), tab: p.tab.clone() });
            false
        });
        self.workspace_publish();
        if before != self.closing_tabs.len() { self.workspace_flush(cx); }
        cx.notify();
    }

    /// The copy is what the window reads (`Model::workspace`).
    fn workspace_publish(&mut self) {
        if let Some(model) = self.model.as_mut() {
            model.workspace = self.workspace.doc.clone();
            if let Some(doc) = model.workspace.as_mut() {
                for pending in &self.closing_tabs { close_tab(doc, &pending.owner, &pending.tab); }
            }
        }
        self.prune();
    }

    /// Sends the next batch, if none is on its way; then the next, as each is answered.
    fn workspace_flush(&mut self, cx: &mut Context<Self>) {
        // Without a core (a fixture), the window is its own: what it does is what holds.
        if self.core.is_none() {
            let own = self.model.as_ref().map(|m| m.client.client_id().to_string()).unwrap_or_default();
            while self.workspace.next_batch().is_some() {
                self.workspace_revision += 1;
                let (doc, revision) = (self.workspace.doc.clone(), self.workspace_revision);
                if let Some(doc) = doc {
                    self.workspace.receive(Some(doc), revision, Some(&own), &own);
                }
                self.workspace.sent(revision);
            }
            return;
        }
        let Some(ops) = self.workspace.next_batch() else { return };
        let Some(client) = self.model.as_ref().map(|m| m.client.clone()) else {
            self.workspace.refused();
            return;
        };
        let values: Vec<Value> = ops.iter().map(WorkspaceOp::to_json).collect();
        cx.spawn(async move |this, cx| {
            let mut attempt = 1;
            let trace = |stage| {
                if crate::switches::shell_debug().is_some() {
                    for (_, id) in values.iter().filter_map(local_new_tab) {
                        crate::surface_watch::tab_time(id, stage);
                    }
                }
            };
            let answer = loop {
                trace("workspace.apply");
                match client.workspace_apply(values.clone()).await {
                    Err(Error::Connection(_)) if attempt < ATTEMPTS => {
                        cx.background_executor().timer(Duration::from_millis((250 << attempt).min(5000))).await;
                        attempt += 1;
                    }
                    answer => break answer,
                }
            };
            trace(if answer.is_ok() { "workspace.ack" } else { "workspace.error" });
            let reread = this
                .update(cx, |shell, cx| {
                    let reread = match answer {
                        Ok(applied) => {
                            shell.workspace.sent(applied.revision);
                            false
                        }
                        Err(error) => {
                            // Refused, or the core is gone: the copy goes back to what the core holds.
                            eprintln!("core: workspace.apply: the core did not take {} change(s): {error}", ops.len());
                            shell.workspace.refused();
                            true
                        }
                    };
                    shell.workspace_publish();
                    cx.notify();
                    shell.workspace_flush(cx);
                    reread.then(|| client.workspace_get())
                })
                .ok()
                .flatten();
            if let Some(read) = reread
                && let Ok(snapshot) = read.await
            {
                let _ = this.update(cx, |shell, cx| {
                    shell.workspace_receive(snapshot.workspace, snapshot.revision, None);
                    cx.notify();
                });
            }
        })
        .detach();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc() -> WorkspaceState {
        serde_json::from_value(json!({
            "tabs": [
                { "id": "t1", "type": "files", "title": "a", "owner": "c" },
                { "id": "t2", "type": "files", "title": "b", "owner": "c" },
                { "id": "t3", "type": "files", "title": "c", "owner": "c" }
            ],
            "layouts": { "c": { "open": true, "view": "side", "active": "t1" } },
            "width": 600
        }))
        .unwrap()
    }

    fn active(r: &WorkspaceReplica) -> Option<String> {
        r.doc.as_ref()?.layouts.as_ref()?.get("c")?.active.clone()
    }

    fn plus(id: &str) -> WorkspaceOp {
        WorkspaceOp::Other(json!({"type":"tab.new", "owner":"c", "id":id}))
    }

    #[test]
    fn rapid_new_tabs_are_visible_before_either_reply_and_rebase_without_duplicates() {
        let (a, b) = (crate::header::new_id(), crate::header::new_id());
        let mut r = WorkspaceReplica::new();
        r.receive(Some(doc()), 1, None, "me");
        r.apply(plus(&a));
        let first = r.doc.clone().unwrap();
        assert_eq!(active(&r), Some(a.clone()));
        assert!(is_virgin(first.tabs.last().unwrap()));
        assert_eq!(r.next_batch().unwrap(), [plus(&a)]);
        r.apply(plus(&b));
        assert_eq!(active(&r), Some(b.clone()));
        let both = r.doc.clone();
        r.receive(Some(first), 2, Some("me"), "me");
        assert_eq!(r.doc, both);
        assert_eq!(r.doc.as_ref().unwrap().layouts.as_ref().unwrap()["c"].last_real.as_deref(), Some("t1"));
        r.sent(2);
        assert_eq!(r.next_batch().unwrap(), [plus(&b)]);
        r.receive(both.clone(), 3, None, "me");
        assert_eq!(r.doc, both);
    }

    #[test]
    fn plus_keeps_panel_view_and_pins_and_rolls_back_on_refusal() {
        let mut original = doc();
        original.tabs[1].owner = Some("other".into());
        original.tabs[2].pinned = Some(true);
        original.layouts.as_mut().unwrap().get_mut("c").unwrap().view = PanelView::Full;
        let mut r = WorkspaceReplica::new();
        r.receive(Some(original.clone()), 1, None, "me");
        let id = crate::header::new_id();
        r.apply(plus(&id));
        r.next_batch();
        let projected = r.doc.as_ref().unwrap();
        assert_eq!(projected.tabs.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), ["t3", "t2", "t1", &id]);
        assert!(crate::model::panel(projected, "c").full);
        r.refused();
        assert_eq!(r.doc, Some(original));
    }

    #[test]
    fn two_tabs_chosen_quickly_the_first_push_does_not_bring_the_first_back() {
        let mut r = WorkspaceReplica::new();
        r.receive(Some(doc()), 1, None, "me");
        r.apply(WorkspaceOp::TabSelect { owner: "c".into(), tab: "t2".into() });
        r.next_batch();
        r.apply(WorkspaceOp::TabSelect { owner: "c".into(), tab: "t3".into() });
        assert_eq!(active(&r).as_deref(), Some("t3"));
        // The first one's push: t2 in front there; t3 still shows here.
        let mut pushed = doc();
        pushed.layouts.as_mut().unwrap().get_mut("c").unwrap().active = Some("t2".into());
        r.receive(Some(pushed), 2, Some("me"), "me");
        assert_eq!(active(&r).as_deref(), Some("t3"));
    }

    #[test]
    fn a_closed_tab_brings_the_one_before_and_another_operation_still_leaves() {
        let mut r = WorkspaceReplica::new();
        r.receive(Some(doc()), 1, None, "me");
        r.apply(WorkspaceOp::TabSelect { owner: "c".into(), tab: "t2".into() });
        r.apply(WorkspaceOp::TabClose { owner: "c".into(), tab: "t2".into() });
        assert_eq!(active(&r).as_deref(), Some("t1"));
        assert!(r.apply(WorkspaceOp::Other(json!({ "type": "tab.new", "owner": "c", "id": "t4" }))));
        let batch = r.next_batch().unwrap();
        assert_eq!(batch.len(), 3);
        assert_eq!(batch[1].to_json(), json!({ "type": "tab.close", "owner": "c", "tabId": "t2" }));
    }

    #[test]
    fn a_chat_s_summary_opens_and_closes_for_it_alone() {
        let mut r = WorkspaceReplica::new();
        r.receive(Some(doc()), 1, None, "me");
        assert!(r.apply(WorkspaceOp::ActivitySet { owner: "bare".into(), open: true }));
        assert!(!r.apply(WorkspaceOp::ActivitySet { owner: "bare".into(), open: true }));
        let layouts = r.doc.as_ref().unwrap().layouts.as_ref().unwrap();
        assert_eq!((layouts["bare"].activity, layouts["c"].activity), (Some(true), None));
        assert_eq!(r.next_batch().unwrap()[0].to_json(), json!({ "type": "activity.set", "owner": "bare", "open": true }));
    }

    #[test]
    fn widths_set_while_dragging_leave_as_one() {
        let mut r = WorkspaceReplica::new();
        r.receive(Some(doc()), 1, None, "me");
        r.apply(WorkspaceOp::WidthSet { width: 640.4 });
        r.apply(WorkspaceOp::WidthSet { width: 700. });
        assert_eq!(r.next_batch().unwrap(), [WorkspaceOp::WidthSet { width: 700. }]);
        assert_eq!(r.doc.as_ref().unwrap().width, 700.);
    }

    #[test]
    fn a_tab_moves_among_its_own() {
        let mut doc: WorkspaceState = serde_json::from_value(serde_json::json!({
            "swapped": false, "width": 600, "layouts": {},
            "tabs": [
                { "id": "x", "type": "files", "title": "", "owner": "b" },
                { "id": "a", "type": "files", "title": "", "owner": "o" },
                { "id": "p", "type": "files", "title": "", "owner": "z", "pinned": true },
                { "id": "c", "type": "files", "title": "", "owner": "o" },
                { "id": "d", "type": "files", "title": "", "owner": "o" }
            ]
        }))
        .unwrap();
        assert!(move_tab(&mut doc, "o", "d", "a"));
        let ids: Vec<&str> = doc.tabs.iter().map(|t| t.id.as_str()).collect();
        // The panel's slots keep their places among every tab; its order is p, d, a, c.
        assert_eq!(ids, ["x", "p", "d", "a", "c"]);
        // A pinned tab never moves among the chat's own.
        assert!(!move_tab(&mut doc, "o", "p", "a"));
        assert_eq!(doc.tabs[1].id, "p");
    }

    /// A hide leaves the window with the virgin tabs it is still opening something in kept, and
    /// names the ones the core discards: never a saved address (no `browser.tabId`), an offline
    /// page, a pinned tab, a file, a tool or a legacy new tab without the mark.
    #[test]
    fn a_hide_keeps_what_is_in_use_and_discards_only_virgin_tabs() {
        let doc: WorkspaceState = serde_json::from_value(json!({
            "width": 600,
            "layouts": { "c": { "open": true, "view": "side", "active": "v1" } },
            "tabs": [
                { "id": "saved", "type": "browser", "title": "Docs", "owner": "c", "browser": { "conversationId": "c", "url": "https://example.com/" } },
                { "id": "offline", "type": "browser", "title": "Off", "owner": "c", "browser": { "tabId": "p", "conversationId": "c" } },
                { "id": "pin", "type": "browser", "title": "Nuova scheda", "owner": "c", "pinned": true, "virgin": true },
                { "id": "file", "type": "files", "title": "a.rs", "owner": "c", "file": { "path": "a.rs" } },
                { "id": "term", "type": "terminal", "title": "Terminale", "owner": "c" },
                { "id": "legacy", "type": "browser", "title": "Nuova scheda", "owner": "c" },
                { "id": "v1", "type": "browser", "title": "Nuova scheda", "owner": "c", "virgin": true },
                { "id": "typing", "type": "browser", "title": "Nuova scheda", "owner": "c", "virgin": true },
                { "id": "other", "type": "browser", "title": "Nuova scheda", "owner": "d", "virgin": true }
            ]
        }))
        .unwrap();
        let (op, gone) = hide_with_keep(json!({ "type": "tabs.hide", "owner": "c" }), Some(&doc), |id| id == "typing");
        assert_eq!(op, json!({ "type": "tabs.hide", "owner": "c", "keep": ["typing"] }));
        assert_eq!(gone, ["v1"]);
        // Nothing in use: the operation leaves as it came, wire-compatible with an older core.
        let (op, gone) = hide_with_keep(json!({ "type": "tabs.hide", "owner": "c" }), Some(&doc), |_| false);
        assert_eq!(op, json!({ "type": "tabs.hide", "owner": "c" }));
        assert_eq!(gone, ["v1", "typing"]);
        // Any other operation is untouched.
        let other = json!({ "type": "tabs.show", "owner": "c", "id": "x" });
        assert_eq!(hide_with_keep(other.clone(), Some(&doc), |_| true), (other, Vec::new()));
    }
}
