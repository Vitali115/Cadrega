//! A chat attached to a message belongs to the Computer named in the attachment, or to
//! the Computer that holds the message. Its displayed name never chooses a destination.
use crate::broker::protocol::{AccessState, ReachState, VersionState};
use crate::front::{ChatKey, Computer, Front, Pin};
use crate::shell::Shell;
use gpui::Context;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Reference {
    pub id: String,
    pub title: String,
    pub computer: Option<(Pin, String)>,
}

impl Reference {
    pub fn read(value: &Value) -> Option<Self> {
        let id = value.get("id")?.as_str()?;
        if !cadrega_core_client::is_chat_id(id) { return None; }
        let title = value.get("title").map_or(Some(""), Value::as_str)?;
        if title.encode_utf16().count() > 4096 { return None; }
        let computer = match value.get("computer") {
            None => None,
            Some(raw) => {
                let pin = Pin::new(raw.get("pin")?.as_str()?)?;
                let name = raw.get("name")?.as_str()?;
                if name.encode_utf16().count() > 200 { return None; }
                Some((pin, name.to_string()))
            }
        };
        Some(Self { id: id.into(), title: title.into(), computer })
    }

    pub fn wire(&self) -> Value {
        let mut value = json!({"id":self.id,"title":self.title});
        if let Some((pin, name)) = &self.computer {
            value["computer"] = json!({"pin":pin.as_str(),"name":name});
        }
        value
    }

    pub fn label(&self, directory: &BTreeMap<Pin, String>) -> String {
        let title = if self.title.is_empty() { &self.id } else { &self.title };
        match &self.computer {
            Some((pin, old)) => format!("{title} · {}", directory.get(pin).unwrap_or(old)),
            None => title.clone(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Status { Opened, Unreachable, Withdrawn, Unpaired, Unconfirmed, Pending }

impl Status {
    pub fn words(self) -> &'static str {
        match self {
            Self::Opened => "",
            Self::Unreachable => cadrega_i18n::t("shell.remote.unavailableRightNow"),
            Self::Withdrawn => cadrega_i18n::t("shell.remote.chatWithdrawn"),
            Self::Unpaired => cadrega_i18n::t("shell.remote.computerNoLongerPaired"),
            Self::Unconfirmed => cadrega_i18n::t("shell.remote.pairingNeedsConfirmation"),
            Self::Pending => cadrega_i18n::t("shell.remote.waitingForConfirmation"),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Exposed {
    sources: Vec<Front>,
    parent: Front,
    life: u64,
    panel: u64,
    navigation: u64,
    overlay: u64,
}

pub(crate) enum ChatDrop {
    Local(Exposed),
    Paired,
}

#[derive(Default)]
pub(crate) struct Visits {
    next: u64,
    pub(crate) navigation: u64,
    pub(crate) names: std::sync::Arc<BTreeMap<Pin,String>>,
    directory_revision: u64,
    pages: HashMap<String, (Exposed, u64, u64)>,
}

impl Visits {
    pub(crate) fn exposure_for(&self, page: &str, shown: &Exposed) -> Option<u64> {
        self.pages.get(page).filter(|(signature, ..)| signature == shown).map(|(_, visit, _)| *visit)
    }

    pub(crate) fn observation(&self) -> Value {
        let pages: BTreeMap<_,_> = self.pages.iter().map(|(page,(shown,exposure,_))| {
            (page, json!({"exposure":exposure,"sources":shown.sources.iter().map(Front::text).collect::<Vec<_>>() }))
        }).collect();
        json!(pages)
    }
}

fn on(front: &Front) -> &Computer {
    match front { Front::Chat(key) => key.computer(), Front::Draft(computer, _) => computer }
}

fn id_of(front: &Front) -> &str {
    match front { Front::Chat(key) => key.id(), Front::Draft(_, id) => id }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct NativeVisit { navigation: u64, panel: u64, overlay: u64 }

/// Kept by the button from its layout through the press, release and accessibility action.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Chip {
    pub source: String,
    pub item: String,
    /// Position in the message's stored attachments, including any unreadable entries.
    occurrence: usize,
    pub reference: Reference,
    pub visit: NativeVisit,
}

impl Chip {
    pub(crate) fn in_item(item: &cadrega_core_client::Item, visit: NativeVisit) -> impl Iterator<Item = Chip> + '_ {
        item.rest.get("chats").and_then(Value::as_array).into_iter().flatten().enumerate().filter_map(move |(occurrence, raw)| {
            Some(Chip { source: item.conversation_id.clone(), item: item.id.clone(), occurrence, reference: Reference::read(raw)?, visit })
        })
    }

    pub(crate) fn still_in(&self, item: &cadrega_core_client::Item) -> bool {
        self.source == item.conversation_id && self.item == item.id && item.rest.get("chats")
            .and_then(|chats| chats.get(self.occurrence)).and_then(Reference::read).as_ref() == Some(&self.reference)
    }
}

#[cfg(test)]
impl Chip {
    pub fn test(id: &str) -> Self {
        Self { source:"chat".into(), item:"message".into(), occurrence:0, reference:Reference { id:id.into(), title:id.into(), computer:None }, visit:NativeVisit::default() }
    }
}

#[derive(Clone, Debug, Default)]
pub(crate) struct NativeLabels {
    pub directory: std::sync::Arc<BTreeMap<Pin,String>>,
    pub visit: NativeVisit,
    pub refusal: Option<(Chip,Status)>,
}

impl NativeLabels {
    pub fn label(&self, chip: &Chip) -> String {
        let title = chip.reference.label(&self.directory);
        match &self.refusal {
            Some((pressed,status)) if pressed == chip => format!("{title} · {}", status.words()),
            _ => title,
        }
    }
}

impl Shell {
    pub(crate) fn native_reference_visit(&self) -> NativeVisit {
        NativeVisit { navigation:self.references.navigation, panel:self.computers.panel_exposure, overlay:self.overlay_layer }
    }

    pub(crate) fn native_reference(&mut self, source: &ChatKey, reader: Option<gpui::Entity<crate::timeline::native::NativeTimeline>>, chip: &Chip, cx: &mut Context<Self>) {
        if self.pano_showing() || self.modal() || self.pending_chat().is_some() || self.switch.is_some()
            || source.id() != chip.source || chip.visit != self.native_reference_visit() { return; }
        let Some(reader) = reader.filter(|r| r.read(cx).holds_reference(chip)) else { return };
        match self.reference_destination(source.computer(), &chip.reference) {
            Ok(target) => {
                // A chat's reference pressed: the person's road (sidebar/later.rs `Taking`).
                self.later_brought(&Front::Chat(target.clone()));
                self.go_to(Front::Chat(target),1.,0.,cx)
            }
            Err(status) => {
                reader.update(cx, |timeline, cx| { timeline.reference_refused(chip,status); cx.notify(); });
                cx.notify();
            }
        }
    }
    pub(crate) fn refresh_reference_names(&mut self) {
        let paired = self.paired_entries().iter().filter(|e| e.status.access.state != AccessState::Removed);
        let names = &self.references.names;
        if paired.clone().count() == names.len() && paired.clone().all(|e| names.get(&e.pin) == Some(&e.name)) { return; }
        self.references.names = std::sync::Arc::new(paired.map(|e| (e.pin.clone(),e.name.clone())).collect());
        self.references.directory_revision += 1;
    }

    pub(crate) fn reference_destination(&self, containing: &Computer, reference: &Reference) -> Result<ChatKey,Status> {
        let home = match &reference.computer {
            None => containing.clone(),
            Some((pin, _)) if self.broker.as_ref().and_then(|b| b.self_pin()) == Some(pin) => Computer::Here,
            Some((pin, _)) => Computer::Paired(pin.clone()),
        };
        let key = ChatKey::new(home, &reference.id).ok_or(Status::Withdrawn)?;
        if let Some(pin) = key.computer().pin() {
            let Some(entry) = self.paired_entry(pin) else {
                let directory_known = self.broker.as_ref().is_some_and(|b| b.directory_confirmed());
                return Err(if directory_known { Status::Unpaired } else { Status::Pending });
            };
            match entry.status.access.state {
                AccessState::Removed => return Err(Status::Unpaired),
                AccessState::Unconfirmed | AccessState::Unreadable => return Err(Status::Unconfirmed),
                _ => {}
            }
            if entry.status.version.state == VersionState::Other { return Err(Status::Unconfirmed); }
            if entry.status.reach.state == ReachState::Unreachable { return Err(Status::Unreachable); }
            if !self.computer_reachable_now(pin) || crate::paired::readable(entry).is_none() { return Err(Status::Pending); }
            if !entry.rows.iter().any(|c| c.id == key.id()) {
                return Err(if entry.rows.len() as u64 == entry.total { Status::Withdrawn } else { Status::Pending });
            }
            if !self.may_come_in(&Front::Chat(key.clone())) { return Err(Status::Pending); }
        } else {
            let Some(model) = self.model.as_ref().filter(|m| m.state.is_bootstrapped()) else { return Err(Status::Pending) };
            if model.state.conversation(key.id()).is_none_or(|c| c.bot_deleted_at.unwrap_or(0.) != 0.) { return Err(Status::Withdrawn); }
        }
        Ok(key)
    }

    /// What the document actually shows, read again when applying a queued gesture.
    pub(crate) fn reference_exposed(&self, page: &str) -> Option<Exposed> {
        if self.pano_showing() || self.modal() || self.pending_chat().is_some() || self.switch.is_some() { return None; }
        let physical = self.surfaces.page(page).filter(|p| p.ready && p.placed)?;
        let parent_page = if self.column_native(&self.current) && let Some(pin) = self.current.paired() { crate::computer_helpers::page_of(pin) } else { self.column_surface(&self.current) };
        let mut sources = Vec::new();
        // A Job owns just its signed band on this physical helper.
        if let Some((drawn, exposure)) = self.surfaces.host_band(page) {
            let job = self.exposed_job()?;
            if *exposure != job.exposure { return None; }
            if !(drawn == &job.owner && page == parent_page || drawn == &job.target && page == job.target_surface()) { return None; }
            sources.push(Front::Chat(drawn.clone()));
        } else if page == crate::side::SIDE_COMPOSER {
            let panel = self.panel_of(&self.current);
            let crate::model::ChatPlace::Side { conversation, .. } = panel.full_chat(self.current.local()?) else { return None };
            if !panel.open || conversation != self.side.chat { return None; }
            sources.push(Front::Chat(ChatKey::here(conversation)?));
        } else if crate::remote_tab::is_bot_transcript(page) && self.paired_bot_transcript(&self.current)
            && page == crate::bot::chat_page(&self.current) {
            sources.push(self.current.clone());
        } else if page == parent_page {
            if self.current.paired().is_none() && self.panel_of(&self.current).place_for(&self.current) != crate::model::ChatPlace::Column { return None; }
            if self.current.paired().is_some() && self.remote_tab_covers(&self.current) && self.selected_child(&self.current).is_none() { return None; }
            sources.push(self.current.clone());
            if let Some((drawn, exposure)) = self.surfaces.drawn_band(page)
                && self.surfaces.band_place(page).is_some()
                && self.side_binding(&self.current).is_some_and(|b| b.target == *drawn && b.exposure == *exposure && b.target.computer() == b.owner.computer()) {
                sources.push(Front::Chat(drawn.clone()));
            }
        } else { return None; }
        Some(Exposed { sources, parent:self.current.clone(), life:physical.generation, panel:self.computers.panel_exposure, navigation:self.references.navigation, overlay:self.overlay_layer })
    }

    pub(crate) fn chat_drop_target(&self, page: &str) -> Option<ChatDrop> {
        let signature = self.reference_exposed(page)?;
        if self.surfaces.host_band(page).is_some() && !self.surfaces.band_painted(page) { return None; }
        if signature.sources.iter().any(|source| !on(source).is_here()) { return Some(ChatDrop::Paired); }
        (signature.sources.len() == 1).then_some(ChatDrop::Local(signature))
    }

    pub(crate) fn tell_references(&mut self) {
        let ids: Vec<_> = self.surfaces.ids().filter(|id| id.as_str() == crate::column::COMPOSER || id.as_str() == crate::side::SIDE_COMPOSER
            || id.starts_with("composer@") || id.starts_with("chat:") || crate::remote_tab::is_bot_transcript(id)).cloned().collect();
        self.references.pages.retain(|id,_| self.surfaces.has(id));
        for id in ids {
            let Some(signature) = self.reference_exposed(&id) else {
                if self.references.pages.remove(&id).is_some() {
                    self.surfaces.context(&self.helper,&id,json!({"chatReferences":null,"chatReferenceResult":null}));
                }
                continue;
            };
            let version = self.references.directory_revision;
            let previous = self.references.pages.get(&id);
            let changed = previous.is_none_or(|(old,..)| old != &signature);
            if !changed && previous.is_some_and(|(_,_,v)| *v == version) { continue; }
            let exposure = if changed {
                self.references.next += 1;
                self.references.next
            } else { self.references.pages[&id].1 };
            self.references.pages.insert(id.clone(), (signature,exposure,version));
            let directory: Vec<_> = self.references.names.iter().map(|(pin,name)| json!({"pin":pin.as_str(),"name":name})).collect();
            let mut context = json!({"chatReferences":{"computers":directory,"exposure":exposure}});
            if changed { context["chatReferenceResult"] = Value::Null; }
            self.surfaces.context(&self.helper,&id,context);
        }
    }

    pub(crate) fn page_reference(&mut self, page: &str, source: &str, exposure: u64, request_id: u64, raw: &Value, cx: &mut Context<Self>) {
        if !(1..=9_007_199_254_740_991).contains(&request_id) { return; }
        let Some(reference) = Reference::read(raw) else { return };
        let Some(signature) = self.reference_exposed(page) else { return };
        if self.surfaces.host_band(page).is_some() && !self.surfaces.band_painted(page) { return; }
        if !self.references.pages.get(page).is_some_and(|(old, issued,_)| *old == signature && *issued == exposure) { return; }
        let Some(actor) = signature.sources.iter().find(|f| id_of(f) == source) else { return };
        let destination = self.reference_destination(on(actor), &reference);
        let status = destination.as_ref().err().copied().unwrap_or(Status::Opened);
        self.surfaces.context(&self.helper,page,json!({"chatReferenceResult":{"requestId":request_id,"source":source,"ref":reference.wire(),"status":status}}));
        if let Ok(key) = destination {
            // A page's reference pressed: the person's road (sidebar/later.rs `Taking`).
            self.later_brought(&Front::Chat(key.clone()));
            self.go_to(Front::Chat(key),1.,0.,cx);
        }
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::broker::{Broker, Said, protocol::FromBroker, supervisor::fake};
    use crate::helper::Helper;
    use crate::protocol::SurfaceQuery;
    use gpui::AppContext;
    use std::io::Read;

    #[test]
    fn a_refusal_marks_only_the_pressed_occurrence_of_an_identical_chip_in_one_message() {
        let reference = json!({"id":"same","title":"Rapporto","computer":{"pin":"K".repeat(43),"name":"Studio"}});
        let mut item = serde_json::from_value(json!({"id":"m1","conversationId":"parent","kind":"user","status":"completed",
            "chats":[reference.clone(), {}, reference]})).unwrap();
        let mut labels = NativeLabels::default();
        let chips: Vec<_> = Chip::in_item(&item, labels.visit).collect();
        assert_eq!(chips.len(), 2);
        labels.refusal = Some((chips[1].clone(), Status::Unreachable));
        assert_eq!(labels.label(&chips[0]), "Rapporto · Studio");
        assert_eq!(labels.label(&chips[1]), "Rapporto · Studio · non raggiungibile ora");
        assert!(chips[1].still_in(&item));
        item.rest.get_mut("chats").unwrap().as_array_mut().unwrap().pop();
        assert!(chips[0].still_in(&item));
        assert!(!chips[1].still_in(&item), "the remaining twin cannot receive the old press");
    }

    fn status(pin: &Pin, name: &str, reach: &str, access: &str) -> Value {
        json!({"type":"computers","list":[{"computer":pin.as_str(),"name":name,"incarnation":"1:2:3",
            "status":{"reach":{"state":reach},"access":{"state":access},"version":{"state":"same","here":"1"}}}]})
    }
    fn catalog(pin: &Pin, n: usize, rows: &[Value], total: usize) -> Value {
        json!({"type":"catalog","computer":pin.as_str(),"incarnation":"1:2:3","generation":{"start":"00112233aabbccdd","n":n},"live":true,"total":total,"rows":rows})
    }
    fn hear(broker: &mut Broker, frame: Value) {
        broker.hear(Said::Frame { attachment:1, frame:FromBroker::parse(&frame.to_string()).unwrap() });
    }
    fn messages(socket: &mut std::os::unix::net::UnixStream) -> Vec<Value> {
        socket.set_nonblocking(true).unwrap();
        let mut bytes = String::new();
        if let Err(e) = socket.read_to_string(&mut bytes) { assert_eq!(e.kind(),std::io::ErrorKind::WouldBlock); }
        bytes.lines().map(|line| serde_json::from_str(line).unwrap()).collect()
    }

    #[test]
    fn a_qualified_chip_keeps_its_computer_across_rename_offline_and_removal() {
        let mini = Pin::new(&"K".repeat(43)).unwrap();
        let here = Pin::new(&"H".repeat(43)).unwrap();
        let row = json!({"id":"same","title":"Same","cwd":"/w","provider":"codex","state":"idle","updatedAt":1,"waiting":false});
        let local = Reference::read(&json!({"id":"same","title":"Report"})).unwrap();
        let remote = Reference::read(&json!({"id":"same","title":"Report","computer":{"pin":mini.as_str(),"name":"Last name"}})).unwrap();
        assert!(Reference::read(&json!({"id":"same","title":"Report","computer":{"pin":"invalid","name":"Same name"}})).is_none());
        assert!(Reference::read(&json!({"id":"same","title":"Report","computer":null})).is_none());
        let (helper, mut wire) = Helper::piped();
        let mut app = gpui::TestAppContext::single();
        let shell = app.new(|cx| Shell::new(helper,cx));
        shell.update(&mut app, |s,cx| {
            let (launch,_) = fake::launch(&std::env::temp_dir(),String::new(),None);
            let (mut broker,_mail) = Broker::new(launch);
            broker.hear(Said::Attached { attachment:1 });
            hear(&mut broker,json!({"type":"welcome","selfPin":here.as_str()}));
            hear(&mut broker,status(&mini,"Studio","reachable","ok"));
            hear(&mut broker,catalog(&mini,1,std::slice::from_ref(&row),1));
            s.broker = Some(broker);
            let mut model = crate::model::Model::new("http://127.0.0.1:1","test").unwrap();
            model.state.bootstrap(model.state.since(),serde_json::from_value(json!({"conversations":[row.clone()],"approvals":[],"defaultCwd":"/w","providers":[]})).unwrap());
            s.model = Some(model);
            s.column.on = true;
            let here_key = ChatKey::here("same").unwrap();
            let there = Computer::Paired(mini.clone());
            let there_key = ChatKey::new(there.clone(),"same").unwrap();
            assert_eq!(s.reference_destination(&Computer::Here,&local), Ok(here_key.clone()));
            assert_eq!(s.reference_destination(&there,&local), Ok(there_key.clone()));
            assert_eq!(s.reference_destination(&Computer::Here,&remote), Ok(there_key));
            let inverse = Reference { computer:Some((here.clone(),"MacBook".into())), ..local.clone() };
            assert_eq!(s.reference_destination(&there,&inverse), Ok(here_key.clone()));
            s.refresh_reference_names();
            assert_eq!(remote.label(&s.references.names),"Report · Studio");
            s.current = Front::Chat(here_key);
            let page = crate::column::COMPOSER;
            s.surfaces.test_open(&s.helper,page,SurfaceQuery::Composer);
            s.tell_references();
            let (_, visit, _) = s.references.pages[page];
            assert!(messages(&mut wire).iter().any(|m| m.pointer("/context/chatReferences/exposure") == Some(&json!(visit))));
            hear(s.broker.as_mut().unwrap(),status(&mini,"Studio","unreachable","ok"));
            s.page_reference(page,"other",visit,5,&remote.wire(),cx);
            s.page_reference(page,"same",visit+1,6,&remote.wire(),cx);
            assert!(messages(&mut wire).is_empty());
            s.page_reference(page,"same",visit,7,&remote.wire(),cx);
            assert!(messages(&mut wire).iter().any(|m| m.pointer("/context/chatReferenceResult") ==
                Some(&json!({"requestId":7,"source":"same","ref":remote.wire(),"status":"unreachable"}))));
            assert!(s.pending_chat().is_none());
            hear(s.broker.as_mut().unwrap(),status(&mini,"Studio","reachable","unconfirmed"));
            assert_eq!(s.reference_destination(&Computer::Here,&remote),Err(Status::Unconfirmed));
            hear(s.broker.as_mut().unwrap(),status(&mini,"Studio","reachable","ok"));
            hear(s.broker.as_mut().unwrap(),catalog(&mini,2,&[],1));
            assert_eq!(s.reference_destination(&Computer::Here,&remote),Err(Status::Pending));
            hear(s.broker.as_mut().unwrap(),catalog(&mini,3,&[],0));
            assert_eq!(s.reference_destination(&Computer::Here,&remote),Err(Status::Withdrawn));
            hear(s.broker.as_mut().unwrap(),json!({"type":"computers","list":[]}));
            s.refresh_reference_names();
            assert_eq!(s.reference_destination(&Computer::Here,&remote),Err(Status::Unpaired));
            assert_eq!(remote.label(&s.references.names),"Report · Last name");
            s.broker.as_mut().unwrap().hear(Said::Stopped { paired:false });
            s.page_reference(page,"same",visit,9,&remote.wire(),cx);
            assert!(messages(&mut wire).iter().any(|m| m.pointer("/context/chatReferenceResult") ==
                Some(&json!({"requestId":9,"source":"same","ref":remote.wire(),"status":"unpaired"}))),
                "the supervisor confirmed the last pairing was removed before closing the broker");
            assert!(s.pending_chat().is_none());
            s.broker.as_mut().unwrap().hear(Said::Attached { attachment:2 });
            assert_eq!(s.reference_destination(&Computer::Here,&remote),Err(Status::Pending),
                "a new attachment must publish its own directory");
            s.references.navigation += 1;
            s.tell_references();
            assert!(messages(&mut wire).iter().any(|m| m.pointer("/context/chatReferenceResult")==Some(&Value::Null)));
            s.page_reference(page,"same",visit,8,&local.wire(),cx);
            assert!(messages(&mut wire).is_empty());
        });
        app.quit();
    }
}
