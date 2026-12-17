//! What a timeline serves: everything for this Mac's chats; for a paired Computer's chat, read
//! only (`.test-data/connect/guscio-centrale.md`, §9, §19.2-§19.8). One allow-list per kind of
//! thing a timeline does, here and nowhere else: what a press may do (`hit`, `button`, `link`),
//! what it may ask of the window (`event`), and what it reads besides its records (`media`,
//! `history`). A control it does not serve is not drawn as one (no hover, no pointer, no icon
//! button) and does nothing pressed; an event it does not serve is never emitted, and the shell
//! refuses it again (paired.rs).
use super::blocks::Action as Button;
use super::links::LinkTarget;
use super::native::Event;
use super::worklog::out::HitKind;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Serves {
    /// This Mac's chats: everything.
    #[default]
    All,
    /// A paired Computer's chat in S1: reading it, in memory.
    Reading,
}

impl Serves {
    pub fn reading(self) -> bool {
        self == Serves::Reading
    }

    /// A work log's control: for a reader, what changes only how the row reads here (a
    /// disclosure, a part, a page of a list, a scroller, a chapter kept in memory), copying what
    /// is shown, a chat its agent started (resolved in its Computer's catalog), an anchor.
    pub fn hit(self, kind: &HitKind) -> bool {
        match self {
            Serves::All => true,
            Serves::Reading => match kind {
                HitKind::Toggle { .. } | HitKind::Local(_) | HitKind::PlanExpand(_) | HitKind::Page { .. } | HitKind::Scroll(_) | HitKind::Chapter(_) => true,
                HitKind::Card { .. } | HitKind::CardMenu { .. } | HitKind::CardGo { .. } | HitKind::CardHead { .. } | HitKind::CardAction { .. } => true,
                HitKind::CopyAnswer(_) | HitKind::CopyPlan(_) | HitKind::Chat(_) | HitKind::Agent(_) | HitKind::Agents => true,
                HitKind::Url(url) => url.starts_with('#'),
                _ => false,
            },
        }
    }

    /// A block's button: copying, and an attached chat (resolved in its Computer's catalog).
    pub fn button(self, action: &Button) -> bool {
        match self {
            Serves::All => true,
            Serves::Reading => matches!(action, Button::CopyAnswer(_) | Button::CopyMessage(_) | Button::CopyCode { .. } | Button::OpenChatReference(_)),
        }
    }

    /// A link followed: for a reader, a place in the page only (no file, no evidence: they are
    /// another Computer's paths).
    pub fn link(self, target: &LinkTarget) -> bool {
        match self {
            Serves::All => !matches!(target, LinkTarget::None),
            Serves::Reading => matches!(target, LinkTarget::Address(url) if url.starts_with('#')),
        }
    }

    /// What the timeline asks of the window: for a reader, its focus, a chat to bring in front
    /// (an attached one, one its agent started) and a chapter's card. Never the Panoramica, a
    /// tab, the image viewer, a fork, a message's editor, an island's pointer or a view saved.
    pub fn event(self, event: &Event) -> bool {
        match self {
            Serves::All => true,
            Serves::Reading => matches!(event, Event::Focused | Event::OpenChatReference(_) | Event::OpenStarted { .. } | Event::ReaderPanel {..} | Event::Chapter { .. } | Event::CardMenu { .. } | Event::CardTip { .. } | Event::CardGo { .. }),
        }
    }

    /// Pictures, thumbnails and the stills of the pages agents showed: none for a reader in S1
    /// (§19.3: a lease cannot scope them to a chat yet); a quiet place stands for each.
    pub fn media(self) -> bool {
        self == Serves::All
    }

    /// A part's history and an answer's whole text read from it (`history`): this Mac's only.
    pub fn history(self) -> bool {
        self == Serves::All
    }

    /// A person's message opened in place in its editor (a page of this Mac's).
    pub fn edit(self) -> bool {
        self == Serves::All
    }
}

/// What a reader answers itself for the `bootstrap` its reducer asks after a cut or too many
/// pushes (crates/transcript `refresh`): the chats and their runs as its Computer's catalog says
/// them, which is all the reducer reads of it before it selects the chat again.
pub fn catalog_snapshot(catalog: Option<&[(String, Option<String>)]>) -> Result<serde_json::Value, String> {
    let Some(catalog) = catalog else { return Err("the Computer's catalog is not read yet".into()) };
    let conversations: Vec<serde_json::Value> = catalog.iter().map(|(id, run)| serde_json::json!({ "id": id, "runId": run })).collect();
    Ok(serde_json::json!({ "conversations": conversations }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reader_serves_reading_only() {
        let r = Serves::Reading;
        // Refused, whatever the press.
        for kind in [
            HitKind::Fork("r".into()),
            HitKind::Picture("p".into()),
            HitKind::Thumb { id: "p".into(), items: vec![] },
            HitKind::Review { run: "r".into(), path: None },
            HitKind::History { conversation: "c".into(), item: "i".into(), part: "p".into(), offset: Some(0) },
            HitKind::History { conversation: "c".into(), item: "i".into(), part: "p".into(), offset: None },
            HitKind::Url("https://example.com".into()),
            HitKind::Region("diff".into()),
            // The plan's arrow docks it in this Mac's Riepilogo: a reader keeps its plan in the chat.
            HitKind::PlanDock,
            HitKind::PlanZone,
        ] {
            assert!(!r.hit(&kind), "{kind:?}");
            assert!(Serves::All.hit(&kind));
        }
        for kind in [HitKind::Agent("e".into()), HitKind::Agents, HitKind::Toggle { key: "k".into(), aliases: vec![], open: false }, HitKind::CopyAnswer(vec![]), HitKind::Chat("c".into()), HitKind::Url("#fn-1".into()), HitKind::Chapter("r".into())] {
            assert!(r.hit(&kind), "{kind:?}");
        }
        assert!(!r.button(&Button::Fork("i".into())));
        assert!(r.button(&Button::CopyCode { block: "prose:i:0".into(), index: 0 }));
        assert!(r.button(&Button::CopyMessage("i".into())) && r.button(&Button::OpenChatReference(crate::references::Chip::test("c"))));
        assert!(!r.link(&LinkTarget::LocalFile { cwd: "/p".into(), path: "a".into() }));
        assert!(!r.link(&LinkTarget::Evidence("x".into())));
        assert!(r.link(&LinkTarget::Address("#a".into())));
        assert!(!r.media() && !r.history() && !r.edit());
    }

    #[test]
    fn a_reader_asks_the_window_only_the_allowed_events() {
        let r = Serves::Reading;
        assert!(r.event(&Event::Focused));
        assert!(r.event(&Event::OpenChatReference(crate::references::Chip::test("c"))));
        assert!(r.event(&Event::OpenStarted { chat: "c".into(), front: false }));
        assert!(r.event(&Event::Chapter { chat: "c".into(), run: None, anchor: None }));
        for event in [
            Event::EmptyClick,
            Event::OpenFile { cwd: "/".into(), path: "a".into() },
            Event::OpenReview { run: "r".into(), path: None },
            Event::OpenAgents,
            Event::OpenAgent { execution: "e".into(), name: "n".into() },
            Event::OpenImages { images: vec![], index: 0 },
            Event::OpenEvidence("/x".into()),
            Event::Fork { conversation: "c".into(), turn: None, item: None },
            Event::CycleView("c".into()),
            Event::EditOpened,
            Event::DockPlan("c".into()),
        ] {
            assert!(!r.event(&event), "{event:?}");
            assert!(Serves::All.event(&event));
        }
    }

    /// Astra's second reading, 5: a reader's reducer reads its chat again after a cut of its own
    /// stream (`Reset`, the directory healthy) and after more pushes than a frame holds (while
    /// hidden), asking its door only watch, page and executions: the `bootstrap` it asks is
    /// answered from the Computer's catalog (native.rs `send`), never sent.
    #[test]
    fn a_reader_reads_its_chat_again_from_the_catalog_never_from_bootstrap() {
        use cadrega_transcript::timeline::{Command, Timeline};
        let catalog = vec![("c1".to_string(), Some("r1".to_string())), ("c2".to_string(), None)];
        // The reader's transport, as `send` is: bootstrap from the catalog, a watch answered as
        // the stream opens, the rest to the door (recorded, never answered here).
        let serve = |t: &mut Timeline, door: &mut Vec<Command>| {
            for _ in 0..4 {
                for r in t.take_requests() {
                    match &r.command {
                        Command::Bootstrap => t.answer(r.id, catalog_snapshot(Some(&catalog)), 0.),
                        Command::Watch { .. } => {
                            door.push(r.command.clone());
                            t.answer(r.id, Ok(serde_json::Value::Null), 0.);
                        }
                        _ => door.push(r.command.clone()),
                    }
                }
            }
        };
        let reads_c1 = |door: &[Command]| door.iter().any(|c| matches!(c, Command::Page { conversation, .. } if conversation == "c1"));
        let mut t = Timeline::new(Some("lease-abababababababababababababababab".into()));
        let mut door = Vec::new();
        t.select("c1");
        serve(&mut t, &mut door);
        assert!(reads_c1(&door), "{door:?}");
        // Its own stream cut (the directory healthy): read again.
        door.clear();
        t.push(cadrega_core_client::Push::Reset);
        serve(&mut t, &mut door);
        assert!(reads_c1(&door), "after a cut: {door:?}");
        // More pushes than a frame holds, while nobody drained them: read again.
        door.clear();
        for _ in 0..=cadrega_transcript::timeline::PENDING_PUSHES {
            t.push(cadrega_core_client::Push::Approvals(Vec::new()));
        }
        serve(&mut t, &mut door);
        assert!(reads_c1(&door), "after too many pushes: {door:?}");
        assert!(!door.contains(&Command::Bootstrap));
        // Without a catalog yet, the recovery fails as a failed bootstrap does: nothing is asked.
        assert!(catalog_snapshot(None).is_err());
    }
}
