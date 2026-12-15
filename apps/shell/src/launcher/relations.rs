use super::{MatchFrom,record};
use crate::front::Computer;
use crate::shell::Shell;
use cadrega_core_client::Projects;
use std::collections::{BTreeMap, HashMap};

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub(crate) struct Checkout {
    pub cwd: String,
    pub branch: Option<String>,
}

#[derive(Default)]
struct Host {
    incarnation: Option<String>,
    name: String,
    complete: bool,
    names: HashMap<String,String>,
    checkouts: HashMap<String,Vec<Checkout>>,
    hidden_origins: std::collections::HashSet<String>,
}

#[derive(Default)]
pub(crate) struct Relations {
    pub(crate) revision: u64,
    hosts: BTreeMap<Computer,Host>,
    stamp: Vec<(Computer,Option<String>,u64,bool,String)>,
}

impl Relations {
    fn add(&mut self,on:Computer,incarnation:Option<String>,projects:&Projects,live:bool,name:String) {
        let mut host=Host {incarnation,name,complete:live && projects.total==projects.items.len(),..Default::default()};
        for p in &projects.items {
            let Some(origin)=&p.origin else {continue};
            if p.hidden {host.hidden_origins.insert(origin.clone()); continue}
            host.names.insert(p.cwd.clone(),origin.clone());
            host.checkouts.entry(origin.clone()).or_default().push(Checkout {cwd:p.cwd.clone(),branch:p.branch.clone()});
        }
        self.hosts.insert(on,host);
    }

    pub fn name(&self,on:&Computer) -> &str {self.hosts.get(on).map_or(cadrega_i18n::t("shell.sidebar.thisMac"),|h|h.name.as_str())}

    /// The heading and its accessible control use the same destinations and label.
    pub(crate) fn heading(&self, on: &Computer, cwd: &str) -> Option<(MatchFrom, String)> {
        let source = self.source(on, cwd)?;
        let names: Vec<_> = self.others(&source).filter(|(_, _, choices)| !choices.is_empty())
            .map(|(target, _, _)| self.name(target)).collect();
        if names.is_empty() { return None; }
        Some((source, cadrega_i18n::tf("shell.launcher.alsoOn", &[("value", &(names.join(", ")).to_string())])))
    }

    pub fn source(&self,on:&Computer,cwd:&str) -> Option<MatchFrom> {
        let host=self.hosts.get(on)?;
        host.names.get(cwd)?;
        Some(MatchFrom {computer:record::key(on).into(),incarnation:host.incarnation.clone(),cwd:cwd.into()})
    }

    fn origin(&self,source:&MatchFrom) -> Option<(&Host,&str)> {
        let host=self.hosts.get(&record::computer(&source.computer)?)?;
        if host.incarnation!=source.incarnation {return None}
        Some((host,host.names.get(&source.cwd)?))
    }

    pub(crate) fn matches(&self,source:&MatchFrom,target:&Computer) -> (bool,&[Checkout]) {
        let Some(from)=record::computer(&source.computer) else {return (false,&[])};
        if &from==target {return (false,&[])}
        let (Some(a),Some(b))=(self.hosts.get(&from),self.hosts.get(target)) else {return (false,&[])};
        let complete=a.complete && b.complete && a.incarnation==source.incarnation;
        let Some((_,origin))=self.origin(source) else {return (complete,&[])};
        (complete && !b.hidden_origins.contains(origin),b.checkouts.get(origin).map_or(&[],Vec::as_slice))
    }

    pub(crate) fn others<'a>(&'a self, source:&'a MatchFrom) -> impl Iterator<Item=(&'a Computer,bool,&'a [Checkout])> {
        self.hosts.keys().filter(move |target| record::key(target)!=source.computer).map(move |target|{
            let (complete,items)=self.matches(source,target);
            (target,complete,items)
        })
    }
}

impl Shell {
    pub(crate) fn sync_project_links(&mut self) {
        let here=self.model.as_ref().map(|m|&m.state);
        let mut stamp=Vec::new();
        if let Some(s)=here.filter(|s|s.projects.is_some()) {
            stamp.push((Computer::Here,None,s.projects_revision,s.is_bootstrapped(),cadrega_i18n::t("shell.sidebar.thisMacLower").to_string()));
        }
        for e in self.paired_entries().iter().filter(|e|e.projects.is_some() && !self.sidebar.computers.is_hidden(&e.pin)) {
            stamp.push((Computer::Paired(e.pin.clone()),Some(e.incarnation.clone()),e.projects_revision,crate::paired::readable(e).is_some(),e.name.clone()));
        }
        if self.sidebar.relations.stamp==stamp {return}
        let mut index=Relations::default();
        for (on,incarnation,_,live,name) in &stamp {
            if let Some(projects)=self.project_catalog(on) {index.add(on.clone(),incarnation.clone(),projects,*live,name.clone());}
        }
        index.revision = self.sidebar.relations.revision + 1;
        index.stamp=stamp;
        self.sidebar.relations=index;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use cadrega_core_client::Pin;
    use serde_json::json;

    #[test]
    fn origin_relates_checkouts_across_computers_and_never_picks_a_fork_or_a_hidden_twin() {
        let target=Computer::Paired(Pin::new(&"B".repeat(43)).unwrap());
        let project=|cwd:&str,origin:&str,upstream:Option<&str>,hidden:bool| json!({"cwd":cwd,"origin":origin,"upstream":upstream,"branch":"main","pinned":false,"chats":1,"hidden":hidden});
        let catalog=|items:Vec<serde_json::Value>|serde_json::from_value::<Projects>(json!({"total":items.len(),"items":items,"defaultCwd":null})).unwrap();
        let origin="github.com/owner/app";
        let fork="github.com/other/app";
        let mut links=Relations::default();
        links.add(Computer::Here,None,&catalog(vec![project("/work/app",origin,None,false)]),true,"Qui".into());
        let source=links.source(&Computer::Here,"/work/app").unwrap();
        let p=project("/other/main",origin,None,false);
        let w=project("/other/worktree",origin,None,false);
        let f=project("/work/app",fork,Some(origin),false);
        for (items,complete,paths) in [
            (vec![f.clone()],true,vec![]),
            (vec![p.clone(),f.clone()],true,vec!["/other/main"]),
            (vec![p.clone(),w.clone(),f],true,vec!["/other/main","/other/worktree"]),
            (vec![w.clone(),project("/secret",origin,None,true)],false,vec!["/other/worktree"])
        ] {
            links.add(target.clone(),Some("1:2:3".into()),&catalog(items),true,"Studio".into());
            let (all,checkouts)=links.matches(&source,&target);
            assert_eq!(all,complete);
            assert_eq!(checkouts.iter().map(|p|p.cwd.as_str()).collect::<Vec<_>>(),paths);
        }
        links.add(target.clone(),Some("1:2:3".into()),&catalog(vec![p]),false,"Studio".into());
        assert!(!links.matches(&source,&target).0);
    }
}
