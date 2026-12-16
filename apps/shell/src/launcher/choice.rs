use super::{Entry, Folder, MatchFrom, record};
use crate::front::{Computer, Front, Pin};
use crate::shell::Shell;
use cadrega_core_client::Projects;
use gpui::Context;
use serde_json::{Value, json};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Intent {
    Front,
    ComputerHeading,
    Project(String),
    Folder(Folder),
    Projectless,
    Default,
    Resume,
    Switch,
}

/// The comparison that brought the person here. A confirmed folder always stays selected.
#[derive(Clone)]
enum Comparison {
    Default,
    From { source: MatchFrom, used_default: bool },
}

#[derive(Default)]
pub(crate) struct Visit {
    pub n: u64,
    pub restore: bool,
    pub reason: Option<String>,
    front: Option<Computer>,
    proposal: Option<(u64, Option<MatchFrom>, Value)>,
    comparison: Option<Comparison>,
    published: std::collections::BTreeMap<Computer, u64>,
}

impl Visit {
    fn next(&mut self) {
        self.n += 1;
        if let Some(owner) = &self.front {
            self.published.insert(owner.clone(), self.n);
        }
    }

    /// A send may finish after the person left its draft. Visiting it again supersedes the send.
    fn finish(&mut self, on: &Computer, visit: u64) -> bool {
        if self.published.get(on) != Some(&visit) { return false; }
        self.published.remove(on);
        true
    }
}

fn location(computer: &Computer) -> Front {
    Front::Draft(computer.clone(),cadrega_core_client::NEW_CHAT.into())
}

fn owner(front: &Front) -> Computer {
    front.paired().cloned().map_or(Computer::Here,Computer::Paired)
}

fn primary(front: &Front) -> Option<&Computer> {
    match front { Front::Draft(on,id) if id == cadrega_core_client::NEW_CHAT => Some(on), _ => None }
}

fn folder(path: &str) -> Option<Folder> {
    if path == cadrega_sidebar::NO_PROJECT { return Some(Folder::Projectless {projectless:true}) }
    cadrega_core_client::project_path(path).then(|| Folder::Path {cwd:path.into()})
}

fn local_folder(directory: &str, chat: Option<&cadrega_core_client::Conversation>) -> Folder {
    let path = match chat {
        Some(c) if c.projectless || c.bot.is_some() || c.group.is_some() => cadrega_sidebar::NO_PROJECT,
        Some(c) => c.project_folder(),
        None => directory,
    };
    folder(path).unwrap_or(Folder::Projectless { projectless: true })
}

impl Shell {
    pub(crate) fn project_catalog(&self, on:&Computer) -> Option<&Projects> {
        match on {
            Computer::Here => self.model.as_ref()?.state.projects.as_ref(),
            Computer::Paired(pin) => self.paired_entry(pin)?.projects.as_ref(),
        }
    }

    fn launch_incarnation(&self, on:&Computer) -> Option<&str> {
        self.paired_entry(on.pin()?).map(|e| e.incarnation.as_str())
    }

    pub(crate) fn launch_entry(&self,on:&Computer) -> Option<&Entry> {
        self.sidebar.computers.launch.get(on,self.launch_incarnation(on))
    }

    fn default_folder(&self, on:&Computer) -> Option<Folder> {
        if on.is_here() { return Some(Folder::Projectless { projectless: true }); }
        folder(self.project_catalog(on)?.default_cwd.as_deref()?)
    }

    pub(crate) fn selected_folder(&self,on:&Computer) -> Option<Folder> {
        // A completed local launch no longer owns the next draft's choice.
        if let Some(entry) = self.launch_entry(on).filter(|e| e.open || !on.is_here()) { return entry.folder.clone() }
        if on.is_here() { return Some(local_folder(&self.sidebar.directory, None)); }
        self.default_folder(on)
    }

    fn source_project(&self,on:&Computer) -> Option<MatchFrom> {
        if let Some(matching) = self.launch_entry(on).and_then(|e| e.matching.clone()) { return Some(matching); }
        let Folder::Path {cwd} = self.selected_folder(on)? else { return None };
        Some(MatchFrom {computer:record::key(on).into(),cwd, incarnation:self.launch_incarnation(on).map(str::to_owned)})
    }

    fn relation_list(&self, on: &Computer, source: Option<&MatchFrom>) -> Vec<Value> {
        let host = on.pin().map(Pin::as_str);
        let mut rows: Vec<_> = source.into_iter().flat_map(|s| self.sidebar.relations.others(s))
            .filter(|(target, _, _)| *target != on)
            .map(|(target, complete, choices)| json!({"computer":target.pin().map(Pin::as_str),"complete":complete,"checkouts":choices}))
            .collect();
        let pending = self.launch_entry(on).and_then(|entry| entry.matching.as_ref());
        let compared = match &self.launch.comparison {
            Some(Comparison::Default) => { rows.push(json!({"computer":host,"complete":true,"checkouts":[]})); return rows; }
            Some(Comparison::From {source, used_default}) => Some((source, *used_default)),
            None => pending.map(|source| (source, false)),
        };
        if let Some((from, used_default)) = compared {
            let (complete, choices) = self.sidebar.relations.matches(from, on);
            // A changed catalog can remove a relation. A previously chosen checkout never becomes
            // “the default” just because the new catalog no longer relates it to the source.
            if pending.is_some() || !choices.is_empty() || used_default {
                rows.push(json!({"computer":host, "complete":complete, "checkouts":choices}));
            }
        }
        rows
    }

    pub(crate) fn launch_arrival(&mut self,front:&Front) {
        let new = primary(front).cloned();
        if self.launch.front != new {
            self.launch.front = new.clone();
            self.launch.next();
            self.launch.proposal = None;
            self.launch.reason = None;
            self.launch.comparison = None;
        } else if new.as_ref().map_or(!self.sidebar.computers.launch.was_in_launcher, |on| self.launch_entry(on).is_some()) {
            return;
        }
        if self.launch.restore { return }
        self.open_primary(new.as_ref());
        let record = &mut self.sidebar.computers.launch;
        let was = (record.was_in_launcher,record.last.clone());
        record.was_in_launcher = new.as_ref().is_some_and(|c| record.entries.get(record::key(c)).is_some_and(|entry| entry.open));
        if let Some(on) = new && record.was_in_launcher { record.last=Some(record::key(&on).into()); }
        if was != (record.was_in_launcher,record.last.clone()) { self.save_computers_view(); }
    }

    /// Coming to a primary draft by a swipe or on startup has the same window record as its plus.
    fn open_primary(&mut self, on: Option<&Computer>) {
        let Some(on) = on else { return };
        if !self.launcher_on() || !self.model.as_ref().is_some_and(|m| m.state.is_bootstrapped()) { return }
        if on.pin().is_some_and(|pin| self.paired_entry(pin).is_none()) { return }
        if self.launch_entry(on).is_some_and(|entry| entry.open) { return }
        let entry = Entry {
            incarnation: self.launch_incarnation(on).map(str::to_owned),
            folder: self.selected_folder(on),
            open: true,
            matching: None,
        };
        self.sidebar.computers.launch.entries.insert(record::key(on).into(), entry);
    }

    pub(crate) fn restore_launch(&mut self,cx:&mut Context<Self>) {
        if !self.launcher_on() { return }
        if self.broker.as_ref().is_some_and(|b| b.computers().listed) {
            let stale: Vec<_> = self.sidebar.computers.launch.entries.iter().filter_map(|(id, entry)| {
                let pin = Pin::new(id)?;
                self.paired_entry(&pin).is_none_or(|e| Some(&e.incarnation) != entry.incarnation.as_ref()).then_some(pin)
            }).collect();
            if !stale.is_empty() {
                for pin in stale {
                    self.sidebar.computers.launch.forget(&pin);
                    self.launch.published.remove(&Computer::Paired(pin));
                }
                self.save_computers_view();
            }
        }
        if !self.launch.restore { return }
        let record = &self.sidebar.computers.launch;
        let Some(on) = record.last.as_deref().and_then(record::computer).filter(|_|record.was_in_launcher) else {self.launch.restore=false; return};
        if on.pin().is_some_and(|p| self.paired_entry(p).is_none()) {return}
        self.launch.restore=false;
        if self.launch_entry(&on).is_some_and(|e|e.open) {
            self.choose_launch(on,Intent::Resume,cx);
        }
    }

    pub(crate) fn choose_hereabouts(&mut self, cx:&mut Context<Self>) {
        let front = super::destination(&self.current,self.pending_chat());
        self.choose_launch(owner(&front),Intent::Front,cx);
    }

    pub(crate) fn choose_launch(&mut self, on:Computer, intent:Intent, cx:&mut Context<Self>) {
        self.sync_project_links();
        let previous = super::destination(&self.current,self.pending_chat());
        let from = owner(&previous);
        if !self.may_come_in(&location(&on)) { self.refuse_launch(cadrega_i18n::t("shell.launcher.computerUnavailable"),cx); return; }
        let old = self.launch_entry(&on).cloned();
        let mut comparison = None;
        let mut matching = None;
        let mut intent = intent;
        if intent == Intent::ComputerHeading { intent=if on==from {Intent::Front} else {Intent::Default}; }
        let selected = match intent {
            Intent::Front if primary(&previous).is_some() => {
                matching=old.as_ref().and_then(|s|s.matching.clone());
                self.selected_folder(&on)
            }
            Intent::Front if on.is_here() => {
                let chat = previous.chat().and_then(|k| self.model.as_ref()?.state.conversation(k.here_id()?));
                Some(local_folder(&self.sidebar.directory, chat))
            }
            Intent::Front => {
                let entry=on.pin().and_then(|p|self.paired_entry(p));
                let id=previous.chat().map(|k|k.id());
                if let Some(row)=entry.and_then(|e|e.rows.iter().find(|r|Some(r.id.as_str())==id)) && row.projectless {
                    Some(Folder::Projectless {projectless:true})
                } else { id.and_then(|id|entry?.chat_project(id)).and_then(|p|folder(&p.cwd)) }
            }
            Intent::Project(cwd) => {
                if !on.is_here() && !self.project_catalog(&on).is_some_and(|p|p.find(&cwd).is_some_and(|p| !p.hidden)) {
                    self.refuse_launch(cadrega_i18n::t("shell.launcher.theSelectedProjectIsNo"),cx); return;
                }
                folder(&cwd)
            }
            Intent::Folder(folder) if folder.valid() => Some(folder),
            Intent::Folder(_) => { self.refuse_launch(cadrega_i18n::t("shell.launcher.chooseAnotherFolder"),cx); return; }
            Intent::Projectless => Some(Folder::Projectless {projectless:true}),
            Intent::Default => {
                let chosen = self.default_folder(&on);
                if let Some(Folder::Path { cwd }) = &chosen {
                    self.sidebar.notice = Some((None, cadrega_i18n::tf("shell.launcher.defaultFolderOn", &[("value", &(self.sidebar.relations.name(&on)).to_string()), ("cwd", &(cwd).to_string())])));
                }
                chosen
            }
            Intent::Resume => {
                let Some(old)=&old else { self.refuse_launch(cadrega_i18n::t("shell.launcher.theDraftIsNoLonger"),cx); return };
                matching=old.matching.clone(); old.folder.clone()
            }
            Intent::Switch if on == from => self.selected_folder(&on),
            Intent::Switch => {
                let source=self.source_project(&from);
                let (complete, choices)=source.as_ref().map_or((true,&[][..]),|s|self.sidebar.relations.matches(s,&on));
                let known_origin = source.as_ref().and_then(|s| self.project_catalog(&record::computer(&s.computer)?)?.find(&s.cwd)?.origin.as_ref()).is_some();
                if let Some(s) = source.as_ref().filter(|s| s.computer == record::key(&on) && s.incarnation.as_deref() == self.launch_incarnation(&on)) {
                    folder(&s.cwd)
                } else if !known_origin {
                    comparison = Some(Comparison::Default);
                    self.default_folder(&on)
                } else {
                    comparison = source.clone().map(|source| Comparison::From { source, used_default: complete && choices.is_empty() });
                    match choices {
                        [one] if complete => folder(&one.cwd),
                        [] if complete => self.default_folder(&on),
                        _ => { matching = source; None }
                    }
                }
            }
            Intent::ComputerHeading => unreachable!(),
        };
        self.launch.restore=false;
        self.sidebar.imagine=false;
        self.sidebar.artifacts=false;
        if on.is_here() && let Some(f)=&selected { self.sidebar.directory=f.directory().into(); self.tell_new_chat(); }
        if self.launcher_on() {
            let incarnation=self.launch_incarnation(&on).map(str::to_owned);
            let id=record::key(&on).to_owned();
            let entry=Entry {incarnation,folder:selected,open:true,matching};
            self.sidebar.computers.launch.entries.insert(id.clone(),entry);
            self.sidebar.computers.launch.last=Some(id);
            self.sidebar.computers.launch.was_in_launcher=true;
            self.launch.front=Some(on.clone());
            self.launch.reason = None;
            self.launch.comparison = comparison;
            self.launch.proposal=None;
            self.launch.next();
            self.save_computers_view();
        }
        self.go_to(location(&on),1.,0.,cx);
        cx.notify();
    }

    pub(crate) fn refuse_launch(&mut self,why:&str,cx:&mut Context<Self>) {
        self.launch.next();
        self.launch.reason = Some(why.into());
        if self.launch.front.is_none() { self.sidebar.notice = Some((None, why.to_string())); }
        cx.notify();
    }

    pub(crate) fn check_launch(&self) -> Value {
        let Some(on)=primary(&self.current) else {return Value::Null};
        json!({"computer":record::key(on),"folder":self.selected_folder(on),"visit":self.launch.n,"reason":self.launch.reason})
    }

    pub(crate) fn launch_facts(&self,on:&Computer) -> Value {
        let projects=self.project_catalog(on);
        let selected=self.selected_folder(on);
        let source=self.source_project(on);
        let choices=projects.into_iter().flat_map(Projects::visible).map(|p|json!({"cwd":p.cwd,"pinned":p.pinned,"branch":p.branch})).collect::<Vec<_>>();
        let reason = self.launch.reason.as_deref();
        json!({"draft":"new","visit":self.launch.n,"folder":selected,"reason":reason,"projects":choices,
            "folders":projects.is_some_and(|p|p.folders==Some(1)), "related":self.relation_list(on, source.as_ref())})
    }

    pub(crate) fn sync_launch_proposal(&mut self) {
        let front=super::destination(&self.current,self.pending_chat());
        let Some(on)=primary(&front) else {return};
        if !self.launcher_on() {return}
        if !self.launch.restore && (self.launch.front.as_ref() != Some(on) || self.launch_entry(on).is_none())
            && self.model.as_ref().is_some_and(|m| m.state.is_bootstrapped()) {
            self.launch_arrival(&front);
        }
        let source=self.source_project(on);
        let revision = self.sidebar.relations.revision;
        if self.launch.proposal.as_ref().is_some_and(|(old, key, _)| *old == revision && *key == source) {
            return;
        }
        let next = json!(self.relation_list(on, source.as_ref()));
        if self.launch.proposal.as_ref().is_some_and(|(_, _, previous)| previous != &next) {
            self.launch.next();
        }
        self.launch.proposal = Some((revision, source, next));
    }

    pub(crate) fn launch_visit(&mut self,page:Option<&Pin>,draft:Option<&str>,visit:Option<u64>) -> bool {
        let front=super::destination(&self.current,self.pending_chat());
        if !super::may_ask(self.launcher_on(),&front,page) {return false}
        if draft.is_none() && visit.is_none() {return true}
        self.sync_project_links();
        self.sync_launch_proposal();
        draft==Some("new") && visit==Some(self.launch.n) && primary(&front).is_some()
    }

    pub(crate) fn launch_created(&mut self,on:&Computer,visit:Option<u64>) -> bool {
        // A page from before the place contract still follows the original landing rule.
        let Some(visit) = visit else { return true };
        if !self.launch.finish(on, visit) || !self.launch_entry(on).is_some_and(|entry| entry.open) {
            return false;
        }
        let record = &mut self.sidebar.computers.launch;
        if let Some(entry) = record.entries.get_mut(record::key(on)) {
            entry.open = false;
        }
        if record.last.as_deref() == Some(record::key(on)) { record.was_in_launcher = false; }
        self.save_computers_view();
        let front = super::destination(&self.current, self.pending_chat());
        primary(&front) == Some(on) && self.launch.n == visit
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_new_chat_follows_the_front_project_or_the_explicit_choice() {
        for directory in ["", cadrega_sidebar::NO_PROJECT] {
            assert_eq!(local_folder(directory, None).directory(), cadrega_sidebar::NO_PROJECT);
        }
        assert_eq!(local_folder("/chosen", None).directory(), "/chosen");
        let mut c: cadrega_core_client::Conversation = serde_json::from_value(json!({
            "id":"a", "title":"chat", "cwd":"/active", "provider":"codex",
            "state":"idle", "runId":null, "updatedAt":1, "createdAt":1
        })).unwrap();
        assert_eq!(local_folder("", Some(&c)).directory(), "/active");
        c.projectless = true;
        assert_eq!(local_folder("/old", Some(&c)).directory(), cadrega_sidebar::NO_PROJECT);
    }

    #[test]
    fn a_late_creation_closes_its_own_visit_once_even_after_leaving() {
        let here = Computer::Here;
        let studio = Computer::Paired(Pin::new(&"S".repeat(43)).unwrap());
        let mut clock = Visit::default();
        clock.front = Some(here.clone());
        clock.next();
        let first = clock.n;
        clock.front = Some(studio.clone());
        clock.next();
        let second = clock.n;
        assert!(!clock.finish(&studio, first));
        assert!(clock.finish(&here, first));
        assert!(!clock.finish(&here, first));
        clock.front = None;
        clock.next();
        clock.front = Some(studio.clone());
        clock.next();
        assert!(!clock.finish(&studio, second));
        assert!(clock.finish(&studio, clock.n));
    }
}
