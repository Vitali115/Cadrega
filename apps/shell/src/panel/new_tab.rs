//! Start one local tab page on approach to "+". It has its final UUID and owner from
//! birth, but no workspace row, placement, input or browser page until the click.
//! Never reuse a previous tab's WebContents or change a page's authority.
use crate::header::new_id;
use crate::protocol::SurfaceQuery;
use crate::shell::{Shell, tab_surface};
use gpui::Context;
use std::time::Instant;

pub(crate) struct Prepared {
    pub(crate) id: String,
    owner: String,
    until: Instant,
}

impl Shell {
    pub(crate) fn prepare_new_tab(&mut self, cx: &mut Context<Self>) {
        if !self.in_sight() || crate::core::window().is_some() || self.is_bot(&self.current)
            || self.workspace.doc.is_none() || self.panel.prepared.is_some()
        {
            return;
        }
        let Some(owner) = self.current.local().map(str::to_owned) else { return };
        let (mut frame, _) = self.frame_for(&self.current);
        frame.panel_open = true;
        frame.moving = None;
        let Some(body) = frame.page_frame().regions().body else { return };
        let id = new_id();
        let page = tab_surface(&id);
        let query = SurfaceQuery::Tab { tab: id.clone(), conversation: owner.clone() };
        if !self.surfaces.try_open(&self.helper, &page, query, (body.w, body.h - super::browser::NAV)) { return; }
        self.surfaces.context(&self.helper, &page, serde_json::json!({"visible":false}));
        let until = cx.background_executor().now() + crate::surface_policy::policy().rest_after;
        self.panel.prepared = Some(Prepared { id, owner, until });
        cx.notify();
    }

    pub(crate) fn next_tab_id(&mut self, owner: &str) -> String {
        if self.panel.prepared.as_ref().is_some_and(|p| p.owner == owner) {
            return self.panel.prepared.take().unwrap().id;
        }
        new_id()
    }

    /// The ordinary surface timer also runs between frames, including in Panoramica.
    /// Drop an unused reservation before it could produce a thumbnail of a nonexistent tab.
    pub(crate) fn expire_new_tab(&mut self, now: Instant) -> Option<Instant> {
        let p = self.panel.prepared.as_ref()?;
        let page = tab_surface(&p.id);
        if self.current.local() == Some(p.owner.as_str()) && self.in_sight()
            && self.surfaces.has(&page) && now < p.until
        {
            return Some(p.until);
        }
        self.panel.prepared = None;
        self.surfaces.close(&self.helper, &page);
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{front::Front, helper::Helper};
    use gpui::AppContext;
    use serde_json::json;

    #[test]
    fn approach_opens_once_and_click_claims_the_same_page_only_in_its_chat() {
        let mut cx = gpui::TestAppContext::single();
        let (helper, _peer) = Helper::piped();
        let shell = cx.new(|cx| Shell::new(helper, cx));
        shell.update(&mut cx, |s, cx| {
            s.load_fixture(serde_json::from_value(json!({
                "selected":"new", "bootstrap":{"conversations":[],"approvals":[],"providers":[],"defaultCwd":"/test"},
                "workspace":{"tabs":[],"width":500,"layouts":{}}
            })).unwrap());
            s.current = Front::new_chat();
            s.frame.width = 1400.;
            s.frame.height = 900.;
            s.surfaces.test_ack_clean_closes();
            s.prepare_new_tab(cx);
            let id = s.panel.prepared.as_ref().unwrap().id.clone();
            let page = tab_surface(&id);
            let generation = s.surfaces.generation(&page).unwrap();
            s.prepare_new_tab(cx);
            assert!(s.workspace.doc.as_ref().unwrap().tabs.is_empty());
            assert_eq!(s.surfaces.ids().filter(|k| k.starts_with("tab:")).count(), 1);
            assert_eq!(s.surfaces.told(&page).unwrap()["visible"], false);
            assert_ne!(s.next_tab_id("other"), id);
            assert_eq!(s.new_tab(cx), id);
            assert_eq!(s.front_tab(), Some(id));
            assert_eq!(s.surfaces.generation(&page), Some(generation));
            let next = s.panel.prepared.as_ref().unwrap().id.clone();
            assert_eq!(s.new_tab(cx), next);
            assert_eq!(s.front_tab(), Some(next));
            assert_eq!(s.workspace.doc.as_ref().unwrap().tabs.len(), 2);
            assert_eq!(s.surfaces.ids().filter(|k| k.starts_with("tab:")).count(), 3);
            let spare = s.panel.prepared.as_ref().unwrap();
            let (due, unused) = (spare.until, tab_surface(&spare.id));
            assert_ne!(unused, page);
            assert_eq!(s.expire_new_tab(due), None);
            assert!(!s.surfaces.has(&unused));
            assert!(s.surfaces.has(&page));
            s.prepare_new_tab(cx);
            let page = tab_surface(&s.panel.prepared.as_ref().unwrap().id);
            s.current = Front::here("new:other").unwrap();
            assert!(s.expire_new_tab(cx.background_executor().now()).is_none());
            assert!(!s.surfaces.has(&page));
        });
        cx.quit();
    }
}
