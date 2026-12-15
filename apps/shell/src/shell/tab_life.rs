use super::*;
use cadrega_core_client::TabKind;

impl Shell {
    /// Run after placement and keyboard routing, including during a long stay in Panoramica.
    pub(super) fn retire_tab_pages(&mut self, ahead: Option<&[String]>, now: Instant, closable: &[TabKind]) -> Option<Instant> {
        // The ordinary allocator has already enforced the historical bound.
        if closable.is_empty() { return None; }
        let doc = self.model.as_ref()?.workspace.as_ref()?;
        let tab_away = crate::surface_policy::policy().tab_away;
        // Panoramica places its own windows and skips the ordinary prewarm. Preserve the
        // same likely next tabs there, without opening any page simply to reserve it.
        let reserved;
        let ahead = match ahead {
            Some(ids) => ids,
            None => {
                reserved = self.swipe_ahead().iter().filter_map(ChatKey::here_id).filter_map(|owner| {
                    let panel = panel(doc, owner);
                    panel.active.filter(|id| panel.open && id != CHAT_TAB)
                }).collect::<Vec<_>>();
                &reserved
            }
        };
        let open: Vec<_> = self.surfaces.ids().filter(|id| id.starts_with("tab:")).cloned().collect();
        let mut next: Option<Instant> = None;
        for id in open {
            let tab = &id["tab:".len()..];
            let mut rows = doc.tabs.iter().filter(|t| t.id == tab).peekable();
            // Only a surviving, certified row can gain an earlier close. The ordinary
            // allocator, at its original cadence, removes pages outside the historical bound.
            if rows.peek().is_none() { continue; }
            // A duplicate id can name rows of different kinds/owners. Every possible owner
            // must be eligible, or the one real document stays. Browser control uses page ids.
            let in_front = rows.clone().any(|t| t.pinned == Some(true) || t.owner.as_deref().is_some_and(|owner| Some(owner) == self.current.local()));
            let protect = in_front || rows.any(|t| {
                let owner = t.owner.as_deref();
                !closable.contains(&t.kind) || owner.is_none()
                    || self.spaces.iter().any(|space| space.local().is_some_and(|id| Some(id) == owner))
                    || browser_page(t).is_some_and(|p| self.agent_pages.contains(&p))
            }) || self.pages.get(&id).is_some_and(|page| page.controlled)
                || self.surfaces.browser_of(&id).flatten().is_some_and(|page| self.agent_pages.contains(page))
                || self.surfaces.placed(&id).is_some() || ahead.iter().any(|id| id == tab);
            if protect {
                self.surfaces.keep_tab(&id, in_front, now);
                continue;
            }
            // Every certified tab gets its full return window after its chat leaves.
            if let Some(due) = self.surfaces.close_unused(&self.helper, &id, false, now, tab_away, None) {
                next = Some(next.map_or(due, |at| at.min(due)));
            }
        }
        next
    }
}


#[cfg(test)]
mod base;

#[cfg(test)]
mod tests {
    use super::*;

    /// Give the original and current allocators the same open pages. Observe them on the
    /// first ordinary frame, at the expiry without another placement, and on the next frame.
    #[test]
    fn tab_residency_keeps_the_base_bound_for_every_kind() {
        use std::collections::BTreeSet;
        let run = |base: bool, kind: &str, settled: bool| {
            let mut cx = gpui::TestAppContext::single();
            let (helper, mut wire) = Helper::piped();
            let drain = std::thread::spawn(move || std::io::copy(&mut wire, &mut std::io::sink()).unwrap());
            let shell = cx.new(|cx| Shell::new(helper, cx));
            let kept = shell.update(&mut cx, |s, _| {
                let owners: Vec<_> = (0..6).map(|i| format!("20000000-0000-4000-8000-{i:012}")).collect();
                let mut rows = Vec::new();
                let mut layouts = serde_json::Map::new();
                for (owner, (group, count)) in owners.iter().zip([("current",9),("ahead",2),("rest",9),("older",9),("seen",8),("side",2)]) {
                    for i in 1..=count {
                        let id = format!("{group}{i}");
                        rows.push(json!({"id":id,"owner":owner,"type":kind}));
                        s.surfaces.open(&s.helper, &tab_surface(&id), SurfaceQuery::Tab { tab:id, conversation:owner.clone() }, (500.,400.));
                    }
                    layouts.insert(owner.clone(), json!({"open":true,"view":"side","active":format!("{group}1")}));
                }
                s.surfaces.test_ack_clean_closes();
                s.surfaces.open(&s.helper, &chat_surface(&owners[5]), SurfaceQuery::Chat { conversation: owners[5].clone() }, (500.,400.));
                s.load_fixture(serde_json::from_value(json!({"selected":owners[0],
                    "bootstrap":{"conversations":[],"approvals":[],"providers":[],"defaultCwd":"/test"},
                    "workspace":{"swapped":false,"width":400,"tabs":rows,"layouts":layouts}})).unwrap());
                s.current = Front::here(&owners[0]).unwrap();
                s.order = owners[..2].iter().map(|id| ChatKey::here(id).unwrap()).collect();
                s.rested = owners[2..4].iter().map(|id| ChatKey::here(id).unwrap()).collect();
                s.tabs_seen = std::iter::once("removed".into()).chain((1..=8).map(|i| format!("seen{i}"))).collect();
                let now = Instant::now();
                s.rested_at = settled.then_some(now - Duration::from_secs(2));
                let certified = [TabKind::Media];
                let snapshot = |s: &Shell| -> BTreeSet<String> {
                    s.surfaces.ids().filter_map(|id| id.strip_prefix("tab:")).map(str::to_owned).collect()
                };
                let mut ahead = vec![];
                if base { s.keep_tabs_at_acd70486(); }
                else {
                    ahead = s.keep_tabs();
                    s.retire_tab_pages(Some(&ahead), now, &certified);
                }
                let initial = snapshot(s);
                let at = now + crate::surface_policy::policy().tab_away;
                if !base { s.retire_tab_pages(Some(&ahead), at, &certified); }
                let expired = snapshot(s);
                if base { s.keep_tabs_at_acd70486(); }
                else {
                    let ahead = s.keep_tabs();
                    s.retire_tab_pages(Some(&ahead), at, &certified);
                }
                [initial, expired, snapshot(s)]
            });
            drop(shell);
            cx.quit();
            drain.join().unwrap();
            kept
        };
        for settled in [false, true] {
            let base = run(true, "files", settled);
            let files = run(false, "files", settled);
            let media = run(false, "media", settled);
            assert_eq!(base, run(true, "media", settled));
            for (i, original) in base.iter().enumerate() {
                assert_eq!(&files[i], original, "unproved, settled={settled}, moment={i}");
                assert!(media[i].is_subset(original), "proved, settled={settled}, moment={i}");
            }
            assert!(base[0].contains("seen6") && !base[0].contains("seen7"));
            assert!(base[0].contains("rest8") && !base[0].contains("rest9"));
            assert!(base[0].contains("side1") && !base[0].contains("side2"));
            assert!(base[0].contains("ahead1") && !base[0].contains("ahead2"));
            assert_eq!(base[0].contains("current8"), settled);
            assert_eq!(media[0], base[0], "no earlier close of any kind on departure");
            assert!(!media[1].contains("rest2") && !media[1].contains("seen1"));
            assert!(media[0].contains("side1") && !media[1].contains("side1"));
            assert!(media[1].contains("ahead1"));
            eprintln!("settled={settled}: base / unproved / proved at placement, expiry and next ordinary frame: {:?} / {:?} / {:?}",
                base.each_ref().map(|v| v.len()), files.each_ref().map(|v| v.len()), media.each_ref().map(|v| v.len()));
        }
    }

    #[test]
    fn tab_expiry_checks_actual_owners_kind_and_every_protected_route() {
        let mut cx = gpui::TestAppContext::single();
        let (helper, _wire) = Helper::piped();
        let shell = cx.new(|cx| Shell::new(helper, cx));
        shell.update(&mut cx, |shell, _| {
            let here = "20000000-0000-4000-8000-000000000001";
            let left = "20000000-0000-4000-8000-000000000002";
            let space = "20000000-0000-4000-8000-000000000003";
            let old = "20000000-0000-4000-8000-000000000004";
            let mut rows = Vec::new();
            for (owner, list) in [(here, &["current"][..]), (left, &["rested", "prewarmed"][..]),
                (old, &["seen", "ahead", "keyboard", "visible", "uncertified", "driven", "duplicate", "pinned"][..]), (space, &["space"][..])] {
                for tab in list {
                    rows.push(json!({"id":tab,"type":if *tab == "uncertified" {"files"} else {"media"},"owner":owner, "pinned":*tab == "pinned"}));
                    shell.surfaces.open(&shell.helper, &tab_surface(tab), SurfaceQuery::Tab { tab: (*tab).into(), conversation: owner.into() }, (700., 400.));
                }
            }
            rows.push(json!({"id":"duplicate", "owner":old, "type":"terminal"}));
            let fixture = json!({
                "selected":here, "bootstrap":{"conversations":[],"approvals":[],"providers":[],"defaultCwd":"/test"},
                "workspace":{"swapped":false,"width":400,"tabs":rows,
                    "layouts":{(left):{"open":true,"view":"side","active":"rested"}}}
            });
            shell.load_fixture(serde_json::from_value(fixture).unwrap());
            shell.spaces = vec![Front::here(space).unwrap()];
            shell.rested = vec![ChatKey::here(left).unwrap()];
            shell.tabs_seen = vec!["seen".into(), "ahead".into()];
            shell.pages.insert(tab_surface("driven"), PageInfo { controlled:true, ..Default::default() });
            shell.surfaces.focused = Some(tab_surface("keyboard"));
            shell.surfaces.test_place(&tab_surface("visible"), true);

            let now = Instant::now();
            let delay = crate::surface_policy::policy().tab_away;
            assert_eq!(delay, Duration::from_secs(600));
            let ahead = ["ahead".to_string()];
            assert_eq!(shell.retire_tab_pages(Some(&ahead), now, &[]), None);
            assert_eq!(shell.surfaces.ids().count(), 12, "empty list closes nothing");
            let kinds = [TabKind::Media]; // a synthetic proof for this test only
            assert_eq!(shell.retire_tab_pages(Some(&ahead), now, &kinds), Some(now + delay));
            assert!(shell.surfaces.has(&tab_surface("prewarmed")), "the whole chat can be revisited during its grace");
            assert_eq!(shell.retire_tab_pages(Some(&ahead), now + delay - Duration::from_millis(1), &kinds), Some(now + delay));
            assert!(shell.surfaces.has(&tab_surface("prewarmed")), "still open one millisecond before its deadline");
            assert_eq!(shell.retire_tab_pages(Some(&ahead), now + delay, &kinds), None);
            for tab in ["seen","rested","prewarmed"] { assert!(!shell.surfaces.has(&tab_surface(tab)), "{tab}"); }
            for tab in ["current","ahead","keyboard","visible","pinned","uncertified","driven","duplicate","space"] {
                assert!(shell.surfaces.has(&tab_surface(tab)), "{tab}");
            }
            assert_eq!(shell.retire_tab_pages(Some(&[]), now + delay, &kinds), None);
            assert!(!shell.surfaces.has(&tab_surface("ahead")), "left long ago; the read-ahead has just moved");
        });
        cx.quit();
    }

    #[test]
    fn a_long_panoramica_visit_preserves_read_ahead_and_retires_unrelated_tabs() {
        let mut cx = gpui::TestAppContext::single();
        let (helper, _wire) = Helper::piped();
        let shell = cx.new(|cx| Shell::new(helper, cx));
        shell.update(&mut cx, |shell, _| {
            let here = "20000000-0000-4000-8000-000000000001";
            let next = "20000000-0000-4000-8000-000000000002";
            let old = "20000000-0000-4000-8000-000000000003";
            shell.load_fixture(serde_json::from_value(json!({
                "selected":here, "bootstrap":{"conversations":[],"approvals":[],"providers":[],"defaultCwd":"/test"},
                "workspace":{"swapped":false,"width":400,"tabs":[
                    {"id":"next","type":"media","owner":next},{"id":"left","type":"media","owner":old}],
                    "layouts":{(next):{"open":true,"view":"side","active":"next"}}}
            })).unwrap());
            shell.current = Front::here(here).unwrap();
            shell.order = vec![ChatKey::here(here).unwrap(), ChatKey::here(next).unwrap()];
            shell.tabs_seen = vec!["left".into()];
            for (tab, owner) in [("next",next),("left",old)] {
                shell.surfaces.open(&shell.helper, &tab_surface(tab), SurfaceQuery::Tab { tab:tab.into(), conversation:owner.into() }, (100.,100.));
            }
            let now = Instant::now();
            let due = now + crate::surface_policy::policy().tab_away;
            assert_eq!(shell.retire_tab_pages(None, now, &[TabKind::Media]), Some(due));
            assert_eq!(shell.retire_tab_pages(None, due, &[TabKind::Media]), None);
            assert!(shell.surfaces.has("tab:next"));
            assert!(!shell.surfaces.has("tab:left"));
        });
        cx.quit();
    }
    #[test]
    fn lettura_p1_in_front_and_pinned_tabs_out_of_sight_rest_as_on_the_base() {
        let run = |base: bool| {
            let mut cx = gpui::TestAppContext::single();
            let (helper, mut wire) = Helper::piped();
            let drain = std::thread::spawn(move || std::io::copy(&mut wire, &mut std::io::sink()).unwrap());
            let shell = cx.new(|cx| Shell::new(helper, cx));
            let out = shell.update(&mut cx, |s, _| {
                let here = "20000000-0000-4000-8000-000000000001";
                let other = "20000000-0000-4000-8000-000000000002";
                let rows = vec![
                    json!({"id":"behind","owner":here,"type":"canvas"}),
                    json!({"id":"pinned","owner":other,"type":"files","pinned":true}),
                ];
                for (tab, owner) in [("behind", here), ("pinned", other)] {
                    s.surfaces.open(&s.helper, &tab_surface(tab), SurfaceQuery::Tab { tab: tab.into(), conversation: owner.into() }, (500., 400.));
                }
                s.load_fixture(serde_json::from_value(json!({"selected":here,
                    "bootstrap":{"conversations":[],"approvals":[],"providers":[],"defaultCwd":"/test"},
                    "workspace":{"swapped":false,"width":400,"tabs":rows}})).unwrap());
                s.current = Front::here(here).unwrap();
                s.tabs_seen = vec!["behind".into(), "pinned".into()];
                let now = Instant::now();
                let after = crate::surface_policy::policy().rest_after;
                let mut levels = Vec::new();
                for at in [now, now + after, now + 3 * after] {
                    if base { s.keep_tabs_at_acd70486(); }
                    else {
                        let ahead = s.keep_tabs();
                        // The production list (surface-policy.json) is empty; with it the same.
                        s.retire_tab_pages(Some(&ahead), at, &crate::surface_policy::policy().closable_tab_kinds);
                    }
                    s.surfaces.sight(&s.helper, at, after);
                    levels.push((s.surfaces.has("tab:behind"), s.surfaces.is_resting("tab:behind"), s.surfaces.has("tab:pinned"), s.surfaces.is_resting("tab:pinned")));
                }
                levels
            });
            drop(shell);
            cx.quit();
            drain.join().unwrap();
            out
        };
        let base = run(true);
        let head = run(false);
        eprintln!("LETTURA P1 (open behind, resting behind, open pinned, resting pinned) at 0, 10 s, 30 s: base {base:?} / head {head:?}");
        assert_eq!(base.last(), Some(&(true, true, true, true)), "the base rests both");
        assert_eq!(head, base, "this branch keeps them `near` for ever");
    }

}
