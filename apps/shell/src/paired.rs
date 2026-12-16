//! A paired Computer's chats in this window (`.test-data/connect/guscio-centrale.md`, §9, §19,
//! §22): the shell's side of reading a Computer's chat natively, read only, and what the window
//! shows of each Computer. Everything here is keyed by the Computer the chat is on (front.rs);
//! nothing here talks to this Mac's core.
//!
//! The reader of a Computer K is one `NativeTimeline` (`NativeTimeline::reader`), made when a
//! chat of K is to come in front and K's broker grants a lease for K's identity (pairing
//! incarnation and generation) as the window knows it:
//!
//! - one decision says what K's reader needs (`need`): a lease is asked AT MOST ONCE for an identity
//!   (broker start, control connection, incarnation, generation), granted or not: one refused or ended leaves the
//!   reader spent until K's identity moves on, so no loop is possible whatever the broker says;
//!   K merely not live (its session lost: same incarnation, `live: false`) is no retirement: the
//!   chat stays in front, its reader spent (its stream closed, what it read still drawn) and the
//!   footer saying K does not answer, and at K's next live generation ONE new lease is asked and the
//!   same timeline reads again; retired only when K's incarnation goes or is replaced, when it
//!   speaks another wire or its access is not confirmed (and a chat K no longer lists leaves alone);
//! - a grant is taken only for the request it answers, for that identity, while the reader is
//!   still wanted (broker/mod.rs checks the identity is still current, `paired_granted` the rest);
//! - the shell subscribes to the reader with K and the reader's serial captured: every chat id it
//!   says is K's, and an event of a reader since replaced is dropped (`paired_event`);
//! - retired (K forgotten, replaced, incompatible, its access not confirmed): every chat of K
//!   leaves the window at once, the front moves on along the walk, and what was kept for K goes:
//!   its reader, its lease, its pictures, the switch waiting for it, its residency, its chapter
//!   card (`retire`). A lease that ends, or the control connection that ends, only spends the
//!   reader: whether K is still readable is the model's to say.
use crate::broker::model::ComputerEntry;
use crate::broker::protocol::{AccessState, Refusal, VersionState};
use crate::broker::{Attachment, Event as BrokerEvent, Identity};
use crate::front::{ChatKey, Computer, Front, Pin};
use crate::shell::Shell;
use crate::timeline::native::{Event, NativeTimeline};
use gpui::{AppContext, Context, Entity, Window};
use std::collections::HashMap;

/// The shell's paired Computers: their readers, and what the window keeps of them.
#[derive(Default)]
pub struct Paired {
    /// During one synchronous broker batch even a replacement front uses its final sidebar derivation.
    pub(crate) batch_order: bool,
    /// Each Computer's native reader, once one of its chats came in front.
    pub readers: HashMap<Pin, Reader>,
    pub(crate) side: Option<SideReader>,
    /// A chat asked for at start (`--chat <pin>/chat/<id>`), brought in front once its Computer
    /// is readable and lists it.
    pub wanted: Option<ChatKey>,
    /// Counted up at every change of a Computer's rows: what its reader's accounts are read again at.
    pub revs: HashMap<Pin, u64>,
    /// The identity a lease was last asked for, per Computer, with the control connection it was
    /// asked on: never asked for again on that connection (`need`); the same identity is asked
    /// again on a new connection, the broker having revoked the leases of the one before.
    pub asked: HashMap<Pin, (Attachment, Identity)>,
    /// The chats each Computer's catalog listed at its last change, for one log line when it lists a
    /// new one (the launcher's chat arriving in the sidebar: the scene measures it). Only in a check
    /// (`shield::enabled`), only said, never acted on.
    pub listed: HashMap<Pin, std::collections::HashSet<String>>,
}

impl crate::front::ReadHistory {
    /// Only a retired pairing loses its window history. A lost connection or a
    /// finished directory generation can both return with the same unseen outcome.
    pub(crate) fn broker_event(&mut self, event: &BrokerEvent) {
        if let BrokerEvent::Changed(change) = event {
            for (pin, _) in &change.retired { self.retire(pin); }
        }
    }
}

impl Paired {
    /// A removed pin also appears among changed pins. Only listed Computers have row revisions.
    fn changed_rows<'a>(&mut self, entry: Option<&'a ComputerEntry>) -> Option<&'a ComputerEntry> {
        let entry = entry?;
        *self.revs.entry(entry.pin.clone()).or_default() += 1;
        Some(entry)
    }
}

/// A Computer's native reader: the identity it was last asked for, the lease asked or granted, its
/// timeline. Neither a request nor a lease: spent (its stream closed, what it read still drawn).
pub struct Reader {
    pub identity: Identity,
    pub lease: ReaderLease,
    /// Its timeline, kept from one generation to the next: a new lease connects it again.
    pub entity: Option<Entity<NativeTimeline>>,
}

pub(crate) struct SideReader {
    owner: ChatKey,
    pub child: ChatKey,
    attachment: Attachment,
    pub reader: Reader,
}

#[derive(Debug, PartialEq)]
pub enum ReaderLease {
    Asked(String),
    Granted(String),
    Refused(Refusal),
    Ended,
    Suspended,
}

/// What a Computer's reader needs, from the identity a lease was last asked for and the Computer
/// as the broker says it now.
#[derive(Clone, Debug, PartialEq)]
pub enum Need {
    /// As it is: reading, waiting for its lease, or spent until K's identity moves on.
    Keep,
    /// One lease for this identity, never asked before (the first, or K's next live generation:
    /// the same timeline reads again).
    Ask(Identity),
    /// K is gone, replaced, of another wire or not confirmed: its reader and its chats go.
    Retire,
}

/// Whether `front` may come in front: this Mac's chats and drafts always; a paired Computer's
/// chat only in the native timeline's mode (the web column mode shows nothing of a Computer),
/// while its Computer (`entry`) is readable and lists it.
pub fn may_come(front: &Front, native: bool, entry: Option<&ComputerEntry>) -> bool {
    // A paired Computer's new chat (the launcher): with the native timeline, while that Computer is
    // paired here (listed, not retired); reachable or not (without its page, its native line).
    if let Some(pin) = front.draft_on() {
        return native && entry.is_some_and(|e| &e.pin == pin && !retired(e));
    }
    let Some(key) = front.chat().filter(|_| front.paired().is_some()) else { return front.local().is_some() };
    native && entry.is_some_and(|e| Some(&e.pin) == front.paired() && readable(e).is_some() && e.rows.iter().any(|c| c.id == key.id()))
}

/// A current chat usually keeps its place in the walk. An archive on its
/// Computer removes that place while the selected transcript and composer stay.
pub fn in_walk(key: &ChatKey, entry: Option<&ComputerEntry>) -> bool {
    !entry.is_some_and(|e| key.computer().pin() == Some(&e.pin) && e.archived.contains(key.id()))
}

/// What K's reader needs (the module's rule): `asked` the identity a lease was last asked for and
/// the control connection it was asked on, `entry` K as the broker says it now (None: no longer
/// listed), `attachment` the control connection now (None: none is up, nothing can be asked).
pub fn need(asked: Option<&(Attachment, Identity)>, entry: Option<&ComputerEntry>, attachment: Option<Attachment>) -> Need {
    let Some(entry) = entry else { return Need::Retire };
    if retired(entry) {
        return Need::Retire;
    }
    // Another pairing at its name (an incarnation of its own) is another Computer: what was read
    // of the one before goes, and its chats are reopened only by the person.
    if asked.is_some_and(|(_, had)| had.incarnation != entry.incarnation) {
        return Need::Retire;
    }
    match (readable(entry), attachment) {
        // Asked once for an identity on a connection, whatever came of it: never again there.
        (Some(now), Some(on)) if asked.is_none_or(|(was_on, had)| *was_on != on || *had != now) => Need::Ask(now),
        // Reading, waiting, not live (the reader spent: zero asks while K is not live), or no
        // connection to ask on.
        _ => Need::Keep,
    }
}

/// Whether K's chats leave the window: another wire, or its access not confirmed (its pairing
/// gone or replaced is the model's retirement: `Change::retired`, and `need` for an incarnation).
pub fn retired(entry: &ComputerEntry) -> bool {
    entry.status.version.state == VersionState::Other || matches!(entry.status.access.state, AccessState::Unconfirmed | AccessState::Removed | AccessState::Unreadable)
}

/// The identity K can be read under now, if it can: rows a live stream vouches for, its
/// generation known, its access confirmed and its wire the same as this Mac's.
pub fn readable(entry: &ComputerEntry) -> Option<Identity> {
    let ok = entry.live && entry.status.access.state == AccessState::Ok && entry.status.version.state == VersionState::Same;
    entry.identity().filter(|_| ok)
}

impl Shell {
    /// A paired Computer as the broker says it now.
    pub(crate) fn paired_entry(&self, pin: &Pin) -> Option<&ComputerEntry> {
        self.paired_entries().iter().find(|entry| entry.pin == *pin)
    }

    /// The paired Computers, in the broker's order (a fixture's, said once, when no broker runs).
    pub(crate) fn paired_entries(&self) -> &[ComputerEntry] {
        self.broker.as_ref().map_or(self.staged_computers.entries(), |b| b.computers().entries())
    }

    /// The chats of the paired Computers the window may keep something for: those their
    /// catalogs list.
    pub(crate) fn paired_fronts(&self) -> Vec<Front> {
        let mut out = Vec::new();
        for entry in self.paired_entries() {
            out.extend(entry.rows.iter().filter_map(|c| ChatKey::new(Computer::Paired(entry.pin.clone()), &c.id)).map(Front::Chat));
            out.extend(entry.unconfirmed_bots.keys().filter_map(|id| ChatKey::new(Computer::Paired(entry.pin.clone()), id)).map(Front::Chat));
        }
        out
    }

    /// Whether a chat may come in front now: always one of this Mac's or a draft; a paired
    /// Computer's only with the native timeline, while its Computer is readable and its catalog
    /// lists the chat.
    pub(crate) fn may_come_in(&self, front: &Front) -> bool {
        may_come(front, self.column.on, front.paired().and_then(|pin| self.paired_entry(pin)))
    }

    /// Reconcile the readers for the chat in front and the chat a switch is waiting for.
    /// Selection and broker events both call this, including while the window draws nothing.
    pub(crate) fn paired_reconcile_readers(&mut self, cx: &mut Context<Self>) {
        let current = self.current.chat().cloned();
        let pending = self.pending_chat().and_then(|front| front.chat().cloned()).filter(|key| key.computer().pin() != self.current.paired() || !self.native_transcript(&self.current));
        for key in current.iter().chain(pending.iter()) {
            if let Some(pin) = key.computer().pin() {
                if self.native_transcript(&Front::Chat(key.clone())) {
                    self.paired_reader(pin, key.id(), cx);
                }
                // Its helper, for its composer (P1a): started with the switch on.
                self.computer_wanted(pin, cx);
            }
        }
        // A paired Computer's new chat (the launcher) in front or coming: its helper, for its
        // composer page in its new chat's mode, as for one of its chats; no reader (no chat yet).
        let drafts: Vec<Pin> = [Some(self.current.clone()), self.pending_chat()].into_iter().flatten().filter_map(|f| f.draft_on().cloned()).collect();
        for pin in drafts {
            self.computer_wanted(&pin, cx);
        }
    }

    /// A native chat leaving the screen may still need its reader during the slide.
    /// Once its compact Bot successor is home, the page reads the transcript itself.
    pub(crate) fn release_page_drawn_reader(&mut self) {
        let Some(pin) = self.current.paired().cloned() else { return };
        if !self.paired_bot_transcript(&self.current) || self.crossing_chats().iter().chain(self.pano_cross_from())
            .any(|f| f.paired() == Some(&pin) && self.native_transcript(f)) { return; }
        if let Some(reader) = self.paired.readers.remove(&pin) {
            self.paired.asked.remove(&pin);
            self.close_reader(reader);
        }
    }

    pub(crate) fn reconcile_side_reader(&mut self) {
        let desired = self.current.chat().cloned().and_then(|owner| {
            if self.pending_chat().is_some() || self.switch.is_some() || self.pano_showing() { return None; }
            let child = self.selected_child(&self.current)?;
            let identity = readable(self.paired_entry(child.computer().pin()?)?)?;
            Some((owner,child,identity,self.broker.as_ref()?.attachment()?))
        });
        if self.paired.side.as_ref().zip(desired.as_ref()).is_some_and(|(side,(owner,child,id,on))|
            side.owner == *owner && side.child == *child && side.reader.identity == *id && side.attachment == *on) { return; }
        if let Some(side) = self.paired.side.take() {
            use crate::remote_tab::jobs::JobRelease;
            let renewed = desired.as_ref().is_some_and(|(owner, child, _, _)| owner == &side.owner && child == &side.child);
            self.note_job_release(&side.owner, &side.child, if renewed { JobRelease::ReaderRenewed } else { JobRelease::ReaderLeft });
            self.close_reader(side.reader);
        }
        if let Some((owner,child,identity,attachment)) = desired {
            let request = self.broker.as_mut().and_then(|b| b.open_lease(&identity.computer,&identity.incarnation,&identity.generation));
            self.paired.side = Some(SideReader {owner,child,attachment, reader:Reader {identity,
                lease:request.map_or(ReaderLease::Suspended,ReaderLease::Asked),entity:None}});
        }
    }

    /// Keep reading the selected chat, or ask once for the live catalog's identity. Retirement
    /// goes through the broker change handler, which can also release the window's pictures.
    fn paired_reader(&mut self, pin: &Pin, chat: &str, cx: &mut Context<Self>) {
        let attachment = self.broker.as_ref().and_then(|b| b.attachment());
        match need(self.paired.asked.get(pin), self.paired_entry(pin), attachment) {
            Need::Keep => {
                if let Some(entity) = self.paired.readers.get(pin).and_then(|reader| reader.entity.clone()) {
                    entity.update(cx, |t, cx| t.read_chat(chat, cx));
                }
            }
            Need::Retire => {}
            Need::Ask(identity) => {
                // Asked once for this identity on this connection, whatever comes of it (the guard:
                // `need`; `Ask` comes only with a connection).
                let Some(on) = attachment else { return };
                self.paired.asked.insert(pin.clone(), (on, identity.clone()));
                // A new generation: the lease before goes if still held; the timeline stays, spent
                // until the new lease connects it again, still drawing what it read.
                let entity = self.paired.readers.remove(pin).and_then(|old| {
                    let entity = old.entity.clone();
                    self.close_reader(old);
                    entity
                });
                if let Some(entity) = &entity {
                    entity.update(cx, |t, _| t.spend());
                }
                let request = self.broker.as_mut().and_then(|b| b.open_lease(&identity.computer, &identity.incarnation, &identity.generation));
                self.say_paired(pin, if request.is_some() { "a reader's lease asked" } else { "a reader's lease not asked (no connection, or not current): spent" });
                self.paired.readers.insert(pin.clone(), Reader { identity, lease: request.map_or(ReaderLease::Suspended, ReaderLease::Asked), entity });
            }
        }
    }

    /// K's reader spent: its lease and request gone, its stream closed, what it read still drawn,
    /// until K's next live generation (`need`). Whether K's chats stay is the model's to say.
    fn spend_reader(&mut self, pin: &Pin, lease: ReaderLease, why: &str, cx: &mut Context<Self>) {
        let Some(reader) = self.paired.readers.get_mut(pin) else { return };
        reader.lease = lease;
        if let Some(entity) = reader.entity.clone() {
            entity.update(cx, |t, cx| {
                t.spend();
                cx.notify();
            });
        }
        self.say_paired(pin, &format!("its reader spent ({why})"));
    }

    /// A reader let go of by the shell: its lease closed if it was still held.
    fn close_reader(&mut self, reader: Reader) {
        if let (ReaderLease::Granted(lease), Some(broker)) = (reader.lease, self.broker.as_mut()) {
            broker.close_lease(&lease);
        }
    }

    /// K retired: its reader, its lease and what the window kept for it go, and every chat of K
    /// leaves at once, the front moving on along the walk to a chat of another Computer.
    fn retire(&mut self, pin: &Pin, window: &mut Window, cx: &mut Context<Self>) {
        self.say_paired(pin, "retired: its reader and its chats leave the window");
        if self.paired.side.as_ref().is_some_and(|s| s.child.computer().pin() == Some(pin)) && let Some(side) = self.paired.side.take() { self.close_reader(side.reader); }
        if let Some(reader) = self.paired.readers.remove(pin) {
            self.close_reader(reader);
        }
        let of_k = |f: &Front| f.paired() == Some(pin);
        self.pano_forget(of_k);
        self.forget_pictures(pin, window);
        // A switch waiting for K, or crossing from it, ends; K's places kept go.
        if self.pending.as_ref().is_some_and(|p| of_k(&p.to)) {
            self.cancel_pending_switch();
        }
        if self.switch.as_ref().is_some_and(|s| of_k(&s.from)) {
            self.switch = None;
        }
        self.residency.retain(|f| !of_k(f));
        self.seen.retain(|k, _| k.computer().pin() != Some(pin));
        // A chapter's card of K's goes with it.
        if matches!(self.sidebar.cards.shown.as_ref(), Some((crate::sidebar::cards::Card::Chapter { chat, .. }, _)) if chat.computer().pin() == Some(pin)) {
            self.sidebar.cards.remove(cx);
        }
        if of_k(&self.current) {
            self.leave_front(&|k: &ChatKey| k.computer().pin() != Some(pin), cx);
        }
        self.settle_keyboard();
        cx.notify();
    }

    /// K no longer paired: what this window kept of it by its pin goes now, from the presentation
    /// (written at once, by the shell that holds the folder), the sidebar's memory and the per-pin
    /// caches; never at a later write only.
    fn forget_presentation(&mut self, pin: &Pin, cx: &mut Context<Self>) {
        self.paired.asked.remove(pin);
        self.paired.revs.remove(pin);
        if self.paired.wanted.as_ref().is_some_and(|k| k.computer().pin() == Some(pin)) {
            self.paired.wanted = None;
        }
        self.sidebar.families.remove(pin);
        if self.sidebar.computers.forget(pin) {
            self.save_computers_view();
            self.tell_hidden(false);
        }
        self.say_paired(pin, "forgotten: its presentation goes");
        cx.notify();
    }

    /// The chat in front leaves the window at once: the front moves on along the walk to the
    /// nearest chat `stays` keeps (after it, else before it), the new chat's page if none.
    fn leave_front(&mut self, stays: &dyn Fn(&ChatKey) -> bool, cx: &mut Context<Self>) {
        let next = self.order.iter().position(|k| self.current.is(k)).and_then(|at| {
            let after = self.order[at..].iter().find(|k| stays(k));
            let before = self.order[..at].iter().rev().find(|k| stays(k));
            after.or(before).cloned()
        });
        let next = next.or_else(|| self.order.iter().find(|k| stays(k)).cloned()).map_or_else(Front::new_chat, Front::Chat);
        self.set_current(next, cx);
    }

    /// `CADREGA_SHELL_DEBUG`: what happens to a Computer's reader, by the Computer's name (never
    /// a lease, a token or a door's address), for the checks.
    fn say_paired(&self, pin: &Pin, what: &str) {
        if crate::switches::shell_debug().is_some() {
            let name = self.paired_entry(pin).map_or("?", |e| e.name.as_str());
            eprintln!("paired: «{name}»: {what}");
        }
    }

    /// K's pictures go, released on the GPU: its reader retired or replaced (what another reader
    /// drew stands for nothing of the new one's).
    fn forget_pictures(&mut self, pin: &Pin, window: &mut Window) {
        let Some(book) = self.pictures.clone() else { return };
        for key in book.borrow_mut().forget(|k| k.computer().pin() == Some(pin)) {
            if let Some(old) = self.timeline_kept.remove(&key) {
                window.release_kept_picture(old);
            }
        }
    }

    /// The broker's events for the readers, in the order they came (broker/mod.rs).
    pub(crate) fn paired_heard(&mut self, events: Vec<BrokerEvent>, window: &mut Window, cx: &mut Context<Self>) {
        self.paired.batch_order = events.iter().any(|e| matches!(e, BrokerEvent::Changed(c) if c.affects_order()));
        for event in events {
            self.reads.broker_event(&event);
            match event {
                BrokerEvent::LocalIdentityChanged => self.leave_remote_target(),
                BrokerEvent::WriteNotice(key, message) => {
                    if let Some(text) = message {
                        self.sidebar.notice = Some((Some(key), text));
                    } else if self.sidebar.notice.as_ref().is_some_and(|(owner, _)| owner.as_ref() == Some(&key)) {
                        self.sidebar.notice = None;
                    }
                }
                BrokerEvent::Changed(change) => {
                    for pin in &change.changed {
                        let identity = self.paired_entry(pin).and_then(readable);
                        if self.composer_identity_changed(pin,identity.as_ref()) { self.retire_native_writer(pin); }
                    }
                    self.keep_remote_tabs();
                    for (pin, _) in &change.retired {
                        self.paired.asked.remove(pin);
                        self.retire(pin, window, cx);
                        // Its helper and client go with its pairing (P1a).
                        self.computer_forget(pin);
                        // A final retirement (forgotten, its pairing gone): no longer listed at
                        // all. A pairing replaced at its pin keeps the presentation by its pin.
                        if self.paired_entry(pin).is_none() {
                            self.forget_presentation(pin, cx);
                        }
                    }
                    for pin in &change.changed {
                        // A chat the catalog lists for the first time, said with its moment (not at
                        // its first catalog: every chat would be new then). Only in a check (the
                        // scenes measure the launcher's chat arriving): never in the app's log.
                        if let Some(entry) = self.paired_entry(pin).filter(|_| crate::shield::enabled()) {
                            let now: std::collections::HashSet<String> = entry.rows.iter().map(|c| c.id.clone()).collect();
                            let name = entry.name.clone();
                            if let Some(before) = self.paired.listed.get(pin) {
                                for id in now.difference(before) {
                                    eprintln!("paired: «{name}» lists the chat {id} at {:.0}", epoch_ms());
                                }
                            }
                            self.paired.listed.insert(pin.clone(), now);
                        }
                        // Limit (P5, the door's reading 5a): a Computer that removed this Mac is not told
                        // apart here. Nothing says «removed» (a refusal is not signed, by choice:
                        // contracts computers.ts, the broker, probe.ts and reach-words.ts say only
                        // «unconfirmed»), so its helper and client stay: its page says «non è
                        // raggiungibile ora», nothing goes through (its host refuses every session: 503),
                        // and the helper goes with «Dimentica» or when the app quits.
                        // Reachable now: a helper's client not reached at its start starts (P1a). Said on
                        // the broker's connection up now: the change a detach makes keeps the last status,
                        // never a «reachable» now (`computer_reachable_now`).
                        if self.computer_reachable_now(pin) {
                            self.computer_reachable(pin, cx);
                        }
                        let entry = self.broker.as_ref().and_then(|b| b.computers().get(pin));
                        let Some(entry) = self.paired.changed_rows(entry) else { continue };
                        let rows = entry.rows.clone();
                        if retired(entry)
                            && (self.paired.readers.contains_key(pin) || self.current.paired() == Some(pin) || self.pending.as_ref().is_some_and(|p| p.to.paired() == Some(pin)))
                        {
                            self.retire(pin, window, cx);
                        }
                        if let Some(entity) = self.paired.readers.get(pin).and_then(|r| r.entity.clone()) {
                            entity.update(cx, |t, cx| {
                                t.set_catalog(&rows);
                                cx.notify();
                            });
                        }
                    }
                    // A crossing may still picture an outgoing chat of the changed catalog.
                    if let Some(front) = self.pano_cross_from().cloned()
                        && let Some(key) = front.chat()
                        && let Some(pin) = key.computer().pin()
                        && change.changed.contains(pin)
                        && !self.paired_entry(pin).is_some_and(|e| e.remembers_chat(key.id()))
                    {
                        self.pano_forget(|f| *f == front);
                    }
                    // A chat of K in front that K no longer lists leaves the window (its door closes
                    // its stream; the lease, the reader and K's other chats stay).
                    if let Some(key) = self.current.chat().filter(|k| !k.computer().is_here()).cloned()
                        && let Some(pin) = key.computer().pin()
                        && change.changed.contains(pin)
                        && !self.paired_entry(pin).is_some_and(|e| e.remembers_chat(key.id()))
                    {
                        self.pano_forget(|f| f.is(&key));
                        self.leave_front(&|k: &ChatKey| *k != key, cx);
                    }
                }
                BrokerEvent::Granted { id, lease, computer, incarnation, generation, url, token, client, .. } => {
                    // Selection, the source register or the origin may have changed while this grant travelled.
                    self.reconcile_side_reader();
                    let identity = Identity { computer: computer.clone(), incarnation, generation };
                    let wanted = self.paired.readers.get(&computer).is_some_and(|r| matches!(&r.lease, ReaderLease::Asked(ask) if ask == &id) && r.identity == identity);
                    let side = self.paired.side.as_ref().is_some_and(|s| s.reader.identity == identity &&
                        matches!(&s.reader.lease, ReaderLease::Asked(ask) if ask == &id));
                    if !wanted && !side {
                        // Nobody here waits for it any more: it ends.
                        if let Some(broker) = self.broker.as_mut() {
                            broker.close_lease(&lease);
                        }
                        continue;
                    }
                    let rows = self.paired_entry(&computer).map(|e| e.rows.clone()).unwrap_or_default();
                    let kept = if side { None } else { self.paired.readers.get(&computer).and_then(|r| r.entity.clone()) };
                    let entity = match kept {
                        // K's next live generation: the same timeline reads again, its chat in front.
                        Some(entity) => {
                            entity.update(cx, |t, cx| t.connect_reader(&url, token.expose(), client, &rows, cx));
                            self.say_paired(&computer, "its reader granted again: the same timeline reads again");
                            entity
                        }
                        None => {
                            let entity = cx.new(|cx| {
                                let mut timeline = NativeTimeline::reader(cx);
                                timeline.connect_reader(&url, token.expose(), client, &rows, cx);
                                timeline
                            });
                            let serial = entity.read(cx).serial;
                            // Every chat id it says is K's: the Computer is the subscription's, never the event's.
                            let pin = computer.clone();
                            cx.subscribe_in(&entity, window, move |shell: &mut Shell, _, event: &Event, window, cx| shell.paired_event(&pin, serial, event, window, cx)).detach();
                            cx.observe(&entity, |shell, _, cx| { shell.hold_walk_page(false, cx); cx.notify(); }).detach();
                            self.say_paired(&computer, "its reader granted");
                            entity
                        }
                    };
                    let reader = if side {
                        self.paired.side.as_mut().map(|s| {
                            entity.update(cx, |t,cx| t.read_chat(s.child.id(),cx));
                            &mut s.reader
                        })
                    } else { self.paired.readers.get_mut(&computer) };
                    if let Some(reader) = reader {
                        reader.lease = ReaderLease::Granted(lease);
                        reader.entity = Some(entity);
                    }
                }
                // Refused (the identity moved on meanwhile, or any other reason) or ended: the reader is
                // spent for that identity, and asked again only for the next one (`need`); whether
                // K's chats stay is the model's to say (its frames come as `Changed`).
                BrokerEvent::Refused { id, why, .. } => {
                    if let Some(side) = self.paired.side.as_mut().filter(|s| matches!(&s.reader.lease,ReaderLease::Asked(ask) if ask == &id)) {
                        side.reader.lease = ReaderLease::Refused(why);
                        continue;
                    }
                    let Some(pin) = self.paired.readers.iter().find(|(_, r)| matches!(&r.lease, ReaderLease::Asked(ask) if ask == &id)).map(|(p, _)| p.clone()) else { continue };
                    self.spend_reader(&pin, ReaderLease::Refused(why), &format!("its lease refused: {why:?}"), cx);
                }
                BrokerEvent::Ended { lease, why, .. } => {
                    if let Some(side) = self.paired.side.as_mut().filter(|s| matches!(&s.reader.lease,ReaderLease::Granted(g) if g == &lease)) {
                        side.reader.lease = ReaderLease::Ended;
                        if let Some(entity) = &side.reader.entity { entity.update(cx, |t,_| t.spend()); }
                        continue;
                    }
                    let Some(pin) = self.paired.readers.iter().find(|(_, r)| matches!(&r.lease, ReaderLease::Granted(grant) if grant == &lease)).map(|(p, _)| p.clone()) else { continue };
                    self.spend_reader(&pin, ReaderLease::Ended, &format!("its lease ended: {why:?}"), cx);
                }
                BrokerEvent::Detached { .. } | BrokerEvent::Stopped => {
                    self.paired.side = None;
                    // Every lease went with the connection: each reader spent at once (nothing to
                    // close); nothing paired any longer comes as the model's retirement.
                    let pins: Vec<Pin> = self.paired.readers.keys().cloned().collect();
                    for pin in pins {
                        self.spend_reader(&pin, ReaderLease::Suspended, "the broker's connection ended", cx);
                    }
                    // And the Computers' helpers and clients here (P5, R6), each started again once
                    // the broker says its Computer is reachable.
                    if !self.computers.live.is_empty() {
                        eprintln!("computer helper: the broker's connection ended: the Computers' helpers close");
                        self.computers_suspend();
                    }
                }
            }
        }
        // The pairings may have changed: whether the window lists any (Settings › Moveset).
        self.tell_paired(false);
        self.restore_launch(cx);
        // A command-line selection has no outgoing transition. Make it the model's front as
        // soon as it can be read, even if the first frame that shows it is much later.
        if let Some(key) = self.paired.wanted.clone()
            && self.may_come_in(&Front::Chat(key.clone()))
        {
            self.paired.wanted = None;
            self.pending = None;
            self.set_current(Front::Chat(key), cx);
        } else {
            self.paired_reconcile_readers(cx);
        }
        self.reconcile_side_reader();
        if std::mem::take(&mut self.paired.batch_order) { self.refresh_order(); }
        self.field_after_passage();
        cx.notify();
    }

    /// A card's peer on a paired Computer (its menu's «Vai alla chat», its «Il resto è nella
    /// chat»): that chat brought in front when this window may bring it in.
    pub(crate) fn go_to_paired(&mut self, pin: &Pin, id: &str, cx: &mut Context<Self>) {
        if let Some(key) = ChatKey::new(Computer::Paired(pin.clone()), id).map(Front::Chat).filter(|f| self.may_come_in(f)) {
            self.go_to(key, 1., 0., cx);
        }
    }

    /// What K's reader asks of the window, served only for the reader K has now (`serial`) and
    /// only from the allow-list (timeline/reader.rs says the same at the source): its focus, a
    /// chat of K to bring in front (resolved in K's catalog; never a side chat, never this Mac's
    /// `chat.open`), a chapter's card bound to that reader.
    fn paired_event(&mut self, pin: &Pin, serial: u64, event: &Event, window: &mut Window, cx: &mut Context<Self>) {
        let current = self.paired.readers.get(pin).and_then(|r| r.entity.as_ref()).is_some_and(|e| e.read(cx).serial == serial);
        let side = self.paired.side.as_ref().filter(|s| s.child.computer().pin() == Some(pin)
            && s.reader.entity.as_ref().is_some_and(|e| e.read(cx).serial == serial)).map(|s| s.child.clone());
        if !current && side.is_none() { return; }
        let chat_of_k = |id: &str| ChatKey::new(Computer::Paired(pin.clone()), id);
        match event {
            Event::Focused => self.press_keyboard(None),
            Event::ReaderPanelChanged => self.stale_panel_request(cx),
            Event::ReaderPanel {source, exposure, op} => {
                if self.current.paired() != Some(pin) || *exposure != self.computers.panel_exposure + 1 || self.pano_showing()
                    || self.modal() || self.switch.is_some() || self.pending_chat().is_some()
                    || !side.as_ref().or(self.current.chat()).is_some_and(|k| k.id() == source) { return self.stale_panel_request(cx); }
                self.remote_open(Some(source),op.clone(),cx);
            }
            Event::OpenChatReference(chip) => {
                let (source, reader) = if let Some(child) = side {
                    if !self.side_binding(&self.current).is_some_and(|binding| binding.target == child) { return; }
                    (child, self.paired.side.as_ref().and_then(|s| s.reader.entity.clone()))
                } else {
                    let Some(owner) = self.current.chat().filter(|key| key.computer().pin() == Some(pin)).cloned() else { return };
                    if self.remote_tab_covers(&self.current) { return; }
                    (owner, self.paired.readers.get(pin).and_then(|r| r.entity.clone()))
                };
                self.native_reference(&source, reader, chip, cx);
            }
            Event::OpenStarted { chat: id, .. } => {
                if let Some(key) = chat_of_k(id).map(Front::Chat).filter(|f| self.may_come_in(f)) {
                    self.go_to(key, 1., 0., cx);
                }
            }
            Event::Chapter { chat, run, anchor } => {
                if let Some(key) = chat_of_k(chat) {
                    self.chapter_hover(key, serial, run.clone(), *anchor, window, cx);
                }
            }
            Event::CardTip { item, text, anchor, hovered } => self.card_tip(item, text, *anchor, *hovered, window, cx),
            // A card's menu: «Vai alla chat» to a chat of that Computer this window may bring in.
            Event::CardMenu { serial, chat, item, open, peers, text, anchor } => {
                // Resolved on that Computer: each destination by its title there, reachable when
                // this window may bring it in.
                let go: Vec<(String, String, bool)> = peers.iter().map(|(p, title)| (p.clone(), title.clone(), chat_of_k(p).map(Front::Chat).is_some_and(|f| self.may_come_in(&f)))).collect();
                let pin = pin.clone();
                let go_to = std::rc::Rc::new(move |shell: &mut crate::shell::Shell, id: &str, _front: bool, cx: &mut gpui::Context<crate::shell::Shell>| shell.go_to_paired(&pin, id, cx));
                self.open_card_menu(*serial, chat, item, *open, go, text, *anchor, go_to, window, cx);
            }
            // «Il resto è nella chat»: the chat on that Computer, as its menu's «Vai alla chat».
            Event::CardGo { peer, .. } => {
                let pin = pin.clone();
                self.go_to_paired(&pin, peer, cx);
            }
            // Refused: everything else (reader.rs `Serves::event`).
            _ => {}
        }
    }

    /// The native line in a paired Computer's chat's footer: it runs there and is only read from
    /// here (S1); a chat waiting for the person says where it waits. None for this Mac's chats.
    pub(crate) fn paired_line(&self, front: &Front, cx: &gpui::App) -> Option<String> {
        // A paired Computer's new chat with no page of it here: coming, or that Computer not
        // reachable now (no launcher, nothing to send).
        if let Some(pin) = front.draft_on() {
            let entry = self.paired_entry(pin)?;
            return Some(launcher_line(&entry.name, self.computer_page_coming(pin)));
        }
        let (pin, key) = (front.paired()?, front.chat()?);
        let entry = self.paired_entry(pin)?;
        if self.paired_bot_transcript(front) {
            return Some(if self.computer_reachable_now(pin) {
                cadrega_i18n::tf("shell.remote.theComposerOnIsntAvailable", &[("value", &(entry.name).to_string())])
            } else { cadrega_i18n::tf("shell.remote.unreachable", &[("value", &(entry.name).to_string())]) });
        }
        let reader = self.reader_for(key).filter(|r| Some(&r.identity) == entry.identity().as_ref());
        let subscribed = reader.and_then(|r| r.entity.as_ref()?.read(cx).subscribed_chat());
        Some(line_for(&entry.name, footer(entry, key.id(), reader.map(|r| &r.lease), subscribed, epoch_ms())))
    }

    /// What the header over a paired Computer's chat says: its title and its Computer's name.
    /// None for this Mac's chats and drafts.
    pub(crate) fn paired_header_words(&self, front: &Front) -> Option<(String, String)> {
        let pin = front.paired()?;
        let entry = self.paired_entry(pin)?;
        // A paired Computer's new chat (the launcher): «Nuova chat», and its Computer.
        if front.is_draft() {
            return Some((cadrega_i18n::t("shell.sidebar.newChat").to_string(), entry.name.clone()));
        }
        let key = front.chat()?;
        let title = entry.rows.iter().find(|c| c.id == key.id()).map_or_else(String::new, |c| c.title.clone());
        Some((title, if entry.archived.contains(key.id()) { format!("{} · Archiviata", entry.name) } else { entry.name.clone() }))
    }

    /// The paired chat's title and Computer. While archived its label also opens the
    /// owner's menu, so the chat can be restored without leaving its draft.
    pub(crate) fn paired_header(&self, front: &Front, column: crate::motion::Rect, shift: [f32; 2], scale: f32, picture: bool, cx: Option<&mut Context<Self>>) -> Option<gpui::AnyElement> {
        use crate::kit::text::Typeset;
        use gpui::prelude::FluentBuilder;
        use gpui::{InteractiveElement, IntoElement, ParentElement, Styled, div, px};
        if self.is_bot(front) { return None; }
        let (title, name) = self.paired_header_words(front)?;
        let origin = front.chat().and_then(|key| self.paired_entry(key.computer().pin()?)?.rows.iter().find(|row| row.id == key.id()))
            .and_then(crate::header::origin_words);
        let theme = &self.theme;
        let u = |v| px(v * scale);
        let mut cx = cx;
        let mut label = div().flex_none().text_color(theme.muted).child(name);
        if let Some(cx) = cx.as_deref_mut() && let Some(pin) = front.paired() && let Some(entry) = self.paired_entry(pin)
            && let Some(key) = front.chat().filter(|k| entry.archived.contains(k.id()))
            && let Some(row) = entry.rows.iter().find(|r| r.id == key.id()).and_then(|r| crate::sidebar::menu::OwnerRow::from(entry, r)) {
            let anchor = format!("archived:{}", key.text());
            label = label.relative().cursor_pointer().child(crate::sidebar::placed(&self.sidebar.placed, &anchor))
                .on_mouse_down(gpui::MouseButton::Left, cx.listener(move |shell, _, window, cx| {
                    cx.stop_propagation();
                    shell.open_menu(&anchor, row.entries(), crate::sidebar::menu::Side::Below, window, cx);
                }));
        }
        let row = div()
            .flex_1()
            .min_w_0()
            .flex()
            .items_center()
            .gap(u(10.))
            .child(div().min_w_0().truncate().child(title))
            .child(label)
            .when_some(origin, |d, words| d.child(div().min_w_0().truncate().text_color(theme.muted).child(words)))
            .when_some(self.sidebar.notice.as_ref().filter(|(key, _)| !picture && !self.frame.sidebar_open && key.as_ref().is_some_and(|k| front.is(k))),
                |d, (_, message)| d.child(div().min_w_0().text_color(theme.muted).child(message.clone())));
        // Its panel's controls, as a local chat's header has them (header.rs `Actions`): the same
        // list, drawn and pressed the same way.
        let panel = self.panel_of(front);
        let actions = cx.filter(|_| !picture && self.remote_owner(front).is_some()).map(|cx| {
            div().flex().items_center().mr(u(-crate::header::ACTIONS_END)).children(crate::header::Actions::of(self, front, &panel).draw(&panel, theme, &self.sidebar.placed, cx))
        });
        Some(
            div()
                .absolute()
                .left(px(column.x))
                .top_0()
                .w(px(column.w))
                .h(u(crate::layout::HEADER))
                .flex()
                .items_center()
                .gap(u(7.))
                // With the sidebar put away its title starts past the titlebar's tools, as a local
                // chat's (header.rs `header`).
                .pl(u(20. + shift[0]))
                .pr(u(12.))
                .when(!picture, |d| d.window_control_area(gpui::WindowControlArea::Drag))
                .text_color(theme.header.title)
                .typeset(crate::sidebar::style::kind(crate::kit::text::moving_text(14. * scale, picture && self.pano_moving()), 20. * scale, 400., crate::kit::fonts::Tracking::Body), theme.font)
                .child(row)
                .when_some(actions, |d, a| d.child(a.when(shift[1] != 0., |a| a.relative().left(px(shift[1])))))
                // In the Panoramica, the actions it has at home, as a local chat's picture has them.
                .when(picture && self.remote_owner(front).is_some(), |d| d.child(crate::header::picture_actions(false, &panel, u, theme)))
                .into_any_element(),
        )
    }

    /// The timeline entity that reads a chat, and the chat's id there: this Mac's own for its
    /// chats, its Computer's reader for a paired Computer's.
    fn reader_for(&self, key: &ChatKey) -> Option<&Reader> {
        if let Some(side) = self.paired.side.as_ref().filter(|s| s.child == *key) { return Some(&side.reader); }
        self.paired.readers.get(key.computer().pin()?)
    }

    pub(crate) fn timeline_of<'a>(&'a self, key: &'a ChatKey) -> Option<(&'a Entity<NativeTimeline>, &'a str)> {
        match key.computer() {
            Computer::Here => self.native.as_ref().map(|e| (e, key.id())),
            Computer::Paired(_) => self.reader_for(key).and_then(|r| r.entity.as_ref()).map(|e| (e, key.id())),
        }
    }
}

/// What a paired Computer's chat's footer says.
#[derive(Clone, Debug, PartialEq)]
pub enum Footer {
    /// Read live; `waiting`: the chat waits for the person there.
    Reads { waiting: bool },
    /// Its rows not live while the Computer still answers (its directory ended or was reset, its
    /// session up, or being made again): the reader reads again at its next live generation.
    Resumes,
    Asking,
    Authorized,
    Refused(Refusal),
    Ended,
    Suspended,
    /// The Computer does not answer: when it was last seen (seen.rs, the shared words).
    Silent { seen: String },
}

/// The footer of K's chat `chat` (`entry` K as the broker says it), at `now`.
pub fn footer(entry: &ComputerEntry, chat: &str, lease: Option<&ReaderLease>, subscribed: Option<&str>, now: f64) -> Footer {
    use crate::broker::protocol::ReachState;
    if readable(entry).is_some() {
        return match lease {
            Some(ReaderLease::Asked(_)) => Footer::Asking,
            Some(ReaderLease::Granted(_)) if subscribed == Some(chat) => Footer::Reads { waiting: entry.waiting.contains(chat) },
            Some(ReaderLease::Granted(_)) => Footer::Authorized,
            Some(ReaderLease::Refused(why)) => Footer::Refused(*why),
            Some(ReaderLease::Ended) => Footer::Ended,
            Some(ReaderLease::Suspended) | None => Footer::Suspended,
        };
    }
    match entry.status.reach.state {
        ReachState::Reachable | ReachState::Connecting if lease.is_none() && !entry.live && !retired(entry) && !entry.catalog_refused() => Footer::Resumes,
        ReachState::Reachable | ReachState::Connecting => Footer::Suspended,
        ReachState::Unreachable | ReachState::Unknown => Footer::Silent { seen: crate::seen::last_seen(entry.seen_at, now) },
    }
}

/// The native line of a paired Computer's new chat (the launcher) while its page is not here: on its
/// way (its helper starting), or that Computer not reachable now (Italian: the person reads it).
pub fn launcher_line(name: &str, coming: bool) -> String {
    if coming { cadrega_i18n::tf("shell.remote.openingTheNewChatOn", &[("name", &(name).to_string())]) } else { cadrega_i18n::tf("shell.remote.isUnavailableYouCanWrite", &[("name", &(name).to_string())]) }
}

/// The words of a paired Computer's chat's footer (Italian: the person reads them).
pub fn line_for(name: &str, footer: Footer) -> String {
    match footer {
        Footer::Reads { waiting: true } => cadrega_i18n::tf("shell.remote.waitingForAnAnswerOn", &[("name", &(name).to_string())]),
        Footer::Reads { waiting: false } => cadrega_i18n::tf("shell.remote.thisChatRunsOnFor", &[("name", &(name).to_string())]),
        Footer::Asking => cadrega_i18n::tf("shell.remote.readRequestSentTo", &[("name", &(name).to_string())]),
        Footer::Authorized => cadrega_i18n::tf("shell.remote.readAccessGrantedOn", &[("name", &(name).to_string())]),
        Footer::Ended => cadrega_i18n::tf("shell.remote.readAccessToEnded", &[("name", &(name).to_string())]),
        Footer::Suspended => cadrega_i18n::tf("shell.remote.readAccessToPaused", &[("name", &(name).to_string())]),
        Footer::Refused(why) => match why {
            Refusal::NotPaired => cadrega_i18n::tf("shell.remote.isNoLongerPaired", &[("name", &(name).to_string())]),
            Refusal::Incompatible => cadrega_i18n::tf("shell.remote.theVersionOnIsIncompatible", &[("name", &(name).to_string())]),
            Refusal::Unreachable => cadrega_i18n::tf("shell.remote.cantOpenTheChatOn", &[("name", &(name).to_string())]),
            Refusal::Pin => cadrega_i18n::tf("shell.remote.cantVerifyTheIdentityOf", &[("name", &(name).to_string())]),
            Refusal::Limit => cadrega_i18n::tf("shell.remote.tooManyChatsAreBeing", &[("name", &(name).to_string())]),
            Refusal::Stale => cadrega_i18n::tf("shell.remote.theReadRequestForIs", &[("name", &(name).to_string())]),
        },
        Footer::Resumes => cadrega_i18n::tf("shell.remote.resumingReadAccess", &[("name", &(name).to_string())]),
        Footer::Silent { seen } => cadrega_i18n::tf("shell.remote.isntResponding", &[("name", &(name).to_string()), ("seen", &(seen).to_string())]),
    }
}

/// Now, in milliseconds since the epoch, as the rows' moments are.
pub(crate) fn epoch_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0., |d| d.as_secs_f64() * 1000.)
}

/// The account each of a Computer's chats runs on, from its rows (the sub-agents' default tint
/// reads it; no `models.list` is asked of a Computer: §19.4).
pub fn accounts_of(rows: &[cadrega_core_client::Conversation]) -> crate::timeline::native::Accounts {
    let name = |p| serde_json::to_value(p).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
    rows.iter().map(|c| (c.id.clone(), (name(c.provider), c.provider_instance_id.clone()))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::broker::Generation;

    fn identity(incarnation: &str, n: u64) -> Identity {
        Identity { computer: Pin::new(&"A".repeat(43)).unwrap(), incarnation: incarnation.into(), generation: Generation::new("00112233aabbccdd", n).unwrap() }
    }

    /// K as the broker says it: its incarnation, its generation, live or not, its wire and its access.
    fn entry(incarnation: &str, n: u64, live: bool, version: &str, access: &str) -> ComputerEntry {
        let pin = "A".repeat(43);
        let mut computers = crate::broker::Computers::default();
        let list = format!(r#"{{"type":"computers","list":[{{"computer":"{pin}","name":"Studio","incarnation":"{incarnation}","status":{{"reach":{{"state":"reachable"}},"access":{{"state":"{access}"}},"version":{{"state":"{version}","here":"1"}}}}}}]}}"#);
        let catalog = format!(r#"{{"type":"catalog","computer":"{pin}","incarnation":"{incarnation}","generation":{{"start":"00112233aabbccdd","n":{n}}},"live":{live},"total":1,"rows":[{{"id":"x","title":"Qui","cwd":"/w","provider":"codex","state":"idle","updatedAt":1,"waiting":false}}]}}"#);
        for line in [list, catalog] {
            computers.apply(1, crate::broker::protocol::FromBroker::parse(&line).unwrap_or_else(|| panic!("{line}")));
        }
        computers.entries()[0].clone()
    }
    fn live(n: u64) -> ComputerEntry {
        entry("1:2:3", n, true, "same", "ok")
    }

    #[test]
    fn an_archive_at_the_owner_keeps_the_selected_chat_and_removes_its_step() {
        let mut e = live(1);
        let key = ChatKey::new(Computer::Paired(e.pin.clone()), "x").unwrap();
        let selected = Front::Chat(key.clone());
        assert!(may_come(&selected,true,Some(&e)) && in_walk(&key,Some(&e)));
        e.archived.insert("x".into());
        assert!(may_come(&selected,true,Some(&e)), "same resident front");
        assert!(!in_walk(&key,Some(&e)));
        assert!(in_walk(&ChatKey::here("x").unwrap(),Some(&e)), "unrelated local chat");
    }

    #[test]
    fn a_lease_is_asked_once_an_identity_and_again_only_for_the_next_live_generation() {
        // None yet: one is asked for the identity K has now.
        assert_eq!(need(None, Some(&live(1)), Some(1)), Need::Ask(identity("1:2:3", 1)));
        // Asked: kept, granted or not (a refusal or an end leaves it spent for that identity).
        assert_eq!(need(Some(&(1, identity("1:2:3", 1))), Some(&live(1)), Some(1)), Need::Keep);
        // K's session lost: its rows not live under a new generation. No retirement, no ask.
        assert_eq!(need(Some(&(1, identity("1:2:3", 1))), Some(&entry("1:2:3", 2, false, "same", "ok")), Some(1)), Need::Keep);
        // Its next live generation (its core restarted): one new lease, the chat staying.
        assert_eq!(need(Some(&(1, identity("1:2:3", 1))), Some(&live(3)), Some(1)), Need::Ask(identity("1:2:3", 3)));
    }

    /// Astra's review of S1, 4 (guscio-review.test.ts:33): the shell's control connection closed
    /// and opened again on the same broker, which revoked the leases and says the same generation
    /// again. The reader is asked again on the new connection, once, also after a refusal there.
    #[test]
    fn a_reattached_window_asks_once_more_for_the_same_identity() {
        let id = identity("1:2:3", 1);
        // Asked on connection 1 (granted, then revoked as it ended).
        assert_eq!(need(None, Some(&live(1)), Some(1)), Need::Ask(id.clone()));
        let mut asked = (1, id.clone());
        // No connection: nothing can be asked.
        assert_eq!(need(Some(&asked), Some(&live(1)), None), Need::Keep);
        // Connection 2, the same generation: asked again, once.
        assert_eq!(need(Some(&asked), Some(&live(1)), Some(2)), Need::Ask(id.clone()));
        asked = (2, id.clone());
        // Refused there, or granted: never again on connection 2 for that identity.
        for _ in 0..100 {
            assert_eq!(need(Some(&asked), Some(&live(1)), Some(2)), Need::Keep);
        }
    }

    #[test]
    fn k_s_chats_leave_only_when_k_is_gone_replaced_of_another_wire_or_not_confirmed() {
        let had = (1, identity("1:2:3", 1));
        // No longer listed (forgotten).
        assert_eq!(need(Some(&had), None, Some(1)), Need::Retire);
        assert_eq!(need(None, None, Some(1)), Need::Retire);
        // The pairing replaced: another incarnation is another Computer.
        assert_eq!(need(Some(&had), Some(&entry("1:2:9", 1, true, "same", "ok")), Some(1)), Need::Retire);
        // Another wire, live or not.
        assert_eq!(need(Some(&had), Some(&entry("1:2:3", 1, true, "other", "ok")), Some(1)), Need::Retire);
        assert_eq!(need(Some(&had), Some(&entry("1:2:3", 2, false, "other", "ok")), Some(1)), Need::Retire);
        // Its access not confirmed.
        for access in ["unconfirmed", "removed", "unreadable"] {
            assert_eq!(need(Some(&had), Some(&entry("1:2:3", 1, true, "same", access)), Some(1)), Need::Retire, "{access}");
        }
        // Merely not live: it stays.
        assert_eq!(need(Some(&had), Some(&entry("1:2:3", 2, false, "same", "ok")), Some(1)), Need::Keep);
    }

    #[test]
    fn no_loop_whatever_the_broker_says() {
        // As paired.rs's model events run it: asked once an identity, the answer a refusal every time.
        let mut asked: Option<(Attachment, Identity)> = None;
        let mut asks = Vec::new();
        let mut changed = |e: &ComputerEntry| {
            if let Need::Ask(identity) = need(asked.as_ref(), Some(e), Some(1)) {
                asks.push(identity.generation.n);
                asked = Some((1, identity));
            }
        };
        // Repeated updates while live, then while the saved rows are offline, then live again.
        for _ in 0..60 {
            changed(&live(1));
        }
        for _ in 0..40 * 60 {
            changed(&entry("1:2:3", 2, false, "same", "ok"));
        }
        for _ in 0..600 {
            changed(&live(3));
        }
        assert_eq!(asks, vec![1, 3]);
    }

    #[test]
    fn live_catalog_promises_reading_only_for_the_granted_subscribed_chat() {
        let studio = live(1);
        let status = |lease, subscribed| footer(&studio, "x", Some(lease), subscribed, 0.);
        let asked = ReaderLease::Asked("r".into());
        let granted = ReaderLease::Granted("l".into());
        assert_eq!(status(&granted, None), Footer::Authorized);
        assert_eq!(status(&granted, Some("other")), Footer::Authorized);
        assert_eq!(status(&granted, Some("x")), Footer::Reads { waiting: false });
        assert_eq!(status(&asked, None), Footer::Asking);
        assert_eq!(status(&ReaderLease::Ended, Some("x")), Footer::Ended);
        assert_eq!(status(&ReaderLease::Suspended, Some("x")), Footer::Suspended);
        for (why, expected) in [
            (Refusal::NotPaired, "«Studio» non è più abbinato."),
            (Refusal::Incompatible, "La versione di «Studio» è incompatibile."),
            (Refusal::Unreachable, "Impossibile aprire la lettura da «Studio»."),
            (Refusal::Pin, "Impossibile confermare l’identità di «Studio»."),
            (Refusal::Limit, "Su «Studio» è stato raggiunto il limite di letture simultanee."),
            (Refusal::Stale, "La richiesta di lettura per «Studio» non è più valida."),
        ] {
            let refused = ReaderLease::Refused(why);
            let footer = footer(&studio, "x", Some(&refused), Some("x"), 0.);
            assert_eq!(line_for(&studio.name, footer), expected);
        }
    }

    /// K as the broker says it, with its reach.
    fn reached(reach: &str, live: bool) -> ComputerEntry {
        let pin = "A".repeat(43);
        let mut computers = crate::broker::Computers::default();
        let list = format!(r#"{{"type":"computers","list":[{{"computer":"{pin}","name":"Studio","incarnation":"1:2:3","status":{{"reach":{{"state":"{reach}"}},"access":{{"state":"ok"}},"version":{{"state":"same","here":"1"}}}},"seenAt":1795075200000}}]}}"#);
        let catalog = format!(r#"{{"type":"catalog","computer":"{pin}","incarnation":"1:2:3","generation":{{"start":"00112233aabbccdd","n":2}},"live":{live},"total":1,"rows":[{{"id":"x","title":"Qui","cwd":"/w","provider":"codex","state":"idle","updatedAt":1,"waiting":true}}]}}"#);
        for line in [list, catalog] {
            computers.apply(1, crate::broker::protocol::FromBroker::parse(&line).unwrap_or_else(|| panic!("{line}")));
        }
        computers.entries()[0].clone()
    }

    /// Astra's review of S1, 5 (guscio-review.test.ts:19): only the directory's stream ended (or
    /// was reset), the Computer still answering: its rows go not live under a new generation, the
    /// reader is spent, and the footer says the reading resumes, never «Da qui, per ora, la leggi»
    /// nor «non risponde».
    #[test]
    fn the_footer_tells_a_reader_resuming_from_a_computer_that_does_not_answer() {
        let now = 1_795_078_800_000.;
        assert_eq!(footer(&reached("reachable", true), "x", Some(&ReaderLease::Granted("l".into())), Some("x"), now), Footer::Reads { waiting: true });
        assert_eq!(footer(&reached("reachable", false), "x", None, None, now), Footer::Resumes);
        assert_eq!(footer(&reached("connecting", false), "x", None, None, now), Footer::Resumes);
        for reach in ["unreachable", "unknown"] {
            assert!(matches!(footer(&reached(reach, false), "x", None, None, now), Footer::Silent { seen } if seen.starts_with("visto ")), "{reach}");
        }
        assert_eq!(line_for("Studio", Footer::Resumes), "Studio: la lettura riprende…");
        assert_eq!(line_for("Studio", Footer::Silent { seen: "visto oggi alle 18:40".into() }), "Studio non risponde · visto oggi alle 18:40");
        assert_eq!(line_for("Mac-mini", Footer::Reads { waiting: false }), "Questa chat gira su «Mac-mini». Da qui, per ora, la leggi.");
        assert_eq!(line_for("Mac-mini", Footer::Reads { waiting: true }), "Aspetta una risposta su «Mac-mini».");
    }

    /// A Computer as the broker says it, from its lines.
    fn computer(version: &str, live: bool) -> crate::broker::Computers {
        let pin = "A".repeat(43);
        let mut computers = crate::broker::Computers::default();
        let list = format!(r#"{{"type":"computers","list":[{{"computer":"{pin}","name":"Mac-mini","incarnation":"1:2:3","status":{{"reach":{{"state":"reachable"}},"access":{{"state":"ok"}},"version":{{"state":"{version}","here":"1"}}}}}}]}}"#);
        let catalog = format!(r#"{{"type":"catalog","computer":"{pin}","incarnation":"1:2:3","generation":{{"start":"00112233aabbccdd","n":1}},"live":{live},"total":1,"rows":[{{"id":"x","title":"Qui","cwd":"/w","provider":"codex","state":"idle","updatedAt":1,"waiting":false}}]}}"#);
        for line in [list, catalog] {
            computers.apply(1, crate::broker::protocol::FromBroker::parse(&line).unwrap_or_else(|| panic!("{line}")));
        }
        computers
    }

    #[test]
    fn a_forgotten_pin_in_the_change_cannot_regain_a_revision() {
        let mut model = computer("same", true);
        let pin = model.entries()[0].pin.clone();
        let mut paired = Paired::default();
        paired.changed_rows(model.get(&pin));
        assert_eq!(paired.revs.get(&pin), Some(&1));
        let forgotten = model.apply(1, crate::broker::protocol::FromBroker::Computers { list: vec![] });
        assert_eq!(forgotten.changed, [pin.clone()]);
        for (gone, _) in forgotten.retired {
            paired.revs.remove(&gone);
        }
        for changed in forgotten.changed {
            assert!(paired.changed_rows(model.get(&changed)).is_none());
        }
        assert!(!paired.revs.contains_key(&pin));
    }

    #[test]
    fn a_paired_chat_comes_in_front_only_natively_while_its_computer_is_readable() {
        let pin = Pin::new(&"A".repeat(43)).unwrap();
        let there = |id: &str| Front::Chat(ChatKey::new(Computer::Paired(pin.clone()), id).unwrap());
        let live = computer("same", true);
        let entry = live.get(&pin);
        assert!(may_come(&there("x"), true, entry));
        // The web column mode: nothing of a Computer comes in front.
        assert!(!may_come(&there("x"), false, entry));
        // A chat its catalog does not list, or another Computer's entry.
        assert!(!may_come(&there("y"), true, entry));
        assert!(!may_come(&there("x"), true, None));
        // Saved rows only (not live), or another wire: not readable.
        assert!(!may_come(&there("x"), true, computer("same", false).get(&pin)));
        assert!(!may_come(&there("x"), true, computer("other", true).get(&pin)));
        // This Mac's chats and drafts always may, whatever the mode.
        assert!(may_come(&Front::here("x").unwrap(), false, None));
        assert!(may_come(&Front::new_chat(), false, None));
    }

    /// What «Lavora in» offers (`launcher::may_offer`, the reviewer's probes on «Nascondi» and
    /// «Dimentica»): a paired Computer not retired, not hidden from the sidebar, not being forgotten.
    #[test]
    fn lavora_in_offers_only_a_computer_shown_and_not_being_forgotten() {
        assert!(crate::launcher::may_offer(&live(1), false, false));
        assert!(!crate::launcher::may_offer(&live(1), true, false), "hidden from the sidebar");
        assert!(!crate::launcher::may_offer(&live(1), false, true), "«Dimentica» under way");
        assert!(!crate::launcher::may_offer(&entry("1:2:3", 1, true, "other", "ok"), false, false), "another wire");
        assert!(!crate::launcher::may_offer(&entry("1:2:3", 1, true, "same", "removed"), false, false), "its access removed");
        // Reachable or not, it is offered: without its page the native line says so.
        assert!(crate::launcher::may_offer(&entry("1:2:3", 1, false, "same", "ok"), false, false));
    }

    /// A catalog row named `new` (this window's word for a new chat) never comes in front: the
    /// broker's model never takes it in (model.rs `sentinel`), so `<pin>/chat/new` is never listed,
    /// and Studio's launcher and that chat are never one page.
    #[test]
    fn a_chat_named_new_never_comes_in_front() {
        let pin = Pin::new(&"A".repeat(43)).unwrap();
        let mut computers = crate::broker::Computers::default();
        let list = format!(r#"{{"type":"computers","list":[{{"computer":"{pin}","name":"Studio","incarnation":"1:2:3","status":{{"reach":{{"state":"reachable"}},"access":{{"state":"ok"}},"version":{{"state":"same","here":"1"}}}}}}]}}"#);
        let catalog = format!(r#"{{"type":"catalog","computer":"{pin}","incarnation":"1:2:3","generation":{{"start":"00112233aabbccdd","n":1}},"live":true,"total":2,"rows":[{{"id":"new","title":"Nuova","cwd":"/w","provider":"codex","state":"idle","updatedAt":2,"waiting":false}},{{"id":"x","title":"Qui","cwd":"/w","provider":"codex","state":"idle","updatedAt":1,"waiting":false}}]}}"#);
        for line in [list, catalog] {
            computers.apply(1, crate::broker::protocol::FromBroker::parse(&line).unwrap_or_else(|| panic!("{line}")));
        }
        let entry = computers.get(&pin);
        let chat = |id: &str| Front::Chat(ChatKey::new(Computer::Paired(pin.clone()), id).unwrap());
        assert!(may_come(&chat("x"), true, entry));
        assert!(!may_come(&chat("new"), true, entry));
        assert!(may_come(&Front::new_chat_on(pin.clone()), true, entry), "its launcher as ever");
    }

    /// The launcher (a paired Computer's new chat) comes in front natively while that Computer is
    /// paired here, reachable or not (without its page the native line says so); never in the web
    /// column mode, never for another Computer's entry or none, never once it is retired.
    #[test]
    fn a_paired_computers_new_chat_comes_in_front_natively_while_that_computer_is_paired() {
        let pin = Pin::new(&"A".repeat(43)).unwrap();
        let launcher = Front::new_chat_on(pin.clone());
        assert!(may_come(&launcher, true, Some(&live(1))));
        // Its rows not live (its session lost, or not reachable now): still paired, it may.
        assert!(may_come(&launcher, true, Some(&entry("1:2:3", 1, false, "same", "ok"))));
        assert!(!may_come(&launcher, false, Some(&live(1))));
        assert!(!may_come(&launcher, true, None));
        assert!(!may_come(&Front::new_chat_on(Pin::new(&"B".repeat(43)).unwrap()), true, Some(&live(1))));
        // Retired: another wire, or its access no longer confirmed.
        assert!(!may_come(&launcher, true, Some(&entry("1:2:3", 1, true, "other", "ok"))));
        assert!(!may_come(&launcher, true, Some(&entry("1:2:3", 1, true, "same", "removed"))));
        assert!(!may_come(&launcher, true, Some(&entry("1:2:3", 1, true, "same", "unconfirmed"))));
    }
}
