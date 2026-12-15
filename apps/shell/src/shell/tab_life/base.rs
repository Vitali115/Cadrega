//! Test oracle: Shell::keep_tabs copied from acd70486. Only its method name and the two
//! read-ahead API signatures are adapted to this checkout. The selection and close are verbatim.
use super::*;

impl Shell {
    pub(super) fn keep_tabs_at_acd70486(&mut self) {
        let ready = self.rested_at.is_some_and(|t| t.elapsed() > Duration::from_secs(1));
        let Some(doc) = self.model.as_ref().and_then(|m| m.workspace.as_ref()) else { return };
        let named: std::collections::HashSet<String> = doc.tabs.iter().filter_map(browser_page).collect();
        self.panel.browser.closed(&named);
        let Some(doc) = self.model.as_ref().and_then(|m| m.workspace.as_ref()) else { return };
        let exists = |id: &str| doc.tabs.iter().any(|t| t.id == id);
        let mut wanted: Vec<String> = self.tabs_seen.iter().filter(|t| exists(t)).take(6).cloned().collect();
        // The two chats rested on last keep their tabs open, the one being left included (a
        // switch waiting is no rest): going back opened them all again, a page each, every
        // time (the person walks back and forth).
        for chat in self.rested.iter().filter_map(ChatKey::here_id) {
            wanted.extend(panel(doc, chat).tabs.iter().take(8).map(|t| t.id.clone()));
        }
        // A paired Computer's chat has no tabs here: nothing of it rests among them.
        if let (true, Some(owner)) = (ready, self.current.local().map(str::to_string)) {
            if let Some(key) = self.current.chat().cloned().filter(|k| self.rested.first() != Some(k)) {
                self.rested.retain(|c| *c != key);
                self.rested.insert(0, key);
                self.rested.truncate(2);
            }
            let Some(doc) = self.model.as_ref().and_then(|m| m.workspace.as_ref()) else { return };
            let panel = panel(doc, &owner);
            let size = self.frame_for(&self.current.clone()).0.regions().body.map(|b| (b.w, b.h));
            for tab in panel.tabs.iter().take(8) {
                wanted.push(tab.id.clone());
                if let Some(size) = size {
                    self.ensure_tab(&tab.clone(), &owner, size);
                }
            }
        }
        // The chats a swipe brings in next, their tab in front opened before they come: three
        // the way the walk goes, one the other. Opened as its chat crosses, a tab's page (a
        // renderer starting, or a browser page resuming) is what weighed on the fourth and
        // fifth swipe in a row (the person, 2026-11-07), past what the chats kept had open.
        let awake: Vec<_> = self.awake_ahead().into_iter().map(|(key, _)| key).collect();
        for key in self.swipe_ahead() {
            let chat = Front::Chat(key.clone());
            let (frame, panel) = self.frame_for(&chat);
            let Some(active) = panel.active.clone().filter(|a| panel.open && a != CHAT_TAB) else { continue };
            let Some(tab) = panel.tabs.iter().find(|t| t.id == active).cloned() else { continue };
            let regions = frame.regions();
            let Some(body) = regions.body else { continue };
            let h = if matches!(tab.kind, cadrega_core_client::TabKind::Browser) { body.h - NAV } else { body.h };
            let Some(owner) = chat.local().map(str::to_string) else { continue };
            self.ensure_tab(&tab, &owner, (regions.laid.unwrap_or(body.w), h));
            // Awake for it when it is near (`awake_ahead`): a page out of sight rests after
            // `REST_AFTER`, and one farther along the walk wakes in the calm between swipes.
            if awake.contains(&key) {
                self.surfaces.keep_awake( &tab_surface(&active));
            }
            wanted.push(active);
        }
        let Some(doc) = self.model.as_ref().and_then(|m| m.workspace.as_ref()) else { return };
        for chat in self.surfaces.ids().filter_map(|id| id.strip_prefix("chat:")).map(String::from).collect::<Vec<_>>() {
            if let Some(active) = panel(doc, &chat).active.filter(|a| a != CHAT_TAB) {
                wanted.push(active);
            }
        }
        let open: Vec<String> = self.surfaces.ids().filter(|id| id.starts_with("tab:")).cloned().collect();
        for id in open {
            if !wanted.iter().any(|t| tab_surface(t) == id) {
                if crate::switches::shell_debug().is_some() {
                    let tail = |c: &str| c.chars().rev().take(4).collect::<String>().chars().rev().collect::<String>();
                    eprintln!("close tab {id} (in front {}, ahead {:?})", tail(&self.current.text()), self.swipe_ahead().iter().map(|c| tail(&c.text())).collect::<Vec<_>>());
                }
                self.surfaces.close(&self.helper, &id);
            }
        }
    }
}
