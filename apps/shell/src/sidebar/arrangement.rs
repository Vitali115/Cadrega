//! The sidebar's arrangement, held by the core for every window and changed by operations
//! (docs/shell.md, "State"). The window keeps a copy (crates/sidebar's `Replica`): a change
//! shows at once and travels as `sidebar.apply`; the core's `sidebar` push, and its answer to
//! `sidebar.get`, replace the copy with this window's unshown operations on top. The shown
//! copy is `model.sidebar`, which the rest of the window reads.
use crate::shell::Shell;
use cadrega_core_client::{Error, SidebarState};
use cadrega_sidebar::SidebarOp;
use gpui::Context;
use std::time::Duration;

/// What the window says for a refusal. «Per dopo»'s are the pages' and the core's words, word for
/// word (packages/contracts sidebar-state.ts `SIDEBAR_REFUSAL_WORDS`; the test below reads them).
pub(crate) fn refusal_word(code: &str) -> &str {
    match code {
        "pin_archived" => cadrega_i18n::t("shell.sidebar.restoreTheChatBeforePinning"),
        "pins_full" => cadrega_i18n::t("shell.sidebar.youAlreadyHave500Pinned"),
        "archived_full" => cadrega_i18n::t("shell.sidebar.youAlreadyHave5000"),
        "later_archived" => cadrega_i18n::t("shell.sidebar.thisChatIsArchivedRestore"),
        "later_full" => cadrega_i18n::t("shell.sidebar.youAlreadyHave500Chats"),
        "later_unsaveable" => cadrega_i18n::t("shell.sidebar.botsGroupsAndHiddenChats"),
        "stale" => cadrega_i18n::t("shell.sidebar.theListChangedReopenThe"),
        "wrong_chat" => cadrega_i18n::t("shell.sidebar.theRequestIsForAnother"),
        "wrong_run" => cadrega_i18n::t("shell.sidebar.theTurnChanged"),
        "gone" | "not-in-catalog" => cadrega_i18n::t("shell.sidebar.theChatIsNoLonger"),
        "conflict" | "revision" => cadrega_i18n::t("shell.sidebar.theChatChangedReopenThe"),
        "state" => cadrega_i18n::t("shell.sidebar.thisChangeIsntAllowedFor"),
        "option" => cadrega_i18n::t("shell.sidebar.thisOptionIsntAvailable"),
        "not-paired" => cadrega_i18n::t("shell.sidebar.computerNotPaired"),
        "unreachable" => cadrega_i18n::t("shell.sidebar.computerUnreachable"),
        "limit" => cadrega_i18n::t("shell.sidebar.tooManyRequestsInProgress"),
        _ => cadrega_i18n::t("shell.sidebar.theComputerDeclinedTheChange"),
    }
}

/// A batch that cannot reach the core is sent again, for about half a minute. Sending one
/// twice is harmless: every operation sets what it says.
const ATTEMPTS: u32 = 10;

/// Applies `op` to the window's arrangement and sends it to the core. On another Computer, what
/// it sends never changes that Computer's «Per dopo» (later.rs `keeping`).
pub fn arrange(shell: &mut Shell, op: SidebarOp, cx: &mut Context<Shell>) {
    for op in super::later::keeping(op, &shell.sidebar.replica.doc, super::later::offered()) {
        arrange_one(shell, op, cx);
    }
}

fn arrange_one(shell: &mut Shell, op: SidebarOp, cx: &mut Context<Shell>) {
    // The chrome sets off from the moment it is asked, as the web build's from its key.
    let asked = matches!(op, SidebarOp::SetHidden { .. } | SidebarOp::SetBots { .. });
    if let Some(code) = cadrega_sidebar::op_refusal(&shell.sidebar.replica.doc, &op) {
        shell.sidebar.notice = Some((None, refusal_word(code).into()));
        cx.notify();
        return;
    }
    if !shell.sidebar.replica.apply(op) {
        return;
    }
    if asked {
        shell.chrome_motion.asked = Some(std::time::Instant::now());
    }
    publish(shell);
    cx.notify();
    flush(shell, cx);
}

/// The arrangement the core sent (a push, a read), at its revision; `client_id` is the
/// window whose batch made it. Answers whether it was newer than the copy, and so shown.
pub fn receive(shell: &mut Shell, doc: SidebarState, revision: u64, client_id: Option<&str>) -> bool {
    let own = shell.model.as_ref().map(|m| m.client.client_id().to_string()).unwrap_or_default();
    let newer = shell.sidebar.replica.receive(doc, revision, client_id, &own);
    if newer {
        publish(shell);
    }
    newer
}

fn publish(shell: &mut Shell) {
    if let Some(model) = shell.model.as_mut() {
        model.sidebar = Some(shell.sidebar.replica.doc.clone());
    }
    // The moveset walks the list as it now shows.
    shell.refresh_order();
}

fn flush(shell: &mut Shell, cx: &mut Context<Shell>) {
    // Without a core (a fixture), the window is its own: what it does is what holds.
    if shell.core.is_none() {
        let own = shell.model.as_ref().map(|m| m.client.client_id().to_string()).unwrap_or_default();
        while shell.sidebar.replica.next_batch().is_some() {
            shell.sidebar.revision += 1;
            let (doc, revision) = (shell.sidebar.replica.doc.clone(), shell.sidebar.revision);
            receive(shell, doc, revision, Some(&own));
            shell.sidebar.replica.sent(revision);
        }
        return;
    }
    let Some(ops) = shell.sidebar.replica.next_batch() else { return };
    let Some(client) = shell.model.as_ref().map(|m| m.client.clone()) else { return };
    let values: Vec<serde_json::Value> = ops.iter().filter_map(|op| serde_json::to_value(op).ok()).collect();
    cx.spawn(async move |this, cx| {
        let mut attempt = 1;
        let answer = loop {
            match client.sidebar_apply(values.clone()).await {
                Err(Error::Connection(_)) if attempt < ATTEMPTS => {
                    cx.background_executor().timer(Duration::from_millis((250 << attempt).min(5000))).await;
                    attempt += 1;
                }
                answer => break answer,
            }
        };
        let reread = this
            .update(cx, |shell, cx| {
                let reread = match answer {
                    Ok(applied) => {
                        shell.sidebar.replica.sent(applied.revision);
                        false
                    }
                    Err(error) => {
                        // Refused, or the core is gone: the copy goes back to what the core holds.
                        eprintln!("sidebar: the core did not take {} change(s): {error}", ops.len());
                        if let Some(code) = error.refusal() { shell.sidebar.notice = Some((None, refusal_word(code).into())); }
                        shell.sidebar.replica.refused();
                        true
                    }
                };
                publish(shell);
                cx.notify();
                flush(shell, cx);
                reread.then(|| client.sidebar_get())
            })
            .ok()
            .flatten();
        if let Some(read) = reread {
            if let Ok(snapshot) = read.await {
                let _ = this.update(cx, |shell, cx| {
                    // A push may have brought that revision already: nothing new to draw.
                    if receive(shell, snapshot.sidebar, snapshot.revision, None) {
                        cx.notify();
                    }
                });
            }
        }
    })
    .detach();
}

#[cfg(test)]
mod tests {
    use super::refusal_word;

    /// A refused batch is read again; a push of the same revision that came first leaves the
    /// read nothing to show (no frame asked for it), and only a newer one is shown.
    #[test]
    fn a_reread_at_the_revision_a_push_already_brought_shows_nothing_new() {
        use cadrega_core_client::SidebarState;
        use gpui::AppContext;
        let mut cx = gpui::TestAppContext::single();
        let (helper, _wire) = crate::helper::Helper::piped();
        let shell = cx.new(|cx| crate::shell::Shell::new(helper, cx));
        shell.update(&mut cx, |s, _| {
            assert!(super::receive(s, SidebarState::default(), 5, Some("another window")), "the push");
            assert!(!super::receive(s, SidebarState::default(), 5, None), "the read again, same revision");
            assert!(!super::receive(s, SidebarState::default(), 4, None), "an older one");
            assert!(super::receive(s, SidebarState::default(), 6, None), "a newer one");
        });
    }

    /// The map the pages and the core take their refusal words from, read off its source file:
    /// each entry's key and its words, a JSON string as TypeScript writes them.
    fn contract_words() -> Vec<(String, String)> {
        let source = include_str!("../../../../packages/contracts/src/sidebar-state.ts");
        let from = source.find("export const SIDEBAR_REFUSAL_WORDS").expect("the map in sidebar-state.ts");
        let block = &source[from..];
        let block = &block[block.find("= {").expect("its body") + 3..block.find("\n};").expect("its end")];
        block.lines().map(str::trim).filter(|l| !l.is_empty()).map(|line| {
            let (key, words) = line.split_once(": ").unwrap_or_else(|| panic!("an entry «{line}»"));
            let words: String = serde_json::from_str(words.trim_end_matches(',')).unwrap_or_else(|e| panic!("the words of {key}: {e}"));
            (key.to_string(), words)
        }).collect()
    }

    /// «Per dopo»'s refusals say, word for word, what the pages and the core say: every `later_`
    /// entry of the map, and the three the window knows are all there.
    #[test]
    fn per_dopos_refusals_are_the_pages_words() {
        let words = contract_words();
        let later: Vec<_> = words.iter().filter(|(key, _)| key.starts_with("later_")).collect();
        let mut keys: Vec<&str> = later.iter().map(|(key, _)| key.as_str()).collect();
        keys.sort();
        assert_eq!(keys, ["later_archived", "later_full", "later_unsaveable"], "{words:?}");
        for (key, said) in later {
            assert_eq!(refusal_word(key), said, "{key}");
        }
    }

    /// A preset whose time passed while the menu stayed open: the pages' sentence (laterMenu.ts
    /// `LATER_PASSED`), word for word.
    #[test]
    fn a_passed_presets_words_are_the_pages() {
        let source = include_str!("../../../renderer/src/laterMenu.ts");
        let line = source.lines().find(|l| l.starts_with("export const LATER_PASSED = ")).expect("LATER_PASSED in laterMenu.ts");
        let said: String = serde_json::from_str(line["export const LATER_PASSED = ".len()..].trim_end_matches(';')).unwrap();
        assert_eq!(super::super::later::PASSED, said);
    }
}
