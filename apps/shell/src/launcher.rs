//! The launcher: a new chat on this Mac or on a paired Computer, chosen in the new chat's page's
//! «Lavora in» (docs/connect.md, «Una chat nuova su un altro Computer»). Its rules are conditions
//! of the moment they are asked, never a memory: what the window is going to (`destination`), who
//! may ask for a new chat (`may_ask`), which Computers are offered (`may_offer`), and whether the
//! chat a launcher made comes in front when its page says so (`lands`).
mod choice;
mod record;
mod relations;
pub(crate) use relations::Relations;
pub(crate) use choice::{Intent,Visit};
pub(crate) use record::{computer, Entry, Folder, MatchFrom, Record};
use crate::broker::model::ComputerEntry;
use crate::front::{Front, Pin};

/// Where the window is going: the destination of a switch under way if there is one (the person's
/// latest choice), else the chat in front.
pub fn destination(current: &Front, pending: Option<Front>) -> Front {
    pending.unwrap_or_else(|| current.clone())
}

/// Whether a composer page shows the launcher, by the window's destination: `page` None for this
/// Mac's composer page, Some(pin) for that Computer's; the destination a new chat of that page's
/// Computer. A page showing one of its chats, or one the window is leaving, does not.
pub fn shows_launcher(destination: &Front, page: Option<&Pin>) -> bool {
    matches!(destination, Front::Draft(computer, _) if computer.pin() == page)
}

/// Whether a page may ask for a new chat (`chat.new`): only with the single window's chip on (the
/// switch on, the Connect client and the broker up: `Shell::launcher_on`), and only the composer
/// page that shows the launcher now. Settings, a page showing a chat, any other page: never.
pub fn may_ask(chip_on: bool, destination: &Front, page: Option<&Pin>) -> bool {
    chip_on && shows_launcher(destination, page)
}

/// Whether a request on this Mac's helper's channel comes from its composer page (Settings and
/// every other page are not the launcher's).
pub fn local_asker(from: &str) -> bool {
    from == crate::column::COMPOSER
}

/// Whether «Lavora in» offers a paired Computer, and a new chat may be asked there: paired and not
/// retired, not hidden from the sidebar («Nascondi»), not being forgotten («Dimentica» under way).
pub fn may_offer(entry: &ComputerEntry, hidden: bool, leaving: bool) -> bool {
    !crate::paired::retired(entry) && !hidden && !leaving
}

/// Whether the chat a launcher of `pin` made comes in front when its page says `conversation.created`
/// (the conductor's (B)): the window's destination still that launcher, and that Computer's catalog
/// listing the chat at that moment (`listed`, `may_come`). A choice the person made meanwhile, under
/// way or done, is never replaced.
pub fn lands(destination: &Front, pin: &Pin, listed: bool) -> bool {
    listed && destination.draft_on() == Some(pin)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::front::{ChatKey, Computer};

    fn pin(c: char) -> Pin {
        Pin::new(&c.to_string().repeat(43)).unwrap()
    }
    fn chat_on(p: &Pin, id: &str) -> Front {
        Front::Chat(ChatKey::new(Computer::Paired(p.clone()), id).unwrap())
    }

    /// The reviewer's probe (guscio-launch-requests.rs, late Created): Studio's launcher still drawn,
    /// the person already on its way to this Mac's chat A when Studio's page says Created(x), x in its
    /// catalog: nothing comes in front. With no switch under way, the launcher in front: it lands.
    #[test]
    fn a_late_created_never_replaces_a_choice_already_made() {
        let k = pin('A');
        let launcher = Front::new_chat_on(k.clone());
        let a = Front::here("a").unwrap();
        assert!(!lands(&destination(&launcher, Some(a.clone())), &k, true));
        assert!(!lands(&destination(&a, None), &k, true));
        assert!(lands(&destination(&launcher, None), &k, true));
        // Going to the launcher (a switch under way to it): the destination is the launcher.
        assert!(lands(&destination(&a, Some(launcher.clone())), &k, true));
        // Not listed yet: it stays on the launcher.
        assert!(!lands(&destination(&launcher, None), &k, false));
        // Another Computer's launcher, or this Mac's: not that chat's.
        assert!(!lands(&destination(&Front::new_chat_on(pin('B')), None), &k, true));
        assert!(!lands(&destination(&Front::new_chat(), None), &k, true));
    }

    /// The reviewer's probes (an existing chat's page, Settings): only the composer page that shows
    /// the launcher now may ask, with the chip on.
    #[test]
    fn only_the_page_showing_the_launcher_may_ask_for_a_new_chat() {
        let k = pin('A');
        let launcher = Front::new_chat_on(k.clone());
        // Studio's page showing one of its chats: never (it opened this Mac's launcher before).
        assert!(!may_ask(true, &chat_on(&k, "x"), Some(&k)));
        // Studio's page showing its launcher: yes; not once the person chose this Mac's chat A.
        assert!(may_ask(true, &launcher, Some(&k)));
        assert!(!may_ask(true, &destination(&launcher, Some(Front::here("a").unwrap())), Some(&k)));
        // Another Computer's page for Studio's launcher, or this Mac's page for it: never.
        assert!(!may_ask(true, &launcher, Some(&pin('B'))));
        assert!(!may_ask(true, &launcher, None));
        // This Mac's page showing this Mac's new chat (or a «+» space's): yes; a chat of this Mac: no.
        assert!(may_ask(true, &Front::new_chat(), None));
        assert!(may_ask(true, &Front::here("new:1763550000").unwrap(), None));
        assert!(!may_ask(true, &Front::here("a").unwrap(), None));
        assert!(!may_ask(true, &Front::new_chat(), Some(&k)));
        // The chip off (the switch off, no broker): nobody, not even this Mac's page.
        assert!(!may_ask(false, &Front::new_chat(), None));
        assert!(!may_ask(false, &launcher, Some(&k)));
        // On this Mac's channel only its composer page: Settings never.
        assert!(local_asker("composer"));
        for from in ["settings", "overlay", "chat:a", "tab:t", "notch", &format!("composer@{k}")] {
            assert!(!local_asker(from), "{from}");
        }
    }
}
