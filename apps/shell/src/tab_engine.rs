//! The rules every panel's tabs follow, whoever owns them: a chat of this Mac's (its workspace,
//! workspace.rs, held to the core's reducer in packages/contracts/src/workspace-state.ts) and a
//! paired Computer's chat (remote_tab/layout.rs). One set of answers, written once, generic over
//! what a tab is (an id here, a `Kind` there), so both owners cannot drift apart:
//!
//! - **lastReal.** The real tab to come back to (one that served: never a virgin «+» tab, never
//!   the chat of the full view). Kept only while the tab in front is not itself real; absent,
//!   the tab in front is it (`last_real_after`).
//! - **Showing the tabs again** (side by side from the full view, the panel reopened): the tab in
//!   front stays; the chat gives its place to the last real tab, else to `fallback`
//!   (`front_on_show`).
//! - **Hiding** (one operation): the owner's virgin tabs go, and the tab to come back to is in
//!   front: the one that was if it stays, else the last real one, else the one before the gone
//!   one's place, else the last (`hide`).
//! - **Closing**: the tab before the closed one comes in front, else the next; none left, the
//!   chat has the window again (`after_close`).

/// The real tab to keep once `active` is in front: none while `active` is real (it is the one);
/// else the real tab that was in front, else the one kept before. Only a tab still in `tabs` and
/// still real is kept. `None` for `active` and `front` is the chat of the full view.
pub fn last_real_after<T: PartialEq + Clone>(front: Option<&T>, kept: Option<&T>, active: Option<&T>, tabs: &[T], real: impl Fn(&T) -> bool) -> Option<T> {
    let ok = |t: Option<&T>| t.filter(|t| tabs.contains(t) && real(t)).cloned();
    if ok(active).is_some() {
        return None;
    }
    ok(front).or_else(|| ok(kept))
}

/// The last real tab, if it is still in `tabs` and still real.
pub fn come_back<T: PartialEq + Clone>(last_real: Option<&T>, tabs: &[T], real: impl Fn(&T) -> bool) -> Option<T> {
    last_real.filter(|t| tabs.contains(t) && real(t)).cloned()
}

/// The tab in front when the tabs show again: the one that was (`active`, `None` the chat) if it
/// is still a tab; else the last real one; else `fallback` (the last tab locally, the first for a
/// paired chat, as each always had).
pub fn front_on_show<T: PartialEq + Clone>(active: Option<&T>, last_real: Option<&T>, tabs: &[T], real: impl Fn(&T) -> bool, fallback: Option<T>) -> Option<T> {
    if let Some(a) = active.filter(|a| tabs.contains(a)) {
        return Some(a.clone());
    }
    come_back(last_real, tabs, real).or(fallback)
}

/// A hide: the tabs that stay and the one in front then. `virgin`: the tabs the hide discards
/// (the owner's virgin tabs, never one in use); `active` `None` is the chat of the full view.
pub fn hide<T: PartialEq + Clone>(tabs: &[T], active: Option<&T>, last_real: Option<&T>, real: impl Fn(&T) -> bool, virgin: impl Fn(&T) -> bool) -> (Vec<T>, Option<T>) {
    let stay: Vec<T> = tabs.iter().filter(|t| !virgin(t)).cloned().collect();
    if stay.is_empty() {
        return (stay, None);
    }
    if let Some(a) = active.filter(|a| stay.contains(a)) {
        return (stay.clone(), Some(a.clone()));
    }
    if let Some(back) = come_back(last_real, &stay, &real) {
        return (stay, Some(back));
    }
    let at = active.and_then(|a| tabs.iter().position(|t| t == a));
    let before = at.and_then(|at| tabs[..at].iter().rev().find(|t| stay.contains(t)).cloned());
    let front = before.or_else(|| stay.last().cloned());
    (stay, front)
}

/// The tab in front after the tab at `index` of `before` closed, when it was the one in front:
/// the one before it, else the next; none when it was the last.
pub fn after_close<T: Clone>(before: &[T], index: usize) -> Option<T> {
    let rest: Vec<&T> = before.iter().enumerate().filter(|(i, _)| *i != index).map(|(_, t)| t).collect();
    if rest.is_empty() {
        return None;
    }
    Some(rest[index.saturating_sub(1).min(rest.len() - 1)].clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn the_chat_in_front_keeps_the_real_tab_and_a_real_tab_in_front_keeps_none() {
        let tabs = ids(&["a", "b", "v"]);
        let real = |t: &String| t != "v";
        let s = |x: &str| x.to_string();
        // A real tab in front: nothing kept, it is the one.
        assert_eq!(last_real_after(Some(&s("a")), None, Some(&s("b")), &tabs, real), None);
        // The chat comes in front from b: b is kept.
        assert_eq!(last_real_after(Some(&s("b")), None, None, &tabs, real), Some(s("b")));
        // Then a virgin tab: b still.
        assert_eq!(last_real_after(None, Some(&s("b")), Some(&s("v")), &tabs, real), Some(s("b")));
        // A kept tab that has gone is not kept.
        assert_eq!(last_real_after(None, Some(&s("x")), None, &tabs, real), None);
        // A virgin tab is never the one kept.
        assert_eq!(last_real_after(Some(&s("v")), None, None, &tabs, real), None);
    }

    #[test]
    fn showing_again_brings_back_the_real_tab_never_a_virgin_one() {
        let tabs = ids(&["a", "b", "v"]);
        let real = |t: &String| t != "v";
        let s = |x: &str| x.to_string();
        assert_eq!(front_on_show(None, Some(&s("a")), &tabs, real, tabs.last().cloned()), Some(s("a")));
        assert_eq!(front_on_show(None, Some(&s("v")), &tabs, real, tabs.last().cloned()), Some(s("v")), "the fallback, the last, is what was before");
        assert_eq!(front_on_show(Some(&s("b")), Some(&s("a")), &tabs, real, None), Some(s("b")));
        assert_eq!(front_on_show(None, None, &tabs, real, tabs.first().cloned()), Some(s("a")));
    }

    #[test]
    fn a_hide_drops_the_virgin_tabs_and_brings_back_the_last_real_one() {
        let tabs = ids(&["a", "b", "v1", "c", "v2"]);
        let virgin = |t: &String| t.starts_with('v');
        let real = |t: &String| !t.starts_with('v');
        let s = |x: &str| x.to_string();
        // A virgin tab in front, b the last real one.
        assert_eq!(hide(&tabs, Some(&s("v2")), Some(&s("b")), real, virgin), (ids(&["a", "b", "c"]), Some(s("b"))));
        // A real tab in front stays.
        assert_eq!(hide(&tabs, Some(&s("c")), None, real, virgin).1, Some(s("c")));
        // Nothing kept: the one before the gone one's place.
        assert_eq!(hide(&tabs, Some(&s("v1")), None, real, virgin).1, Some(s("b")));
        assert_eq!(hide(&ids(&["v1", "a"]), Some(&s("v1")), None, real, virgin).1, Some(s("a")));
        // The chat in front: the last real one, else the last.
        assert_eq!(hide(&tabs, None, Some(&s("a")), real, virgin).1, Some(s("a")));
        assert_eq!(hide(&tabs, None, None, real, virgin).1, Some(s("c")));
        // Only virgin tabs: none left, none in front.
        assert_eq!(hide(&ids(&["v1", "v2"]), Some(&s("v1")), None, real, virgin), (Vec::new(), None));
    }

    #[test]
    fn a_close_brings_the_one_before_and_the_last_leaves_none() {
        let tabs = ids(&["a", "b", "c"]);
        assert_eq!(after_close(&tabs, 1), Some("a".to_string()));
        assert_eq!(after_close(&tabs, 0), Some("b".to_string()));
        assert_eq!(after_close(&ids(&["a"]), 0), None);
    }
}
